import { assertCursorNativeToolsRuntime, resolveCursorNativeToolsEnabled } from "./cursor-native-tools.js";
import { resolveCursorApiKey } from "./cursor-api-key.js";
import { MISSING_CURSOR_API_KEY_MESSAGE } from "./cursor-provider-errors.js";
import { fingerprintApiKey } from "./model-list-cache.js";
import { CursorLiveRunAbortError } from "./cursor-live-run-coordinator.js";
import type { CursorBackgroundFollowUp } from "./cursor-live-run-steering.js";
import { cursorLiveRuns, drainExistingCursorLiveRunBeforeSend } from "./cursor-provider-live-run-drain.js";
import { installCursorSdkProcessErrorGuard } from "./cursor-sdk-process-error-guard.js";
import { resolveCursorTeamId } from "./cursor-config-file.js";
import { cursorTeamOptions, type CursorRuntime } from "./cursor-config.js";
import { CursorSdkEventDebugSink } from "./cursor-sdk-event-debug.js";
import { awaitFinalizeCursorRunOutcome } from "./cursor-provider-turn-finalize.js";
import { discardIncompleteToolsFromPrepared, emitCursorLiveTurn } from "./cursor-provider-turn-emit.js";
import { CursorRunFinalizer } from "./cursor-provider-run-finalizer.js";
import { prepareCursorProviderTurn, resolveCursorProviderTurnConfig } from "./cursor-provider-turn-prepare.js";
import { sendCursorProviderTurn } from "./cursor-provider-turn-send.js";
import type {
	CursorProviderTurnPhase,
	CursorProviderTurnRunnerParams,
	LiveCursorProviderTurnRuntime,
	LocalCursorProviderTurnPrepareResult,
	StartedCursorProviderTurn,
} from "./cursor-provider-turn-types.js";

export type { CursorProviderTurnRunnerParams } from "./cursor-provider-turn-types.js";

type LocalLivePreparedTurn = StartedCursorProviderTurn &
	LocalCursorProviderTurnPrepareResult & { runtime: LiveCursorProviderTurnRuntime };

function requireLocalLivePreparedTurn(prepared: StartedCursorProviderTurn): LocalLivePreparedTurn {
	if (prepared.runtimeTarget !== "local" || prepared.execution !== "conversation" || prepared.runtime.kind !== "live") {
		throw new Error("Cursor live run requires a local live prepared turn");
	}
	return { ...prepared, runtime: prepared.runtime };
}

export class CursorProviderTurnRunner {
	private sdkEventDebug: CursorSdkEventDebugSink | undefined;
	private resolvedApiKey: string | undefined;
	private runtimeTarget: CursorRuntime | undefined;

	private readonly params: CursorProviderTurnRunnerParams;
	constructor(params: CursorProviderTurnRunnerParams) {
		this.params = params;
	}

	private get options() {
		return this.params.options;
	}

	private throwIfAborted(): void {
		if (this.options?.signal?.aborted === true) {
			throw new CursorLiveRunAbortError();
		}
	}

	private async drainBeforePrepare(
		resolvedConfig: ReturnType<typeof resolveCursorProviderTurnConfig>,
		teamId: number | undefined,
		nativeToolsEnabled: boolean,
	): Promise<{ stop: true } | { stop: false; backgroundFollowUp: CursorBackgroundFollowUp | undefined }> {
		const { stream, partial, model, context, options, scope } = this.params;
		const drained = await drainExistingCursorLiveRunBeforeSend({
			stream,
			partial,
			model,
			context,
			signal: options?.signal,
			debugRecorder: this.sdkEventDebug,
			scopeKey: scope.scopeKey,
			occupancyFloor: this.params.request.occupancyFloor,
			policy: {
				teamId,
				billingFingerprint:
					this.resolvedApiKey !== undefined && this.resolvedApiKey.length > 0
						? fingerprintApiKey(this.resolvedApiKey, teamId)
						: undefined,
				nativeToolsEnabled,
				sandboxEnabled: resolvedConfig.local.sandboxEnabled.value,
			},
			request: this.params.request,
		});
		if (typeof drained === "object") {
			return { stop: false, backgroundFollowUp: drained };
		}
		if (drained !== "continueSend") {
			return { stop: true };
		}
		return { stop: false, backgroundFollowUp: undefined };
	}

	private async startTurnUsage(
		prepared: Awaited<ReturnType<typeof prepareCursorProviderTurn>>,
		teamId: number | undefined,
	): Promise<StartedCursorProviderTurn["usage"]> {
		const { model } = this.params;
		const isLocalConversation = prepared.runtimeTarget === "local" && prepared.execution === "conversation";
		return this.params.usageRecorder
			.start({
				agent: prepared.agent,
				...cursorTeamOptions(teamId),
				runtime: prepared.runtimeTarget,
				model: { id: model.id, provider: model.provider, cost: { ...model.cost } },
				modelSelection: prepared.meta.modelSelection,
				purpose: this.params.request.purpose,
				...(prepared.runtimeTarget === "local" ? { storeIdentity: prepared.storeIdentity.stateRoot } : {}),
				resumed: isLocalConversation && prepared.sessionAgentLease.resumed === true,
				newlyCreated:
					!isLocalConversation || (prepared.sessionAgentLease.created && prepared.sessionAgentLease.resumed !== true),
			})
			.catch((error: unknown) => {
				this.params.usageRecorder.notePersistenceFailure(error);
				throw error;
			});
	}

	private async executeSentTurn(
		started: StartedCursorProviderTurn,
		send: Awaited<ReturnType<typeof sendCursorProviderTurn>>["send"],
		abortRegistration: Awaited<ReturnType<typeof sendCursorProviderTurn>>["abortRegistration"],
		runFinalizer: CursorRunFinalizer,
		setPhase: (next: CursorProviderTurnPhase) => void,
	): Promise<void> {
		const { model, options } = this.params;
		if (started.runtime.kind === "live") {
			const livePrepared = requireLocalLivePreparedTurn(started);
			const completion = runFinalizer.startLiveRunCompletion({
				send,
				prepared: livePrepared,
				modelId: model.id,
				discardIncompleteTools: (outcome) => discardIncompleteToolsFromPrepared(livePrepared, outcome),
			});
			// Pi can end this turn (`toolUse`) while the SDK run continues, so cleanup moves to its completion.
			setPhase({ kind: "liveCompletionOwnsCleanup", prepared: livePrepared, abortRegistration, completion });
			await emitCursorLiveTurn({
				params: this.params,
				prepared: livePrepared,
				sdkEventDebug: this.sdkEventDebug,
				discardIncompleteTools: (outcome) => discardIncompleteToolsFromPrepared(livePrepared, outcome),
			});
			return;
		}
		const outcomePromise = awaitFinalizeCursorRunOutcome({
			run: send.run,
			prepared: started,
			cursorAgentMessageOffset: send.cursorAgentMessageOffset,
			modelId: model.id,
			signal: options?.signal,
			runResultFallback: send.run.result,
			runErrorFallback: send.run.error,
			resolvedApiKey: this.resolvedApiKey,
			optionsApiKey: options?.apiKey,
			sdkEventDebug: this.sdkEventDebug,
			contextWindowAgentId: started.contextWindowAgentId,
		});
		started.lifecycle.trackRunCompletion(outcomePromise);
		const finalized = await outcomePromise;
		await runFinalizer.applyTerminalEvent({
			kind: "direct",
			prepared: started,
			outcome: finalized.outcome,
			displayOnlyTraceBlock: finalized.displayOnlyTraceBlock,
		});
	}

	private shouldDrainBeforePrepare(resolvedConfig: ReturnType<typeof resolveCursorProviderTurnConfig>): boolean {
		return (
			resolvedConfig.runtime.value === "local" &&
			this.params.request.purpose === "normal" &&
			!this.params.request.receiptless
		);
	}

	private prepareSdkEventDebug(cwd: string): void {
		const { model, context, sdkEventDebugRef, scope } = this.params;
		this.sdkEventDebug = CursorSdkEventDebugSink.maybeCreate({
			cwd,
			modelId: model.id,
			provider: model.provider,
			scope,
		});
		sdkEventDebugRef.current = this.sdkEventDebug;
		this.sdkEventDebug?.recordContextSnapshot(context);
	}

	private async drainOptionalRunBeforePrepare(
		resolvedConfig: ReturnType<typeof resolveCursorProviderTurnConfig>,
		teamId: number | undefined,
		nativeToolsEnabled: boolean,
	): Promise<{ stop: true } | { stop: false; backgroundFollowUp: CursorBackgroundFollowUp | undefined }> {
		if (!this.shouldDrainBeforePrepare(resolvedConfig)) {
			return { stop: false, backgroundFollowUp: undefined };
		}
		return this.drainBeforePrepare(resolvedConfig, teamId, nativeToolsEnabled);
	}

	private attachLiveRunAbandonHandler(started: StartedCursorProviderTurn): void {
		if (!started.runtime.liveRun) {
			return;
		}
		const { usage } = started;
		started.runtime.liveRun.onAbandon = async () => {
			try {
				await usage.recordTerminal({ status: "abandon" });
			} catch (error) {
				usage.notePersistenceFailure(error);
			}
		};
	}

	async run(sdkProcessErrorGuard: ReturnType<typeof installCursorSdkProcessErrorGuard>): Promise<void> {
		const { options, scope } = this.params;
		let phase: CursorProviderTurnPhase = { kind: "unprepared" };
		let continuingRun = false;
		const runFinalizer = new CursorRunFinalizer({
			runnerParams: this.params,
			sdkEventDebug: () => this.sdkEventDebug,
			sdkProcessErrorGuard,
			resolvedApiKey: () => this.resolvedApiKey,
			runtimeTarget: () => this.runtimeTarget,
		});

		try {
			this.throwIfAborted();
			const cwd = scope.cwd;

			// Resolved once here, before any drain await, so the drain decision and the
			// prepare dispatch below always act on the same config snapshot.
			const teamId = resolveCursorTeamId();
			this.resolvedApiKey = resolveCursorApiKey(options?.apiKey);
			const resolvedConfig = resolveCursorProviderTurnConfig(
				cwd,
				scope.projectTrusted,
				scope.settingsScopeKey ?? scope.scopeKey,
			);
			this.runtimeTarget = resolvedConfig.runtime.value;
			const nativeToolsEnabled = resolveCursorNativeToolsEnabled();
			assertCursorNativeToolsRuntime(this.runtimeTarget, nativeToolsEnabled);
			this.prepareSdkEventDebug(cwd);
			// A receiptless side call is prepared as a summary turn, so it never joins or drains
			// a live conversation run — not even one under its own per-call scope key.
			continuingRun =
				this.shouldDrainBeforePrepare(resolvedConfig) && cursorLiveRuns.getActiveForScope(scope.scopeKey) !== undefined;
			const drainOutcome = await this.drainOptionalRunBeforePrepare(resolvedConfig, teamId, nativeToolsEnabled);
			if (drainOutcome.stop) {
				return;
			}
			const backgroundFollowUp = drainOutcome.backgroundFollowUp;
			continuingRun = false;
			this.throwIfAborted();

			if (this.resolvedApiKey === undefined || this.resolvedApiKey.length === 0) {
				throw new Error(MISSING_CURSOR_API_KEY_MESSAGE);
			}
			const prepared = await prepareCursorProviderTurn({
				params: this.params,
				backgroundFollowUp,
				cwd,
				teamId,
				resolvedApiKey: this.resolvedApiKey,
				sdkEventDebug: this.sdkEventDebug,
				throwIfAborted: () => this.throwIfAborted(),
				resolvedConfig,
				nativeToolsEnabled,
			});
			phase = { kind: "prepared", prepared };

			const usage = await this.startTurnUsage(prepared, teamId);
			const started: StartedCursorProviderTurn = { ...prepared, usage };
			phase = { kind: "started", prepared: started };
			this.attachLiveRunAbandonHandler(started);

			const { send, abortRegistration } = await sendCursorProviderTurn({
				params: this.params,
				prepared: started,
				sdkEventDebug: this.sdkEventDebug,
				sdkProcessErrorGuard,
				throwIfAborted: () => this.throwIfAborted(),
				resolvedApiKey: this.resolvedApiKey,
			});
			phase = { kind: "sent", prepared: started, abortRegistration };
			await this.executeSentTurn(started, send, abortRegistration, runFinalizer, (next) => {
				phase = next;
			});
		} catch (error) {
			// This body owns the session turn lease; a queued request aborted before
			// entry must not release another request's run in handleOuterCatch().
			if (
				phase.kind === "unprepared" &&
				(error instanceof CursorLiveRunAbortError || options?.signal?.aborted === true)
			) {
				const pending = cursorLiveRuns.getActiveForScope(this.params.scope.scopeKey);
				if (pending) {
					await cursorLiveRuns.release(pending);
				}
			}
			await runFinalizer.applyTerminalEvent({
				kind: "error",
				prepared: phase.kind === "unprepared" ? undefined : phase.prepared,
				error,
				continuingRun,
			});
		} finally {
			await runFinalizer.cleanup(phase);
		}
	}

	async handleOuterCatch(error: unknown): Promise<void> {
		const runFinalizer = new CursorRunFinalizer({
			runnerParams: this.params,
			sdkEventDebug: () => this.sdkEventDebug,
			sdkProcessErrorGuard: installCursorSdkProcessErrorGuard(),
			resolvedApiKey: () => this.resolvedApiKey,
			runtimeTarget: () => this.runtimeTarget,
		});
		await runFinalizer.applyTerminalEvent({ kind: "error", prepared: undefined, error });
		await runFinalizer.cleanup({ kind: "unprepared" });
	}
}
