import { describe, it, expect, vi, beforeEach } from "vitest";
import { installCursorProviderVirtualTime } from "./helpers/cursor-provider-virtual-time.js";
import {
	resetCursorProviderTestState,
	makeModel,
	makeContext,
	collectEvents,
	collectTextDeltas,
	collectThinkingDeltas,
	getDoneEvent,
	isToolCallBlock,
	registerNativeToolDisplayForTest,
	type CursorDeltaHandler,
	type RegisteredTool,
	mockCreatedAgent,
	asMockCursorRun,
	createExtensionTestContext,
	toolResultMessage,
} from "./helpers/cursor-provider-harness.js";
import type { Run, RunResult } from "@cursor/sdk";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";

describe("streamCursor native replay shell output", () => {
	beforeEach(resetCursorProviderTestState);
	installCursorProviderVirtualTime();

	it("uses Cursor shell-output-delta as display-only fallback when completed shell output is empty", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const command = 'sleep 2 && echo "background job done"';
		let resolveRun: (result: { id: string; status: "finished"; result: string }) => void = () => {};
		const runWait = vi.fn<() => Promise<RunResult>>(
			() =>
				new Promise<RunResult>((resolve) => {
					resolveRun = resolve;
				}),
		);
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { toolName: "run_terminal_cmd", args: { command } },
						callId: "shell-1",
					},
				});
				opts.onDelta({
					update: { type: "shell-output-delta", event: { case: "stdout", value: { data: "background job done\n" } } },
				});
				opts.onDelta({
					update: {
						type: "tool-call-completed",
						toolCall: {
							toolName: "run_terminal_cmd",
							result: { status: "success", value: { stdout: "", stderr: "", exitCode: 0, executionTime: 2015 } },
						},
						callId: "shell-1",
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
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const firstDone = getDoneEvent(firstEvents);
		const toolCall = firstDone.message.content.find(isToolCallBlock);
		if (!toolCall) {
			throw new Error("Expected replayed bash toolCall block");
		}

		expect(collectThinkingDeltas(firstEvents)).toContain("Cursor shell stdout: background job done");
		expect(firstDone.reason).toBe("toolUse");
		expect(toolCall.name).toBe("bash");
		expect(toolCall.arguments).toEqual({ command });

		const bashTool = registeredTools.find((tool) => tool.name === "bash");
		if (!bashTool) {
			throw new Error("Expected registered bash tool");
		}
		const toolResult = await bashTool.execute(
			toolCall.id,
			toolCall.arguments,
			undefined,
			undefined,
			createExtensionTestContext(),
		);
		expect(toolResult).toMatchObject({
			content: [{ type: "text", text: "background job done" }],
			terminate: false,
		});

		resolveRun({ id: "run-1", status: "finished", result: "Done." });
		const replayContext = makeContext();
		replayContext.messages = [...replayContext.messages, firstDone.message, toolResultMessage(toolCall, toolResult, 2)];

		const replayEvents = await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
		const replayText = collectTextDeltas(replayEvents);
		expect(replayText).toBe("Done.");
	});

	it("drops shell-output-delta fallback data when overlapping shell calls make attribution ambiguous", async () => {
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				const completeShell = (callId: string, command: string) =>
					opts.onDelta({
						update: {
							type: "tool-call-completed",
							toolCall: {
								name: "shell",
								args: { command },
								result: { status: "success", value: { stdout: "", stderr: "", exitCode: 0, executionTime: 1 } },
							},
							callId,
						},
					});
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { name: "shell", args: { command: "sleep 1" } },
						callId: "shell-1",
					},
				});
				opts.onDelta({
					update: { type: "shell-output-delta", event: { case: "stdout", value: { data: "partial first output\n" } } },
				});
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { name: "shell", args: { command: "sleep 2" } },
						callId: "shell-2",
					},
				});
				opts.onDelta({
					update: { type: "shell-output-delta", event: { case: "stdout", value: { data: "ambiguous output\n" } } },
				});
				completeShell("shell-1", "sleep 1");
				// Deltas carry no call ID, so shell-2 stays ambiguous after shell-1 completes.
				opts.onDelta({
					update: { type: "shell-output-delta", event: { case: "stdout", value: { data: "late output\n" } } },
				});
				completeShell("shell-2", "sleep 2");
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi
						.fn<() => Promise<RunResult>>()
						.mockResolvedValue({ id: "run-1", status: "finished", result: "Done." }),
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const trace = collectThinkingDeltas(events);

		expect(trace).toContain("Cursor shell stdout: partial first output");
		expect(trace).toContain("$ sleep 1");
		expect(trace).toContain("$ sleep 2");
		expect(trace).not.toContain("ambiguous output");
		expect(trace).not.toContain("late output");
		expect(trace.match(/\(no output\)/g)).toHaveLength(2);
	});

	it("prefers completed shell stdout over Cursor shell-output-delta fallback data", async () => {
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { name: "shell", args: { command: "printf done" } },
						callId: "shell-1",
					},
				});
				opts.onDelta({
					update: { type: "shell-output-delta", event: { case: "stdout", value: { data: "\ndelta output\n" } } },
				});
				opts.onDelta({
					update: {
						type: "tool-call-completed",
						toolCall: {
							name: "shell",
							result: {
								status: "success",
								value: { stdout: "completed output\n", stderr: "", exitCode: 0, executionTime: 1 },
							},
						},
						callId: "shell-1",
					},
				});
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi
						.fn<() => Promise<RunResult>>()
						.mockResolvedValue({ id: "run-1", status: "finished", result: "Done." }),
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const trace = collectThinkingDeltas(events);

		expect(trace).toContain("Cursor shell stdout: delta output\n");
		expect(trace).toContain("completed output");
		expect(trace.match(/delta output/g)).toHaveLength(1);
	});
});
