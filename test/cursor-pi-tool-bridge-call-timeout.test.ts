import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCursorLiveRunCoordinator } from "../src/cursor-live-run-coordinator.js";
import { asMockSdkAgent } from "./helpers/sdk-fixtures.js";
import { Type } from "typebox";
import {
	__testUtils,
	registerCursorPiToolBridge,
	resolveCursorPiToolBridgeCallTimeoutMs,
	type CursorPiBridgeToolRequest,
} from "../src/cursor-pi-tool-bridge.js";
import { createBridgePiHarness, createBuiltinToolInfo, createTestToolInfo } from "./helpers/pi-harness.js";

import { connectTestBridgeClient, takeTestBridgeRequest } from "./helpers/cursor-pi-tool-bridge-test-fixtures.js";

describe("cursor pi tool bridge CallTool deadline", () => {
	beforeEach(() => {
		for (const suffix of ["", "_HOST", "_PORT", "_DEBUG", "_DEBUG_FILE"]) {
			vi.stubEnv(`PI_CURSOR_PI_TOOL_BRIDGE${suffix}`, undefined);
		}
	});

	afterEach(async () => {
		vi.useRealTimers();
		try {
			await __testUtils.resetRegisteredBridgeForTests();
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("defaults to the effective MCP tool timeout and allows only a lower bridge deadline", () => {
		expect(resolveCursorPiToolBridgeCallTimeoutMs({})).toBe(3_600_000);
		expect(resolveCursorPiToolBridgeCallTimeoutMs({ PI_CURSOR_PI_BRIDGE_CALL_TIMEOUT_MS: "120000" })).toBe(120_000);
		expect(resolveCursorPiToolBridgeCallTimeoutMs({ PI_CURSOR_PI_BRIDGE_CALL_TIMEOUT_MS: "7200000" })).toBe(3_600_000);
		expect(resolveCursorPiToolBridgeCallTimeoutMs({ PI_CURSOR_PI_BRIDGE_CALL_TIMEOUT_MS: "invalid" })).toBe(3_600_000);
		expect(
			resolveCursorPiToolBridgeCallTimeoutMs({
				PI_CURSOR_MCP_TOOL_TIMEOUT_MS: "60000",
				PI_CURSOR_PI_BRIDGE_CALL_TIMEOUT_MS: "120000",
			}),
		).toBe(60_000);
	});

	it("protects a real pending MCP call from idle cleanup and re-arms cleanup after its result", async () => {
		vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "1");
		const pi = createBridgePiHarness({
			active: ["bash"],
			tools: [createBuiltinToolInfo("bash", Type.Object({ command: Type.String() }))],
		});
		const bridge = await registerCursorPiToolBridge(pi).createRun();
		bridge.onPendingToolCallsChanged(() => {
			throw new Error("observer failed");
		});
		const transitions: boolean[] = [];
		const unsubscribe = bridge.onPendingToolCallsChanged(() => transitions.push(bridge.hasPendingToolCalls()));
		const coordinator = createCursorLiveRunCoordinator({
			getScopeKey: () => "owner",
			getIdleDisposeMs: () => 25,
			deleteNativeToolDisplay: () => {},
			abandonSessionAgent: async () => {},
		});
		const run = coordinator.start({
			id: "question-run",
			agent: asMockSdkAgent({ agentId: "agent" }),
			sessionBridgeRun: bridge,
			promptInputTokens: 0,
		});
		const cancel = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		coordinator.attachSdkRun(run, { cancel });
		const client = await connectTestBridgeClient(bridge);
		try {
			const call = client.callTool({ name: "pi__bash", arguments: { command: "held by human" } });
			const request = await takeTestBridgeRequest(bridge);
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			coordinator.requestIdleDispose(run);
			await vi.advanceTimersByTimeAsync(75);
			expect(run.resources.kind).toBe("open");
			expect(cancel).not.toHaveBeenCalled();
			vi.useRealTimers();
			await bridge.resolveToolResults([
				{
					role: "toolResult",
					toolCallId: request.piToolCallId,
					toolName: "bash",
					content: [{ type: "text", text: "answer" }],
					isError: false,
					timestamp: Date.now(),
				},
			]);
			expect(await call).toMatchObject({ content: [{ type: "text", text: "answer" }] });
			expect(transitions).toEqual([true, false]);
			await vi.waitFor(() => expect(run.resources.kind).toBe("released"));
			expect(cancel).toHaveBeenCalledOnce();
		} finally {
			vi.useRealTimers();
			unsubscribe();
			await coordinator.release(run);
			await client.close().catch(() => undefined);
			await bridge.dispose();
		}
	});

	it("rejects a stranded call, clears pending state, and aborts active pi execution", async () => {
		vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "1");
		vi.stubEnv("PI_CURSOR_PI_BRIDGE_CALL_TIMEOUT_MS", "500");
		const pi = createBridgePiHarness({
			active: ["bash"],
			tools: [createBuiltinToolInfo("bash", Type.Object({ command: Type.String() }), "Run shell commands")],
		});
		const run = await registerCursorPiToolBridge(pi).createRun();
		const oldOwner = vi.fn<() => void>();
		const currentOwner = vi.fn<() => void>();
		const detachOldOwner = run.onPendingToolCallsChanged(oldOwner);
		const detachCurrentOwner = run.onPendingToolCallsChanged(currentOwner);
		detachOldOwner();
		const client = await connectTestBridgeClient(run);
		const queued = Promise.withResolvers<CursorPiBridgeToolRequest>();
		run.setOnToolRequest(queued.resolve);
		try {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			const callResult = client
				.callTool({ name: "pi__bash", arguments: { command: "sleep 30" } })
				.catch((error: unknown) => error);
			const request = await queued.promise;
			const abort = vi.fn<() => void>();
			await pi.runToolCall(
				{ type: "tool_call", toolCallId: request.piToolCallId, toolName: "bash", input: request.args },
				{ signal: new AbortController().signal, abort },
			);

			await vi.advanceTimersByTimeAsync(500);
			vi.useRealTimers();
			expect(await callResult).toBeInstanceOf(Error);
			expect(abort).toHaveBeenCalledOnce();
			expect(run.hasPendingPiToolCallId(request.piToolCallId)).toBe(false);
			expect(run.hasPendingToolCalls()).toBe(false);
			expect(oldOwner).not.toHaveBeenCalled();
			expect(currentOwner).toHaveBeenCalledTimes(2);
			detachCurrentOwner();
		} finally {
			vi.useRealTimers();
			await client.close().catch(() => undefined);
			await run.dispose();
		}
	});

	it("aborts active pi execution when the MCP client cancels CallTool", async () => {
		vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "1");
		const pi = createBridgePiHarness({
			active: ["bash"],
			tools: [createBuiltinToolInfo("bash", Type.Object({ command: Type.String() }), "Run shell commands")],
		});
		const run = await registerCursorPiToolBridge(pi).createRun();
		const client = await connectTestBridgeClient(run);
		try {
			const clientAbort = new AbortController();
			const callResult = client
				.callTool({ name: "pi__bash", arguments: { command: "sleep 30" } }, { signal: clientAbort.signal })
				.catch((error: unknown) => error);
			const request = await takeTestBridgeRequest(run);
			const abort = vi.fn<() => void>();
			await pi.runToolCall(
				{ type: "tool_call", toolCallId: request.piToolCallId, toolName: "bash", input: request.args },
				{ signal: new AbortController().signal, abort },
			);

			clientAbort.abort();

			expect(await callResult).toBeInstanceOf(Error);
			await vi.waitFor(() => expect(abort).toHaveBeenCalledOnce());
			expect(run.hasPendingPiToolCallId(request.piToolCallId)).toBe(false);
		} finally {
			await client.close().catch(() => undefined);
			await run.dispose();
		}
	});

	it("blocks a bridge tool event that reaches pi after its call expired", async () => {
		vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "1");
		vi.stubEnv("PI_CURSOR_PI_BRIDGE_CALL_TIMEOUT_MS", "500");
		const pi = createBridgePiHarness({
			active: ["bash"],
			tools: [createBuiltinToolInfo("bash", Type.Object({ command: Type.String() }), "Run shell commands")],
		});
		const run = await registerCursorPiToolBridge(pi).createRun();
		const client = await connectTestBridgeClient(run);
		const queued = Promise.withResolvers<CursorPiBridgeToolRequest>();
		run.setOnToolRequest(queued.resolve);
		try {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			const callResult = client
				.callTool({ name: "pi__bash", arguments: { command: "sleep 30" } })
				.catch((error: unknown) => error);
			const request = await queued.promise;
			await vi.advanceTimersByTimeAsync(500);
			vi.useRealTimers();
			expect(await callResult).toBeInstanceOf(Error);

			const event = {
				type: "tool_call",
				toolCallId: request.piToolCallId,
				toolName: "bash",
				input: request.args,
			} as const;
			expect(await pi.runToolCall(event)).toMatchObject({ block: true });
			// Saved sessions can still contain these older bridge IDs.
			expect(
				await pi.runToolCall({
					...event,
					toolCallId: "cursor-pi-bridge-run-c2417032-9686-40f2-bd3c-a763fbaa7693-tool-1",
				}),
			).toMatchObject({ block: true });
			expect(await pi.runToolCall({ ...event, toolCallId: "ordinary-tool-call" })).toBeUndefined();
		} finally {
			vi.useRealTimers();
			await client.close().catch(() => undefined);
			await run.dispose();
		}
	});

	it("does not let a superseded tool_call handler block the replacement bridge", async () => {
		vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "1");
		const pi = createBridgePiHarness({
			active: ["bash"],
			tools: [createBuiltinToolInfo("bash", Type.Object({ command: Type.String() }), "Run shell commands")],
		});
		registerCursorPiToolBridge(pi);
		const run = await registerCursorPiToolBridge(pi).createRun();
		const client = await connectTestBridgeClient(run);
		try {
			const callPromise = client.callTool({ name: "pi__bash", arguments: { command: "echo ok" } });
			const request = await takeTestBridgeRequest(run);

			const hookResult = await pi.runToolCall(
				{
					type: "tool_call",
					toolCallId: request.piToolCallId,
					toolName: "bash",
					input: request.args,
				},
				{
					signal: new AbortController().signal,
					abort: vi.fn<() => void>(),
				},
			);

			expect(hookResult).toBeUndefined();
			expect(run.hasPendingPiToolCallId(request.piToolCallId)).toBe(true);

			await run.resolveToolResultsFromContext({
				systemPrompt: "",
				messages: [
					{
						role: "toolResult",
						toolCallId: request.piToolCallId,
						toolName: "bash",
						content: [{ type: "text", text: "ok" }],
						isError: false,
						timestamp: 1,
					},
				],
			});
			await expect(callPromise).resolves.toMatchObject({
				content: [{ type: "text", text: "ok" }],
			});
		} finally {
			await client.close().catch(() => undefined);
			await run.dispose();
		}
	});

	it("aborts active pi execution when its bridge run is cancelled", async () => {
		vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "1");
		const pi = createBridgePiHarness({
			active: ["bash"],
			tools: [createBuiltinToolInfo("bash", Type.Object({ command: Type.String() }), "Run shell commands")],
		});
		const run = await registerCursorPiToolBridge(pi).createRun();
		const client = await connectTestBridgeClient(run);
		try {
			const callResult = client
				.callTool({ name: "pi__bash", arguments: { command: "sleep 30" } })
				.catch((error: unknown) => error);
			const request = await takeTestBridgeRequest(run);
			const abort = vi.fn<() => void>();
			await pi.runToolCall(
				{ type: "tool_call", toolCallId: request.piToolCallId, toolName: "bash", input: request.args },
				{ signal: new AbortController().signal, abort },
			);

			run.cancel("cancelled by test");

			expect(await callResult).toBeInstanceOf(Error);
			expect(abort).toHaveBeenCalledOnce();
		} finally {
			await client.close().catch(() => undefined);
			await run.dispose();
		}
	});

	it.each(["SIGINT", "context abort", "SIGINT with a failing abort callback"])(
		"settles the MCP call and stops Pi execution on %s",
		async (trigger) => {
			vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "1");
			const pi = createBridgePiHarness({ active: ["bash"], tools: [createBuiltinToolInfo("bash")] });
			const baseline = process.listenerCount("SIGINT");
			const run = await registerCursorPiToolBridge(pi).createRun();
			const client = await connectTestBridgeClient(run);
			const result = client
				.callTool({ name: "pi__bash", arguments: { command: "sleep 30" } })
				.catch((error: unknown) => error);
			const request = await takeTestBridgeRequest(run);
			const controller = new AbortController();
			const abort = vi.fn<() => void>(() => {
				if (trigger === "SIGINT with a failing abort callback") {
					throw new Error("abort callback failed");
				}
			});
			expect(
				await pi.runToolCall(
					{ type: "tool_call", toolCallId: request.piToolCallId, toolName: "bash", input: request.args },
					{ signal: controller.signal, abort },
				),
			).toBeUndefined();
			expect(process.listenerCount("SIGINT")).toBe(baseline + 1);

			if (trigger === "context abort") {
				controller.abort();
			} else {
				__testUtils.emitBridgeToolExecutionProcessAbortSignalForTests("SIGINT");
			}

			expect(await result).toBeInstanceOf(Error);
			expect(abort).toHaveBeenCalledOnce();
			expect(run.hasPendingToolCalls()).toBe(false);
			expect(process.listenerCount("SIGINT")).toBe(baseline);
		},
	);

	it("keeps the parent's registry and active tool call alive across child bind and shutdown (#217)", async () => {
		vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "1");
		const a = createBridgePiHarness({ active: ["bash"], tools: [createTestToolInfo("bash")] });
		const bridgeA = registerCursorPiToolBridge(a);
		const runA = await bridgeA.createRun();
		const clientA = await connectTestBridgeClient(runA);
		const abortA = vi.fn<() => void>();
		try {
			const pendingA = clientA.callTool({ name: "pi__bash", arguments: {} });
			const requestA = await takeTestBridgeRequest(runA);
			await a.runToolCall(
				{ type: "tool_call", toolCallId: requestA.piToolCallId, toolName: "bash", input: requestA.args },
				{ abort: abortA },
			);
			const b = createBridgePiHarness({ active: ["read"], tools: [createTestToolInfo("read")] });
			const bridgeB = registerCursorPiToolBridge(b);
			const runB = await bridgeB.createRun();
			const clientB = await connectTestBridgeClient(runB);
			try {
				const pendingB = clientB.callTool({ name: "pi__read", arguments: {} }).catch((error: unknown) => error);
				const requestB = await takeTestBridgeRequest(runB);
				const abortB = vi.fn<() => void>();
				await b.runToolCall(
					{ type: "tool_call", toolCallId: requestB.piToolCallId, toolName: "read", input: requestB.args },
					{ abort: abortB },
				);
				const queuedB = clientB.callTool({ name: "pi__read", arguments: {} }).catch((error: unknown) => error);
				await takeTestBridgeRequest(runB);
				await b.runSessionShutdown({ reason: "quit" });
				expect(runB.hasPendingToolCalls()).toBe(false);
				expect(await pendingB).toBeInstanceOf(Error);
				expect(await queuedB).toBeInstanceOf(Error);
				expect(abortB).toHaveBeenCalledOnce();
				expect(abortA).not.toHaveBeenCalled();
				const anotherRunA = await bridgeA.createRun();
				expect(anotherRunA.snapshot.tools.map((tool) => tool.piToolName)).toEqual(["bash"]);
				await anotherRunA.dispose();
				await runA.resolveToolResults([
					{
						role: "toolResult",
						toolCallId: requestA.piToolCallId,
						toolName: "bash",
						content: [{ type: "text", text: "parent result" }],
						isError: false,
						timestamp: 1,
					},
				]);
				expect(await pendingA).toMatchObject({ content: [{ type: "text", text: "parent result" }] });
				await a.runToolResult({
					type: "tool_result",
					toolCallId: requestA.piToolCallId,
					toolName: "bash",
					input: {},
					content: [],
					isError: false,
					details: undefined,
				});
			} finally {
				await clientB.close();
			}
		} finally {
			await a.runSessionShutdown({ reason: "quit" });
			await clientA.close();
		}
	});
});
