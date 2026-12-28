import { asMockSdkAgent } from "./helpers/sdk-fixtures.js";
import { scheduler } from "node:timers/promises";
import type { SDKAgent } from "@cursor/sdk";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { assert, afterEach, describe, expect, it, vi } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Type } from "typebox";
import {
	makeAssistantMessage,
	makeContext,
	makeModel,
	createBridgePiHarness,
	createTestToolInfo,
	getCursorPiBridgeMcpUrl,
} from "./helpers/pi-harness.js";
import {
	__testUtils as bridgeTestUtils,
	type CursorPiBridgeToolRequest,
	type CursorPiToolBridgeRun,
} from "../src/cursor-pi-tool-bridge.js";
import {
	CursorLiveRunAbortError,
	createCursorLiveRunCoordinator,
	hasTrailingUserMessagesAfterToolResults,
	type CursorLiveRun,
} from "../src/cursor-live-run-coordinator.js";
import {
	cursorLiveRuns,
	drainCursorLiveRunTurn,
	drainExistingCursorLiveRunBeforeSend,
	resetCursorNativeReplayIdleDisposeMs,
	setCursorNativeReplayIdleDisposeMs,
} from "../src/cursor-provider-live-run-drain.js";
import { __testUtils as cursorSdkProcessGuardTestUtils } from "../src/cursor-sdk-process-error-guard.js";

function makeAgent(agentId = "agent-1"): SDKAgent {
	return asMockSdkAgent({ agentId });
}

function makeCursorSdkAbortConnectError(): Error & { rawMessage: string; code: number; cause: DOMException } {
	const error = Object.assign(new Error("[canceled] This operation was aborted"), {
		name: "ConnectError",
		rawMessage: "This operation was aborted",
		code: 1,
		cause: new DOMException("This operation was aborted", "AbortError"),
	});
	// Synthetic canceled input; vendored frames are from the retained SDK 1.0.35 offline capture.
	error.stack =
		"ConnectError: [canceled] This operation was aborted\n" +
		"    at i (file:///repo/node_modules/@cursor/sdk/dist/esm/769.js:1:809)\n" +
		"    at AbortSignal.l (file:///repo/node_modules/@cursor/sdk/dist/esm/769.js:1:13744)\n" +
		"Caused by: AbortError";
	return error;
}

function makeBridgeRun(id: string, pendingPiToolCallIds: string[] = []): CursorPiToolBridgeRun {
	const pending = new Set(pendingPiToolCallIds);
	return {
		id,
		enabled: true,
		snapshot: { tools: [], mcpToolNameToPiToolName: new Map(), piToolNameToMcpToolName: new Map() },
		takeQueuedToolRequests: vi.fn<CursorPiToolBridgeRun["takeQueuedToolRequests"]>(() => []),
		resolveToolResults: vi.fn<CursorPiToolBridgeRun["resolveToolResults"]>().mockResolvedValue(undefined),
		resolveToolResultsFromContext: vi
			.fn<CursorPiToolBridgeRun["resolveToolResultsFromContext"]>()
			.mockResolvedValue(undefined),
		hasPendingToolCalls: () => pending.size > 0,
		onPendingToolCallsChanged: () => () => {},
		hasPendingPiToolCallId: vi.fn<CursorPiToolBridgeRun["hasPendingPiToolCallId"]>((piToolCallId: string) =>
			pending.has(piToolCallId),
		),
		isBridgeMcpToolCall: vi.fn<CursorPiToolBridgeRun["isBridgeMcpToolCall"]>(() => false),
		setOnToolRequest: vi.fn<CursorPiToolBridgeRun["setOnToolRequest"]>(),
		setDebugRecorder: vi.fn<CursorPiToolBridgeRun["setDebugRecorder"]>(),
		cancel: vi.fn<CursorPiToolBridgeRun["cancel"]>(),
		dispose: vi.fn<CursorPiToolBridgeRun["dispose"]>().mockResolvedValue(undefined),
	};
}

function makeCoordinator(options: { scopeKey?: string; idleDisposeMs?: number } = {}) {
	const deleteNativeToolDisplay = vi.fn<(id: string) => void>();
	const abandonSessionAgent = vi.fn<(scopeKey: string | undefined) => Promise<void>>().mockResolvedValue(undefined);
	const coordinator = createCursorLiveRunCoordinator({
		getScopeKey: () => options.scopeKey ?? "scope-1",
		getIdleDisposeMs: () => options.idleDisposeMs ?? 10,
		deleteNativeToolDisplay,
		abandonSessionAgent,
	});
	return { coordinator, deleteNativeToolDisplay, abandonSessionAgent };
}

const liveRunsToRelease: CursorLiveRun[] = [];

function startRun(
	coordinator: ReturnType<typeof makeCoordinator>["coordinator"],
	options: {
		id?: string;
		scopeKey?: string;
		bridgeRun?: CursorPiToolBridgeRun;
		sessionBridgeRun?: CursorPiToolBridgeRun;
	} = {},
): CursorLiveRun {
	const run = coordinator.start({
		id: options.id ?? "cursor-replay-1",
		agent: makeAgent(),
		...(options.bridgeRun && { bridgeRun: options.bridgeRun }),
		...(options.sessionBridgeRun && { sessionBridgeRun: options.sessionBridgeRun }),
		...(options.scopeKey !== undefined && { sessionAgentScopeKey: options.scopeKey }),
		promptInputTokens: 12,
	});
	if (coordinator === cursorLiveRuns) {
		liveRunsToRelease.push(run);
	}
	return run;
}

function replayIdFromToolCallId(toolCallId: string): string | undefined {
	return /^(cursor-replay-\d+)-tool-\d+$/.exec(toolCallId)?.[1];
}

describe("cursor live run coordinator", () => {
	afterEach(async () => {
		for (const run of liveRunsToRelease.splice(0)) {
			await cursorLiveRuns.release(run);
		}
		resetCursorNativeReplayIdleDisposeMs();
		vi.unstubAllEnvs();
		vi.useRealTimers();
		vi.restoreAllMocks();
		assert.strictEqual(cursorLiveRuns.count(), 0);
	});

	it.each([
		[undefined, 300_000],
		["", 300_000],
		[" \t", 300_000],
		["0", 300_000],
		["-1", 300_000],
		["+1", 300_000],
		["1.5", 300_000],
		[" 1", 300_000],
		["1 ", 300_000],
		["1\n", 300_000],
		["1e3", 300_000],
		["0x10", 300_000],
		["NaN", 300_000],
		["Infinity", 300_000],
		["2147483648", 300_000],
		["999999999999999999999", 300_000],
		["1", 1],
		["0001", 1],
		["900000", 900_000],
		["2147483647", 2_147_483_647],
	])("disposes an eligible run at the selected deadline for env %j (%i ms)", async (raw, expected) => {
		vi.stubEnv("PI_CURSOR_LIVE_RUN_IDLE_DISPOSE_MS", raw);
		resetCursorNativeReplayIdleDisposeMs();
		vi.useFakeTimers();
		const run = startRun(cursorLiveRuns, { scopeKey: "env-window" });
		const cancel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		cursorLiveRuns.attachSdkRun(run, { cancel });
		cursorLiveRuns.requestIdleDispose(run);
		await vi.advanceTimersByTimeAsync(expected - 1);
		expect(run.resources.kind).toBe("open");
		expect(cancel).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(run.resources.kind).not.toBe("open");
		expect(cancel).toHaveBeenCalledOnce();
	});

	it("preserves override/reset precedence and immediate explicit release despite the maximum environment window", async () => {
		vi.stubEnv("PI_CURSOR_LIVE_RUN_IDLE_DISPOSE_MS", "900000");
		vi.useFakeTimers();
		setCursorNativeReplayIdleDisposeMs(2);
		const overridden = startRun(cursorLiveRuns, { id: "override", scopeKey: "override" });
		cursorLiveRuns.requestIdleDispose(overridden);
		await vi.advanceTimersByTimeAsync(1);
		expect(overridden.resources.kind).toBe("open");
		await vi.advanceTimersByTimeAsync(1);
		expect(overridden.resources.kind).not.toBe("open");
		resetCursorNativeReplayIdleDisposeMs();
		const configured = startRun(cursorLiveRuns, { id: "reset", scopeKey: "reset" });
		cursorLiveRuns.requestIdleDispose(configured);
		await vi.advanceTimersByTimeAsync(899_999);
		expect(configured.resources.kind).toBe("open");
		await vi.advanceTimersByTimeAsync(1);
		expect(configured.resources.kind).not.toBe("open");
		vi.stubEnv("PI_CURSOR_LIVE_RUN_IDLE_DISPOSE_MS", "2147483647");
		const bridge = makeBridgeRun("explicit-pending", ["question"]);
		const pending = startRun(cursorLiveRuns, { id: "explicit", scopeKey: "explicit", bridgeRun: bridge });
		cursorLiveRuns.requestIdleDispose(pending);
		await cursorLiveRuns.release(pending);
		expect(pending.resources.kind).toBe("released");
		expect(bridge.cancel).toHaveBeenCalledOnce();
	});

	it("matches context tool results after trailing user messages and ignores released runs", async () => {
		const { coordinator } = makeCoordinator();
		const run = startRun(coordinator, { id: "cursor-replay-1" });
		const context = makeContext([
			{ role: "user", content: "run a tool", timestamp: 1 },
			{
				role: "toolResult",
				toolCallId: "cursor-replay-1-tool-1",
				toolName: "read",
				content: [],
				isError: false,
				timestamp: 2,
			},
			{ role: "user", content: "and summarize it", timestamp: 3 },
		]);

		expect(hasTrailingUserMessagesAfterToolResults(context)).toBe(true);
		expect(coordinator.getPendingFromContext(context, replayIdFromToolCallId, run.sessionAgentScopeKey)).toBe(run);

		await coordinator.release(run);

		expect(
			coordinator.getPendingFromContext(context, replayIdFromToolCallId, run.sessionAgentScopeKey),
		).toBeUndefined();
	});

	it("drops bridge events whose pending call expired before tool emission", () => {
		const { coordinator } = makeCoordinator();
		const bridgeRun = makeBridgeRun("bridge-1", ["tool-live"]);
		const run = startRun(coordinator, { bridgeRun });
		for (const piToolCallId of ["tool-expired", "tool-live"]) {
			coordinator.queueEvent(run, {
				type: "bridge-tool",
				request: {
					runId: bridgeRun.id,
					bridgeCallId: `call-${piToolCallId}`,
					piToolCallId,
					piToolName: "read",
					mcpToolName: "pi__read",
					args: {},
				},
			});
		}

		expect(coordinator.collectBridgeToolBatch(run).map((request) => request.piToolCallId)).toEqual(["tool-live"]);
		expect(run.pendingEvents).toHaveLength(0);
	});

	it("keeps pending event order and counts across deque shifts and replacement", () => {
		const { coordinator } = makeCoordinator();
		const run = startRun(coordinator);
		for (let index = 0; index < 2048; index++) {
			coordinator.queueEvent(run, { type: "text-delta", text: String(index) });
		}
		expect(coordinator.pendingEventCount(run)).toBe(2048);
		expect(run.pendingEvents).toHaveLength(2048);
		for (let index = 0; index < 1536; index++) {
			expect(coordinator.shiftEvent(run)).toEqual({ type: "text-delta", text: String(index) });
		}
		expect(coordinator.pendingEventCount(run)).toBe(512);
		expect(run.pendingEvents.peek()).toEqual({ type: "text-delta", text: "1536" });
		expect([...run.pendingEvents].at(-1)).toEqual({ type: "text-delta", text: "2047" });
		run.pendingEvents.replace(
			run.pendingEvents.toArray().filter((event) => event.type === "text-delta" && event.text === "2047"),
		);
		expect(coordinator.pendingEventCount(run)).toBe(1);
		expect(coordinator.peekEvent(run)).toEqual({ type: "text-delta", text: "2047" });
		expect(coordinator.shiftEvent(run)).toEqual({ type: "text-delta", text: "2047" });
		expect(coordinator.shiftEvent(run)).toBeUndefined();
		expect(coordinator.pendingEventCount(run)).toBe(0);
		run.pendingEvents.push({ type: "text-delta", text: "next" });
		expect(coordinator.shiftEvent(run)).toEqual({ type: "text-delta", text: "next" });
	});

	it("does not emit an empty tool-use turn when every queued bridge call expired", async () => {
		// All events are queued before draining; this case does not test batch-settling time.
		vi.spyOn(scheduler, "wait").mockResolvedValue(undefined);
		const bridgeRun = makeBridgeRun("bridge-expired");
		const run = cursorLiveRuns.start({
			id: "expired-bridge-drain",
			agent: makeAgent(),
			bridgeRun,
			sessionAgentScopeKey: "expired-bridge-drain-scope",
			promptInputTokens: 1,
		});
		liveRunsToRelease.push(run);
		cursorLiveRuns.queueEvent(run, {
			type: "bridge-tool",
			request: {
				runId: bridgeRun.id,
				bridgeCallId: "expired-call",
				piToolCallId: "expired-tool",
				piToolName: "read",
				mcpToolName: "pi__read",
				args: {},
			},
		});
		cursorLiveRuns.settle(run, { kind: "finished", finalText: "done" });
		const stream = createAssistantMessageEventStream();
		const push = vi.spyOn(stream, "push");

		const outcome = await drainCursorLiveRunTurn(stream, makeAssistantMessage(""), makeModel(), makeContext(), run, 0);

		expect(outcome).toBe("terminal");
		expect(push.mock.calls.map(([event]) => event.type)).not.toContain("toolcall_start");
		expect(push.mock.calls.flatMap(([event]) => (event.type === "done" ? [event.reason] : []))).toEqual(["stop"]);
	});

	it("indexes active runs per scope without letting an older release clear a newer run", async () => {
		const { coordinator } = makeCoordinator();
		const older = startRun(coordinator, { id: "older", scopeKey: "scope-a" });
		const newer = startRun(coordinator, { id: "newer", scopeKey: "scope-a" });
		const otherScope = startRun(coordinator, { id: "other", scopeKey: "scope-b" });

		expect(coordinator.getActiveForScope("scope-a")).toBe(newer);
		expect(coordinator.getActiveForScope("scope-b")).toBe(otherScope);

		await coordinator.release(older);

		expect(coordinator.getActiveForScope("scope-a")).toBe(newer);
		expect(coordinator.getActiveForScope("scope-b")).toBe(otherScope);
	});

	it("serializes run leases", async () => {
		const { coordinator } = makeCoordinator();
		const run = startRun(coordinator);
		const order: string[] = [];
		let releaseFirst: () => void = () => {};
		const entered = Promise.withResolvers<undefined>();
		const abortQueued = new AbortController();

		const firstLease = coordinator.withRunLease(run, undefined, async () => {
			order.push("first-enter");
			entered.resolve(undefined);
			await new Promise<void>((resolve) => {
				releaseFirst = resolve;
			});
			order.push("first-exit");
		});
		// An aborted queued caller leaves the queue without entering or stranding the lease.
		const abortedLease = coordinator.withRunLease(run, abortQueued.signal, async () => {
			order.push("aborted-enter");
		});
		const secondLease = coordinator.withRunLease(run, undefined, async () => {
			order.push("second-enter");
		});

		await entered.promise;
		abortQueued.abort();
		await expect(abortedLease).rejects.toBeInstanceOf(CursorLiveRunAbortError);
		expect(order).toEqual(["first-enter"]);
		releaseFirst();
		await Promise.all([firstLease, secondLease]);

		expect(order).toEqual(["first-enter", "first-exit", "second-enter"]);
	});

	it("gives callers queued behind a releasing holder an explicit released result while pre-send still continues", async () => {
		const run = startRun(cursorLiveRuns, { id: "released-while-queued", scopeKey: "released-while-queued" });
		const holderEntered = Promise.withResolvers<undefined>();
		const holderExit = Promise.withResolvers<undefined>();
		const holder = cursorLiveRuns.withRunLease(run, undefined, async () => {
			holderEntered.resolve(undefined);
			await holderExit.promise;
			// A drain releases its run before its lease ends.
			await cursorLiveRuns.release(run);
			return "holder";
		});
		await holderEntered.promise;
		const queuedBodies: string[] = [];
		const queued = cursorLiveRuns.withRunLease(run, undefined, async () => {
			queuedBodies.push("queued");
		});
		const stream = createAssistantMessageEventStream();
		const push = vi.spyOn(stream, "push");
		const preSend = drainExistingCursorLiveRunBeforeSend({
			stream,
			partial: makeAssistantMessage(""),
			model: makeModel(),
			context: makeContext(),
			scopeKey: "released-while-queued",
		});

		holderExit.resolve(undefined);
		await Promise.all([holder, queued, preSend]);

		expect(queuedBodies).toEqual([]);
		expect(await holder).toEqual({ kind: "leased", value: "holder" });
		expect(await queued).toEqual({ kind: "released" });
		expect(await preSend).toBe("continueSend");
		expect(push).not.toHaveBeenCalled();
	});

	it.each(["revert", "abort"])("waits for a late steer acknowledgement after SDK completion: %s", async (action) => {
		const bridgeRun = makeBridgeRun("bridge", ["call"]);
		const run = startRun(cursorLiveRuns, { bridgeRun, scopeKey: "late-steer" });
		const started = Promise.withResolvers<undefined>();
		const ack = Promise.withResolvers<"revert_to_followup">();
		cursorLiveRuns.attachSdkRun(run, {
			cancel: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			steer: () => {
				started.resolve(undefined);
				return ack.promise;
			},
		});
		const context = makeContext();
		const index = context.messages.length;
		const overlay = { role: "user" as const, content: "late notice", timestamp: 3 };
		context.messages.push(
			{ role: "toolResult", toolCallId: "call", toolName: "read", content: [], isError: false, timestamp: 2 },
			overlay,
		);
		const controller = new AbortController();
		const stream = createAssistantMessageEventStream();
		const push = vi.spyOn(stream, "push");
		const drain = drainExistingCursorLiveRunBeforeSend({
			stream,
			partial: makeAssistantMessage(""),
			model: makeModel(),
			context,
			signal: controller.signal,
			scopeKey: run.sessionAgentScopeKey,
			request: { purpose: "normal", background: { index, toolCallId: "call", persistedLength: index + 1 } },
		});
		await started.promise;
		cursorLiveRuns.settle(run, { kind: "finished", finalText: "" });
		await scheduler.yield();
		expect(push).not.toHaveBeenCalledWith(expect.objectContaining({ type: "done" }));
		if (action === "abort") {
			controller.abort();
		} else {
			ack.resolve("revert_to_followup");
		}
		const [outcome] = await Promise.allSettled([drain]);
		const reason: unknown = expect.any(CursorLiveRunAbortError);
		const aborted = { status: "rejected", reason };
		const reverted = { status: "fulfilled", value: { messages: [overlay] } };
		expect(outcome).toMatchObject(action === "abort" ? aborted : reverted);
		expect(run.resources.kind).toBe("released");
	});

	it("does not steer a run released during bridge result delivery", async () => {
		const bridgeRun = makeBridgeRun("bridge", ["call"]);
		const run = startRun(cursorLiveRuns, { bridgeRun, scopeKey: "released-during-delivery" });
		const steer = vi.fn<(text: string) => Promise<"complete_delivered">>().mockResolvedValue("complete_delivered");
		cursorLiveRuns.attachSdkRun(run, { cancel: vi.fn<() => Promise<void>>().mockResolvedValue(undefined), steer });
		vi.mocked(bridgeRun.resolveToolResults).mockImplementationOnce(() => cursorLiveRuns.release(run));
		const context = makeContext();
		const index = context.messages.length;
		context.messages.push(
			{ role: "toolResult", toolCallId: "call", toolName: "read", content: [], isError: false, timestamp: 2 },
			{ role: "user", content: "overlay", timestamp: 3 },
		);
		const result = await drainExistingCursorLiveRunBeforeSend({
			stream: createAssistantMessageEventStream(),
			partial: makeAssistantMessage(""),
			model: makeModel(),
			context,
			scopeKey: run.sessionAgentScopeKey,
			request: {
				purpose: "normal",
				background: { index, toolCallId: "call", persistedLength: index + 1 },
			},
		});
		expect(result).toBe("continueSend");
		expect(bridgeRun.resolveToolResults).toHaveBeenCalledWith([context.messages[index]]);
		expect(steer).not.toHaveBeenCalled();
	});

	it("defers idle disposal while a run is leased", async () => {
		vi.useFakeTimers();
		const { coordinator, abandonSessionAgent } = makeCoordinator({ idleDisposeMs: 5 });
		const run = startRun(coordinator);
		const sdkCancel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		coordinator.attachSdkRun(run, { cancel: sdkCancel });
		let releaseLease: () => void = () => {};
		const leaseWaiting = Promise.withResolvers<undefined>();

		const lease = coordinator.withRunLease(run, undefined, async () => {
			coordinator.requestIdleDispose(run);
			await vi.advanceTimersByTimeAsync(20);
			expect(coordinator.count()).toBe(1);
			expect(sdkCancel).not.toHaveBeenCalled();
			leaseWaiting.resolve(undefined);
			await new Promise<void>((resolve) => {
				releaseLease = resolve;
			});
		});

		await leaseWaiting.promise;
		releaseLease();
		await lease;
		await vi.advanceTimersByTimeAsync(4);
		expect(coordinator.count()).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		await vi.waitFor(() => expect(coordinator.count()).toBe(0));
		expect(sdkCancel).toHaveBeenCalledTimes(1);
		expect(abandonSessionAgent).toHaveBeenCalledWith("scope-1");
	});

	it.each([600_001, 1])(
		"rearms an already requested full idle window after a %i ms lease without another disposal request",
		async (leaseMs) => {
			vi.useFakeTimers();
			const { coordinator, abandonSessionAgent } = makeCoordinator({ idleDisposeMs: 300_000 });
			const run = startRun(coordinator);
			const cancel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
			coordinator.attachSdkRun(run, { cancel });
			try {
				coordinator.requestIdleDispose(run);
				await vi.advanceTimersByTimeAsync(100_000);
				await coordinator.withRunLease(run, undefined, async () => {
					await vi.advanceTimersByTimeAsync(leaseMs);
					expect(run.resources.kind).toBe("open");
					expect(cancel).not.toHaveBeenCalled();
				});
				await vi.advanceTimersByTimeAsync(299_999);
				expect(run.resources.kind).toBe("open");
				await vi.advanceTimersByTimeAsync(1);
				expect(run.resources.kind).not.toBe("open");
				expect(coordinator.count()).toBe(0);
				expect(cancel).toHaveBeenCalledOnce();
				expect(abandonSessionAgent).toHaveBeenCalledExactlyOnceWith("scope-1");
			} finally {
				await coordinator.release(run);
			}
		},
	);

	it.each(["bridgeRun", "sessionBridgeRun"] as const)(
		"defers configured idle disposal on %s until the last owned call settles, then restarts the full window",
		async (slot) => {
			vi.stubEnv("PI_CURSOR_LIVE_RUN_IDLE_DISPOSE_MS", "900000");
			resetCursorNativeReplayIdleDisposeMs();
			vi.useFakeTimers();
			const coordinator = cursorLiveRuns;
			let pending = 2;
			let notify = () => {};
			const unsubscribe = vi.fn<() => void>();
			const bridge = makeBridgeRun("owned-question");
			bridge.hasPendingToolCalls = () => pending > 0;
			bridge.onPendingToolCallsChanged = (listener) => {
				notify = listener;
				return unsubscribe;
			};
			const run = startRun(coordinator, { [slot]: bridge, scopeKey: "owner" });
			const sibling = startRun(coordinator, { id: "sibling", scopeKey: "other-scope" });
			const pendingSibling = startRun(coordinator, {
				id: "pending-sibling",
				scopeKey: "pending-scope",
				bridgeRun: makeBridgeRun("other-bridge", ["other-call"]),
			});
			const cancel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
			coordinator.attachSdkRun(run, { cancel });
			coordinator.requestIdleDispose(run);
			coordinator.requestIdleDispose(sibling);
			coordinator.requestIdleDispose(pendingSibling);
			await vi.advanceTimersByTimeAsync(900_001);
			expect(run.resources.kind).toBe("open");
			expect(sibling.resources.kind).not.toBe("open");
			expect(cancel).not.toHaveBeenCalled();
			pending = 1;
			notify();
			await vi.advanceTimersByTimeAsync(900_001);
			expect(run.resources.kind).toBe("open");
			pending = 0;
			notify();
			await vi.advanceTimersByTimeAsync(899_999);
			expect(run.resources.kind).toBe("open");
			await vi.advanceTimersByTimeAsync(1);
			expect(run.resources.kind).not.toBe("open");
			expect(pendingSibling.resources.kind).toBe("open");
			expect(cancel).toHaveBeenCalledOnce();
			expect(unsubscribe).toHaveBeenCalledOnce();
		},
	);

	it("deduplicates identical bridge slots, rechecks silent pending state, and tolerates unsubscribe failures", async () => {
		vi.useFakeTimers();
		const { coordinator } = makeCoordinator({ idleDisposeMs: 5 });
		let pending = false;
		const unsubscribe = vi.fn<() => void>(() => {
			throw new Error("detach failed");
		});
		const bridge = makeBridgeRun("same-bridge");
		bridge.hasPendingToolCalls = () => pending;
		bridge.onPendingToolCallsChanged = vi.fn<CursorPiToolBridgeRun["onPendingToolCallsChanged"]>(() => unsubscribe);
		const run = startRun(coordinator, { bridgeRun: bridge, sessionBridgeRun: bridge });
		coordinator.requestIdleDispose(run);
		pending = true;
		await vi.advanceTimersByTimeAsync(10);
		expect(run.resources.kind).toBe("open");
		expect(bridge.onPendingToolCallsChanged).toHaveBeenCalledOnce();
		await coordinator.release(run);
		expect(unsubscribe).toHaveBeenCalledOnce();
		expect(bridge.cancel).toHaveBeenCalledOnce();
		expect(coordinator.count()).toBe(0);
	});

	it("cancels an armed idle timer when a call becomes pending and preserves explicit release", async () => {
		vi.stubEnv("PI_CURSOR_LIVE_RUN_IDLE_DISPOSE_MS", "5");
		resetCursorNativeReplayIdleDisposeMs();
		vi.useFakeTimers();
		const coordinator = cursorLiveRuns;
		let pending = false;
		let notify = () => {};
		const bridge = makeBridgeRun("owned-question");
		bridge.hasPendingToolCalls = () => pending;
		bridge.onPendingToolCallsChanged = (listener) => {
			notify = listener;
			return () => {};
		};
		const run = startRun(coordinator, { bridgeRun: bridge, scopeKey: "explicit-release" });
		coordinator.requestIdleDispose(run);
		await vi.advanceTimersByTimeAsync(4);
		pending = true;
		notify();
		await vi.advanceTimersByTimeAsync(30);
		expect(run.resources.kind).toBe("open");
		await coordinator.release(run);
		expect(run.resources.kind).toBe("released");
		expect(bridge.cancel).toHaveBeenCalledOnce();
	});

	it("keeps emitted slow tool and question bridge work alive until the last matching result settles", async () => {
		const requests: CursorPiBridgeToolRequest[] = [];
		const pi = createBridgePiHarness({
			active: ["slow_tool", "cursor_ask_question"],
			tools: ["slow_tool", "cursor_ask_question"].map((name) => createTestToolInfo(name, Type.Object({}), name)),
		});
		const bridge = bridgeTestUtils.createRegistry(pi, {});
		const bridgeRun = await bridge.createRun({ onToolRequest: (request) => requests.push(request) });
		const client = new Client({ name: "pending-idle-regression", version: "1" });
		const transport = new StreamableHTTPClientTransport(new URL(getCursorPiBridgeMcpUrl(bridgeRun)));
		const { coordinator, abandonSessionAgent } = makeCoordinator({ idleDisposeMs: 300_000 });
		const sdkCancel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		let run: CursorLiveRun | undefined;
		try {
			await client.connect(transport);
			vi.useFakeTimers();
			const calls = ["slow_tool", "cursor_ask_question"].map((name) =>
				client
					.callTool({ name: `pi__${name}`, arguments: {} }, { timeout: 3_600_000 })
					.catch((error: unknown) => error),
			);
			await vi.waitFor(() => expect(requests).toHaveLength(2), { interval: 1 });
			run = startRun(coordinator, { bridgeRun, sessionBridgeRun: bridgeRun });
			coordinator.attachSdkRun(run, { cancel: sdkCancel });
			const ownedRun = run;
			await coordinator.withRunLease(run, undefined, async () => {
				for (const request of requests) {
					coordinator.queueEvent(ownedRun, { type: "bridge-tool", request });
				}
				expect(coordinator.collectBridgeToolBatch(ownedRun)).toEqual(requests);
				coordinator.requestIdleDispose(ownedRun);
			});
			await vi.advanceTimersByTimeAsync(600_000);
			expect(coordinator.getActiveForScope()?.id).toBe(run.id);
			expect(sdkCancel).not.toHaveBeenCalled();
			expect(abandonSessionAgent).not.toHaveBeenCalled();

			const result = (id: string) => ({
				role: "toolResult" as const,
				toolCallId: id,
				toolName: "slow_tool",
				content: [{ type: "text" as const, text: "same-run answer" }],
				isError: false,
				timestamp: 1,
			});
			assert.isDefined(requests[0]);
			assert.isDefined(requests[1]);
			for (const id of ["unrelated-call", requests[0].piToolCallId]) {
				const resolution = bridgeRun.resolveToolResults([result(id)]);
				await vi.advanceTimersByTimeAsync(0);
				await resolution;
			}
			await vi.advanceTimersByTimeAsync(600_000);
			expect(coordinator.getActiveForScope()?.id).toBe(run.id);
			expect(bridgeRun.hasPendingPiToolCallId(requests[1].piToolCallId)).toBe(true);
			const resolution = bridgeRun.resolveToolResults([result(requests[1].piToolCallId)]);
			await vi.advanceTimersByTimeAsync(0);
			await resolution;
			for (const call of calls) {
				expect(await call).toMatchObject({ content: [{ type: "text", text: "same-run answer" }] });
			}
			expect(coordinator.getActiveForScope()?.id).toBe(run.id);
			await vi.advanceTimersByTimeAsync(299_999);
			expect(sdkCancel).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			expect(coordinator.count()).toBe(0);
			expect(sdkCancel).toHaveBeenCalledOnce();
			expect(abandonSessionAgent).toHaveBeenCalledExactlyOnceWith("scope-1");
		} finally {
			vi.useRealTimers();
			if (run) {
				await coordinator.release(run);
			}
			await client.close();
			await transport.close();
			await bridge.disposeAll();
		}
	});

	it("releases successful runs idempotently without abandoning pooled session resources", async () => {
		vi.useFakeTimers();
		const { coordinator, deleteNativeToolDisplay, abandonSessionAgent } = makeCoordinator({ idleDisposeMs: 5 });
		const bridgeRun = makeBridgeRun("non-session-bridge");
		const sessionBridgeRun = makeBridgeRun("session-bridge");
		const run = startRun(coordinator, { bridgeRun, sessionBridgeRun });
		const sdkCancel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		coordinator.attachSdkRun(run, { cancel: sdkCancel });
		run.recordedToolDisplayIds.push("tool-1", "tool-2");
		const waitForProgress = coordinator.waitForProgress(run);

		coordinator.settle(run, { kind: "finished", finalText: "done" });
		await waitForProgress;
		await coordinator.release(run);
		await coordinator.release(run);
		await vi.advanceTimersByTimeAsync(10);

		expect(coordinator.count()).toBe(0);
		expect(deleteNativeToolDisplay).toHaveBeenCalledTimes(2);
		expect(deleteNativeToolDisplay).toHaveBeenCalledWith("tool-1");
		expect(deleteNativeToolDisplay).toHaveBeenCalledWith("tool-2");
		expect(bridgeRun.cancel).toHaveBeenCalledTimes(1);
		expect(bridgeRun.dispose).toHaveBeenCalledTimes(1);
		expect(sessionBridgeRun.setOnToolRequest).toHaveBeenCalledTimes(1);
		expect(sessionBridgeRun.setOnToolRequest).toHaveBeenCalledWith(undefined);
		expect(sessionBridgeRun.dispose).not.toHaveBeenCalled();
		expect(sdkCancel).not.toHaveBeenCalled();
		expect(abandonSessionAgent).not.toHaveBeenCalled();
	});

	it.each([
		{ label: "still running", settled: undefined, abandonsSdkRun: true },
		{
			label: "cancelled",
			settled: { kind: "cancelled", abortMessage: "Cancelled: Cursor SDK run was cancelled." },
			abandonsSdkRun: false,
		},
		{ label: "failed", settled: { kind: "error", errorMessage: "run failed" }, abandonsSdkRun: false },
	] as const)(
		"releases unsuccessful ($label) session-bridge runs idempotently and abandons the session agent",
		async ({ settled, abandonsSdkRun }) => {
			const { coordinator, deleteNativeToolDisplay, abandonSessionAgent } = makeCoordinator();
			const sessionBridgeRun = makeBridgeRun("session-bridge", ["pending-tool"]);
			const unsubscribe = vi.fn<() => void>();
			sessionBridgeRun.onPendingToolCallsChanged = vi.fn<CursorPiToolBridgeRun["onPendingToolCallsChanged"]>(
				() => unsubscribe,
			);
			const run = startRun(coordinator, { bridgeRun: sessionBridgeRun, sessionBridgeRun, scopeKey: "scope-error" });
			const sdkCancel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
			const onAbandon = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
			coordinator.attachSdkRun(run, { cancel: sdkCancel });
			run.onAbandon = onAbandon;
			run.recordedToolDisplayIds.push("tool-1");
			if (settled) {
				coordinator.settle(run, settled);
			}
			const waitForProgress = coordinator.waitForProgress(run);

			await coordinator.release(run);
			await waitForProgress;
			await coordinator.release(run);

			expect(coordinator.count()).toBe(0);
			expect(deleteNativeToolDisplay).toHaveBeenCalledOnce();
			expect(sessionBridgeRun.cancel).toHaveBeenCalledTimes(1);
			expect(sessionBridgeRun.setOnToolRequest).toHaveBeenCalledWith(undefined);
			expect(sessionBridgeRun.onPendingToolCallsChanged).toHaveBeenCalledOnce();
			expect(unsubscribe).toHaveBeenCalledOnce();
			expect(sessionBridgeRun.dispose).not.toHaveBeenCalled();
			// Only a run still running at release is cancelled and recorded as abandoned usage.
			expect(sdkCancel).toHaveBeenCalledTimes(abandonsSdkRun ? 1 : 0);
			expect(onAbandon).toHaveBeenCalledTimes(abandonsSdkRun ? 1 : 0);
			expect(abandonSessionAgent).toHaveBeenCalledOnce();
			expect(abandonSessionAgent).toHaveBeenCalledWith("scope-error");
		},
	);

	it.each([
		{ label: "completes", failure: undefined },
		{ label: "fails", failure: new Error("abandon failed") },
	])("gives every release caller the same completion and keeps the result when cleanup $label", async ({ failure }) => {
		const { coordinator, abandonSessionAgent } = makeCoordinator();
		const cleanup = Promise.withResolvers<undefined>();
		abandonSessionAgent.mockReturnValueOnce(cleanup.promise);
		const run = startRun(coordinator, { scopeKey: "scope-release" });
		const sdkCancel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		coordinator.attachSdkRun(run, { cancel: sdkCancel });
		const settledCallers: string[] = [];
		const callRelease = async (caller: string) => {
			try {
				await coordinator.release(run);
				settledCallers.push(`${caller}: released`);
			} catch (error) {
				settledCallers.push(`${caller}: ${error instanceof Error ? error.message : String(error)}`);
			}
		};

		const concurrentCallers = [callRelease("first"), callRelease("second")];
		await vi.waitFor(() => expect(abandonSessionAgent).toHaveBeenCalledOnce(), { interval: 1 });
		expect(run.resources.kind).toBe("releasing");
		expect(coordinator.count()).toBe(0);
		expect(settledCallers).toEqual([]);

		if (failure) {
			cleanup.reject(failure);
		} else {
			cleanup.resolve(undefined);
		}
		await Promise.all(concurrentCallers);
		const result = failure ? failure.message : "released";
		expect(settledCallers).toEqual([`first: ${result}`, `second: ${result}`]);
		expect(run.resources).toEqual({
			kind: "released",
			result: failure ? { status: "rejected", reason: failure } : { status: "fulfilled", value: undefined },
		});
		await callRelease("later");
		expect(settledCallers.at(-1)).toBe(`later: ${result}`);
		expect(sdkCancel).toHaveBeenCalledOnce();
		expect(abandonSessionAgent).toHaveBeenCalledOnce();
	});

	it("suppresses process-level SDK abort errors while cancelling an abandoned live run", async () => {
		const { coordinator, abandonSessionAgent } = makeCoordinator();
		const run = startRun(coordinator, { scopeKey: "scope-abort" });
		const sdkCancelError = makeCursorSdkAbortConnectError();
		const sdkCancel = vi.fn<() => Promise<void>>().mockImplementation(async () => {
			const emitter: NodeJS.EventEmitter = process;
			emitter.emit("uncaughtException", sdkCancelError, "uncaughtException");
			throw sdkCancelError;
		});
		coordinator.attachSdkRun(run, { cancel: sdkCancel });
		let listenerCalled = false;
		const listener = () => {
			listenerCalled = true;
		};
		process.once("uncaughtException", listener);

		try {
			await coordinator.release(run);
		} finally {
			process.removeListener("uncaughtException", listener);
		}

		expect(listenerCalled).toBe(false);
		expect(sdkCancel).toHaveBeenCalledOnce();
		expect(abandonSessionAgent).toHaveBeenCalledWith("scope-abort");
		expect(cursorSdkProcessGuardTestUtils.activeProviderTurnCount()).toBe(0);
	});

	it("matches bridge tool results when no native replay id is present", () => {
		const { coordinator } = makeCoordinator();
		const pending = new Set(["pi-call-1"]);
		const bridgeRun: CursorPiToolBridgeRun = {
			...makeBridgeRun("bridge-1"),
			hasPendingToolCalls: () => pending.size > 0,
			hasPendingPiToolCallId: vi.fn<(piToolCallId: string) => boolean>((piToolCallId: string) =>
				pending.has(piToolCallId),
			),
		};
		const run = startRun(coordinator, { id: "bridge-1", bridgeRun });
		coordinator.queueEvent(run, {
			type: "bridge-tool",
			request: {
				runId: "bridge-1",
				bridgeCallId: "bridge-1-call-1",
				piToolCallId: "pi-call-1",
				piToolName: "read",
				mcpToolName: "pi__read",
				args: {},
			},
		});
		const context = makeContext([
			{ role: "user", content: "run bridge", timestamp: 1 },
			{ role: "toolResult", toolCallId: "pi-call-1", toolName: "read", content: [], isError: false, timestamp: 2 },
		]);

		expect(coordinator.getPendingFromContext(context, replayIdFromToolCallId, run.sessionAgentScopeKey)).toBe(run);

		// Delivering the Pi result settles the pending MCP waiter, while the run still owns the call it issued.
		pending.clear();
		expect(coordinator.getPendingFromContext(context, replayIdFromToolCallId, run.sessionAgentScopeKey)).toBe(run);

		const laterRun = startRun(coordinator, {
			id: "bridge-2",
			scopeKey: "scope-2",
			bridgeRun,
			sessionBridgeRun: bridgeRun,
		});
		expect(
			coordinator.getPendingFromContext(context, replayIdFromToolCallId, laterRun.sessionAgentScopeKey),
		).toBeUndefined();
	});
});
