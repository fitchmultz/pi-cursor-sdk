import { scheduler } from "node:timers/promises";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeAssistantMessage, makeContext, makeModel } from "./helpers/pi-harness.js";
import { CursorLiveRunAbortError } from "../src/cursor-live-run-coordinator.js";
import {
	cursorLiveRuns,
	drainCursorLiveRunTurn,
	drainExistingCursorLiveRunBeforeSend,
	releaseAllPendingCursorLiveRunsForTests,
} from "../src/cursor-provider-live-run-drain.js";
import { makeBridgeRun, startRun } from "./helpers/cursor-live-run-fixtures.js";

describe("draining a pending Cursor run", () => {
	afterEach(async () => {
		try {
			await releaseAllPendingCursorLiveRunsForTests();
		} finally {
			vi.restoreAllMocks();
		}
	});

	it("does not emit an empty tool-use turn when every queued bridge call expired", async () => {
		// All events are queued before draining; this case does not test batch-settling time.
		vi.spyOn(scheduler, "wait").mockResolvedValue(undefined);
		const bridgeRun = makeBridgeRun("bridge-expired");
		const run = startRun(cursorLiveRuns, { bridgeRun });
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

	it("gives callers queued behind a releasing holder an explicit released result while pre-send still continues", async () => {
		const run = startRun(cursorLiveRuns);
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
			scopeKey: run.sessionAgentScopeKey,
		});

		holderExit.resolve(undefined);
		const [held, queuedResult, preSendResult] = await Promise.all([holder, queued, preSend]);

		expect(queuedBodies).toEqual([]);
		expect(held).toEqual({ kind: "leased", value: "holder" });
		expect(queuedResult).toEqual({ kind: "released" });
		expect(preSendResult).toBe("continueSend");
		expect(push).not.toHaveBeenCalled();
	});

	it.each(["revert", "abort"])("waits for a late steer acknowledgement after SDK completion: %s", async (action) => {
		const bridgeRun = makeBridgeRun("bridge", ["call"]);
		const run = startRun(cursorLiveRuns, { bridgeRun });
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
		const drain = Promise.allSettled([
			drainExistingCursorLiveRunBeforeSend({
				stream,
				partial: makeAssistantMessage(""),
				model: makeModel(),
				context,
				signal: controller.signal,
				scopeKey: run.sessionAgentScopeKey,
				request: { purpose: "normal", background: { index, toolCallId: "call", persistedLength: index + 1 } },
			}),
		]);
		try {
			await started.promise;
			cursorLiveRuns.settle(run, { kind: "finished", finalText: "" });
			await scheduler.yield();
			expect(push).not.toHaveBeenCalledWith(expect.objectContaining({ type: "done" }));
			if (action === "abort") {
				controller.abort();
			} else {
				ack.resolve("revert_to_followup");
			}
			const [outcome] = await drain;
			const reason: unknown = expect.any(CursorLiveRunAbortError);
			const aborted = { status: "rejected", reason };
			const reverted = { status: "fulfilled", value: { messages: [overlay] } };
			expect(outcome).toMatchObject(action === "abort" ? aborted : reverted);
			expect(run.resources.kind).toBe("released");
		} finally {
			controller.abort();
			ack.resolve("revert_to_followup");
			await drain;
		}
	});

	it("does not steer a run released during bridge result delivery", async () => {
		const bridgeRun = makeBridgeRun("bridge", ["call"]);
		const run = startRun(cursorLiveRuns, { bridgeRun });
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
});
