import { afterEach, expect, vi, type Mock } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const originalFetch = globalThis.fetch;

afterEach(() => {
	vi.unstubAllGlobals();
});

const sdkMocks = vi.hoisted(() => ({
	configure: vi.fn<typeof Cursor.configure>(),
	create: vi.fn<typeof Agent.create>(),
	resume: vi.fn<typeof Agent.resume>(),
	messagesList: vi.fn<typeof Agent.messages.list>(),
	dispose: vi.fn<() => Promise<void>>(),
}));

// Mock @cursor/sdk before importing the module under test
vi.mock("@cursor/sdk", () => {
	const mockCancel = vi.fn().mockResolvedValue(undefined);
	const mockDispose = sdkMocks.dispose.mockResolvedValue(undefined);
	const mockConfigure = sdkMocks.configure;

	const mockAgent: SDKAgent = {
		agentId: "agent-1",
		model: undefined,
		send: vi.fn<SDKAgent["send"]>(),
		close: vi.fn<SDKAgent["close"]>(),
		reload: vi.fn<SDKAgent["reload"]>().mockResolvedValue(undefined),
		listArtifacts: vi.fn<SDKAgent["listArtifacts"]>().mockResolvedValue([]),
		downloadArtifact: vi.fn<SDKAgent["downloadArtifact"]>().mockResolvedValue(Buffer.alloc(0)),
		getUsage: vi.fn<SDKAgent["getUsage"]>(),
		summarize: vi.fn<SDKAgent["summarize"]>(),
		[Symbol.asyncDispose]: mockDispose,
	};
	const mockPlatform = {
		checkpointStore: {
			loadLatest: vi.fn().mockResolvedValue(undefined),
		},
	};
	sdkMocks.create.mockResolvedValue(mockAgent);
	sdkMocks.resume.mockResolvedValue(mockAgent);
	sdkMocks.messagesList.mockResolvedValue([]);

	return {
		Cursor: {
			configure: mockConfigure,
		},
		Agent: {
			create: sdkMocks.create,
			resume: sdkMocks.resume,
			messages: {
				list: sdkMocks.messagesList,
			},
		},
		createAgentPlatform: vi.fn().mockResolvedValue(mockPlatform),
		_mockAgent: mockAgent,
		_mockCancel: mockCancel,
		_mockConfigure: mockConfigure,
		_mockDispose: mockDispose,
		_mockPlatform: mockPlatform,
	};
});

import {
	createAgentPlatform,
	type Agent,
	type Cursor,
	type ModelListItem,
	type RunResult,
	type SDKAgent,
} from "@cursor/sdk";
import { __testUtils as cloudLifecycleJournalTestUtils } from "../../src/cursor-cloud-lifecycle-journal.js";
import {
	__testUtils as cloudLifecycleTestUtils,
	registerCursorCloudLifecycleLedger,
} from "../../src/cursor-cloud-lifecycle.js";
import { __testUtils as cursorSessionScopeTestUtils } from "../../src/cursor-session-scope.js";
import { __testUtils as cursorSessionResumeTestUtils } from "../../src/cursor-session-agent-resume.js";
import { __testUtils as cursorSessionLineageTestUtils } from "../../src/cursor-session-agent-lineage.js";
import { __testUtils as cursorStateTestUtils } from "../../src/cursor-state.js";
import { __testUtils as cursorHttp1TestUtils } from "../../src/cursor-http1.js";
import { CURSOR_HTTP1_ENV } from "../../src/cursor-config.js";
import { type streamCursor, __testUtils as cursorProviderTestUtils } from "../../src/cursor-provider.js";
import {
	registerCursorPiToolBridge,
	__testUtils as cursorPiToolBridgeTestUtils,
} from "../../src/cursor-pi-tool-bridge.js";
import { __testUtils as modelDiscoveryTestUtils } from "../../src/model-discovery.js";
import { __testUtils as nativeToolDisplayTestUtils } from "../../src/cursor-native-tool-display-state.js";
import {
	registerCursorNativeToolDisplay,
	type CursorNativeToolDisplayExtensionApi,
} from "../../src/cursor-native-tool-display-registration.js";
import type { AssistantMessage, AssistantMessageEvent, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { defineTool, type ExtensionAPI, type ToolInfo } from "@earendil-works/pi-coding-agent";
import { installCursorSessionStoreMock } from "./cursor-session-store.js";
import {
	collectAssistantEvents,
	createBridgePiHarness,
	createBuiltinToolInfo,
	createPiHarness,
	getCursorPiBridgeMcpUrl,
	type ExtensionContextOverrides,
	type RegisteredTool,
} from "./pi-harness.js";

export {
	collectAssistantEvents,
	createBridgePiHarness,
	createBuiltinToolInfo,
	createExtensionCommandContext,
	createExtensionTestContext,
	createPiHarness,
	createTestToolInfo,
	getCursorPiBridgeMcpUrl,
	makeAssistantMessage,
	makeContext,
	makeModel,
	type ExtensionContextOverrides,
	type RegisteredTool,
} from "./pi-harness.js";

import { asMockCursorRun, asMockSdkAgent, sdkUserMessageText } from "./sdk-fixtures.js";

export { asMockCursorRun, asMockSdkAgent, sdkUserMessageText };

// Access the mocks via the module
export const mockedCreate = sdkMocks.create;
export const mockedResume = sdkMocks.resume;
export const mockedMessagesList = sdkMocks.messagesList;
export const mockedConfigureCursor = sdkMocks.configure;
export const mockedCreateAgentPlatform = vi.mocked(createAgentPlatform, { partial: true });

export type MockSdkAgent = Awaited<ReturnType<typeof Agent.create>>;

export function mockCreatedAgent(agent: Pick<MockSdkAgent, "send"> & Partial<Omit<MockSdkAgent, "send">>): void {
	mockedCreate.mockResolvedValue(asMockSdkAgent(agent));
}

/** A run's `wait()` that stays pending, like a still-working SDK run, until the test settles it. */
export function deferredRunWait(): { wait: Mock<() => Promise<RunResult>>; settle: (result: RunResult) => void } {
	const result = Promise.withResolvers<RunResult>();
	return { wait: vi.fn(() => result.promise), settle: result.resolve };
}

/** Emits the start/completion pair shared by the replay fixtures. */
export function emitCompletedSdkToolCall(
	onDelta: CursorDeltaHandler,
	call: { callId: string; name: string; args: unknown; value: unknown; modelCallId?: string },
): void {
	onDelta({
		update: {
			type: "tool-call-started",
			toolCall: { name: call.name, args: call.args },
			callId: call.callId,
			modelCallId: call.modelCallId,
		},
	});
	onDelta({
		update: {
			type: "tool-call-completed",
			toolCall: { name: call.name, result: { status: "success", value: call.value } },
			callId: call.callId,
			modelCallId: call.modelCallId,
		},
	});
}

/** Pi's toolResult message for a native tool call Pi executed successfully. */
export function toolResultMessage(
	toolCall: ToolCall,
	result: { content: ToolResultMessage["content"]; details?: ToolResultMessage["details"] },
	timestamp: number,
): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: toolCall.id,
		toolName: toolCall.name,
		content: result.content,
		...(result.details !== undefined && { details: result.details }),
		isError: false,
		timestamp,
	};
}

export function getPiToolsMcpUrlFromAgentCreateOptions(options: CursorAgentCreateOptions): string {
	if (!options.mcpServers?.["pi_tools"]) {
		throw new Error("Expected pi_tools MCP server in Agent.create options");
	}
	return getCursorPiBridgeMcpUrl({ mcpServers: options.mcpServers });
}

export function textFromToolResultBlock(block: ToolResultMessage["content"][number] | undefined): string {
	return block?.type === "text" ? block.text : "";
}

export function registerBridgeForProviderTest(options: { active: string[]; tools: ToolInfo[] }): {
	pi: ReturnType<typeof createBridgePiHarness>;
	runSessionShutdown: ReturnType<typeof createBridgePiHarness>["runSessionShutdown"];
} {
	const pi = createBridgePiHarness(options);
	registerCursorPiToolBridge(pi);
	return { pi, runSessionShutdown: pi.runSessionShutdown.bind(pi) };
}

export async function connectMcpClient(url: string): Promise<{
	client: Client;
	transport: StreamableHTTPClientTransport;
}> {
	const client = new Client({ name: "pi-cursor-sdk-provider-test", version: "1.0.0" });
	const transport = new StreamableHTTPClientTransport(new URL(url));
	await client.connect(transport);
	return { client, transport };
}

export async function collectEvents(stream: ReturnType<typeof streamCursor>): Promise<AssistantMessageEvent[]> {
	return collectAssistantEvents(stream);
}

export type AssistantStreamEventType = AssistantMessageEvent["type"];
export type AssistantStreamEvent<TType extends AssistantStreamEventType> = Extract<
	AssistantMessageEvent,
	{ type: TType }
>;
export type CursorDeltaHandler = (event: { update: unknown }) => void;
export type CursorStepHandler = (event: { step: unknown }) => void;
export type CursorToolStreamEventType = "toolcall_start" | "toolcall_delta" | "toolcall_end";

export const CURSOR_TOOL_STREAM_EVENT_TYPES = new Set<AssistantStreamEventType>([
	"toolcall_start",
	"toolcall_delta",
	"toolcall_end",
]);

export function isEventType<TType extends AssistantStreamEventType>(
	event: AssistantMessageEvent,
	type: TType,
): event is AssistantStreamEvent<TType> {
	return event.type === type;
}

export function collectTextDeltas(events: readonly AssistantMessageEvent[]): string {
	return events
		.filter((event): event is AssistantStreamEvent<"text_delta"> => isEventType(event, "text_delta"))
		.map((event) => event.delta)
		.join("");
}

export function collectThinkingDeltas(events: readonly AssistantMessageEvent[]): string {
	return events
		.filter((event): event is AssistantStreamEvent<"thinking_delta"> => isEventType(event, "thinking_delta"))
		.map((event) => event.delta)
		.join("");
}

export function getRequiredEvent<TType extends AssistantStreamEventType>(
	events: readonly AssistantMessageEvent[],
	type: TType,
): AssistantStreamEvent<TType> {
	const event = events.find((candidate): candidate is AssistantStreamEvent<TType> => isEventType(candidate, type));
	if (!event) {
		throw new Error(`Expected ${type} event`);
	}
	return event;
}

export function getEventsOfType<TType extends AssistantStreamEventType>(
	events: readonly AssistantMessageEvent[],
	type: TType,
): AssistantStreamEvent<TType>[] {
	return events.filter((event): event is AssistantStreamEvent<TType> => isEventType(event, type));
}

export function hasEventType(events: readonly AssistantMessageEvent[], type: AssistantStreamEventType): boolean {
	return events.some((event) => event.type === type);
}

export function isCursorToolStreamEvent(
	event: AssistantMessageEvent,
): event is AssistantStreamEvent<CursorToolStreamEventType> {
	return CURSOR_TOOL_STREAM_EVENT_TYPES.has(event.type);
}

export function getDoneEvent(events: readonly AssistantMessageEvent[]): AssistantStreamEvent<"done"> {
	return getRequiredEvent(events, "done");
}

export function getErrorEvent(events: readonly AssistantMessageEvent[]): AssistantStreamEvent<"error"> {
	return getRequiredEvent(events, "error");
}

export function getTextEndEvent(events: readonly AssistantMessageEvent[]): AssistantStreamEvent<"text_end"> {
	return getRequiredEvent(events, "text_end");
}

export function isToolCallBlock(block: AssistantMessage["content"][number]): block is ToolCall {
	return block.type === "toolCall";
}

export type CursorAgentCreateOptions = NonNullable<Parameters<typeof Agent.create>[0]>;
export type CursorAgentPlatformForTest = Partial<Awaited<ReturnType<typeof createAgentPlatform>>> & {
	checkpointStore: Awaited<ReturnType<typeof createAgentPlatform>>["checkpointStore"];
};

export function getCreatedAgentOptions(callIndex = 0): CursorAgentCreateOptions {
	const options = mockedCreate.mock.calls[callIndex]?.[0];
	if (!options) {
		throw new Error(`Expected Agent.create call ${callIndex}`);
	}
	return options;
}

export function createMockAgentPlatform(
	loadLatest: CursorAgentPlatformForTest["checkpointStore"]["loadLatest"] = vi.fn().mockResolvedValue(undefined),
): CursorAgentPlatformForTest {
	return {
		checkpointStore: {
			loadLatest,
			saveCheckpoint: vi.fn().mockResolvedValue({ blobId: "checkpoint-1", storeKind: "test" }),
			getBlobStore: vi.fn().mockResolvedValue({}),
			getFullConversation: vi.fn().mockResolvedValue({}),
		},
	};
}

export interface NativeToolDisplayTestPi {
	getActiveTools: ExtensionAPI["getActiveTools"];
	setActiveTools: ExtensionAPI["setActiveTools"];
	runTurnStart: (ctxOverrides?: ExtensionContextOverrides) => Promise<void>;
}

export async function createNativeToolDisplayPiForTest(
	registeredTools: RegisteredTool[] = [],
): Promise<NativeToolDisplayTestPi> {
	const pi = createPiHarness({
		initialTools: ["read", "bash", "grep", "find", "ls", "edit", "write", "cursor"].map((name) =>
			createBuiltinToolInfo(name),
		),
	});
	const nativePi: CursorNativeToolDisplayExtensionApi = {
		on: pi.on,
		registerTool: (tool) => {
			registeredTools.push(defineTool(tool));
			pi.registerTool(tool);
		},
		getAllTools: pi.getAllTools,
		getSettings: pi.getSettings,
		getActiveTools: pi.getActiveTools,
		setActiveTools: pi.setActiveTools,
	};
	registerCursorNativeToolDisplay(nativePi);
	await pi.runSessionStart({ hasUI: false });
	return {
		getActiveTools: () => pi.getActiveTools(),
		setActiveTools: (toolNames) => {
			pi.setActiveTools(toolNames);
		},
		runTurnStart: (ctxOverrides = {}) => pi.runTurnStart({ hasUI: false, ...ctxOverrides }),
	};
}

export async function registerNativeToolDisplayForTest(registeredTools: RegisteredTool[]): Promise<void> {
	await createNativeToolDisplayPiForTest(registeredTools);
}

export const cursorModelItems: ModelListItem[] = [
	{
		id: "gpt-5.5",
		displayName: "GPT-5.5",
		parameters: [
			{ id: "context", displayName: "Context", values: [{ value: "1m" }, { value: "272k" }] },
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [{ value: "none" }, { value: "low" }, { value: "medium" }, { value: "high" }, { value: "extra-high" }],
			},
			{ id: "fast", displayName: "Fast", values: [{ value: "false" }, { value: "true" }] },
		],
		variants: [
			{
				params: [
					{ id: "context", value: "1m" },
					{ id: "fast", value: "false" },
					{ id: "reasoning", value: "medium" },
				],
				displayName: "GPT-5.5",
				isDefault: true,
			},
		],
	},
	{
		id: "claude-opus-4-7",
		displayName: "Opus 4.7",
		parameters: [
			{ id: "context", displayName: "Context", values: [{ value: "1m" }] },
			{
				id: "effort",
				displayName: "Effort",
				values: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }],
			},
			{ id: "thinking", displayName: "Thinking", values: [{ value: "false" }, { value: "true" }] },
		],
		variants: [
			{
				params: [
					{ id: "context", value: "1m" },
					{ id: "effort", value: "xhigh" },
					{ id: "thinking", value: "true" },
				],
				displayName: "Opus 4.7",
				isDefault: true,
			},
		],
	},
	{
		id: "claude-sonnet-4-6",
		displayName: "Sonnet 4.6",
		parameters: [
			{ id: "context", displayName: "Context", values: [{ value: "1m" }] },
			{
				id: "effort",
				displayName: "Effort",
				values: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }],
			},
			{ id: "thinking", displayName: "Thinking", values: [{ value: "false" }, { value: "true" }] },
		],
		variants: [
			{
				params: [
					{ id: "context", value: "1m" },
					{ id: "effort", value: "medium" },
					{ id: "thinking", value: "true" },
				],
				displayName: "Sonnet 4.6",
				isDefault: true,
			},
		],
	},
];

export async function resetCursorProviderTestState(): Promise<void> {
	// The SDK mock does not cover direct REST reporting; only the real loopback bridge needs transport.
	vi.stubGlobal(
		"fetch",
		vi.fn<typeof fetch>(async (input, init) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			if (url.hostname !== "127.0.0.1") {
				throw new Error("External fetch is disabled in offline provider tests");
			}
			return originalFetch(input, init);
		}),
	);
	vi.useRealTimers();
	installCursorSessionStoreMock();
	cloudLifecycleTestUtils.reset();
	cloudLifecycleJournalTestUtils.reset();
	cloudLifecycleJournalTestUtils.setDurableWriter(() => true);
	registerCursorCloudLifecycleLedger(createPiHarness());
	await cursorPiToolBridgeTestUtils.resetRegisteredBridgeForTests();
	vi.clearAllMocks();
	delete process.env["PI_CURSOR_NATIVE_TOOLS"];
	delete process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"];
	delete process.env["PI_CURSOR_LIVE_RUN_IDLE_DISPOSE_MS"];
	delete process.env["PI_CURSOR_REGISTER_NATIVE_TOOLS"];
	delete process.env["PI_CURSOR_SETTING_SOURCES"];
	delete process.env["PI_CURSOR_PI_TOOL_BRIDGE"];
	delete process.env["PI_CURSOR_EXPOSE_BUILTIN_TOOLS"];
	delete process.env["PI_CURSOR_TASK_PRESENTATION"];
	delete process.env["PI_CURSOR_RUNTIME"];
	delete process.env["PI_CURSOR_CLOUD_REPO"];
	delete process.env["PI_CURSOR_CLOUD_BRANCH"];
	delete process.env["PI_CURSOR_CLOUD_CONTEXT"];
	delete process.env["PI_CURSOR_CLOUD_DIRECT_PUSH"];
	delete process.env["PI_CURSOR_CLOUD_AUTO_CREATE_PR"];
	delete process.env["PI_CURSOR_CLOUD_SKIP_REVIEWER_REQUEST"];
	delete process.env["PI_CURSOR_CLOUD_ACK"];
	delete process.env["PI_CURSOR_CLOUD_ALLOW_LOCAL_STATE"];
	delete process.env["PI_CURSOR_CLOUD_ENV"];
	delete process.env["PI_CURSOR_CLOUD_ENV_FROM_FILES"];
	delete process.env["PI_CURSOR_CLOUD_ENV_TYPE"];
	delete process.env["PI_CURSOR_CLOUD_ENV_NAME"];
	delete process.env["PI_CURSOR_AUTO_REVIEW"];
	delete process.env["PI_CURSOR_SANDBOX"];
	delete process.env["PI_CURSOR_LOCAL_FORCE"];
	delete process.env["PI_CURSOR_LOCAL_RESUME"];
	delete process.env[CURSOR_HTTP1_ENV];
	process.env["PI_CURSOR_TOOL_MANIFEST"] = "0";
	expect(cursorProviderTestUtils.pendingCursorNativeRunCount()).toBe(0);
	cursorProviderTestUtils.resetCursorNativeReplayIdleDisposeMs();
	await cursorProviderTestUtils.resetSessionCursorAgents();
	cursorProviderTestUtils.resetSessionTurnQueue();
	cursorSessionScopeTestUtils.reset();
	cursorSessionResumeTestUtils.reset();
	cursorSessionLineageTestUtils.reset();
	cursorStateTestUtils.resetCursorModeStateForTests();
	cursorHttp1TestUtils.reset();
	nativeToolDisplayTestUtils.reset();
	modelDiscoveryTestUtils.registerModelItems(cursorModelItems);
	mockCreatedAgent({ send: vi.fn() });
	mockedMessagesList.mockResolvedValue([]);
	mockedCreateAgentPlatform.mockResolvedValue(createMockAgentPlatform());
}
