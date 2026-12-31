import { assert, describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Run, RunResult, SDKAgent } from "@cursor/sdk";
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
	getErrorEvent,
	hasEventType,
	isToolCallBlock,
	getCreatedAgentOptions,
	createPiHarness,
	registerBridgeForProviderTest,
	registerNativeToolDisplayForTest,
	deferredRunWait,
	connectMcpClient,
	createBuiltinToolInfo,
	createTestToolInfo,
	type CursorDeltaHandler,
	type CursorStepHandler,
	type RegisteredTool,
	mockCreatedAgent,
	asMockCursorRun,
	getPiToolsMcpUrlFromAgentCreateOptions,
} from "./helpers/cursor-provider-harness.js";
import { registerCursorQuestionTool } from "../src/cursor-question-tool.js";
import { createExtensionTestContext } from "./helpers/pi-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { __testUtils as cursorProviderTestUtils } from "../src/cursor-provider.js";
import { registerCursorRuntimeControls } from "../src/cursor-state.js";
import { registerCursorSessionScope } from "../src/cursor-session-scope.js";
import {
	registerCursorNativeToolDisplayState,
	__testUtils as nativeToolDisplayTestUtils,
} from "../src/cursor-native-tool-display-state.js";
import { convertPiContentToMcpContent } from "../src/cursor-pi-tool-bridge-mcp.js";

async function setCursorModeForBridgeTest(mode: "agent" | "plan"): Promise<void> {
	const pi = createPiHarness({ flagValues: { "cursor-mode": mode } });
	registerCursorSessionScope(pi);
	registerCursorRuntimeControls(pi);
	await pi.runSessionStart({ model: makeModel("composer-2") });
}

describe("MCP result content", () => {
	it("replaces non-image Pi media with metadata only, preserving text and images in order", () => {
		const image = { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" };
		expect(
			convertPiContentToMcpContent([
				{ type: "text", text: "Read files" },
				{ type: "audio", data: "UklGRg==", mimeType: "audio/wav" },
				image,
				{ type: "video", mimeType: "video/mp4", blobRef: "private-clip", note: "First frame" },
				{ type: "document", data: "JVBERg==", mimeType: "application/pdf", filename: "notes.pdf", note: "Page 1" },
			]),
		).toEqual([
			{ type: "text", text: "Read files" },
			{ type: "text", text: "[audio omitted: audio/wav]" },
			image,
			{ type: "text", text: "[video omitted: video/mp4, First frame]" },
			{ type: "text", text: "[document omitted: application/pdf, notes.pdf, Page 1]" },
		]);
	});

	it("safely stringifies unknown MCP content fallbacks", () => {
		const circular: Record<string, unknown> = {};
		circular["self"] = circular;
		const throwing = {
			toJSON: () => {
				throw new Error("boom");
			},
		};

		expect(convertPiContentToMcpContent([["unexpected", "block"], { custom: true }])).toEqual([
			{ type: "text", text: '["unexpected","block"]' },
			{ type: "text", text: '{"custom":true}' },
		]);
		expect(convertPiContentToMcpContent(undefined)).toEqual([{ type: "text", text: "" }]);
		expect(convertPiContentToMcpContent(BigInt(1))).toEqual([{ type: "text", text: "1" }]);
		expect(convertPiContentToMcpContent(circular)).toEqual([{ type: "text", text: "[object Object]" }]);
		expect(convertPiContentToMcpContent(throwing)).toEqual([{ type: "text", text: "[object Object]" }]);
	});
});

describe("streamCursor bridge MCP", () => {
	beforeEach(resetCursorProviderTestState);
	afterEach(async () => {
		vi.useRealTimers();
		vi.unstubAllEnvs();
		await cursorProviderTestUtils.releaseAllPendingCursorLiveRunsForTests();
	});

	it.each([
		[
			"run metadata",
			{
				id: "run-abc123456789",
				status: "error",
				result: "Cursor SDK run failed",
				durationMs: 900,
				model: { id: "composer-2.5" },
			},
			["model composer-2.5", "900ms"],
		],
		[
			"an explicit SDK error that cannot retry a dispatched prompt",
			{
				id: "run-1",
				status: "error",
				result: "MCP tool call timed out after 60s",
			},
			["Cursor SDK run interrupted"],
		],
	] as const)("surfaces live-run wait errors with %s", async (_label, result, expected) => {
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({ update: { type: "text-delta", text: "partial" } });
				return asMockCursorRun({
					id: result.id,
					agentId: "agent-1",
					status: "error",
					wait: vi.fn<Run["wait"]>().mockResolvedValue(result),
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
		});

		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const error = getErrorEvent(events);
		expect(error.reason).toBe("error");
		for (const detail of expected) {
			expect(error.error.errorMessage).toContain(detail);
		}
		expect(error.error.errorMessage).not.toBe("Cursor SDK run failed");
		expect(hasEventType(events, "done")).toBe(false);
	});

	it("rejects late bridge MCP calls after a successful live run is released", async () => {
		vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "1");
		registerBridgeForProviderTest({
			active: ["read"],
			tools: [createBuiltinToolInfo("read", Type.Object({ path: Type.String() }), "Read files")],
		});

		const mockSend = vi.fn<SDKAgent["send"]>().mockResolvedValue(
			asMockCursorRun({
				id: "run-1",
				agentId: "agent-1",
				status: "finished",
				wait: vi.fn<Run["wait"]>().mockResolvedValue({ id: "run-1", status: "finished", result: "Hello" }),
			}),
		);
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
		});

		await collectEvents(streamCursor(makeModel("composer-2"), makeContext(), { apiKey: "test-key" }));

		const createOptions = getCreatedAgentOptions();
		const { client, transport } = await connectMcpClient(getPiToolsMcpUrlFromAgentCreateOptions(createOptions));
		try {
			const callPromise = client.callTool({ name: "pi__read", arguments: { path: "README.md" } });
			const error = await callPromise.catch((callError: unknown) => callError);
			expect(error).toBeInstanceOf(Error);
			assert(error instanceof Error);
			expect(error.message).toMatch(/no active live run|MCP error/i);
		} finally {
			await client.close().catch(() => undefined);
			await transport.close().catch(() => undefined);
		}
	});

	it("redacts common secret-bearing fields in Cursor SDK error messages", async () => {
		const mockSend = vi
			.fn<SDKAgent["send"]>()
			.mockRejectedValue(
				new Error(
					'request failed {"apiKey":"super-secret-key-12345","token":"token-value","session_id":"session-value"} cookie: foo=bar; baz=qux',
				),
			);
		mockCreatedAgent({
			send: mockSend,
		});

		const stream = streamCursor(makeModel(), makeContext(), { apiKey: "super-secret-key-12345" });
		const events = await collectEvents(stream);

		const error = getErrorEvent(events);
		const message = error.error.errorMessage;
		expect(message).toContain('"apiKey":"[redacted]"');
		expect(message).toContain('"token":"[redacted]"');
		expect(message).toContain('"session_id":"[redacted]"');
		expect(message).toContain("cookie: [redacted]");
		expect(message).not.toContain("super-secret-key-12345");
		expect(message).not.toContain("token-value");
		expect(message).not.toContain("session-value");
		expect(message).not.toContain("foo=bar");
		expect(message).not.toContain("baz=qux");
	});

	it.each([
		{
			behavior: "overlapping built-ins by default",
			surface: "builtin",
			enabled: true,
			exposeBuiltins: false,
			advertised: false,
		},
		{
			behavior: "overlapping built-ins with opt-in",
			surface: "builtin",
			enabled: true,
			exposeBuiltins: true,
			advertised: true,
		},
		{ behavior: "disabled bridge", surface: "active", enabled: false, exposeBuiltins: false, advertised: false },
		{
			behavior: "empty active snapshot after filtering replay tools",
			surface: "replay",
			enabled: true,
			exposeBuiltins: false,
			advertised: false,
		},
	])(
		"exposes the right Agent.create MCP surface for $behavior",
		async ({ surface, enabled, exposeBuiltins, advertised }) => {
			vi.stubEnv("PI_CURSOR_PI_TOOL_BRIDGE", enabled ? undefined : "0");
			vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", exposeBuiltins ? "1" : undefined);
			const tool =
				surface === "builtin"
					? createBuiltinToolInfo("read")
					: createTestToolInfo(surface === "active" ? "custom_tool" : "cursor");
			const { pi } = registerBridgeForProviderTest({ active: [tool.name], tools: [tool] });
			if (surface === "replay") {
				registerCursorNativeToolDisplayState(pi);
				nativeToolDisplayTestUtils.registerNativeToolNameForTests(tool.name, pi);
			}
			mockCreatedAgent({
				send: async () =>
					asMockCursorRun({
						id: "run-1",
						agentId: "agent-1",
						status: "finished",
						wait: async () => ({ id: "run-1", status: "finished", result: "ok" }),
					}),
			});

			expect(
				getDoneEvent(await collectEvents(streamCursor(makeModel("composer-2"), makeContext(), { apiKey: "test-key" })))
					.reason,
			).toBe("stop");
			expect(getCreatedAgentOptions().mcpServers?.["pi_tools"]?.type).toBe(advertised ? "http" : undefined);
		},
	);

	it.each([undefined, "41"])(
		"rejects an API key switch before delivering bridge results and resumes the original plan run (team: %s)",
		async (teamId) => {
			const model = { ...makeModel("composer-2"), cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.5 } };
			await setCursorModeForBridgeTest("plan");
			vi.stubEnv("PI_CURSOR_TEAM_ID", teamId);
			vi.stubEnv("PI_CURSOR_SANDBOX", "off");
			vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
			vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "1");
			const registeredTools: RegisteredTool[] = [];
			await registerNativeToolDisplayForTest(registeredTools);
			registerBridgeForProviderTest({
				active: ["read", "bash"],
				tools: [
					createBuiltinToolInfo("read", Type.Object({ path: Type.String() }), "Read files"),
					createBuiltinToolInfo("bash", Type.Object({ command: Type.String() }), "Run commands"),
				],
			});

			let onDelta: CursorDeltaHandler | undefined;
			let onStep: CursorStepHandler | undefined;
			const { wait: runWait, settle: resolveRun } = deferredRunWait();
			const mockSend = vi
				.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler; onStep: CursorStepHandler }) => Promise<Run>>()
				.mockImplementation(async (_msg, opts) => {
					onDelta = opts.onDelta;
					onStep = opts.onStep;
					return asMockCursorRun({
						id: "run-1",
						agentId: "agent-1",
						status: "running",
						wait: runWait,
					});
				});
			mockCreatedAgent({
				agentId: "agent-1",
				send: mockSend,
			});

			const firstEventsPromise = collectEvents(streamCursor(model, makeContext(), { apiKey: "test-key" }));
			await vi.waitFor(() => expect(mockSend).toHaveBeenCalled());
			const createOptions = getCreatedAgentOptions();
			const { client, transport } = await connectMcpClient(getPiToolsMcpUrlFromAgentCreateOptions(createOptions));
			try {
				const readCallPromise = client.callTool({ name: "pi__read", arguments: { path: "README.md" } });
				const bashCallPromise = client.callTool({ name: "pi__bash", arguments: { command: "pwd" } });
				onDelta?.({
					update: {
						type: "tool-call-started",
						callId: "mcp-read",
						toolCall: { name: "mcp", args: { toolName: "pi__read" } },
					},
				});
				onDelta?.({
					update: {
						type: "tool-call-completed",
						callId: "mcp-read",
						toolCall: {
							name: "mcp",
							result: { status: "success", value: { content: "duplicate bridge replay should be suppressed" } },
						},
					},
				});
				onDelta?.({
					update: {
						type: "tool-call-started",
						callId: "mcp-read-step",
						toolCall: { name: "mcp", args: { toolName: "pi__read" } },
					},
				});
				onStep?.({
					step: {
						type: "toolCall",
						id: "mcp-read-step",
						message: {
							name: "mcp",
							result: { status: "success", value: { content: "duplicate bridge onStep replay should be suppressed" } },
						},
					},
				});
				onDelta?.({
					update: {
						type: "tool-call-started",
						callId: "mcp-bash-start-only",
						toolCall: { name: "mcp", args: { toolName: "pi__bash" } },
					},
				});

				const firstEvents = await firstEventsPromise;
				const firstDone = getDoneEvent(firstEvents);
				const toolCalls = firstDone.message.content.filter(isToolCallBlock);
				const trace = collectThinkingDeltas(firstEvents);

				expect(firstDone.reason).toBe("toolUse");
				expect(toolCalls.map((toolCall) => toolCall.name)).toEqual(["read", "bash"]);
				assert.isDefined(toolCalls[0]);
				assert.isDefined(toolCalls[1]);
				expect(toolCalls[0].id).not.toBe(toolCalls[1].id);
				expect(toolCalls[0].arguments).toEqual({ path: "README.md" });
				expect(toolCalls[1].arguments).toEqual({ command: "pwd" });
				expect(trace).not.toContain("duplicate bridge replay");
				expect(trace).not.toContain("duplicate bridge onStep");
				expect(trace).not.toContain("Cursor task:");
				expect(trace).not.toContain("Cursor MCP did not complete");
				expect(trace).not.toContain("Cursor tool started without a completion event");

				const readToolResultMessage = {
					role: "toolResult" as const,
					toolCallId: toolCalls[0].id,
					toolName: "read",
					content: [{ type: "text" as const, text: "file contents" }],
					isError: false,
					timestamp: 2,
				};
				const bashToolResultMessage = {
					role: "toolResult" as const,
					toolCallId: toolCalls[1].id,
					toolName: "bash",
					content: [{ type: "text" as const, text: "/repo" }],
					isError: false,
					timestamp: 3,
				};
				const replayContext = makeContext();
				replayContext.messages = [
					...replayContext.messages,
					firstDone.message,
					readToolResultMessage,
					bashToolResultMessage,
				];

				const rotated = await Promise.race([
					collectEvents(streamCursor(model, replayContext, { apiKey: "other-key" })),
					Promise.race([readCallPromise, bashCallPromise]).then(() => {
						throw new Error("Delivered a tool result across API keys");
					}),
				]);
				expect(getErrorEvent(rotated).error.errorMessage).toMatch(/API key changed.*\/cursor-abort/i);

				vi.stubEnv("PI_CURSOR_TEAM_ID", "42");
				const switched = await collectEvents(streamCursor(model, replayContext, { apiKey: "test-key" }));
				expect(getErrorEvent(switched).error.errorMessage).toMatch(/billing team changed.*\/cursor-abort/i);
				vi.stubEnv("PI_CURSOR_TEAM_ID", teamId);

				// Returning to the inherited policy must not feed results to a run created with sandboxing off.
				vi.stubEnv("PI_CURSOR_SANDBOX", undefined);
				const changed = await collectEvents(streamCursor(model, replayContext, { apiKey: "test-key" }));
				expect(getErrorEvent(changed).error.errorMessage).toMatch(/sandbox policy changed.*\/cursor-abort/i);
				vi.stubEnv("PI_CURSOR_SANDBOX", "off");
				// Keyless replay remains valid; a new send still requires credentials.
				const replayEventsPromise = collectEvents(
					streamCursor(model, replayContext, teamId !== undefined ? {} : { apiKey: "test-key" }),
				);
				await expect(readCallPromise).resolves.toMatchObject({ content: [{ type: "text", text: "file contents" }] });
				await expect(bashCallPromise).resolves.toMatchObject({ content: [{ type: "text", text: "/repo" }] });
				resolveRun({ id: "run-1", status: "finished", result: "Bridge complete." });
				const replayEvents = await replayEventsPromise;
				const replayText = collectTextDeltas(replayEvents);
				const replayDone = getDoneEvent(replayEvents);

				expect(mockedCreate).toHaveBeenCalledTimes(1);
				expect(mockedCreate).toHaveBeenCalledWith(expect.objectContaining({ mode: "plan" }));
				expect(createOptions.teamId).toBe(teamId !== undefined ? 41 : undefined);
				expect(mockSend).toHaveBeenCalledTimes(1);
				expect(mockSend.mock.calls[0]?.[1]).toMatchObject({ mode: "plan" });
				expect(runWait).toHaveBeenCalledTimes(1);
				expect(replayText).toBe("Bridge complete.");
				expect(replayDone.reason).toBe("stop");
				expect(firstDone.message.usage.input).toBeGreaterThan(0);
				expect(firstDone.message.usage.cost.total).toBe(0);
				expect(replayDone.message.usage.cost.total).toBeCloseTo(
					(replayDone.message.usage.input + replayDone.message.usage.output * 2) / 1_000_000,
					10,
				);
			} finally {
				await client.close().catch(() => undefined);
				await transport.close().catch(() => undefined);
			}
		},
	);

	it("keeps non-bridge Cursor MCP replay visible while suppressing only bridge MCP calls", async () => {
		registerBridgeForProviderTest({
			active: ["read"],
			tools: [createTestToolInfo("read", Type.Object({ path: Type.String() }), "Read files")],
		});
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({
					update: {
						type: "tool-call-completed",
						callId: "external-mcp",
						toolCall: {
							name: "mcp",
							args: { toolName: "external_search" },
							result: { status: "success", value: { content: "external result" } },
						},
					},
				});
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi.fn<Run["wait"]>().mockResolvedValue({ id: "run-1", status: "finished", result: "done" }),
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
		});

		const events = await collectEvents(streamCursor(makeModel("composer-2"), makeContext(), { apiKey: "test-key" }));
		const trace = collectThinkingDeltas(events);

		expect(trace).toContain("external_search");
		expect(trace).toContain("external result");
		expect(hasEventType(events, "toolcall_start")).toBe(false);
	});

	it("answers a real question after five minutes and continues the same SDK run", async () => {
		vi.stubEnv("PI_CURSOR_ASK_QUESTION", "1");
		cursorProviderTestUtils.setCursorNativeReplayIdleDisposeMs(300_000);
		const pi = createPiHarness();
		registerCursorQuestionTool(pi);
		const question = pi._tools.find((tool) => tool.name === "cursor_ask_question");
		assert.isDefined(question);
		registerBridgeForProviderTest({
			active: [question.name],
			tools: [createTestToolInfo(question.name, question.parameters, question.description)],
		});
		const { wait, settle: finishRun } = deferredRunWait();
		const cancel = vi.fn<Run["cancel"]>();
		const send = vi.fn<SDKAgent["send"]>().mockResolvedValue(
			asMockCursorRun({
				id: "run-question",
				agentId: "agent-question",
				status: "running",
				wait,
				cancel,
			}),
		);
		mockCreatedAgent({
			agentId: "agent-question",
			send,
		});
		const first = collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
		const { client, transport } = await connectMcpClient(
			getPiToolsMcpUrlFromAgentCreateOptions(getCreatedAgentOptions()),
		);
		try {
			const { tools } = await client.listTools();
			const optionItems = { anyOf: [{ type: "string" }, { type: "object", additionalProperties: false }] };
			expect(tools.find((tool) => tool.name === "pi__cursor_ask_question")?.inputSchema).toMatchObject({
				additionalProperties: false,
				properties: {
					question: { type: "string" },
					options: { items: optionItems },
					questions: {
						items: {
							additionalProperties: false,
							properties: { question: { type: "string" }, options: { items: optionItems } },
						},
					},
				},
			});
			vi.useFakeTimers();
			const mcp = client.callTool(
				{
					name: "pi__cursor_ask_question",
					arguments: { question: "Pick one", options: ["Yes", "No"], allowCustom: false },
				},
				{ timeout: 600_000 },
			);
			// Baseline causal probes can reject before the assertion fails.
			const mcpOutcome = mcp.then(
				(value) => ({ ok: true as const, value }),
				(error: unknown) => ({ ok: false as const, error }),
			);
			let firstEvents: Awaited<typeof first> | undefined;
			const firstSettled = first.then((events) => {
				firstEvents = events;
				return events;
			});
			await vi.waitFor(() => expect(firstEvents).toBeDefined());
			const firstDone = getDoneEvent(await firstSettled);
			const call = firstDone.message.content.find(isToolCallBlock);
			assert.isDefined(call);
			let answer = (_value: string) => {};
			const ctx = createExtensionTestContext({ hasUI: true });
			const select = vi.fn<typeof ctx.ui.select>(
				() =>
					new Promise<string>((resolve) => {
						answer = resolve;
					}),
			);
			ctx.ui.select = select;
			const result = question.execute(call.id, call.arguments, undefined, undefined, ctx);
			expect(select).toHaveBeenCalledOnce();
			await vi.advanceTimersByTimeAsync(300_001);
			expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(1);
			expect(cancel).not.toHaveBeenCalled();
			vi.useRealTimers();
			answer("Yes");
			const response = await result;
			const context = makeContext();
			context.messages.push(firstDone.message, {
				role: "toolResult",
				toolCallId: call.id,
				toolName: question.name,
				content: response.content,
				isError: false,
				timestamp: 2,
			});
			const resumed = collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" }));
			expect(await mcpOutcome).toMatchObject({
				ok: true,
				value: { content: [{ type: "text", text: "User answered: Yes" }] },
			});
			finishRun({ id: "run-question", status: "finished", result: "Answer accepted" });
			expect(getDoneEvent(await resumed).reason).toBe("stop");
			expect(send).toHaveBeenCalledOnce();
			expect(mockedCreate).toHaveBeenCalledOnce();
			expect(cancel).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
			await cursorProviderTestUtils.releaseAllPendingCursorLiveRunsForTests();
			await client.close().catch(() => undefined);
			await transport.close().catch(() => undefined);
		}
	});

	it.each([
		{ cleanup: "explicit release", advanceMs: 0 },
		{ cleanup: "bridge deadline", advanceMs: 500 },
	] as const)(
		"protects pending bridge MCP waits until $cleanup and still abandons the session agent",
		async ({ cleanup, advanceMs }) => {
			vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "1");
			cursorProviderTestUtils.setCursorNativeReplayIdleDisposeMs(1);
			if (cleanup === "bridge deadline") {
				vi.stubEnv("PI_CURSOR_PI_BRIDGE_CALL_TIMEOUT_MS", "500");
			}
			registerBridgeForProviderTest({
				active: ["read"],
				tools: [createTestToolInfo("read", Type.Object({ path: Type.String() }), "Read files")],
			});
			const mockDispose = vi.fn<SDKAgent[typeof Symbol.asyncDispose]>().mockResolvedValue(undefined);
			const runWait = vi.fn<() => Promise<RunResult>>(() => new Promise<RunResult>(() => {}));
			const mockSend = vi.fn<SDKAgent["send"]>().mockResolvedValue(
				asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "running",
					wait: runWait,
				}),
			);
			mockCreatedAgent({
				agentId: "agent-1",
				send: mockSend,
				[Symbol.asyncDispose]: mockDispose,
			});

			const firstEventsPromise = collectEvents(
				streamCursor(makeModel("composer-2"), makeContext(), { apiKey: "test-key" }),
			);
			await vi.waitFor(() => expect(mockSend).toHaveBeenCalled());
			const createOptions = getCreatedAgentOptions();
			const { client, transport } = await connectMcpClient(getPiToolsMcpUrlFromAgentCreateOptions(createOptions));
			try {
				vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
				const callErrorPromise = client
					.callTool({ name: "pi__read", arguments: { path: "README.md" } })
					.catch((error: unknown) => error);
				const firstEvents = await firstEventsPromise;
				const firstDone = getDoneEvent(firstEvents);

				expect(firstDone.reason).toBe("toolUse");
				expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(1);

				await vi.advanceTimersByTimeAsync(20);
				expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(1);
				expect(mockDispose).not.toHaveBeenCalled();
				await vi.advanceTimersByTimeAsync(advanceMs);
				vi.useRealTimers();
				if (cleanup === "explicit release") {
					await cursorProviderTestUtils.releaseAllPendingCursorLiveRunsForTests();
				}
				const error = await callErrorPromise;
				await vi.waitFor(() => expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0));
				expect(error).toBeInstanceOf(Error);
				assert(error instanceof Error);
				expect(error.message).toMatch(
					cleanup === "bridge deadline" ? /timed out|MCP error/i : /disposed|cancelled|released|MCP error/i,
				);
				await vi.waitFor(() => expect(mockDispose).toHaveBeenCalledTimes(1));
			} finally {
				vi.useRealTimers();
				await client.close().catch(() => undefined);
				await transport.close().catch(() => undefined);
			}
		},
	);

	it("surfaces incomplete external Cursor tools as transcript traces in bridge-only live runs", async () => {
		vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "1");
		registerBridgeForProviderTest({
			active: ["read"],
			tools: [createBuiltinToolInfo("read", Type.Object({ path: Type.String() }), "Read files")],
		});

		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { name: "mcp", args: { toolName: "demo" } },
						callId: "c-incomplete",
					},
				});
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi.fn<Run["wait"]>().mockResolvedValue({ id: "run-1", status: "finished", result: "done" }),
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
		});

		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const trace = collectThinkingDeltas(events);

		expect(hasEventType(events, "toolcall_start")).toBe(false);
		expect(trace).toContain("Cursor MCP did not complete");
		expect(trace).toContain("missing completion");
	});
});
