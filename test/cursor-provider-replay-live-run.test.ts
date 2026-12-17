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
import { streamCursor as streamOwnedCursor } from "../src/cursor-provider.js";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { SDKAgent } from "@cursor/sdk";
import { cursorLiveRuns, drainCursorLiveRunTurn } from "../src/cursor-provider-live-run-drain.js";
import type { CursorPiToolBridgeRun } from "../src/cursor-pi-tool-bridge.js";
import { makeAssistantMessage } from "./helpers/pi-harness.js";
import { captureCursorUsageRecorder, readCursorUsageView } from "../src/cursor-usage-ledger.js";
import { __testUtils as cursorProviderTestUtils } from "../src/cursor-provider.js";
import { __testUtils as sessionAgentTestUtils } from "../src/cursor-session-agent.js";
import { __testUtils as cursorSessionScopeTestUtils } from "../src/cursor-session-scope.js";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { writeRawTestEvidence } from "./helpers/raw-test-evidence.mjs";
import { join } from "node:path";

const GIT_STATUS_CALL = { name: "bash", args: { command: "git status" }, value: { stdout: "clean", stderr: "", exitCode: 0 } };

describe("streamCursor native replay live run", () => {
	beforeEach(resetCursorProviderTestState);
	installCursorProviderVirtualTime();

	it.each([false, true])("keeps replay occupancy bounded and charges usage once (late aggregate: %s)", async (lateAggregate) => {
		const model = { ...makeModel(), cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.5 } };
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		let onDelta!: CursorDeltaHandler;
		const mockSend = vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
			onDelta = opts.onDelta;
			opts.onDelta({ update: { type: "text-delta", text: "I am checking files." } });
			emitCompletedSdkToolCall(opts.onDelta, { callId: "c1", modelCallId: "model-call-1", name: "read", args: { path: "README.md" }, value: { content: "# pi-cursor-sdk" } });
			return asMockCursorRun({ id: "run-1", agentId: "agent-1", status: "running", wait: run.wait });
		});
		mockCreatedAgent({ send: mockSend });

		const firstEvents = await collectEvents(streamCursor(model, makeContext(), { apiKey: "test-key" }));
		const firstDone = getDoneEvent(firstEvents);
		const toolCall = firstDone.message.content.find(isToolCallBlock);
		expect(firstDone.reason).toBe("toolUse");

		const readTool = registeredTools.find((tool) => tool.name === "read");
		const toolResult = await readTool!.execute(toolCall!.id, toolCall!.arguments, undefined, undefined, createExtensionTestContext());

		const usage = { inputTokens: 500, outputTokens: 50, cacheReadTokens: 400, cacheWriteTokens: 10 };
		if (lateAggregate) onDelta({ update: { type: "turn-ended", usage } });
		run.settle({
			id: "run-1",
			status: "finished",
			result: "Final answer only.",
			usage: { ...usage, totalTokens: 960 },
		});

		const replayContext = makeContext();
		replayContext.messages = [...replayContext.messages, firstDone.message, toolResultMessage(toolCall!, toolResult, 2)];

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
	});

	it("waits for delayed turn-ended usage before emitting a native toolUse turn", async () => {
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		let firstOnDelta: CursorDeltaHandler | undefined;
		const mockSend = vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
			firstOnDelta = opts.onDelta;
			opts.onDelta({ update: { type: "text-delta", text: "I am checking files." } });
			emitCompletedSdkToolCall(opts.onDelta, { callId: "c1", name: "read", args: { path: "README.md" }, value: { content: "# pi-cursor-sdk" } });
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
		expect(toolCall!.name).toBe("read");
		expect(hasEventType(firstEvents, "toolcall_delta")).toBe(true);

		const readTool = registeredTools.find((tool) => tool.name === "read");
		const toolResult = await readTool!.execute(toolCall!.id, toolCall!.arguments, undefined, undefined, createExtensionTestContext());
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
		replayContext.messages = [...replayContext.messages, firstDone.message, toolResultMessage(toolCall!, toolResult, 2)];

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

	it.each(["step ID", "matched start", "shared object without start"] as const)("attributes model usage across tool completions using %s", async (identity) => {
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		const mockSend = vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler; onStep: CursorStepHandler }) => {
			opts.onDelta({ update: { type: "text-delta", text: "I am checking files." } });
			const toolCall = { name: "read", args: { path: "README.md" }, result: { status: "success", value: { content: "# pi-cursor-sdk" } } };
			if (identity === "matched start") {
				opts.onDelta({ update: { type: "tool-call-started", callId: "c1", modelCallId: "model-call-1", toolCall: { name: toolCall.name, args: toolCall.args } } });
			}
			opts.onStep({ step: { type: "toolCall", ...(identity === "step ID" ? { id: "c1" } : {}), message: toolCall } });
			const deltaToolCall = identity === "shared object without start" ? toolCall : structuredClone(toolCall);
			opts.onDelta({ update: { type: "tool-call-completed", callId: "c1", modelCallId: "model-call-1", toolCall: deltaToolCall } });
			// Captured SDK 1.4.2 order: the request completes after its tool call; turn-ended arrives only when the run ends.
			opts.onDelta({
				update: {
					type: "model-call-completed",
					modelCallId: "model-call-1",
					usage: { inputTokens: 19_715, outputTokens: 60, cacheReadTokens: 17_319, cacheWriteTokens: 0, reasoningTokens: 21 },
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

		const toolCall = firstDone.message.content.find(isToolCallBlock);
		const readTool = registeredTools.find((tool) => tool.name === "read");
		const toolResult = await readTool!.execute(toolCall!.id, toolCall!.arguments, undefined, undefined, createExtensionTestContext());
		run.settle({ id: "run-1", status: "finished", result: "Done." });
		const replayContext = makeContext();
		replayContext.messages = [...replayContext.messages, firstDone.message, toolResultMessage(toolCall!, toolResult, 2)];
		const replayDone = getDoneEvent(await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" })));
		expect(replayDone.reason).toBe("stop");
	});

	it.each([false, true])("prices each call in a native replay batch at its own tier (aggregate first: %s)", async (aggregateFirst) => {
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		await registerNativeToolDisplayForTest([]);
		const model = { ...makeModel(), cost: {
			input: 1, output: 1, cacheRead: 1, cacheWrite: 1,
			tiers: [{ inputTokensAbove: 25, input: 10, output: 10, cacheRead: 10, cacheWrite: 10 }],
		} };
		const send = vi.fn().mockImplementation(async (_message: unknown, { onDelta }: { onDelta: CursorDeltaHandler }) => {
			for (const inputTokens of [10, 20]) {
				const id = `call-${inputTokens}`;
				emitCompletedSdkToolCall(onDelta, {
					callId: id, modelCallId: id, name: "read", args: { path: `${id}.md` }, value: { content: id },
				});
				onDelta({ update: { type: "model-call-completed", modelCallId: id, usage: {
					inputTokens, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0,
				} } });
			}
			if (aggregateFirst) onDelta({ update: { type: "turn-ended", usage: {
				inputTokens: 35, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0,
			} } });
			return asMockCursorRun({
				id: "run-model-call-batch", agentId: "agent-1", status: "running",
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
	});

	it.each(["within", "before"] as const)("keeps cache splits when a trace falls %s the second model call's tools", async (position) => {
		const run = cursorLiveRuns.start({ id: "mixed-calls", agent: {} as SDKAgent, promptInputTokens: 0 });
		const queueTool = (id: string, modelCallId: string) => cursorLiveRuns.queueEvent(run, {
			type: "tool",
			tool: {
				id, modelCall: { id: modelCallId }, toolName: "read", args: { path: `${id}.md` },
				result: { content: [{ type: "text", text: id }] }, isError: false,
			},
		});
		try {
			queueTool("A", "call1");
			if (position === "within") queueTool("B1", "call2");
			cursorLiveRuns.queueEvent(run, { type: "thinking-delta", text: "progress" });
			cursorLiveRuns.queueEvent(run, { type: "thinking-completed" });
			if (position === "before") queueTool("B1", "call2");
			queueTool("B2", "call2");
			cursorLiveRuns.recordSdkModelCallCompleted(run, "call1", { inputTokens: 1_000, outputTokens: 10, cacheReadTokens: 900, cacheWriteTokens: 0 });
			cursorLiveRuns.recordSdkModelCallCompleted(run, "call2", { inputTokens: 2_000, outputTokens: 20, cacheReadTokens: 1_800, cacheWriteTokens: 0 });

			const batches = [];
			while (run.pendingEvents.length) {
				const partial = makeAssistantMessage("");
				await drainCursorLiveRunTurn(createAssistantMessageEventStream(), partial, makeModel(), makeContext(), run, 0);
				batches.push({
					tools: partial.content.filter(isToolCallBlock).map((tool) => tool.id),
					trace: partial.content.flatMap((block) => block.type === "thinking" ? [block.thinking] : []),
					cacheRead: partial.usage.cacheRead,
				});
			}
			expect(batches).toEqual(position === "within" ? [
				{ tools: ["A", "B1", "B2"], trace: ["progress"], cacheRead: 1_800 },
			] : [
				{ tools: ["A"], trace: [], cacheRead: 900 },
				{ tools: ["B1", "B2"], trace: ["progress"], cacheRead: 1_800 },
			]);
		} finally {
			await cursorLiveRuns.release(run);
		}
	});

	it("ignores late oversized SDK usage for replay occupancy but persists it once on the original origin", async () => {
		const root = mkdtempSync(join(tmpdir(), "cursor-late-usage-"));
		try {
			process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
			const registeredTools: RegisteredTool[] = [];
			await registerNativeToolDisplayForTest(registeredTools);
			const manager = SessionManager.create(root, join(root, "sessions"));
			manager.appendMessage({ role: "user", content: "Hello", timestamp: 1 });
			cursorSessionScopeTestUtils.set(root, manager.getSessionFile());
			const model = makeModel(), context = makeContext(), pi = createPiHarness();
			const ownership = captureProviderTestOwnership(model, context);
			pi.appendEntry.mockImplementation((type, data) => { manager.appendCustomEntry(type, data); });
			const ctx = { ...createExtensionTestContext({ cwd: root }), sessionManager: manager };
			ownership.usageRecorder = captureCursorUsageRecorder(pi, ctx);
			const usage = { inputTokens: 1_405_237, outputTokens: 9_680, cacheReadTokens: 1_297_860,
				cacheWriteTokens: 107_320, totalTokens: 2_820_097, reasoningTokens: 3_641 };
			let firstOnDelta: CursorDeltaHandler | undefined;
			const run = deferredRunWait();
			const mockSend = vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
				firstOnDelta = opts.onDelta;
				emitCompletedSdkToolCall(opts.onDelta, { callId: "late-1", modelCallId: "model-call-1", name: "read", args: { path: "README.md" }, value: { content: "# pi-cursor-sdk" } });
				return asMockCursorRun({ id: "run-late", agentId: "agent-1", status: "running", wait: run.wait });
			});
			mockCreatedAgent({ send: mockSend });
			const firstEventsPromise = collectEvents(streamOwnedCursor(model, context, { apiKey: "test-key" }, ownership));
			while (!firstOnDelta) await vi.advanceTimersByTimeAsync(0);
			const firstDone = getDoneEvent(await firstEventsPromise);
			expect(firstDone.reason).toBe("toolUse");
			expect(firstDone.message.usage.cacheRead).toBe(0);
			const toolCall = firstDone.message.content.find(isToolCallBlock);
			const readTool = registeredTools.find((tool) => tool.name === "read");
			const toolResult = await readTool!.execute(toolCall!.id, toolCall!.arguments, undefined, undefined, createExtensionTestContext());
			const replayContext = makeContext();
			replayContext.messages = [...replayContext.messages, firstDone.message, toolResultMessage(toolCall!, toolResult, 2)];
			await vi.advanceTimersByTimeAsync(300);
			const secondEventsPromise = collectEvents(streamOwnedCursor(model, replayContext, { apiKey: "test-key" }, ownership));
			setTimeout(() => {
				emitCompletedSdkToolCall(firstOnDelta!, { callId: "second-1", modelCallId: "model-call-2", name: "read", args: { path: "package.json" }, value: { content: "{\"name\":\"pi-cursor-sdk\"}" } });
				firstOnDelta?.({ update: { type: "model-call-completed", modelCallId: "model-call-1",
					usage: { inputTokens: 25_432, outputTokens: 612, cacheReadTokens: 24_000, cacheWriteTokens: 123 } } });
				firstOnDelta?.({ update: { type: "turn-ended", usage } });
				firstOnDelta?.({ update: { type: "turn-ended",
					usage: { inputTokens: 40_000, outputTokens: 800, cacheReadTokens: 39_000, cacheWriteTokens: 0 } } });
			}, 0);
			await vi.advanceTimersByTimeAsync(0);
			const secondDone = getDoneEvent(await secondEventsPromise);
			const secondToolCall = secondDone.message.content.find(isToolCallBlock);
			expect(secondDone.reason).toBe("toolUse");
			expect(secondDone.message.usage.input).toBeLessThan(model.contextWindow);
			expect(secondDone.message.usage.totalTokens).toBeLessThan(model.contextWindow);
			expect(secondDone.message.usage.cacheRead).toBe(0);
			expect(secondDone.message.usage.cacheWrite).toBe(0);
			const secondToolResult = await readTool!.execute(secondToolCall!.id, secondToolCall!.arguments, undefined, undefined, createExtensionTestContext());
			run.settle({ id: "run-late", status: "finished", result: "Final answer." });
			replayContext.messages.push(secondDone.message, toolResultMessage(secondToolCall!, secondToolResult, 3));
			expect(getDoneEvent(await collectEvents(streamOwnedCursor(model, replayContext, { apiKey: "test-key" }, ownership))).reason).toBe("stop");
			const reopened = SessionManager.open(manager.getSessionFile()!);
			const view = readCursorUsageView(pi, { ...ctx, sessionManager: reopened });
			const start = view.records.find(record => record.kind === "start")!;
			const raw = view.records.filter(record => record.kind === "raw");
			expect(start).toMatchObject({ data: { agentId: "agent-1" } });
			expect(raw).toHaveLength(2);
			expect(raw.filter(record => record.reported.totalTokens === usage.totalTokens)).toMatchObject([
				{ turnId: start.turnId, origin: start.origin, reported: usage },
			]);
			expect(raw[1]).toMatchObject({ turnId: start.turnId, origin: start.origin,
				reported: { inputTokens: 40_000, outputTokens: 800, cacheReadTokens: 39_000, cacheWriteTokens: 0 } });
			expect(start.origin).toMatchObject({ sessionId: reopened.getSessionId(), sessionFile: reopened.getSessionFile() });
			expect(view.records.filter(record => record.kind === "run")).toMatchObject([{ turnId: start.turnId, origin: start.origin, runId: "run-late" }]);
			expect(view.records.filter(record => record.kind === "terminal")).toMatchObject([{ turnId: start.turnId, origin: start.origin, status: "success" }]);
			const evidence = process.env.PI_CURSOR_TEST_EVIDENCE_DIR;
			if (evidence) {
				writeRawTestEvidence(evidence, "late-raw.jsonl", readFileSync(reopened.getSessionFile()!));
				writeRawTestEvidence(evidence, "late-raw.json", JSON.stringify({ records: view.records, nativeUsage: secondDone.message.usage }));
				writeRawTestEvidence(evidence, "late-raw.journal", readFileSync(join(root, "sessions", readdirSync(join(root, "sessions")).find(name => name.endsWith(".journal"))!)));
			}
		} finally { rmSync(root, { recursive: true, force: true }); }
	});

	it("keeps delayed usage for inactive-only replay and applies it to the emitted final turn", async () => {
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		let firstOnDelta: CursorDeltaHandler | undefined;
		const run = deferredRunWait();
		const mockSend = vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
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
		while (!firstOnDelta) await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(200);
		firstOnDelta?.({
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
		expect(done.message.usage).toMatchObject({ input: 1_000, output: 700, cacheRead: 30_000, cacheWrite: 0, totalTokens: 31_700 });
	});

	it("does not replay queued live-run tools that became inactive after the run started", async () => {
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		let firstOnDelta: CursorDeltaHandler | undefined;
		const run = deferredRunWait();
		const mockSend = vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
			firstOnDelta = opts.onDelta;
			emitCompletedSdkToolCall(opts.onDelta, { callId: "read-1", name: "read", args: { path: "README.md" }, value: { content: "# Project" } });
			return asMockCursorRun({ id: "run-1", agentId: "agent-1", status: "running", wait: run.wait });
		});
		mockCreatedAgent({ send: mockSend });

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const firstDone = getDoneEvent(firstEvents);
		const readCall = firstDone.message.content.find(isToolCallBlock);
		const readTool = registeredTools.find((tool) => tool.name === "read");
		const readResult = await readTool!.execute(readCall!.id, readCall!.arguments, undefined, undefined, createExtensionTestContext());

		emitCompletedSdkToolCall(firstOnDelta!, {
			callId: "grep-1", name: "grep", args: { pattern: "metric-link", path: "src/app/globals.css" }, value: { matches: ["src/app/globals.css"] },
		});
		run.settle({ id: "run-1", status: "finished", result: "Done." });

		const replayContext = makeContext();
		replayContext.tools = [{ name: "read", description: "Read files", parameters: Type.Object({}) }];
		replayContext.messages = [...replayContext.messages, firstDone.message, toolResultMessage(readCall!, readResult, 2)];

		const replayEvents = await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));

		expect(hasEventType(replayEvents, "toolcall_start")).toBe(false);
		expect(collectThinkingDeltas(replayEvents)).toContain("grep");
	});

	it("replaces an active live run when a steering user message follows tool results", async () => {
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		let sendCallCount = 0;
		let firstOnDelta: CursorDeltaHandler | undefined;
		const mockSend = vi.fn().mockImplementation(async (message: { text?: string }, opts: { onDelta: CursorDeltaHandler }) => {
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
				wait: vi.fn().mockResolvedValue({ id: "run-2", status: "finished", result: message.text ?? "" }),
			});
		});
		mockCreatedAgent({ send: mockSend });

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const firstDone = getDoneEvent(firstEvents);
		const toolCall = firstDone.message.content.find(isToolCallBlock);
		expect(toolCall?.name).toBe("bash");
		expect(firstDone.reason).toBe("toolUse");

		const bashTool = registeredTools.find((tool) => tool.name === "bash");
		const toolResult = await bashTool!.execute(toolCall!.id, toolCall!.arguments, undefined, undefined, createExtensionTestContext());

		const steerContext = makeContext();
		steerContext.messages = [
			...steerContext.messages,
			firstDone.message,
			toolResultMessage(toolCall!, toolResult, 2),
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

		const steerPrompt = mockSend.mock.calls[1]?.[0] as { text?: string };
		expect(steerPrompt.text).toContain("User: and push");
		expect(collectTextDeltas(steerEvents)).not.toContain("Old run text that should not leak.");
		const steerDone = getDoneEvent(steerEvents);
		expect(steerDone.reason).toBe("stop");
	});

	it("does not let idle disposal release an active run while pre-send drain owns it", async () => {
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		cursorProviderTestUtils.setCursorNativeReplayIdleDisposeMs(10);
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		const cancelRun = vi.fn().mockResolvedValue(undefined);
		let firstOnDelta: CursorDeltaHandler | undefined;
		const mockSend = vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
			firstOnDelta = opts.onDelta;
			emitCompletedSdkToolCall(opts.onDelta, { callId: "c1", ...GIT_STATUS_CALL });
			return asMockCursorRun({ id: "run-1", agentId: "agent-1", status: "running", wait: run.wait, cancel: cancelRun });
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
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		const cancelRun = vi.fn().mockResolvedValue(undefined);
		let sendCallCount = 0;
		let firstOnDelta: CursorDeltaHandler | undefined;
		const mockSend = vi.fn().mockImplementation(async (_message: { text?: string }, opts: { onDelta: CursorDeltaHandler }) => {
			sendCallCount += 1;
			if (sendCallCount === 1) {
				firstOnDelta = opts.onDelta;
				emitCompletedSdkToolCall(opts.onDelta, { callId: "c1", ...GIT_STATUS_CALL });
				return asMockCursorRun({ id: "run-1", agentId: "agent-1", status: "running", wait: run.wait, cancel: cancelRun });
			}

			return asMockCursorRun({
				id: "run-2",
				agentId: "agent-2",
				status: "finished",
				wait: vi.fn().mockResolvedValue({ id: "run-2", status: "finished", result: "Fresh chained answer." }),
			});
		});
		mockCreatedAgent({ send: mockSend });

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const firstDone = getDoneEvent(firstEvents);
		const firstToolCall = firstDone.message.content.find(isToolCallBlock);
		const bashTool = registeredTools.find((tool) => tool.name === "bash");
		const firstToolResult = await bashTool!.execute(firstToolCall!.id, firstToolCall!.arguments, undefined, undefined, createExtensionTestContext());

		const steerContext = makeContext();
		steerContext.messages = [
			...steerContext.messages,
			firstDone.message,
			toolResultMessage(firstToolCall!, firstToolResult, 2),
			{ role: "user", content: "and push after the first tool", timestamp: 3 },
		];

		const steerEventsPromise = collectEvents(streamCursor(makeModel(), steerContext, { apiKey: "test-key" }));
		await Promise.resolve();
		firstOnDelta?.({ update: { type: "text-delta", text: "Old run text that should not leak." } });
		emitCompletedSdkToolCall(firstOnDelta!, {
			callId: "c2", name: "bash", args: { command: "git log -1" }, value: { stdout: "commit abc", stderr: "", exitCode: 0 },
		});
		const steerEvents = await steerEventsPromise;

		expect(cancelRun).toHaveBeenCalledTimes(1);
		expect(mockSend).toHaveBeenCalledTimes(2);
		const freshPrompt = mockSend.mock.calls[1]?.[0] as { text?: string };
		expect(freshPrompt.text).toContain("and push after the first tool");
		expect(collectTextDeltas(steerEvents)).toBe("Fresh chained answer.");
		expect(collectTextDeltas(steerEvents)).not.toContain("Old run text");
		expect(getEventsOfType(steerEvents, "toolcall_start")).toHaveLength(0);
		expect(getDoneEvent(steerEvents).reason).toBe("stop");
	});

	it("sends user input after tool results instead of surfacing the error of a run that failed meanwhile", async () => {
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		const cancelRun = vi.fn().mockResolvedValue(undefined);
		let sendCallCount = 0;
		const mockSend = vi.fn().mockImplementation(async (_message: { text?: string }, opts: { onDelta: CursorDeltaHandler }) => {
			sendCallCount += 1;
			if (sendCallCount === 1) {
				emitCompletedSdkToolCall(opts.onDelta, { callId: "c1", ...GIT_STATUS_CALL });
				return asMockCursorRun({ id: "run-1", agentId: "agent-1", status: "running", wait: run.wait, cancel: cancelRun });
			}

			return asMockCursorRun({
				id: "run-2",
				agentId: "agent-2",
				status: "finished",
				wait: vi.fn().mockResolvedValue({ id: "run-2", status: "finished", result: "Fresh answer." }),
			});
		});
		mockCreatedAgent({ send: mockSend });

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const firstDone = getDoneEvent(firstEvents);
		const firstToolCall = firstDone.message.content.find(isToolCallBlock);
		expect(firstDone.reason).toBe("toolUse");
		const bashTool = registeredTools.find((tool) => tool.name === "bash");
		const firstToolResult = await bashTool!.execute(firstToolCall!.id, firstToolCall!.arguments, undefined, undefined, createExtensionTestContext());
		// The SDK run fails while Pi holds its tool result: the run stays open with nothing queued.
		run.settle({ id: "run-1", status: "error", error: { message: "OLD_RUN_FAILURE" } });

		const nextContext = makeContext();
		nextContext.messages = [
			...nextContext.messages,
			firstDone.message,
			toolResultMessage(firstToolCall!, firstToolResult, 2),
			{ role: "user", content: "try the other branch", timestamp: 3 },
		];
		const nextEvents = await collectEvents(streamCursor(makeModel(), nextContext, { apiKey: "test-key" }));

		expect(hasEventType(nextEvents, "error")).toBe(false);
		expect(JSON.stringify(nextEvents)).not.toContain("OLD_RUN_FAILURE");
		// Released as failed, not running: the agent is abandoned without cancelling the settled run.
		expect(cancelRun).not.toHaveBeenCalled();
		expect(mockedCreate).toHaveBeenCalledTimes(2);
		expect(mockSend).toHaveBeenCalledTimes(2);
		expect((mockSend.mock.calls[1]?.[0] as { text?: string }).text).toContain("User: try the other branch");
		expect(collectTextDeltas(nextEvents)).toBe("Fresh answer.");
		expect(getDoneEvent(nextEvents).reason).toBe("stop");
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
	});

	it("awaits pooled-agent idle before compaction-style follow-up send", async () => {
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		let sendCallCount = 0;
		const run = deferredRunWait();
		const mockSend = vi.fn().mockImplementation(async (_message: { text?: string }, opts: { onDelta: CursorDeltaHandler }) => {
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
				wait: vi.fn().mockResolvedValue({ id: "run-2", status: "finished", result: "Follow-up answer." }),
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
		const followUpContext = makeContext();
		followUpContext.messages = [
			...followUpContext.messages,
			firstDone.message,
			toolResultMessage(toolCall!, { content: [{ type: "text", text: "clean" }] }, 2),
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
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const controller = new AbortController();
		const mockDispose = vi.fn().mockResolvedValue(undefined);
		const cancelRun = vi.fn().mockResolvedValue(undefined);
		const run = deferredRunWait();
		const mockSend = vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
			emitCompletedSdkToolCall(opts.onDelta, { callId: "c1", ...GIT_STATUS_CALL });
			return asMockCursorRun({ id: "run-1", agentId: "agent-1", status: "running", wait: run.wait, cancel: cancelRun });
		});
		mockCreatedAgent({ send: mockSend, [Symbol.asyncDispose]: mockDispose });

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(getDoneEvent(firstEvents).reason).toBe("toolUse");
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(1);

		const scopedEventsPromise = collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key", signal: controller.signal }));
		await Promise.resolve();
		controller.abort();
		const scopedEvents = await scopedEventsPromise;

		expect(getErrorEvent(scopedEvents).reason).toBe("aborted");
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
		expect(cancelRun).toHaveBeenCalledTimes(1);
		expect(mockDispose).toHaveBeenCalledTimes(1);
	});

	it("preserves trailing model-call cache splits on post-tool stop turns", async () => {
		const model = { ...makeModel(), cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.5 } };
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		let onDelta!: CursorDeltaHandler;
		const mockSend = vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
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

		const toolCall = firstDone.message.content.find(isToolCallBlock)!;
		const bashTool = registeredTools.find((tool) => tool.name === "bash")!;
		const toolResult = await bashTool.execute(toolCall.id, toolCall.arguments, undefined, undefined, createExtensionTestContext());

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
		const expectedTotalCost =
			((2_466 + 2_499) * 1 + (263 + 748) * 2 + (102_953 + 104_779) * 0.1) / 1_000_000;
		expect(firstDone.message.usage.cost.total + replayDone.message.usage.cost.total).toBeCloseTo(expectedTotalCost, 12);
	});

	it.each([false, true])("streams shell progress and waits past the usage deadline for the last call's sibling (mixed batch: %s)", async (mixedBatch) => {
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		let siblingFinished = false;
		const mockSend = vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
			if (mixedBatch) {
				emitCompletedSdkToolCall(opts.onDelta, {
					callId: "earlier", modelCallId: "model-call-earlier", name: "read", args: { path: "first.md" }, value: { content: "# First" },
				});
				opts.onDelta({ update: {
					type: "model-call-completed", modelCallId: "model-call-earlier",
					usage: { inputTokens: 10_000, outputTokens: 50, cacheReadTokens: 9_000, cacheWriteTokens: 0 },
				} });
			}
			opts.onDelta({
				update: {
					type: "tool-call-started",
					callId: "c1",
					modelCallId: "model-call-parallel",
					toolCall: { name: "read", args: { path: "size.md" } },
				},
			});
			opts.onDelta({
				update: {
					type: "tool-call-started",
					callId: "c2",
					modelCallId: "model-call-parallel",
					toolCall: { name: "bash", args: { command: "az keyvault show" } },
				},
			});
			opts.onDelta({
				update: {
					type: "tool-call-completed",
					callId: "c1",
					modelCallId: "model-call-parallel",
					toolCall: { name: "read", args: { path: "size.md" }, result: { status: "success", value: { content: "# Size" } } },
				},
			});
			setTimeout(() => {
				opts.onDelta({
					update: {
						type: "shell-output-delta",
						event: { case: "stdout", value: { data: "{\"softDelete\":true}\n" } },
					},
				});
			}, 300);
			setTimeout(() => {
				siblingFinished = true;
				opts.onDelta({
					update: {
						type: "tool-call-completed",
						callId: "c2",
						modelCallId: "model-call-parallel",
						toolCall: {
							name: "bash",
							args: { command: "az keyvault show" },
							result: { status: "success", value: { stdout: "{\"softDelete\":true}\n", stderr: "", exitCode: 0 } },
						},
					},
				});
				opts.onDelta({
					update: {
						type: "model-call-completed",
						modelCallId: "model-call-parallel",
						usage: { inputTokens: 51_047, outputTokens: 612, cacheReadTokens: 47_234, cacheWriteTokens: 0 },
					},
				});
			}, 900);
			return asMockCursorRun({ id: "run-parallel", agentId: "agent-1", status: "running", wait: run.wait });
		});
		mockCreatedAgent({ send: mockSend });

		try {
			const streamed: Awaited<ReturnType<typeof collectEvents>> = [];
			const consumePromise = (async () => {
				for await (const event of streamCursor(makeModel(), makeContext(), { apiKey: "test-key" })) {
					streamed.push(event);
				}
			})();

			await vi.advanceTimersByTimeAsync(400);
			expect(hasEventType(streamed, "done")).toBe(false);
			expect(siblingFinished).toBe(false);
			expect(collectThinkingDeltas(streamed)).toContain("Cursor shell stdout: {\"softDelete\":true}");

			await vi.advanceTimersByTimeAsync(700);
			await consumePromise;
			const firstDone = getDoneEvent(streamed);

			expect(firstDone.reason).toBe("toolUse");
			expect(firstDone.message.content.filter(isToolCallBlock).map((block) => block.name)).toEqual(
				mixedBatch ? ["read", "read", "bash"] : ["read", "bash"],
			);
			expect(firstDone.message.usage).toMatchObject({
				input: 3_813,
				output: 612,
				cacheRead: 47_234,
				cacheWrite: 0,
				totalTokens: 51_659,
			});
		} finally {
			run.settle({ id: "run-parallel", status: "finished", result: "" });
			await cursorProviderTestUtils.releaseAllPendingCursorLiveRunsForTests();
		}
	});

	it("preserves stop occupancy when both tool and final-answer model calls finish before Pi drains the tool turn", async () => {
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const mockSend = vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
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

		const firstDone = getDoneEvent(await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" })));
		expect(firstDone.reason).toBe("toolUse");
		expect(firstDone.message.usage).toMatchObject({
			input: 2_000,
			output: 100,
			cacheRead: 38_000,
			totalTokens: 40_100,
		});

		const toolCall = firstDone.message.content.find(isToolCallBlock)!;
		const readTool = registeredTools.find((tool) => tool.name === "read")!;
		const toolResult = await readTool.execute(toolCall.id, toolCall.arguments, undefined, undefined, createExtensionTestContext());
		const replayContext = makeContext();
		replayContext.messages = [...replayContext.messages, firstDone.message, toolResultMessage(toolCall, toolResult, 2)];

		const replayDone = getDoneEvent(await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" })));
		expect(replayDone.reason).toBe("stop");
		expect(replayDone.message.usage).toMatchObject({
			input: 1_600,
			output: 200,
			cacheRead: 39_900,
			totalTokens: 41_700,
		});
	});

	it("releases a partial batch immediately if model-call-completed arrives before an orphaned started sibling finishes", async () => {
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		const mockSend = vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
			opts.onDelta({
				update: {
					type: "tool-call-started",
					callId: "c1",
					modelCallId: "model-orphan",
					toolCall: { name: "read", args: { path: "README.md" } },
				},
			});
			opts.onDelta({
				update: {
					type: "tool-call-started",
					callId: "c2-orphan",
					modelCallId: "model-orphan",
					toolCall: { name: "read", args: { path: "missing.md" } },
				},
			});
			opts.onDelta({
				update: {
					type: "tool-call-completed",
					callId: "c1",
					modelCallId: "model-orphan",
					toolCall: { name: "read", args: { path: "README.md" }, result: { status: "success", value: { content: "ok" } } },
				},
			});
			setTimeout(() => {
				opts.onDelta({
					update: {
						type: "model-call-completed",
						modelCallId: "model-orphan",
						usage: { inputTokens: 20_000, outputTokens: 50, cacheReadTokens: 18_500, cacheWriteTokens: 0 },
					},
				});
			}, 250);
			return asMockCursorRun({ id: "run-orphan", agentId: "agent-1", status: "running", wait: run.wait });
		});
		mockCreatedAgent({ send: mockSend });

		try {
			const firstEventsPromise = collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			await vi.advanceTimersByTimeAsync(260);
			const firstDone = getDoneEvent(await firstEventsPromise);

			expect(firstDone.reason).toBe("toolUse");
			expect(firstDone.message.content.filter(isToolCallBlock)).toHaveLength(1);
			expect(firstDone.message.usage.cacheRead).toBe(18_500);
		} finally {
			run.settle({ id: "run-orphan", status: "finished", result: "" });
			await cursorProviderTestUtils.releaseAllPendingCursorLiveRunsForTests();
		}
	});

	it("coalesces a sibling native tool and trace that first appear during the usage wait", async () => {
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		const mockSend = vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
			emitCompletedSdkToolCall(opts.onDelta, {
				callId: "c1",
				modelCallId: "model-late-sibling",
				name: "read",
				args: { path: "first.md" },
				value: { content: "# First" },
			});
			// Both 75 ms initial settle windows have elapsed at 150 ms; fire inside the 125 ms usage wait.
			setTimeout(() => {
				opts.onDelta({
					update: {
						type: "tool-call-started",
						callId: "c2",
						modelCallId: "model-late-sibling",
						toolCall: { name: "bash", args: { command: "echo second" } },
					},
				});
				opts.onDelta({
					update: {
						type: "shell-output-delta",
						event: { case: "stdout", value: { data: "second\n" } },
					},
				});
				opts.onDelta({
					update: {
						type: "tool-call-completed",
						callId: "c2",
						modelCallId: "model-late-sibling",
						toolCall: {
							name: "bash",
							args: { command: "echo second" },
							result: { status: "success", value: { stdout: "second\n", stderr: "", exitCode: 0 } },
						},
					},
				});
				opts.onDelta({
					update: {
						type: "model-call-completed",
						modelCallId: "model-late-sibling",
						usage: { inputTokens: 32_000, outputTokens: 90, cacheReadTokens: 30_500, cacheWriteTokens: 0 },
					},
				});
			}, 180);
			return asMockCursorRun({ id: "run-late-sibling", agentId: "agent-1", status: "running", wait: run.wait });
		});
		mockCreatedAgent({ send: mockSend });

		try {
			const eventsPromise = collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			await vi.advanceTimersByTimeAsync(250);
			const events = await eventsPromise;
			const done = getDoneEvent(events);

			expect(done.reason).toBe("toolUse");
			expect(done.message.content.filter(isToolCallBlock).map((block) => block.name)).toEqual(["read", "bash"]);
			expect(collectThinkingDeltas(events)).toContain("Cursor shell stdout: second");
			expect(done.message.usage).toMatchObject({
				input: 1_500,
				output: 90,
				cacheRead: 30_500,
				totalTokens: 32_090,
			});
		} finally {
			run.settle({ id: "run-late-sibling", status: "finished", result: "" });
			await cursorProviderTestUtils.releaseAllPendingCursorLiveRunsForTests();
		}
	});

	it("aborts instead of emitting a native toolUse turn when cancelled in the same tick that wakes sibling coalescing", async () => {
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const controller = new AbortController();
		const run = deferredRunWait();
		const cancelRun = vi.fn().mockResolvedValue(undefined);
		const mockSend = vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
			opts.onDelta({
				update: {
					type: "tool-call-started",
					callId: "c1",
					modelCallId: "model-abort-race",
					toolCall: { name: "read", args: { path: "a.md" } },
				},
			});
			opts.onDelta({
				update: {
					type: "tool-call-started",
					callId: "c2",
					modelCallId: "model-abort-race",
					toolCall: { name: "read", args: { path: "b.md" } },
				},
			});
			opts.onDelta({
				update: {
					type: "tool-call-completed",
					callId: "c1",
					modelCallId: "model-abort-race",
					toolCall: { name: "read", args: { path: "a.md" }, result: { status: "success", value: { content: "a" } } },
				},
			});
			setTimeout(() => {
				opts.onDelta({
					update: {
						type: "model-call-completed",
						modelCallId: "model-abort-race",
						usage: { inputTokens: 20_000, outputTokens: 40, cacheReadTokens: 19_000, cacheWriteTokens: 0 },
					},
				});
				controller.abort();
			}, 250);
			return asMockCursorRun({ id: "run-abort-race", agentId: "agent-1", status: "running", wait: run.wait, cancel: cancelRun });
		});
		mockCreatedAgent({ send: mockSend });

		const eventsPromise = collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key", signal: controller.signal }));
		await vi.advanceTimersByTimeAsync(260);
		const events = await eventsPromise;

		expect(hasEventType(events, "done")).toBe(false);
		expect(getErrorEvent(events).reason).toBe("aborted");
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
		expect(cancelRun).toHaveBeenCalled();
	});

	it("wakes immediately on delayed model-call-completed usage without 25 ms polling lag and switches to sibling wait when a sibling starts mid-wait", async () => {
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const fastRun = deferredRunWait();
		mockCreatedAgent({
			send: vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
				emitCompletedSdkToolCall(opts.onDelta, {
					callId: "c-fast",
					modelCallId: "model-fast-wake",
					name: "read",
					args: { path: "fast.md" },
					value: { content: "# Fast" },
				});
				// 7 ms after both 75 ms initial settle windows (150 ms), inside the 125 ms usage wait.
				setTimeout(() => {
					opts.onDelta({
						update: {
							type: "model-call-completed",
							modelCallId: "model-fast-wake",
							usage: { inputTokens: 20_000, outputTokens: 50, cacheReadTokens: 19_000, cacheWriteTokens: 0 },
						},
					});
				}, 157);
				return asMockCursorRun({ id: "run-fast-wake", agentId: "agent-1", status: "running", wait: fastRun.wait });
			}),
		});

		try {
			const startAt = Date.now();
			const fastDone = getDoneEvent(await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" })));
			expect(Date.now() - startAt).toBe(157);
			expect(fastDone.message.usage.cacheRead).toBe(19_000);
		} finally {
			fastRun.settle({ id: "run-fast-wake", status: "finished", result: "" });
			await cursorProviderTestUtils.releaseAllPendingCursorLiveRunsForTests();
		}

		const bridgeRun: CursorPiToolBridgeRun = {
			id: "bridge-fast-wake",
			enabled: true,
			snapshot: { tools: [], mcpToolNameToPiToolName: new Map(), piToolNameToMcpToolName: new Map() },
			takeQueuedToolRequests: () => [],
			resolveToolResults: async () => undefined,
			resolveToolResultsFromContext: async () => undefined,
			hasPendingToolCalls: () => true,
			onPendingToolCallsChanged: () => () => undefined,
			hasPendingPiToolCallId: (id) => id === "pi-call-wake",
			isBridgeMcpToolCall: () => true,
			setOnToolRequest: () => undefined,
			setDebugRecorder: () => undefined,
			cancel: () => undefined,
			dispose: async () => undefined,
		};
		const bridgeLiveRun = cursorLiveRuns.start({
			id: "run-bridge-wake",
			agent: {} as SDKAgent,
			bridgeRun,
			promptInputTokens: 50,
		});
		try {
			cursorLiveRuns.queueEvent(bridgeLiveRun, {
				type: "bridge-tool",
				request: {
					runId: "bridge-fast-wake",
					bridgeCallId: "bridge-call-1",
					piToolCallId: "pi-call-wake",
					piToolName: "read",
					mcpToolName: "pi__read",
					args: { path: "README.md" },
				},
			});
			// 7 ms after the 75 ms settle window in drainCursorLiveRunTurn (not a 25 ms boundary).
			setTimeout(() => {
				cursorLiveRuns.recordSdkTurnEnded(bridgeLiveRun, {
					inputTokens: 18_000,
					outputTokens: 40,
					cacheReadTokens: 17_000,
					cacheWriteTokens: 0,
				});
			}, 82);
			const bridgeStartAt = Date.now();
			const bridgeStream = createAssistantMessageEventStream();
			const bridgePartial = makeAssistantMessage();
			const drainResult = await drainCursorLiveRunTurn(bridgeStream, bridgePartial, makeModel(), makeContext(), bridgeLiveRun, 0);
			expect(drainResult).toBe("toolUse");
			expect(Date.now() - bridgeStartAt).toBe(82);
			expect(bridgePartial.usage.cacheRead).toBe(17_000);
		} finally {
			await cursorLiveRuns.release(bridgeLiveRun);
		}

		const siblingRun = deferredRunWait();
		mockCreatedAgent({
			send: vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
				emitCompletedSdkToolCall(opts.onDelta, {
					callId: "c1",
					modelCallId: "model-midwait-sibling",
					name: "read",
					args: { path: "first.md" },
					value: { content: "# First" },
				});
				// Sibling starts inside the 125 ms usage wait, then completes well past 75 + 125 = 200 ms.
				setTimeout(() => {
					opts.onDelta({
						update: {
							type: "tool-call-started",
							callId: "c2",
							modelCallId: "model-midwait-sibling",
							toolCall: { name: "bash", args: { command: "echo slow" } },
						},
					});
				}, 180);
				setTimeout(() => {
					opts.onDelta({
						update: {
							type: "tool-call-completed",
							callId: "c2",
							modelCallId: "model-midwait-sibling",
							toolCall: {
								name: "bash",
								args: { command: "echo slow" },
								result: { status: "success", value: { stdout: "slow\n", stderr: "", exitCode: 0 } },
							},
						},
					});
					opts.onDelta({
						update: {
							type: "model-call-completed",
							modelCallId: "model-midwait-sibling",
							usage: { inputTokens: 30_000, outputTokens: 80, cacheReadTokens: 28_500, cacheWriteTokens: 0 },
						},
					});
				}, 420);
				return asMockCursorRun({ id: "run-midwait-sibling", agentId: "agent-1", status: "running", wait: siblingRun.wait });
			}),
		});

		try {
			const eventsPromise = collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			await vi.advanceTimersByTimeAsync(450);
			const done = getDoneEvent(await eventsPromise);
			expect(done.message.content.filter(isToolCallBlock).map((block) => block.name)).toEqual(["read", "bash"]);
			expect(done.message.usage.cacheRead).toBe(28_500);
		} finally {
			siblingRun.settle({ id: "run-midwait-sibling", status: "finished", result: "" });
			await cursorProviderTestUtils.releaseAllPendingCursorLiveRunsForTests();
		}
	});
});
