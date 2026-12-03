import { Type } from "typebox";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	resetCursorProviderTestState,
	mockedCreate,
	makeModel,
	makeContext,
	collectEvents,
	getDoneEvent,
	registerBridgeForProviderTest,
	connectMcpClient,
	createTestToolInfo,
	asMockSdkAgent,
	asMockCursorRun,
	getCursorPiBridgeMcpUrl,
	getPiToolsMcpUrlFromAgentCreateOptions,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";

type McpClientSession = Awaited<ReturnType<typeof connectMcpClient>>;

async function listToolNames(session: McpClientSession): Promise<string[]> {
	return (await session.client.listTools()).tools.map((tool) => tool.name);
}

describe("streamCursor pi_tools live discovery", () => {
	beforeEach(resetCursorProviderTestState);

	it("discovers current bridge tools on every send through the MCP config Cursor receives", async () => {
		const alpha = createTestToolInfo("mcp_alpha", Type.Object({ q: Type.String() }), "Alpha tool");
		const beta = createTestToolInfo("mcp_beta", Type.Object({ id: Type.String() }), "Beta tool");
		const activeTools = [alpha.name];
		registerBridgeForProviderTest({ active: activeTools, tools: [alpha, beta] });
		const agentLevelSessions: McpClientSession[] = [];
		const discovered: string[][] = [];
		const mockSend = vi.fn().mockImplementation(async (
			message: { text?: string },
			options?: { mcpServers?: Record<string, unknown> },
		) => {
			const agentLevelSession = agentLevelSessions[0];
			if (options?.mcpServers) {
				const perSendSession = await connectMcpClient(getCursorPiBridgeMcpUrl({ mcpServers: options.mcpServers }));
				try {
					discovered.push(await listToolNames(perSendSession));
				} finally {
					await perSendSession.client.close();
				}
			} else if (agentLevelSession) {
				discovered.push(await listToolNames(agentLevelSession));
			}
			const id = `run-${mockSend.mock.calls.length}`;
			return asMockCursorRun({
				id,
				agentId: "agent-1",
				status: "finished",
				wait: vi.fn().mockResolvedValue({ id, status: "finished", result: message.text ?? "" }),
			});
		});
		mockedCreate.mockImplementation(async (options) => {
			agentLevelSessions.push(await connectMcpClient(getPiToolsMcpUrlFromAgentCreateOptions(options)));
			return asMockSdkAgent({ agentId: "agent-1", send: mockSend });
		});

		try {
			const firstContext = makeContext();
			const firstEvents = await collectEvents(streamCursor(makeModel(), firstContext, { apiKey: "test-key" }));
			expect(getDoneEvent(firstEvents).reason).toBe("stop");

			activeTools.push(beta.name);
			const secondContext = makeContext([
				...firstContext.messages,
				getDoneEvent(firstEvents).message,
				{ role: "user", content: "Use beta", timestamp: 3 },
			]);
			const secondEvents = await collectEvents(streamCursor(makeModel(), secondContext, { apiKey: "test-key" }));
			expect(getDoneEvent(secondEvents).reason).toBe("stop");

			const thirdContext = makeContext([
				...secondContext.messages,
				getDoneEvent(secondEvents).message,
				{ role: "user", content: "Use alpha again", timestamp: 5 },
			]);
			const thirdEvents = await collectEvents(streamCursor(makeModel(), thirdContext, { apiKey: "test-key" }));
			expect(getDoneEvent(thirdEvents).reason).toBe("stop");

			expect(mockedCreate).toHaveBeenCalledTimes(1);
			expect(discovered).toEqual([
				["pi__mcp_alpha"],
				["pi__mcp_alpha", "pi__mcp_beta"],
				["pi__mcp_alpha", "pi__mcp_beta"],
			]);
			const [agentLevelSession] = agentLevelSessions;
			if (!agentLevelSession) throw new Error("Expected the agent-level MCP session");
			expect(await listToolNames(agentLevelSession)).toEqual(["pi__mcp_alpha", "pi__mcp_beta"]);
		} finally {
			await Promise.allSettled(agentLevelSessions.map((session) => session.client.close()));
		}
	});
});
