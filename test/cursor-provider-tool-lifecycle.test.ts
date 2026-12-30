import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import type { Run, RunResult, ToolCallCompletedUpdate, ToolCallStartedUpdate } from "@cursor/sdk";
import { required } from "./helpers/required.js";
import {
	resetCursorProviderTestState,
	makeModel,
	makeContext,
	collectEvents,
	collectThinkingDeltas,
	collectTextDeltas,
	getDoneEvent,
	getErrorEvent,
	isToolCallBlock,
	registerBridgeForProviderTest,
	registerNativeToolDisplayForTest,
	createTestToolInfo,
	type CursorDeltaHandler,
	type RegisteredTool,
	mockCreatedAgent,
	asMockCursorRun,
	createExtensionTestContext,
	toolResultMessage,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { __testUtils as cursorProviderTestUtils } from "../src/cursor-provider.js";
import { CursorSdkEventDebugSink } from "../src/cursor-sdk-event-debug.js";
import { CURSOR_TOOL_LIFECYCLE_DEFER_MS } from "../src/cursor-tool-lifecycle.js";
import { installCursorProviderVirtualTime } from "./helpers/cursor-provider-virtual-time.js";

const delayBeyondLifecycleDefer = () => vi.advanceTimersByTimeAsync(CURSOR_TOOL_LIFECYCLE_DEFER_MS + 80);

const lifecycleShellProgressPattern = /Cursor shell: (shell|npm test)/;

const slowCleanupMs = CURSOR_TOOL_LIFECYCLE_DEFER_MS + 120;

const mockSlowDebugCapture = () =>
	vi.spyOn(CursorSdkEventDebugSink.prototype, "captureRunArtifacts").mockImplementation(async () => {
		await vi.advanceTimersByTimeAsync(slowCleanupMs);
	});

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

describe("streamCursor Cursor tool lifecycle", () => {
	let artifactDir: string | undefined;
	beforeEach(resetCursorProviderTestState);
	installCursorProviderVirtualTime();
	afterEach(() => {
		vi.restoreAllMocks();
		if (artifactDir !== undefined) {
			rmSync(artifactDir, { recursive: true, force: true });
		}
		artifactDir = undefined;
	});

	it("surfaces deferred MCP lifecycle progress then a single completed replay card", async () => {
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
						toolCall: { name: "mcp", args: { toolName: "external_search" } },
						callId: "mcp-1",
					},
				});
				await delayBeyondLifecycleDefer();
				opts.onDelta({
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
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const trace = collectThinkingDeltas(firstEvents);
		const firstDone = getDoneEvent(firstEvents);
		const toolCall = firstDone.message.content.find(isToolCallBlock);

		expect(trace).toContain("Cursor MCP: external_search");
		expect(trace.match(/Cursor MCP: external_search/g)?.length).toBe(1);
		expect(toolCall?.name).toBe("cursor");

		resolveRun({ id: "run-1", status: "finished", result: "Done." });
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
		await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
	});

	it("deduplicates duplicate lifecycle starts while keeping completed shell results", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "0";
		const shellCall = { name: "shell", args: { command: "npm test" } };
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({ update: { type: "tool-call-started", toolCall: shellCall, callId: "shell-1" } });
				opts.onDelta({ update: { type: "tool-call-started", toolCall: shellCall, callId: "shell-duplicate" } });
				await delayBeyondLifecycleDefer();
				for (const callId of ["shell-1", "shell-duplicate"]) {
					opts.onDelta({
						update: {
							type: "tool-call-completed",
							toolCall: {
								...shellCall,
								result: { status: "success", value: { stdout: "ok\n", stderr: "", exitCode: 0 } },
							},
							callId,
						},
					});
				}
				opts.onDelta({ update: { type: "text-delta", text: "done" } });
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({ id: "run-1", status: "finished" }),
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const trace = collectThinkingDeltas(events);

		expect(trace.match(/Cursor shell: npm test/g)).toHaveLength(1);
		expect(trace).not.toContain("Cursor shell: shell");
		expect(trace.match(/\$ npm test/g)).toHaveLength(2);
	});

	it("keeps same-label siblings suppressed until their own completion, which releases only their own start", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "0";
		// Different arguments share one label, so siblings are suppressed rather than skipped as duplicate starts.
		const owner = mcpStarted("mcp-owner", "alpha");
		const earlySibling = mcpStarted("mcp-early-sibling", "beta");
		const lateSibling = mcpStarted("mcp-late-sibling", "beta");
		const retry = mcpStarted("mcp-retry", "beta");
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({ update: owner });
				opts.onDelta({ update: earlySibling });
				await delayBeyondLifecycleDefer();
				// A suppressed sibling that completes first leaves the owner's label claim in place.
				opts.onDelta({ update: mcpCompleted(earlySibling) });
				opts.onDelta({ update: lateSibling });
				await delayBeyondLifecycleDefer();
				// The owner's completion does not hand the label to the still-running suppressed sibling.
				opts.onDelta({ update: mcpCompleted(owner) });
				await delayBeyondLifecycleDefer();
				// The suppressed sibling's own completion frees an identical later start to show its label.
				opts.onDelta({ update: mcpCompleted(lateSibling) });
				opts.onDelta({ update: retry });
				await delayBeyondLifecycleDefer();
				opts.onDelta({ update: mcpCompleted(retry) });
				opts.onDelta({ update: { type: "text-delta", text: "done" } });
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({ id: "run-1", status: "finished" }),
				});
			});
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));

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
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "0";
		// The installed SDK admits an empty call ID, which must not block another call's label.
		const emptyId = mcpStarted("", "beta");
		const owner = mcpStarted("mcp-owner", "beta");
		const duplicate = mcpStarted("mcp-duplicate", "beta");
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({ update: emptyId });
				opts.onDelta({ update: owner });
				await delayBeyondLifecycleDefer();
				// The duplicate starts while the owner runs; its window ends after the owner completes.
				opts.onDelta({ update: duplicate });
				opts.onDelta({ update: mcpCompleted(owner) });
				await delayBeyondLifecycleDefer();
				opts.onDelta({ update: mcpCompleted(emptyId, "empty-id result") });
				opts.onDelta({ update: mcpCompleted(duplicate) });
				opts.onDelta({ update: { type: "text-delta", text: "done" } });
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({ id: "run-1", status: "finished" }),
				});
			});
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));

		// The empty-ID start does not block the owner's label, and the owner keeps the duplicate quiet.
		expect(mcpLabelsAndResults(events)).toEqual([
			"Cursor MCP: external_search",
			"Cursor MCP: external_search",
			"mcp-owner result",
			"empty-id result",
			"mcp-duplicate result",
		]);
	});

	it("surfaces safe distinct shell lifecycle labels while keeping completed shell results", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "0";
		const shellCalls = [
			{ callId: "shell-1", toolCall: { name: "shell", input: { command: "npm test" } } },
			{ callId: "shell-2", toolCall: { name: "shell", input: { command: "git status" } } },
		];
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				for (const { callId, toolCall } of shellCalls) {
					opts.onDelta({ update: { type: "tool-call-started", toolCall, callId } });
				}
				await delayBeyondLifecycleDefer();
				for (const { callId, toolCall } of shellCalls) {
					opts.onDelta({
						update: {
							type: "tool-call-completed",
							toolCall: {
								...toolCall,
								result: { status: "success", value: { stdout: "ok\n", stderr: "", exitCode: 0 } },
							},
							callId,
						},
					});
				}
				opts.onDelta({ update: { type: "text-delta", text: "done" } });
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({ id: "run-1", status: "finished" }),
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const trace = collectThinkingDeltas(events);

		expect(trace).toContain("Cursor shell: npm test");
		expect(trace).toContain("Cursor shell: git status");
		expect(trace).not.toContain("Cursor shell: shell");
		expect(trace).toContain("$ npm test");
		expect(trace).toContain("$ git status");
	});

	it("preserves shell command paths in lifecycle progress and completed results", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "0";
		const shellCall = { name: "shell", args: { command: "cd /Users/test/project && gh pr view 114" } };
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({ update: { type: "tool-call-started", toolCall: shellCall, callId: "shell-unsafe" } });
				await delayBeyondLifecycleDefer();
				opts.onDelta({
					update: {
						type: "tool-call-completed",
						toolCall: {
							...shellCall,
							result: { status: "success", value: { stdout: "ok\n", stderr: "", exitCode: 0 } },
						},
						callId: "shell-unsafe",
					},
				});
				opts.onDelta({ update: { type: "text-delta", text: "done" } });
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({ id: "run-1", status: "finished" }),
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const trace = collectThinkingDeltas(events);

		expect(trace).not.toContain("Cursor shell: shell");
		expect(trace).toContain("Cursor shell: cd /Users/test/project && gh pr view 114");
		expect(trace).toContain("$ cd /Users/test/project && gh pr view 114");
	});

	it("does not emit lifecycle progress for fast lifecycle-eligible MCP completions", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { name: "mcp", args: { toolName: "external_search" } },
						callId: "mcp-fast-1",
					},
				});
				opts.onDelta({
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
				opts.onDelta({ update: { type: "text-delta", text: "done" } });
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({ id: "run-1", status: "finished" }),
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const trace = collectThinkingDeltas(events);

		expect(trace).not.toContain("Cursor MCP:");
		expect(trace).toContain("external_search");
		expect(trace).toContain("ok");
	});

	it("does not emit lifecycle progress for delayed pi bridge MCP calls", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		registerBridgeForProviderTest({
			active: ["sem_reindex"],
			tools: [createTestToolInfo("sem_reindex", Type.Object({ target: Type.String() }), "Reindex semantic cache")],
		});

		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({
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
				opts.onDelta({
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
				opts.onDelta({ update: { type: "text-delta", text: "done" } });
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi
						.fn<() => Promise<RunResult>>()
						.mockResolvedValue({ id: "run-1", status: "finished", result: "done" }),
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const events = await collectEvents(streamCursor(makeModel("composer-2"), makeContext(), { apiKey: "test-key" }));
		const trace = collectThinkingDeltas(events);

		expect(trace).not.toContain("Cursor MCP:");
		expect(trace).not.toContain("bridge semantic reindex should stay silent");
	});

	it("does not append deferred lifecycle progress after non-live run.wait rejection", async () => {
		const dispose = vi.fn<() => Promise<void>>(async () => {
			await vi.advanceTimersByTimeAsync(slowCleanupMs);
		});
		const waitError = new Error("run wait failed");
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { name: "shell", args: { command: "npm test" } },
						callId: "shell-wait-fail-1",
					},
				});
				return asMockCursorRun({
					id: "run-shell-fail",
					agentId: "agent-1",
					status: "running",
					wait: vi.fn<() => Promise<RunResult>>().mockRejectedValue(waitError),
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: dispose,
		});

		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(dispose).toHaveBeenCalledOnce();
		const error = getErrorEvent(events);
		expect(collectThinkingDeltas(events)).not.toMatch(lifecycleShellProgressPattern);
		expect(collectThinkingDeltas(events)).toContain("Cursor shell did not complete");
		const contentSnapshot = [...error.error.content];
		expect(contentSnapshot.some((block) => block.type === "thinking")).toBe(true);

		await delayBeyondLifecycleDefer();

		expect(error.error.content).toEqual(contentSnapshot);
		expect(collectThinkingDeltas(events)).not.toMatch(lifecycleShellProgressPattern);
	});

	it("does not append deferred lifecycle progress after non-live run.wait resolves before slow debug capture", async () => {
		process.env["PI_CURSOR_SDK_EVENT_DEBUG"] = "1";
		artifactDir = mkdtempSync(join(tmpdir(), "pi-cursor-lifecycle-"));
		process.env["PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR"] = artifactDir;
		const captureSpy = mockSlowDebugCapture();
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { name: "shell", args: { command: "npm test" } },
						callId: "shell-wait-finished-1",
					},
				});
				return asMockCursorRun({
					id: "run-shell-finished",
					agentId: "agent-1",
					status: "finished",
					wait: vi
						.fn<() => Promise<RunResult>>()
						.mockResolvedValue({ id: "run-shell-finished", status: "finished", result: "Done." }),
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const trace = collectThinkingDeltas(events);
		expect(trace).not.toMatch(lifecycleShellProgressPattern);

		await delayBeyondLifecycleDefer();

		expect(collectThinkingDeltas(events)).not.toMatch(lifecycleShellProgressPattern);
		captureSpy.mockRestore();
		delete process.env["PI_CURSOR_SDK_EVENT_DEBUG"];
		delete process.env["PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR"];
	});

	it("does not append deferred lifecycle progress after live background run.wait resolves before slow debug capture", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		process.env["PI_CURSOR_SDK_EVENT_DEBUG"] = "1";
		artifactDir = mkdtempSync(join(tmpdir(), "pi-cursor-lifecycle-"));
		process.env["PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR"] = artifactDir;
		const captureSpy = mockSlowDebugCapture();
		await registerNativeToolDisplayForTest([]);
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { name: "shell", args: { command: "npm test" } },
						callId: "shell-live-wait-finished-1",
					},
				});
				return asMockCursorRun({
					id: "run-shell-live-finished",
					agentId: "agent-1",
					status: "running",
					wait: vi
						.fn<() => Promise<RunResult>>()
						.mockResolvedValue({ id: "run-shell-live-finished", status: "finished", result: "Done." }),
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const done = getDoneEvent(events);
		expect(done.reason).toBe("toolUse");
		expect(collectThinkingDeltas(events)).not.toMatch(lifecycleShellProgressPattern);

		const incompleteToolCall = done.message.content.find(isToolCallBlock);
		const replayContext = makeContext();
		replayContext.messages = [
			...replayContext.messages,
			done.message,
			{
				role: "toolResult" as const,
				toolCallId: required(incompleteToolCall).id,
				toolName: "cursor",
				content: [{ type: "text" as const, text: "Cursor shell did not complete" }],
				isError: true,
				timestamp: 2,
			},
		];
		const finalEvents = await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
		expect(getDoneEvent(finalEvents).reason).toBe("stop");
		expect(collectTextDeltas(finalEvents)).toBe("Done.");
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);

		await delayBeyondLifecycleDefer();

		expect(collectThinkingDeltas(events)).not.toMatch(lifecycleShellProgressPattern);
		captureSpy.mockRestore();
		delete process.env["PI_CURSOR_SDK_EVENT_DEBUG"];
		delete process.env["PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR"];
	});

	it("does not append deferred lifecycle progress after live background run.wait rejection", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		process.env["PI_CURSOR_SDK_EVENT_DEBUG"] = "1";
		artifactDir = mkdtempSync(join(tmpdir(), "pi-cursor-lifecycle-"));
		process.env["PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR"] = artifactDir;
		const captureSpy = mockSlowDebugCapture();
		await registerNativeToolDisplayForTest([]);
		const waitError = new Error("run wait failed");
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { name: "shell", args: { command: "npm test" } },
						callId: "shell-live-wait-fail-1",
					},
				});
				return asMockCursorRun({
					id: "run-shell-live-fail",
					agentId: "agent-1",
					status: "running",
					wait: vi.fn<() => Promise<RunResult>>().mockRejectedValue(waitError),
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const firstDone = getDoneEvent(firstEvents);
		expect(firstDone.reason).toBe("toolUse");
		const incompleteToolCall = firstDone.message.content.find(isToolCallBlock);
		expect(incompleteToolCall).toMatchObject({
			name: "cursor",
			arguments: { activityTitle: "Cursor shell", activitySummary: "SDK run failed" },
		});
		expect(collectThinkingDeltas(firstEvents)).not.toMatch(lifecycleShellProgressPattern);

		const replayContext = makeContext();
		replayContext.messages = [
			...replayContext.messages,
			firstDone.message,
			{
				role: "toolResult" as const,
				toolCallId: required(incompleteToolCall).id,
				toolName: "cursor",
				content: [{ type: "text" as const, text: "Cursor shell did not complete" }],
				isError: true,
				timestamp: 2,
			},
		];
		const secondEvents = await collectEvents(streamCursor(makeModel(), replayContext, { apiKey: "test-key" }));
		expect(getErrorEvent(secondEvents).reason).toBe("error");
		expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);

		await delayBeyondLifecycleDefer();

		expect(collectThinkingDeltas(firstEvents)).not.toMatch(lifecycleShellProgressPattern);
		expect(collectThinkingDeltas(secondEvents)).not.toMatch(lifecycleShellProgressPattern);
		captureSpy.mockRestore();
		delete process.env["PI_CURSOR_SDK_EVENT_DEBUG"];
		delete process.env["PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR"];
	});
});
