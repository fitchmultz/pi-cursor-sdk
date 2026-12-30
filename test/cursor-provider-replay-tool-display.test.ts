import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Run, RunResult, SDKAgent } from "@cursor/sdk";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { installCursorProviderVirtualTime } from "./helpers/cursor-provider-virtual-time.js";
import {
	asMockSdkAgent,
	makeAssistantMessage,
	resetCursorProviderTestState,
	mockedMessagesList,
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
	textFromToolResultBlock,
	createExtensionTestContext,
	toolResultMessage,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { required } from "./helpers/required.js";
import { cursorLiveRuns } from "../src/cursor-provider-live-run-drain.js";
import { CursorSdkTurnCoordinator } from "../src/cursor-provider-turn-coordinator.js";
import * as transcriptUtils from "../src/cursor-transcript-utils.js";
import * as transcriptSpecs from "../src/cursor-transcript-tool-specs.js";
import { __testUtils as cursorProviderTestUtils } from "../src/cursor-provider.js";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type DebugRecorder = NonNullable<ConstructorParameters<typeof CursorSdkTurnCoordinator>[0]["debugRecorder"]>;

function displayPathForExpect(path: string): string {
	return path.replace(/\\/g, "/");
}

function expectStringContaining(substring: string): unknown {
	const matcher: unknown = expect.stringContaining(substring);
	return matcher;
}

describe("streamCursor native replay tool display", () => {
	beforeEach(resetCursorProviderTestState);
	installCursorProviderVirtualTime();

	async function runReadPreviewScenario(options: {
		disposition: "transcript_trace" | "queue_replay" | "inactive_trace";
		debug: boolean;
		onFirstCompleted?: (params: {
			recordDisplayDecision: ReturnType<typeof vi.fn<DebugRecorder["recordDisplayDecision"]>>;
			transcriptEnd: string;
		}) => void;
		onSecondCompleted: (params: {
			text: string | undefined;
			turn: CursorSdkTurnCoordinator;
			recordDisplayDecision: ReturnType<typeof vi.fn<DebugRecorder["recordDisplayDecision"]>>;
		}) => void;
	}) {
		const { disposition, debug, onFirstCompleted, onSecondCompleted } = options;
		const cwd = mkdtempSync(join(tmpdir(), "cursor-read-"));
		const path = join(cwd, "notes.txt");
		const preview = vi.spyOn(transcriptUtils, "readFilePreview");
		const transcript = vi.spyOn(transcriptSpecs, "formatCursorToolTranscriptFromSpec");
		const recordDisplayDecision = vi.fn<DebugRecorder["recordDisplayDecision"]>();
		const liveRun = cursorLiveRuns.start({
			id: "preview",
			agent: asMockSdkAgent({ send: vi.fn<SDKAgent["send"]>() }),
			promptInputTokens: 0,
		});
		try {
			const turn = new CursorSdkTurnCoordinator({
				stream: createAssistantMessageEventStream(),
				partial: makeAssistantMessage(""),
				cwd,
				liveRun,
				nativeReplayId: liveRun.id,
				textDeltas: [],
				useNativeToolReplay: disposition !== "transcript_trace",
				registeredToolNames: new Set(["read"]),
				activeToolNames: new Set(disposition === "inactive_trace" ? [] : ["read"]),
				debugRecorder: debug
					? {
							recordDisplayDecision,
							recordLiveRunEvent: vi.fn<DebugRecorder["recordLiveRunEvent"]>(),
							recordBridgeDiagnostic: vi.fn<DebugRecorder["recordBridgeDiagnostic"]>(),
							recordBridgeRaw: vi.fn<DebugRecorder["recordBridgeRaw"]>(),
							recordCoordinatorEvent: vi.fn<DebugRecorder["recordCoordinatorEvent"]>(),
							recordDrainEvent: vi.fn<DebugRecorder["recordDrainEvent"]>(),
							recordFinalPartial: vi.fn<DebugRecorder["recordFinalPartial"]>(),
							finalize: vi.fn<DebugRecorder["finalize"]>(),
						}
					: undefined,
			});
			const toolCall = {
				type: "read",
				args: { path },
				result: { status: "success", value: { content: "", totalLines: 25, fileSize: 200 } },
			} as const;
			const complete = (callId: string) =>
				turn.handleDelta({ type: "tool-call-completed", callId, toolCall, modelCallId: "m1" });
			writeFileSync(path, Array.from({ length: 25 }, (_, i) => `line ${i + 1}`).join("\n"));
			complete("a");
			expect(preview).toHaveBeenCalledTimes(1);
			expect(transcript).toHaveBeenCalledTimes(debug || disposition === "transcript_trace" ? 1 : 0);
			const first = liveRun.pendingEvents.peek();
			const transcriptEnd = "line 11\n... (13 more lines truncated)";
			const expectedFirst =
				disposition === "queue_replay"
					? {
							type: "tool",
							tool: {
								id: "preview-tool-1",
								modelCall: { id: "m1" },
								result: {
									content: [
										{ text: expectStringContaining("line 19\n\n[5 more lines in file. Use offset=21 to continue.]") },
									],
								},
							},
						}
					: {
							type: "thinking-delta",
							text: expectStringContaining(disposition === "inactive_trace" ? "Cursor read: " : transcriptEnd),
						};
			expect(first).toMatchObject(expectedFirst);
			onFirstCompleted?.({ recordDisplayDecision, transcriptEnd });

			const count = liveRun.pendingEvents.length;
			writeFileSync(path, "updated notes");
			turn.handleStep({ type: "toolCall", id: "a", message: toolCall });
			expect(preview).toHaveBeenCalledTimes(1);
			expect(liveRun.pendingEvents).toHaveLength(count);
			complete("b");
			expect(preview).toHaveBeenCalledTimes(2);
			const second = liveRun.pendingEvents.toArray()[count];
			let text: string | undefined;
			if (second?.type === "tool") {
				text = second.tool.result.content[0]?.text;
			} else if (second?.type === "thinking-delta") {
				text = second.text;
			}
			onSecondCompleted({ text, turn, recordDisplayDecision });
		} finally {
			preview.mockRestore();
			transcript.mockRestore();
			rmSync(cwd, { recursive: true, force: true });
			cursorLiveRuns.settle(liveRun, { kind: "finished", finalText: "" });
			await cursorLiveRuns.release(liveRun);
		}
	}

	it.each([
		{ disposition: "transcript_trace" as const },
		{ disposition: "queue_replay" as const },
		{ disposition: "inactive_trace" as const },
	])(
		"reads one local preview per completion and none for duplicate steps ($disposition, debug=false)",
		async ({ disposition }) => {
			await runReadPreviewScenario({
				disposition,
				debug: false,
				onSecondCompleted: ({ text }) => {
					expect(text).toContain("updated notes");
				},
			});
		},
	);

	it.each([{ disposition: "queue_replay" as const }, { disposition: "inactive_trace" as const }])(
		"reads one local preview per completion and none for duplicate steps ($disposition, debug=true)",
		async ({ disposition }) => {
			await runReadPreviewScenario({
				disposition,
				debug: true,
				onFirstCompleted: ({ recordDisplayDecision, transcriptEnd }) => {
					expect(recordDisplayDecision).toHaveBeenCalledWith(
						expect.objectContaining({
							disposition,
							transcript: expectStringContaining(transcriptEnd),
						}),
					);
				},
				onSecondCompleted: ({ text, turn, recordDisplayDecision }) => {
					expect(text).toContain("updated notes");
					const shell = { type: "toolCall", id: "shell", message: { name: "shell", args: { command: "pwd" } } };
					turn.handleStep(shell);
					turn.handleStep(shell);
					expect(recordDisplayDecision).toHaveBeenLastCalledWith(
						expect.objectContaining({
							action: "skip-duplicate",
							reason: "identity-already-completed",
							toolName: "bash",
						}),
					);
				},
			});
		},
	);

	it("replays Cursor grep activity through native grep display", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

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
						toolCall: { type: "grep", args: { pattern: "sem_reindex", path: "src" } },
						callId: "c1",
					},
				});
				opts.onDelta({
					update: {
						type: "tool-call-completed",
						toolCall: {
							type: "grep",
							args: { pattern: "sem_reindex", path: "src" },
							result: {
								status: "success",
								value: {
									workspaceResults: {
										src: {
											type: "files",
											output: { files: ["src/tools/reindex.ts"] },
										},
									},
								},
							},
						},
						callId: "c1",
					},
				});
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "running",
					wait: runWait,
					cancel: vi.fn<Run["cancel"]>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<SDKAgent[typeof Symbol.asyncDispose]>().mockResolvedValue(undefined),
		});

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const firstDone = getDoneEvent(firstEvents);
		const toolCall = required(firstDone.message.content.find(isToolCallBlock), "Expected grep tool call");
		const trace = collectThinkingDeltas(firstEvents);

		expect(firstDone.reason).toBe("toolUse");
		expect(toolCall.name).toBe("grep");
		expect(toolCall.arguments).toEqual({ pattern: "sem_reindex", path: "src" });
		expect(trace).not.toContain("src/tools/reindex.ts");

		const grepTool = required(
			registeredTools.find((tool) => tool.name === "grep"),
			"Expected registered grep tool",
		);
		const toolResult = await grepTool.execute(
			toolCall.id,
			toolCall.arguments,
			undefined,
			undefined,
			createExtensionTestContext(),
		);
		expect(textFromToolResultBlock(toolResult.content[0])).toContain("src/tools/reindex.ts");

		resolveRun({ id: "run-1", status: "finished", result: "Done." });

		const replayContext = makeContext();
		replayContext.messages = [...replayContext.messages, firstDone.message, toolResultMessage(toolCall, toolResult, 2)];
		await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
	});

	it("replays Cursor web search MCP activity through neutral cursor activity cards", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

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
						toolCall: { type: "mcp", args: { toolName: "WebSearch", args: { search_term: "pi mathematics" } } },
						callId: "web-1",
					},
				});
				opts.onDelta({
					update: {
						type: "tool-call-completed",
						toolCall: {
							type: "mcp",
							args: { toolName: "WebSearch", args: { search_term: "pi mathematics" } },
							result: {
								status: "success",
								value: {
									content: [{ text: { text: "Pi - Wikipedia\nhttps://en.wikipedia.org/wiki/Pi" } }],
									isError: false,
								},
							},
						},
						callId: "web-1",
					},
				});
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "running",
					wait: runWait,
					cancel: vi.fn<Run["cancel"]>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<SDKAgent[typeof Symbol.asyncDispose]>().mockResolvedValue(undefined),
		});

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const firstDone = getDoneEvent(firstEvents);
		const toolCall = required(firstDone.message.content.find(isToolCallBlock), "Expected cursor tool call");
		const trace = collectThinkingDeltas(firstEvents);

		expect(firstDone.reason).toBe("toolUse");
		expect(toolCall.name).toBe("cursor");
		expect(toolCall.arguments).toMatchObject({
			query: "pi mathematics",
			activityTitle: "Cursor web search",
			activitySummary: "pi mathematics",
		});
		expect(trace).not.toContain("Wikipedia");

		const cursorTool = required(
			registeredTools.find((tool) => tool.name === "cursor"),
			"Expected registered cursor tool",
		);
		const toolResult = await cursorTool.execute(
			toolCall.id,
			toolCall.arguments,
			undefined,
			undefined,
			createExtensionTestContext(),
		);
		expect(textFromToolResultBlock(toolResult.content[0])).toContain("Pi - Wikipedia");

		resolveRun({ id: "run-1", status: "finished", result: "Done." });

		const replayContext = makeContext();
		replayContext.messages = [...replayContext.messages, firstDone.message, toolResultMessage(toolCall, toolResult, 2)];
		await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
	});

	it("replays Cursor WebSearch activity from local agent messages when stream deltas omit tool events", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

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

		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({ update: { type: "text-delta", text: "SEARCH_DONE=yes" } });
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "running",
					wait: vi.fn<Run["wait"]>().mockResolvedValue({ id: "run-1", status: "finished", result: "SEARCH_DONE=yes" }),
					cancel: vi.fn<Run["cancel"]>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<SDKAgent[typeof Symbol.asyncDispose]>().mockResolvedValue(undefined),
		});

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const firstDone = getDoneEvent(firstEvents);
		const toolCall = required(firstDone.message.content.find(isToolCallBlock), "Expected cursor tool call");

		expect(firstDone.reason).toBe("toolUse");
		expect(toolCall.name).toBe("cursor");
		expect(toolCall.arguments).toMatchObject({
			query: "Cursor IDE",
			activityTitle: "Cursor web search",
			activitySummary: "Cursor IDE",
		});

		const cursorTool = required(
			registeredTools.find((tool) => tool.name === "cursor"),
			"Expected registered cursor tool",
		);
		const toolResult = await cursorTool.execute(
			toolCall.id,
			toolCall.arguments,
			undefined,
			undefined,
			createExtensionTestContext(),
		);
		expect(textFromToolResultBlock(toolResult.content[0])).toContain("Cursor — Build Software with AI Agents");

		const replayContext = makeContext();
		replayContext.messages = [...replayContext.messages, firstDone.message, toolResultMessage(toolCall, toolResult, 2)];
		await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
	});

	it("replays path-only Cursor edit activity through neutral recorded cursor output without pi edit validation", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);
		const dir = mkdtempSync(join(tmpdir(), "cursor-edit-replay-"));
		const targetPath = join(dir, ".tool-demo-temp.txt");
		const displayTargetPath = displayPathForExpect(targetPath);
		writeFileSync(targetPath, "old\n");

		try {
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
						update: { type: "tool-call-started", toolCall: { type: "edit", args: { path: targetPath } }, callId: "c1" },
					});
					opts.onDelta({
						update: {
							type: "tool-call-completed",
							toolCall: {
								type: "edit",
								args: { path: targetPath },
								result: {
									status: "success",
									value: { linesAdded: 1, linesRemoved: 1, diffString: `--- a/${targetPath}\n+++ b/${targetPath}` },
								},
							},
							callId: "c1",
						},
					});
					return asMockCursorRun({
						id: "run-1",
						agentId: "agent-1",
						status: "running",
						wait: runWait,
						cancel: vi.fn<Run["cancel"]>(),
						supports: () => true,
						unsupportedReason: () => undefined,
					});
				});
			mockCreatedAgent({
				agentId: "agent-1",
				send: mockSend,
				[Symbol.asyncDispose]: vi.fn<SDKAgent[typeof Symbol.asyncDispose]>().mockResolvedValue(undefined),
			});

			const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			const firstDone = getDoneEvent(firstEvents);
			const toolCall = required(firstDone.message.content.find(isToolCallBlock), "Expected cursor tool call");

			expect(toolCall.name).toBe("cursor");
			expect(toolCall.arguments).toMatchObject({ path: displayTargetPath });
			expect(toolCall.arguments).not.toHaveProperty("edits");
			const cursorTool = required(
				registeredTools.find((tool) => tool.name === "cursor"),
				"Expected registered cursor tool",
			);
			const toolResult = await cursorTool.execute(
				toolCall.id,
				toolCall.arguments,
				undefined,
				undefined,
				createExtensionTestContext(),
			);
			expect(toolResult).toMatchObject({
				content: [{ type: "text", text: expectStringContaining(`edit ${displayTargetPath}`) }],
				details: {
					variant: "activity",
					sourceToolName: "edit",
					title: "Cursor edit",
					summary: expectStringContaining(displayTargetPath),
				},
				terminate: false,
			});
			expect(textFromToolResultBlock(toolResult.content[0])).not.toContain('Validation failed for tool "edit"');
			expect(readFileSync(targetPath, "utf-8")).toBe("old\n");

			const editTool = required(
				registeredTools.find((tool) => tool.name === "edit"),
				"Expected registered edit tool",
			);
			await expect(
				editTool.execute(
					"cursor-replay-1-1-tool-999",
					{ path: targetPath, edits: [{ oldText: "old\n", newText: "mutated\n" }] },
					undefined,
					undefined,
					createExtensionTestContext(),
				),
			).rejects.toThrow("replay-only call does not execute work");
			expect(readFileSync(targetPath, "utf-8")).toBe("old\n");

			resolveRun({ id: "run-1", status: "finished", result: "Done." });

			const replayContext = makeContext();
			replayContext.messages = [
				...replayContext.messages,
				firstDone.message,
				toolResultMessage(toolCall, toolResult, 2),
			];
			const replayEvents = await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
			const replayText = collectTextDeltas(replayEvents);
			expect(replayText).toBe("Done.");
			expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("replays path-only Cursor write activity through neutral recorded cursor output without pi write validation", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);
		const dir = mkdtempSync(join(tmpdir(), "cursor-write-path-only-replay-"));
		const targetPath = join(dir, "recorded-write.txt");
		const displayTargetPath = displayPathForExpect(targetPath);
		writeFileSync(targetPath, "old\n");

		try {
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
							toolCall: { type: "write", args: { path: targetPath } },
							callId: "c1",
						},
					});
					opts.onDelta({
						update: {
							type: "tool-call-completed",
							toolCall: {
								type: "write",
								args: { path: targetPath },
								result: {
									status: "success",
									value: { linesCreated: 1, fileSize: 4 },
								},
							},
							callId: "c1",
						},
					});
					return asMockCursorRun({
						id: "run-1",
						agentId: "agent-1",
						status: "running",
						wait: runWait,
						cancel: vi.fn<Run["cancel"]>(),
						supports: () => true,
						unsupportedReason: () => undefined,
					});
				});
			mockCreatedAgent({
				agentId: "agent-1",
				send: mockSend,
				[Symbol.asyncDispose]: vi.fn<SDKAgent[typeof Symbol.asyncDispose]>().mockResolvedValue(undefined),
			});

			const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			const firstDone = getDoneEvent(firstEvents);
			const toolCall = required(firstDone.message.content.find(isToolCallBlock), "Expected cursor tool call");

			expect(toolCall.name).toBe("cursor");
			expect(toolCall.arguments).toMatchObject({
				path: displayTargetPath,
				activityTitle: "Cursor write",
				activitySummary: displayTargetPath,
			});
			expect(toolCall.arguments).not.toHaveProperty("content");
			const cursorTool = required(
				registeredTools.find((tool) => tool.name === "cursor"),
				"Expected registered cursor tool",
			);
			const toolResult = await cursorTool.execute(
				toolCall.id,
				toolCall.arguments,
				undefined,
				undefined,
				createExtensionTestContext(),
			);
			expect(toolResult).toMatchObject({
				content: [{ type: "text", text: expectStringContaining(`write ${displayTargetPath}`) }],
				details: { variant: "activity", sourceToolName: "write", title: "Cursor write", path: displayTargetPath },
				terminate: false,
			});
			expect(textFromToolResultBlock(toolResult.content[0])).not.toContain('Validation failed for tool "write"');
			expect(readFileSync(targetPath, "utf-8")).toBe("old\n");

			resolveRun({ id: "run-1", status: "finished", result: "Done." });

			const replayContext = makeContext();
			replayContext.messages = [
				...replayContext.messages,
				firstDone.message,
				toolResultMessage(toolCall, toolResult, 2),
			];
			const replayEvents = await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
			const replayText = collectTextDeltas(replayEvents);
			expect(replayText).toBe("Done.");
			expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("replays Cursor StrReplace through schema-valid recorded edit output without mutating files", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);
		const dir = mkdtempSync(join(tmpdir(), "cursor-strreplace-replay-"));
		const targetPath = join(dir, "recorded-edit.txt");
		const displayTargetPath = displayPathForExpect(targetPath);
		writeFileSync(targetPath, "old\n");

		try {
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
							toolCall: { type: "StrReplace", args: { path: targetPath, old_string: "old\n", new_string: "new\n" } },
							callId: "c1",
						},
					});
					opts.onDelta({
						update: {
							type: "tool-call-completed",
							toolCall: {
								type: "StrReplace",
								args: { path: targetPath, old_string: "old\n", new_string: "new\n" },
								result: {
									status: "success",
									value: {
										linesAdded: 1,
										linesRemoved: 1,
										diffString: `--- a/${targetPath}\n+++ b/${targetPath}\n@@ -1 +1 @@\n-old\n+new`,
									},
								},
							},
							callId: "c1",
						},
					});
					return asMockCursorRun({
						id: "run-1",
						agentId: "agent-1",
						status: "running",
						wait: runWait,
						cancel: vi.fn<Run["cancel"]>(),
						supports: () => true,
						unsupportedReason: () => undefined,
					});
				});
			mockCreatedAgent({
				agentId: "agent-1",
				send: mockSend,
				[Symbol.asyncDispose]: vi.fn<SDKAgent[typeof Symbol.asyncDispose]>().mockResolvedValue(undefined),
			});

			const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			const firstDone = getDoneEvent(firstEvents);
			const toolCall = required(firstDone.message.content.find(isToolCallBlock), "Expected edit tool call");

			expect(toolCall.name).toBe("edit");
			expect(toolCall.arguments).toEqual({ path: displayTargetPath, edits: [{ oldText: "old\n", newText: "new\n" }] });
			const editTool = required(
				registeredTools.find((tool) => tool.name === "edit"),
				"Expected registered edit tool",
			);
			const toolResult = await editTool.execute(
				toolCall.id,
				toolCall.arguments,
				undefined,
				undefined,
				createExtensionTestContext(),
			);
			expect(toolResult).toMatchObject({
				content: [{ type: "text", text: expectStringContaining(`edit ${displayTargetPath}`) }],
				details: { variant: "nativeEdit", diff: expectStringContaining("-old") },
				terminate: false,
			});
			expect(readFileSync(targetPath, "utf-8")).toBe("old\n");

			resolveRun({ id: "run-1", status: "finished", result: "Done." });

			const replayContext = makeContext();
			replayContext.messages = [
				...replayContext.messages,
				firstDone.message,
				toolResultMessage(toolCall, toolResult, 2),
			];
			const replayEvents = await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
			const replayText = collectTextDeltas(replayEvents);
			expect(replayText).toBe("Done.");
			expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("replays Cursor write activity through native-looking recorded write output without mutating files", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);
		const dir = mkdtempSync(join(tmpdir(), "cursor-write-replay-"));
		const targetPath = join(dir, "recorded-write.txt");
		const displayTargetPath = displayPathForExpect(targetPath);
		writeFileSync(targetPath, "old\n");

		try {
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
							toolCall: { type: "write", args: { path: targetPath, content: "new\n" } },
							callId: "c1",
						},
					});
					opts.onDelta({
						update: {
							type: "tool-call-completed",
							toolCall: {
								type: "write",
								args: { path: targetPath, content: "new\n" },
								result: {
									status: "success",
									value: { linesCreated: 1, fileSize: 4, fileContentAfterWrite: "new\n" },
								},
							},
							callId: "c1",
						},
					});
					return asMockCursorRun({
						id: "run-1",
						agentId: "agent-1",
						status: "running",
						wait: runWait,
						cancel: vi.fn<Run["cancel"]>(),
						supports: () => true,
						unsupportedReason: () => undefined,
					});
				});
			mockCreatedAgent({
				agentId: "agent-1",
				send: mockSend,
				[Symbol.asyncDispose]: vi.fn<SDKAgent[typeof Symbol.asyncDispose]>().mockResolvedValue(undefined),
			});

			const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			const firstDone = getDoneEvent(firstEvents);
			const toolCall = required(firstDone.message.content.find(isToolCallBlock), "Expected write tool call");

			expect(toolCall.name).toBe("write");
			expect(toolCall.name).not.toContain("cursor");
			expect(toolCall.arguments).toEqual({ path: displayTargetPath, content: "new\n" });
			const writeTool = required(
				registeredTools.find((tool) => tool.name === "write"),
				"Expected registered write tool",
			);
			const toolResult = await writeTool.execute(
				toolCall.id,
				toolCall.arguments,
				undefined,
				undefined,
				createExtensionTestContext(),
			);
			expect(toolResult).toMatchObject({
				content: [{ type: "text", text: expectStringContaining(`write ${displayTargetPath}`) }],
				details: { variant: "nativeWrite", fileContentAfterWrite: "new\n" },
				terminate: false,
			});
			expect(readFileSync(targetPath, "utf-8")).toBe("old\n");

			await expect(
				writeTool.execute(
					"cursor-replay-1-1-tool-998",
					{ path: targetPath, content: "mutated\n" },
					undefined,
					undefined,
					createExtensionTestContext(),
				),
			).rejects.toThrow("replay-only call does not execute work");
			expect(readFileSync(targetPath, "utf-8")).toBe("old\n");

			resolveRun({ id: "run-1", status: "finished", result: "Done." });

			const replayContext = makeContext();
			replayContext.messages = [
				...replayContext.messages,
				firstDone.message,
				toolResultMessage(toolCall, toolResult, 2),
			];
			const replayEvents = await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
			const replayText = collectTextDeltas(replayEvents);
			expect(replayText).toBe("Done.");
			expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
