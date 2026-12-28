import type { Run, SDKAgent, SDKUserMessage } from "@cursor/sdk";
import { vi } from "vitest";

async function* emptyRunStream(): ReturnType<Run["stream"]> {
	// Empty default stream for mocked runs.
}

function createDefaultRun(): Run {
	return {
		id: "run-1",
		agentId: "agent-1",
		status: "finished",
		cancel: vi.fn<Run["cancel"]>().mockResolvedValue(undefined),
		supports: () => true,
		unsupportedReason: () => undefined,
		stream: emptyRunStream,
		conversation: async () => [],
		wait: vi.fn<Run["wait"]>().mockResolvedValue({ id: "run-1", status: "finished" }),
		onDidChangeStatus: vi.fn<Run["onDidChangeStatus"]>(() => () => {}),
	};
}

export function asMockSdkAgent(agent: Partial<SDKAgent> = {}): SDKAgent {
	return {
		agentId: "agent-1",
		model: undefined,
		send: vi.fn<SDKAgent["send"]>(),
		close: vi.fn<SDKAgent["close"]>(),
		reload: vi.fn<SDKAgent["reload"]>().mockResolvedValue(undefined),
		[Symbol.asyncDispose]: vi.fn<SDKAgent[typeof Symbol.asyncDispose]>().mockResolvedValue(undefined),
		listArtifacts: vi.fn<SDKAgent["listArtifacts"]>().mockResolvedValue([]),
		downloadArtifact: vi.fn<SDKAgent["downloadArtifact"]>().mockResolvedValue(Buffer.alloc(0)),
		getUsage: vi.fn<SDKAgent["getUsage"]>(),
		summarize: vi.fn<SDKAgent["summarize"]>().mockResolvedValue(createDefaultRun()),
		...agent,
	};
}

export function asMockCursorRun(run: Pick<Run, "id" | "agentId" | "status" | "wait"> & Partial<Run>): Run {
	return {
		cancel: vi.fn<Run["cancel"]>().mockResolvedValue(undefined),
		supports: () => true,
		unsupportedReason: () => undefined,
		stream: emptyRunStream,
		conversation: async () => [],
		onDidChangeStatus: vi.fn<Run["onDidChangeStatus"]>(() => () => {}),
		...run,
	};
}

export function sdkUserMessageText(message: string | SDKUserMessage | undefined): string | undefined {
	return typeof message === "object" ? message.text : undefined;
}
