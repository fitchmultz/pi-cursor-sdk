import type { LocalAgentStore, RunError, SDKAgent } from "@cursor/sdk";
import { loadCursorTranscriptWebToolCallsAfterOffset } from "./cursor-agent-message-web-tools.js";
import {
	collectCursorCloudRunReport,
	formatCursorCloudRunReport,
	type CursorCloudRunReport,
} from "./cursor-cloud-reporting.js";
import { getCheckpointContextWindow, saveCachedContextWindow } from "./context-window-cache.js";
import { scrubSensitiveText } from "./cursor-sensitive-text.js";
import type { CursorSdkEventDebugSink } from "./cursor-sdk-event-debug.js";
import type { CursorSdkTurnCoordinator } from "./cursor-provider-turn-coordinator.js";
import {
	isCursorRunFinishedSuccessfully,
	resolveCursorRunOutcome,
	type CursorRunOutcome,
} from "./cursor-provider-run-outcome.js";
import type { StartedCursorProviderTurn } from "./cursor-provider-turn-types.js";
import { loadCursorSdk } from "./cursor-sdk-runtime.js";
import { resolveCursorLocalRunTerminalError } from "./cursor-local-run-terminal-error.js";

export async function cacheSdkContextWindow(
	agentId: string,
	modelId: string,
	cwd?: string,
	store?: LocalAgentStore,
): Promise<void> {
	try {
		const { createAgentPlatform } = await loadCursorSdk();
		const platform = await createAgentPlatform(
			(cwd !== undefined && cwd.length > 0) || store !== undefined
				? {
						...(cwd !== undefined && cwd.length > 0 ? { workspaceRef: cwd, scopedWorkspaceRef: cwd } : {}),
						...(store !== undefined ? { localStore: store } : {}),
					}
				: undefined,
		);
		const checkpoint = await platform.checkpointStore.loadLatest(agentId);
		const contextWindow = getCheckpointContextWindow(checkpoint);
		if (contextWindow !== undefined && contextWindow > 0) {
			saveCachedContextWindow(modelId, contextWindow);
		}
	} catch {
		// Context-window cache failures must not affect response streaming.
	}
}

export interface BuildCursorRunOutcomeParams {
	waitResult: Awaited<ReturnType<Awaited<ReturnType<SDKAgent["send"]>>["wait"]>>;
	prepared: StartedCursorProviderTurn;
	signal?: AbortSignal | undefined;
	runResultFallback?: string | undefined;
	runErrorFallback?: RunError | undefined;
	resolvedApiKey?: string | undefined;
	optionsApiKey?: string | undefined;
}

export function buildCursorRunOutcomeFromWait(params: BuildCursorRunOutcomeParams): CursorRunOutcome {
	const { waitResult, prepared } = params;
	const { turnCoordinator, liveRun } = prepared.runtime;
	const { textDeltas } = prepared;
	return resolveCursorRunOutcome({
		waitResult,
		signalAborted: params.signal?.aborted,
		textDeltas: liveRun?.textDeltas ?? textDeltas,
		emittedText: liveRun?.emittedText ?? textDeltas.join(""),
		planTextCandidate: turnCoordinator.planTextCandidate,
		selectFinalTextOptions: liveRun ? undefined : { allowPartialPrefix: true },
		runResultFallback: params.runResultFallback,
		runErrorFallback: params.runErrorFallback,
		resolvedApiKey: params.resolvedApiKey,
		optionsApiKey: params.optionsApiKey,
		runtimeTarget: prepared.runtimeTarget,
	});
}

async function replayCursorTranscriptWebToolCalls(
	agentId: string,
	cwd: string,
	messageOffset: number | undefined,
	turnStore: LocalAgentStore,
	turnCoordinator: CursorSdkTurnCoordinator,
	sdkEventDebug: CursorSdkEventDebugSink | undefined,
): Promise<void> {
	try {
		const transcriptToolCalls = await loadCursorTranscriptWebToolCallsAfterOffset({
			agentId,
			cwd,
			offset: messageOffset,
			store: turnStore,
		});
		if (transcriptToolCalls.length === 0) {
			return;
		}
		sdkEventDebug?.recordCoordinatorEvent("cursor-transcript-web-tools", {
			agentId,
			messageOffset,
			count: transcriptToolCalls.length,
		});
		turnCoordinator.handleTranscriptCompletedToolCalls(transcriptToolCalls);
	} catch (error) {
		sdkEventDebug?.recordError("cursor_transcript_web_tools", error);
	}
}

function scrubCursorCloudReportingError(error: unknown, apiKey: string | undefined): Error {
	return new Error(scrubSensitiveText(error instanceof Error ? error.message : String(error), apiKey));
}

function recordCursorCloudReportingError(
	sdkEventDebug: CursorSdkEventDebugSink | undefined,
	error: unknown,
	apiKey: string | undefined,
): void {
	try {
		sdkEventDebug?.recordError("cloud_run_report", scrubCursorCloudReportingError(error, apiKey));
	} catch {
		// Debug reporting must never affect provider execution.
	}
}

export interface AwaitFinalizeCursorRunOutcomeParams {
	run: Awaited<ReturnType<SDKAgent["send"]>>;
	prepared: StartedCursorProviderTurn;
	cursorAgentMessageOffset: number | undefined;
	modelId: string;
	signal?: AbortSignal | undefined;
	runResultFallback?: string | undefined;
	runErrorFallback?: RunError | undefined;
	resolvedApiKey?: string | undefined;
	optionsApiKey?: string | undefined;
	sdkEventDebug?: CursorSdkEventDebugSink | undefined;
	waitResult?: Awaited<ReturnType<Awaited<ReturnType<SDKAgent["send"]>>["wait"]>>;
	cacheContextWindow?: boolean;
	/** Session agent id for checkpoint cache; defaults to run.agentId when omitted. */
	contextWindowAgentId?: string;
}

export interface FinalizedCursorRunOutcome {
	outcome: CursorRunOutcome;
	displayOnlyTraceBlock?: string | undefined;
}

/**
 * Attempts the turn's terminal accounting once and returns the billing observation it recorded.
 * Undefined means no observation was recorded here: the terminal was already attempted, or
 * persistence failed and was reported as incomplete accounting without changing the provider result.
 */
export async function recordCursorProviderTerminalUsage(
	prepared: StartedCursorProviderTurn,
	status: "success" | "error" | "abort",
	waitUsage?: unknown,
): Promise<Awaited<ReturnType<StartedCursorProviderTurn["usage"]["recordTerminal"]>> | undefined> {
	if (prepared.runtime.usageTerminalAttempted === true) {
		return;
	}
	prepared.runtime.usageTerminalAttempted = true;
	try {
		return await prepared.usage.recordTerminal({ status, waitUsage, handleUsage: prepared.runtime.sdkRun?.usage });
	} catch (error) {
		prepared.usage.notePersistenceFailure(error);
		return;
	}
}

function getTerminalUsageStatus(kind: CursorRunOutcome["kind"]): "success" | "error" | "abort" {
	if (kind === "finished") {
		return "success";
	}
	if (kind === "cancelled") {
		return "abort";
	}
	return "error";
}

function resolveCloudReportAgentUsage(
	billing: Awaited<ReturnType<typeof recordCursorProviderTerminalUsage>>,
): Parameters<typeof collectCursorCloudRunReport>[0]["agentUsage"] {
	if (billing === undefined) {
		return undefined;
	}
	return billing.status === "observed-pending-settlement" ? billing.snapshot : null;
}

async function buildCloudDisplayOnlyTraceBlock(
	params: AwaitFinalizeCursorRunOutcomeParams,
	waitResult: Awaited<ReturnType<typeof params.run.wait>>,
	billing: Awaited<ReturnType<typeof recordCursorProviderTerminalUsage>>,
	apiKey: string | undefined,
): Promise<string | undefined> {
	if (params.prepared.runtimeTarget !== "cloud") {
		return undefined;
	}
	let report: CursorCloudRunReport = { agentId: params.run.agentId, runId: params.run.id, branches: [] };
	try {
		report = await collectCursorCloudRunReport({
			agent: params.prepared.agent,
			run: params.run,
			waitResult,
			apiKey,
			teamId: params.prepared.teamId,
			agentUsage: resolveCloudReportAgentUsage(billing),
		});
	} catch (error) {
		recordCursorCloudReportingError(params.sdkEventDebug, error, apiKey);
	}
	try {
		params.prepared.recordCloudLifecycle(report, apiKey, params.prepared.teamId);
	} catch (error) {
		recordCursorCloudReportingError(params.sdkEventDebug, error, apiKey);
	}
	try {
		params.sdkEventDebug?.recordProviderEvent("cloud_run_report", report);
	} catch (error) {
		recordCursorCloudReportingError(params.sdkEventDebug, error, apiKey);
	}
	try {
		return formatCursorCloudRunReport(report, { apiKey });
	} catch (error) {
		recordCursorCloudReportingError(params.sdkEventDebug, error, apiKey);
		return undefined;
	}
}

async function waitForNormalizedCursorRunResult(params: AwaitFinalizeCursorRunOutcomeParams) {
	try {
		const rawWait = params.waitResult ?? (await params.run.wait());
		return resolveCursorLocalRunTerminalError(params.run, rawWait, params.signal?.aborted === true);
	} catch (error) {
		await recordCursorProviderTerminalUsage(params.prepared, params.signal?.aborted === true ? "abort" : "error");
		throw error;
	}
}

function isLocalConversationTurn(
	prepared: AwaitFinalizeCursorRunOutcomeParams["prepared"],
): prepared is Extract<
	AwaitFinalizeCursorRunOutcomeParams["prepared"],
	{ runtimeTarget: "local"; execution: "conversation" }
> {
	return prepared.runtimeTarget === "local" && prepared.execution === "conversation";
}

/** Single wait/finalize path for SDK runs: accounting, replay, incomplete tools, artifacts, context cache. */
export async function awaitFinalizeCursorRunOutcome(
	params: AwaitFinalizeCursorRunOutcomeParams,
): Promise<FinalizedCursorRunOutcome> {
	const apiKey = params.resolvedApiKey ?? params.optionsApiKey;
	const waitResult = await waitForNormalizedCursorRunResult(params);
	const outcome = buildCursorRunOutcomeFromWait({
		waitResult,
		prepared: params.prepared,
		signal: params.signal,
		runResultFallback: params.runResultFallback,
		runErrorFallback: params.runErrorFallback,
		resolvedApiKey: params.resolvedApiKey,
		optionsApiKey: params.optionsApiKey,
	});
	const billing = await recordCursorProviderTerminalUsage(
		params.prepared,
		getTerminalUsageStatus(outcome.kind),
		waitResult.usage,
	);
	const finishedSuccessfully = isCursorRunFinishedSuccessfully(outcome);
	const displayOnlyTraceBlock = finishedSuccessfully
		? await buildCloudDisplayOnlyTraceBlock(params, waitResult, billing, apiKey)
		: undefined;
	try {
		params.sdkEventDebug?.recordWaitResult(waitResult);
	} catch {
		// Debug reporting must never affect provider execution.
	}
	if (isLocalConversationTurn(params.prepared) && finishedSuccessfully) {
		await replayCursorTranscriptWebToolCalls(
			params.run.agentId,
			params.prepared.cwd,
			params.cursorAgentMessageOffset,
			params.prepared.store,
			params.prepared.runtime.turnCoordinator,
			params.sdkEventDebug,
		);
	}
	params.prepared.runtime.turnCoordinator.discardIncompleteStartedToolCalls(outcome.incompleteTools);
	try {
		await params.sdkEventDebug?.captureRunArtifacts(params.run);
	} catch {
		// Debug artifact failures must never affect provider execution.
	}
	if (isLocalConversationTurn(params.prepared) && params.cacheContextWindow !== false) {
		await cacheSdkContextWindow(
			params.contextWindowAgentId ?? params.run.agentId,
			params.modelId,
			params.prepared.cwd,
			params.prepared.store,
		);
	}
	return { outcome, displayOnlyTraceBlock };
}
