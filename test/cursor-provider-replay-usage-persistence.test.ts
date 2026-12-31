import { describe, it, expect, vi } from "vitest";
import type { Run } from "@cursor/sdk";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureCursorUsageRecorder, readCursorUsageView } from "../src/cursor-usage-ledger.js";
import { streamCursor as streamOwnedCursor } from "../src/cursor-provider.js";
import { __testUtils as cursorSessionScopeTestUtils } from "../src/cursor-session-scope.js";
import { captureProviderTestOwnership } from "./helpers/cursor-provider-ownership.js";
import { installReplayTestState } from "./helpers/cursor-provider-replay-fixtures.js";
import { required } from "./helpers/required.js";
import { writeRawTestEvidence } from "./helpers/raw-test-evidence.mjs";
import {
	makeModel,
	makeContext,
	collectEvents,
	getDoneEvent,
	isToolCallBlock,
	registerNativeToolDisplayForTest,
	type CursorDeltaHandler,
	type RegisteredTool,
	mockCreatedAgent,
	asMockCursorRun,
	deferredRunWait,
	emitCompletedSdkToolCall,
	toolResultMessage,
	createPiHarness,
	createExtensionTestContext,
} from "./helpers/cursor-provider-harness.js";

describe("streamCursor native replay live run: usage persistence", () => {
	installReplayTestState();

	it("ignores late oversized SDK usage for replay occupancy but persists it once on the original origin", async () => {
		const root = mkdtempSync(join(tmpdir(), "cursor-late-usage-"));
		try {
			vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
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
});
