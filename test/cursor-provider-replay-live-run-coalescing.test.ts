import { describe, it, expect, vi, beforeEach } from "vitest";
import { installCursorProviderVirtualTime } from "./helpers/cursor-provider-virtual-time.js";
import {
	resetCursorProviderTestState,
	makeModel,
	makeContext,
	collectEvents,
	collectThinkingDeltas,
	getDoneEvent,
	getErrorEvent,
	hasEventType,
	isToolCallBlock,
	registerNativeToolDisplayForTest,
	type CursorDeltaHandler,
	type RegisteredTool,
	mockCreatedAgent,
	asMockCursorRun,
	asMockSdkAgent,
	deferredRunWait,
	emitCompletedSdkToolCall,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { Run } from "@cursor/sdk";
import { cursorLiveRuns, drainCursorLiveRunTurn } from "../src/cursor-provider-live-run-drain.js";
import type { CursorPiToolBridgeRun } from "../src/cursor-pi-tool-bridge.js";
import { makeAssistantMessage } from "./helpers/pi-harness.js";
import { __testUtils as cursorProviderTestUtils } from "../src/cursor-provider.js";

describe("streamCursor native replay live run: tool coalescing", () => {
	beforeEach(resetCursorProviderTestState);
	installCursorProviderVirtualTime();

	it.each([false, true])(
		"streams shell progress and waits past the usage deadline for the last call's sibling (mixed batch: %s)",
		async (mixedBatch) => {
			process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
			const registeredTools: RegisteredTool[] = [];
			await registerNativeToolDisplayForTest(registeredTools);

			const run = deferredRunWait();
			let siblingFinished = false;
			const mockSend = vi
				.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
				.mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
					if (mixedBatch) {
						emitCompletedSdkToolCall(opts.onDelta, {
							callId: "earlier",
							modelCallId: "model-call-earlier",
							name: "read",
							args: { path: "first.md" },
							value: { content: "# First" },
						});
						opts.onDelta({
							update: {
								type: "model-call-completed",
								modelCallId: "model-call-earlier",
								usage: { inputTokens: 10_000, outputTokens: 50, cacheReadTokens: 9_000, cacheWriteTokens: 0 },
							},
						});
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
							toolCall: {
								name: "read",
								args: { path: "size.md" },
								result: { status: "success", value: { content: "# Size" } },
							},
						},
					});
					setTimeout(() => {
						opts.onDelta({
							update: {
								type: "shell-output-delta",
								event: { case: "stdout", value: { data: '{"softDelete":true}\n' } },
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
									result: { status: "success", value: { stdout: '{"softDelete":true}\n', stderr: "", exitCode: 0 } },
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
				expect(collectThinkingDeltas(streamed)).toContain('Cursor shell stdout: {"softDelete":true}');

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
		},
	);

	it("releases a partial batch immediately if model-call-completed arrives before an orphaned started sibling finishes", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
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
						toolCall: {
							name: "read",
							args: { path: "README.md" },
							result: { status: "success", value: { content: "ok" } },
						},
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
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
				emitCompletedSdkToolCall(opts.onDelta, {
					callId: "c1",
					modelCallId: "model-late-sibling",
					name: "read",
					args: { path: "first.md" },
					value: { content: "# First" },
				});
				// The 75 ms initial settle window has elapsed; fire inside the 125 ms usage wait (75–200 ms).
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
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const controller = new AbortController();
		const run = deferredRunWait();
		const cancelRun = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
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
				return asMockCursorRun({
					id: "run-abort-race",
					agentId: "agent-1",
					status: "running",
					wait: run.wait,
					cancel: cancelRun,
				});
			});
		mockCreatedAgent({ send: mockSend });

		const eventsPromise = collectEvents(
			streamCursor(makeModel(), makeContext(), { apiKey: "test-key", signal: controller.signal }),
		);
		await vi.advanceTimersByTimeAsync(260);
		const events = await eventsPromise;

		expect(hasEventType(events, "done")).toBe(false);
		expect(getErrorEvent(events).reason).toBe("aborted");
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
		expect(cancelRun).toHaveBeenCalled();
	});

	it("waits exactly one 75 ms settle window before emitting an initial native tool batch", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const run = deferredRunWait();
		mockCreatedAgent({
			send: vi
				.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
				.mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
					emitCompletedSdkToolCall(opts.onDelta, {
						callId: "c1",
						modelCallId: "model-settle-once",
						name: "read",
						args: { path: "one.md" },
						value: { content: "# One" },
					});
					opts.onDelta({
						update: {
							type: "model-call-completed",
							modelCallId: "model-settle-once",
							usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 50, cacheWriteTokens: 0 },
						},
					});
					return asMockCursorRun({ id: "run-settle-once", agentId: "agent-1", status: "running", wait: run.wait });
				}),
		});

		try {
			const startAt = Date.now();
			const done = getDoneEvent(await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" })));
			expect(done.reason).toBe("toolUse");
			expect(Date.now() - startAt).toBe(75);
		} finally {
			run.settle({ id: "run-settle-once", status: "finished", result: "" });
			await cursorProviderTestUtils.releaseAllPendingCursorLiveRunsForTests();
		}
	});

	it("wakes immediately on delayed model-call-completed usage without 25 ms polling lag and switches to sibling wait when a sibling starts mid-wait", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const fastRun = deferredRunWait();
		mockCreatedAgent({
			send: vi
				.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
				.mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
					emitCompletedSdkToolCall(opts.onDelta, {
						callId: "c-fast",
						modelCallId: "model-fast-wake",
						name: "read",
						args: { path: "fast.md" },
						value: { content: "# Fast" },
					});
					// Inside the 125 ms usage wait that follows the single 75 ms initial settle window (75–200 ms).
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
			const fastDone = getDoneEvent(
				await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" })),
			);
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
			agent: asMockSdkAgent({}),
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
			const drainResult = await drainCursorLiveRunTurn(
				bridgeStream,
				bridgePartial,
				makeModel(),
				makeContext(),
				bridgeLiveRun,
				0,
			);
			expect(drainResult).toBe("toolUse");
			expect(Date.now() - bridgeStartAt).toBe(82);
			expect(bridgePartial.usage.cacheRead).toBe(17_000);
		} finally {
			await cursorLiveRuns.release(bridgeLiveRun);
		}

		const siblingRun = deferredRunWait();
		mockCreatedAgent({
			send: vi
				.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
				.mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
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
					return asMockCursorRun({
						id: "run-midwait-sibling",
						agentId: "agent-1",
						status: "running",
						wait: siblingRun.wait,
					});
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
