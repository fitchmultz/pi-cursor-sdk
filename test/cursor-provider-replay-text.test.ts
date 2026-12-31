import { describe, it, expect } from "vitest";
import {
	makeModel,
	makeContext,
	collectEvents,
	collectTextDeltas,
	collectThinkingDeltas,
	getDoneEvent,
	getEventsOfType,
	isToolCallBlock,
	createExtensionTestContext,
	toolResultMessage,
	emitCompletedSdkToolCall,
	textFromToolResultBlock,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import {
	installReplayTestState,
	mockReplayRun,
	registerReplayTools,
	replayToolTurn,
} from "./helpers/cursor-provider-replay-fixtures.js";
import { estimateCursorPromptMessageTokens } from "../src/context.js";
import { required } from "./helpers/required.js";

describe("streamCursor native replay text", () => {
	installReplayTestState();

	it("displays a createPlan card between streamed progress and the final answer", async () => {
		const tools = await registerReplayTools();
		const progress = "Compiling the tool inventory.\n";
		const final = "Final plan: summarize the available tools.";
		const run = mockReplayRun((emit) => {
			emit({ update: { type: "text-delta", text: progress } });
			emitCompletedSdkToolCall(emit, { callId: "plan-1", name: "createPlan", args: {}, value: {} });
		});
		const context = makeContext();
		const firstEvents = await collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" }));
		const first = getDoneEvent(firstEvents);
		expect(first.reason).toBe("toolUse");
		expect(collectTextDeltas(firstEvents)).toBe(progress);
		expect(first.message.content.map(({ type }) => type)).toEqual(["text", "toolCall"]);
		const { call, result } = await replayToolTurn(context, first.message, tools);
		expect(call).toMatchObject({ name: "cursor", arguments: { totalCount: 0 } });
		expect(textFromToolResultBlock(result.content[0])).toContain("createPlan");
		expect(result.details).toMatchObject({ variant: "activity", sourceToolName: "createPlan" });
		run.finish(final);

		const events = await collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" }));
		expect(collectTextDeltas(events)).toBe(final);
		expect(getDoneEvent(events).message.content).toEqual([{ type: "text", text: final }]);
	});

	it("displays a missing-completion card before final text", async () => {
		const tools = await registerReplayTools();
		const run = mockReplayRun((emit) => {
			emitCompletedSdkToolCall(emit, {
				callId: "read-1",
				name: "read",
				args: { path: "README.md" },
				value: { content: "README" },
			});
			emit({
				update: { type: "tool-call-started", toolCall: { name: "mcp", args: { toolName: "demo" } }, callId: "mcp-1" },
			});
		});
		const context = makeContext();
		const initial = getDoneEvent(await collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" })));
		await replayToolTurn(context, initial.message, tools);

		const intermediate = collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" }));
		run.finish("Done.");
		const events = await intermediate;
		const done = getDoneEvent(events);
		expect(done.reason).toBe("toolUse");
		expect(getEventsOfType(events, "text_delta")).toEqual([]);
		const call = required(done.message.content.find(isToolCallBlock));
		expect(call).toMatchObject({
			name: "cursor",
			arguments: { activityTitle: "Cursor MCP", activitySummary: "missing completion" },
		});
		const tool = required(tools.find(({ name }) => name === call.name));
		const errorText = "Cursor MCP did not complete\nmissing completion";
		await expect(
			tool.execute(call.id, call.arguments, undefined, undefined, createExtensionTestContext()),
		).rejects.toThrow(errorText);
		context.messages.push(done.message, {
			...toolResultMessage(call, { content: [{ type: "text", text: errorText }] }, 4),
			isError: true,
		});
		const final = await collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" }));
		expect(getDoneEvent(final).reason).toBe("stop");
		expect(collectTextDeltas(final)).toBe("Done.");
	});

	it("reports estimated thinking output and includes the tool result in empty-stop input", async () => {
		const tools = await registerReplayTools();
		const thinking = "Need to inspect the file.";
		const run = mockReplayRun((emit) => {
			emit({ update: { type: "thinking-delta", text: thinking } });
			emit({ update: { type: "thinking-completed" } });
			emitCompletedSdkToolCall(emit, {
				callId: "read-1",
				name: "read",
				args: { path: "README.md" },
				value: { content: "Steps to reproduce the reported issue.\n".repeat(40) },
			});
		});
		const context = makeContext();
		const firstEvents = await collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" }));
		const first = getDoneEvent(firstEvents);
		expect(first.reason).toBe("toolUse");
		expect(collectThinkingDeltas(firstEvents)).toBe(thinking);
		expect(first.message.usage.output).toBeGreaterThan(0);
		const { message } = await replayToolTurn(context, first.message, tools);
		run.finish("");

		const final = getDoneEvent(await collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" })));
		expect(final.reason).toBe("stop");
		expect(final.message.content).toEqual([]);
		expect(final.message.usage.input).toBeGreaterThanOrEqual(estimateCursorPromptMessageTokens(message));
		expect(final.message.usage.output).toBe(0);
	});
});
