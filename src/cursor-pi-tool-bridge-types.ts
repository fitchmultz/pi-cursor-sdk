import type { McpServerConfig } from "@cursor/sdk";
import type { Context, ToolResultMessage } from "@earendil-works/pi-ai";
import type { Tool as McpTool } from "@modelcontextprotocol/server";
import type { CursorSdkEventDebugRecorder } from "./cursor-sdk-event-debug.js";
import type {
	ExtensionAPI,
	ExtensionHandler,
	SessionShutdownEvent,
	ToolCallEvent,
	ToolCallEventResult,
	ToolInfo,
	ToolResultEvent,
} from "@earendil-works/pi-coding-agent";

export type CursorPiToolBridgeSnapshotApi = Pick<ExtensionAPI, "getActiveTools" | "getAllTools">;

export type CursorPiToolBridgeExtensionApi = CursorPiToolBridgeSnapshotApi & {
	on: {
		(event: "tool_call", handler: ExtensionHandler<ToolCallEvent, ToolCallEventResult>): void;
		(event: "tool_result", handler: ExtensionHandler<ToolResultEvent>): void;
		(event: "session_shutdown", handler: ExtensionHandler<SessionShutdownEvent>): void;
	};
};

export type CursorPiMcpInputSchema = McpTool["inputSchema"];

export interface CursorPiBridgeToolDefinition {
	piToolName: string;
	mcpToolName: string;
	description: string;
	promptGuidelines?: ToolInfo["promptGuidelines"];
	inputSchema: CursorPiMcpInputSchema;
	sourceInfo: ToolInfo["sourceInfo"];
}

export interface CursorPiToolBridgeSnapshot {
	tools: CursorPiBridgeToolDefinition[];
	mcpToolNameToPiToolName: ReadonlyMap<string, string>;
	piToolNameToMcpToolName: ReadonlyMap<string, string>;
}

export interface CursorPiToolBridgeSnapshotOptions {
	exposeOverlappingBuiltins?: boolean;
}

export interface CursorPiBridgeToolRequest {
	runId: string;
	bridgeCallId: string;
	cursorMcpCallId?: string;
	piToolCallId: string;
	piToolName: string;
	mcpToolName: string;
	args: Record<string, unknown>;
}

export type CursorPiToolRequestHandler = (request: CursorPiBridgeToolRequest) => void;

export interface CursorPiToolBridgeRun {
	id: string;
	enabled: boolean;
	mcpServers?: Record<string, McpServerConfig>;
	snapshot: CursorPiToolBridgeSnapshot;
	takeQueuedToolRequests: () => CursorPiBridgeToolRequest[];
	resolveToolResults: (toolResults: readonly ToolResultMessage[]) => Promise<void>;
	resolveToolResultsFromContext: (context: Context) => Promise<void>;
	hasPendingPiToolCallId: (piToolCallId: string) => boolean;
	hasPendingToolCalls: () => boolean;
	/** Synchronous changes; observer errors cannot affect settlement. Returns an idempotent unsubscribe. */
	onPendingToolCallsChanged: (listener: () => void) => () => void;
	isBridgeMcpToolCall: (toolCall: unknown) => boolean;
	setOnToolRequest: (handler?: CursorPiToolRequestHandler) => void;
	setDebugRecorder: (recorder?: CursorSdkEventDebugRecorder) => void;
	cancel: (reason: string) => void;
	/** Idempotent; every call settles only after the run's shared transport and endpoint cleanup does. */
	dispose: () => Promise<void>;
}

export interface CursorPiToolBridge {
	isEnabled: () => boolean;
	getToolSurfaceSignature: () => string;
	createRun: (options?: CursorPiToolBridgeRunOptions) => Promise<CursorPiToolBridgeRun>;
	disposeAll: (reason?: string) => Promise<void>;
}

export interface CursorPiToolBridgeRunOptions {
	onToolRequest?: CursorPiToolRequestHandler | undefined;
	debugRecorder?: CursorSdkEventDebugRecorder | undefined;
}
