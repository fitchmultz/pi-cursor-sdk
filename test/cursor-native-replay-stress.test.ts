import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Type } from "typebox";
import { installCursorProviderVirtualTime } from "./helpers/cursor-provider-virtual-time.js";
import {
	asMockCursorRun,
	collectEvents,
	collectThinkingDeltas,
	createNativeToolDisplayPiForTest,
	getDoneEvent,
	hasEventType,
	isToolCallBlock,
	makeContext,
	makeModel,
	mockCreatedAgent,
	resetCursorProviderTestState,
	type CursorDeltaHandler,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { __testUtils as cursorProviderTestUtils } from "../src/cursor-provider.js";

async function replaySdkUpdate(update: unknown, toolNames?: string[], apiKey = "test-key") {
	mockCreatedAgent({
		async send(_message, options: { onDelta: CursorDeltaHandler }) {
			options.onDelta({ update });
			return asMockCursorRun({
				id: "run-1",
				agentId: "agent-1",
				status: "finished",
				wait: async () => ({ id: "run-1", status: "finished", result: "done" }),
			});
		},
	});
	const context = makeContext();
	if (toolNames !== undefined) {
		context.tools = toolNames.map((name) => ({ name, description: name, parameters: Type.Object({}) }));
	}
	return collectEvents(streamCursor(makeModel(), context, { apiKey }));
}

function completedGrep() {
	return {
		type: "tool-call-completed",
		callId: "grep-1",
		toolCall: {
			name: "grep",
			args: { pattern: "sidebar", path: "src" },
			result: {
				status: "success",
				value: { workspaceResults: { src: { type: "files", output: { files: ["src/a.css"] } } } },
			},
		},
	};
}

describe("native replay and the request tool snapshot", () => {
	beforeEach(async () => {
		await resetCursorProviderTestState();
		vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
		const pi = await createNativeToolDisplayPiForTest();
		pi.setActiveTools(["read", "grep", "cursor"]);
		await pi.runTurnStart({ model: makeModel() });
	});

	installCursorProviderVirtualTime();

	afterEach(async () => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		await cursorProviderTestUtils.releaseAllPendingCursorLiveRunsForTests();
		await cursorProviderTestUtils.resetSessionCursorAgents();
	});

	it.each([
		{ label: "grep is in the snapshot", tools: ["read", "grep"] },
		{ label: "the snapshot is omitted", tools: undefined },
	])("replays a completed grep when $label", async ({ tools }) => {
		const update = completedGrep();
		const done = getDoneEvent(await replaySdkUpdate(update, tools));
		expect(done.reason).toBe("toolUse");
		expect(done.message.content.filter(isToolCallBlock)).toMatchObject([
			{ name: "grep", arguments: update.toolCall.args },
		]);
	});

	it.each([
		{ label: "grep is missing from the snapshot", tools: ["read"], enabled: "1", expected: "Cursor grep: src/a.css" },
		{ label: "replay is disabled", tools: ["read", "grep"], enabled: "0", expected: '$ grep "sidebar" src' },
	])("traces a completed grep when $label", async ({ tools, enabled, expected }) => {
		vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", enabled);
		const events = await replaySdkUpdate(completedGrep(), tools);
		expect(getDoneEvent(events).reason).toBe("stop");
		expect(hasEventType(events, "toolcall_start")).toBe(false);
		expect(collectThinkingDeltas(events)).toContain(expected);
	});

	it("scrubs credentials from an inactive MCP trace while keeping its activity label", async () => {
		const secret = "super-secret-key-12345";
		const events = await replaySdkUpdate(
			{
				type: "tool-call-completed",
				callId: "mcp-1",
				toolCall: {
					name: "mcp",
					args: { toolName: "auth" },
					result: {
						status: "success",
						value: { content: [{ text: { text: `apiKey=${secret}\nBearer bearer-token-value` } }] },
					},
				},
			},
			["read"],
			secret,
		);
		const trace = collectThinkingDeltas(events);
		expect(hasEventType(events, "toolcall_start")).toBe(false);
		expect(trace).toContain("Cursor MCP: auth · apiKey=[redacted]");
		expect(trace).not.toContain(secret);
		expect(trace).not.toContain("bearer-token-value");
	});

	it("labels unfinished activity when the neutral replay tool is unavailable in the request", async () => {
		const events = await replaySdkUpdate(
			{
				type: "tool-call-started",
				callId: "mcp-incomplete",
				toolCall: { name: "mcp", args: { toolName: "demo" } },
			},
			["read"],
		);

		expect(hasEventType(events, "toolcall_start")).toBe(false);
		expect(collectThinkingDeltas(events)).toContain("Cursor MCP did not complete");
		expect(collectThinkingDeltas(events)).toContain("missing completion");
	});
});
