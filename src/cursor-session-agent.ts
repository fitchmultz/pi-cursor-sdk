import { hash } from "node:crypto";
import type {
	AgentModeOption,
	AgentOptions,
	LocalAgentOptions,
	LocalAgentStore,
	ModelSelection,
	SDKAgent,
	SettingSource,
} from "@cursor/sdk";
import type { Context } from "@earendil-works/pi-ai";
import { cursorTeamOptions } from "./cursor-config.js";
import { fingerprintApiKey } from "./model-list-cache.js";
import { normalizeCursorCustomStoreRoot } from "./cursor-custom-store-path.js";
import { claimCursorLocalAgent } from "./cursor-local-agent-ownership.js";
import {
	getRegisteredCursorPiToolBridge,
	type CursorPiToolBridge,
	type CursorPiToolBridgeRun,
	type CursorPiToolRequestHandler,
} from "./cursor-pi-tool-bridge.js";
import { computeCursorContextFingerprint } from "./context.js";
import {
	getCursorSessionScopeSnapshot,
	getCursorSessionScopeGeneration,
	getCursorSessionScopeKey,
	type CursorTurnScope,
} from "./cursor-session-scope.js";
import {
	captureCursorSessionAgentResumeOrigin,
	getMatchingCursorSessionAgentResumeHandle,
	type CursorSessionAgentResumeOrigin,
	type CursorSessionAgentResumePublication,
} from "./cursor-session-agent-resume.js";
import type { CursorSdkEventDebugRecorder } from "./cursor-sdk-event-debug.js";
import { loadCursorSdk, type CursorSdkModule } from "./cursor-sdk-runtime.js";
import {
	cursorSessionStoreIdentitiesEqual,
	openCursorSessionStore,
	openCursorSessionStoreForScope,
	type CursorSessionStoreIdentity,
	type OpenCursorSessionStore,
} from "./cursor-session-store.js";

/** A fresh agent has no successful bootstrap send; only successful sends advance a bootstrapped agent. */
export type SessionCursorAgentSendState = { readonly bootstrapped: false } | SessionCursorAgentBootstrappedSendState;

export interface SessionCursorAgentBootstrappedSendState {
	readonly bootstrapped: true;
	readonly contextFingerprint: string;
	readonly incrementalSendCount: number;
}

export interface SessionCursorAgentLease {
	scopeKey: string;
	poolKey: string;
	instanceId: number;
	agent: SDKAgent;
	bridgeRun?: CursorPiToolBridgeRun | undefined;
	store: LocalAgentStore;
	storeIdentity: CursorSessionStoreIdentity;
	/** Latest committed send state of the leased agent instance. */
	readonly sendState: SessionCursorAgentSendState;
	created: boolean;
	resumed?: boolean;
	resumeNotice?: string | undefined;
	/** Advances the send state; a resume-enabled send returns its handle for the turn that delivers its terminal output. */
	commitSend: (context: Context, bootstrapped: boolean) => CursorSessionAgentResumePublication | undefined;
	trackRunCompletion: (completion: Promise<unknown>) => void;
}

/** One SDK agent and its owned resources; ready and busy entries share it, so commits survive pool transitions. */
interface SessionCursorAgentInstance {
	readonly scopeKey: string;
	readonly poolKey: string;
	readonly storeRoot: string | undefined;
	readonly instanceId: number;
	readonly agent: SDKAgent;
	readonly bridgeRun?: CursorPiToolBridgeRun | undefined;
	readonly sessionStore: OpenCursorSessionStore;
	readonly resumed: boolean;
	readonly releaseAgentClaim: () => void;
	resumeNotice?: string | undefined;
	sendState: SessionCursorAgentSendState;
}

interface SessionCursorAgentCreatingEntry {
	status: "creating";
	poolKey: string;
	storeRoot: string | undefined;
	creating: Promise<SessionCursorAgentInstance>;
}

interface SessionCursorAgentReadyEntry {
	status: "ready";
	instance: SessionCursorAgentInstance;
}

interface SessionCursorAgentBusyEntry {
	status: "busy";
	instance: SessionCursorAgentInstance;
	completionSettled: Promise<void>;
	pendingCompletion: Promise<void>;
	releaseBusyWait: () => void;
}

type SessionCursorAgentActiveEntry = SessionCursorAgentReadyEntry | SessionCursorAgentBusyEntry;
type SessionCursorAgentPoolEntry =
	| SessionCursorAgentCreatingEntry
	| SessionCursorAgentReadyEntry
	| SessionCursorAgentBusyEntry;

type SessionCursorAgentPoolState = { status: "empty" } | SessionCursorAgentPoolEntry;

/** Per-scope pool facts that outlive any one entry. */
interface SessionCursorAgentScope {
	state: SessionCursorAgentPoolState;
	/** Lifecycle invalidation retires the entry at the next acquire; a dead transport bounds its SDK disposal wait. */
	invalidation?: "stale" | "deadTransport" | undefined;
	/** Terminal disposal closes admission until a newer session generation binds the scope key. */
	closedAtSessionGeneration?: number | undefined;
}

class SessionCursorAgentCreationSupersededError extends Error {
	constructor() {
		super("Cursor session agent creation was superseded");
		this.name = "SessionCursorAgentCreationSupersededError";
	}
}

export class SessionCursorAgentScopeClosedError extends Error {
	constructor() {
		super("Cursor session agent scope is closed");
		this.name = "SessionCursorAgentScopeClosedError";
	}
}

function assertScopeAcceptsAcquire(scopeKey: string): void {
	const scope = sessionAgentScopes.get(scopeKey);
	if (scope?.closedAtSessionGeneration === undefined) {
		return;
	}
	if (scope.closedAtSessionGeneration >= getCursorSessionScopeGeneration(scopeKey)) {
		throw new SessionCursorAgentScopeClosedError();
	}
	scope.closedAtSessionGeneration = undefined;
	pruneIdleSessionCursorAgentScope(scopeKey);
}

function samePoolIdentity(
	entry: SessionCursorAgentPoolEntry,
	poolKey: string,
	capturedStoreRoot: string | undefined,
): boolean {
	const identity = entry.status === "creating" ? entry : entry.instance;
	return identity.poolKey === poolKey && identity.storeRoot === capturedStoreRoot;
}

function rethrowSupersededWhenReplacedByDifferentPoolIdentity(
	scopeKey: string,
	poolKey: string,
	storeRoot: string | undefined,
	error: unknown,
): void {
	if (!(error instanceof SessionCursorAgentCreationSupersededError)) {
		return;
	}
	const replacement = getSessionCursorAgentPoolState(scopeKey);
	if (replacement.status !== "empty" && !samePoolIdentity(replacement, poolKey, storeRoot)) {
		throw error;
	}
}

interface SessionCursorAgentCreateParams {
	scope?: CursorTurnScope;
	bridge?: CursorPiToolBridge | undefined;
	apiKey: string;
	teamId?: number | undefined;
	agentMode: AgentModeOption;
	cwd: string;
	modelSelection: ModelSelection;
	settingSources?: SettingSource[] | undefined;
	localSafety?: CursorLocalSafetyOptions;
	agents?: AgentOptions["agents"] | undefined;
	/** Captured by the turn owner before asynchronous acquisition. */
	nativeToolsEnabled?: boolean;
	useHttp1ForAgent?: boolean | undefined;
	onBridgeToolRequest?: CursorPiToolRequestHandler;
	debugRecorder?: CursorSdkEventDebugRecorder | undefined;
	localResume?: boolean;
	storeRoot?: string | undefined;
	forceCreate?: boolean;
	createAgent?: CursorSdkModule["Agent"]["create"];
	resumeAgent?: CursorSdkModule["Agent"]["resume"];
}

const sessionAgentScopes = new Map<string, SessionCursorAgentScope>();
const DEAD_TRANSPORT_AGENT_DISPOSE_TIMEOUT_MS = 3000;
const EMPTY_POOL_STATE: SessionCursorAgentPoolState = { status: "empty" };
const FRESH_SEND_STATE: SessionCursorAgentSendState = { bootstrapped: false };
const LOCAL_RESUME_FALLBACK_NOTICE =
	"Could not resume prior Cursor agent; continuing from current pi transcript in a new Cursor agent.";
let nextSessionAgentInstanceId = 1;

export interface CursorLocalSafetyOptions {
	autoReview?: boolean;
	sandboxEnabled?: boolean | undefined;
}

export function buildCursorLocalAgentOptions(options: {
	cwd: string;
	settingSources?: SettingSource[] | undefined;
	localSafety?: CursorLocalSafetyOptions | undefined;
	store?: LocalAgentStore;
}): LocalAgentOptions {
	return {
		cwd: options.cwd,
		...(options.store ? { store: options.store } : {}),
		...(options.settingSources ? { settingSources: options.settingSources } : {}),
		...(options.localSafety?.autoReview === true ? { autoReview: true } : {}),
		...(options.localSafety?.sandboxEnabled === undefined
			? {}
			: { sandboxOptions: { enabled: options.localSafety.sandboxEnabled } }),
	};
}

function allocateSessionAgentInstanceId(): number {
	return nextSessionAgentInstanceId++;
}

function getSessionCursorAgentScope(scopeKey: string): SessionCursorAgentScope {
	let scope = sessionAgentScopes.get(scopeKey);
	if (!scope) {
		scope = { state: EMPTY_POOL_STATE };
		sessionAgentScopes.set(scopeKey, scope);
	}
	return scope;
}

/** Forgets a scope record once it holds no entry, invalidation, or closure. */
function pruneIdleSessionCursorAgentScope(scopeKey: string): void {
	const scope = sessionAgentScopes.get(scopeKey);
	if (
		scope?.state.status === "empty" &&
		scope.invalidation === undefined &&
		scope.closedAtSessionGeneration === undefined
	) {
		sessionAgentScopes.delete(scopeKey);
	}
}

function getSessionCursorAgentPoolState(scopeKey: string): SessionCursorAgentPoolState {
	return sessionAgentScopes.get(scopeKey)?.state ?? EMPTY_POOL_STATE;
}

/** The pool entry still holding this instance; a replaced instance's stale lease resolves to undefined. */
function getCurrentActiveEntry(instance: SessionCursorAgentInstance): SessionCursorAgentActiveEntry | undefined {
	const state = getSessionCursorAgentPoolState(instance.scopeKey);
	return (state.status === "ready" || state.status === "busy") && state.instance === instance ? state : undefined;
}

function buildModelPoolKey(modelSelection: ModelSelection): string {
	return JSON.stringify(modelSelection);
}

function buildSettingSourcesPoolKey(settingSources?: SettingSource[]): string {
	return settingSources?.join(",") ?? "";
}

function buildLocalSafetyPoolKey(localSafety?: CursorLocalSafetyOptions): string {
	return JSON.stringify({
		autoReview: localSafety?.autoReview === true,
		// Historical false meant no SDK override. Only an explicit opt-out needs a new key.
		sandboxEnabled: localSafety?.sandboxEnabled === false ? "off" : localSafety?.sandboxEnabled === true,
	});
}

function buildBridgePoolKeySuffix(registeredBridge: CursorPiToolBridge | undefined): string {
	if (!registeredBridge) {
		return "bridge:absent";
	}
	return registeredBridge.getToolSurfaceSignature();
}

function compareStrings(a: string, b: string): number {
	if (a < b) {
		return -1;
	}
	return a > b ? 1 : 0;
}

function compareModelParams(a: { id: string; value: string }, b: { id: string; value: string }): number {
	const idOrder = compareStrings(a.id, b.id);
	return idOrder !== 0 ? idOrder : compareStrings(a.value, b.value);
}

function serializeSubagentModel(
	model: NonNullable<AgentOptions["agents"]>[string]["model"],
): null | "inherit" | { id: string; params: Array<{ id: string; value: string }> } {
	if (model === undefined) {
		return null;
	}
	if (model === "inherit") {
		return "inherit";
	}
	return {
		id: model.id,
		params: [...(model.params ?? [])].sort(compareModelParams).map(({ id, value }) => ({ id, value })),
	};
}

function buildCustomSubagentPoolKeySuffix(agents: AgentOptions["agents"]): string[] {
	const definitions = Object.entries(agents ?? {}).sort(([a], [b]) => compareStrings(a, b));
	if (definitions.length === 0) {
		return [];
	}
	const content = definitions.map(([name, entry]) => [
		name,
		entry.description,
		entry.prompt,
		serializeSubagentModel(entry.model),
	]);
	return [`subagents:${hash("sha256", JSON.stringify(content), "hex")}`];
}

function buildHttp1PoolKey(useHttp1ForAgent: boolean | undefined): string {
	if (useHttp1ForAgent === undefined) {
		return "http1:default";
	}
	return useHttp1ForAgent ? "http1:on" : "http1:off";
}

function buildSessionAgentPoolKey(scopeKey: string, params: SessionCursorAgentCreateParams): string {
	return [
		params.scope?.persistentScopeKey ?? scopeKey,
		params.cwd,
		buildModelPoolKey(params.modelSelection),
		buildSettingSourcesPoolKey(params.settingSources),
		buildLocalSafetyPoolKey(params.localSafety),
		buildHttp1PoolKey(params.useHttp1ForAgent),
		fingerprintApiKey(params.apiKey, params.teamId),
		buildBridgePoolKeySuffix("bridge" in params ? params.bridge : getRegisteredCursorPiToolBridge()),
		...buildCustomSubagentPoolKeySuffix(params.agents),
		// Omit for the default so historical durable keys remain byte-for-byte stable.
		...(params.nativeToolsEnabled === false ? ["tools:mcp-only"] : []),
	].join("\0");
}

async function disposeSessionAgentInstance(
	instance: SessionCursorAgentInstance,
	options?: { deadTransport?: boolean },
): Promise<void> {
	instance.bridgeRun?.cancel("Cursor session agent disposed");
	try {
		await instance.bridgeRun?.dispose();
	} catch {
		// disposal failure should not block session replacement
	}
	let disposal: Promise<unknown> | undefined;
	try {
		disposal = Promise.resolve(instance.agent[Symbol.asyncDispose]());
		// A dead local transport may never settle SDK disposal; bound the wait so the
		// next acquire recreates instead of hanging on the dead agent.
		await (options?.deadTransport === true
			? Promise.race([
					disposal,
					new Promise<void>((resolve) => {
						const timer = setTimeout(resolve, DEAD_TRANSPORT_AGENT_DISPOSE_TIMEOUT_MS);
						timer.unref();
					}),
				])
			: disposal);
	} catch {
		// disposal failure should not block session replacement
	}
	await instance.sessionStore.dispose().catch(() => undefined);
	// Timeout/rejection is not proof of closure; only successful SDK disposal releases ownership.
	void disposal?.then(instance.releaseAgentClaim, () => undefined);
}

async function disposePoolEntryForScope(scopeKey: string, options?: { terminal?: boolean }): Promise<void> {
	const scope = getSessionCursorAgentScope(scopeKey);
	if (options?.terminal === true) {
		scope.closedAtSessionGeneration = getCursorSessionScopeGeneration(scopeKey);
	}
	const { state, invalidation } = scope;
	scope.state = EMPTY_POOL_STATE;
	scope.invalidation = undefined;
	pruneIdleSessionCursorAgentScope(scopeKey);
	if (state.status === "empty") {
		return;
	}
	if (state.status === "creating") {
		state.creating.catch(() => {
			// In-flight Agent.create was orphaned by scope disposal; active waiters surface errors elsewhere.
		});
		return;
	}
	if (state.status === "busy") {
		state.releaseBusyWait();
	}
	await disposeSessionAgentInstance(state.instance, { deadTransport: invalidation === "deadTransport" });
}

/** Records one successful send; an incremental send never bootstraps a fresh agent, so its next plan still bootstraps. */
function advanceSessionCursorAgentSendState(
	sendState: SessionCursorAgentSendState,
	context: Context,
	bootstrapped: boolean,
): SessionCursorAgentSendState {
	if (bootstrapped) {
		return {
			bootstrapped: true,
			contextFingerprint: computeCursorContextFingerprint(context),
			incrementalSendCount: 0,
		};
	}
	if (!sendState.bootstrapped) {
		return sendState;
	}
	return {
		bootstrapped: true,
		contextFingerprint: computeCursorContextFingerprint(context),
		incrementalSendCount: sendState.incrementalSendCount + 1,
	};
}

function commitSessionAgentSend(
	instance: SessionCursorAgentInstance,
	context: Context,
	bootstrapped: boolean,
	resumeOrigin: CursorSessionAgentResumeOrigin | undefined,
): CursorSessionAgentResumePublication | undefined {
	if (!getCurrentActiveEntry(instance)) {
		return undefined;
	}
	const sendState = advanceSessionCursorAgentSendState(instance.sendState, context, bootstrapped);
	instance.sendState = sendState;
	if (!resumeOrigin || !sendState.bootstrapped) {
		return undefined;
	}
	return resumeOrigin.capture({
		runtime: "local",
		agentId: instance.agent.agentId,
		poolKey: instance.poolKey,
		sendState,
		storeIdentity: instance.sessionStore.identity,
	});
}

function normalizeRunCompletion(completion: Promise<unknown>): Promise<void> {
	return Promise.resolve(completion).then(
		() => undefined,
		() => undefined,
	);
}

function buildBusyPoolEntry(
	instance: SessionCursorAgentInstance,
	completionSettled: Promise<void>,
): SessionCursorAgentBusyEntry {
	let releaseBusyWait = (): void => undefined;
	const releaseSignal = new Promise<"released">((resolve) => {
		releaseBusyWait = () => resolve("released");
	});
	const entryRef: { current?: SessionCursorAgentBusyEntry } = {};
	const busyEntry: SessionCursorAgentBusyEntry = {
		status: "busy",
		instance,
		completionSettled,
		pendingCompletion: (async () => {
			const outcome = await Promise.race([completionSettled.then(() => "completed" as const), releaseSignal]);
			const scope = sessionAgentScopes.get(instance.scopeKey);
			if (outcome === "completed" && scope && scope.state === entryRef.current) {
				scope.state = { status: "ready", instance };
			}
		})(),
		releaseBusyWait,
	};
	entryRef.current = busyEntry;
	return busyEntry;
}

function trackSessionAgentRunCompletion(instance: SessionCursorAgentInstance, completion: Promise<unknown>): void {
	const entry = getCurrentActiveEntry(instance);
	if (!entry) {
		return;
	}

	const completionToTrack = normalizeRunCompletion(completion);
	const completionSettled =
		entry.status === "busy"
			? Promise.all([entry.completionSettled, completionToTrack]).then(() => undefined)
			: completionToTrack;
	if (entry.status === "busy") {
		entry.releaseBusyWait();
	}

	getSessionCursorAgentScope(instance.scopeKey).state = buildBusyPoolEntry(instance, completionSettled);
}

function leaseFromEntry(
	entry: SessionCursorAgentReadyEntry,
	params: SessionCursorAgentCreateParams,
	created: boolean,
): SessionCursorAgentLease {
	const { instance } = entry;
	// Each lease issues at most one send; its handle belongs to the session lineage current at issue.
	const resumeOrigin =
		params.localResume === true ? captureCursorSessionAgentResumeOrigin(instance.scopeKey) : undefined;
	instance.bridgeRun?.setOnToolRequest(params.onBridgeToolRequest);
	instance.bridgeRun?.setDebugRecorder(params.debugRecorder);
	const resumeNotice = instance.resumeNotice;
	instance.resumeNotice = undefined;
	return {
		scopeKey: instance.scopeKey,
		poolKey: instance.poolKey,
		instanceId: instance.instanceId,
		agent: instance.agent,
		bridgeRun: instance.bridgeRun,
		store: instance.sessionStore.store,
		storeIdentity: instance.sessionStore.identity,
		get sendState() {
			return instance.sendState;
		},
		created,
		resumed: instance.resumed,
		...(resumeNotice !== undefined && resumeNotice.length > 0 ? { resumeNotice } : {}),
		commitSend: (context, bootstrapped) => commitSessionAgentSend(instance, context, bootstrapped, resumeOrigin),
		trackRunCompletion: (completion) => {
			trackSessionAgentRunCompletion(instance, completion);
		},
	};
}

async function tryLeaseCreatedEntry(
	scopeKey: string,
	params: SessionCursorAgentCreateParams,
	poolKey: string,
): Promise<SessionCursorAgentLease | undefined> {
	assertScopeAcceptsAcquire(scopeKey);
	if (isAcquireStateStale(scopeKey)) {
		await disposePoolEntryForScope(scopeKey);
		return undefined;
	}
	const state = getSessionCursorAgentPoolState(scopeKey);
	if (state.status !== "ready" || !samePoolIdentity(state, poolKey, params.storeRoot)) {
		return undefined;
	}
	return leaseFromEntry(state, params, true);
}

async function createSessionAgentBridgeRun(
	params: SessionCursorAgentCreateParams,
	assign: (run: CursorPiToolBridgeRun) => void,
): Promise<CursorPiToolBridgeRun | undefined> {
	const registeredBridge = params.bridge;
	if (!registeredBridge) {
		return undefined;
	}
	const bridgeRun = await registeredBridge.createRun({
		onToolRequest: params.onBridgeToolRequest,
		debugRecorder: params.debugRecorder,
	});
	assign(bridgeRun);
	if (!bridgeRun.enabled || !bridgeRun.mcpServers) {
		await bridgeRun.dispose();
		return undefined;
	}
	return bridgeRun;
}

async function resolveSessionAgentCreators(
	params: SessionCursorAgentCreateParams,
	resumeEligible: boolean,
): Promise<{
	createAgent: NonNullable<SessionCursorAgentCreateParams["createAgent"]>;
	resumeAgent: SessionCursorAgentCreateParams["resumeAgent"];
}> {
	let createAgent = params.createAgent;
	let resumeAgent = params.resumeAgent;
	if (!createAgent || (resumeEligible && !resumeAgent)) {
		const sdk = await loadCursorSdk();
		createAgent ??= (options) => sdk.Agent.create(options);
		resumeAgent ??= (agentId, options) => sdk.Agent.resume(agentId, options);
	}
	return { createAgent, resumeAgent };
}

function buildSessionAgentOptions(
	params: SessionCursorAgentCreateParams,
	bridgeRun: CursorPiToolBridgeRun | undefined,
	selected: OpenCursorSessionStore,
) {
	return {
		apiKey: params.apiKey,
		...cursorTeamOptions(params.teamId),
		model: params.modelSelection,
		mode: params.agentMode,
		local: buildCursorLocalAgentOptions({
			cwd: params.cwd,
			settingSources: params.settingSources,
			localSafety: params.localSafety,
			store: selected.store,
		}),
		...(params.nativeToolsEnabled === false ? { tools: ["mcp"] } : {}),
		...(bridgeRun?.mcpServers ? { mcpServers: bridgeRun.mcpServers } : {}),
		...(params.agents && Object.keys(params.agents).length > 0 ? { agents: params.agents } : {}),
	};
}

async function tryResumeSessionAgent(input: {
	params: SessionCursorAgentCreateParams;
	bridgeRun: CursorPiToolBridgeRun | undefined;
	persistentStore: boolean;
	resumeHandle: NonNullable<ReturnType<typeof getMatchingCursorSessionAgentResumeHandle>> | undefined;
	resumeAgent: SessionCursorAgentCreateParams["resumeAgent"];
	storeSelection: Awaited<ReturnType<typeof openCursorSessionStoreForScope>>;
}): Promise<{
	agent: SDKAgent | undefined;
	sessionStore: OpenCursorSessionStore;
	releaseAgentClaim: (() => void) | undefined;
	effectiveSendState: SessionCursorAgentSendState;
	resumed: boolean;
	resumeNotice: string | undefined;
}> {
	const { params, bridgeRun, persistentStore, resumeHandle, resumeAgent, storeSelection } = input;
	let sessionStore = storeSelection.sessionStore;
	let resumeNotice = storeSelection.resumeFallback ? LOCAL_RESUME_FALLBACK_NOTICE : undefined;
	if (!resumeHandle || !storeSelection.resumeAttemptAllowed || !resumeAgent) {
		return {
			agent: undefined,
			sessionStore,
			releaseAgentClaim: undefined,
			effectiveSendState: FRESH_SEND_STATE,
			resumed: false,
			resumeNotice,
		};
	}
	const releaseAgentClaim = claimCursorLocalAgent(sessionStore.identity, resumeHandle.agentId);
	if (!releaseAgentClaim) {
		return {
			agent: undefined,
			sessionStore,
			releaseAgentClaim: undefined,
			effectiveSendState: FRESH_SEND_STATE,
			resumed: false,
			resumeNotice,
		};
	}
	try {
		const agent = await resumeAgent(resumeHandle.agentId, buildSessionAgentOptions(params, bridgeRun, sessionStore));
		return {
			agent,
			sessionStore,
			releaseAgentClaim,
			effectiveSendState: resumeHandle.sendState,
			resumed: true,
			resumeNotice,
		};
	} catch {
		releaseAgentClaim();
		if (persistentStore) {
			resumeNotice = LOCAL_RESUME_FALLBACK_NOTICE;
		}
		if (!cursorSessionStoreIdentitiesEqual(sessionStore.identity, storeSelection.identities.sessionStore)) {
			const { identities } = storeSelection;
			let replacement: OpenCursorSessionStore;
			try {
				replacement = await openCursorSessionStore(
					params.cwd,
					identities.sessionStore,
					identities.workspaceRoot,
					identities.storeRoot,
				);
			} catch (error) {
				await sessionStore.dispose().catch(() => undefined);
				throw error;
			}
			await sessionStore.dispose().catch(() => undefined);
			sessionStore = replacement;
		}
		return {
			agent: undefined,
			sessionStore,
			releaseAgentClaim: undefined,
			effectiveSendState: FRESH_SEND_STATE,
			resumed: false,
			resumeNotice,
		};
	}
}

async function resolveResumeStoreAndAgent(input: {
	scopeKey: string;
	persistentStore: boolean;
	params: SessionCursorAgentCreateParams;
	bridgeRun: CursorPiToolBridgeRun | undefined;
	resolvedPoolKey: string;
}) {
	const { scopeKey, persistentStore, params, bridgeRun, resolvedPoolKey } = input;
	const resumeEligible = params.localResume === true && params.forceCreate !== true;
	const { createAgent, resumeAgent } = await resolveSessionAgentCreators(params, resumeEligible);
	const resumeHandle = resumeEligible
		? getMatchingCursorSessionAgentResumeHandle(resolvedPoolKey, scopeKey)
		: undefined;
	const storeSelection = await openCursorSessionStoreForScope({
		cwd: params.cwd,
		scopeKey: params.scope?.persistentScopeKey ?? scopeKey,
		persistent: persistentStore,
		storeRoot: params.storeRoot,
		resume: resumeHandle ? { identity: resumeHandle.storeIdentity, agentId: resumeHandle.agentId } : undefined,
	});
	const resumedAttempt = await tryResumeSessionAgent({
		params,
		bridgeRun,
		persistentStore,
		resumeHandle,
		resumeAgent,
		storeSelection,
	});
	return { createAgent, resumedAttempt };
}

async function createSessionAgentInstance(
	scopeKey: string,
	persistentStore: boolean,
	instanceId: number,
	params: SessionCursorAgentCreateParams,
): Promise<SessionCursorAgentInstance> {
	let bridgeRun: CursorPiToolBridgeRun | undefined;
	let sessionStore: OpenCursorSessionStore | undefined;
	let releaseAgentClaim: (() => void) | undefined;
	try {
		bridgeRun = await createSessionAgentBridgeRun(params, (created) => {
			bridgeRun = created;
		});
		const resolvedPoolKey = buildSessionAgentPoolKey(scopeKey, params);
		const { createAgent, resumedAttempt } = await resolveResumeStoreAndAgent({
			scopeKey,
			persistentStore,
			params,
			bridgeRun,
			resolvedPoolKey,
		});
		sessionStore = resumedAttempt.sessionStore;
		releaseAgentClaim = resumedAttempt.releaseAgentClaim;
		const agent =
			resumedAttempt.agent ?? (await createAgent(buildSessionAgentOptions(params, bridgeRun, sessionStore)));
		releaseAgentClaim ??= claimCursorLocalAgent(sessionStore.identity, agent.agentId);
		if (!releaseAgentClaim) {
			throw new Error("Cursor SDK agent is already owned by another runtime");
		}
		const notice = resumedAttempt.resumeNotice;
		return {
			poolKey: resolvedPoolKey,
			storeRoot: params.storeRoot,
			instanceId,
			scopeKey,
			agent,
			bridgeRun,
			sessionStore,
			sendState: resumedAttempt.effectiveSendState,
			resumed: resumedAttempt.resumed,
			releaseAgentClaim,
			...(notice !== undefined && notice.length > 0 ? { resumeNotice: notice } : {}),
		};
	} catch (error) {
		bridgeRun?.cancel("Cursor session agent create failed");
		await bridgeRun?.dispose().catch(() => undefined);
		await sessionStore?.dispose().catch(() => undefined);
		releaseAgentClaim?.();
		throw error;
	}
}

export {
	buildCursorSessionSendPrompt,
	MAX_COMPLETED_INCREMENTAL_SENDS_BEFORE_REBOOTSTRAP,
	planCursorSessionSend,
	type CursorSessionSendPlan,
} from "./cursor-session-send-policy.js";

export function invalidateSessionAgent(scopeKey: string, options?: { deadTransport?: boolean }): void {
	const scope = getSessionCursorAgentScope(scopeKey);
	scope.invalidation =
		options?.deadTransport === true || scope.invalidation === "deadTransport" ? "deadTransport" : "stale";
}

function isAcquireStateStale(scopeKey: string): boolean {
	return sessionAgentScopes.get(scopeKey)?.invalidation !== undefined;
}

async function waitForCreatingEntry(
	scopeKey: string,
	state: SessionCursorAgentCreatingEntry,
	poolKey: string,
	storeRoot: string | undefined,
): Promise<void> {
	if (!samePoolIdentity(state, poolKey, storeRoot)) {
		await disposePoolEntryForScope(scopeKey);
		return;
	}
	try {
		await state.creating;
	} catch (error) {
		if (error instanceof SessionCursorAgentCreationSupersededError) {
			assertScopeAcceptsAcquire(scopeKey);
			rethrowSupersededWhenReplacedByDifferentPoolIdentity(scopeKey, poolKey, storeRoot, error);
			return;
		}
		throw error;
	}
}

async function waitForPoolStateIfBusyOrCreating(
	scopeKey: string,
	state: SessionCursorAgentPoolState,
	poolKey: string,
	storeRoot: string | undefined,
): Promise<boolean> {
	if (state.status === "busy") {
		await state.pendingCompletion;
		return true;
	}
	if (state.status === "creating") {
		await waitForCreatingEntry(scopeKey, state, poolKey, storeRoot);
		return true;
	}
	return false;
}

function createPendingSessionAgentPlaceholder(
	scopeKey: string,
	persistentStore: boolean,
	poolKey: string,
	params: SessionCursorAgentCreateParams,
): SessionCursorAgentCreatingEntry {
	const instanceId = allocateSessionAgentInstanceId();
	const placeholderRef: { current?: SessionCursorAgentCreatingEntry } = {};
	const creating = createSessionAgentInstance(scopeKey, persistentStore, instanceId, params).then(async (instance) => {
		// Every reset or terminal disposal replaces the placeholder, so identity alone proves this creation is current.
		const scope = sessionAgentScopes.get(scopeKey);
		if (!scope || scope.state !== placeholderRef.current) {
			await disposeSessionAgentInstance(instance);
			throw new SessionCursorAgentCreationSupersededError();
		}
		scope.state = { status: "ready", instance };
		return instance;
	});
	const placeholder: SessionCursorAgentCreatingEntry = {
		status: "creating",
		poolKey,
		storeRoot: params.storeRoot,
		creating,
	};
	placeholderRef.current = placeholder;
	getSessionCursorAgentScope(scopeKey).state = placeholder;
	return placeholder;
}

function normalizeAcquireParams(
	input: SessionCursorAgentCreateParams,
): SessionCursorAgentCreateParams & { scope: NonNullable<SessionCursorAgentCreateParams["scope"]> } {
	const scope = input.scope ?? getCursorSessionScopeSnapshot();
	const persistentStore = scope.sessionFile !== undefined;
	return {
		...input,
		scope,
		bridge: "bridge" in input ? input.bridge : getRegisteredCursorPiToolBridge(),
		storeRoot:
			persistentStore && input.storeRoot !== undefined ? normalizeCursorCustomStoreRoot(input.storeRoot) : undefined,
	};
}

export async function acquireSessionCursorAgent(
	input: SessionCursorAgentCreateParams,
): Promise<SessionCursorAgentLease> {
	const params = normalizeAcquireParams(input);
	const scopeKey = params.scope.scopeKey;
	const persistentStore = params.scope.sessionFile !== undefined;

	while (true) {
		assertScopeAcceptsAcquire(scopeKey);
		if (isAcquireStateStale(scopeKey)) {
			await disposePoolEntryForScope(scopeKey);
		}

		const poolKey = buildSessionAgentPoolKey(scopeKey, params);
		const state = getSessionCursorAgentPoolState(scopeKey);

		if ((state.status === "ready" || state.status === "busy") && !samePoolIdentity(state, poolKey, params.storeRoot)) {
			await disposePoolEntryForScope(scopeKey);
			continue;
		}
		if (state.status === "ready") {
			return leaseFromEntry(state, params, false);
		}
		if (state.status === "busy" || state.status === "creating") {
			await waitForPoolStateIfBusyOrCreating(scopeKey, state, poolKey, params.storeRoot);
			continue;
		}

		assertScopeAcceptsAcquire(scopeKey);
		const placeholder = createPendingSessionAgentPlaceholder(scopeKey, persistentStore, poolKey, params);
		const { creating } = placeholder;

		try {
			await creating;
			const lease = await tryLeaseCreatedEntry(scopeKey, params, poolKey);
			if (lease) {
				return lease;
			}
			continue;
		} catch (error) {
			const scope = sessionAgentScopes.get(scopeKey);
			if (scope?.state === placeholder) {
				scope.state = EMPTY_POOL_STATE;
				pruneIdleSessionCursorAgentScope(scopeKey);
			}
			if (error instanceof SessionCursorAgentCreationSupersededError) {
				assertScopeAcceptsAcquire(scopeKey);
				rethrowSupersededWhenReplacedByDifferentPoolIdentity(scopeKey, poolKey, params.storeRoot, error);
				continue;
			}
			throw error;
		}
	}
}

export type RefreshSessionCursorAgentConfigResult = "reloaded" | "no-agent" | "busy";

export async function refreshSessionCursorAgentConfig(
	scopeKey: string = getCursorSessionScopeKey(),
): Promise<RefreshSessionCursorAgentConfigResult> {
	const state = getSessionCursorAgentPoolState(scopeKey);
	if (state.status === "empty" || state.status === "creating") {
		return "no-agent";
	}
	if (state.status === "busy") {
		return "busy";
	}
	const { agent } = state.instance;
	await agent.reload();
	return "reloaded";
}

export async function resetSessionCursorAgent(scopeKey: string = getCursorSessionScopeKey()): Promise<void> {
	await disposePoolEntryForScope(scopeKey);
}

export async function disposeSessionCursorAgent(scopeKey: string = getCursorSessionScopeKey()): Promise<void> {
	await disposePoolEntryForScope(scopeKey, { terminal: true });
}

export async function disposeAllSessionCursorAgents(): Promise<void> {
	const scopeKeys = [...sessionAgentScopes]
		.filter(([, scope]) => scope.state.status !== "empty" || scope.closedAtSessionGeneration !== undefined)
		.map(([scopeKey]) => scopeKey);
	await Promise.all(scopeKeys.map((scopeKey) => disposePoolEntryForScope(scopeKey, { terminal: true })));
	for (const [scopeKey, scope] of sessionAgentScopes) {
		scope.invalidation = undefined;
		scope.closedAtSessionGeneration = undefined;
		pruneIdleSessionCursorAgentScope(scopeKey);
	}
}

export const __testUtils = {
	getSessionCursorAgentPoolState,
	invalidateSessionAgent,
	disposeSessionCursorAgent,
	resetSessionCursorAgent,
	refreshSessionCursorAgentConfig,
	disposeAllSessionCursorAgents,
	SessionCursorAgentCreationSupersededError,
	SessionCursorAgentScopeClosedError,
};
