import type { Run, RunResult } from "@cursor/sdk";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { installCursorProviderVirtualTime } from "./helpers/cursor-provider-virtual-time.js";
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
	hasEventType,
	isToolCallBlock,
	registerNativeToolDisplayForTest,
	type CursorDeltaHandler,
	type RegisteredTool,
	asMockCursorRun,
	mockCreatedAgent,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { __testUtils as cursorProviderTestUtils } from "../src/cursor-provider.js";
import { __testUtils as nativeToolDisplayTestUtils } from "../src/cursor-native-tool-display-state.js";

describe("streamCursor incomplete native replay tools", () => {
	beforeEach(resetCursorProviderTestState);
	installCursorProviderVirtualTime();

	it.each([
		{ completedToolQueued: true, incompleteTool: "grep" },
		{ completedToolQueued: false, incompleteTool: "read" },
	])(
		"surfaces incomplete $incompleteTool on abort (completed tool queued: $completedToolQueued)",
		async ({ completedToolQueued, incompleteTool }) => {
			process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
			const registeredTools: RegisteredTool[] = [];
			await registerNativeToolDisplayForTest(registeredTools);

			const controller = new AbortController();
			const mockDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
			const cancelRun = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
			const waitStarted = Promise.withResolvers<undefined>();
			const runWait = vi.fn<() => Promise<RunResult>>(() => {
				waitStarted.resolve(undefined);
				return new Promise<RunResult>(() => {});
			});
			const mockSend = vi
				.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
				.mockImplementation(async (_msg, opts) => {
					opts.onDelta({
						update: {
							type: "tool-call-started",
							toolCall: { name: "read", args: { path: "README.md" } },
							callId: "c1",
						},
					});
					if (completedToolQueued) {
						opts.onDelta({
							update: {
								type: "tool-call-completed",
								toolCall: {
									name: "read",
									result: { status: "success", value: { content: "# readme" } },
								},
								callId: "c1",
							},
						});
						opts.onDelta({
							update: { type: "tool-call-started", toolCall: { name: "grep", args: { pattern: "foo" } }, callId: "c2" },
						});
					}
					return asMockCursorRun({
						id: "run-1",
						agentId: "agent-1",
						status: "running",
						wait: runWait,
						cancel: cancelRun,
						supports: () => true,
						unsupportedReason: () => undefined,
					});
				});
			mockCreatedAgent({ send: mockSend, [Symbol.asyncDispose]: mockDispose });

			const eventsPromise = collectEvents(
				streamCursor(makeModel(), makeContext(), { apiKey: "test-key", signal: controller.signal }),
			);
			await waitStarted.promise;
			controller.abort();
			const events = await eventsPromise;

			expect(getErrorEvent(events).reason).toBe("aborted");
			expect(collectThinkingDeltas(events)).toContain(`Cursor ${incompleteTool} did not complete`);
			expect(collectThinkingDeltas(events)).toContain("aborted");
			expect(getEventsOfType(events, "toolcall_start")).toHaveLength(0);
			expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
			expect(cancelRun).toHaveBeenCalled();
			expect(mockDispose).toHaveBeenCalledTimes(1);
		},
	);

	it("replays incomplete external Cursor tools as neutral cursor activity cards before final text", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		let resolveRun: (result: { id: string; status: "finished"; result: string }) => void = () => {};
		const waitStarted = Promise.withResolvers<undefined>();
		const runWait = vi.fn<() => Promise<RunResult>>(
			() =>
				new Promise<RunResult>((resolve) => {
					resolveRun = resolve;
					waitStarted.resolve(undefined);
				}),
		);
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({
					update: { type: "tool-call-started", toolCall: { name: "mcp", args: { toolName: "demo" } }, callId: "c1" },
				});
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "running",
					wait: runWait,
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({ send: mockSend });

		const firstEventsPromise = collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		await waitStarted.promise;
		resolveRun({ id: "run-1", status: "finished", result: "done after incomplete MCP" });
		const firstEvents = await firstEventsPromise;
		const firstDone = getDoneEvent(firstEvents);
		const toolCalls = firstDone.message.content.filter(isToolCallBlock);

		expect(firstDone.reason).toBe("toolUse");
		expect(collectTextDeltas(firstEvents)).toBe("");
		expect(hasEventType(firstEvents, "toolcall_start")).toBe(true);
		expect(toolCalls).toHaveLength(1);
		expect(toolCalls[0]?.name).toBe("cursor");
		expect(toolCalls[0]?.arguments).toMatchObject({
			activityTitle: "Cursor MCP",
			activitySummary: "missing completion",
		});
		expect(nativeToolDisplayTestUtils.nativeToolResultCount()).toBe(1);

		const firstToolCall = toolCalls[0];
		if (!firstToolCall) {
			throw new Error("Expected incomplete MCP tool call");
		}
		const replayContext = makeContext();
		replayContext.messages = [
			...replayContext.messages,
			firstDone.message,
			{
				role: "toolResult" as const,
				toolCallId: firstToolCall.id,
				toolName: "cursor",
				content: [{ type: "text" as const, text: "Cursor MCP did not complete" }],
				isError: true,
				timestamp: 2,
			},
		];
		const finalEvents = await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
		expect(getDoneEvent(finalEvents).reason).toBe("stop");
		expect(collectTextDeltas(finalEvents)).toBe("done after incomplete MCP");
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
	});

	it("does not replay a stale incomplete edit after the completed edit used a different delta id", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		let resolveRun: (result: { id: string; status: "finished"; result: string }) => void = () => {};
		const waitStarted = Promise.withResolvers<undefined>();
		const runWait = vi.fn<() => Promise<RunResult>>(
			() =>
				new Promise<RunResult>((resolve) => {
					resolveRun = resolve;
					waitStarted.resolve(undefined);
				}),
		);
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { name: "edit_file", args: { path: ".scratchpad.md" } },
						callId: "started-edit",
					},
				});
				opts.onDelta({
					update: {
						type: "tool-call-completed",
						toolCall: {
							name: "edit_file",
							args: { path: ".scratchpad.md" },
							result: { status: "success", value: { diff: "+done" } },
						},
						callId: "completed-edit",
					},
				});
				opts.onDelta({ update: { type: "text-delta", text: "daily refresh complete" } });
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "running",
					wait: runWait,
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({ send: mockSend });

		const firstEventsPromise = collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		await waitStarted.promise;
		resolveRun({ id: "run-1", status: "finished", result: "daily refresh complete" });
		const firstDone = getDoneEvent(await firstEventsPromise);
		const completedToolCall = firstDone.message.content.find(isToolCallBlock);

		expect(firstDone.reason).toBe("toolUse");
		expect(completedToolCall).toMatchObject({
			name: "cursor",
			arguments: { activityTitle: "Cursor edit", activitySummary: ".scratchpad.md" },
		});

		if (!completedToolCall) {
			throw new Error("Expected completed edit tool call");
		}
		const replayContext = makeContext();
		replayContext.messages = [
			...replayContext.messages,
			firstDone.message,
			{
				role: "toolResult" as const,
				toolCallId: completedToolCall.id,
				toolName: "cursor",
				content: [{ type: "text" as const, text: "edit .scratchpad.md" }],
				isError: false,
				timestamp: 2,
			},
		];
		const finalEvents = await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
		const finalDone = getDoneEvent(finalEvents);

		expect(finalDone.reason).toBe("stop");
		expect(collectTextDeltas(finalEvents)).toBe("daily refresh complete");
		expect(finalDone.message.content.find(isToolCallBlock)).toBeUndefined();
		expect(nativeToolDisplayTestUtils.nativeToolResultCount()).toBe(0);
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
	});

	it("suppresses incomplete fast local Cursor glob tools when the run finishes with text", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		let resolveRun: (result: { id: string; status: "finished"; result: string }) => void = () => {};
		const waitStarted = Promise.withResolvers<undefined>();
		const runWait = vi.fn<() => Promise<RunResult>>(
			() =>
				new Promise<RunResult>((resolve) => {
					resolveRun = resolve;
					waitStarted.resolve(undefined);
				}),
		);
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { name: "glob", args: { pattern: "src/**/*.ts" } },
						callId: "c1",
					},
				});
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "running",
					wait: runWait,
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({ send: mockSend });

		const firstEventsPromise = collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		await waitStarted.promise;
		resolveRun({ id: "run-1", status: "finished", result: "done after glob" });
		const firstEvents = await firstEventsPromise;
		const firstDone = getDoneEvent(firstEvents);

		expect(firstDone.reason).toBe("stop");
		expect(collectTextDeltas(firstEvents)).toBe("done after glob");
		expect(firstDone.message.content.find(isToolCallBlock)).toBeUndefined();
		expect(hasEventType(firstEvents, "toolcall_start")).toBe(false);
		expect(nativeToolDisplayTestUtils.nativeToolResultCount()).toBe(0);
	});

	it("surfaces incomplete fast local Cursor glob tools when the run finishes without text", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		let resolveRun: (result: { id: string; status: "finished"; result: string }) => void = () => {};
		const waitStarted = Promise.withResolvers<undefined>();
		const runWait = vi.fn<() => Promise<RunResult>>(
			() =>
				new Promise<RunResult>((resolve) => {
					resolveRun = resolve;
					waitStarted.resolve(undefined);
				}),
		);
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { name: "glob", args: { pattern: "src/**/*.ts" } },
						callId: "c1",
					},
				});
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "running",
					wait: runWait,
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({ send: mockSend });

		const firstEventsPromise = collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		await waitStarted.promise;
		resolveRun({ id: "run-1", status: "finished", result: "" });
		const firstEvents = await firstEventsPromise;
		const firstDone = getDoneEvent(firstEvents);
		const toolCall = firstDone.message.content.find(isToolCallBlock);

		expect(firstDone.reason).toBe("toolUse");
		expect(toolCall).toMatchObject({
			name: "cursor",
			arguments: { activityTitle: "Cursor find", activitySummary: "missing completion" },
		});
		expect(nativeToolDisplayTestUtils.nativeToolResultCount()).toBe(1);

		if (!toolCall) {
			throw new Error("Expected incomplete glob tool call");
		}
		const replayContext = makeContext();
		replayContext.messages = [
			...replayContext.messages,
			firstDone.message,
			{
				role: "toolResult" as const,
				toolCallId: toolCall.id,
				toolName: "cursor",
				content: [{ type: "text" as const, text: "Cursor find did not complete" }],
				isError: true,
				timestamp: 2,
			},
		];
		const finalEvents = await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
		expect(getDoneEvent(finalEvents).reason).toBe("stop");
		expect(collectTextDeltas(finalEvents)).toBe("");
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
	});
});
