import type { AssistantMessage, Context, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, vi } from "vitest";
import { __testUtils as cursorProviderTestUtils } from "../../src/cursor-provider.js";
import {
	asMockCursorRun,
	createExtensionTestContext,
	deferredRunWait,
	isToolCallBlock,
	mockCreatedAgent,
	registerNativeToolDisplayForTest,
	resetCursorProviderTestState,
	toolResultMessage,
	type CursorDeltaHandler,
	type RegisteredTool,
} from "./cursor-provider-harness.js";
import { installCursorProviderVirtualTime } from "./cursor-provider-virtual-time.js";
import { required } from "./required.js";

export function installReplayTestState(): void {
	beforeEach(resetCursorProviderTestState);
	installCursorProviderVirtualTime();
	afterEach(async () => {
		try {
			await cursorProviderTestUtils.releaseAllPendingCursorLiveRunsForTests();
		} finally {
			vi.unstubAllEnvs();
		}
	});
}

export async function registerReplayTools(): Promise<RegisteredTool[]> {
	vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
	const tools: RegisteredTool[] = [];
	await registerNativeToolDisplayForTest(tools);
	return tools;
}

export function mockReplayRun(initialDeltas: (onDelta: CursorDeltaHandler) => void): {
	emit: (update: unknown) => void;
	finish: (result: string) => void;
} {
	const { wait, settle } = deferredRunWait();
	let onDelta: CursorDeltaHandler | undefined;
	const send = vi.fn(async (_message: unknown, options: { onDelta: CursorDeltaHandler }) => {
		onDelta = options.onDelta;
		initialDeltas(onDelta);
		return asMockCursorRun({ id: "run-1", agentId: "agent-1", status: "running", wait });
	});
	mockCreatedAgent({ send });
	return {
		emit: (update: unknown): void => required(onDelta)({ update }),
		finish: (result: string): void => settle({ id: "run-1", status: "finished", result }),
	};
}

export async function replayToolTurn(
	context: Context,
	assistant: AssistantMessage,
	tools: RegisteredTool[],
): Promise<{ call: ToolCall; result: Awaited<ReturnType<RegisteredTool["execute"]>>; message: ToolResultMessage }> {
	const call = required(assistant.content.find(isToolCallBlock), "Expected a replay tool call");
	const tool = required(
		tools.find(({ name }) => name === call.name),
		`Expected registered ${call.name} replay tool`,
	);
	const result = await tool.execute(call.id, call.arguments, undefined, undefined, createExtensionTestContext());
	const message = toolResultMessage(call, result, context.messages.length + 2);
	context.messages.push(assistant, message);
	return { call, result, message };
}
