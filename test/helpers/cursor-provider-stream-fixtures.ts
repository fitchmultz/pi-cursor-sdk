import type { Run, SDKAgent, SDKUserMessage } from "@cursor/sdk";
import { vi, type Mock } from "vitest";
import { asMockCursorRun } from "./sdk-fixtures.js";

export function createMockProviderSend(options: Partial<Run> & { result?: string } = {}): Mock<SDKAgent["send"]> {
	const { id = "run-1", agentId = "agent-1", result, ...overrides } = options;
	return vi.fn<SDKAgent["send"]>().mockResolvedValue(
		asMockCursorRun({
			id,
			agentId,
			status: "finished",
			wait: async () => ({ id, status: "finished", ...(result !== undefined && { result }) }),
			...overrides,
		}),
	);
}

export function getSentProviderUserMessage(send: Mock<SDKAgent["send"]>): SDKUserMessage {
	const message = send.mock.calls[0]?.[0];
	if (typeof message !== "object") {
		throw new Error("Expected SDKUserMessage on first send");
	}
	return message;
}
