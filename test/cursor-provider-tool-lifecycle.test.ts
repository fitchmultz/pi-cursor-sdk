import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { Run, ToolCallCompletedUpdate, ToolCallStartedUpdate } from "@cursor/sdk";
import {
	collectEvents,
	collectThinkingDeltas,
	collectTextDeltas,
	getDoneEvent,
	isToolCallBlock,
	makeContext,
	makeModel,
	mockCreatedAgent,
	asMockCursorRun,
	registerNativeToolDisplayForTest,
	resetCursorProviderTestState,
	createExtensionTestContext,
	createTestToolInfo,
	deferredRunWait,
	registerBridgeForProviderTest,
	toolResultMessage,
	type CursorDeltaHandler,
	type RegisteredTool,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { __testUtils as cursorProviderTestUtils } from "../src/cursor-provider.js";
import { CURSOR_TOOL_LIFECYCLE_DEFER_MS } from "../src/cursor-tool-lifecycle.js";
import { installCursorProviderVirtualTime } from "./helpers/cursor-provider-virtual-time.js";
import { required } from "./helpers/required.js";
import { Type } from "typebox";

const delayBeyondLifecycleDefer = () => vi.advanceTimersByTimeAsync(CURSOR_TOOL_LIFECYCLE_DEFER_MS + 80);

const mcpStarted = (callId: string, query: string) =>
	({
		type: "tool-call-started",
		callId,
		modelCallId: `${callId}-model`,
		toolCall: { type: "mcp", args: { toolName: "external_search", args: { query } } },
	}) satisfies ToolCallStartedUpdate;

const mcpCompleted = (started: ReturnType<typeof mcpStarted>, resultText = `${started.callId} result`) =>
	({
		...started,
		type: "tool-call-completed",
		toolCall: {
			...started.toolCall,
			result: { status: "success", value: { content: [{ text: { text: resultText } }], isError: false } },
		},
	}) satisfies ToolCallCompletedUpdate;

const mcpLabelsAndResults = (events: Parameters<typeof collectThinkingDeltas>[0]) =>
	collectThinkingDeltas(events)
		.split("\n")
		.filter((line) => line.startsWith("Cursor MCP:") || line.endsWith(" result"));

function mockToolSend(emit: (onDelta: CursorDeltaHandler) => Promise<void>, wait?: Run["wait"]): void {
	const send = vi.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>(
		async (_msg, { onDelta }) => {
			await emit(onDelta);
			return asMockCursorRun({
				id: "run-1",
				agentId: "agent-1",
				status: wait ? "running" : "finished",
				wait: wait ?? (async () => ({ id: "run-1", status: "finished", result: "done" })),
			});
		},
	);
	mockCreatedAgent({ send });
}

function collectToolEvents() {
	return collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
}

describe("Cursor tool progress and completion", () => {
	beforeEach(resetCursorProviderTestState);
	installCursorProviderVirtualTime();
	afterEach(async () => {
		try {
			await cursorProviderTestUtils.releaseAllPendingCursorLiveRunsForTests();
		} finally {
			vi.restoreAllMocks();
			vi.unstubAllEnvs();
		}
	});

	it("surfaces deferred MCP lifecycle progress then a single completed replay card", async () => {
		vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const { wait, settle } = deferredRunWait();
		mockToolSend(async (onDelta) => {
			onDelta({
				update: {
					type: "tool-call-started",
					toolCall: { name: "mcp", args: { toolName: "external_search" } },
					callId: "mcp-1",
				},
			});
			await delayBeyondLifecycleDefer();
			onDelta({
				update: {
					type: "tool-call-completed",
					toolCall: {
						name: "mcp",
						args: { toolName: "external_search" },
						result: { status: "success", value: { content: [{ type: "text", text: "ok" }] } },
					},
					callId: "mcp-1",
				},
			});
		}, wait);

		const firstEvents = await collectToolEvents();
		const trace = collectThinkingDeltas(firstEvents);
		const firstDone = getDoneEvent(firstEvents);
		const toolCall = firstDone.message.content.find(isToolCallBlock);

		expect(trace.match(/Cursor MCP: external_search/g)).toHaveLength(1);
		expect(toolCall?.name).toBe("cursor");

		settle({ id: "run-1", status: "finished", result: "Done." });
		const cursorTool = required(registeredTools.find((tool) => tool.name === "cursor"));
		const requiredToolCall = required(toolCall);
		const toolResult = await cursorTool.execute(
			requiredToolCall.id,
			requiredToolCall.arguments,
			undefined,
			undefined,
			createExtensionTestContext(),
		);

		const replayContext = makeContext();
		replayContext.messages = [
			...replayContext.messages,
			firstDone.message,
			toolResultMessage(requiredToolCall, toolResult, 2),
		];
		const finalEvents = await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
		expect(getDoneEvent(finalEvents).reason).toBe("stop");
		expect(collectTextDeltas(finalEvents)).toBe("Done.");
	});

	it.each([
		{ label: "duplicate command", commands: ["npm test", "npm test"], inputField: "args", labels: ["npm test"] },
		{
			label: "distinct commands with paths",
			commands: ["npm test", "cd /Users/test/project && gh pr view 114"],
			inputField: "input",
			labels: ["npm test", "cd /Users/test/project && gh pr view 114"],
		},
	])("deduplicates shell progress without dropping results: $label", async ({ commands, inputField, labels }) => {
		vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "0");
		const calls = commands.map((command, index) => ({
			callId: `shell-${index}`,
			toolCall: { name: "shell", [inputField]: { command } },
		}));
		mockToolSend(async (onDelta) => {
			for (const call of calls) {
				onDelta({ update: { type: "tool-call-started", ...call } });
			}
			await delayBeyondLifecycleDefer();
			for (const { callId, toolCall } of calls) {
				onDelta({
					update: {
						type: "tool-call-completed",
						callId,
						toolCall: {
							...toolCall,
							result: { status: "success", value: { stdout: "ok\n", stderr: "", exitCode: 0 } },
						},
					},
				});
			}
		});
		const trace = collectThinkingDeltas(await collectToolEvents()).split("\n");
		expect(trace.filter((line) => line.startsWith("Cursor shell: "))).toEqual(
			labels.map((label) => `Cursor shell: ${label}`),
		);
		expect(trace.filter((line) => line.startsWith("$ "))).toEqual(commands.map((command) => `$ ${command}`));
	});

	it("keeps same-label siblings suppressed until their own completion, which releases only their own start", async () => {
		vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "0");
		// Different arguments share one label, so siblings are suppressed rather than skipped as duplicate starts.
		const owner = mcpStarted("mcp-owner", "alpha");
		const earlySibling = mcpStarted("mcp-early-sibling", "beta");
		const lateSibling = mcpStarted("mcp-late-sibling", "beta");
		const retry = mcpStarted("mcp-retry", "beta");
		mockToolSend(async (onDelta) => {
			onDelta({ update: owner });
			onDelta({ update: earlySibling });
			await delayBeyondLifecycleDefer();
			// A suppressed sibling that completes first leaves the owner's label claim in place.
			onDelta({ update: mcpCompleted(earlySibling) });
			onDelta({ update: lateSibling });
			await delayBeyondLifecycleDefer();
			// The owner's completion does not hand the label to the still-running suppressed sibling.
			onDelta({ update: mcpCompleted(owner) });
			await delayBeyondLifecycleDefer();
			// The suppressed sibling's own completion frees an identical later start to show its label.
			onDelta({ update: mcpCompleted(lateSibling) });
			onDelta({ update: retry });
			await delayBeyondLifecycleDefer();
			onDelta({ update: mcpCompleted(retry) });
			onDelta({ update: { type: "text-delta", text: "done" } });
		});

		const events = await collectToolEvents();

		expect(mcpLabelsAndResults(events)).toEqual([
			"Cursor MCP: external_search",
			"mcp-early-sibling result",
			"mcp-owner result",
			"mcp-late-sibling result",
			"Cursor MCP: external_search",
			"mcp-retry result",
		]);
	});

	it("does not let an empty SDK call ID mask the active owner of an identical start", async () => {
		vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "0");
		// The installed SDK admits an empty call ID, which must not block another call's label.
		const emptyId = mcpStarted("", "beta");
		const owner = mcpStarted("mcp-owner", "beta");
		const duplicate = mcpStarted("mcp-duplicate", "beta");
		mockToolSend(async (onDelta) => {
			onDelta({ update: emptyId });
			onDelta({ update: owner });
			await delayBeyondLifecycleDefer();
			// The duplicate starts while the owner runs; its window ends after the owner completes.
			onDelta({ update: duplicate });
			onDelta({ update: mcpCompleted(owner) });
			await delayBeyondLifecycleDefer();
			onDelta({ update: mcpCompleted(emptyId, "empty-id result") });
			onDelta({ update: mcpCompleted(duplicate) });
			onDelta({ update: { type: "text-delta", text: "done" } });
		});

		const events = await collectToolEvents();

		// The empty-ID start does not block the owner's label, and the owner keeps the duplicate quiet.
		expect(mcpLabelsAndResults(events)).toEqual([
			"Cursor MCP: external_search",
			"Cursor MCP: external_search",
			"mcp-owner result",
			"empty-id result",
			"mcp-duplicate result",
		]);
	});

	it("does not emit lifecycle progress for fast lifecycle-eligible MCP completions", async () => {
		vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
		mockToolSend(async (onDelta) => {
			onDelta({
				update: {
					type: "tool-call-started",
					toolCall: { name: "mcp", args: { toolName: "external_search" } },
					callId: "mcp-fast-1",
				},
			});
			onDelta({
				update: {
					type: "tool-call-completed",
					toolCall: {
						name: "mcp",
						args: { toolName: "external_search" },
						result: { status: "success", value: { content: [{ type: "text", text: "ok" }] } },
					},
					callId: "mcp-fast-1",
				},
			});
			await delayBeyondLifecycleDefer();
			onDelta({ update: { type: "text-delta", text: "done" } });
		});

		const events = await collectToolEvents();
		const trace = collectThinkingDeltas(events);

		expect(trace).not.toContain("Cursor MCP:");
		expect(trace).toContain("external_search");
		expect(trace).toContain("ok");
	});

	it("does not emit lifecycle progress for delayed pi bridge MCP calls", async () => {
		vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
		registerBridgeForProviderTest({
			active: ["sem_reindex"],
			tools: [createTestToolInfo("sem_reindex", Type.Object({ target: Type.String() }), "Reindex semantic cache")],
		});

		mockToolSend(async (onDelta) => {
			onDelta({
				update: {
					type: "tool-call-started",
					toolCall: {
						name: "mcp",
						args: { toolName: "pi__sem_reindex", description: "bridge semantic reindex should stay silent" },
					},
					callId: "bridge-mcp-1",
				},
			});
			await delayBeyondLifecycleDefer();
			onDelta({
				update: {
					type: "tool-call-completed",
					toolCall: {
						name: "mcp",
						args: { toolName: "pi__sem_reindex" },
						result: { status: "success", value: { content: [{ type: "text", text: "ok" }] } },
					},
					callId: "bridge-mcp-1",
				},
			});
			onDelta({ update: { type: "text-delta", text: "done" } });
		});

		const events = await collectEvents(streamCursor(makeModel("composer-2"), makeContext(), { apiKey: "test-key" }));
		const trace = collectThinkingDeltas(events);

		expect(trace).not.toContain("Cursor MCP:");
		expect(trace).not.toContain("bridge semantic reindex should stay silent");
	});
});
