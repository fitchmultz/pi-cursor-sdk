import type { Run, RunResult, SDKUserMessage } from "@cursor/sdk";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { installCursorProviderVirtualTime } from "./helpers/cursor-provider-virtual-time.js";
import { Type } from "typebox";
import {
	resetCursorProviderTestState,
	mockedCreate,
	makeModel,
	makeContext,
	collectEvents,
	collectTextDeltas,
	collectThinkingDeltas,
	getEventsOfType,
	getDoneEvent,
	getErrorEvent,
	hasEventType,
	isToolCallBlock,
	registerNativeToolDisplayForTest,
	type CursorDeltaHandler,
	type RegisteredTool,
	mockCreatedAgent,
	asMockCursorRun,
	deferredRunWait,
	emitCompletedSdkToolCall,
	toolResultMessage,
	createExtensionTestContext,
	sdkUserMessageText,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { __testUtils as cursorProviderTestUtils } from "../src/cursor-provider.js";
import { __testUtils as sessionAgentTestUtils } from "../src/cursor-session-agent.js";
import { __testUtils as cursorSessionScopeTestUtils } from "../src/cursor-session-scope.js";

const GIT_STATUS_CALL = {
	name: "bash",
	args: { command: "git status" },
	value: { stdout: "clean", stderr: "", exitCode: 0 },
};

describe("streamCursor native replay live run: lifecycle and steering", () => {
	beforeEach(resetCursorProviderTestState);
	installCursorProviderVirtualTime();

	it("does not replay queued live-run tools that became inactive after the run started", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		let firstOnDelta: CursorDeltaHandler | undefined;
		const run = deferredRunWait();
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				firstOnDelta = opts.onDelta;
				emitCompletedSdkToolCall(opts.onDelta, {
					callId: "read-1",
					name: "read",
					args: { path: "README.md" },
					value: { content: "# Project" },
				});
				return asMockCursorRun({ id: "run-1", agentId: "agent-1", status: "running", wait: run.wait });
			});
		mockCreatedAgent({ send: mockSend });

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const firstDone = getDoneEvent(firstEvents);
		const readCall = firstDone.message.content.find(isToolCallBlock);
		const readTool = registeredTools.find((tool) => tool.name === "read");
		if (!readTool || !readCall || !firstOnDelta) {
			throw new Error("Expected read tool, read call, and delta handler");
		}
		const readResult = await readTool.execute(
			readCall.id,
			readCall.arguments,
			undefined,
			undefined,
			createExtensionTestContext(),
		);

		emitCompletedSdkToolCall(firstOnDelta, {
			callId: "grep-1",
			name: "grep",
			args: { pattern: "metric-link", path: "src/app/globals.css" },
			value: { matches: ["src/app/globals.css"] },
		});
		run.settle({ id: "run-1", status: "finished", result: "Done." });

		const replayContext = makeContext();
		replayContext.tools = [{ name: "read", description: "Read files", parameters: Type.Object({}) }];
		replayContext.messages = [...replayContext.messages, firstDone.message, toolResultMessage(readCall, readResult, 2)];

		const replayEvents = await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));

		expect(hasEventType(replayEvents, "toolcall_start")).toBe(false);
		expect(collectThinkingDeltas(replayEvents)).toContain("grep");
	});

	it("replaces an active live run when a steering user message follows tool results", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		let sendCallCount = 0;
		let firstOnDelta: CursorDeltaHandler | undefined;
		const mockSend = vi
			.fn<(message: string | SDKUserMessage, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (message, opts) => {
				sendCallCount += 1;
				if (sendCallCount === 1) {
					firstOnDelta = opts.onDelta;
					emitCompletedSdkToolCall(opts.onDelta, { callId: "c1", ...GIT_STATUS_CALL });
					return asMockCursorRun({ id: "run-1", agentId: "agent-1", status: "running", wait: run.wait });
				}

				return asMockCursorRun({
					id: "run-2",
					agentId: "agent-1",
					status: "finished",
					wait: vi
						.fn<() => Promise<RunResult>>()
						.mockResolvedValue({ id: "run-2", status: "finished", result: sdkUserMessageText(message) ?? "" }),
				});
			});
		mockCreatedAgent({ send: mockSend });

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const firstDone = getDoneEvent(firstEvents);
		const toolCall = firstDone.message.content.find(isToolCallBlock);
		expect(toolCall?.name).toBe("bash");
		expect(firstDone.reason).toBe("toolUse");

		const bashTool = registeredTools.find((tool) => tool.name === "bash");
		if (!bashTool || !toolCall) {
			throw new Error("Expected registered bash tool and toolCall block");
		}
		const toolResult = await bashTool.execute(
			toolCall.id,
			toolCall.arguments,
			undefined,
			undefined,
			createExtensionTestContext(),
		);

		const steerContext = makeContext();
		steerContext.messages = [
			...steerContext.messages,
			firstDone.message,
			toolResultMessage(toolCall, toolResult, 2),
			{ role: "user", content: "and push", timestamp: 3 },
		];

		const steerEventsPromise = collectEvents(streamCursor(makeModel(), steerContext, { apiKey: "test-key" }));
		await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));

		firstOnDelta?.({ update: { type: "text-delta", text: "Old run text that should not leak." } });
		run.settle({ id: "run-1", status: "finished", result: "Would have kept going without steer." });

		const steerEvents = await steerEventsPromise;
		expect(steerEvents.some((event) => event.type === "error")).toBe(false);
		expect(mockSend).toHaveBeenCalledTimes(2);
		expect(mockedCreate).toHaveBeenCalledTimes(2);

		const steerPrompt = sdkUserMessageText(mockSend.mock.calls[1]?.[0]);
		expect(steerPrompt).toContain("User: and push");
		expect(collectTextDeltas(steerEvents)).not.toContain("Old run text that should not leak.");
		const steerDone = getDoneEvent(steerEvents);
		expect(steerDone.reason).toBe("stop");
	});

	it("does not let idle disposal release an active run while pre-send drain owns it", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		cursorProviderTestUtils.setCursorNativeReplayIdleDisposeMs(10);
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		const cancelRun = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		let firstOnDelta: CursorDeltaHandler | undefined;
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				firstOnDelta = opts.onDelta;
				emitCompletedSdkToolCall(opts.onDelta, { callId: "c1", ...GIT_STATUS_CALL });
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "running",
					wait: run.wait,
					cancel: cancelRun,
				});
			});
		mockCreatedAgent({ send: mockSend });

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(getDoneEvent(firstEvents).reason).toBe("toolUse");
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(1);

		firstOnDelta?.({ update: { type: "text-delta", text: "Late scoped text." } });
		const scopedEventsPromise = collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		await Promise.resolve();
		await vi.advanceTimersByTimeAsync(30);

		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(1);
		expect(cancelRun).not.toHaveBeenCalled();
		expect(mockSend).toHaveBeenCalledTimes(1);

		run.settle({ id: "run-1", status: "finished", result: "Scoped final." });
		const scopedEvents = await scopedEventsPromise;

		expect(collectTextDeltas(scopedEvents)).toBe("Late scoped text.Scoped final.");
		expect(getDoneEvent(scopedEvents).reason).toBe("stop");
		expect(cancelRun).not.toHaveBeenCalled();
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
	});

	it("drops additional old-run tool batches when steering user input should start a fresh send", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		const cancelRun = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		let sendCallCount = 0;
		let firstOnDelta: CursorDeltaHandler | undefined;
		const mockSend = vi
			.fn<(_message: string | SDKUserMessage, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_message, opts) => {
				sendCallCount += 1;
				if (sendCallCount === 1) {
					firstOnDelta = opts.onDelta;
					emitCompletedSdkToolCall(opts.onDelta, { callId: "c1", ...GIT_STATUS_CALL });
					return asMockCursorRun({
						id: "run-1",
						agentId: "agent-1",
						status: "running",
						wait: run.wait,
						cancel: cancelRun,
					});
				}

				return asMockCursorRun({
					id: "run-2",
					agentId: "agent-2",
					status: "finished",
					wait: vi
						.fn<() => Promise<RunResult>>()
						.mockResolvedValue({ id: "run-2", status: "finished", result: "Fresh chained answer." }),
				});
			});
		mockCreatedAgent({ send: mockSend });

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const firstDone = getDoneEvent(firstEvents);
		const firstToolCall = firstDone.message.content.find(isToolCallBlock);
		const bashTool = registeredTools.find((tool) => tool.name === "bash");
		if (!bashTool || !firstToolCall || !firstOnDelta) {
			throw new Error("Expected bash tool, first tool call, and delta handler");
		}
		const firstToolResult = await bashTool.execute(
			firstToolCall.id,
			firstToolCall.arguments,
			undefined,
			undefined,
			createExtensionTestContext(),
		);

		const steerContext = makeContext();
		steerContext.messages = [
			...steerContext.messages,
			firstDone.message,
			toolResultMessage(firstToolCall, firstToolResult, 2),
			{ role: "user", content: "and push after the first tool", timestamp: 3 },
		];

		const steerEventsPromise = collectEvents(streamCursor(makeModel(), steerContext, { apiKey: "test-key" }));
		await Promise.resolve();
		firstOnDelta({ update: { type: "text-delta", text: "Old run text that should not leak." } });
		emitCompletedSdkToolCall(firstOnDelta, {
			callId: "c2",
			name: "bash",
			args: { command: "git log -1" },
			value: { stdout: "commit abc", stderr: "", exitCode: 0 },
		});
		const steerEvents = await steerEventsPromise;

		expect(cancelRun).toHaveBeenCalledTimes(1);
		expect(mockSend).toHaveBeenCalledTimes(2);
		const freshPrompt = sdkUserMessageText(mockSend.mock.calls[1]?.[0]);
		expect(freshPrompt).toContain("and push after the first tool");
		expect(collectTextDeltas(steerEvents)).toBe("Fresh chained answer.");
		expect(collectTextDeltas(steerEvents)).not.toContain("Old run text");
		expect(getEventsOfType(steerEvents, "toolcall_start")).toHaveLength(0);
		expect(getDoneEvent(steerEvents).reason).toBe("stop");
	});

	it("sends user input after tool results instead of surfacing the error of a run that failed meanwhile", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		const cancelRun = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		let sendCallCount = 0;
		const mockSend = vi
			.fn<(_message: string | SDKUserMessage, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_message, opts) => {
				sendCallCount += 1;
				if (sendCallCount === 1) {
					emitCompletedSdkToolCall(opts.onDelta, { callId: "c1", ...GIT_STATUS_CALL });
					return asMockCursorRun({
						id: "run-1",
						agentId: "agent-1",
						status: "running",
						wait: run.wait,
						cancel: cancelRun,
					});
				}

				return asMockCursorRun({
					id: "run-2",
					agentId: "agent-2",
					status: "finished",
					wait: vi
						.fn<() => Promise<RunResult>>()
						.mockResolvedValue({ id: "run-2", status: "finished", result: "Fresh answer." }),
				});
			});
		mockCreatedAgent({ send: mockSend });

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const firstDone = getDoneEvent(firstEvents);
		const firstToolCall = firstDone.message.content.find(isToolCallBlock);
		expect(firstDone.reason).toBe("toolUse");
		const bashTool = registeredTools.find((tool) => tool.name === "bash");
		if (!bashTool || !firstToolCall) {
			throw new Error("Expected bash tool and first tool call");
		}
		const firstToolResult = await bashTool.execute(
			firstToolCall.id,
			firstToolCall.arguments,
			undefined,
			undefined,
			createExtensionTestContext(),
		);
		// The SDK run fails while Pi holds its tool result: the run stays open with nothing queued.
		run.settle({ id: "run-1", status: "error", error: { message: "OLD_RUN_FAILURE" } });

		const nextContext = makeContext();
		nextContext.messages = [
			...nextContext.messages,
			firstDone.message,
			toolResultMessage(firstToolCall, firstToolResult, 2),
			{ role: "user", content: "try the other branch", timestamp: 3 },
		];
		const nextEvents = await collectEvents(streamCursor(makeModel(), nextContext, { apiKey: "test-key" }));

		expect(hasEventType(nextEvents, "error")).toBe(false);
		expect(JSON.stringify(nextEvents)).not.toContain("OLD_RUN_FAILURE");
		// Released as failed, not running: the agent is abandoned without cancelling the settled run.
		expect(cancelRun).not.toHaveBeenCalled();
		expect(mockedCreate).toHaveBeenCalledTimes(2);
		expect(mockSend).toHaveBeenCalledTimes(2);
		expect(sdkUserMessageText(mockSend.mock.calls[1]?.[0])).toContain("User: try the other branch");
		expect(collectTextDeltas(nextEvents)).toBe("Fresh answer.");
		expect(getDoneEvent(nextEvents).reason).toBe("stop");
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
	});

	it("awaits pooled-agent idle before compaction-style follow-up send", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		let sendCallCount = 0;
		const run = deferredRunWait();
		const mockSend = vi
			.fn<(_message: string | SDKUserMessage, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_message, opts) => {
				sendCallCount += 1;
				if (sendCallCount === 1) {
					emitCompletedSdkToolCall(opts.onDelta, { callId: "c1", ...GIT_STATUS_CALL });
					return asMockCursorRun({ id: "run-1", agentId: "agent-1", status: "running", wait: run.wait });
				}

				opts.onDelta({ update: { type: "text-delta", text: "Follow-up answer." } });
				return asMockCursorRun({
					id: "run-2",
					agentId: "agent-1",
					status: "running",
					wait: vi
						.fn<() => Promise<RunResult>>()
						.mockResolvedValue({ id: "run-2", status: "finished", result: "Follow-up answer." }),
				});
			});
		mockCreatedAgent({ send: mockSend });

		const scopeKey = cursorSessionScopeTestUtils.ANONYMOUS_SESSION_SCOPE_KEY;
		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(getDoneEvent(firstEvents).reason).toBe("toolUse");
		expect(sessionAgentTestUtils.getSessionCursorAgentPoolState(scopeKey).status).toBe("busy");

		const firstDone = getDoneEvent(firstEvents);
		const toolCall = firstDone.message.content.find(isToolCallBlock);
		expect(toolCall).toBeDefined();
		if (!toolCall) {
			throw new Error("Expected toolCall block");
		}
		const followUpContext = makeContext();
		followUpContext.messages = [
			...followUpContext.messages,
			firstDone.message,
			toolResultMessage(toolCall, { content: [{ type: "text", text: "clean" }] }, 2),
			{ role: "user", content: [{ type: "text", text: "Continue with the summary." }], timestamp: 3 },
		];
		const followUpEventsPromise = collectEvents(streamCursor(makeModel(), followUpContext, { apiKey: "test-key" }));
		await Promise.resolve();
		await vi.advanceTimersByTimeAsync(30);

		expect(mockSend).toHaveBeenCalledTimes(1);

		run.settle({ id: "run-1", status: "finished", result: "Follow-up answer." });
		const followUpEvents = await followUpEventsPromise;

		expect(mockSend).toHaveBeenCalledTimes(2);
		expect(collectTextDeltas(followUpEvents)).toBe("Follow-up answer.");
		expect(getDoneEvent(followUpEvents).reason).toBe("stop");
	});

	it("aborts while waiting for an active scoped live run and releases it once", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const controller = new AbortController();
		const mockDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const cancelRun = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const run = deferredRunWait();
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				emitCompletedSdkToolCall(opts.onDelta, { callId: "c1", ...GIT_STATUS_CALL });
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "running",
					wait: run.wait,
					cancel: cancelRun,
				});
			});
		mockCreatedAgent({ send: mockSend, [Symbol.asyncDispose]: mockDispose });

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(getDoneEvent(firstEvents).reason).toBe("toolUse");
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(1);

		const scopedEventsPromise = collectEvents(
			streamCursor(makeModel(), makeContext(), { apiKey: "test-key", signal: controller.signal }),
		);
		await Promise.resolve();
		controller.abort();
		const scopedEvents = await scopedEventsPromise;

		expect(getErrorEvent(scopedEvents).reason).toBe("aborted");
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
		expect(cancelRun).toHaveBeenCalledTimes(1);
		expect(mockDispose).toHaveBeenCalledTimes(1);
	});
});
