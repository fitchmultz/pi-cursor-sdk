import { describe, expect, it, vi } from "vitest";
import { makeContext } from "./helpers/pi-harness.js";
import type { CursorPiToolBridgeRun } from "../src/cursor-pi-tool-bridge.js";
import {
	CursorLiveRunAbortError,
	hasTrailingUserMessagesAfterToolResults,
} from "../src/cursor-live-run-coordinator.js";
import { __testUtils as cursorSdkProcessGuardTestUtils } from "../src/cursor-sdk-process-error-guard.js";
import { makeBridgeRun, makeCoordinator, startRun } from "./helpers/cursor-live-run-fixtures.js";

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

function replayIdFromToolCallId(toolCallId: string): string | undefined {
	return /^(cursor-replay-\d+)-tool-\d+$/.exec(toolCallId)?.[1];
}

describe("cursor live run coordinator", () => {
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

	it("detaches a shared bridge only once and continues cleanup if detachment fails", async () => {
		const { coordinator } = makeCoordinator();
		const unsubscribe = vi.fn<() => void>(() => {
			throw new Error("detach failed");
		});
		const bridge = makeBridgeRun("same-bridge");
		bridge.onPendingToolCallsChanged = vi.fn<CursorPiToolBridgeRun["onPendingToolCallsChanged"]>(() => unsubscribe);
		const run = startRun(coordinator, { bridgeRun: bridge, sessionBridgeRun: bridge });
		expect(bridge.onPendingToolCallsChanged).toHaveBeenCalledOnce();
		await coordinator.release(run);
		expect(unsubscribe).toHaveBeenCalledOnce();
		expect(bridge.cancel).toHaveBeenCalledOnce();
		expect(coordinator.count()).toBe(0);
	});

	it("releases successful runs idempotently without abandoning pooled session resources", async () => {
		const { coordinator, deleteNativeToolDisplay, abandonSessionAgent } = makeCoordinator();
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
