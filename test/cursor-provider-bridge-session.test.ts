import { Type } from "typebox";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	resetCursorProviderTestState,
	mockedCreate,
	makeModel,
	makeContext,
	collectEvents,
	getDoneEvent,
	getErrorEvent,
	isToolCallBlock,
	getCreatedAgentOptions,
	registerBridgeForProviderTest,
	connectMcpClient,
	createBuiltinToolInfo,
	createTestToolInfo,
	type CursorDeltaHandler,
	type CursorStepHandler,
	mockCreatedAgent,
	asMockSdkAgent,
	asMockCursorRun,
	getPiToolsMcpUrlFromAgentCreateOptions,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";

describe("streamCursor session agent", () => {
	beforeEach(resetCursorProviderTestState);

	it("recreates the session agent on the next turn after a send error", async () => {
		const mockDispose = vi.fn().mockResolvedValue(undefined);
		let sendCallCount = 0;
		const mockSend = vi.fn().mockImplementation(async () => {
			sendCallCount += 1;
			if (sendCallCount === 1) {
				throw new Error("boom");
			}
			return asMockCursorRun({
				id: "run-2",
				agentId: "agent-2",
				status: "finished",
				wait: vi.fn().mockResolvedValue({ id: "run-2", status: "finished", result: "Recovered" }),
				cancel: vi.fn(),
				supports: () => true,
				unsupportedReason: () => undefined,
			});
		});
		mockedCreate.mockImplementation(async () => asMockSdkAgent({
			agentId: `agent-${mockedCreate.mock.calls.length + 1}`,
			send: mockSend,
			[Symbol.asyncDispose]: mockDispose,
		}));

		const errorEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(getErrorEvent(errorEvents).reason).toBe("error");
		expect(mockDispose).toHaveBeenCalledTimes(1);

		const recoveryEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(getDoneEvent(recoveryEvents).reason).toBe("stop");
		expect(mockedCreate).toHaveBeenCalledTimes(2);
		expect(mockSend).toHaveBeenCalledTimes(2);
		expect(mockDispose).toHaveBeenCalledTimes(1);
	});

	it("reuses the session agent and prefers current registry capabilities with real MCP catalog descriptions", async () => {
		process.env.PI_CURSOR_TOOL_MANIFEST = "1";
		const mockDispose = vi.fn().mockResolvedValue(undefined);
		// Owner-deployment registry fixtures, not official Pi builtins or a claim
		// about native delegation schemas. The bridge must retain supplied metadata.
		const tools = [
			createTestToolInfo("delegate", Type.Object({ task: Type.String() }), "Delegate work through Pi", ["Use the registered delegation contract."]),
			createTestToolInfo("agent_runs", Type.Object({ runId: Type.String() }), "Inspect Pi agent runs", ["Inspect the existing run before requesting more work."]),
		];
		registerBridgeForProviderTest({ active: tools.map((tool) => tool.name), tools });
		let catalogChecked = false;
		const mockSend = vi.fn().mockImplementation(async (message: { text?: string }) => {
			if (!catalogChecked) {
				const { client, transport } = await connectMcpClient(getPiToolsMcpUrlFromAgentCreateOptions(getCreatedAgentOptions()));
				try {
					const listed = await client.listTools();
					expect(listed.tools.map((tool) => tool.name)).toEqual(["pi__delegate", "pi__agent_runs"]);
					for (const [index, tool] of tools.entries()) {
						expect(listed.tools[index].inputSchema).toEqual(tool.parameters);
						expect(listed.tools[index].description).toContain(tool.description);
						expect(listed.tools[index].description).toContain(tool.promptGuidelines![0]);
						expect(listed.tools[index].description).toContain(`Call MCP name ${listed.tools[index].name} (pi tool: ${tool.name}).`);
					}
					catalogChecked = true;
				} finally {
					await client.close();
					await transport.close();
				}
			}
			expect(message.text).toContain("For MCP work and delegation, prefer matching exposed pi__* tools using their listed names, schemas, and prompt guidelines");
			expect(message.text).not.toMatch(/pi__subagent|pi__mcp\b/);
			return asMockCursorRun({
				id: "run-1",
				agentId: "agent-1",
				status: "finished",
				wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished", result: message.text ?? "" }),
				cancel: vi.fn(),
				supports: () => true,
				unsupportedReason: () => undefined,
			});
		});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: mockDispose,
		});

		const firstContext = makeContext();
		const firstEvents = await collectEvents(streamCursor(makeModel(), firstContext, { apiKey: "test-key" }));
		expect(firstEvents.at(-1), JSON.stringify(firstEvents.at(-1))).toMatchObject({ type: "done" });
		expect(mockDispose).not.toHaveBeenCalled();

		const followUpContext = makeContext();
		followUpContext.messages = [
			...firstContext.messages,
			{ role: "assistant", content: [{ type: "text", text: "Hi there." }], api: "cursor-sdk", provider: "cursor", model: "test-model", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: 2 },
			{ role: "user", content: "Follow up", timestamp: 3 },
		];
		const followUpEvents = await collectEvents(streamCursor(makeModel(), followUpContext, { apiKey: "test-key" }));
		expect(followUpEvents.at(-1), JSON.stringify(followUpEvents.at(-1))).toMatchObject({ type: "done" });

		expect(mockDispose).not.toHaveBeenCalled();
		expect(mockedCreate).toHaveBeenCalledTimes(1);
		expect(mockSend).toHaveBeenCalledTimes(2);
		const firstPrompt = mockSend.mock.calls[0]?.[0] as { text?: string };
		const secondPrompt = mockSend.mock.calls[1]?.[0] as { text?: string };
		expect(firstPrompt.text).toContain("Cursor SDK tool boundary:");
		expect(firstPrompt.text).toContain("User: Hello");
		expect(firstPrompt.text).toContain("pi__agent_runs, pi__delegate");
		expect(secondPrompt.text).toContain("User: Follow up");
		expect(secondPrompt.text).not.toContain("User: Hello");
		expect(secondPrompt.text).toContain("prefer matching exposed pi__* tools");
	});

	it("recreates the session agent when context diverges and sends a full bootstrap prompt", async () => {
		const mockDispose = vi.fn().mockResolvedValue(undefined);
		const mockSend = vi.fn().mockImplementation(async () => ({
			id: "run-1",
			agentId: "agent-1",
			status: "finished",
			wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished", result: "ok" }),
			cancel: vi.fn(),
			supports: () => true,
			unsupportedReason: () => undefined,
		}));
		mockedCreate.mockImplementation(async () => asMockSdkAgent({
			agentId: `agent-${mockedCreate.mock.calls.length + 1}`,
			send: mockSend,
			[Symbol.asyncDispose]: mockDispose,
		}));

		await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(mockDispose).not.toHaveBeenCalled();

		const divergentContext = makeContext();
		divergentContext.messages = [{ role: "user", content: "Hello edited", timestamp: 1 }];
		await collectEvents(streamCursor(makeModel(), divergentContext, { apiKey: "test-key" }));

		expect(mockedCreate).toHaveBeenCalledTimes(2);
		expect(mockDispose).toHaveBeenCalledTimes(1);
		const secondPrompt = mockSend.mock.calls[1]?.[0] as { text?: string };
		expect(secondPrompt.text).toContain("Cursor SDK tool boundary:");
		expect(secondPrompt.text).toContain("User: Hello edited");
	});

	it("recreates the session agent when branch-shrunk context diverges", async () => {
		const mockDispose = vi.fn().mockResolvedValue(undefined);
		const mockSend = vi.fn().mockImplementation(async () => ({
			id: "run-1",
			agentId: "agent-1",
			status: "finished",
			wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished", result: "ok" }),
			cancel: vi.fn(),
			supports: () => true,
			unsupportedReason: () => undefined,
		}));
		mockedCreate.mockImplementation(async () => asMockSdkAgent({
			agentId: `agent-${mockedCreate.mock.calls.length + 1}`,
			send: mockSend,
			[Symbol.asyncDispose]: mockDispose,
		}));

		const firstContext = makeContext();
		await collectEvents(streamCursor(makeModel(), firstContext, { apiKey: "test-key" }));

		const followUpContext = makeContext();
		followUpContext.messages = [
			...firstContext.messages,
			{
				role: "assistant",
				content: [{ type: "text", text: "Hi there." }],
				api: "cursor-sdk",
				provider: "cursor",
				model: "test-model",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "stop",
				timestamp: 2,
			},
			{ role: "user", content: "Follow up", timestamp: 3 },
		];
		await collectEvents(streamCursor(makeModel(), followUpContext, { apiKey: "test-key" }));

		const shrunkContext = makeContext();
		await collectEvents(streamCursor(makeModel(), shrunkContext, { apiKey: "test-key" }));

		expect(mockedCreate).toHaveBeenCalledTimes(2);
		expect(mockDispose).toHaveBeenCalledTimes(1);
		const thirdPrompt = mockSend.mock.calls[2]?.[0] as { text?: string };
		expect(thirdPrompt.text).toContain("Cursor SDK tool boundary:");
		expect(thirdPrompt.text).toContain("User: Hello");
	});

	it("recreates the session agent when the API key changes between turns", async () => {
		const mockSend = vi.fn().mockResolvedValue({
			id: "run-1",
			agentId: "agent-1",
			status: "finished",
			wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished" }),
			cancel: vi.fn(),
			supports: () => true,
			unsupportedReason: () => undefined,
		});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn().mockResolvedValue(undefined),
		});

		await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "key-a" }));
		await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "key-b" }));

		expect(mockedCreate).toHaveBeenCalledTimes(2);
	});

	it("reuses the session agent and refreshes bridge tools in place when Pi or MCP tools change", async () => {
		const mockDispose = vi.fn().mockResolvedValue(undefined);
		const initialTool = createTestToolInfo("mcp_alpha", Type.Object({ q: Type.String() }), "Alpha tool");
		const addedTool = createTestToolInfo("mcp_beta", Type.Object({ id: Type.String() }), "Beta tool");
		const activeTools = [initialTool.name];
		const allTools = [initialTool];
		registerBridgeForProviderTest({
			active: activeTools,
			tools: allTools,
		});
		const mockSend = vi.fn().mockImplementation(async (message: { text?: string }) =>
			asMockCursorRun({
				id: `run-${mockSend.mock.calls.length}`,
				agentId: "agent-1",
				status: "finished",
				wait: vi.fn().mockResolvedValue({ id: `run-${mockSend.mock.calls.length}`, status: "finished", result: message.text ?? "" }),
			}),
		);
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: mockDispose,
		});

		const firstContext = makeContext();
		const firstEvents = await collectEvents(streamCursor(makeModel(), firstContext, { apiKey: "test-key" }));
		expect(getDoneEvent(firstEvents).reason).toBe("stop");

		activeTools.push(addedTool.name);
		allTools.push(addedTool);

		const followUpContext = makeContext([
			...firstContext.messages,
			getDoneEvent(firstEvents).message,
			{ role: "user", content: "Use beta tool", timestamp: 3 },
		]);
		const followUpEvents = await collectEvents(streamCursor(makeModel(), followUpContext, { apiKey: "test-key" }));
		expect(getDoneEvent(followUpEvents).reason).toBe("stop");

		expect(mockedCreate).toHaveBeenCalledTimes(1);
		expect(mockDispose).not.toHaveBeenCalled();
		expect(mockSend).toHaveBeenCalledTimes(2);
		expect(mockSend.mock.calls[1]?.[0]?.text).not.toContain("Cursor SDK tool boundary:");
		expect(mockSend.mock.calls[1]?.[0]?.text).toContain("User: Use beta tool");
		expect(mockSend.mock.calls[1]?.[1]?.mcpServers?.pi_tools?.type).toBe("http");

		const { client, transport } = await connectMcpClient(getPiToolsMcpUrlFromAgentCreateOptions(getCreatedAgentOptions()));
		try {
			expect((await client.listTools()).tools.map((entry) => entry.name)).toEqual(["pi__mcp_alpha", "pi__mcp_beta"]);
		} finally {
			await client.close();
			await transport.close();
		}
	});

	it("rebinds bridge onToolRequest when reusing the session agent on a follow-up turn", async () => {
		process.env.PI_CURSOR_NATIVE_TOOL_DISPLAY = "1";
		process.env.PI_CURSOR_EXPOSE_BUILTIN_TOOLS = "1";
		registerBridgeForProviderTest({
			active: ["read"],
			tools: [createBuiltinToolInfo("read", Type.Object({ path: Type.String() }), "Read files")],
		});

		let turn2OnDelta: CursorDeltaHandler | undefined;
		let resolveTurn2Run: (result: { id: string; status: "finished"; result: string }) => void = () => {};
		let sendCallCount = 0;
		const mockSend = vi.fn().mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler; onStep: CursorStepHandler }) => {
			sendCallCount += 1;
			if (sendCallCount === 1) {
				opts.onDelta({ update: { type: "text-delta", text: "Hello" } });
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished", result: "Hello" }),
					cancel: vi.fn(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			}

			turn2OnDelta = opts.onDelta;
			return asMockCursorRun({
				id: "run-2",
				agentId: "agent-1",
				status: "running",
				wait: vi.fn(
					() =>
						new Promise<{ id: string; status: "finished"; result: string }>((resolve) => {
							resolveTurn2Run = resolve;
						}),
				),
				cancel: vi.fn(),
				supports: () => true,
				unsupportedReason: () => undefined,
			});
		});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn().mockResolvedValue(undefined),
		});

		const firstContext = makeContext();
		await collectEvents(streamCursor(makeModel("composer-2"), firstContext, { apiKey: "test-key" }));

		const followUpContext = makeContext();
		followUpContext.messages = [
			...firstContext.messages,
			{ role: "assistant", content: [{ type: "text", text: "Hello" }], api: "cursor-sdk", provider: "cursor", model: "test-model", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: 2 },
			{ role: "user", content: "Read README", timestamp: 3 },
		];

		const secondEventsPromise = collectEvents(streamCursor(makeModel("composer-2"), followUpContext, { apiKey: "test-key" }));
		await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));

		const createOptions = getCreatedAgentOptions();
		const { client, transport } = await connectMcpClient(getPiToolsMcpUrlFromAgentCreateOptions(createOptions));
		try {
			const readCallPromise = client.callTool({ name: "pi__read", arguments: { path: "README.md" } });
			turn2OnDelta?.({ update: { type: "tool-call-started", callId: "mcp-read", toolCall: { name: "mcp", args: { toolName: "pi__read" } } } });

			const secondEvents = await secondEventsPromise;
			const secondDone = getDoneEvent(secondEvents);
			const toolCalls = secondDone.message.content.filter(isToolCallBlock);

			expect(mockedCreate).toHaveBeenCalledTimes(1);
			expect(secondDone.reason).toBe("toolUse");
			expect(toolCalls).toHaveLength(1);
			expect(toolCalls[0]?.name).toBe("read");
			expect(toolCalls[0]?.arguments).toEqual({ path: "README.md" });

			const readToolResultMessage = {
				role: "toolResult" as const,
				toolCallId: toolCalls[0]!.id,
				toolName: "read",
				content: [{ type: "text" as const, text: "file contents" }],
				isError: false,
				timestamp: 4,
			};
			const replayContext = makeContext();
			replayContext.messages = [...followUpContext.messages, secondDone.message, readToolResultMessage];
			const replayEventsPromise = collectEvents(streamCursor(makeModel("composer-2"), replayContext, { apiKey: "test-key" }));
			await expect(readCallPromise).resolves.toMatchObject({ content: [{ type: "text", text: "file contents" }] });
			resolveTurn2Run({ id: "run-2", status: "finished", result: "Done reading." });
			const replayEvents = await replayEventsPromise;

			expect(getDoneEvent(replayEvents).reason).toBe("stop");
		} finally {
			await client.close().catch(() => undefined);
			await transport.close().catch(() => undefined);
		}
	});

	it("injects bootstrap callable-surface manifest into the first send when enabled", async () => {
		process.env.PI_CURSOR_TOOL_MANIFEST = "1";
		const mockSend = vi.fn().mockResolvedValue({
			id: "run-1",
			agentId: "agent-1",
			status: "finished",
			wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished", result: "ok" }),
			cancel: vi.fn(),
			supports: () => true,
			unsupportedReason: () => undefined,
		});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn().mockResolvedValue(undefined),
		});

		await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));

		const firstPrompt = mockSend.mock.calls[0]?.[0] as { text?: string };
		expect(firstPrompt.text).toContain("Callable tool surfaces this run:");
		expect(firstPrompt.text).toContain("Cursor SDK tool boundary:");
		expect(firstPrompt.text).toContain("See callable surfaces below.");
		expect(firstPrompt.text).toContain("Cursor host/MCP");
		expect(firstPrompt.text).not.toContain("pi__cursor_ask_question");
	});

	it("attaches the bridge when the first tool appears and reuses the agent for later tool changes", async () => {
		const alpha = createTestToolInfo("mcp_alpha", Type.Object({ q: Type.String() }), "Alpha tool");
		const beta = createTestToolInfo("mcp_beta", Type.Object({ id: Type.String() }), "Beta tool");
		const activeTools: string[] = [];
		registerBridgeForProviderTest({ active: activeTools, tools: [alpha, beta] });
		const mockSend = vi.fn().mockImplementation(async (message: { text?: string }) =>
			asMockCursorRun({
				id: `run-${mockSend.mock.calls.length}`,
				agentId: "agent-1",
				status: "finished",
				wait: vi.fn().mockResolvedValue({ id: `run-${mockSend.mock.calls.length}`, status: "finished", result: message.text ?? "" }),
			}),
		);
		mockedCreate.mockImplementation(async () => asMockSdkAgent({
			agentId: `agent-${mockedCreate.mock.calls.length}`,
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn().mockResolvedValue(undefined),
		}));

		const firstContext = makeContext();
		const firstEvents = await collectEvents(streamCursor(makeModel(), firstContext, { apiKey: "test-key" }));
		expect(getDoneEvent(firstEvents).reason).toBe("stop");
		expect(mockedCreate).toHaveBeenCalledTimes(1);
		expect(getCreatedAgentOptions(0)).not.toHaveProperty("mcpServers");

		activeTools.push(alpha.name);
		const secondContext = makeContext([
			...firstContext.messages,
			getDoneEvent(firstEvents).message,
			{ role: "user", content: "Use alpha", timestamp: 3 },
		]);
		const secondEvents = await collectEvents(streamCursor(makeModel(), secondContext, { apiKey: "test-key" }));
		expect(getDoneEvent(secondEvents).reason).toBe("stop");
		expect(mockedCreate).toHaveBeenCalledTimes(2);
		expect(getCreatedAgentOptions(1).mcpServers?.pi_tools?.type).toBe("http");

		activeTools.push(beta.name);
		const thirdContext = makeContext([
			...secondContext.messages,
			getDoneEvent(secondEvents).message,
			{ role: "user", content: "Use beta", timestamp: 5 },
		]);
		const thirdEvents = await collectEvents(streamCursor(makeModel(), thirdContext, { apiKey: "test-key" }));
		expect(getDoneEvent(thirdEvents).reason).toBe("stop");
		expect(mockedCreate).toHaveBeenCalledTimes(2);

		const { client, transport } = await connectMcpClient(getPiToolsMcpUrlFromAgentCreateOptions(getCreatedAgentOptions(1)));
		try {
			expect((await client.listTools()).tools.map((entry) => entry.name)).toEqual(["pi__mcp_alpha", "pi__mcp_beta"]);
		} finally {
			await client.close();
			await transport.close();
		}
	});
});
