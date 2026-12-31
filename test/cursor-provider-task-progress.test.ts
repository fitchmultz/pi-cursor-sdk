import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
	resetCursorProviderTestState,
	makeModel,
	makeContext,
	collectEvents,
	collectThinkingDeltas,
	collectTextDeltas,
	getDoneEvent,
	isToolCallBlock,
	registerNativeToolDisplayForTest,
	createExtensionTestContext,
	asMockCursorRun,
	mockCreatedAgent,
	type CursorDeltaHandler,
	type RegisteredTool,
	toolResultMessage,
} from "./helpers/cursor-provider-harness.js";
import type { Run, RunResult } from "@cursor/sdk";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { installCursorProviderVirtualTime } from "./helpers/cursor-provider-virtual-time.js";

const delayBeforeToolCompletion = () => vi.advanceTimersByTimeAsync(120);

describe("streamCursor Cursor task progress", () => {
	beforeEach(resetCursorProviderTestState);
	installCursorProviderVirtualTime();
	afterEach(() => vi.unstubAllEnvs());

	it("surfaces SDK task descriptions as thinking progress before completion in native replay", async () => {
		vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const completed = Promise.withResolvers<RunResult>();
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { name: "task", args: { description: "Explore AI/automation projects" } },
						callId: "task-1",
					},
				});
				await delayBeforeToolCompletion();
				opts.onDelta({
					update: {
						type: "tool-call-completed",
						toolCall: {
							name: "task",
							args: { description: "Explore AI/automation projects" },
							result: {
								status: "success",
								value: { description: "Explore AI/automation projects", result: { success: { stdout: "done" } } },
							},
						},
						callId: "task-1",
					},
				});
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "running",
					wait: () => completed.promise,
				});
			});
		mockCreatedAgent({ send: mockSend });

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const trace = collectThinkingDeltas(firstEvents);
		const firstDone = getDoneEvent(firstEvents);
		const toolCall = firstDone.message.content.find(isToolCallBlock);

		expect(trace).toContain("Cursor subagent: Explore AI/automation projects");
		expect(trace).not.toContain("Cursor tool: task started");
		expect(firstDone.reason).toBe("toolUse");
		expect(toolCall?.name).toBe("cursor");
		expect(
			firstEvents.findIndex((event) => event.type === "thinking_delta" && event.delta.includes("Cursor subagent:")),
		).toBeLessThan(firstEvents.findIndex((event) => event.type === "toolcall_start"));

		completed.resolve({ id: "run-1", status: "finished", result: "Final answer." });
		const cursorTool = registeredTools.find((tool) => tool.name === "cursor");
		if (!cursorTool || !toolCall) {
			throw new Error("Expected registered cursor tool and toolCall block");
		}
		const toolResult = await cursorTool.execute(
			toolCall.id,
			toolCall.arguments,
			undefined,
			undefined,
			createExtensionTestContext(),
		);

		const replayContext = makeContext();
		replayContext.messages = [...replayContext.messages, firstDone.message, toolResultMessage(toolCall, toolResult, 2)];
		const finalEvents = await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
		expect(getDoneEvent(finalEvents).reason).toBe("stop");
		expect(collectTextDeltas(finalEvents)).toBe("Final answer.");
	});

	async function directProgress(
		updates: {
			callId: string;
			toolCall: { name: string; args: Record<string, string> };
			partial?: boolean;
			result: object;
		}[],
		apiKey = "test-key",
	): Promise<string> {
		vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "0");
		const send = vi.fn<(_message: unknown, options: { onDelta: CursorDeltaHandler }) => Promise<Run>>(
			async (_message, { onDelta }) => {
				for (const { callId, toolCall, partial } of updates) {
					const part = { type: "partial-tool-call", callId, toolCall, modelCallId: "model-1" };
					if (partial === true) {
						onDelta({ update: part });
					}
					onDelta({ update: { type: "tool-call-started", callId, toolCall } });
					if (partial === true) {
						onDelta({ update: part });
					}
				}
				await delayBeforeToolCompletion();
				for (const { callId, toolCall, result } of updates) {
					onDelta({
						update: {
							type: "tool-call-completed",
							callId,
							toolCall: { ...toolCall, result: { status: "success", value: result } },
						},
					});
				}
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: async () => ({ id: "run-1", status: "finished", result: "done" }),
				});
			},
		);
		mockCreatedAgent({ send });
		return collectThinkingDeltas(await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey })));
	}

	it.each([
		{ presentation: "subagent", alternate: "task" },
		{ presentation: "task", alternate: "subagent" },
	] as const)(
		"shows the $presentation label once across repeated task callbacks",
		async ({ presentation, alternate }) => {
			vi.stubEnv("PI_CURSOR_TASK_PRESENTATION", presentation === "task" ? "task" : undefined);
			const description = "Review API auth flow";
			const trace = await directProgress([
				{ toolCall: { name: "task", args: { description } }, callId: "task-1", partial: true, result: { description } },
			]);
			expect(trace.split(`Cursor ${presentation}: Review API auth flow`)).toHaveLength(2);
			expect(trace).not.toContain(`Cursor ${alternate}:`);
		},
	);

	it("scrubs and bounds task progress labels", async () => {
		const secretKey = "cursor-task-secret-key-123";
		const description = `Bearer ${secretKey} ${"x".repeat(300)}`;
		const trace = await directProgress(
			[
				{
					toolCall: { name: "task", args: { description } },
					callId: "task-1",
					result: { description },
				},
			],
			secretKey,
		);
		expect(trace).not.toContain(secretKey);
		const label = trace.split("\n").find((line) => line.includes("Cursor subagent:")) ?? "";
		expect(label).toMatch(/^Cursor subagent: Bearer \[redacted\].*…/);
		expect(label.length).toBeLessThan(280);
	});

	it("uses tool-specific progress instead of task labels for read, shell, and MCP", async () => {
		const trace = await directProgress([
			{
				toolCall: { name: "read", args: { path: "README.md" } },
				callId: "read-1",
				result: { content: "readme" },
			},
			{
				toolCall: { name: "bash", args: { command: "git status" } },
				callId: "bash-1",
				result: { stdout: "clean", stderr: "", exitCode: 0 },
			},
			{
				toolCall: { name: "mcp", args: { toolName: "external_search", description: "MCP_DESCRIPTION" } },
				callId: "mcp-1",
				result: { content: "ok" },
			},
		]);
		expect(trace).toContain("read README.md");
		expect(trace).toContain("Cursor shell: git status");
		expect(trace).toContain("Cursor MCP: external_search");
		expect(trace).not.toMatch(/Cursor (task|subagent):|MCP_DESCRIPTION/);
	});
});
