import { Agent, type AgentMessage } from "@cursor/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { collectCursorTranscriptWebToolCalls, countCursorAgentMessages } from "../src/cursor-agent-message-web-tools.js";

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
	it.each([0, 1, 5000])("counts %i local messages with one unbounded snapshot", async (messageCount) => {
		const messages = Array<AgentMessage>(messageCount).fill(fakeAgentMessage);
		const list = vi.spyOn(Agent.messages, "list").mockImplementation(async (_agentId, options) => {
			const offset = options?.offset ?? 0;
			return messages.slice(offset, options?.limit === undefined ? undefined : offset + options.limit);
		});

		await expect(countCursorAgentMessages("agent-1", "/repo")).resolves.toBe(messageCount);
		expect(list.mock.calls).toStrictEqual([["agent-1", { runtime: "local", cwd: "/repo" }]]);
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
				references: [{
					title: "Web search results",
					url: "",
					chunk: "Links:\n1. [Cursor — Build Software with AI Agents](https://cursor.com/product)",
				}],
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
	] as const)("extracts protobuf-style Cursor $name calls from local agent messages", ({ name, toolCase, messageType, uuid, args, value, identity, text }) => {
		const calls = collectCursorTranscriptWebToolCalls([{
			type: messageType,
			uuid,
			agent_id: "agent-1",
			message: {
				turn: {
					case: "agentConversationTurn",
					value: {
						steps: [{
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
						}],
					},
				},
			},
		}]);

		expect(calls).toHaveLength(1);
		expect(calls[0].identity).toBe(identity);
		expect(calls[0].toolCall).toEqual({
			name,
			args,
			result: { status: "success", value: { content: [{ type: "text", text }] } },
		});
	});
});
