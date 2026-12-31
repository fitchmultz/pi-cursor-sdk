import { vi, type Mock } from "vitest";
import { asMockSdkAgent } from "./sdk-fixtures.js";
import { createCursorLiveRunCoordinator, type CursorLiveRun } from "../../src/cursor-live-run-coordinator.js";
import type { CursorPiToolBridgeRun } from "../../src/cursor-pi-tool-bridge.js";

export function makeBridgeRun(id: string, pendingPiToolCallIds: string[] = []): CursorPiToolBridgeRun {
	const pending = new Set(pendingPiToolCallIds);
	return {
		id,
		enabled: true,
		snapshot: { tools: [], mcpToolNameToPiToolName: new Map(), piToolNameToMcpToolName: new Map() },
		takeQueuedToolRequests: vi.fn<CursorPiToolBridgeRun["takeQueuedToolRequests"]>(() => []),
		resolveToolResults: vi.fn<CursorPiToolBridgeRun["resolveToolResults"]>().mockResolvedValue(undefined),
		resolveToolResultsFromContext: vi
			.fn<CursorPiToolBridgeRun["resolveToolResultsFromContext"]>()
			.mockResolvedValue(undefined),
		hasPendingToolCalls: () => pending.size > 0,
		onPendingToolCallsChanged: () => () => {},
		hasPendingPiToolCallId: vi.fn<CursorPiToolBridgeRun["hasPendingPiToolCallId"]>((piToolCallId: string) =>
			pending.has(piToolCallId),
		),
		isBridgeMcpToolCall: vi.fn<CursorPiToolBridgeRun["isBridgeMcpToolCall"]>(() => false),
		setOnToolRequest: vi.fn<CursorPiToolBridgeRun["setOnToolRequest"]>(),
		setDebugRecorder: vi.fn<CursorPiToolBridgeRun["setDebugRecorder"]>(),
		cancel: vi.fn<CursorPiToolBridgeRun["cancel"]>(),
		dispose: vi.fn<CursorPiToolBridgeRun["dispose"]>().mockResolvedValue(undefined),
	};
}

export function makeCoordinator(idleDisposeMs = 10): {
	coordinator: ReturnType<typeof createCursorLiveRunCoordinator>;
	deleteNativeToolDisplay: Mock<(id: string) => void>;
	abandonSessionAgent: Mock<(scopeKey: string | undefined) => Promise<void>>;
} {
	const deleteNativeToolDisplay = vi.fn<(id: string) => void>();
	const abandonSessionAgent = vi.fn<(scopeKey: string | undefined) => Promise<void>>().mockResolvedValue(undefined);
	const coordinator = createCursorLiveRunCoordinator({
		getScopeKey: () => "scope-1",
		getIdleDisposeMs: () => idleDisposeMs,
		deleteNativeToolDisplay,
		abandonSessionAgent,
	});
	return { coordinator, deleteNativeToolDisplay, abandonSessionAgent };
}

export function startRun(
	coordinator: ReturnType<typeof makeCoordinator>["coordinator"],
	options: {
		id?: string;
		scopeKey?: string;
		bridgeRun?: CursorPiToolBridgeRun;
		sessionBridgeRun?: CursorPiToolBridgeRun;
	} = {},
): CursorLiveRun {
	return coordinator.start({
		id: options.id ?? "cursor-replay-1",
		agent: asMockSdkAgent(),
		...(options.bridgeRun && { bridgeRun: options.bridgeRun }),
		...(options.sessionBridgeRun && { sessionBridgeRun: options.sessionBridgeRun }),
		...(options.scopeKey !== undefined && { sessionAgentScopeKey: options.scopeKey }),
		promptInputTokens: 12,
	});
}
