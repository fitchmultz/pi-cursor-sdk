import type { Context } from "@earendil-works/pi-ai";
import { getCursorConversationMessages, resolveCursorPiContext } from "./cursor-pi-context.js";
import type { AgentModeOption, AgentOptions, ModelSelection, SDKAgent } from "@cursor/sdk";
import { configureCursorSdkHttp1 } from "./cursor-http1.js";
import { installCursorMcpToolTimeoutOverride } from "./cursor-mcp-timeout-override.js";
import { ensureCursorRipgrepPath } from "./cursor-ripgrep-path.js";
import { installCursorSdkOutputFilter, suppressCursorSdkOutput } from "./cursor-sdk-output-filter.js";
import {
	acquireSessionCursorAgent,
	buildCursorSessionSendPrompt,
	planCursorSessionSend,
	resetSessionCursorAgent,
	type CursorSessionSendPlan,
} from "./cursor-session-agent.js";
import type { CursorPiBridgeToolRequest } from "./cursor-pi-tool-bridge.js";
import { buildCursorPrompt, estimateCursorPromptTokens, getCursorPendingInput } from "./context.js";
import type { CursorBackgroundFollowUp } from "./cursor-live-run-steering.js";
import { cursorHistoryContext } from "./cursor-request-provenance.js";
import { getCursorPromptOptions } from "./cursor-usage-accounting.js";
import { getActiveContextToolNames } from "./cursor-context-tools.js";
import type { CursorLiveRun } from "./cursor-live-run-coordinator.js";
import {
	abandonSessionCursorAgent,
	createCursorNativeReplayId,
	cursorLiveRuns,
	getActiveCursorLiveRunForCurrentScope,
} from "./cursor-provider-live-run-drain.js";
import { getCursorProviderAgentModeOrThrow, getEffectiveFastForModelId } from "./cursor-state.js";
import { resolveEffectiveCursorConfig } from "./cursor-runtime-state.js";
import type { CursorResolvedSdkConfig } from "./cursor-config.js";
import { buildCursorCustomSubagentDefinitions } from "./cursor-custom-subagent-definitions.js";
import { buildCursorModelSelection, invalidateCursorModelMetadataForCredential } from "./model-discovery.js";
import { getEffectiveCursorSettingSources } from "./cursor-setting-sources.js";
import {
	formatCursorCloudPreflightError,
	buildCursorCloudAgentOptions,
	preflightCursorCloudRuntime,
} from "./cursor-cloud-options.js";
import { inspectCursorCloudLocalState } from "./cursor-cloud-local-state.js";
import { getCursorSessionProjectTrusted } from "./cursor-session-scope.js";
import { resolveCursorPiToolBridgeEnabled } from "./cursor-pi-tool-bridge-env.js";
import { buildCursorToolManifestText, resolveCursorToolManifestEnabled } from "./cursor-tool-manifest.js";
import { isCursorNativeToolDisplayRuntimeEnabled } from "./cursor-native-tool-display-state.js";
import { createCursorCloudLifecyclePersistenceError } from "./cursor-cloud-lifecycle.js";
import { fingerprintApiKey } from "./model-list-cache.js";
import { CursorSdkTurnCoordinator } from "./cursor-provider-turn-coordinator.js";
import { loadCursorSdk } from "./cursor-sdk-runtime.js";
import type {
	CloudCursorProviderTurnPrepareResult,
	CursorProviderTurnLifecycle,
	CursorProviderTurnPrepareResult,
	CursorProviderTurnRunnerParams,
	LocalCursorProviderTurnPrepareResult,
} from "./cursor-provider-turn-types.js";
import type { CursorSdkEventDebugSink } from "./cursor-sdk-event-debug.js";
import type { SessionCursorAgentLease } from "./cursor-session-agent.js";
import { assertCursorNativeToolsRuntime } from "./cursor-native-tools.js";
import { prepareCursorSummaryProviderTurn } from "./cursor-provider-turn-summary.js";

export interface PrepareCursorProviderTurnParams {
	params: CursorProviderTurnRunnerParams;
	backgroundFollowUp?: CursorBackgroundFollowUp | undefined;
	cwd: string;
	resolvedApiKey: string;
	teamId?: number | undefined;
	sdkEventDebug: CursorSdkEventDebugSink | undefined;
	throwIfAborted: () => void;
	/** Snapshot resolved once by the runner before draining; reused unchanged through prepare. */
	resolvedConfig: CursorResolvedSdkConfig;
	/** Snapshotted before drain/acquisition, never re-read during creation/resume. */
	nativeToolsEnabled: boolean;
}

interface PrepareCursorProviderTurnContext extends PrepareCursorProviderTurnParams {
	billingFingerprint: string;
	agentMode: AgentModeOption;
	selection: ModelSelection;
	fastEnabled: boolean | undefined;
	agents: AgentOptions["agents"];
	customSubagentNames: string[] | undefined;
}

function buildCursorCloudPromptContext(
	context: Context,
	handoff: "fresh" | "bootstrap" | "never",
	nativeSourceRoles?: readonly string[],
): Context {
	if (handoff === "bootstrap") {
		return context;
	}
	// Fresh cloud runs omit history, not the current Pi instructions. Replay before
	// selecting the user message, otherwise transcript-only inputs lose the prompt.
	const current = resolveCursorPiContext(context);
	const messages = getCursorConversationMessages(context);
	if (nativeSourceRoles) {
		const { start } = getCursorPendingInput(messages, nativeSourceRoles);
		return { ...current, messages: messages.slice(start) };
	}
	const user = messages.findLast((message) => message.role === "user");
	return { ...current, messages: user ? [user] : messages.slice(-1) };
}

const CLOUD_SEND_PLAN: CursorSessionSendPlan = { mode: "bootstrap", resetAgent: false, reason: "initial" };

export function resolveCursorProviderTurnConfig(
	cwd: string,
	projectTrusted = getCursorSessionProjectTrusted(),
	scopeKey?: string,
) {
	return resolveEffectiveCursorConfig({ cwd, projectTrusted, scopeKey });
}

function buildCloudCursorProviderTurnLifecycle(agent: SDKAgent): CursorProviderTurnLifecycle {
	return {
		trackRunCompletion: () => undefined,
		commitSend: () => undefined,
		abandon: async () => undefined,
		dispose: async () => {
			await agent[Symbol.asyncDispose]?.();
		},
	};
}

function buildLocalCursorProviderTurnLifecycle(
	lease: SessionCursorAgentLease,
	scopeKey: string,
): CursorProviderTurnLifecycle {
	return {
		trackRunCompletion: (completion) => lease.trackRunCompletion(completion),
		commitSend: (context, bootstrapped) => lease.commitSend(context, bootstrapped),
		abandon: () => abandonSessionCursorAgent(scopeKey),
		dispose: async () => undefined,
	};
}

async function prepareCursorCloudProviderTurn(
	prepareParams: PrepareCursorProviderTurnContext,
): Promise<CloudCursorProviderTurnPrepareResult> {
	const {
		params,
		cwd,
		resolvedApiKey,
		sdkEventDebug,
		throwIfAborted,
		resolvedConfig,
		agentMode,
		selection,
		fastEnabled,
		agents,
		customSubagentNames,
	} = prepareParams;
	const { model, context, options } = params;

	let restoreCursorSdkOutputFilter: (() => void) | undefined;
	let cloudAgentForCleanup: SDKAgent | undefined;
	let completed = false;

	try {
		const localState = resolvedConfig.cloud.allowLocalState.value
			? ({ insideGitRepo: false } as const)
			: await inspectCursorCloudLocalState(cwd, {
					repo: resolvedConfig.cloud.repo.value,
					branch: resolvedConfig.cloud.branch.value,
					signal: options?.signal,
				});
		throwIfAborted();
		const preflight = preflightCursorCloudRuntime({
			resolvedConfig,
			localState,
			hasPriorContext: getCursorConversationMessages(context).length > 1,
		});
		if (!preflight.ok) {
			throw new Error(formatCursorCloudPreflightError(preflight));
		}
		if (getActiveCursorLiveRunForCurrentScope(params.scope.scopeKey)) {
			throw new Error(
				"Cursor cloud runtime cannot start while a local Cursor live run is pending; finish or abort the local run, then retry.",
			);
		}

		const { Agent } = await loadCursorSdk();
		restoreCursorSdkOutputFilter = installCursorSdkOutputFilter();
		const promptContext = buildCursorCloudPromptContext(
			context,
			resolvedConfig.cloud.contextHandoff.value,
			params.request.nativeSourceRoles,
		);
		const nativeSourceRoles = params.request.nativeSourceRoles;
		const promptOptions = {
			...getCursorPromptOptions(model),
			nativeSourceRoles: nativeSourceRoles?.slice(
				nativeSourceRoles.length - getCursorConversationMessages(promptContext).length,
			),
			agentMode,
			includePiBridgeGuidance: false,
			includePiAskQuestionGuidance: false,
		};
		const prompt = buildCursorPrompt(promptContext, promptOptions);
		const promptInputTokens = estimateCursorPromptTokens(prompt, promptOptions);
		const agent = await suppressCursorSdkOutput(() =>
			Agent.create(
				buildCursorCloudAgentOptions({
					apiKey: resolvedApiKey,
					teamId: prepareParams.teamId,
					modelSelection: selection,
					agentMode,
					resolvedConfig,
					name: params.scope.sessionName,
					agents,
				}),
			),
		);
		cloudAgentForCleanup = agent;
		if (!params.recordCloudLifecycle({ agentId: agent.agentId }, resolvedApiKey, prepareParams.teamId)) {
			throw createCursorCloudLifecyclePersistenceError(agent.agentId, "intent", undefined, resolvedApiKey);
		}
		sdkEventDebug?.recordProviderMeta({ runtime: "cloud", cloudAgentId: agent.agentId, phase: "agent_created" });
		throwIfAborted();

		const textDeltas: string[] = [];
		const nativeReplayId = createCursorNativeReplayId();
		const turnCoordinator = new CursorSdkTurnCoordinator({
			stream: params.stream,
			partial: params.partial,
			cwd,
			resolvedApiKey,
			useNativeToolReplay: false,
			nativeReplayId,
			textDeltas,
			debugRecorder: sdkEventDebug,
		});
		sdkEventDebug?.recordProviderMeta({
			runtime: "cloud",
			cloudAgentId: agent.agentId,
			model: {
				id: model.id,
				provider: model.provider,
				api: model.api,
				reasoning: options?.reasoning ?? "off",
				fastEnabled,
				selection,
			},
			contextHandoff: resolvedConfig.cloud.contextHandoff.value,
			sendPlan: CLOUD_SEND_PLAN,
			promptOptions,
			agentMode,
			localForce: false,
			...(customSubagentNames ? { customSubagentNames } : {}),
		});

		completed = true;
		cloudAgentForCleanup = undefined;
		return {
			runtimeTarget: "cloud",
			teamId: prepareParams.teamId,
			execution: "conversation",
			recordCloudLifecycle: params.recordCloudLifecycle,
			agent,
			cwd,
			payload: {
				text: prompt.text,
				...(prompt.images.length > 0 ? { images: prompt.images } : {}),
			},
			meta: {
				sendPlan: CLOUD_SEND_PLAN,
				prompt,
				bootstrap: true,
				promptInputTokens,
				useNativeToolReplay: false,
				bridgeEnabled: false,
				nativeReplayId,
				agentMode,
				modelSelection: selection,
			},
			contextWindowAgentId: agent.agentId,
			textDeltas,
			restoreCursorSdkOutputFilter,
			lifecycle: buildCloudCursorProviderTurnLifecycle(agent),
			runtime: { kind: "direct", turnCoordinator },
		};
	} finally {
		if (!completed) {
			await cloudAgentForCleanup?.[Symbol.asyncDispose]?.().catch(() => undefined);
			restoreCursorSdkOutputFilter?.();
		}
	}
}

async function prepareCursorLocalProviderTurn(
	prepareParams: PrepareCursorProviderTurnContext,
): Promise<LocalCursorProviderTurnPrepareResult> {
	const {
		params,
		cwd,
		resolvedApiKey,
		sdkEventDebug,
		throwIfAborted,
		resolvedConfig,
		agentMode,
		selection,
		fastEnabled,
		agents,
		customSubagentNames,
		nativeToolsEnabled,
	} = prepareParams;
	const { model, context, options } = params;

	let restoreCursorSdkOutputFilter: (() => void) | undefined;
	let sessionAgentScopeKey: string | undefined;
	let liveRun: CursorLiveRun | undefined;
	let completed = false;

	try {
		ensureCursorRipgrepPath();
		const localSafety = {
			autoReview: resolvedConfig.local.autoReview.value,
			sandboxEnabled: resolvedConfig.local.sandboxEnabled.value,
		};
		const sdk = await loadCursorSdk();
		const { Agent } = sdk;
		const useHttp1ForAgent = configureCursorSdkHttp1(sdk, resolvedConfig.local.useHttp1ForAgent);

		installCursorMcpToolTimeoutOverride();
		restoreCursorSdkOutputFilter = installCursorSdkOutputFilter();
		const settingSources = getEffectiveCursorSettingSources();
		const queuedBridgeRequestsBeforeLiveRun: CursorPiBridgeToolRequest[] = [];
		let liveRunForBridgeQueue: CursorLiveRun | undefined;

		const sessionAgentAcquireParams = {
			scope: params.scope,
			bridge: params.bridge,
			apiKey: resolvedApiKey,
			teamId: prepareParams.teamId,
			agentMode,
			cwd,
			modelSelection: selection,
			settingSources,
			localSafety,
			agents,
			nativeToolsEnabled,
			localResume: resolvedConfig.local.resume.value,
			storeRoot: resolvedConfig.local.storeRoot.value,
			useHttp1ForAgent,
			debugRecorder: sdkEventDebug,
			onBridgeToolRequest: (request: CursorPiBridgeToolRequest) => {
				if (liveRunForBridgeQueue?.resources.kind === "open") {
					cursorLiveRuns.queueEvent(liveRunForBridgeQueue, { type: "bridge-tool", request });
				} else {
					queuedBridgeRequestsBeforeLiveRun.push(request);
				}
			},
			createAgent: (createOptions: Parameters<typeof Agent.create>[0]) =>
				suppressCursorSdkOutput(() => Agent.create(createOptions)),
		};
		let sessionAgentLease = await acquireSessionCursorAgent(sessionAgentAcquireParams);
		sessionAgentScopeKey = sessionAgentLease.scopeKey;
		throwIfAborted();

		let bridgeToolNames = new Set(sessionAgentLease.bridgeRun?.snapshot.tools.map((tool) => tool.mcpToolName) ?? []);
		let includePiBridgeGuidance = bridgeToolNames.size > 0;
		const buildPromptOptions = (plan: ReturnType<typeof planCursorSessionSend>) => {
			const promptOptions = {
				...getCursorPromptOptions(model),
				nativeSourceRoles: params.request.nativeSourceRoles,
				agentMode,
				nativeToolsEnabled,
				includePiBridgeGuidance,
				includePiAskQuestionGuidance: false,
			};
			if (plan.mode !== "bootstrap" || !resolveCursorToolManifestEnabled()) {
				return promptOptions;
			}
			return {
				...promptOptions,
				toolManifest: buildCursorToolManifestText({
					nativeToolsEnabled,
					bridgeSnapshot: sessionAgentLease.bridgeRun?.snapshot,
					piBridgeEnabled: resolveCursorPiToolBridgeEnabled(),
					includePiBridgeGuidance,
				}),
			};
		};
		const { backgroundFollowUp } = prepareParams;
		const history = cursorHistoryContext(context, params.request);
		let sendPlan = planCursorSessionSend(
			sessionAgentLease.sendState,
			history,
			params.request.nativeSourceRoles,
			backgroundFollowUp?.persistedIndexes,
		);
		if (sessionAgentLease.created && sessionAgentLease.resumed && sendPlan.mode === "incremental") {
			sendPlan = { mode: "bootstrap", resetAgent: false, reason: "process_resume" };
		}
		if (sendPlan.resetAgent) {
			await resetSessionCursorAgent(sessionAgentScopeKey);
			sessionAgentLease = await acquireSessionCursorAgent({ ...sessionAgentAcquireParams, forceCreate: true });
			sessionAgentScopeKey = sessionAgentLease.scopeKey;
			bridgeToolNames = new Set(sessionAgentLease.bridgeRun?.snapshot.tools.map((tool) => tool.mcpToolName) ?? []);
			includePiBridgeGuidance = bridgeToolNames.size > 0;
			sendPlan = planCursorSessionSend(sessionAgentLease.sendState, history, params.request.nativeSourceRoles);
		}
		const promptOptions = buildPromptOptions(sendPlan);
		const bootstrap = sendPlan.mode === "bootstrap";
		const prompt = buildCursorSessionSendPrompt(
			backgroundFollowUp ? history : context,
			promptOptions,
			sendPlan,
			backgroundFollowUp,
		);
		const agent = sessionAgentLease.agent;
		const bridgeRun = sessionAgentLease.bridgeRun;
		const sendPayload = {
			text: prompt.text,
			...(prompt.images.length > 0 ? { images: prompt.images } : {}),
		};
		const sessionBridgeRun = bridgeRun;
		const promptInputTokens = estimateCursorPromptTokens(prompt, promptOptions);
		const useNativeToolReplay = isCursorNativeToolDisplayRuntimeEnabled(params.nativeDisplay);
		const activeToolNames = getActiveContextToolNames(context);
		sdkEventDebug?.recordProviderMeta({
			model: {
				id: model.id,
				provider: model.provider,
				api: model.api,
				reasoning: options?.reasoning ?? "off",
				fastEnabled,
				selection,
			},
			settingSources: settingSources ?? null,
			sendState: sessionAgentLease.sendState,
			sendPlan,
			promptOptions,
			toolManifestEnabled: resolveCursorToolManifestEnabled(),
			agentMode,
			localForce: resolvedConfig.local.force.value,
			localResume: resolvedConfig.local.resume.value,
			...(nativeToolsEnabled ? {} : { nativeToolsEnabled: false, tools: ["mcp"] }),
			resumedAgent: sessionAgentLease.resumed,
			activeToolNames: activeToolNames ? [...activeToolNames] : [],
			sessionAgentScopeKey,
			bridgeRunId: bridgeRun?.id,
			...(customSubagentNames ? { customSubagentNames } : {}),
		});
		const nativeReplayId = createCursorNativeReplayId();
		const textDeltas: string[] = [];
		const useLiveRun = useNativeToolReplay || bridgeRun !== undefined;
		liveRun = useLiveRun
			? cursorLiveRuns.start({
					id: useNativeToolReplay ? nativeReplayId : (bridgeRun?.id ?? nativeReplayId),
					agent,
					seenBackground: backgroundFollowUp?.seen,
					nativeToolsEnabled,
					sandboxEnabled: localSafety.sandboxEnabled,
					teamId: prepareParams.teamId,
					billingFingerprint: prepareParams.billingFingerprint,
					bridgeRun,
					sessionBridgeRun,
					sessionAgentScopeKey,
					promptInputTokens,
					textDeltas,
					debugRecorder: sdkEventDebug,
					nativeDisplay: params.nativeDisplay,
				})
			: undefined;
		if (liveRun) {
			liveRunForBridgeQueue = liveRun;
			for (const request of queuedBridgeRequestsBeforeLiveRun.splice(0)) {
				cursorLiveRuns.queueEvent(liveRun, { type: "bridge-tool", request });
			}
		}
		const turnCoordinator = new CursorSdkTurnCoordinator({
			stream: params.stream,
			partial: params.partial,
			cwd,
			resolvedApiKey,
			liveRun,
			useNativeToolReplay,
			activeToolNames,
			registeredToolNames: params.nativeDisplay
				? new Set(params.nativeDisplay.registeredNativeToolSources.keys())
				: undefined,
			nativeReplayId,
			textDeltas,
			debugRecorder: sdkEventDebug,
		});

		completed = true;
		return {
			runtimeTarget: "local",
			execution: "conversation",
			store: sessionAgentLease.store,
			storeIdentity: sessionAgentLease.storeIdentity,
			agent,
			cwd,
			payload: sendPayload,
			meta: {
				sendPlan,
				prompt,
				bootstrap,
				promptInputTokens,
				useNativeToolReplay,
				bridgeEnabled: bridgeRun !== undefined,
				nativeReplayId,
				agentMode,
				modelSelection: selection,
				...(sessionAgentLease.resumeNotice ? { resumeNotice: sessionAgentLease.resumeNotice } : {}),
			},
			contextWindowAgentId: agent.agentId,
			textDeltas,
			sessionAgentScopeKey,
			sessionAgentLease,
			localForce: resolvedConfig.local.force,
			restoreCursorSdkOutputFilter,
			lifecycle: buildLocalCursorProviderTurnLifecycle(sessionAgentLease, sessionAgentScopeKey),
			runtime: liveRun ? { kind: "live", liveRun, turnCoordinator } : { kind: "direct", turnCoordinator },
		};
	} finally {
		if (!completed) {
			if (liveRun?.resources.kind === "open") {
				await cursorLiveRuns
					.release(liveRun)
					.catch(() => abandonSessionCursorAgent(sessionAgentScopeKey).catch(() => undefined));
			} else {
				await abandonSessionCursorAgent(sessionAgentScopeKey).catch(() => undefined);
			}
			restoreCursorSdkOutputFilter?.();
		}
	}
}

/** Resolves the runtime target from the caller-supplied snapshot and dispatches to the owning branch. */
export async function prepareCursorProviderTurn(
	prepareParams: PrepareCursorProviderTurnParams,
): Promise<CursorProviderTurnPrepareResult> {
	const { params, resolvedConfig } = prepareParams;
	const { model, options } = params;
	assertCursorNativeToolsRuntime(resolvedConfig.runtime.value, prepareParams.nativeToolsEnabled);

	const billingFingerprint = fingerprintApiKey(prepareParams.resolvedApiKey, prepareParams.teamId);
	invalidateCursorModelMetadataForCredential(billingFingerprint, prepareParams.teamId);
	const fastEnabled =
		resolvedConfig.runtime.value === "cloud"
			? undefined
			: getEffectiveFastForModelId(model.id, params.scope.settingsScopeKey ?? params.scope.scopeKey);
	const selection = buildCursorModelSelection(model.id, options?.reasoning ?? "off", fastEnabled);
	// Only a receipt-less call has to be kept away from tools. A receipt-backed compaction
	// or tree request is an ordinary owned turn, and cloud already served those on the
	// conversation path, so the guard below must not touch them.
	if (params.request.receiptless && resolvedConfig.runtime.value !== "local") {
		throw new Error(
			"Cursor receipt-less side calls are only served on the local runtime; Cursor Cloud has no tool-less turn. Select local runtime or route the call to another provider.",
		);
	}
	// A receiptless side call has no tool surface and no pooled agent, so it takes the
	// summary path even though its purpose is "normal".
	if (resolvedConfig.runtime.value === "local" && (params.request.purpose !== "normal" || params.request.receiptless)) {
		return prepareCursorSummaryProviderTurn(prepareParams, selection);
	}
	const agentMode = getCursorProviderAgentModeOrThrow(params.scope.scopeKey);
	const agents = buildCursorCustomSubagentDefinitions(resolvedConfig.subagents.value);
	const customSubagentNames = agents ? Object.keys(agents) : undefined;
	const context: PrepareCursorProviderTurnContext = {
		...prepareParams,
		billingFingerprint,
		agentMode,
		selection,
		fastEnabled,
		agents,
		customSubagentNames,
	};

	return resolvedConfig.runtime.value === "cloud"
		? prepareCursorCloudProviderTurn(context)
		: prepareCursorLocalProviderTurn(context);
}
