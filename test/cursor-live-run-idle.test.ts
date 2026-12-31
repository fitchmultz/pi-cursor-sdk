import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Type } from "typebox";
import { createBridgePiHarness, createTestToolInfo, getCursorPiBridgeMcpUrl } from "./helpers/pi-harness.js";
import { __testUtils as bridgeTestUtils, type CursorPiBridgeToolRequest } from "../src/cursor-pi-tool-bridge.js";
import type { CursorLiveRun } from "../src/cursor-live-run-coordinator.js";
import {
	cursorLiveRuns,
	releaseAllPendingCursorLiveRunsForTests,
	resetCursorNativeReplayIdleDisposeMs,
	setCursorNativeReplayIdleDisposeMs,
} from "../src/cursor-provider-live-run-drain.js";
import { makeBridgeRun, makeCoordinator, startRun } from "./helpers/cursor-live-run-fixtures.js";

describe("live Cursor run idle disposal", () => {
	afterEach(async () => {
		try {
			await releaseAllPendingCursorLiveRunsForTests();
		} finally {
			resetCursorNativeReplayIdleDisposeMs();
			vi.unstubAllEnvs();
			vi.useRealTimers();
		}
	});

	it.each([
		[undefined, 300_000],
		["0", 300_000],
		["1.5", 300_000],
		["1\n", 300_000],
		["1e3", 300_000],
		["2147483648", 300_000],
		["0001", 1],
		["2147483647", 2_147_483_647],
	])("disposes an eligible run at the selected deadline for env %j (%i ms)", async (raw, expected) => {
		vi.stubEnv("PI_CURSOR_LIVE_RUN_IDLE_DISPOSE_MS", raw);
		vi.useFakeTimers();
		const run = startRun(cursorLiveRuns);
		const cancel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		cursorLiveRuns.attachSdkRun(run, { cancel });
		cursorLiveRuns.requestIdleDispose(run);
		await vi.advanceTimersByTimeAsync(expected - 1);
		expect(cancel).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(cancel).toHaveBeenCalledOnce();
	});

	it("uses the override until reset restores the configured idle deadline", async () => {
		vi.stubEnv("PI_CURSOR_LIVE_RUN_IDLE_DISPOSE_MS", "900000");
		vi.useFakeTimers();
		setCursorNativeReplayIdleDisposeMs(2);
		const overridden = startRun(cursorLiveRuns, { id: "override" });
		cursorLiveRuns.requestIdleDispose(overridden);
		await vi.advanceTimersByTimeAsync(1);
		expect(overridden.resources.kind).toBe("open");
		await vi.advanceTimersByTimeAsync(1);
		expect(overridden.resources.kind).not.toBe("open");
		resetCursorNativeReplayIdleDisposeMs();
		const configured = startRun(cursorLiveRuns, { id: "reset" });
		cursorLiveRuns.requestIdleDispose(configured);
		await vi.advanceTimersByTimeAsync(899_999);
		expect(configured.resources.kind).toBe("open");
		await vi.advanceTimersByTimeAsync(1);
		expect(configured.resources.kind).not.toBe("open");
	});

	it("defers idle disposal while a run is leased", async () => {
		vi.useFakeTimers();
		const { coordinator, abandonSessionAgent } = makeCoordinator(5);
		const run = startRun(coordinator);
		const sdkCancel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		coordinator.attachSdkRun(run, { cancel: sdkCancel });
		await coordinator.withRunLease(run, undefined, async () => {
			coordinator.requestIdleDispose(run);
			await vi.advanceTimersByTimeAsync(20);
			expect(coordinator.count()).toBe(1);
			expect(sdkCancel).not.toHaveBeenCalled();
		});
		await vi.advanceTimersByTimeAsync(4);
		expect(coordinator.count()).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(coordinator.count()).toBe(0);
		expect(sdkCancel).toHaveBeenCalledTimes(1);
		expect(abandonSessionAgent).toHaveBeenCalledWith("scope-1");
	});

	it.each([600_001, 1])(
		"rearms an already requested full idle window after a %i ms lease without another disposal request",
		async (leaseMs) => {
			vi.useFakeTimers();
			const { coordinator, abandonSessionAgent } = makeCoordinator(300_000);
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
			vi.useFakeTimers();
			const { coordinator } = makeCoordinator(900_000);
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
			const cancel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
			coordinator.attachSdkRun(run, { cancel });
			coordinator.requestIdleDispose(run);
			await vi.advanceTimersByTimeAsync(900_001);
			expect(run.resources.kind).toBe("open");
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
			expect(cancel).toHaveBeenCalledOnce();
			expect(unsubscribe).toHaveBeenCalledOnce();
		},
	);

	it("cancels an armed idle timer when a call becomes pending and preserves explicit release", async () => {
		vi.useFakeTimers();
		const { coordinator } = makeCoordinator(5);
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
		const { coordinator, abandonSessionAgent } = makeCoordinator(300_000);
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
});
