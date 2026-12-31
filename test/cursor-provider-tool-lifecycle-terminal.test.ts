import { beforeEach, afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Run, RunResult } from "@cursor/sdk";
import {
	collectEvents,
	collectThinkingDeltas,
	collectTextDeltas,
	getDoneEvent,
	getErrorEvent,
	isToolCallBlock,
	makeContext,
	makeModel,
	mockCreatedAgent,
	asMockCursorRun,
	registerNativeToolDisplayForTest,
	resetCursorProviderTestState,
	type CursorDeltaHandler,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { __testUtils as cursorProviderTestUtils } from "../src/cursor-provider.js";
import { CURSOR_TOOL_LIFECYCLE_DEFER_MS } from "../src/cursor-tool-lifecycle.js";
import { installCursorProviderVirtualTime } from "./helpers/cursor-provider-virtual-time.js";
import { required } from "./helpers/required.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CursorSdkEventDebugSink } from "../src/cursor-sdk-event-debug.js";

async function delayBeyondLifecycleDefer(): Promise<void> {
	await vi.advanceTimersByTimeAsync(CURSOR_TOOL_LIFECYCLE_DEFER_MS + 80);
}

describe("Cursor tool progress at run settlement", () => {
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

	it.each([
		{ path: "direct", rejected: false, reason: "stop" },
		{ path: "direct", rejected: true, reason: "error" },
		{ path: "live", rejected: false, reason: "toolUse" },
		{ path: "live", rejected: true, reason: "toolUse" },
	])(
		"does not append deferred progress after $path wait settles (rejected=$rejected)",
		async ({ path, rejected, reason }) => {
			const live = path === "live";
			if (live) {
				vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
				await registerNativeToolDisplayForTest([]);
			}
			const deferredWork = mockDeferredCleanup(!rejected);
			const wait = vi.fn<() => Promise<RunResult>>();
			if (rejected) {
				wait.mockRejectedValue(new Error("run wait failed"));
			} else {
				wait.mockResolvedValue({ id: "run-shell", status: "finished", result: "Done." });
			}
			mockCreatedAgent({
				send: vi.fn<(_msg: unknown, options: { onDelta: CursorDeltaHandler }) => Promise<Run>>(
					async (_msg, { onDelta }) => {
						onDelta({
							update: {
								type: "tool-call-started",
								toolCall: { name: "shell", args: { command: "npm test" } },
								callId: "shell-start",
							},
						});
						return asMockCursorRun({
							id: "run-shell",
							agentId: "agent-1",
							status: live || rejected ? "running" : "finished",
							wait,
						});
					},
				),
				...deferredWork.agent,
			});

			const collect = (context = makeContext()) =>
				collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" }));
			const firstEvents = await collect();
			const initial = firstEvents.at(-1);
			const firstToolCall = initial?.type === "done" ? initial.message.content.find(isToolCallBlock) : undefined;
			expect(initial?.type === "done" ? initial.reason : initial?.type).toBe(reason);
			expect(firstToolCall?.name).toBe(live ? "cursor" : undefined);
			expect(firstToolCall?.arguments["activitySummary"] === "SDK run failed").toBe(live && rejected);
			let finalEvents = firstEvents;
			if (live) {
				const done = getDoneEvent(firstEvents);
				const call = required(firstToolCall);
				const context = makeContext();
				context.messages.push(done.message, {
					role: "toolResult",
					toolCallId: call.id,
					toolName: "cursor",
					content: [{ type: "text", text: "Cursor shell did not complete" }],
					isError: true,
					timestamp: 2,
				});
				finalEvents = await collect(context);
			}
			const terminal = rejected ? getErrorEvent(finalEvents).error : getDoneEvent(finalEvents).message;
			expect(terminal.stopReason).toBe(rejected ? "error" : "stop");
			expect(collectTextDeltas(finalEvents)).toBe(rejected ? "" : "Done.");
			expect(collectThinkingDeltas(finalEvents).includes("Cursor shell did not complete")).toBe(!live);
			expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
			expect(deferredWork.delay).toHaveBeenCalled();

			const terminalContent = structuredClone(terminal.content);
			await delayBeyondLifecycleDefer();
			expect(terminal.content).toEqual(terminalContent);
			const trace = collectThinkingDeltas(live ? [...firstEvents, ...finalEvents] : firstEvents);
			expect(trace).not.toMatch(/Cursor shell: (shell|npm test)/);
		},
	);
});

function mockDeferredCleanup(captureArtifacts: boolean) {
	const delay = vi.fn<() => Promise<void>>(delayBeyondLifecycleDefer);
	if (!captureArtifacts) {
		return { delay, agent: { [Symbol.asyncDispose]: delay } };
	}
	const artifactDir = mkdtempSync(join(tmpdir(), "pi-cursor-lifecycle-"));
	onTestFinished(() => rmSync(artifactDir, { recursive: true, force: true }));
	vi.stubEnv("PI_CURSOR_SDK_EVENT_DEBUG", "1");
	vi.stubEnv("PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR", artifactDir);
	vi.spyOn(CursorSdkEventDebugSink.prototype, "captureRunArtifacts").mockImplementation(delay);
	return { delay, agent: {} };
}
