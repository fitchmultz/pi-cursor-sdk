import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	createAssistantMessageEventStream,
	type AssistantMessage,
	type AssistantMessageEventStream,
} from "@earendil-works/pi-ai";
import type { RunResult } from "@cursor/sdk";
import { buildIncompleteCursorToolRunOutcome } from "../src/cursor-incomplete-tool-visibility.js";
import { CursorRunFinalizer } from "../src/cursor-provider-run-finalizer.js";
import { CursorSdkTurnCoordinator } from "../src/cursor-provider-turn-coordinator.js";
import type * as TurnFinalizeModule from "../src/cursor-provider-turn-finalize.js";
import type {
	LiveCursorProviderTurnRuntime,
	LocalCursorProviderTurnPrepareResult,
	StartedCursorProviderTurn,
} from "../src/cursor-provider-turn-types.js";
import { installCursorSdkProcessErrorGuard } from "../src/cursor-sdk-process-error-guard.js";
import { CursorSdkEventDebugSink } from "../src/cursor-sdk-event-debug.js";
import { cursorLiveRuns } from "../src/cursor-provider-live-run-drain.js";
import type { CursorSessionAgentResumePublication } from "../src/cursor-session-agent-resume.js";
import { captureProviderTestOwnership, createProviderTestTurnUsage } from "./helpers/cursor-provider-ownership.js";
import { asMockCursorRun, asMockSdkAgent } from "./helpers/cursor-provider-harness.js";
import { makeLocalAgentStore } from "./helpers/cursor-session-store.js";
import { collectAssistantEvents, makeAssistantMessage, makeContext, makeModel } from "./helpers/pi-harness.js";

const { mockAwaitFinalizeCursorRunOutcome } = vi.hoisted(() => {
	const waitCompletion = new Promise<void>(() => {});
	return {
		mockAwaitFinalizeCursorRunOutcome: vi.fn<(...args: unknown[]) => Promise<void>>(() => waitCompletion),
	};
});

vi.mock("../src/cursor-provider-turn-finalize.js", async (importOriginal) => ({
	...(await importOriginal<typeof TurnFinalizeModule>()),
	awaitFinalizeCursorRunOutcome: mockAwaitFinalizeCursorRunOutcome,
}));

function makeDebugSink(): { sink: CursorSdkEventDebugSink; cleanup: () => void } {
	const dir = mkdtempSync(join(tmpdir(), "pi-cursor-finalizer-debug-"));
	const sink = CursorSdkEventDebugSink.maybeCreate({
		cwd: dir,
		modelId: "composer-2.5",
		provider: "cursor",
		env: { PI_CURSOR_SDK_EVENT_DEBUG: "1", PI_CURSOR_SDK_EVENT_DEBUG_DIR: dir },
	});
	if (!sink) {
		rmSync(dir, { recursive: true, force: true });
		throw new Error("Expected CursorSdkEventDebugSink");
	}
	return {
		sink,
		cleanup: () => {
			rmSync(dir, { recursive: true, force: true });
		},
	};
}

function makePrepared(
	stream: AssistantMessageEventStream,
	partial: AssistantMessage,
	commitSend = (): CursorSessionAgentResumePublication | undefined => undefined,
	trackRunCompletion = (_completion: Promise<unknown>) => {},
): StartedCursorProviderTurn & LocalCursorProviderTurnPrepareResult {
	const agent = asMockSdkAgent({ agentId: "agent-1" });
	const store = makeLocalAgentStore();
	const storeIdentity = { version: 1 as const, stateRoot: "/tmp/store" };
	return {
		usage: createProviderTestTurnUsage(),
		runtimeTarget: "local",
		execution: "conversation",
		agent,
		store,
		storeIdentity,
		cwd: process.cwd(),
		payload: { text: "hello" },
		meta: {
			sendPlan: { mode: "incremental", reason: "incremental", resetAgent: false },
			prompt: { text: "hello", images: [] },
			bootstrap: false,
			promptInputTokens: 0,
			useNativeToolReplay: false,
			bridgeEnabled: false,
			nativeReplayId: "replay-1",
			agentMode: "agent",
			modelSelection: { id: "composer-2.5" },
		},
		localForce: { value: false, source: "builtin", trustLevel: "builtin" },
		contextWindowAgentId: "agent-1",
		textDeltas: [],
		sessionAgentScopeKey: "scope-1",
		sessionAgentLease: {
			scopeKey: "scope-1",
			poolKey: "pool-1",
			instanceId: 1,
			agent,
			store,
			storeIdentity,
			sendState: { bootstrapped: false },
			created: false,
			commitSend,
			trackRunCompletion,
		},
		restoreCursorSdkOutputFilter: () => {},
		lifecycle: { commitSend, trackRunCompletion, abandon: async () => {}, dispose: async () => {} },
		runtime: {
			kind: "direct",
			turnCoordinator: new CursorSdkTurnCoordinator({
				stream,
				partial,
				cwd: process.cwd(),
				useNativeToolReplay: false,
				nativeReplayId: "replay-1",
				textDeltas: [],
			}),
		},
	};
}

const finishedOutcome = () => ({
	kind: "finished" as const,
	waitResult: { id: "run-1", status: "finished" as const, result: "ok", durationMs: 1, model: { id: "composer-2.5" } },
	finalText: "ok",
	incompleteTools: buildIncompleteCursorToolRunOutcome({ status: "finished", assistantTextProduced: true }),
	assistantTextProduced: true,
});

function makeFinalizer(
	stream: AssistantMessageEventStream,
	partial: AssistantMessage,
	debugSink: CursorSdkEventDebugSink,
	signal?: AbortSignal,
) {
	const guard = installCursorSdkProcessErrorGuard();
	const finalizer = new CursorRunFinalizer({
		runnerParams: {
			...captureProviderTestOwnership(makeModel(), makeContext()),
			model: makeModel(),
			context: makeContext(),
			stream,
			partial,
			options: signal ? { signal } : {},
			sdkEventDebugRef: {},
		},
		sdkEventDebug: () => debugSink,
		sdkProcessErrorGuard: guard,
		resolvedApiKey: () => "test-key",
		runtimeTarget: () => "local",
	});
	return { finalizer, guard };
}

describe("CursorRunFinalizer", () => {
	it.each([false, true])(
		"settles live-run ownership before debug writes after wait failure (aborted: %s)",
		async (aborted) => {
			const trackRunCompletion = vi.fn<(completion: Promise<unknown>) => void>();
			mockAwaitFinalizeCursorRunOutcome.mockRejectedValueOnce(new Error("run wait failed"));
			const stream = createAssistantMessageEventStream();
			const partial = makeAssistantMessage("");
			const base = makePrepared(stream, partial, () => undefined, trackRunCompletion);
			const prepared: StartedCursorProviderTurn &
				LocalCursorProviderTurnPrepareResult & { runtime: LiveCursorProviderTurnRuntime } = {
				...base,
				runtime: {
					kind: "live",
					turnCoordinator: base.runtime.turnCoordinator,
					liveRun: cursorLiveRuns.start({
						id: "replay-1",
						agent: base.agent,
						sessionAgentScopeKey: "scope-1",
						promptInputTokens: 0,
					}),
				},
			};
			const { sink: debugSink, cleanup } = makeDebugSink();
			vi.spyOn(debugSink, "recordWaitResult").mockImplementation(() => {
				throw new Error("debug wait write failed");
			});
			vi.spyOn(debugSink, "recordError").mockImplementation(() => {
				throw new Error("debug error write failed");
			});
			const captureRunArtifacts = vi
				.spyOn(debugSink, "captureRunArtifacts")
				.mockImplementation(() => new Promise<void>(() => {}));
			const { finalizer, guard } = makeFinalizer(stream, partial, debugSink, aborted ? AbortSignal.abort() : undefined);
			try {
				const liveCompletion = finalizer.startLiveRunCompletion({
					send: {
						run: asMockCursorRun({
							id: "run-1",
							agentId: "agent-1",
							status: "running",
							wait: vi.fn<() => Promise<RunResult>>(),
							cancel: vi.fn<() => Promise<void>>(),
						}),
						cursorAgentMessageOffset: 0,
					},
					prepared,
					modelId: "composer-2.5",
					discardIncompleteTools: () => {},
				});
				expect(mockAwaitFinalizeCursorRunOutcome).toHaveBeenCalledTimes(1);
				expect(trackRunCompletion).toHaveBeenCalledTimes(1);
				await expect(trackRunCompletion.mock.calls[0]?.[0]).resolves.toBeUndefined();
				await liveCompletion;
				// A thrown wait() has no RunResult: the run keeps only the terminal kind and its message.
				expect(prepared.runtime.liveRun.outcome).toEqual(
					aborted
						? { kind: "cancelled", abortMessage: "Cancelled: prompt interrupted." }
						: { kind: "error", errorMessage: "run wait failed" },
				);
				expect(captureRunArtifacts).not.toHaveBeenCalled();
			} finally {
				guard.dispose();
				await cursorLiveRuns.release(prepared.runtime.liveRun);
				cleanup();
			}
		},
	);

	it("allows the error terminal path after direct terminal handling throws before emitting", async () => {
		const stream = createAssistantMessageEventStream();
		const partial = makeAssistantMessage("");
		const commitSend = () => {
			throw new Error("commit failed before terminal event");
		};
		const prepared = makePrepared(stream, partial, commitSend);
		const { sink: debugSink, cleanup } = makeDebugSink();
		vi.spyOn(debugSink, "recordError").mockImplementation(() => {
			throw new Error("debug provider error write failed");
		});
		const { finalizer, guard } = makeFinalizer(stream, partial, debugSink);
		try {
			await expect(
				finalizer.applyTerminalEvent({ kind: "direct", prepared, outcome: finishedOutcome() }),
			).rejects.toThrow("commit failed before terminal event");
			await finalizer.applyTerminalEvent({
				kind: "error",
				prepared,
				error: new Error("commit failed before terminal event"),
			});
			stream.end();
			const events = await collectAssistantEvents(stream);
			expect(
				events.some((event) => event.type === "error" && event.error.errorMessage?.includes("commit failed") === true),
			).toBe(true);
		} finally {
			guard.dispose();
			cleanup();
		}
	});

	it("does not reclassify a completed direct turn when debug cleanup fails", async () => {
		const stream = createAssistantMessageEventStream();
		const partial = makeAssistantMessage("");
		const prepared = makePrepared(stream, partial);
		const { sink: debugSink, cleanup } = makeDebugSink();
		vi.spyOn(debugSink, "recordFinalPartial").mockImplementation(() => {});
		vi.spyOn(debugSink, "finalize").mockImplementation(async () => {
			throw new Error("debug finalize failed");
		});
		const { finalizer, guard } = makeFinalizer(stream, partial, debugSink);
		try {
			await finalizer.applyTerminalEvent({ kind: "direct", prepared, outcome: finishedOutcome() });
			await expect(
				finalizer.cleanup({ kind: "sent", prepared, abortRegistration: undefined }),
			).resolves.toBeUndefined();
			stream.end();
			const events = await collectAssistantEvents(stream);
			expect(events.filter((event) => event.type === "done")).toHaveLength(1);
			expect(events.some((event) => event.type === "error")).toBe(false);
		} finally {
			guard.dispose();
			cleanup();
		}
	});
});
