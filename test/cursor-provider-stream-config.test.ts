import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "@earendil-works/pi-ai";
import {
	resetCursorProviderTestState,
	getCreatedAgentOptions,
	makeModel,
	makeContext,
	collectEvents,
	getErrorEvent,
	createPiHarness,
	mockCreatedAgent,
	mockedCreate,
	mockedCreateAgentPlatform,
	asMockSdkAgent,
	createMockAgentPlatform,
	type CursorAgentPlatformForTest,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { createMockProviderSend, getSentProviderUserMessage } from "./helpers/cursor-provider-stream-fixtures.js";
import { registerCursorRuntimeControls } from "../src/cursor-state.js";
import { __testUtils as cursorSessionScopeTestUtils, registerCursorSessionScope } from "../src/cursor-session-scope.js";
import { required } from "./helpers/required.js";
import { __testUtils as contextWindowCacheTestUtils } from "../src/context-window-cache.js";
import {
	__testUtils as modelDiscoveryTestUtils,
	discoverModels,
	getCursorModelMetadata,
} from "../src/model-discovery.js";
import { fingerprintApiKey, saveModelListCache } from "../src/model-list-cache.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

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

describe("streamCursor local settings, prompt and model", () => {
	beforeEach(resetCursorProviderTestState);
	afterEach(() => {
		vi.unstubAllEnvs();
	});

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
			mockCreatedAgent({ send: createMockProviderSend() });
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
		mockCreatedAgent({ send: createMockProviderSend() });

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		const local = getCreatedAgentOptions().local;
		expect(local).toMatchObject({ cwd: process.cwd(), settingSources: ["all"] });
		expect(getCreatedAgentOptions()).not.toHaveProperty("teamId");
		expect(getCreatedAgentOptions()).not.toHaveProperty("tools");
		expect(local).not.toHaveProperty("autoReview");
		expect(local).not.toHaveProperty("sandboxOptions");
	});

	it("restricts ordinary local turns to MCP without implicitly exposing Pi builtins", async () => {
		vi.stubEnv("PI_CURSOR_NATIVE_TOOLS", " off ");
		vi.stubEnv("PI_CURSOR_TOOL_MANIFEST", "1");
		const send = createMockProviderSend({ id: "run-mcp", result: "done", supports: () => false });
		mockCreatedAgent({ send });
		await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(getCreatedAgentOptions().tools).toEqual(["mcp"]);
		expect(getCreatedAgentOptions()).not.toHaveProperty("agents");
		const text = getSentProviderUserMessage(send).text;
		expect(text).toContain("Cursor native tools (including task/subagents): disabled");
		expect(text).not.toContain("Shell: use explicit");
		expect(text).not.toContain("Cursor-native subagents only");
	});

	it("sets absolute CURSOR_RIPGREP_PATH before local Agent.create", async () => {
		vi.stubEnv("CURSOR_RIPGREP_PATH", undefined);
		let pathAtCreate: string | undefined;
		mockedCreate.mockImplementation(async () => {
			pathAtCreate = process.env["CURSOR_RIPGREP_PATH"];
			return asMockSdkAgent({ send: createMockProviderSend() });
		});

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(mockedCreate).toHaveBeenCalledTimes(1);
		const resolvedPath = required(pathAtCreate, "Expected CURSOR_RIPGREP_PATH to be set");
		expect(isAbsolute(resolvedPath)).toBe(true);
		expect(resolvedPath.replaceAll("\\", "/")).toContain(`@cursor/sdk-${process.platform}-${process.arch}`);
	});

	it("passes an explicit environment opt-out to the local SDK", async () => {
		vi.stubEnv("PI_CURSOR_SANDBOX", " off ");
		mockCreatedAgent({
			send: createMockProviderSend({ id: "run-off", result: "done", supports: () => false }),
		});
		await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(getCreatedAgentOptions().local?.sandboxOptions).toEqual({ enabled: false });
	});

	it("passes enabled local safety controls from env into Agent.create", async () => {
		vi.stubEnv("PI_CURSOR_AUTO_REVIEW", "1");
		vi.stubEnv("PI_CURSOR_SANDBOX", "true");
		mockCreatedAgent({ send: createMockProviderSend() });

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
		mockCreatedAgent({ send: createMockProviderSend() });

		try {
			await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));
		} finally {
			rmSync(root, { recursive: true, force: true });
		}

		expect(getCreatedAgentOptions().local).toMatchObject({ cwd, autoReview: true, sandboxOptions: { enabled: true } });
	});

	it("lets CLI local safety flags override disabled env/config", async () => {
		vi.stubEnv("PI_CURSOR_AUTO_REVIEW", "0");
		vi.stubEnv("PI_CURSOR_SANDBOX", "0");
		const pi = createPiHarness({ flagValues: { "cursor-auto-review": true, "cursor-sandbox": true } });
		registerCursorSessionScope(pi);
		registerCursorRuntimeControls(pi);
		await pi.runSessionStart({ model: makeModel("gpt-5.5@1m") });
		mockCreatedAgent({ send: createMockProviderSend() });

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getCreatedAgentOptions().local).toMatchObject({ autoReview: true, sandboxOptions: { enabled: true } });
	});

	it("budgets oversized prompt history before Cursor Agent.send", async () => {
		const mockSend = createMockProviderSend();
		mockCreatedAgent({ send: mockSend });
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

		const sentMessage = getSentProviderUserMessage(mockSend);
		expect(sentMessage.text).toContain("Keep this system prompt.");
		expect(sentMessage.text).toContain("latest request must remain");
		expect(sentMessage.text).toContain("Earlier transcript omitted");
		expect(sentMessage.text).not.toContain("old request");
	});

	it("reserves image tokens when budgeting oversized prompt history", async () => {
		const mockSend = createMockProviderSend();
		mockCreatedAgent({ send: mockSend });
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

		const sentMessage = getSentProviderUserMessage(mockSend);
		expect(sentMessage.text).toContain("latest image request");
		expect(sentMessage.text).toContain("Earlier transcript omitted");
		expect(sentMessage.text).not.toContain("old request");
		expect(sentMessage.images).toEqual([{ data: "base64-image", mimeType: "image/png" }]);
	});

	it("does not advertise pi bridge calls in Agent.send prompt when context tools are empty", async () => {
		const mockSend = createMockProviderSend();
		mockCreatedAgent({ send: mockSend });
		vi.stubEnv("PI_CURSOR_TOOL_MANIFEST", undefined);
		const context = makeContext([{ role: "user", content: "return code only", timestamp: 1 }]);
		context.tools = [];

		await collectEvents(streamCursor(makeModel("gpt-5.5@272k"), context, { apiKey: "test-key", reasoning: "medium" }));

		const sentMessage = getSentProviderUserMessage(mockSend);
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
		vi.stubEnv("PI_CODING_AGENT_DIR", tmpAgentDir);
		try {
			const loadLatest = vi
				.fn<CursorAgentPlatformForTest["checkpointStore"]["loadLatest"]>()
				.mockResolvedValue({ tokenDetails: { usedTokens: 8435, maxTokens: 201000 } });
			mockedCreateAgentPlatform.mockResolvedValue(createMockAgentPlatform(loadLatest));
			const mockSend = createMockProviderSend({ result: "ok" });
			mockCreatedAgent({
				agentId: "agent-ctx",
				send: mockSend,
			});

			const stream = streamCursor(makeModel("composer-2"), makeContext(), { apiKey: "test-key" });
			await collectEvents(stream);

			expect(loadLatest).toHaveBeenCalledWith("agent-ctx");
			const cache: unknown = JSON.parse(readFileSync(contextWindowCacheTestUtils.getCachePath(), "utf-8"));
			expect(isRecord(cache) ? cache["contextWindows"] : undefined).toEqual({ "composer-2": 201000 });
		} finally {
			rmSync(tmpAgentDir, { recursive: true, force: true });
		}
	});

	it("passes Cursor SDK plan mode through Agent.create and every Agent.send", async () => {
		await setCursorModeForProviderTest("plan");
		const mockSend = createMockProviderSend();
		mockCreatedAgent({ send: mockSend });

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
		expect(getSentProviderUserMessage(mockSend).text).toContain("Cursor SDK mode is plan for this run");
	});

	it("passes the effective Cursor SDK mode on every send while reusing the agent", async () => {
		const mockSend = createMockProviderSend();
		mockCreatedAgent({ send: mockSend });

		const pi = await setCursorModeForProviderTest("agent");
		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));
		expect(mockedCreate).toHaveBeenCalledWith(expect.objectContaining({ mode: "agent" }));

		await setCursorModeForProviderTest("plan", pi);
		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));
		expect(mockedCreate).toHaveBeenCalledTimes(1);

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		await setCursorModeForProviderTest("agent", pi);
		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));
		expect(mockSend.mock.calls.map(([, options]) => options?.mode)).toEqual(["agent", "plan", "plan", "agent"]);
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
		const mockSend = createMockProviderSend();
		mockCreatedAgent({ send: mockSend });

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
			mockCreatedAgent({ send: createMockProviderSend() });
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
