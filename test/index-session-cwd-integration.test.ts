import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentOptions, AgentUsage, Run, RunResult, SDKAgent } from "@cursor/sdk";
import { normalizeContext } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type * as ModelDiscoveryModule from "../src/model-discovery.js";
import extensionFactory from "../src/index.js";
import { __testUtils as cursorProviderTestUtils } from "../src/cursor-provider.js";
import { __testUtils as cursorSessionScopeTestUtils } from "../src/cursor-session-scope.js";
import { __testUtils as cursorPiToolBridgeTestUtils } from "../src/cursor-pi-tool-bridge.js";
import { __testUtils as cursorHttp1TestUtils } from "../src/cursor-http1.js";
import { installCursorSessionStoreMock } from "./helpers/cursor-session-store.js";
import { collectEvents, makeContext, makeModel, makeProviderModelConfig } from "./helpers/pi-harness.js";
import { createExtensionPi, resetIndexExtensionTestState } from "./helpers/index-extension-test-kit.js";

function createMockAgentRun(): Run {
	return {
		id: "run-1",
		agentId: "agent-1",
		status: "finished",
		stream: async function* () {},
		conversation: vi.fn<Run["conversation"]>().mockResolvedValue([]),
		onDidChangeStatus: () => () => {},
		wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({ id: "run-1", status: "finished" }),
		cancel: vi.fn<() => Promise<void>>(),
		supports: () => true,
		unsupportedReason: () => undefined,
	};
}

function createMockAgent(): SDKAgent {
	const mockSend = vi.fn<SDKAgent["send"]>().mockResolvedValue(createMockAgentRun());
	return {
		agentId: "agent-1",
		model: undefined,
		send: mockSend,
		summarize: vi.fn<SDKAgent["summarize"]>(),
		close: vi.fn<SDKAgent["close"]>(),
		reload: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		listArtifacts: vi.fn<SDKAgent["listArtifacts"]>().mockResolvedValue([]),
		downloadArtifact: vi.fn<SDKAgent["downloadArtifact"]>().mockResolvedValue(Buffer.from("")),
		getUsage: vi.fn<() => Promise<AgentUsage>>().mockResolvedValue({
			usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 },
			runs: [],
		}),
		[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
	};
}

const { mockedDiscover, mockedAgentCreate, mockedCursorConfigure } = vi.hoisted(() => ({
	mockedDiscover: vi.fn<typeof ModelDiscoveryModule.discoverModels>(),
	mockedAgentCreate: vi.fn<(options: AgentOptions) => Promise<SDKAgent>>(),
	mockedCursorConfigure: vi.fn<(...args: unknown[]) => void>(),
}));

vi.mock("../src/model-discovery.js", async (importOriginal) => {
	const actual = await importOriginal<typeof ModelDiscoveryModule>();
	return {
		...actual,
		discoverModels: mockedDiscover,
	};
});

vi.mock("@cursor/sdk", () => ({
	Cursor: {
		configure: mockedCursorConfigure,
	},
	Agent: {
		create: mockedAgentCreate,
	},
	createAgentPlatform: vi
		.fn<() => Promise<{ checkpointStore: { loadLatest: () => Promise<undefined> } }>>()
		.mockResolvedValue({
			checkpointStore: { loadLatest: vi.fn<() => Promise<undefined>>().mockResolvedValue(undefined) },
		}),
}));

describe("extension session cwd integration", () => {
	beforeEach(async () => {
		installCursorSessionStoreMock();
		await cursorPiToolBridgeTestUtils.resetRegisteredBridgeForTests();
		vi.clearAllMocks();
		delete process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"];
		delete process.env["PI_CURSOR_REGISTER_NATIVE_TOOLS"];
		delete process.env["PI_CURSOR_SETTING_SOURCES"];
		delete process.env["PI_CURSOR_HTTP_1_1"];
		cursorHttp1TestUtils.reset();
		if (cursorProviderTestUtils.pendingCursorNativeRunCount() !== 0) {
			throw new Error("Expected zero pending Cursor native runs before test");
		}
		cursorSessionScopeTestUtils.reset();
		mockedAgentCreate.mockResolvedValue(createMockAgent());
		mockedDiscover.mockResolvedValue([
			makeProviderModelConfig("composer-2.5", { name: "Cursor Composer 2.5", input: ["text"] }),
		]);
	});

	afterEach(resetIndexExtensionTestState);

	it("passes pi session cwd from extension registration through streamSimple to Agent.create", async () => {
		const sessionDir = mkdtempSync(join(tmpdir(), "pi-cursor-index-agent-cwd-"));
		try {
			const pi = createExtensionPi();
			const manager = SessionManager.inMemory(sessionDir);
			pi.appendEntry.mockImplementation((kind, data) => {
				manager.appendCustomEntry(kind, data);
			});
			await extensionFactory(pi);
			const ctx = {
				cwd: sessionDir,
				hasUI: false,
				sessionManager: {
					getSessionId: () => manager.getSessionId(),
					getSessionFile: () => manager.getSessionFile(),
					getLeafId: () => manager.getLeafId(),
					getLeafEntry: () => manager.getLeafEntry(),
					getBranch: () => manager.getBranch(),
					buildSessionProjection: () => manager.buildSessionProjection(),
				},
			};
			await pi.runSessionStart(ctx);

			expect(pi.registerProvider).toHaveBeenCalledOnce();
			const streamSimple = pi._registered[0]?.config.streamSimple;
			if (!streamSimple) {
				throw new Error("Expected streamSimple provider binding");
			}

			const headers = {};
			await pi.invokeEvent("before_provider_headers", { type: "before_provider_headers", headers }, ctx);
			const events = await collectEvents(
				streamSimple(makeModel("composer-2.5"), normalizeContext(makeContext()), { apiKey: "test-key", headers }),
			);
			expect(events.at(-1)).toMatchObject({ type: "done", reason: "stop" });

			const createdLocal = mockedAgentCreate.mock.calls[0]?.[0]?.local;
			expect(createdLocal).toMatchObject({
				cwd: sessionDir,
				settingSources: ["all"],
			});
			expect(Boolean(createdLocal?.store) && typeof createdLocal?.store === "object").toBe(true);
			expect(mockedCursorConfigure).not.toHaveBeenCalled();
			expect(
				manager
					.getEntries()
					.filter((entry) => entry.type === "custom" && entry.customType === "pi-cursor-sdk:usage-origin-v1"),
			).toHaveLength(1);
			expect(
				manager
					.getEntries()
					.filter((entry) => entry.type === "custom" && entry.customType === "pi-cursor-sdk:usage-v1")
					.map((entry) =>
						entry.type === "custom" && typeof entry.data === "object" && entry.data !== null && "kind" in entry.data
							? entry.data.kind
							: undefined,
					),
			).toEqual(["start", "run", "terminal", "billing"]);
			await pi.runSessionShutdown({ reason: "quit" });
		} finally {
			rmSync(sessionDir, { recursive: true, force: true });
		}
	});
});
