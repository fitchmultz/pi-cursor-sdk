import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { cursorLiveRuns } from "../src/cursor-provider-live-run-drain.js";
import { CursorSdkTurnCoordinator } from "../src/cursor-provider-turn-coordinator.js";
import { CursorSdkEventDebugSink } from "../src/cursor-sdk-event-debug.js";
import {
	asMockSdkAgent,
	collectEvents,
	collectThinkingDeltas,
	getDoneEvent,
	makeAssistantMessage,
	makeContext,
	makeModel,
	textFromToolResultBlock,
	emitCompletedSdkToolCall,
	mockedMessagesList,
	mockedCreate,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import {
	installReplayTestState,
	mockReplayRun,
	registerReplayTools,
	replayToolTurn,
} from "./helpers/cursor-provider-replay-fixtures.js";
import { required } from "./helpers/required.js";

describe("streamCursor native replay search results", () => {
	installReplayTestState();

	it("replays a fresh local preview on each read and skips the first read's duplicate step", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "cursor-read-replay-"));
		const liveRun = cursorLiveRuns.start({ id: "preview", agent: asMockSdkAgent(), promptInputTokens: 0 });
		try {
			const debug = required(
				CursorSdkEventDebugSink.maybeCreate({
					cwd,
					modelId: makeModel().id,
					provider: "cursor",
					env: { PI_CURSOR_SDK_EVENT_DEBUG: "1", PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR: join(cwd, "debug") },
				}),
			);
			const turn = new CursorSdkTurnCoordinator({
				stream: createAssistantMessageEventStream(),
				partial: makeAssistantMessage(""),
				cwd,
				liveRun,
				nativeReplayId: liveRun.id,
				textDeltas: [],
				useNativeToolReplay: true,
				registeredToolNames: new Set(["read"]),
				activeToolNames: new Set(["read"]),
				debugRecorder: debug,
			});
			const path = join(cwd, "notes.txt");
			const toolCall = {
				type: "read",
				args: { path },
				result: { status: "success", value: { content: "", totalLines: 1, fileSize: 14 } },
			} as const;
			writeFileSync(path, "Original notes");
			turn.handleDelta({ type: "tool-call-completed", callId: "first", modelCallId: "m1", toolCall });
			writeFileSync(path, "Updated notes");
			turn.handleStep({ type: "toolCall", id: "first", message: toolCall });
			turn.handleDelta({ type: "tool-call-completed", callId: "second", modelCallId: "m1", toolCall });

			const previews = liveRun.pendingEvents
				.toArray()
				.flatMap((event) => (event.type === "tool" ? [event.tool.result.content[0]?.text] : []));
			expect(previews).toHaveLength(2);
			expect(previews[0]).toContain("Original notes");
			expect(previews[1]).toContain("Updated notes");

			await debug.finalize();
			const decisions = readFileSync(join(debug.artifactDir, "display-decisions.jsonl"), "utf8")
				.trim()
				.split("\n")
				.map((line): unknown => JSON.parse(line));
			expect(decisions).toMatchObject([
				{ decision: { action: "queue_replay" } },
				{
					decision: {
						action: "skip-duplicate",
						reason: "identity-already-completed",
						toolName: "read",
					},
				},
				{ decision: { action: "queue_replay" } },
			]);
		} finally {
			cursorLiveRuns.settle(liveRun, { kind: "finished", finalText: "" });
			await cursorLiveRuns.release(liveRun);
			rmSync(cwd, { recursive: true, force: true });
		}
	});

	it.each([
		{
			label: "grep",
			name: "grep",
			args: { pattern: "sem_reindex", path: "src" },
			value: { workspaceResults: { src: { type: "files", output: { files: ["src/tools/reindex.ts"] } } } },
			card: "grep",
			cardArgs: { pattern: "sem_reindex", path: "src" },
			output: "src/tools/reindex.ts",
		},
		{
			label: "MCP WebSearch",
			name: "mcp",
			args: { toolName: "WebSearch", args: { search_term: "pi mathematics" } },
			value: { content: [{ text: { text: "Pi - Wikipedia" } }], isError: false },
			card: "cursor",
			cardArgs: { query: "pi mathematics", activityTitle: "Cursor web search", activitySummary: "pi mathematics" },
			output: "Pi - Wikipedia",
		},
	])(
		"uses a $card card for $label without duplicating its results in the trace",
		async ({ name, args, value, card, cardArgs, output }) => {
			const tools = await registerReplayTools();
			const run = mockReplayRun((emit) => emitCompletedSdkToolCall(emit, { callId: "search", name, args, value }));
			const context = makeContext();
			const first = await collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" }));
			const done = getDoneEvent(first);
			expect(done.reason).toBe("toolUse");
			const { call, result } = await replayToolTurn(context, done.message, tools);
			expect(call).toMatchObject({ name: card, arguments: cardArgs });
			expect(collectThinkingDeltas(first)).not.toContain(output);
			expect(textFromToolResultBlock(result.content[0])).toContain(output);
			run.finish("Done.");
			expect(getDoneEvent(await collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" }))).reason).toBe(
				"stop",
			);
		},
	);

	it("recovers WebSearch results from SDK conversation messages when stream deltas omit them", async () => {
		const tools = await registerReplayTools();
		mockedMessagesList.mockImplementation(async (_agentId, options) => {
			if (options?.offset === undefined) {
				return [];
			}
			return [
				{
					type: "user",
					uuid: "agent-1:0",
					agent_id: "agent-1",
					message: {
						agentConversationTurn: {
							steps: [
								{
									toolCall: {
										webSearchToolCall: {
											args: { searchTerm: "Cursor IDE", toolCallId: "tool-web-1" },
											result: {
												success: {
													references: [
														{
															title: "Web search results",
															url: "",
															chunk: "Links:\n1. [Cursor — Build Software with AI Agents](https://cursor.com/product)",
														},
													],
												},
											},
										},
									},
								},
							],
						},
					},
				},
			];
		});

		const run = mockReplayRun((emit) => emit({ update: { type: "text-delta", text: "SEARCH_DONE=yes" } }));
		const context = makeContext();
		const first = collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" }));
		// Wait until the SDK fixture is attached before settling its result.
		await vi.waitFor(() => expect(mockedCreate).toHaveBeenCalledTimes(1));
		run.finish("SEARCH_DONE=yes");
		const done = getDoneEvent(await first);
		expect(done.reason).toBe("toolUse");
		const { call, result } = await replayToolTurn(context, done.message, tools);
		expect(call).toMatchObject({
			name: "cursor",
			arguments: { query: "Cursor IDE", activityTitle: "Cursor web search" },
		});
		expect(textFromToolResultBlock(result.content[0])).toContain("https://cursor.com/product");
		expect(getDoneEvent(await collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" }))).reason).toBe(
			"stop",
		);
	});
});
