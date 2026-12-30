import type {
	Api,
	AssistantMessage,
	AssistantMessageEventStream,
	Context,
	Model,
	StopReason,
	ToolResultMessage,
} from "@earendil-works/pi-ai";
import {
	CursorLiveRunAbortError,
	createCursorLiveRunCoordinator,
	hasTrailingUserMessagesAfterToolResults,
	matchesCursorLiveRunToolResult,
	type CursorLiveRun,
	type CursorLiveRunOutcome,
	type CursorLocalRunPolicy,
} from "./cursor-live-run-coordinator.js";
import { deleteCursorNativeToolDisplay } from "./cursor-native-tool-display-state.js";
import { resetSessionCursorAgent } from "./cursor-session-agent.js";
import { CursorPartialContentEmitter } from "./cursor-partial-content-emitter.js";
import {
	emitCursorLiveQueuedEvent,
	emitCursorLiveRunPendingToolUseTurn,
	emitReleasedCursorLiveRunTurn,
	finishLiveRunDrainTurn,
	type CursorLiveTurnState,
} from "./cursor-provider-live-run-emit.js";
import type { CursorSdkEventDebugRecorder } from "./cursor-sdk-event-debug.js";
import type { CursorRequestProvenance } from "./cursor-request-provenance.js";
import type { CursorBackgroundFollowUp } from "./cursor-live-run-steering.js";

const DEFAULT_CURSOR_NATIVE_REPLAY_IDLE_DISPOSE_MS = 5 * 60 * 1000;
function parseCursorNativeReplayIdleDisposeMs(raw: string | undefined): number {
	if (raw === undefined || raw.length === 0 || /[^0-9]/.test(raw)) {
		return DEFAULT_CURSOR_NATIVE_REPLAY_IDLE_DISPOSE_MS;
	}
	const value = Number(raw);
	return value >= 1 && value <= 2147483647 ? value : DEFAULT_CURSOR_NATIVE_REPLAY_IDLE_DISPOSE_MS;
}
const CURSOR_NATIVE_REPLAY_TOOL_ID_PATTERN = /^(cursor-replay-\d+-\d+)-tool-\d+$/;

let cursorNativeReplayIdleDisposeMsOverride: number | undefined;

/** How a pending run continues for the Pi request that reached it. */
type CursorLiveRunContinuation =
	/** Pi is waiting on the run: its queued output becomes this provider turn. */
	| "replay"
	/** Pi added user input after the run's tool results: that input replaces the run's remaining output. */
	| "replaceWithUserInput";

/** How a provider call proceeds after draining a live run. */
type CursorLiveRunDrainResult =
	/** The stream ended on a toolUse turn; the SDK run stays open for the next Pi turn. */
	| "toolUse"
	/** The stream ended on the run's stop, error or abort event, and the run is released. */
	| "terminal"
	/** Clean completion with undelivered background input: continue this same Pi stream. */
	| CursorBackgroundFollowUp
	/** Nothing was emitted: send this request as a fresh SDK turn. */
	| "continueSend";

/** Debug capture of how a replay turn ended, in Pi stop-reason terms. */
type CursorLiveRunTurnStopReason = Extract<StopReason, "toolUse" | "stop" | "error" | "aborted">;

let cursorNativeReplayCounter = 0;

export async function abandonSessionCursorAgent(scopeKey: string | undefined): Promise<void> {
	if (scopeKey === undefined || scopeKey.length === 0) {
		return;
	}
	await resetSessionCursorAgent(scopeKey);
}

export const cursorLiveRuns = createCursorLiveRunCoordinator({
	getIdleDisposeMs: () =>
		cursorNativeReplayIdleDisposeMsOverride ??
		parseCursorNativeReplayIdleDisposeMs(process.env["PI_CURSOR_LIVE_RUN_IDLE_DISPOSE_MS"]),
	deleteNativeToolDisplay: deleteCursorNativeToolDisplay,
	abandonSessionAgent: (scopeKey) => abandonSessionCursorAgent(scopeKey),
});

export function createCursorNativeReplayId(): string {
	cursorNativeReplayCounter += 1;
	return `cursor-replay-${Date.now()}-${cursorNativeReplayCounter}`;
}

function getCursorNativeReplayIdFromToolCallId(toolCallId: string): string | undefined {
	return CURSOR_NATIVE_REPLAY_TOOL_ID_PATTERN.exec(toolCallId)?.[1];
}

function getPendingCursorLiveRun(context: Context, scopeKey: string): CursorLiveRun | undefined {
	return cursorLiveRuns.getPendingFromContext(context, getCursorNativeReplayIdFromToolCallId, scopeKey);
}

export function getActiveCursorLiveRunForCurrentScope(scopeKey?: string): CursorLiveRun | undefined {
	return cursorLiveRuns.getActiveForScope(scopeKey);
}

/** What a branch change left of the scope's live run: none, kept by the selected branch, or released. */
export type CursorLiveRunBranchDisposition = "none" | "kept" | "released";

/**
 * A run continues only a branch that holds a result of a tool call it issued. Left on another branch, the pre-send
 * scope fallback would replay its output as the answer to the next prompt.
 */
export async function releaseCursorLiveRunOffBranch(
	scopeKey: string,
	branchToolResults: readonly ToolResultMessage[],
): Promise<CursorLiveRunBranchDisposition> {
	const run = cursorLiveRuns.getActiveForScope(scopeKey);
	if (!run) {
		return "none";
	}
	if (
		branchToolResults.some((result) =>
			matchesCursorLiveRunToolResult(run, result, getCursorNativeReplayIdFromToolCallId),
		)
	) {
		return "kept";
	}
	await cursorLiveRuns.release(run);
	return "released";
}

function isRunOpen(run: CursorLiveRun): boolean {
	return run.resources.kind === "open";
}

function assertPendingRunPolicyMatches(run: CursorLiveRun, policy: CursorLocalRunPolicy): void {
	const nativeToolsEnabled = policy.nativeToolsEnabled ?? true;
	if (run.teamId !== policy.teamId) {
		throw new Error(
			"Cursor billing team changed while a local run is pending; restore the prior team to finish it or run /cursor-abort before retrying.",
		);
	}
	// A replay can omit credentials; if supplied, they must identify the original account.
	if (policy.billingFingerprint !== undefined && run.billingFingerprint !== policy.billingFingerprint) {
		throw new Error(
			"Cursor API key changed while a local run is pending; restore the prior key to finish it or run /cursor-abort before retrying.",
		);
	}
	if ((run.nativeToolsEnabled !== false) !== nativeToolsEnabled) {
		throw new Error(
			"Cursor native tool policy changed while a local run is pending; restore the prior policy to finish it or run /cursor-abort before retrying. Already-executed work is not undone.",
		);
	}
	if (run.sandboxEnabled !== policy.sandboxEnabled && run.outcome.kind === "running") {
		throw new Error(
			"Cursor sandbox policy changed while a local run is pending; run /cursor-abort before retrying. Already-executed work is not undone.",
		);
	}
}

function isSettledErrorOutcome(
	outcome: CursorLiveRunOutcome,
): outcome is Extract<CursorLiveRunOutcome, { kind: "cancelled" | "error" }> {
	return outcome.kind === "cancelled" || outcome.kind === "error";
}

async function emitSettledErrorOutcome(
	stream: AssistantMessageEventStream,
	partial: AssistantMessage,
	run: CursorLiveRun,
	turn: CursorLiveTurnState,
	sdkOutcome: Extract<CursorLiveRunOutcome, { kind: "cancelled" | "error" }>,
): Promise<CursorLiveRunTurnStopReason> {
	turn.emitter.closeAll();
	const reason = sdkOutcome.kind === "cancelled" ? "aborted" : "error";
	partial.stopReason = reason;
	partial.errorMessage = sdkOutcome.kind === "cancelled" ? sdkOutcome.abortMessage : sdkOutcome.errorMessage;
	stream.push({ type: "error", reason, error: partial });
	await cursorLiveRuns.release(run);
	return reason;
}

function recordDrainCatchOutcome(error: unknown): {
	outcome: CursorLiveRunTurnStopReason;
	details: Record<string, unknown>;
} {
	if (error instanceof CursorLiveRunAbortError) {
		return { outcome: "aborted", details: { reason: "signal_aborted" } };
	}
	return {
		outcome: "error",
		details: {
			reason: "drain_error",
			errorMessage: error instanceof Error ? error.message : String(error),
		},
	};
}

async function drainQueuedEventsForTurn(input: {
	turn: CursorLiveTurnState;
	stream: AssistantMessageEventStream;
	partial: AssistantMessage;
	model: Model<Api>;
	context: Context;
	run: CursorLiveRun;
	toolResultInputTokens: number;
	options: {
		signal?: AbortSignal | undefined;
		debugRecorder?: CursorSdkEventDebugRecorder | undefined;
		emitter?: CursorPartialContentEmitter;
		occupancyFloor?: number | undefined;
	};
}): Promise<boolean> {
	const { run, turn } = input;
	while (cursorLiveRuns.peekEvent(run)) {
		const batch = await emitCursorLiveRunPendingToolUseTurn(cursorLiveRuns, input);
		if (batch === "toolUse") {
			return true;
		}
		if (batch === "handled") {
			continue;
		}
		const event = cursorLiveRuns.shiftEvent(run);
		if (event && event.type !== "tool" && event.type !== "bridge-tool") {
			emitCursorLiveQueuedEvent(turn, event, run);
		}
	}
	return false;
}

async function runDrainLoopIteration(input: {
	turn: CursorLiveTurnState;
	stream: AssistantMessageEventStream;
	partial: AssistantMessage;
	model: Model<Api>;
	context: Context;
	run: CursorLiveRun;
	toolResultInputTokens: number;
	options: {
		signal?: AbortSignal | undefined;
		debugRecorder?: CursorSdkEventDebugRecorder | undefined;
		emitter?: CursorPartialContentEmitter;
		occupancyFloor?: number | undefined;
	};
}): Promise<
	| {
			done: true;
			result: Exclude<CursorLiveRunDrainResult, "continueSend">;
			outcome: CursorLiveRunTurnStopReason;
			details: Record<string, unknown>;
	  }
	| { done: false }
> {
	const { turn, stream, partial, model, context, run, toolResultInputTokens, options } = input;
	while (cursorLiveRuns.peekEvent(run)) {
		if (await drainQueuedEventsForTurn(input)) {
			return { done: true, result: "toolUse", outcome: "toolUse", details: {} };
		}
	}
	if (!isRunOpen(run)) {
		turn.emitter.closeAll();
		emitReleasedCursorLiveRunTurn(stream, partial);
		return { done: true, result: "terminal", outcome: "aborted", details: { reason: "disposed" } };
	}
	const sdkOutcome = run.outcome;
	if (sdkOutcome.kind === "running") {
		await cursorLiveRuns.waitForProgress(run, options.signal);
		return { done: false };
	}
	if (isSettledErrorOutcome(sdkOutcome)) {
		const outcome = await emitSettledErrorOutcome(stream, partial, run, turn, sdkOutcome);
		return {
			done: true,
			result: "terminal",
			outcome,
			details: sdkOutcome.kind === "cancelled" ? { reason: "cancelled" } : {},
		};
	}
	const finished = await finishLiveRunDrainTurn(cursorLiveRuns, {
		stream,
		partial,
		model,
		context,
		run,
		toolResultInputTokens,
		turn,
		sdkOutcome,
		options,
	});
	if (!finished) {
		return { done: false };
	}
	return {
		done: true,
		result: finished.result,
		outcome: "stop",
		details: finished.finalTextLength !== undefined ? { finalTextLength: finished.finalTextLength } : {},
	};
}

/** Replays a run's queued output as this provider turn, ending on its next tool batch or terminal event. */
export async function drainCursorLiveRunTurn(
	stream: AssistantMessageEventStream,
	partial: AssistantMessage,
	model: Model<Api>,
	context: Context,
	run: CursorLiveRun,
	toolResultInputTokens: number,
	options: {
		signal?: AbortSignal | undefined;
		debugRecorder?: CursorSdkEventDebugRecorder | undefined;
		emitter?: CursorPartialContentEmitter;
		occupancyFloor?: number | undefined;
	} = {},
): Promise<Exclude<CursorLiveRunDrainResult, "continueSend">> {
	const debugRecorder = options.debugRecorder ?? run.debugRecorder;
	debugRecorder?.recordDrainEvent("turn_start", {
		runId: run.id,
		pendingEventCount: cursorLiveRuns.pendingEventCount(run),
		sdkOutcome: run.outcome.kind,
	});
	let outcome: CursorLiveRunTurnStopReason | undefined;
	let outcomeDetails: Record<string, unknown> = {};
	const turn: CursorLiveTurnState = {
		emitter: options.emitter ?? new CursorPartialContentEmitter(stream, partial, -1, true),
		emittedText: "",
	};

	try {
		while (true) {
			const step = await runDrainLoopIteration({
				turn,
				stream,
				partial,
				model,
				context,
				run,
				toolResultInputTokens,
				options,
			});
			if (step.done) {
				outcome = step.outcome;
				outcomeDetails = step.details;
				return step.result;
			}
		}
	} catch (error) {
		// A supplied emitter is still owned by the initial turn, which may flush
		// pending trace events into the same open block on abort.
		if (!options.emitter) {
			turn.emitter.closeAll();
		}
		if (outcome === undefined) {
			const recorded = recordDrainCatchOutcome(error);
			outcome = recorded.outcome;
			outcomeDetails = recorded.details;
		}
		throw error;
	} finally {
		debugRecorder?.recordDrainEvent("turn_end", {
			outcome: outcome ?? "error",
			runId: run.id,
			pendingEventCount: cursorLiveRuns.pendingEventCount(run),
			sdkOutcome: run.outcome.kind,
			...outcomeDetails,
		});
	}
}

interface CursorPreSendDrainOptions {
	stream: AssistantMessageEventStream;
	partial: AssistantMessage;
	model: Model<Api>;
	context: Context;
	scopeKey: string;
	signal?: AbortSignal | undefined;
	debugRecorder?: CursorSdkEventDebugRecorder | undefined;
	occupancyFloor?: number | undefined;
	policy?: CursorLocalRunPolicy;
	request?: CursorRequestProvenance;
}

export async function drainExistingCursorLiveRunBeforeSend({
	stream,
	partial,
	model,
	context,
	scopeKey,
	signal,
	debugRecorder: turnDebugRecorder,
	occupancyFloor,
	policy: { teamId, billingFingerprint, nativeToolsEnabled = true, sandboxEnabled } = {},
	request,
}: CursorPreSendDrainOptions): Promise<CursorLiveRunDrainResult> {
	turnDebugRecorder?.recordDrainEvent("pre_send_start", {});
	const run = getPendingCursorLiveRun(context, scopeKey) ?? getActiveCursorLiveRunForCurrentScope(scopeKey);
	if (!run) {
		turnDebugRecorder?.recordDrainEvent("pre_send_end", { outcome: "continueSend", reason: "no_pending_run" });
		return "continueSend";
	}

	try {
		const lease = await cursorLiveRuns.withRunLease(run, signal, async (): Promise<CursorLiveRunDrainResult> => {
			// Check under the drain lease, before consuming/delivering Pi results:
			// resolving a bridge waiter can resume the SDK's old tool surface.
			assertPendingRunPolicyMatches(run, { teamId, billingFingerprint, nativeToolsEnabled, sandboxEnabled });
			const consumed = cursorLiveRuns.consumeToolResults(run, context, getCursorNativeReplayIdFromToolCallId);
			await run.bridgeRun?.resolveToolResults(consumed.toolResults);
			if (!isRunOpen(run)) {
				return "continueSend";
			}
			const background =
				request?.background !== undefined && run.accounting.consumedToolResultIds.has(request.background.toolCallId);
			if (background) {
				if (signal?.aborted === true) {
					throw new CursorLiveRunAbortError();
				}
				run.steering.enqueue(run.sdkRun, context, request);
			}
			while (!cursorLiveRuns.isReady(run)) {
				await cursorLiveRuns.waitForProgress(run, signal);
			}
			if (!isRunOpen(run)) {
				return "continueSend";
			}
			// Pi appends steering and follow-up input after the tool results it delivers.
			const continuation: CursorLiveRunContinuation =
				!background && hasTrailingUserMessagesAfterToolResults(context) ? "replaceWithUserInput" : "replay";
			turnDebugRecorder?.recordDrainEvent("pre_send_continuation", {
				runId: run.id,
				continuation,
				pendingEventCount: cursorLiveRuns.pendingEventCount(run),
				sdkOutcome: run.outcome.kind,
			});
			if (continuation === "replaceWithUserInput") {
				// The new input supersedes the run once it has output or settles: its queued output is
				// dropped, and release cancels the SDK run if it is still running.
				await cursorLiveRuns.release(run);
				return "continueSend";
			}
			return drainCursorLiveRunTurn(stream, partial, model, context, run, consumed.toolResultInputTokens, {
				signal,
				debugRecorder: turnDebugRecorder,
				occupancyFloor,
			});
		});
		// A run released before this turn got the lease has nothing left to drain; send the new input fresh.
		const result = lease.kind === "leased" ? lease.value : "continueSend";
		turnDebugRecorder?.recordDrainEvent("pre_send_end", {
			outcome: typeof result === "object" ? "followUp" : result,
			runId: run.id,
		});
		return result;
	} catch (error) {
		turnDebugRecorder?.recordDrainEvent("pre_send_end", {
			outcome: error instanceof CursorLiveRunAbortError ? "aborted" : "error",
			runId: run.id,
			reason: error instanceof CursorLiveRunAbortError ? "signal_aborted" : "drain_error",
		});
		if (error instanceof CursorLiveRunAbortError) {
			await cursorLiveRuns.release(run);
		}
		throw error;
	}
}

export function setCursorNativeReplayIdleDisposeMs(value: number): void {
	cursorNativeReplayIdleDisposeMsOverride = value;
}

export function resetCursorNativeReplayIdleDisposeMs(): void {
	cursorNativeReplayIdleDisposeMsOverride = undefined;
}

export async function releaseAllPendingCursorLiveRunsForTests(): Promise<void> {
	while (cursorLiveRuns.count() > 0) {
		const run = cursorLiveRuns.getActiveForScope();
		if (!run) {
			break;
		}
		const before = cursorLiveRuns.count();
		await cursorLiveRuns.release(run);
		if (cursorLiveRuns.count() >= before) {
			break;
		}
	}
}
