import type { AssistantMessage } from "@earendil-works/pi-ai";
import { cursorLiveRuns } from "./cursor-provider-live-run-drain.js";
import type { CursorRunOutcome } from "./cursor-provider-run-outcome.js";
import {
	formatCursorSdkAbortMessage,
	resolveCursorSdkAbortCause,
	sanitizeCursorProviderError,
} from "./cursor-provider-errors.js";
import type { CursorRuntime } from "./cursor-config.js";
import { CursorLiveRunAbortError } from "./cursor-live-run-coordinator.js";
import {
	buildIncompleteCursorToolRunOutcome,
	type IncompleteCursorToolRunOutcomeInput,
} from "./cursor-incomplete-tool-visibility.js";
import type { installCursorSdkProcessErrorGuard } from "./cursor-sdk-process-error-guard.js";
import type { CursorSdkEventDebugSink } from "./cursor-sdk-event-debug.js";
import { awaitFinalizeCursorRunOutcome, recordCursorProviderTerminalUsage } from "./cursor-provider-turn-finalize.js";
import type {
	CursorProviderTurnPhase,
	CursorProviderTurnPrepareResult,
	CursorProviderTurnRunnerParams,
	CursorProviderTurnSend,
	LiveCursorProviderTurnRuntime,
	LocalCursorProviderTurnPrepareResult,
	StartedCursorProviderTurn,
} from "./cursor-provider-turn-types.js";
import { applyCursorUsage } from "./cursor-usage-accounting.js";
import { emitDisplayOnlyTraceBlock } from "./cursor-display-only-trace.js";
import { cursorHistoryContext } from "./cursor-request-provenance.js";
export type CursorTurnTerminalEvent =
	| {
			kind: "direct";
			prepared: StartedCursorProviderTurn;
			outcome: CursorRunOutcome;
			displayOnlyTraceBlock?: string | undefined;
	  }
	| {
			kind: "error";
			prepared: CursorProviderTurnPrepareResult | StartedCursorProviderTurn | undefined;
			error: unknown;
			continuingRun?: boolean;
	  };

function applyLiveRunOutcome(
	outcome: CursorRunOutcome,
	prepared: StartedCursorProviderTurn &
		LocalCursorProviderTurnPrepareResult & { runtime: LiveCursorProviderTurnRuntime },
	context: CursorProviderTurnRunnerParams["context"],
): void {
	const { liveRun } = prepared.runtime;
	// A run released before the SDK settled was abandoned; its late outcome must not commit send state.
	if (liveRun.resources.kind !== "open") {
		return;
	}
	if (outcome.kind === "finished") {
		// The SDK run can finish inside an earlier replay turn; the drain publishes at its terminal delivery.
		liveRun.resumePublication = prepared.lifecycle.commitSend(context, prepared.meta.bootstrap);
		if (prepared.meta.resumeNotice !== undefined && prepared.meta.resumeNotice.length > 0) {
			liveRun.resumeNotice = prepared.meta.resumeNotice;
		}
	}
	cursorLiveRuns.settle(liveRun, outcome);
}

export interface CursorRunFinalizerParams {
	runnerParams: CursorProviderTurnRunnerParams;
	sdkEventDebug: () => CursorSdkEventDebugSink | undefined;
	sdkProcessErrorGuard: ReturnType<typeof installCursorSdkProcessErrorGuard>;
	resolvedApiKey: () => string | undefined;
	runtimeTarget: () => CursorRuntime | undefined;
}

export interface StartCursorLiveRunCompletionParams {
	send: CursorProviderTurnSend;
	prepared: StartedCursorProviderTurn &
		LocalCursorProviderTurnPrepareResult & { runtime: LiveCursorProviderTurnRuntime };
	modelId: string;
	discardIncompleteTools: (outcome: IncompleteCursorToolRunOutcomeInput) => void;
}

export class CursorRunFinalizer {
	private terminalApplied = false;

	private readonly params: CursorRunFinalizerParams;
	constructor(params: CursorRunFinalizerParams) {
		this.params = params;
	}

	/** Starts SDK completion handling; the runner hands live-turn cleanup to the returned completion. */
	startLiveRunCompletion(startParams: StartCursorLiveRunCompletionParams): Promise<void> {
		const { prepared } = startParams;
		const waitCompletion = this.runLiveRunCompletion(startParams);
		// Mark the pooled local agent busy as soon as the SDK run exists so auto-compaction summarization
		// (and other concurrent acquires) wait for run.wait() instead of hitting AgentBusyError.
		prepared.lifecycle.trackRunCompletion(waitCompletion);
		return waitCompletion;
	}

	private async runLiveRunCompletion(startParams: StartCursorLiveRunCompletionParams): Promise<void> {
		const { runnerParams } = this.params;
		const sdkEventDebug = this.params.sdkEventDebug();
		const { send, prepared, modelId, discardIncompleteTools } = startParams;
		const { run, cursorAgentMessageOffset } = send;
		const { liveRun } = prepared.runtime;
		try {
			const finalized = await awaitFinalizeCursorRunOutcome({
				run,
				prepared,
				cursorAgentMessageOffset,
				modelId,
				signal: runnerParams.options?.signal,
				runResultFallback: run.result,
				runErrorFallback: run.error,
				resolvedApiKey: this.params.resolvedApiKey(),
				optionsApiKey: runnerParams.options?.apiKey,
				sdkEventDebug,
				cacheContextWindow: true,
				contextWindowAgentId: liveRun.agent.agentId,
			});
			const synchronized = finalized.outcome.kind === "finished" ? await liveRun.steering.finish() : undefined;
			applyLiveRunOutcome(
				finalized.outcome,
				prepared,
				synchronized ?? cursorHistoryContext(runnerParams.context, runnerParams.request),
			);
		} catch (error: unknown) {
			const aborted = error instanceof CursorLiveRunAbortError || runnerParams.options?.signal?.aborted === true;
			this.safeCleanup(() => discardIncompleteTools({ status: aborted ? "cancelled" : "error" }));
			cursorLiveRuns.settle(
				liveRun,
				aborted
					? { kind: "cancelled", abortMessage: this.abortMessage() }
					: {
							kind: "error",
							errorMessage: sanitizeCursorProviderError(
								error,
								this.params.resolvedApiKey() ?? runnerParams.options?.apiKey,
								"local",
								"possibly-sent",
							),
						},
			);
			this.safeCleanup(() =>
				sdkEventDebug?.recordWaitResult({ status: aborted ? "cancelled" : "error", error: String(error) }),
			);
			this.safeCleanup(() => sdkEventDebug?.recordError("run_wait", error));
		}
	}

	async applyTerminalEvent(event: CursorTurnTerminalEvent): Promise<void> {
		if (this.terminalApplied) {
			return;
		}
		if (event.kind === "direct") {
			await this.applyDirectOutcome(event.prepared, event.outcome, event.displayOnlyTraceBlock);
			this.terminalApplied = true;
			return;
		}
		await this.applyErrorOutcome(event);
		this.terminalApplied = true;
	}

	/** Releases exactly what the runner's phase owns, deferring to the live completion once it owns cleanup. */
	async cleanup(phase: CursorProviderTurnPhase): Promise<void> {
		this.params.runnerParams.sdkEventDebugRef.current = undefined;
		switch (phase.kind) {
			case "unprepared":
				break;
			case "prepared":
			case "started":
			case "sent":
				this.safeCleanup(() => phase.prepared.restoreCursorSdkOutputFilter());
				if (phase.kind === "sent") {
					this.safeCleanup(() => phase.abortRegistration?.release());
				}
				await phase.prepared.lifecycle.dispose().catch(() => undefined);
				break;
			case "liveCompletionOwnsCleanup": {
				const finishCleanup = async (): Promise<void> => {
					this.safeCleanup(() => phase.prepared.restoreCursorSdkOutputFilter());
					this.safeCleanup(() => phase.abortRegistration?.release());
					await this.finalizeSdkEventDebugBestEffort();
					this.safeCleanup(() => this.params.sdkProcessErrorGuard.dispose());
				};
				void phase.completion.then(finishCleanup, finishCleanup).catch(() => undefined);
				return;
			}
			default: {
				const _exhaustive: never = phase;
				return _exhaustive;
			}
		}
		await this.finalizeSdkEventDebugBestEffort();
		this.safeCleanup(() => this.params.sdkProcessErrorGuard.dispose());
	}

	private async applyDirectOutcome(
		prepared: StartedCursorProviderTurn,
		outcome: CursorRunOutcome,
		displayOnlyTraceBlock: string | undefined,
	): Promise<void> {
		const { stream, partial, model, context } = this.params.runnerParams;
		// Native summaries return at terminal emission, so release their temporary resources first.
		if (prepared.execution === "summary") {
			await prepared.lifecycle.dispose().catch(() => undefined);
		}
		const { turnCoordinator } = prepared.runtime;
		switch (outcome.kind) {
			case "cancelled":
			case "error":
				turnCoordinator.closeOutput();
				await prepared.lifecycle.abandon();
				if (outcome.kind === "cancelled") {
					this.pushTerminalError(partial, "aborted", outcome.abortMessage);
				} else {
					this.pushTerminalError(partial, "error", outcome.errorMessage);
				}
				break;
			case "finished":
				turnCoordinator.closeTraceBlock();
				prepared.lifecycle
					.commitSend(cursorHistoryContext(context, this.params.runnerParams.request), prepared.meta.bootstrap)
					?.publish();
				turnCoordinator.flushText(outcome.finalText.trim().length > 0 ? [outcome.finalText] : []);
				applyCursorUsage(partial, model, context, prepared.meta.promptInputTokens, {
					runtime: prepared.runtimeTarget,
					turn: prepared.runtime.turnCoordinator.lastSdkTurnUsage,
					occupancyFloor: this.params.runnerParams.request.occupancyFloor,
				});
				if (prepared.meta.resumeNotice !== undefined && prepared.meta.resumeNotice.length > 0) {
					emitDisplayOnlyTraceBlock(stream, partial, prepared.meta.resumeNotice);
				}
				if (displayOnlyTraceBlock !== undefined && displayOnlyTraceBlock.length > 0) {
					emitDisplayOnlyTraceBlock(stream, partial, displayOnlyTraceBlock);
				}
				stream.push({ type: "done", reason: "stop", message: partial });
				break;
		}
	}

	private async releaseErrorResources(
		prepared: Extract<CursorTurnTerminalEvent, { kind: "error" }>["prepared"],
		aborted: boolean,
	): Promise<void> {
		this.safeCleanup(() =>
			prepared?.runtime.turnCoordinator.discardIncompleteStartedToolCalls(
				buildIncompleteCursorToolRunOutcome({
					status: aborted ? "cancelled" : "error",
					signalAborted: aborted,
				}),
			),
		);
		prepared?.runtime.turnCoordinator.closeOutput();
		const activeLiveRun = prepared?.runtime.liveRun;
		if (activeLiveRun?.resources.kind === "open") {
			await cursorLiveRuns.release(activeLiveRun);
		} else {
			await prepared?.lifecycle.abandon();
		}
	}

	private formatErrorOutcomeMessage(
		error: unknown,
		prepared: StartedCursorProviderTurn | CursorProviderTurnPrepareResult | undefined,
		continuingRun: boolean | undefined,
	): string {
		const possiblySent = prepared?.runtime.dispatchAttempted === true || continuingRun === true;
		return sanitizeCursorProviderError(
			error,
			this.params.resolvedApiKey() ?? this.params.runnerParams.options?.apiKey,
			prepared?.runtimeTarget ?? this.params.runtimeTarget(),
			possiblySent ? "possibly-sent" : "not-sent",
		);
	}

	private async applyErrorOutcome({
		prepared,
		error,
		continuingRun,
	}: Extract<CursorTurnTerminalEvent, { kind: "error" }>): Promise<void> {
		const signalAborted = this.params.runnerParams.options?.signal?.aborted === true;
		const aborted = error instanceof CursorLiveRunAbortError || signalAborted;
		if (prepared && "usage" in prepared && (!prepared.runtime.sdkRun || prepared.runtime.kind !== "live")) {
			await recordCursorProviderTerminalUsage(prepared, aborted ? "abort" : "error");
		}
		await this.releaseErrorResources(prepared, aborted);
		this.safeCleanup(() => this.params.sdkEventDebug()?.recordError("provider_stream", error));
		if (aborted) {
			this.params.sdkProcessErrorGuard.suppressAbortErrors();
			this.pushTerminalError(this.params.runnerParams.partial, "aborted", this.abortMessage());
			return;
		}
		this.pushTerminalError(
			this.params.runnerParams.partial,
			"error",
			this.formatErrorOutcomeMessage(error, prepared, continuingRun),
		);
	}

	private pushTerminalError(partial: AssistantMessage, reason: "error" | "aborted", message: string): void {
		partial.stopReason = reason;
		partial.errorMessage = message;
		this.params.runnerParams.stream.push({ type: "error", reason, error: partial });
	}

	private abortMessage(): string {
		return formatCursorSdkAbortMessage(
			resolveCursorSdkAbortCause({ signalAborted: this.params.runnerParams.options?.signal?.aborted }),
		);
	}

	private safeCleanup(cleanup: () => void): void {
		try {
			cleanup();
		} catch {
			// Cleanup must not reclassify an already-emitted provider turn.
		}
	}

	private async finalizeSdkEventDebugBestEffort(): Promise<void> {
		try {
			this.params.sdkEventDebug()?.recordFinalPartial(this.params.runnerParams.partial);
			await this.params.sdkEventDebug()?.finalize();
		} catch {
			// Debug artifact IO is best-effort and must not emit a second terminal event.
		}
	}
}
