import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Agent,
	type AgentCheckpointStore,
	type AgentMessage,
	createAgentPlatform,
	JsonlLocalAgentStore,
} from "@cursor/sdk";
import { assert, afterEach, describe, expect, it, vi } from "vitest";
import {
	collectCursorTranscriptWebToolCalls,
	countCursorAgentMessages,
} from "../src/cursor-agent-message-web-tools.js";

const fakeAgentMessage: AgentMessage = {
	type: "assistant",
	uuid: "agent-1:0",
	agent_id: "agent-1",
	message: {},
};

afterEach(() => {
	vi.restoreAllMocks();
});

describe("countCursorAgentMessages", () => {
	it("counts all 5000 turns when the installed SDK receives no limit or offset", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "cursor-message-count-"));
		try {
			const store = new JsonlLocalAgentStore(cwd);
			const { checkpointStore } = await createAgentPlatform({ localStore: store, workspaceRef: cwd });
			// Each list call creates a new store adapter. Supply only the decoded turns; the SDK handles pagination.
			const adapter: unknown = Object.getPrototypeOf(checkpointStore);
			function isConversationAdapter(value: unknown): value is Pick<AgentCheckpointStore, "getFullConversation"> {
				return (
					typeof value === "object" &&
					value !== null &&
					"getFullConversation" in value &&
					typeof value.getFullConversation === "function"
				);
			}
			assert.isOk(isConversationAdapter(adapter));
			const turns = Array.from({ length: 5000 }, (_, index) => ({
				agentConversationTurn: { requestId: String(index) },
			}));
			const read = vi.spyOn(adapter, "getFullConversation").mockResolvedValue({ turns });

			const page = await Agent.messages.list("agent-1", { runtime: "local", cwd, store, offset: 4096, limit: 2 });
			expect(page.map(({ message }) => message)).toEqual(turns.slice(4096, 4098));

			read.mockClear();
			await expect(countCursorAgentMessages("agent-1", cwd, store)).resolves.toBe(turns.length);
			expect(read).toHaveBeenCalledExactlyOnceWith("agent-1");
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	});

	it.each([0, 1])("reads %i messages from the default local store without pagination", async (messageCount) => {
		const messages = Array.from({ length: messageCount }, () => fakeAgentMessage);
		const list = vi.spyOn(Agent.messages, "list").mockResolvedValue(messages);

		await expect(countCursorAgentMessages("agent-1", "/repo")).resolves.toBe(messageCount);
		expect(list).toHaveBeenCalledExactlyOnceWith("agent-1", { runtime: "local", cwd: "/repo" });
	});
});

describe("collectCursorTranscriptWebToolCalls", () => {
	it.each([
		{
			name: "webSearch",
			toolCase: "webSearchToolCall",
			messageType: "user",
			uuid: "agent-1:7",
			args: { searchTerm: "Cursor IDE", toolCallId: "tool-1" },
			value: {
				references: [
					{
						title: "Web search results",
						url: "",
						chunk: "Links:\n1. [Cursor — Build Software with AI Agents](https://cursor.com/product)",
					},
				],
			},
			identity: "cursor-transcript:agent-1:7:webSearch:tool-1",
			text: "Links:\n1. [Cursor — Build Software with AI Agents](https://cursor.com/product)",
		},
		{
			name: "webFetch",
			toolCase: "webFetchToolCall",
			messageType: "assistant",
			uuid: "agent-1:8",
			args: { url: "https://example.com", toolCallId: "tool-fetch-1" },
			value: { content: [{ type: "text", text: "<title>Example Domain</title>" }] },
			identity: "cursor-transcript:agent-1:8:webFetch:tool-fetch-1",
			text: "<title>Example Domain</title>",
		},
	] as const)(
		"extracts protobuf-style Cursor $name calls from local agent messages",
		({ name, toolCase, messageType, uuid, args, value, identity, text }) => {
			const calls = collectCursorTranscriptWebToolCalls([
				{
					type: messageType,
					uuid,
					agent_id: "agent-1",
					message: {
						turn: {
							case: "agentConversationTurn",
							value: {
								steps: [
									{
										message: {
											case: "toolCall",
											value: {
												tool: {
													case: toolCase,
													value: {
														args,
														result: { result: { case: "success", value } },
													},
												},
											},
										},
									},
								],
							},
						},
					},
				},
			]);

			expect(calls).toHaveLength(1);
			assert.isDefined(calls[0]);
			expect(calls[0].identity).toBe(identity);
			expect(calls[0].toolCall).toEqual({
				name,
				args,
				result: { status: "success", value: { content: [{ type: "text", text }] } },
			});
		},
	);
});
