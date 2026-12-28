import { describe, it, expect, vi, beforeEach } from "vitest";
import {
	resetCursorProviderTestState,
	getCreatedAgentOptions,
	mockedCreate,
	mockedResume,
	createPiHarness,
	mockedCreateAgentPlatform,
	makeModel,
	makeContext,
	makeAssistantMessage,
	collectEvents,
	getErrorEvent,
	getTextEndEvent,
	mockCreatedAgent,
	mockedMessagesList,
	asMockSdkAgent,
	createMockAgentPlatform,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { cursorLiveRuns } from "../src/cursor-provider-live-run-drain.js";
import { CLOUD_LIFECYCLE_ENTRY_TYPE, registerCursorCloudLifecycleLedger } from "../src/cursor-cloud-lifecycle.js";
import { registerCursorRuntimeControls } from "../src/cursor-state.js";
import { registerCursorSessionScope } from "../src/cursor-session-scope.js";
import { __testUtils as contextWindowCacheTestUtils } from "../src/context-window-cache.js";
import {
	__testUtils as modelDiscoveryTestUtils,
	discoverModels,
	getCursorModelMetadata,
} from "../src/model-discovery.js";
import { fingerprintApiKey, saveModelListCache } from "../src/model-list-cache.js";
import { __testUtils as cursorSessionScopeTestUtils } from "../src/cursor-session-scope.js";
import type { Context } from "@earendil-works/pi-ai";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

async function setCursorModeForProviderTest(mode: "agent" | "plan", existing?: ReturnType<typeof createPiHarness>) {
	const pi = existing ?? createPiHarness();
	if (!existing) {
		registerCursorSessionScope(pi);
		registerCursorRuntimeControls(pi);
	}
	pi.getFlag.mockImplementation((name) => (name === "cursor-mode" ? mode : undefined));
	await pi.runSessionStart({ model: makeModel("gpt-5.5@1m") });
	return pi;
}

describe("streamCursor prompt and model config", () => {
	beforeEach(resetCursorProviderTestState);

	it("refuses another key's Router mode without a refresh but keeps bundled modes usable", async () => {
		const root = mkdtempSync(join(tmpdir(), "cursor-catalog-key-"));
		vi.stubEnv("PI_CODING_AGENT_DIR", root);
		vi.stubEnv("PI_CURSOR_TEAM_ID", undefined);
		vi.stubEnv("PI_CURSOR_SDK_DISABLE_MODEL_CACHE", undefined);
		try {
			saveModelListCache(fingerprintApiKey("key-a"), [
				{
					id: "auto-smart",
					displayName: "Auto",
					parameters: [{ id: "optimize_for", values: [{ value: "private" }] }],
				},
			]);
			await discoverModels({ apiKey: "key-a", allowNetwork: false });
			const id = "auto-smart@private";
			expect(getCursorModelMetadata(id)?.selectionModelId).toBe("auto-smart");
			const rejected = await collectEvents(streamCursor(makeModel(id), makeContext(), { apiKey: "key-b" }));
			expect(mockedCreate).not.toHaveBeenCalled();
			expect(getErrorEvent(rejected).error.errorMessage).toMatch(/auto-smart@private.*unavailable/);
			expect(getCursorModelMetadata(id)).toBeUndefined();

			await discoverModels({ allowNetwork: false });
			mockCreatedAgent({
				send: vi.fn().mockResolvedValue({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished" }),
					cancel: vi.fn(),
					supports: () => true,
					unsupportedReason: () => undefined,
				}),
			});
			await collectEvents(streamCursor(makeModel("auto-smart@cost"), makeContext(), { apiKey: "key-b" }));
			expect(getCreatedAgentOptions().model).toEqual({
				id: "auto-smart",
				params: [{ id: "optimize_for", value: "cost" }],
			});
		} finally {
			vi.unstubAllEnvs();
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("rejects an invalid explicit billing team before starting the SDK", async () => {
		vi.stubEnv("PI_CURSOR_TEAM_ID", "1.5");
		try {
			const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			expect(getErrorEvent(events).error.errorMessage).toMatch(/PI_CURSOR_TEAM_ID.*positive safe integer/);
			expect(mockedCreate).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("leaves local safety controls to the SDK by default", async () => {
		mockCreatedAgent({
			send: vi.fn().mockResolvedValue({
				id: "run-1",
				agentId: "agent-1",
				status: "finished",
				wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished" }),
				cancel: vi.fn(),
				supports: () => true,
				unsupportedReason: () => undefined,
			}),
		});

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		const local = getCreatedAgentOptions().local;
		expect(local).toMatchObject({ cwd: process.cwd(), settingSources: ["all"], store: expect.any(Object) });
		expect(getCreatedAgentOptions()).not.toHaveProperty("teamId");
		expect(getCreatedAgentOptions()).not.toHaveProperty("tools");
		expect(local).not.toHaveProperty("autoReview");
		expect(local).not.toHaveProperty("sandboxOptions");
	});

	it("restricts ordinary local turns to MCP without implicitly exposing Pi builtins", async () => {
		process.env.PI_CURSOR_NATIVE_TOOLS = " off ";
		process.env.PI_CURSOR_TOOL_MANIFEST = "1";
		const send = vi.fn().mockResolvedValue({
			id: "run-mcp",
			status: "finished",
			wait: vi.fn().mockResolvedValue({ status: "finished", result: "done" }),
			supports: () => false,
		});
		mockCreatedAgent({ send });
		await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(getCreatedAgentOptions().tools).toEqual(["mcp"]);
		expect(getCreatedAgentOptions()).not.toHaveProperty("agents");
		expect(process.env.PI_CURSOR_EXPOSE_BUILTIN_TOOLS).toBeUndefined();
		const text = send.mock.calls[0]?.[0].text;
		expect(text).toContain("Cursor native tools (including task/subagents): disabled");
		expect(text).not.toContain("Shell: use explicit");
		expect(text).not.toContain("Cursor-native subagents only");
	});

	it("rejects native-tools opt-out on Cloud before SDK creation or local acquisition", async () => {
		process.env.PI_CURSOR_NATIVE_TOOLS = "0";
		process.env.PI_CURSOR_RUNTIME = "cloud";
		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(getErrorEvent(events).error.errorMessage).toContain("PI_CURSOR_NATIVE_TOOLS=0 requires local runtime");
		expect(mockedCreate).not.toHaveBeenCalled();
		expect(mockedResume).not.toHaveBeenCalled();
		expect(mockedCreateAgentPlatform).not.toHaveBeenCalled();
	});

	it("sets absolute CURSOR_RIPGREP_PATH before local Agent.create", async () => {
		delete process.env.CURSOR_RIPGREP_PATH;
		let pathAtCreate: string | undefined;
		mockedCreate.mockImplementation(async () => {
			pathAtCreate = process.env.CURSOR_RIPGREP_PATH;
			return asMockSdkAgent({
				send: vi.fn().mockResolvedValue({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished" }),
					cancel: vi.fn(),
					supports: () => true,
					unsupportedReason: () => undefined,
				}),
			});
		});

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(mockedCreate).toHaveBeenCalledTimes(1);
		expect(pathAtCreate).toBeTruthy();
		expect(isAbsolute(pathAtCreate!)).toBe(true);
		expect(pathAtCreate!.replaceAll("\\", "/")).toContain(`@cursor/sdk-${process.platform}-${process.arch}`);
	});

	it("passes an explicit environment opt-out to the local SDK", async () => {
		process.env.PI_CURSOR_SANDBOX = " off ";
		mockCreatedAgent({
			send: vi.fn().mockResolvedValue({
				id: "run-off",
				status: "finished",
				wait: async () => ({ status: "finished", result: "done" }),
				supports: () => false,
			}),
		});
		await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(getCreatedAgentOptions().local?.sandboxOptions).toEqual({ enabled: false });
	});

	it("passes enabled local safety controls from env into Agent.create", async () => {
		process.env.PI_CURSOR_AUTO_REVIEW = "1";
		process.env.PI_CURSOR_SANDBOX = "true";
		mockCreatedAgent({
			send: vi.fn().mockResolvedValue({
				id: "run-1",
				agentId: "agent-1",
				status: "finished",
				wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished" }),
				cancel: vi.fn(),
				supports: () => true,
				unsupportedReason: () => undefined,
			}),
		});

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getCreatedAgentOptions().local).toMatchObject({ autoReview: true, sandboxOptions: { enabled: true } });
	});

	it("passes trusted project local safety config into Agent.create", async () => {
		const root = mkdtempSync(join(tmpdir(), "pi-cursor-local-safety-"));
		const cwd = join(root, "repo");
		mkdirSync(join(cwd, ".pi"), { recursive: true });
		writeFileSync(join(cwd, ".pi", "settings.json"), "{}\n");
		writeFileSync(
			join(cwd, ".pi", "cursor-sdk.json"),
			JSON.stringify({ local: { autoReview: true, sandboxOptions: { enabled: true } } }),
		);
		cursorSessionScopeTestUtils.set(cwd, "/tmp/session-local-safety.jsonl", "test-session", true);
		mockCreatedAgent({
			send: vi.fn().mockResolvedValue({
				id: "run-1",
				agentId: "agent-1",
				status: "finished",
				wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished" }),
				cancel: vi.fn(),
				supports: () => true,
				unsupportedReason: () => undefined,
			}),
		});

		try {
			await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));
		} finally {
			rmSync(root, { recursive: true, force: true });
		}

		expect(getCreatedAgentOptions().local).toMatchObject({ cwd, autoReview: true, sandboxOptions: { enabled: true } });
	});

	it("lets CLI local safety flags override disabled env/config", async () => {
		process.env.PI_CURSOR_AUTO_REVIEW = "0";
		process.env.PI_CURSOR_SANDBOX = "0";
		const pi = createPiHarness({ flagValues: { "cursor-auto-review": true, "cursor-sandbox": true } });
		registerCursorSessionScope(pi);
		registerCursorRuntimeControls(pi);
		await pi.runSessionStart({ model: makeModel("gpt-5.5@1m") });
		mockCreatedAgent({
			send: vi.fn().mockResolvedValue({
				id: "run-1",
				agentId: "agent-1",
				status: "finished",
				wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished" }),
				cancel: vi.fn(),
				supports: () => true,
				unsupportedReason: () => undefined,
			}),
		});

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getCreatedAgentOptions().local).toMatchObject({ autoReview: true, sandboxOptions: { enabled: true } });
	});

	it.each([
		["cursor-runtime", "remote", 'Invalid --cursor-runtime "remote". Use "local" or "cloud".'],
		["cursor-cloud-context", "reuse", 'Invalid --cursor-cloud-context "reuse". Use "never", "fresh", or "bootstrap".'],
	])("fails before SDK agent calls for invalid --%s", async (flag, value, expectedError) => {
		const mockSend = vi.fn();
		mockCreatedAgent({ send: mockSend });
		const pi = createPiHarness({ flagValues: { [flag]: value } });
		registerCursorSessionScope(pi);
		registerCursorRuntimeControls(pi);
		await pi.runSessionStart({ model: makeModel("gpt-5.5@1m") });

		const events = await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getErrorEvent(events).error.errorMessage).toContain(expectedError);
		expect(mockedCreate).not.toHaveBeenCalled();
		expect(mockedResume).not.toHaveBeenCalled();
		expect(mockSend).not.toHaveBeenCalled();
	});

	it.each([
		["PI_CURSOR_RUNTIME", "remote", 'Invalid PI_CURSOR_RUNTIME "remote". Use "local" or "cloud".'],
		[
			"PI_CURSOR_CLOUD_CONTEXT",
			"reuse",
			'Invalid PI_CURSOR_CLOUD_CONTEXT "reuse". Use "never", "fresh", or "bootstrap".',
		],
	])("fails before SDK agent calls for invalid %s", async (envName, value, expectedError) => {
		const mockSend = vi.fn();
		mockCreatedAgent({ send: mockSend });
		process.env[envName] = value;

		const events = await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getErrorEvent(events).error.errorMessage).toContain(expectedError);
		expect(mockedCreate).not.toHaveBeenCalled();
		expect(mockedResume).not.toHaveBeenCalled();
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("fails closed with cloud preflight remediation before cloud agent creation", async () => {
		process.env.PI_CURSOR_RUNTIME = "cloud";
		process.env.PI_CURSOR_LOCAL_FORCE = "1";

		const events = await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getErrorEvent(events).error.errorMessage).toContain("Cursor cloud runtime is not ready to start");
		expect(getErrorEvent(events).error.errorMessage).toContain("--cursor-cloud-ack");
		expect(getErrorEvent(events).error.errorMessage).not.toContain("--cursor-cloud-repo");
		expect(mockedCreate).not.toHaveBeenCalled();
	});

	it("starts explicit cloud runs without local tools or prior context by default", async () => {
		process.env.PI_CURSOR_RUNTIME = "cloud";
		process.env.PI_CURSOR_CLOUD_ALLOW_LOCAL_STATE = "1";
		process.env.PI_CURSOR_CLOUD_ACK = "1";
		process.env.PI_CURSOR_LOCAL_FORCE = "1";
		const mockSend = vi.fn().mockResolvedValue({
			id: "run-1",
			agentId: "bc-00000000-0000-0000-0000-000000000001",
			status: "finished",
			wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished", result: "cloud done" }),
			cancel: vi.fn(),
			supports: () => true,
			unsupportedReason: () => undefined,
		});
		mockCreatedAgent({ agentId: "bc-00000000-0000-0000-0000-000000000001", send: mockSend });
		const context: Context = {
			systemPrompt: "Keep this Pi project instruction.",
			messages: [
				{ role: "user", content: "old local context", timestamp: 1 },
				makeAssistantMessage("old assistant context"),
				{ role: "user", content: "fresh cloud request", timestamp: 3 },
			],
		};

		const events = await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), context, { apiKey: "test-key" }));

		expect(getTextEndEvent(events).content).toBe("cloud done");
		expect(getCreatedAgentOptions()).toMatchObject({
			apiKey: "test-key",
			cloud: {},
			mode: "agent",
		});
		expect(getCreatedAgentOptions()).not.toHaveProperty("local");
		expect(getCreatedAgentOptions()).not.toHaveProperty("mcpServers");
		expect(mockSend.mock.calls[0]?.[1]).toMatchObject({ mode: "agent" });
		expect(mockSend.mock.calls[0]?.[1]).not.toHaveProperty("local");
		expect(mockSend.mock.calls[0]?.[1]).not.toHaveProperty("cloud");
		expect(mockSend.mock.calls[0]?.[1]).not.toHaveProperty("mcpServers");
		expect(mockedMessagesList).not.toHaveBeenCalled();
		const sentMessage = mockSend.mock.calls[0]?.[0] as { text: string };
		expect(sentMessage.text).toContain("Keep this Pi project instruction.");
		expect(sentMessage.text).toContain("fresh cloud request");
		expect(sentMessage.text).not.toContain("old local context");
		expect(sentMessage.text).not.toContain("old assistant context");
	});

	it("passes explicit Cursor-managed cloud environment selection into Agent.create", async () => {
		process.env.PI_CURSOR_RUNTIME = "cloud";
		process.env.PI_CURSOR_CLOUD_ALLOW_LOCAL_STATE = "1";
		process.env.PI_CURSOR_CLOUD_ACK = "1";
		process.env.PI_CURSOR_CLOUD_ENV_TYPE = "machine";
		process.env.PI_CURSOR_CLOUD_ENV_NAME = "large-runner";
		process.env.PI_CURSOR_CLOUD_AUTO_CREATE_PR = "1";
		process.env.PI_CURSOR_CLOUD_SKIP_REVIEWER_REQUEST = "1";
		mockCreatedAgent({
			agentId: "bc-00000000-0000-0000-0000-000000000001",
			send: vi.fn().mockResolvedValue({
				id: "run-1",
				agentId: "bc-00000000-0000-0000-0000-000000000001",
				status: "finished",
				wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished", result: "cloud done" }),
				cancel: vi.fn(),
				supports: () => true,
				unsupportedReason: () => undefined,
			}),
		});

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getCreatedAgentOptions()).toMatchObject({
			cloud: {
				env: { type: "machine", name: "large-runner" },
				autoCreatePR: true,
				skipReviewerRequest: true,
			},
		});
	});

	it("passes CLI cloud environment selection into Agent.create", async () => {
		const pi = createPiHarness({
			flagValues: {
				"cursor-runtime": "cloud",
				"cursor-cloud-allow-local-state": true,
				"cursor-cloud-ack": true,
				"cursor-cloud-env-type": "pool",
				"cursor-cloud-env-name": "gpu-pool",
				"cursor-cloud-auto-create-pr": true,
				"cursor-cloud-skip-reviewer-request": true,
			},
		});
		registerCursorSessionScope(pi);
		registerCursorRuntimeControls(pi);
		await pi.runSessionStart({ model: makeModel("gpt-5.5@1m") });
		mockCreatedAgent({
			agentId: "bc-00000000-0000-0000-0000-000000000001",
			send: vi.fn().mockResolvedValue({
				id: "run-1",
				agentId: "bc-00000000-0000-0000-0000-000000000001",
				status: "finished",
				wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished", result: "cloud done" }),
				cancel: vi.fn(),
				supports: () => true,
				unsupportedReason: () => undefined,
			}),
		});

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getCreatedAgentOptions()).toMatchObject({
			cloud: {
				env: { type: "pool", name: "gpu-pool" },
				autoCreatePR: true,
				skipReviewerRequest: true,
			},
		});
	});

	it("names cloud agents from the normalized current pi session", async () => {
		process.env.PI_CURSOR_RUNTIME = "cloud";
		process.env.PI_CURSOR_CLOUD_ALLOW_LOCAL_STATE = "1";
		process.env.PI_CURSOR_CLOUD_ACK = "1";
		cursorSessionScopeTestUtils.set(
			process.cwd(),
			"/tmp/session-cloud-name.jsonl",
			"test-session",
			true,
			"  Cloud\tstatus\u001b slice\0  ",
		);
		mockCreatedAgent({
			agentId: "bc-00000000-0000-0000-0000-000000000001",
			send: vi.fn().mockResolvedValue({
				id: "run-1",
				agentId: "bc-00000000-0000-0000-0000-000000000001",
				status: "finished",
				wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished", result: "cloud done" }),
				cancel: vi.fn(),
				supports: () => true,
				unsupportedReason: () => undefined,
			}),
		});

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getCreatedAgentOptions()).toMatchObject({ name: "Cloud status slice" });
	});

	it("does not drain a pending local live run before cloud preflight", async () => {
		process.env.PI_CURSOR_RUNTIME = "cloud";
		process.env.PI_CURSOR_CLOUD_ALLOW_LOCAL_STATE = "1";
		process.env.PI_CURSOR_CLOUD_ACK = "1";
		const liveRun = cursorLiveRuns.start({
			id: "cursor-replay-cloud-boundary",
			agent: asMockSdkAgent({ agentId: "local-agent", send: vi.fn() }),
			promptInputTokens: 0,
		});
		cursorLiveRuns.settle(liveRun, { kind: "finished", finalText: "local live result" });

		try {
			const events = await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

			expect(getErrorEvent(events).error.errorMessage).toContain("local Cursor live run is pending");
			expect(liveRun.resources.kind).toBe("open");
			expect(mockedCreate).not.toHaveBeenCalled();
		} finally {
			await cursorLiveRuns.release(liveRun);
		}
	});

	it("disposes a cloud agent if the turn aborts after Agent.create but before send", async () => {
		process.env.PI_CURSOR_RUNTIME = "cloud";
		process.env.PI_CURSOR_CLOUD_ALLOW_LOCAL_STATE = "1";
		process.env.PI_CURSOR_CLOUD_ACK = "1";
		const abortController = new AbortController();
		const lifecyclePi = createPiHarness();
		registerCursorCloudLifecycleLedger(lifecyclePi);
		const mockDispose = vi.fn().mockResolvedValue(undefined);
		const mockSend = vi.fn();
		mockedCreate.mockImplementation(async () => {
			abortController.abort();
			return asMockSdkAgent({
				agentId: "bc-00000000-0000-0000-0000-000000000001",
				send: mockSend,
				[Symbol.asyncDispose]: mockDispose,
			});
		});

		await collectEvents(
			streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key", signal: abortController.signal }),
		);

		expect(mockSend).not.toHaveBeenCalled();
		expect(lifecyclePi.appendEntry).toHaveBeenCalledWith(
			CLOUD_LIFECYCLE_ENTRY_TYPE,
			expect.objectContaining({
				action: "record",
				agentId: "bc-00000000-0000-0000-0000-000000000001",
			}),
		);
		expect(mockDispose).toHaveBeenCalledTimes(1);
	});

	it("budgets oversized prompt history before Cursor Agent.send", async () => {
		const mockSend = vi.fn().mockResolvedValue({
			id: "run-1",
			agentId: "agent-1",
			status: "finished",
			wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished" }),
			cancel: vi.fn(),
			supports: () => true,
			unsupportedReason: () => undefined,
		});
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn().mockResolvedValue(undefined),
		});
		const context: Context = {
			systemPrompt: "Keep this system prompt.",
			messages: [
				{ role: "user", content: `old request ${"x".repeat(1200)}`, timestamp: 1 },
				{ role: "user", content: "latest request must remain", timestamp: 2 },
			],
		};
		const smallModel = { ...makeModel("gpt-5.5@1m"), contextWindow: 250, maxTokens: 50 };

		const stream = streamCursor(smallModel, context, { apiKey: "test-key" });
		await collectEvents(stream);

		const sentMessage = mockSend.mock.calls[0]?.[0] as { text: string };
		expect(sentMessage.text).toContain("Keep this system prompt.");
		expect(sentMessage.text).toContain("latest request must remain");
		expect(sentMessage.text).toContain("Earlier transcript omitted");
		expect(sentMessage.text).not.toContain("old request");
	});

	it("reserves image tokens when budgeting oversized prompt history", async () => {
		const mockSend = vi.fn().mockResolvedValue({
			id: "run-1",
			agentId: "agent-1",
			status: "finished",
			wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished" }),
			cancel: vi.fn(),
			supports: () => true,
			unsupportedReason: () => undefined,
		});
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn().mockResolvedValue(undefined),
		});
		const context: Context = {
			systemPrompt: "Keep image prompt compact.",
			messages: [
				{ role: "user", content: `old request ${"x".repeat(1200)}`, timestamp: 1 },
				{
					role: "user",
					content: [
						{ type: "text", text: "latest image request" },
						{ type: "image", data: "base64-image", mimeType: "image/png" },
					],
					timestamp: 2,
				},
			],
		};
		// Text fits alone; the image reservation is what forces history omission.
		const smallModel = { ...makeModel("gpt-5.5@1m"), contextWindow: 1600, maxTokens: 100 };

		const stream = streamCursor(smallModel, context, { apiKey: "test-key" });
		await collectEvents(stream);

		const sentMessage = mockSend.mock.calls[0]?.[0] as { text: string; images?: unknown[] };
		expect(sentMessage.text).toContain("latest image request");
		expect(sentMessage.text).toContain("Earlier transcript omitted");
		expect(sentMessage.text).not.toContain("old request");
		expect(sentMessage.images).toEqual([{ data: "base64-image", mimeType: "image/png" }]);
	});

	it("does not advertise pi bridge calls in Agent.send prompt when context tools are empty", async () => {
		const mockSend = vi.fn().mockResolvedValue({
			id: "run-1",
			agentId: "agent-1",
			status: "finished",
			wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished" }),
			cancel: vi.fn(),
			supports: () => true,
			unsupportedReason: () => undefined,
		});
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn().mockResolvedValue(undefined),
		});
		const previousManifest = process.env.PI_CURSOR_TOOL_MANIFEST;
		delete process.env.PI_CURSOR_TOOL_MANIFEST;
		const context = makeContext([{ role: "user", content: "return code only", timestamp: 1 }]);
		context.tools = [];

		try {
			await collectEvents(
				streamCursor(makeModel("gpt-5.5@272k"), context, { apiKey: "test-key", reasoning: "medium" }),
			);
		} finally {
			if (previousManifest === undefined) {
				delete process.env.PI_CURSOR_TOOL_MANIFEST;
			} else {
				process.env.PI_CURSOR_TOOL_MANIFEST = previousManifest;
			}
		}

		const sentMessage = mockSend.mock.calls[0]?.[0] as { text: string };
		expect(sentMessage.text).toContain("Cursor SDK tool boundary:");
		expect(sentMessage.text).toContain("Call only Cursor SDK/MCP tools exposed in this run");
		expect(sentMessage.text).toContain("Callable tool surfaces this run:");
		expect(sentMessage.text).toContain("Cursor host/MCP");
		expect(sentMessage.text).not.toContain("Bridged pi tools:");
		expect(sentMessage.text).not.toContain("Pi bridge");
		expect(sentMessage.text).not.toContain("Use pi__cursor_ask_question");
		expect(sentMessage.text).not.toContain("prefer matching exposed pi__* tools");
	});

	it("caches SDK checkpoint context windows after successful runs", async () => {
		const tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-provider-context-window-"));
		const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = tmpAgentDir;
		try {
			const loadLatest = vi.fn().mockResolvedValue({ tokenDetails: { usedTokens: 8435, maxTokens: 201000 } });
			mockedCreateAgentPlatform.mockResolvedValue(createMockAgentPlatform(loadLatest));
			const mockSend = vi.fn().mockResolvedValue({
				id: "run-1",
				agentId: "agent-1",
				status: "finished",
				wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished", result: "ok" }),
				cancel: vi.fn(),
				supports: () => true,
				unsupportedReason: () => undefined,
			});
			mockCreatedAgent({
				agentId: "agent-ctx",
				send: mockSend,
				[Symbol.asyncDispose]: vi.fn().mockResolvedValue(undefined),
			});

			const stream = streamCursor(makeModel("composer-2"), makeContext(), { apiKey: "test-key" });
			await collectEvents(stream);

			expect(loadLatest).toHaveBeenCalledWith("agent-ctx");
			const cache = JSON.parse(readFileSync(contextWindowCacheTestUtils.getCachePath(), "utf-8"));
			expect(cache.contextWindows).toEqual({ "composer-2": 201000 });
		} finally {
			if (originalAgentDir === undefined) {
				delete process.env.PI_CODING_AGENT_DIR;
			} else {
				process.env.PI_CODING_AGENT_DIR = originalAgentDir;
			}
			rmSync(tmpAgentDir, { recursive: true, force: true });
		}
	});

	it("passes Cursor SDK plan mode through Agent.create and every Agent.send", async () => {
		await setCursorModeForProviderTest("plan");
		const mockSend = vi.fn().mockResolvedValue({
			id: "run-1",
			agentId: "agent-1",
			status: "finished",
			wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished" }),
			cancel: vi.fn(),
			supports: () => true,
			unsupportedReason: () => undefined,
		});
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn().mockResolvedValue(undefined),
		});

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(mockedCreate).toHaveBeenCalledWith(
			expect.objectContaining({
				mode: "plan",
				model: {
					id: "gpt-5.5",
					params: [
						{ id: "context", value: "1m" },
						{ id: "fast", value: "false" },
						{ id: "reasoning", value: "none" },
					],
				},
			}),
		);
		expect(mockSend.mock.calls[0]?.[1]).toMatchObject({
			mode: "plan",
			model: {
				id: "gpt-5.5",
				params: [
					{ id: "context", value: "1m" },
					{ id: "fast", value: "false" },
					{ id: "reasoning", value: "none" },
				],
			},
		});
		expect((mockSend.mock.calls[0]?.[0] as { text: string } | undefined)?.text).toContain(
			"Cursor SDK mode is plan for this run",
		);
	});

	it("passes the effective Cursor SDK mode on every send while reusing the agent", async () => {
		const mockSend = vi.fn().mockResolvedValue({
			id: "run-1",
			agentId: "agent-1",
			status: "finished",
			wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished" }),
			cancel: vi.fn(),
			supports: () => true,
			unsupportedReason: () => undefined,
		});
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn().mockResolvedValue(undefined),
		});

		const pi = await setCursorModeForProviderTest("agent");
		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));
		expect(mockedCreate).toHaveBeenCalledWith(expect.objectContaining({ mode: "agent" }));
		expect(mockSend.mock.calls[0]?.[1]).toMatchObject({ mode: "agent" });

		await setCursorModeForProviderTest("plan", pi);
		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));
		expect(mockedCreate).toHaveBeenCalledTimes(1);
		expect(mockSend.mock.calls[1]?.[1]).toMatchObject({ mode: "plan" });

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));
		expect(mockSend.mock.calls[2]?.[1]).toMatchObject({ mode: "plan" });

		await setCursorModeForProviderTest("agent", pi);
		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));
		expect(mockSend.mock.calls[3]?.[1]).toMatchObject({ mode: "agent" });
	});

	it("passes Cursor alias model selection back to the SDK", async () => {
		modelDiscoveryTestUtils.registerModelItems([
			{
				id: "gpt-5.5",
				displayName: "GPT-5.5",
				aliases: ["gpt-latest"],
				parameters: [
					{ id: "context", displayName: "Context", values: [{ value: "1m" }, { value: "272k" }] },
					{ id: "reasoning", displayName: "Reasoning", values: [{ value: "none" }, { value: "medium" }] },
				],
				variants: [
					{
						params: [
							{ id: "context", value: "1m" },
							{ id: "reasoning", value: "medium" },
						],
						displayName: "GPT-5.5",
						isDefault: true,
					},
				],
			},
		]);
		const mockSend = vi.fn().mockResolvedValue({
			id: "run-1",
			agentId: "agent-1",
			status: "finished",
			wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished" }),
			cancel: vi.fn(),
			supports: () => true,
			unsupportedReason: () => undefined,
		});
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn().mockResolvedValue(undefined),
		});

		const stream = streamCursor(makeModel("gpt-latest@272k"), makeContext(), {
			apiKey: "test-key",
			reasoning: "medium",
		});
		await collectEvents(stream);

		expect(mockedCreate).toHaveBeenCalledWith(
			expect.objectContaining({
				model: {
					id: "gpt-latest",
					params: [
						{ id: "context", value: "272k" },
						{ id: "reasoning", value: "medium" },
					],
				},
			}),
		);
	});

	it.each([
		{
			modelId: "gpt-5.5@1m",
			reasoning: "medium",
			supportsThinking: true,
			selection: {
				id: "gpt-5.5",
				params: [
					{ id: "context", value: "1m" },
					{ id: "fast", value: "false" },
					{ id: "reasoning", value: "medium" },
				],
			},
		},
		{
			modelId: "gpt-5.5@272k",
			reasoning: "xhigh",
			supportsThinking: true,
			selection: {
				id: "gpt-5.5",
				params: [
					{ id: "context", value: "272k" },
					{ id: "fast", value: "false" },
					{ id: "reasoning", value: "extra-high" },
				],
			},
		},
		{
			modelId: "claude-opus-4-7@1m",
			reasoning: "xhigh",
			supportsThinking: true,
			selection: {
				id: "claude-opus-4-7",
				params: [
					{ id: "context", value: "1m" },
					{ id: "effort", value: "xhigh" },
					{ id: "thinking", value: "true" },
				],
			},
		},
		{
			modelId: "claude-sonnet-4-6@1m",
			reasoning: undefined,
			supportsThinking: true,
			selection: {
				id: "claude-sonnet-4-6",
				params: [
					{ id: "context", value: "1m" },
					{ id: "thinking", value: "false" },
				],
			},
		},
		{
			modelId: "gemini-3.1-pro",
			reasoning: undefined,
			supportsThinking: false,
			selection: { id: "gemini-3.1-pro" },
		},
	] as const)(
		"passes $modelId with pi thinking=$reasoning to Agent.create",
		async ({ modelId, reasoning, supportsThinking, selection }) => {
			mockCreatedAgent({
				send: vi.fn().mockResolvedValue({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi.fn().mockResolvedValue({ id: "run-1", status: "finished" }),
					cancel: vi.fn(),
					supports: () => true,
					unsupportedReason: () => undefined,
				}),
				[Symbol.asyncDispose]: vi.fn().mockResolvedValue(undefined),
			});
			await collectEvents(
				streamCursor({ ...makeModel(modelId), reasoning: supportsThinking }, makeContext(), {
					apiKey: "test-key",
					...(reasoning !== undefined && { reasoning }),
				}),
			);
			expect(mockedCreate).toHaveBeenCalledWith(expect.objectContaining({ model: selection }));
		},
	);
});
