import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { SessionCursorAgentBootstrappedSendState, SessionCursorAgentSendState } from "./cursor-session-agent.js";
import { asRecord } from "./cursor-record-utils.js";
import { getCursorSessionScopeSnapshot } from "./cursor-session-scope.js";
import type { CursorSessionStoreIdentity } from "./cursor-session-store.js";

export const CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE = "cursor-sdk-agent-resume";

const RESUME_ENTRY_VERSION = 2;
const MAX_LOCAL_AGENT_ID_LENGTH = 256;
const EMPTY_BRANCH_HASH = hashParts(["cursor-sdk-agent-resume-branch", "v1"]);

const LOCAL_AGENT_ID_PATTERN = /^agent-[A-Za-z0-9_-]+$/;

export function isValidLocalAgentIdFormat(value: string): boolean {
	return value.length <= MAX_LOCAL_AGENT_ID_LENGTH && LOCAL_AGENT_ID_PATTERN.test(value);
}

// @cursor/sdk AgentOptions.agentId is a public custom string, so local resume narrows it without assuming UUIDs.
export function isCursorLocalAgentId(value: unknown): value is string {
	return typeof value === "string" && isValidLocalAgentIdFormat(value);
}

export interface CursorSessionAgentResumeScope {
	scopeKey: string;
	sessionFile?: string | undefined;
	sessionId?: string;
	cwd: string;
	repoRoot?: string | undefined;
}

export interface CursorSessionAgentCleanupCandidate {
	agentId: string;
	storeIdentity?: CursorSessionStoreIdentity;
}

export interface CursorSessionAgentResumeEntryData {
	version: typeof RESUME_ENTRY_VERSION;
	runtime: "local";
	agentId: string;
	scopeKey: string;
	sessionFile?: string;
	sessionId?: string;
	cwd: string;
	repoRoot?: string;
	poolKey: string;
	branchPathHash: string;
	compactionGeneration: number;
	sendState: SessionCursorAgentSendState;
	createdAt: string;
	storeIdentity: CursorSessionStoreIdentity;
	cleanupCandidates?: CursorSessionAgentCleanupCandidate[];
}

export interface PendingCursorSessionAgentResumeHandle {
	runtime: "local";
	agentId: string;
	poolKey: string;
	/** Only successful sends publish handles, so new entries keep the persisted three-field send-state shape. */
	sendState: SessionCursorAgentBootstrappedSendState;
	storeIdentity: CursorSessionStoreIdentity;
}

/** One successful send's handle, published by the Pi turn that delivers the send's terminal output. */
export interface CursorSessionAgentResumePublication {
	/** Queues the handle for this turn's boundary unless its origin's lineage changed since the send was issued. */
	publish: () => void;
}

/** The bound session and its publication generation when a send was issued. */
export interface CursorSessionAgentResumeOrigin {
	capture: (handle: PendingCursorSessionAgentResumeHandle) => CursorSessionAgentResumePublication;
}

interface CursorSessionResumeState {
	appendEntry?: ExtensionAPI["appendEntry"] | undefined;
	runtimeScopeKey?: string;
	scopeKey: string;
	sessionFile?: string | undefined;
	sessionId?: string;
	cwd: string;
	repoRoot?: string | undefined;
	branchPathHash: string;
	compactionGeneration: number;
	activeHandle?: CursorSessionAgentResumeEntryData | undefined;
	lastBranchHandle?: CursorSessionAgentResumeEntryData | undefined;
	/** Advances at start, tree navigation, compaction and shutdown; a send captured in an earlier generation never publishes. */
	publicationGeneration: number;
	/** The successful send this turn delivered; it may replace activeHandle, and turn_end appends it once. */
	pendingPublication?: PendingCursorSessionAgentResumeHandle | undefined;
	unownedUserEntryIds: Set<string>;
}

/** Runtime scope key → its live binding's state; only bound sessions capture or adopt handles. */
const statesByScope = new Map<string, CursorSessionResumeState>();

function createResumeState(scopeKey: string): CursorSessionResumeState {
	return {
		scopeKey,
		cwd: process.cwd(),
		branchPathHash: EMPTY_BRANCH_HASH,
		compactionGeneration: 0,
		publicationGeneration: 0,
		unownedUserEntryIds: new Set(),
	};
}

/** Start, tree navigation, compaction and shutdown end the turn lineage a captured send belongs to. */
function cancelResumePublication(state: CursorSessionResumeState): void {
	state.publicationGeneration += 1;
	state.pendingPublication = undefined;
}

function hashParts(parts: readonly string[]): string {
	const hash = createHash("sha256");
	for (const part of parts) {
		hash.update(part);
		hash.update("\0");
	}
	return hash.digest("hex").slice(0, 32);
}

function hashBranchStep(previous: string, entry: SessionEntry): string {
	return hashParts([
		previous,
		entry.type,
		entry.id,
		entry.parentId ?? "",
		entry.type === "custom" ? entry.customType : "",
	]);
}

export function resolveCursorSessionRepoRoot(cwd: string): string | undefined {
	try {
		const root = execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 2_000,
		}).trim();
		return root.length > 0 ? root : undefined;
	} catch {
		return undefined;
	}
}

/** Persisted entries always carry all three fields; a never-bootstrapped one has no meaningful fingerprint or count. */
function parseSendState(value: unknown): SessionCursorAgentSendState | undefined {
	const record = asRecord(value);
	if (
		typeof record?.["bootstrapped"] !== "boolean" ||
		typeof record["contextFingerprint"] !== "string" ||
		typeof record["incrementalSendCount"] !== "number"
	) {
		return undefined;
	}
	if (!record["bootstrapped"]) {
		return { bootstrapped: false };
	}
	return {
		bootstrapped: true,
		contextFingerprint: record["contextFingerprint"],
		incrementalSendCount: record["incrementalSendCount"],
	};
}

function parseStoreIdentity(value: unknown): CursorSessionStoreIdentity | undefined {
	const record = asRecord(value);
	if (record?.["version"] !== 1 || typeof record["stateRoot"] !== "string" || record["stateRoot"].length === 0) {
		return undefined;
	}
	return { version: 1, stateRoot: record["stateRoot"] };
}

function parseCleanupCandidates(value: unknown): CursorSessionAgentCleanupCandidate[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}
	const candidates = value.flatMap((item): CursorSessionAgentCleanupCandidate[] => {
		const record = asRecord(item);
		if (!isCursorLocalAgentId(record?.["agentId"])) {
			return [];
		}
		const storeIdentity =
			record["storeIdentity"] === undefined ? undefined : parseStoreIdentity(record["storeIdentity"]);
		if (record["storeIdentity"] !== undefined && !storeIdentity) {
			return [];
		}
		return [{ agentId: record["agentId"], ...(storeIdentity ? { storeIdentity } : {}) }];
	});
	return candidates.length > 0 ? candidates : undefined;
}

function readOptionalString(
	record: Record<string, unknown>,
	key: string,
): { valid: true; value: string | undefined } | { valid: false } {
	const value = record[key];
	if (value === undefined) {
		return { valid: true, value: undefined };
	}
	if (typeof value !== "string") {
		return { valid: false };
	}
	return { valid: true, value };
}

function hasRequiredResumeEntryFields(record: Record<string, unknown>): record is Record<string, unknown> & {
	version: typeof RESUME_ENTRY_VERSION;
	agentId: string;
	scopeKey: string;
	cwd: string;
	poolKey: string;
	branchPathHash: string;
	compactionGeneration: number;
	createdAt: string;
} {
	return (
		record["version"] === RESUME_ENTRY_VERSION &&
		record["runtime"] === "local" &&
		isCursorLocalAgentId(record["agentId"]) &&
		typeof record["scopeKey"] === "string" &&
		typeof record["cwd"] === "string" &&
		typeof record["poolKey"] === "string" &&
		typeof record["branchPathHash"] === "string" &&
		typeof record["compactionGeneration"] === "number" &&
		typeof record["createdAt"] === "string"
	);
}

export function parseCursorSessionAgentResumeEntryData(value: unknown): CursorSessionAgentResumeEntryData | undefined {
	const record = asRecord(value);
	if (!record || !hasRequiredResumeEntryFields(record)) {
		return undefined;
	}
	const sendState = parseSendState(record["sendState"]);
	const storeIdentity = parseStoreIdentity(record["storeIdentity"]);
	const sessionFile = readOptionalString(record, "sessionFile");
	const sessionId = readOptionalString(record, "sessionId");
	const repoRoot = readOptionalString(record, "repoRoot");
	if (!sendState || !storeIdentity || !sessionFile.valid || !sessionId.valid || !repoRoot.valid) {
		return undefined;
	}
	const cleanupCandidates = parseCleanupCandidates(record["cleanupCandidates"]);
	return {
		version: record.version,
		runtime: "local",
		agentId: record.agentId,
		scopeKey: record.scopeKey,
		...(sessionFile.value !== undefined && sessionFile.value.length > 0 ? { sessionFile: sessionFile.value } : {}),
		...(sessionId.value !== undefined && sessionId.value.length > 0 ? { sessionId: sessionId.value } : {}),
		cwd: record.cwd,
		...(repoRoot.value !== undefined && repoRoot.value.length > 0 ? { repoRoot: repoRoot.value } : {}),
		poolKey: record.poolKey,
		branchPathHash: record.branchPathHash,
		compactionGeneration: record.compactionGeneration,
		sendState,
		createdAt: record.createdAt,
		storeIdentity,
		...(cleanupCandidates ? { cleanupCandidates } : {}),
	};
}

export function matchesResumeScope(
	data: CursorSessionAgentResumeEntryData,
	scope: CursorSessionAgentResumeScope,
): boolean {
	return (
		data.scopeKey === scope.scopeKey &&
		data.sessionFile === scope.sessionFile &&
		data.sessionId === scope.sessionId &&
		data.cwd === scope.cwd &&
		data.repoRoot === scope.repoRoot
	);
}

function canResumeHandleSpanEntry(entry: SessionEntry, unownedUserEntryIds?: ReadonlySet<string>): boolean {
	if (entry.type === "custom" || entry.type === "label" || entry.type === "session_info" || entry.type === "usage") {
		return true;
	}
	return entry.type === "message" && entry.message.role === "user" && unownedUserEntryIds?.has(entry.id) !== true;
}

function resumeAgentLineageKey(data: CursorSessionAgentResumeEntryData): string {
	return JSON.stringify([
		data.agentId,
		data.scopeKey,
		data.sessionFile,
		data.sessionId,
		data.cwd,
		data.repoRoot,
		data.poolKey,
	]);
}

function indexLatestResumeEntries(entries: readonly SessionEntry[]): {
	entryIds: Set<string>;
	latestEntryIdByLineage: Map<string, string>;
} {
	const entryIds = new Set<string>();
	const latestEntryIdByLineage = new Map<string, string>();
	for (let index = entries.length - 1; index >= 0; index -= 1) {
		const entry = entries[index];
		if (!entry) {
			continue;
		}
		entryIds.add(entry.id);
		if (entry.type !== "custom" || entry.customType !== CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE) {
			continue;
		}
		const data = parseCursorSessionAgentResumeEntryData(entry.data);
		if (!data) {
			continue;
		}
		const lineage = resumeAgentLineageKey(data);
		if (!latestEntryIdByLineage.has(lineage)) {
			latestEntryIdByLineage.set(lineage, entry.id);
		}
	}
	return { entryIds, latestEntryIdByLineage };
}

interface ResumeBranchFoldState {
	branchPathHash: string;
	compactionGeneration: number;
	activeHandle?: CursorSessionAgentResumeEntryData | undefined;
}

/** One fold step shared by the tree-wide and single-branch resume-handle walks: advances
 * branchPathHash/compactionGeneration and adopts a matching, non-superseded resume handle. */
function advanceResumeBranchState(
	entry: SessionEntry,
	previous: ResumeBranchFoldState,
	resumeIndex: { entryIds: Set<string>; latestEntryIdByLineage: Map<string, string> },
	scope: CursorSessionAgentResumeScope,
	unownedUserEntryIds?: ReadonlySet<string>,
): ResumeBranchFoldState {
	if (entry.type === "custom" && entry.customType === CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE) {
		const data = parseCursorSessionAgentResumeEntryData(entry.data);
		const latestEntryId = data ? resumeIndex.latestEntryIdByLineage.get(resumeAgentLineageKey(data)) : undefined;
		const superseded = resumeIndex.entryIds.has(entry.id) && latestEntryId !== entry.id;
		if (
			data &&
			!superseded &&
			matchesResumeScope(data, scope) &&
			data.branchPathHash === previous.branchPathHash &&
			data.compactionGeneration === previous.compactionGeneration
		) {
			return { ...previous, activeHandle: data };
		}
		return previous;
	}
	return {
		branchPathHash: hashBranchStep(previous.branchPathHash, entry),
		compactionGeneration:
			entry.type === "compaction" ? previous.compactionGeneration + 1 : previous.compactionGeneration,
		activeHandle:
			previous.activeHandle && !canResumeHandleSpanEntry(entry, unownedUserEntryIds)
				? undefined
				: previous.activeHandle,
	};
}

function collectFallbackResumableAgentIds(
	entries: readonly SessionEntry[],
	scope: CursorSessionAgentResumeScope,
): string[] {
	return [
		...new Set(
			entries.flatMap((entry) => {
				if (entry.type !== "custom" || entry.customType !== CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE) {
					return [];
				}
				const data = parseCursorSessionAgentResumeEntryData(entry.data);
				return data && matchesResumeScope(data, scope) ? [data.agentId] : [];
			}),
		),
	].sort((a, b) => a.localeCompare(b));
}

function foldResumeEntryTree(
	entries: readonly SessionEntry[],
	resumeIndex: ReturnType<typeof indexLatestResumeEntries>,
	scope: CursorSessionAgentResumeScope,
): { states: Map<string, ResumeBranchFoldState>; parentIds: Set<string>; completeTree: boolean } {
	const states = new Map<string, ResumeBranchFoldState>();
	const parentIds = new Set<string>();
	let rootCount = 0;
	let completeTree = true;
	for (const entry of entries) {
		if (states.has(entry.id)) {
			completeTree = false;
		}
		if (entry.parentId === null) {
			rootCount += 1;
		}
		const parent = entry.parentId !== null ? states.get(entry.parentId) : undefined;
		if (entry.parentId !== null) {
			parentIds.add(entry.parentId);
			if (!parent) {
				completeTree = false;
			}
		}
		const previous: ResumeBranchFoldState = {
			branchPathHash: parent?.branchPathHash ?? EMPTY_BRANCH_HASH,
			compactionGeneration: parent?.compactionGeneration ?? 0,
			activeHandle: parent?.activeHandle,
		};
		states.set(entry.id, advanceResumeBranchState(entry, previous, resumeIndex, scope));
	}
	return { states, parentIds, completeTree: completeTree && (entries.length === 0 || rootCount === 1) };
}

export function readResumableCursorSessionAgentIds(
	entries: readonly SessionEntry[],
	scope: CursorSessionAgentResumeScope,
): string[] {
	const { states, parentIds, completeTree } = foldResumeEntryTree(entries, indexLatestResumeEntries(entries), scope);
	if (!completeTree) {
		return collectFallbackResumableAgentIds(entries, scope);
	}
	const agentIds = new Set<string>();
	for (const [entryId, branchState] of states) {
		if (!parentIds.has(entryId) && branchState.activeHandle) {
			agentIds.add(branchState.activeHandle.agentId);
		}
	}
	return [...agentIds].sort((a, b) => a.localeCompare(b));
}

function restoreFromBranch(
	branch: readonly SessionEntry[],
	allEntries: readonly SessionEntry[],
	state: CursorSessionResumeState,
): void {
	const resumeIndex = indexLatestResumeEntries(allEntries);
	let fold: ResumeBranchFoldState = { branchPathHash: EMPTY_BRANCH_HASH, compactionGeneration: 0 };
	let lastBranchHandle: CursorSessionAgentResumeEntryData | undefined;
	for (const entry of branch) {
		const next = advanceResumeBranchState(entry, fold, resumeIndex, state, state.unownedUserEntryIds);
		if (next.activeHandle && next.activeHandle !== fold.activeHandle) {
			lastBranchHandle = next.activeHandle;
		}
		fold = next;
	}
	state.branchPathHash = fold.branchPathHash;
	state.compactionGeneration = fold.compactionGeneration;
	state.activeHandle = fold.activeHandle;
	state.lastBranchHandle = lastBranchHandle;
}

export function getMatchingCursorSessionAgentResumeHandle(
	poolKey: string,
	scopeKey: string,
): CursorSessionAgentResumeEntryData | undefined {
	const state = statesByScope.get(scopeKey);
	const handle = state?.activeHandle;
	if (!state || !handle || !isValidLocalAgentIdFormat(handle.agentId)) {
		return undefined;
	}
	if (handle.poolKey !== poolKey) {
		return undefined;
	}
	if (!matchesResumeScope(handle, state)) {
		return undefined;
	}
	if (handle.compactionGeneration !== state.compactionGeneration) {
		return undefined;
	}
	return {
		...handle,
		sendState: { ...handle.sendState },
	};
}

/**
 * Captures the bound session's publication generation for a send issued now. A start, tree navigation,
 * compaction or shutdown before its publication voids it, even when the send completes afterwards.
 */
export function captureCursorSessionAgentResumeOrigin(scopeKey: string): CursorSessionAgentResumeOrigin | undefined {
	const state = statesByScope.get(scopeKey);
	if (!state) {
		return undefined;
	}
	const generation = state.publicationGeneration;
	return {
		capture: (input) => {
			const handle: PendingCursorSessionAgentResumeHandle = {
				runtime: input.runtime,
				agentId: input.agentId,
				poolKey: input.poolKey,
				sendState: { ...input.sendState },
				storeIdentity: { ...input.storeIdentity },
			};
			return {
				publish: () => {
					if (state.publicationGeneration === generation && isValidLocalAgentIdFormat(handle.agentId)) {
						state.pendingPublication = handle;
					}
				},
			};
		},
	};
}

function buildResumeCleanupCandidates(
	sessionFile: string | undefined,
	previousHandle: CursorSessionAgentResumeEntryData | undefined,
	pendingAgentId: string,
): CursorSessionAgentCleanupCandidate[] | undefined {
	if (
		sessionFile === undefined ||
		sessionFile.length === 0 ||
		previousHandle === undefined ||
		previousHandle.agentId === pendingAgentId
	) {
		return undefined;
	}
	return [
		{
			agentId: previousHandle.agentId,
			storeIdentity: { ...previousHandle.storeIdentity },
		},
	];
}

function flushPendingCursorSessionAgentResumeHandle(
	branch: readonly SessionEntry[],
	state: CursorSessionResumeState,
): void {
	restoreFromBranch(branch, branch, state);
	const pending = state.pendingPublication;
	state.pendingPublication = undefined;
	if (!pending || !state.appendEntry) {
		return;
	}
	const previousHandle = state.activeHandle ?? state.lastBranchHandle;
	const cleanupCandidates = buildResumeCleanupCandidates(state.sessionFile, previousHandle, pending.agentId);
	const data: CursorSessionAgentResumeEntryData = {
		version: RESUME_ENTRY_VERSION,
		runtime: pending.runtime,
		agentId: pending.agentId,
		scopeKey: state.scopeKey,
		...(state.sessionFile !== undefined && state.sessionFile.length > 0 ? { sessionFile: state.sessionFile } : {}),
		...(state.sessionId !== undefined && state.sessionId.length > 0 ? { sessionId: state.sessionId } : {}),
		cwd: state.cwd,
		...(state.repoRoot !== undefined && state.repoRoot.length > 0 ? { repoRoot: state.repoRoot } : {}),
		poolKey: pending.poolKey,
		branchPathHash: state.branchPathHash,
		compactionGeneration: state.compactionGeneration,
		sendState: { ...pending.sendState },
		createdAt: new Date().toISOString(),
		storeIdentity: { ...pending.storeIdentity },
		...(cleanupCandidates ? { cleanupCandidates } : {}),
	};
	try {
		state.appendEntry<CursorSessionAgentResumeEntryData>(CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE, data);
		state.activeHandle = data;
	} catch {
		// Resume persistence is an optimization; a failed custom-entry append must not fail the completed turn.
	}
}

interface CursorSessionAgentResumeExtensionApi {
	appendEntry: ExtensionAPI["appendEntry"];
	on: ExtensionAPI["on"];
}

export function registerCursorSessionAgentResume(pi: CursorSessionAgentResumeExtensionApi): void {
	const scope = getCursorSessionScopeSnapshot(pi);
	const state = createResumeState(scope.persistentScopeKey ?? scope.scopeKey);
	state.appendEntry = pi.appendEntry;
	const restoreFromSessionManager = (sessionManager: {
		getBranch: () => SessionEntry[];
		getEntries: () => SessionEntry[];
	}): void => {
		const branch = sessionManager.getBranch();
		const entries = sessionManager.getEntries();
		restoreFromBranch(branch, entries.length > 0 ? entries : branch, state);
	};
	pi.on("session_start", (_event, ctx) => {
		cancelResumePublication(state);
		const key = state.runtimeScopeKey ?? state.scopeKey;
		if (statesByScope.get(key) === state) {
			statesByScope.delete(key);
		}
		const currentScope = getCursorSessionScopeSnapshot(pi);
		state.runtimeScopeKey = currentScope.scopeKey;
		state.scopeKey = currentScope.persistentScopeKey ?? currentScope.scopeKey;
		statesByScope.set(currentScope.scopeKey, state);
		state.sessionFile = ctx.sessionManager.getSessionFile();
		state.sessionId = ctx.sessionManager.getSessionId();
		state.cwd = ctx.cwd;
		state.repoRoot = resolveCursorSessionRepoRoot(ctx.cwd);
		state.unownedUserEntryIds = new Set(
			ctx.sessionManager
				.getBranch()
				.flatMap((entry) => (entry.type === "message" && entry.message.role === "user" ? [entry.id] : [])),
		);
		restoreFromSessionManager(ctx.sessionManager);
	});
	pi.on("before_agent_start", (_event, ctx) => {
		restoreFromSessionManager(ctx.sessionManager);
	});
	pi.on("turn_end", (_event, ctx) => {
		flushPendingCursorSessionAgentResumeHandle(ctx.sessionManager.getBranch(), state);
	});
	pi.on("session_tree", (_event, ctx) => {
		cancelResumePublication(state);
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type === "message" && entry.message.role === "user") {
				state.unownedUserEntryIds.add(entry.id);
			}
		}
		restoreFromSessionManager(ctx.sessionManager);
	});
	pi.on("session_before_compact", () => {
		cancelResumePublication(state);
	});
	pi.on("session_compact_failed", () => {
		cancelResumePublication(state);
	});
	pi.on("session_compact", (event, ctx) => {
		cancelResumePublication(state);
		const branch = ctx.sessionManager.getBranch();
		if (branch.length > 0) {
			restoreFromSessionManager(ctx.sessionManager);
			return;
		}
		state.activeHandle = undefined;
		state.lastBranchHandle = undefined;
		state.compactionGeneration += 1;
		state.branchPathHash = hashBranchStep(state.branchPathHash, event.compactionEntry);
	});
	pi.on("session_shutdown", () => {
		const key = state.runtimeScopeKey ?? state.scopeKey;
		if (statesByScope.get(key) === state) {
			statesByScope.delete(key);
		}
		state.appendEntry = undefined;
		cancelResumePublication(state);
	});
}

/** Binds state for a scope key without an extension registration, as session_start would. */
function setStateForTests(
	next: Partial<CursorSessionResumeState> & Pick<CursorSessionResumeState, "scopeKey">,
): CursorSessionResumeState {
	const key = next.runtimeScopeKey ?? next.scopeKey;
	const state = statesByScope.get(key) ?? createResumeState(next.scopeKey);
	Object.assign(state, next);
	statesByScope.set(key, state);
	return state;
}

export const __testUtils = {
	EMPTY_BRANCH_HASH,
	hashBranchStep,
	reset: (): void => statesByScope.clear(),
	set: setStateForTests,
	stateFor: (scopeKey: string): CursorSessionResumeState | undefined => statesByScope.get(scopeKey),
};
