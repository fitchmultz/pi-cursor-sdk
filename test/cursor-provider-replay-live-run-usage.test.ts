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
	getDoneEvent,
	hasEventType,
	isToolCallBlock,
	registerNativeToolDisplayForTest,
	type CursorDeltaHandler,
	type CursorStepHandler,
	type RegisteredTool,
	mockCreatedAgent,
	asMockCursorRun,
	deferredRunWait,
	emitCompletedSdkToolCall,
	toolResultMessage,
	createPiHarness,
	createExtensionTestContext,
} from "./helpers/cursor-provider-harness.js";
import { captureProviderTestOwnership, streamCursor } from "./helpers/cursor-provider-ownership.js";
import { streamCursor as streamOwnedCursor, __testUtils as cursorProviderTestUtils } from "../src/cursor-provider.js";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { Run } from "@cursor/sdk";
import { cursorLiveRuns, drainCursorLiveRunTurn } from "../src/cursor-provider-live-run-drain.js";
import { makeAssistantMessage } from "./helpers/pi-harness.js";
import { captureCursorUsageRecorder, readCursorUsageView } from "../src/cursor-usage-ledger.js";
import { __testUtils as cursorSessionScopeTestUtils } from "../src/cursor-session-scope.js";
import { asMockSdkAgent } from "./helpers/sdk-fixtures.js";
import { required } from "./helpers/required.js";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { writeRawTestEvidence } from "./helpers/raw-test-evidence.mjs";
import { join } from "node:path";

describe("streamCursor native replay live run: usage accounting", () => {
	beforeEach(resetCursorProviderTestState);
	installCursorProviderVirtualTime();

	it.each([false, true])(
		"keeps replay occupancy bounded and charges usage once (late aggregate: %s)",
		async (lateAggregate) => {
			const model = { ...makeModel(), cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.5 } };
			process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
			const registeredTools: RegisteredTool[] = [];
			await registerNativeToolDisplayForTest(registeredTools);

			const run = deferredRunWait();
			let onDelta!: CursorDeltaHandler;
			const mockSend = vi
				.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
				.mockImplementation(async (_msg, opts) => {
					onDelta = opts.onDelta;
					opts.onDelta({ update: { type: "text-delta", text: "I am checking files." } });
					emitCompletedSdkToolCall(opts.onDelta, {
						callId: "c1",
						modelCallId: "model-call-1",
						name: "read",
						args: { path: "README.md" },
						value: { content: "# pi-cursor-sdk" },
					});
					return asMockCursorRun({ id: "run-1", agentId: "agent-1", status: "running", wait: run.wait });
				});
			mockCreatedAgent({ send: mockSend });

			const firstEvents = await collectEvents(streamCursor(model, makeContext(), { apiKey: "test-key" }));
			const firstDone = getDoneEvent(firstEvents);
			const toolCall = firstDone.message.content.find(isToolCallBlock);
			expect(firstDone.reason).toBe("toolUse");

			const readTool = required(registeredTools.find((tool) => tool.name === "read"));
			const requiredToolCall = required(toolCall);
			const toolResult = await readTool.execute(
				requiredToolCall.id,
				requiredToolCall.arguments,
				undefined,
				undefined,
				createExtensionTestContext(),
			);

			const usage = { inputTokens: 500, outputTokens: 50, cacheReadTokens: 400, cacheWriteTokens: 10 };
			if (lateAggregate) {
				onDelta({ update: { type: "turn-ended", usage } });
			}
			run.settle({
				id: "run-1",
				status: "finished",
				result: "Final answer only.",
				usage: { ...usage, totalTokens: 960 },
			});

			const replayContext = makeContext();
			replayContext.messages = [
				...replayContext.messages,
				firstDone.message,
				toolResultMessage(requiredToolCall, toolResult, 2),
			];

			const replayEvents = await collectEvents(streamCursor(model, replayContext, { apiKey: "test-key" }));
			const replayDone = getDoneEvent(replayEvents);

			expect(replayDone.reason).toBe("stop");
			expect(collectTextDeltas(replayEvents)).toBe("Final answer only.");
			expect(firstDone.message.usage.totalTokens).toBeGreaterThan(0);
			expect(firstDone.message.usage.cost.total).toBe(0);
			const expectedCost = lateAggregate
				? (90 + 50 * 2 + 400 * 0.1 + 10 * 0.5) / 1_000_000
				: (replayDone.message.usage.input + replayDone.message.usage.output * 2) / 1_000_000;
			expect(firstDone.message.usage.cost.total + replayDone.message.usage.cost.total).toBeCloseTo(expectedCost, 12);
			expect(replayDone.message.usage.cacheRead).toBe(0);
			expect(replayDone.message.usage.cacheWrite).toBe(0);
			expect(replayDone.message.usage.input).toBeLessThan(500);
			expect(replayDone.message.usage.totalTokens).toBeLessThan(500);
		},
	);

	it("waits for delayed turn-ended usage before emitting a native toolUse turn", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({ update: { type: "text-delta", text: "I am checking files." } });
				emitCompletedSdkToolCall(opts.onDelta, {
					callId: "c1",
					name: "read",
					args: { path: "README.md" },
					value: { content: "# pi-cursor-sdk" },
				});
				setTimeout(() => {
					opts.onDelta({
						update: {
							type: "turn-ended",
							usage: { inputTokens: 25_432, outputTokens: 612, cacheReadTokens: 24_000, cacheWriteTokens: 123 },
						},
					});
				}, 100);
				return asMockCursorRun({ id: "run-1", agentId: "agent-1", status: "running", wait: run.wait });
			});
		mockCreatedAgent({ send: mockSend });

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(run.wait).toHaveBeenCalledTimes(1);
		const firstDone = getDoneEvent(firstEvents);
		const firstText = collectTextDeltas(firstEvents);
		const toolCall = firstDone.message.content.find(isToolCallBlock);

		expect(firstText).toBe("I am checking files.");
		expect(firstDone.reason).toBe("toolUse");
		expect(firstDone.message.stopReason).toBe("toolUse");
		expect(firstDone.message.content.map((block) => block.type)).toEqual(["text", "toolCall"]);
		expect(firstDone.message.content[0]).toEqual({ type: "text", text: "I am checking files." });
		expect(firstDone.message.usage).toMatchObject({
			input: 25_432 - 24_000 - 123,
			output: 612,
			cacheRead: 24_000,
			cacheWrite: 123,
			totalTokens: 25_432 + 612,
		});
		const requiredToolCall = required(toolCall);
		expect(requiredToolCall.name).toBe("read");
		expect(hasEventType(firstEvents, "toolcall_delta")).toBe(true);

		const readTool = required(registeredTools.find((tool) => tool.name === "read"));
		const toolResult = await readTool.execute(
			requiredToolCall.id,
			requiredToolCall.arguments,
			undefined,
			undefined,
			createExtensionTestContext(),
		);
		expect(toolResult).toEqual({
			content: [{ type: "text", text: "# pi-cursor-sdk" }],
			details: undefined,
			terminate: false,
		});

		run.settle({
			id: "run-1",
			status: "finished",
			result: "Final answer only.",
			usage: { inputTokens: 500, outputTokens: 50, cacheReadTokens: 400, cacheWriteTokens: 10, totalTokens: 960 },
		});

		const replayContext = makeContext();
		replayContext.messages = [
			...replayContext.messages,
			firstDone.message,
			toolResultMessage(requiredToolCall, toolResult, 2),
		];

		const replayEvents = await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
		const replayText = collectTextDeltas(replayEvents);
		const replayDone = getDoneEvent(replayEvents);

		expect(mockedCreate).toHaveBeenCalledTimes(1);
		expect(replayText).toBe("Final answer only.");
		expect(replayDone.reason).toBe("stop");
		expect(replayDone.message.usage.input).not.toBe(25_432);
		expect(replayDone.message.usage.input).not.toBe(500);
		expect(replayDone.message.usage.cacheRead).toBe(0);
		expect(replayDone.message.content).toEqual([{ type: "text", text: "Final answer only." }]);
	});

	it.each(["step ID", "matched start", "shared object without start"] as const)(
		"attributes model usage across tool completions using %s",
		async (identity) => {
			process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
			const registeredTools: RegisteredTool[] = [];
			await registerNativeToolDisplayForTest(registeredTools);

			const run = deferredRunWait();
			const mockSend = vi
				.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler; onStep: CursorStepHandler }) => Promise<Run>>()
				.mockImplementation(async (_msg, opts) => {
					opts.onDelta({ update: { type: "text-delta", text: "I am checking files." } });
					const toolCall = {
						name: "read",
						args: { path: "README.md" },
						result: { status: "success", value: { content: "# pi-cursor-sdk" } },
					};
					if (identity === "matched start") {
						opts.onDelta({
							update: {
								type: "tool-call-started",
								callId: "c1",
								modelCallId: "model-call-1",
								toolCall: { name: toolCall.name, args: toolCall.args },
							},
						});
					}
					opts.onStep({
						step: { type: "toolCall", ...(identity === "step ID" ? { id: "c1" } : {}), message: toolCall },
					});
					const deltaToolCall = identity === "shared object without start" ? toolCall : structuredClone(toolCall);
					opts.onDelta({
						update: { type: "tool-call-completed", callId: "c1", modelCallId: "model-call-1", toolCall: deltaToolCall },
					});
					// Captured SDK 1.4.2 order: the request completes after its tool call; turn-ended arrives only when the run ends.
					opts.onDelta({
						update: {
							type: "model-call-completed",
							modelCallId: "model-call-1",
							usage: {
								inputTokens: 19_715,
								outputTokens: 60,
								cacheReadTokens: 17_319,
								cacheWriteTokens: 0,
								reasoningTokens: 21,
							},
						},
					});
					return asMockCursorRun({ id: "run-1", agentId: "agent-1", status: "running", wait: run.wait });
				});
			mockCreatedAgent({ send: mockSend });

			const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			const firstDone = getDoneEvent(firstEvents);

			expect(firstDone.reason).toBe("toolUse");
			expect(firstDone.message.usage).toMatchObject({
				input: 19_715 - 17_319,
				output: 60,
				cacheRead: 17_319,
				cacheWrite: 0,
				totalTokens: 19_715 + 60,
			});

			const requiredToolCall = required(firstDone.message.content.find(isToolCallBlock));
			const readTool = required(registeredTools.find((tool) => tool.name === "read"));
			const toolResult = await readTool.execute(
				requiredToolCall.id,
				requiredToolCall.arguments,
				undefined,
				undefined,
				createExtensionTestContext(),
			);
			run.settle({ id: "run-1", status: "finished", result: "Done." });
			const replayContext = makeContext();
			replayContext.messages = [
				...replayContext.messages,
				firstDone.message,
				toolResultMessage(requiredToolCall, toolResult, 2),
			];
			const replayDone = getDoneEvent(
				await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" })),
			);
			expect(replayDone.reason).toBe("stop");
		},
	);

	it.each([false, true])(
		"prices each call in a native replay batch at its own tier (aggregate first: %s)",
		async (aggregateFirst) => {
			process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
			await registerNativeToolDisplayForTest([]);
			const model = {
				...makeModel(),
				cost: {
					input: 1,
					output: 1,
					cacheRead: 1,
					cacheWrite: 1,
					tiers: [{ inputTokensAbove: 25, input: 10, output: 10, cacheRead: 10, cacheWrite: 10 }],
				},
			};
			const send = vi
				.fn<(_message: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
				.mockImplementation(async (_message, { onDelta }) => {
					for (const inputTokens of [10, 20]) {
						const id = `call-${inputTokens}`;
						emitCompletedSdkToolCall(onDelta, {
							callId: id,
							modelCallId: id,
							name: "read",
							args: { path: `${id}.md` },
							value: { content: id },
						});
						onDelta({
							update: {
								type: "model-call-completed",
								modelCallId: id,
								usage: {
									inputTokens,
									outputTokens: 1,
									cacheReadTokens: 0,
									cacheWriteTokens: 0,
								},
							},
						});
					}
					if (aggregateFirst) {
						onDelta({
							update: {
								type: "turn-ended",
								usage: {
									inputTokens: 35,
									outputTokens: 3,
									cacheReadTokens: 0,
									cacheWriteTokens: 0,
								},
							},
						});
					}
					return asMockCursorRun({
						id: "run-model-call-batch",
						agentId: "agent-1",
						status: "running",
						wait: async () => ({ id: "run-model-call-batch", status: "finished", result: "" }),
					});
				});
			mockCreatedAgent({ send });

			try {
				const done = getDoneEvent(await collectEvents(streamCursor(model, makeContext(), { apiKey: "test-key" })));
				expect(done.reason).toBe("toolUse");
				expect(done.message.content.filter(isToolCallBlock)).toHaveLength(2);
				expect(done.message.usage.totalTokens).toBe(21);
				expect(done.message.usage.cost.total).toBeCloseTo((aggregateFirst ? 38 : 32) / 1_000_000, 12);
			} finally {
				await cursorProviderTestUtils.releaseAllPendingCursorLiveRunsForTests();
			}
		},
	);

	it.each(["within", "before"] as const)(
		"keeps cache splits when a trace falls %s the second model call's tools",
		async (position) => {
			const run = cursorLiveRuns.start({ id: "mixed-calls", agent: asMockSdkAgent(), promptInputTokens: 0 });
			const queueTool = (id: string, modelCallId: string) =>
				cursorLiveRuns.queueEvent(run, {
					type: "tool",
					tool: {
						id,
						modelCall: { id: modelCallId },
						toolName: "read",
						args: { path: `${id}.md` },
						result: { content: [{ type: "text", text: id }] },
						isError: false,
					},
				});
			try {
				queueTool("A", "call1");
				if (position === "within") {
					queueTool("B1", "call2");
				}
				cursorLiveRuns.queueEvent(run, { type: "thinking-delta", text: "progress" });
				cursorLiveRuns.queueEvent(run, { type: "thinking-completed" });
				if (position === "before") {
					queueTool("B1", "call2");
				}
				queueTool("B2", "call2");
				cursorLiveRuns.recordSdkModelCallCompleted(run, "call1", {
					inputTokens: 1_000,
					outputTokens: 10,
					cacheReadTokens: 900,
					cacheWriteTokens: 0,
				});
				cursorLiveRuns.recordSdkModelCallCompleted(run, "call2", {
					inputTokens: 2_000,
					outputTokens: 20,
					cacheReadTokens: 1_800,
					cacheWriteTokens: 0,
				});

				const batches = [];
				while (run.pendingEvents.length > 0) {
					const partial = makeAssistantMessage("");
					await drainCursorLiveRunTurn(
						createAssistantMessageEventStream(),
						partial,
						makeModel(),
						makeContext(),
						run,
						0,
					);
					batches.push({
						tools: partial.content.filter(isToolCallBlock).map((tool) => tool.id),
						trace: partial.content.flatMap((block) => (block.type === "thinking" ? [block.thinking] : [])),
						cacheRead: partial.usage.cacheRead,
					});
				}
				expect(batches).toEqual(
					position === "within"
						? [{ tools: ["A", "B1", "B2"], trace: ["progress"], cacheRead: 1_800 }]
						: [
								{ tools: ["A"], trace: [], cacheRead: 900 },
								{ tools: ["B1", "B2"], trace: ["progress"], cacheRead: 1_800 },
							],
				);
			} finally {
				await cursorLiveRuns.release(run);
			}
		},
	);

	it("ignores late oversized SDK usage for replay occupancy but persists it once on the original origin", async () => {
		const root = mkdtempSync(join(tmpdir(), "cursor-late-usage-"));
		try {
			process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
			const registeredTools: RegisteredTool[] = [];
			await registerNativeToolDisplayForTest(registeredTools);
			const manager = SessionManager.create(root, join(root, "sessions"));
			manager.appendMessage({ role: "user", content: "Hello", timestamp: 1 });
			cursorSessionScopeTestUtils.set(root, manager.getSessionFile());
			const model = makeModel(),
				context = makeContext(),
				pi = createPiHarness();
			const ownership = captureProviderTestOwnership(model, context);
			pi.appendEntry.mockImplementation((type, data) => {
				manager.appendCustomEntry(type, data);
			});
			const ctx = { ...createExtensionTestContext({ cwd: root }), sessionManager: manager };
			ownership.usageRecorder = captureCursorUsageRecorder(pi, ctx);
			const usage = {
				inputTokens: 1_405_237,
				outputTokens: 9_680,
				cacheReadTokens: 1_297_860,
				cacheWriteTokens: 107_320,
				totalTokens: 2_820_097,
				reasoningTokens: 3_641,
			};
			let firstOnDelta: CursorDeltaHandler | undefined;
			const run = deferredRunWait();
			const mockSend = vi
				.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
				.mockImplementation(async (_msg, opts) => {
					firstOnDelta = opts.onDelta;
					emitCompletedSdkToolCall(opts.onDelta, {
						callId: "late-1",
						modelCallId: "model-call-1",
						name: "read",
						args: { path: "README.md" },
						value: { content: "# pi-cursor-sdk" },
					});
					return asMockCursorRun({ id: "run-late", agentId: "agent-1", status: "running", wait: run.wait });
				});
			mockCreatedAgent({ send: mockSend });
			const firstEventsPromise = collectEvents(streamOwnedCursor(model, context, { apiKey: "test-key" }, ownership));
			await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
			const capturedFirstOnDelta = required(firstOnDelta);
			const firstDone = getDoneEvent(await firstEventsPromise);
			expect(firstDone.reason).toBe("toolUse");
			expect(firstDone.message.usage.cacheRead).toBe(0);
			const toolCall = required(firstDone.message.content.find(isToolCallBlock));
			const readTool = required(registeredTools.find((tool) => tool.name === "read"));
			const toolResult = await readTool.execute(
				toolCall.id,
				toolCall.arguments,
				undefined,
				undefined,
				createExtensionTestContext(),
			);
			const replayContext = makeContext();
			replayContext.messages = [
				...replayContext.messages,
				firstDone.message,
				toolResultMessage(toolCall, toolResult, 2),
			];
			await vi.advanceTimersByTimeAsync(300);
			const secondEventsPromise = collectEvents(
				streamOwnedCursor(model, replayContext, { apiKey: "test-key" }, ownership),
			);
			setTimeout(() => {
				emitCompletedSdkToolCall(capturedFirstOnDelta, {
					callId: "second-1",
					modelCallId: "model-call-2",
					name: "read",
					args: { path: "package.json" },
					value: { content: '{"name":"pi-cursor-sdk"}' },
				});
				capturedFirstOnDelta({
					update: {
						type: "model-call-completed",
						modelCallId: "model-call-1",
						usage: { inputTokens: 25_432, outputTokens: 612, cacheReadTokens: 24_000, cacheWriteTokens: 123 },
					},
				});
				capturedFirstOnDelta({ update: { type: "turn-ended", usage } });
				capturedFirstOnDelta({
					update: {
						type: "turn-ended",
						usage: { inputTokens: 40_000, outputTokens: 800, cacheReadTokens: 39_000, cacheWriteTokens: 0 },
					},
				});
			}, 0);
			await vi.advanceTimersByTimeAsync(0);
			const secondDone = getDoneEvent(await secondEventsPromise);
			const secondToolCall = required(secondDone.message.content.find(isToolCallBlock));
			expect(secondDone.reason).toBe("toolUse");
			expect(secondDone.message.usage.input).toBeLessThan(model.contextWindow);
			expect(secondDone.message.usage.totalTokens).toBeLessThan(model.contextWindow);
			expect(secondDone.message.usage.cacheRead).toBe(0);
			expect(secondDone.message.usage.cacheWrite).toBe(0);
			const secondToolResult = await readTool.execute(
				secondToolCall.id,
				secondToolCall.arguments,
				undefined,
				undefined,
				createExtensionTestContext(),
			);
			run.settle({ id: "run-late", status: "finished", result: "Final answer." });
			replayContext.messages.push(secondDone.message, toolResultMessage(secondToolCall, secondToolResult, 3));
			expect(
				getDoneEvent(await collectEvents(streamOwnedCursor(model, replayContext, { apiKey: "test-key" }, ownership)))
					.reason,
			).toBe("stop");
			const reopened = SessionManager.open(required(manager.getSessionFile()));
			const view = readCursorUsageView(pi, { ...ctx, sessionManager: reopened });
			const start = required(view.records.find((record) => record.kind === "start"));
			const raw = view.records.filter((record) => record.kind === "raw");
			expect(start).toMatchObject({ data: { agentId: "agent-1" } });
			expect(raw).toHaveLength(2);
			expect(raw.filter((record) => record.reported.totalTokens === usage.totalTokens)).toMatchObject([
				{ turnId: start.turnId, origin: start.origin, reported: usage },
			]);
			expect(raw[1]).toMatchObject({
				turnId: start.turnId,
				origin: start.origin,
				reported: { inputTokens: 40_000, outputTokens: 800, cacheReadTokens: 39_000, cacheWriteTokens: 0 },
			});
			expect(start.origin).toMatchObject({
				sessionId: reopened.getSessionId(),
				sessionFile: reopened.getSessionFile(),
			});
			expect(view.records.filter((record) => record.kind === "run")).toMatchObject([
				{ turnId: start.turnId, origin: start.origin, runId: "run-late" },
			]);
			expect(view.records.filter((record) => record.kind === "terminal")).toMatchObject([
				{ turnId: start.turnId, origin: start.origin, status: "success" },
			]);
			const evidence = process.env["PI_CURSOR_TEST_EVIDENCE_DIR"];
			if (evidence !== undefined && evidence.length > 0) {
				writeRawTestEvidence(evidence, "late-raw.jsonl", readFileSync(required(reopened.getSessionFile())));
				writeRawTestEvidence(
					evidence,
					"late-raw.json",
					JSON.stringify({ records: view.records, nativeUsage: secondDone.message.usage }),
				);
				writeRawTestEvidence(
					evidence,
					"late-raw.journal",
					readFileSync(
						join(
							root,
							"sessions",
							required(readdirSync(join(root, "sessions")).find((name) => name.endsWith(".journal"))),
						),
					),
				);
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("keeps delayed usage for inactive-only replay and applies it to the emitted final turn", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		let firstOnDelta: CursorDeltaHandler | undefined;
		const run = deferredRunWait();
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				firstOnDelta = opts.onDelta;
				// Unlike emitCompletedSdkToolCall, this completion repeats its arguments.
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { name: "task", args: { description: "Inspect campaign pages" } },
						callId: "task-1",
					},
				});
				opts.onDelta({
					update: {
						type: "tool-call-completed",
						toolCall: {
							name: "task",
							args: { description: "Inspect campaign pages" },
							result: { status: "success", value: { summary: "done" } },
						},
						callId: "task-1",
					},
				});
				return asMockCursorRun({ id: "run-1", agentId: "agent-1", status: "running", wait: run.wait });
			});
		mockCreatedAgent({ send: mockSend });

		const context = makeContext();
		context.tools = [{ name: "read", description: "Read files", parameters: Type.Object({}) }];

		const eventsPromise = collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" }));
		await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
		await vi.advanceTimersByTimeAsync(200);
		required(firstOnDelta)({
			update: {
				type: "turn-ended",
				usage: { inputTokens: 31_000, outputTokens: 700, cacheReadTokens: 30_000, cacheWriteTokens: 0 },
			},
		});
		run.settle({ id: "run-1", status: "finished", result: "Task complete." });
		const events = await eventsPromise;
		const done = getDoneEvent(events);

		expect(hasEventType(events, "toolcall_start")).toBe(false);
		expect(collectThinkingDeltas(events)).toContain("Cursor subagent");
		expect(done.reason).toBe("stop");
		expect(done.message.usage).toMatchObject({
			input: 1_000,
			output: 700,
			cacheRead: 30_000,
			cacheWrite: 0,
			totalTokens: 31_700,
		});
	});

	it("preserves trailing model-call cache splits on post-tool stop turns", async () => {
		const model = { ...makeModel(), cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.5 } };
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		let onDelta!: CursorDeltaHandler;
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				onDelta = opts.onDelta;
				emitCompletedSdkToolCall(opts.onDelta, {
					callId: "c1",
					modelCallId: "model-call-1",
					name: "bash",
					args: { command: "git status" },
					value: { stdout: "clean\n", stderr: "", exitCode: 0 },
				});
				opts.onDelta({
					update: {
						type: "model-call-completed",
						modelCallId: "model-call-1",
						usage: { inputTokens: 105_419, outputTokens: 263, cacheReadTokens: 102_953, cacheWriteTokens: 0 },
					},
				});
				return asMockCursorRun({ id: "run-1", agentId: "agent-1", status: "running", wait: run.wait });
			});
		mockCreatedAgent({ send: mockSend });

		const firstDone = getDoneEvent(await collectEvents(streamCursor(model, makeContext(), { apiKey: "test-key" })));
		expect(firstDone.reason).toBe("toolUse");
		expect(firstDone.message.usage).toMatchObject({
			input: 2_466,
			output: 263,
			cacheRead: 102_953,
			cacheWrite: 0,
			totalTokens: 105_682,
		});

		const toolCall = required(firstDone.message.content.find(isToolCallBlock));
		const bashTool = required(registeredTools.find((tool) => tool.name === "bash"));
		const toolResult = await bashTool.execute(
			toolCall.id,
			toolCall.arguments,
			undefined,
			undefined,
			createExtensionTestContext(),
		);

		onDelta({ update: { type: "text-delta", text: "All checks passed." } });
		onDelta({
			update: {
				type: "model-call-completed",
				modelCallId: "model-call-2",
				usage: { inputTokens: 107_278, outputTokens: 748, cacheReadTokens: 104_779, cacheWriteTokens: 0 },
			},
		});
		onDelta({
			update: {
				type: "turn-ended",
				usage: { inputTokens: 212_697, outputTokens: 1_011, cacheReadTokens: 207_732, cacheWriteTokens: 0 },
			},
		});
		run.settle({ id: "run-1", status: "finished", result: "All checks passed." });

		const replayContext = makeContext();
		replayContext.messages = [...replayContext.messages, firstDone.message, toolResultMessage(toolCall, toolResult, 2)];
		const replayDone = getDoneEvent(await collectEvents(streamCursor(model, replayContext, { apiKey: "test-key" })));

		expect(replayDone.reason).toBe("stop");
		expect(replayDone.message.usage).toMatchObject({
			input: 2_499,
			output: 748,
			cacheRead: 104_779,
			cacheWrite: 0,
			totalTokens: 108_026,
		});
		const expectedTotalCost = (2_466 + 2_499 + (263 + 748) * 2 + (102_953 + 104_779) * 0.1) / 1_000_000;
		expect(firstDone.message.usage.cost.total + replayDone.message.usage.cost.total).toBeCloseTo(expectedTotalCost, 12);
	});

	it("preserves stop occupancy when both tool and final-answer model calls finish before Pi drains the tool turn", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				emitCompletedSdkToolCall(opts.onDelta, {
					callId: "c1",
					modelCallId: "model-call-1",
					name: "read",
					args: { path: "README.md" },
					value: { content: "# README" },
				});
				opts.onDelta({
					update: {
						type: "model-call-completed",
						modelCallId: "model-call-1",
						usage: { inputTokens: 40_000, outputTokens: 100, cacheReadTokens: 38_000, cacheWriteTokens: 0 },
					},
				});
				opts.onDelta({ update: { type: "text-delta", text: "Summary ready." } });
				opts.onDelta({
					update: {
						type: "model-call-completed",
						modelCallId: "model-call-2",
						usage: { inputTokens: 41_500, outputTokens: 200, cacheReadTokens: 39_900, cacheWriteTokens: 0 },
					},
				});
				opts.onDelta({
					update: {
						type: "turn-ended",
						usage: { inputTokens: 81_500, outputTokens: 300, cacheReadTokens: 77_900, cacheWriteTokens: 0 },
					},
				});
				return asMockCursorRun({
					id: "run-fast",
					agentId: "agent-1",
					status: "finished",
					wait: async () => ({ id: "run-fast", status: "finished", result: "Summary ready." }),
				});
			});
		mockCreatedAgent({ send: mockSend });

		const firstDone = getDoneEvent(
			await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" })),
		);
		expect(firstDone.reason).toBe("toolUse");
		expect(firstDone.message.usage).toMatchObject({
			input: 2_000,
			output: 100,
			cacheRead: 38_000,
			totalTokens: 40_100,
		});

		const toolCall = required(firstDone.message.content.find(isToolCallBlock));
		const readTool = required(registeredTools.find((tool) => tool.name === "read"));
		const toolResult = await readTool.execute(
			toolCall.id,
			toolCall.arguments,
			undefined,
			undefined,
			createExtensionTestContext(),
		);
		const replayContext = makeContext();
		replayContext.messages = [...replayContext.messages, firstDone.message, toolResultMessage(toolCall, toolResult, 2)];

		const replayDone = getDoneEvent(
			await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" })),
		);
		expect(replayDone.reason).toBe("stop");
		expect(replayDone.message.usage).toMatchObject({
			input: 1_600,
			output: 200,
			cacheRead: 39_900,
			totalTokens: 41_700,
		});
	});
});
