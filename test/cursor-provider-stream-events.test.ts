import { describe, it, expect, vi, beforeEach } from "vitest";
import {
	resetCursorProviderTestState,
	makeModel,
	makeContext,
	collectEvents,
	collectTextDeltas,
	collectThinkingDeltas,
	getEventsOfType,
	getDoneEvent,
	getErrorEvent,
	type CursorDeltaHandler,
	mockCreatedAgent,
	asMockCursorRun,
	asMockSdkAgent,
	mockedCreate,
	registerNativeToolDisplayForTest,
} from "./helpers/cursor-provider-harness.js";
import type { Run, RunResult } from "@cursor/sdk";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";

describe("streamCursor stream events", () => {
	beforeEach(resetCursorProviderTestState);

	it("serializes concurrent Cursor turns for one pi session across model selections", async () => {
		let activeSends = 0;
		let maxActiveSends = 0;
		let releaseFirstSend!: () => void;
		const firstSendReleased = new Promise<void>((resolve) => {
			releaseFirstSend = resolve;
		});
		let firstSendStarted = false;
		const sendFor = (label: string) =>
			vi
				.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
				.mockImplementation(async (_msg, opts) => {
					activeSends += 1;
					maxActiveSends = Math.max(maxActiveSends, activeSends);
					if (label === "first") {
						firstSendStarted = true;
						await firstSendReleased;
					} else if (!firstSendStarted) {
						throw new Error("Expected first send to start before second send");
					}
					opts.onDelta({ update: { type: "text-delta", text: `${label}-answer` } });
					activeSends -= 1;
					return asMockCursorRun({
						id: `${label}-run`,
						agentId: `${label}-agent`,
						status: "finished",
						wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({ id: `${label}-run`, status: "finished" }),
					});
				});
		const firstSend = sendFor("first");
		const secondSend = sendFor("second");
		mockedCreate
			.mockResolvedValueOnce(asMockSdkAgent({ agentId: "first-agent", send: firstSend }))
			.mockResolvedValueOnce(asMockSdkAgent({ agentId: "second-agent", send: secondSend }));

		const firstEventsPromise = collectEvents(
			streamCursor(makeModel("composer-2.5"), makeContext([{ role: "user", content: "first task", timestamp: 1 }]), {
				apiKey: "test-key",
			}),
		);
		const secondEventsPromise = collectEvents(
			streamCursor(makeModel("gpt-5.5@272k"), makeContext([{ role: "user", content: "second task", timestamp: 1 }]), {
				apiKey: "test-key",
				reasoning: "medium",
			}),
		);
		await vi.waitFor(() => expect(firstSend).toHaveBeenCalledTimes(1));
		expect(secondSend).not.toHaveBeenCalled();

		releaseFirstSend();
		const [firstEvents, secondEvents] = await Promise.all([firstEventsPromise, secondEventsPromise]);

		expect(maxActiveSends).toBe(1);
		expect(collectTextDeltas(firstEvents)).toBe("first-answer");
		expect(collectTextDeltas(secondEvents)).toBe("second-answer");
		expect(mockedCreate).toHaveBeenCalledTimes(2);
	});

	it("aborts a queued Cursor turn without waiting for or releasing the active turn's live SDK run", async () => {
		// The active turn's live run is this scope's pending run. The queued request never
		// holds the turn lease, so its abort must leave that SDK run and agent alone; native
		// replay/display setup enables that pending-live-run path, making the no-cancel/
		// no-dispose assertions nonvacuous.
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		await registerNativeToolDisplayForTest([]);
		const firstRunFinished = Promise.withResolvers<undefined>();
		const firstWait = vi.fn<() => Promise<RunResult>>(async () => {
			await firstRunFinished.promise;
			return { id: "first-run", status: "finished" as const };
		});
		const firstCancel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const firstDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const firstSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({ update: { type: "text-delta", text: "first-answer" } });
				return asMockCursorRun({
					id: "first-run",
					agentId: "first-agent",
					status: "running",
					wait: firstWait,
					cancel: firstCancel,
				});
			});
		mockedCreate.mockResolvedValueOnce(
			asMockSdkAgent({ agentId: "first-agent", send: firstSend, [Symbol.asyncDispose]: firstDispose }),
		);

		const firstEventsPromise = collectEvents(
			streamCursor(makeModel("composer-2.5"), makeContext([{ role: "user", content: "first task", timestamp: 1 }]), {
				apiKey: "test-key",
			}),
		);
		// wait() starts only after the SDK run is attached to the scope's live run.
		await vi.waitFor(() => expect(firstWait).toHaveBeenCalledTimes(1));
		const controller = new AbortController();
		const secondEventsPromise = collectEvents(
			streamCursor(makeModel("gpt-5.5@272k"), makeContext([{ role: "user", content: "second task", timestamp: 1 }]), {
				apiKey: "test-key",
				reasoning: "medium",
				signal: controller.signal,
			}),
		);

		controller.abort();
		const secondEvents = await secondEventsPromise;
		expect(secondEvents[0]?.type).toBe("start");
		expect(getErrorEvent(secondEvents).reason).toBe("aborted");
		expect(mockedCreate).toHaveBeenCalledTimes(1);
		expect(firstCancel).not.toHaveBeenCalled();
		expect(firstDispose).not.toHaveBeenCalled();

		const thirdSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({ update: { type: "text-delta", text: "third-answer" } });
				return asMockCursorRun({
					id: "third-run",
					agentId: "third-agent",
					status: "finished",
					wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({ id: "third-run", status: "finished" }),
				});
			});
		mockedCreate.mockResolvedValueOnce(asMockSdkAgent({ agentId: "third-agent", send: thirdSend }));
		const thirdEventsPromise = collectEvents(
			streamCursor(makeModel("gpt-5.5@272k"), makeContext([{ role: "user", content: "third task", timestamp: 1 }]), {
				apiKey: "test-key",
				reasoning: "medium",
			}),
		);

		firstRunFinished.resolve(undefined);
		const firstEvents = await firstEventsPromise;
		expect(getDoneEvent(firstEvents).reason).toBe("stop");
		expect(collectTextDeltas(firstEvents)).toBe("first-answer");
		expect(firstCancel).not.toHaveBeenCalled();
		expect(collectTextDeltas(await thirdEventsPromise)).toBe("third-answer");
	});

	it("emits createPlan args as final visible text when native replay is unavailable", async () => {
		const plan = "Plan:\n1. Create calculator UI.\n2. Implement addition and subtraction.\n3. Add tests.";
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({ update: { type: "text-delta", text: "Switching to plan mode.\n" } });
				opts.onDelta({
					update: {
						type: "tool-call-completed",
						toolCall: { name: "createPlan", args: { plan }, result: { status: "success", value: {} } },
						callId: "plan-1",
					},
				});
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi
						.fn<() => Promise<RunResult>>()
						.mockResolvedValue({ id: "run-1", status: "finished", result: "Switching to plan mode.\n" }),
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const text = collectTextDeltas(events);
		const trace = collectThinkingDeltas(events);
		const done = getDoneEvent(events);

		expect(text).toBe(`Switching to plan mode.\n${plan}`);
		expect(trace).toContain("Create calculator UI");
		expect(done.message.content[0]).toEqual({ type: "text", text: `Switching to plan mode.\n${plan}` });
	});

	it("emits thinking deltas as pi thinking stream events", async () => {
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({ update: { type: "thinking-delta", text: "hmm" } });
				opts.onDelta({ update: { type: "thinking-delta", text: " let me think" } });
				opts.onDelta({ update: { type: "thinking-completed" } });
				opts.onDelta({ update: { type: "text-delta", text: "answer" } });
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({ id: "run-1", status: "finished" }),
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const stream = streamCursor(makeModel(), makeContext(), { apiKey: "test-key" });
		const events = await collectEvents(stream);

		const thinkingDeltas = getEventsOfType(events, "thinking_delta");
		expect(thinkingDeltas).toHaveLength(2);

		const thinkingEnd = events.find((event) => event.type === "thinking_end");
		expect(thinkingEnd).toBeDefined();
	});

	it("keeps late cursor thinking in the saved content order after live text", async () => {
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({ update: { type: "text-delta", text: "Final answer" } });
				opts.onDelta({ update: { type: "thinking-delta", text: "late trace" } });
				opts.onDelta({ update: { type: "thinking-completed" } });
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({ id: "run-1", status: "finished" }),
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const stream = streamCursor(makeModel(), makeContext(), { apiKey: "test-key" });
		const events = await collectEvents(stream);
		const done = getDoneEvent(events);

		expect(done.message.content).toEqual([
			{ type: "text", text: "Final answer" },
			{ type: "thinking", thinking: "late trace" },
		]);
	});
});
