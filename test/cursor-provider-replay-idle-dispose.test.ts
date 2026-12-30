import type { Run, RunResult } from "@cursor/sdk";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { installCursorProviderVirtualTime } from "./helpers/cursor-provider-virtual-time.js";
import {
	resetCursorProviderTestState,
	makeModel,
	makeContext,
	collectEvents,
	getDoneEvent,
	getErrorEvent,
	getEventsOfType,
	isToolCallBlock,
	registerNativeToolDisplayForTest,
	type CursorDeltaHandler,
	type RegisteredTool,
	mockCreatedAgent,
	asMockCursorRun,
	createExtensionTestContext,
	toolResultMessage,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { __testUtils as cursorProviderTestUtils } from "../src/cursor-provider.js";
import { cursorLiveRuns } from "../src/cursor-provider-live-run-drain.js";
import { __testUtils as nativeToolDisplayTestUtils } from "../src/cursor-native-tool-display-state.js";

describe("streamCursor native replay idle dispose", () => {
	beforeEach(resetCursorProviderTestState);
	installCursorProviderVirtualTime();

	it("keeps an eligible replay run past five minutes and disposes it at the configured deadline", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		process.env["PI_CURSOR_LIVE_RUN_IDLE_DISPOSE_MS"] = "900000";
		await registerNativeToolDisplayForTest([]);
		const mockDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		mockCreatedAgent({
			agentId: "agent-1",
			send: vi
				.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
				.mockImplementation(async (_msg, opts) => {
					opts.onDelta({
						update: {
							type: "tool-call-completed",
							toolCall: { name: "read", result: { status: "success", value: { content: "# pi-cursor-sdk" } } },
							callId: "c1",
						},
					});
					return asMockCursorRun({
						id: "run-1",
						agentId: "agent-1",
						status: "running",
						wait: vi.fn<() => Promise<RunResult>>(() => new Promise<never>(() => {})),
					});
				}),
			[Symbol.asyncDispose]: mockDispose,
		});
		try {
			const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			expect(getDoneEvent(events).reason).toBe("toolUse");
			expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(1);
			expect(nativeToolDisplayTestUtils.nativeToolResultCount()).toBe(1);
			await vi.advanceTimersByTimeAsync(300001);
			expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(1);
			expect(mockDispose).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(599998);
			expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(1);
			await vi.advanceTimersByTimeAsync(1);
			expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
			expect(nativeToolDisplayTestUtils.nativeToolResultCount()).toBe(0);
			expect(mockDispose).toHaveBeenCalledTimes(1);
		} finally {
			await cursorProviderTestUtils.releaseAllPendingCursorLiveRunsForTests();
		}
	});

	it.each(["signal", "disposed"] as const)(
		"closes replay output and abandons the session agent on %s interruption",
		async (interruption) => {
			process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
			const registeredTools: RegisteredTool[] = [];
			await registerNativeToolDisplayForTest(registeredTools);

			const controller = new AbortController();
			const mockDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
			let resolveRun: (result: { id: string; status: "finished"; result: string }) => void = () => {};
			const runWait = vi.fn<() => Promise<RunResult>>(
				() =>
					new Promise<RunResult>((resolve) => {
						resolveRun = resolve;
					}),
			);
			let emitDelta!: CursorDeltaHandler;
			const mockSend = vi
				.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
				.mockImplementation(async (_msg, opts) => {
					emitDelta = opts.onDelta;
					opts.onDelta({
						update: {
							type: "tool-call-started",
							toolCall: { name: "read", args: { path: "README.md" } },
							callId: "c1",
						},
					});
					opts.onDelta({
						update: {
							type: "tool-call-completed",
							toolCall: {
								name: "read",
								result: { status: "success", value: { content: "# pi-cursor-sdk" } },
							},
							callId: "c1",
						},
					});
					return asMockCursorRun({
						id: "run-1",
						agentId: "agent-1",
						status: "running",
						wait: runWait,
						cancel: vi.fn<() => Promise<void>>(),
						supports: () => true,
						unsupportedReason: () => undefined,
					});
				});
			mockCreatedAgent({
				agentId: "agent-1",
				send: mockSend,
				[Symbol.asyncDispose]: mockDispose,
			});

			const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			const firstDone = getDoneEvent(firstEvents);
			const toolCall = firstDone.message.content.find(isToolCallBlock);
			const readTool = registeredTools.find((tool) => tool.name === "read");
			if (!readTool || !toolCall) {
				throw new Error("Expected registered read tool and toolCall block");
			}
			const toolResult = await readTool.execute(
				toolCall.id,
				toolCall.arguments,
				undefined,
				undefined,
				createExtensionTestContext(),
			);

			expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(1);
			expect(mockDispose).not.toHaveBeenCalled();

			const replayContext = makeContext();
			replayContext.messages = [
				...replayContext.messages,
				firstDone.message,
				toolResultMessage(toolCall, toolResult, 2),
			];

			emitDelta({ update: { type: "text-delta", text: "Partial response after tool use." } });
			const replay = streamCursor(makeModel(), replayContext, { apiKey: "test-key", signal: controller.signal });
			const replayEvents = [];
			for await (const event of replay) {
				replayEvents.push(event);
				if (event.type !== "text_delta") {
					continue;
				}
				if (interruption === "signal") {
					controller.abort();
				} else {
					const activeRun = cursorLiveRuns.getActiveForScope();
					if (!activeRun) {
						throw new Error("Expected active live run for scope");
					}
					await cursorLiveRuns.release(activeRun);
				}
			}
			const error = getErrorEvent(replayEvents);

			expect(error.reason).toBe("aborted");
			expect(error.error.errorMessage).toBe(
				interruption === "disposed"
					? "Cancelled: Cursor SDK live run ended before completion."
					: "Cancelled: prompt interrupted.",
			);
			expect(getEventsOfType(replayEvents, "text_end")).toMatchObject([
				{ contentIndex: 0, content: "Partial response after tool use." },
			]);
			expect(replayEvents.slice(-2).map((event) => event.type)).toEqual(["text_end", "error"]);
			expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
			expect(nativeToolDisplayTestUtils.nativeToolResultCount()).toBe(0);
			expect(mockDispose).toHaveBeenCalledTimes(1);

			resolveRun({ id: "run-1", status: "finished", result: "late result" });
			await Promise.resolve();
			await Promise.resolve();

			expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
			expect(mockDispose).toHaveBeenCalledTimes(1);
		},
	);

	it("cleans up pending native replay runs when the replay signal is already aborted before wait listener registration", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const mockDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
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
					update: { type: "tool-call-started", toolCall: { name: "read", args: { path: "README.md" } }, callId: "c1" },
				});
				opts.onDelta({
					update: {
						type: "tool-call-completed",
						toolCall: {
							name: "read",
							result: { status: "success", value: { content: "# pi-cursor-sdk" } },
						},
						callId: "c1",
					},
				});
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "running",
					wait: runWait,
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: mockDispose,
		});

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const firstDone = getDoneEvent(firstEvents);
		const toolCall = firstDone.message.content.find(isToolCallBlock);
		const readTool = registeredTools.find((tool) => tool.name === "read");
		if (!readTool || !toolCall) {
			throw new Error("Expected registered read tool and toolCall block");
		}
		const toolResult = await readTool.execute(
			toolCall.id,
			toolCall.arguments,
			undefined,
			undefined,
			createExtensionTestContext(),
		);
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(1);

		const replayContext = makeContext();
		replayContext.messages = [...replayContext.messages, firstDone.message, toolResultMessage(toolCall, toolResult, 2)];

		let abortedReads = 0;
		const fakeSignal = {
			get aborted() {
				abortedReads += 1;
				return abortedReads >= 2;
			},
			onabort: null,
			reason: undefined,
			throwIfAborted() {
				if (this.aborted) {
					throw new Error("Aborted");
				}
			},
			addEventListener: vi.fn<AbortSignal["addEventListener"]>(),
			removeEventListener: vi.fn<AbortSignal["removeEventListener"]>(),
			dispatchEvent: vi.fn<AbortSignal["dispatchEvent"]>(() => true),
		} satisfies AbortSignal;
		const replayEvents = await Promise.race([
			collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key", signal: fakeSignal })),
			new Promise<never>((_, reject) => {
				setTimeout(() => {
					reject(new Error("Timed out waiting for aborted replay"));
				}, 100);
			}),
		]);
		const error = getErrorEvent(replayEvents);

		expect(error.reason).toBe("aborted");
		expect(fakeSignal.addEventListener).not.toHaveBeenCalled();
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
		expect(nativeToolDisplayTestUtils.nativeToolResultCount()).toBe(0);
		expect(mockDispose).toHaveBeenCalledTimes(1);

		resolveRun({ id: "run-1", status: "finished", result: "late result" });
		await Promise.resolve();
		await Promise.resolve();

		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
		expect(mockDispose).toHaveBeenCalledTimes(1);
	});
});
