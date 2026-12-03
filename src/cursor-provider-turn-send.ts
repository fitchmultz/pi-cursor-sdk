import type { SendOptions } from "@cursor/sdk";
import { countCursorAgentMessages } from "./cursor-agent-message-web-tools.js";
import { createCursorCloudLifecyclePersistenceError } from "./cursor-cloud-lifecycle.js";
import { cursorLiveRuns } from "./cursor-provider-live-run-drain.js";
import { consumeCursorLocalForceOverride } from "./cursor-runtime-state.js";
import { recordCursorSessionAgentLineage } from "./cursor-session-agent-lineage.js";
import { watchCursorLocalRunTerminalError } from "./cursor-local-run-terminal-error.js";
import type { installCursorSdkProcessErrorGuard } from "./cursor-sdk-process-error-guard.js";
import type {
	CursorProviderTurnRunnerParams,
	StartedCursorProviderTurn,
	CursorProviderTurnSendResult,
} from "./cursor-provider-turn-types.js";
import type { CursorSdkEventDebugSink } from "./cursor-sdk-event-debug.js";

export interface SendCursorProviderTurnParams {
	params: CursorProviderTurnRunnerParams;
	prepared: StartedCursorProviderTurn;
	sdkEventDebug: CursorSdkEventDebugSink | undefined;
	sdkProcessErrorGuard: ReturnType<typeof installCursorSdkProcessErrorGuard>;
	throwIfAborted: () => void;
	resolvedApiKey?: string;
}

const CLOUD_LEDGER_CANCEL_TIMEOUT_MS = 5000;

async function requestBoundedCloudRunCancellation(run: Awaited<ReturnType<StartedCursorProviderTurn["agent"]["send"]>>): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<false>((resolve) => {
		timer = setTimeout(() => resolve(false), CLOUD_LEDGER_CANCEL_TIMEOUT_MS);
		timer.unref?.();
	});
	try {
		return await Promise.race([
			Promise.resolve().then(() => run.cancel()).then(() => true, () => false),
			timeout,
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

function recordDebug(action: () => void): void {
	try {
		action();
	} catch {
		// Debug capture is optional and must never change provider execution.
	}
}

export async function sendCursorProviderTurn(sendParams: SendCursorProviderTurnParams): Promise<CursorProviderTurnSendResult> {
	const { params, prepared, sdkEventDebug, sdkProcessErrorGuard, throwIfAborted, resolvedApiKey } = sendParams;
	const signal = params.options?.signal;
	const { agent, cwd, payload, meta, runtime } = prepared;
	const { turnCoordinator, liveRun } = runtime;

	// The signal is the only cancellation authority. SDK sends take no signal, so until
	// `agent.send()` returns a handle an abort can stop only bridge work.
	const cancelSend = (): Promise<void> | undefined => {
		sdkProcessErrorGuard.suppressAbortErrors();
		liveRun?.bridgeRun?.cancel("Cursor SDK run aborted");
		return runtime.sdkRun?.cancel().catch(() => {});
	};
	const onAbort = () => {
		void cancelSend();
	};
	const abortRegistration = signal
		? { release: () => signal.removeEventListener("abort", onAbort) }
		: undefined;
	let completed = false;

	try {
		signal?.addEventListener("abort", onAbort, { once: true });
		throwIfAborted();
		let cursorAgentMessageOffset: number | undefined;
		if (prepared.runtimeTarget === "local" && prepared.execution === "conversation") {
			try {
				cursorAgentMessageOffset = await countCursorAgentMessages(agent.agentId, cwd, prepared.store);
			} catch (error) {
				recordDebug(() => sdkEventDebug?.recordError("cursor_agent_message_count", error));
			}
		}
		throwIfAborted();
		recordDebug(() => sdkEventDebug?.recordSendMeta({
			mode: meta.sendPlan.mode,
			reason: meta.sendPlan.reason,
			resetAgent: meta.sendPlan.resetAgent,
			bootstrap: meta.bootstrap,
			promptText: meta.prompt.text,
			imageCount: meta.prompt.images.length,
			useNativeToolReplay: meta.useNativeToolReplay,
			bridgeEnabled: meta.bridgeEnabled,
			nativeReplayId: meta.nativeReplayId,
			promptInputTokens: meta.promptInputTokens,
			agentMode: meta.agentMode,
		}));
		recordDebug(() => sdkEventDebug?.recordSendPayload(payload));
		recordDebug(() => sdkEventDebug?.recordProviderEvent("agent_send_start", payload));
		const sendOptions: SendOptions = {
			mode: meta.agentMode,
			model: meta.modelSelection,
			onDelta: (args) => {
				if (args.update.type === "turn-ended") {
					try {
						prepared.usage.observeRawTurn(args.update.usage);
					} catch (error) {
						params.usageRecorder.notePersistenceFailure(error);
					}
				}
				recordDebug(() => sdkEventDebug?.recordOnDelta(args.update));
				turnCoordinator.handleDelta(args.update);
			},
			onStep: (args) => {
				recordDebug(() => sdkEventDebug?.recordOnStep(args.step));
				turnCoordinator.handleStep(args.step);
			},
		};
		throwIfAborted();
		if (prepared.runtimeTarget === "local" && prepared.execution === "conversation" && prepared.sessionAgentLease.bridgeRun?.mcpServers) {
			sendOptions.mcpServers = prepared.sessionAgentLease.bridgeRun.mcpServers;
		}
		if (prepared.runtimeTarget === "local" && prepared.execution === "conversation" && consumeCursorLocalForceOverride(prepared.localForce, params.scope.scopeKey)) {
			sendOptions.local = { force: true };
		}
		const runPromise = agent.send(payload, sendOptions);
		// Record at send initiation (promise created), including later reject/cancel paths.
		if (prepared.runtimeTarget === "local" && prepared.execution === "conversation") {
			recordCursorSessionAgentLineage(agent.agentId, params.scope.scopeKey);
		}
		const run = await runPromise;
		if (prepared.runtimeTarget === "local") watchCursorLocalRunTerminalError(prepared.store, run);
		// The one attachment, before any further await: abort, accounting and live-run release all reach this run.
		runtime.sdkRun = run;
		if (liveRun) cursorLiveRuns.attachSdkRun(liveRun, run);
		try {
			await prepared.usage.recordRun({ runId: run.id, requestId: run.requestId });
		} catch (error) {
			params.usageRecorder.notePersistenceFailure(error);
		}
		if (prepared.runtimeTarget === "cloud" && !params.recordCloudLifecycle({ agentId: run.agentId, runId: run.id }, resolvedApiKey)) {
			const cancellationConfirmed = await requestBoundedCloudRunCancellation(run);
			throw createCursorCloudLifecyclePersistenceError(run.agentId, "run", cancellationConfirmed, resolvedApiKey);
		}
		recordDebug(() => sdkEventDebug?.recordRunMeta({
			runId: run.id,
			requestId: run.requestId,
			agentId: run.agentId,
			status: run.status,
		}));
		recordDebug(() => sdkEventDebug?.attachRunStream(run));
		recordDebug(() => sdkEventDebug?.recordProviderEvent("agent_send_returned", {
			runId: run.id,
			requestId: run.requestId,
			agentId: run.agentId,
			status: run.status,
		}));
		// An abort before the handle existed reached only bridge work. Recheck after the run is
		// recorded so its cancellation follows the record and the caller awaits it.
		if (signal?.aborted) await cancelSend();

		completed = true;
		return {
			send: { run, cursorAgentMessageOffset },
			abortRegistration,
		};
	} finally {
		// The caller owns the registration only after a successful handoff.
		if (!completed) abortRegistration?.release();
	}
}
