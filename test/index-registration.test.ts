import { assert, afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type builtExtension from "../dist/index.js";
import { createAssistantMessageEventStream, normalizeContext, type AssistantMessageEvent } from "@earendil-works/pi-ai";
import {
	createExtensionCommandContext,
	createExtensionTestContext,
	createTestToolInfo,
	makeAssistantMessage,
	makeContext,
	makeHarnessModel,
	makeModel,
	makeProviderModelConfig,
} from "./helpers/pi-harness.js";
import {
	createExtensionPi,
	createExtensionPiWithOptions,
	resetIndexExtensionTestState,
	cursorPiToolBridgeTestUtils,
} from "./helpers/index-extension-test-kit.js";

import { asMockSdkAgent } from "./helpers/sdk-fixtures.js";

type TestContext = ReturnType<typeof createExtensionTestContext>;
type Ui = TestContext["ui"];
type CreateAgent = NonNullable<Parameters<typeof acquireSessionCursorAgent>[0]["createAgent"]>;

function commandWithDescription(text: string): unknown {
	const description: unknown = expect.stringContaining(text);
	return expect.objectContaining({ description });
}

vi.mock("../src/model-discovery.js", () => ({
	discoverModels: vi.fn<typeof discoverModels>(),
	getBundledCursorRouterModels: () => [],
	getCursorModelMetadata: vi.fn<typeof getCursorModelMetadata>(),
	replaceCursorModelMetadata: vi.fn<typeof replaceCursorModelMetadata>(),
}));

vi.mock("../src/cursor-provider.js", () => ({
	streamCursor: vi.fn<typeof streamCursor>(),
}));

import extensionFactory from "../src/index.js";
import {
	discoverModels,
	type getCursorModelMetadata,
	type replaceCursorModelMetadata,
} from "../src/model-discovery.js";
import { acquireSessionCursorAgent, __testUtils as sessionAgentTestUtils } from "../src/cursor-session-agent.js";
import { getCursorSessionScopeSnapshot } from "../src/cursor-session-scope.js";
import { streamCursor } from "../src/cursor-provider.js";
import { buildCursorPiToolBridgeSnapshot } from "../src/cursor-pi-tool-bridge.js";
import {
	CURSOR_ASK_QUESTION_BLOCKED_EVENT,
	CURSOR_ASK_QUESTION_TOOL_NAME,
	resolveCursorAskQuestionEnabled,
} from "../src/cursor-question-tool.js";
import { CURSOR_ACTIVATE_SKILL_TOOL_NAME } from "../src/cursor-skill-tool.js";
import { isCursorNativeToolDisplayRuntimeEnabled } from "../src/cursor-native-tool-display-state.js";
import { __testUtils as cursorSdkProcessErrorGuardTestUtils } from "../src/cursor-sdk-process-error-guard.js";

const mockedDiscover = vi.mocked(discoverModels);
const mockedStreamCursor = vi.mocked(streamCursor);

type DiscoverOptions = Parameters<typeof discoverModels>[0];

async function startQuestionTool() {
	process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "0";
	mockedDiscover.mockResolvedValueOnce([]);
	const pi = createExtensionPi();
	await extensionFactory(pi);
	await pi.runSessionStart();
	const tool = pi._tools.find((candidate) => candidate.name === CURSOR_ASK_QUESTION_TOOL_NAME);
	if (!tool) {
		throw new Error(`${CURSOR_ASK_QUESTION_TOOL_NAME} was not registered`);
	}
	return { pi, tool };
}

describe("extension registration and discovery", () => {
	expectTypeOf<typeof builtExtension>().toExtend<(pi: ExtensionAPI) => Promise<void>>();

	afterEach(resetIndexExtensionTestState);
	beforeEach(async () => {
		await resetIndexExtensionTestState();
		process.env["PI_CURSOR_ASK_QUESTION"] = "1";
	});

	it("keeps one process sink across extension initialization and the session lifecycle", async () => {
		mockedDiscover.mockResolvedValue([]);
		const pi = createExtensionPi();
		// Compare the actual method references, including methods inherited from the prototype.
		function methodIdentity<T, K extends keyof T>(target: T, key: K): T[K] {
			return target[key];
		}
		const originalEmit = methodIdentity(process, "emit");
		const originalWrite = methodIdentity(process.stdout, "write");
		await extensionFactory(pi);
		const filteredWrite = methodIdentity(process.stdout, "write");
		expect(filteredWrite).not.toBe(originalWrite); // installed before first session_start
		await extensionFactory(createExtensionPi());
		expect(methodIdentity(process.stdout, "write")).toBe(filteredWrite);
		expect(cursorSdkProcessErrorGuardTestUtils.activeSessionCount()).toBe(0);
		await pi.runSessionStart();
		expect(cursorSdkProcessErrorGuardTestUtils.activeSessionCount()).toBe(1);
		expect(methodIdentity(process, "emit")).not.toBe(originalEmit);
		await pi.runSessionStart({}, { reason: "reload" });
		expect(methodIdentity(process.stdout, "write")).toBe(filteredWrite);
		expect(cursorSdkProcessErrorGuardTestUtils.activeSessionCount()).toBe(1);
		await pi.runSessionShutdown({ reason: "reload" });
		expect(cursorSdkProcessErrorGuardTestUtils.activeSessionCount()).toBe(0);
		expect(methodIdentity(process, "emit")).toBe(originalEmit);
		expect(methodIdentity(process.stdout, "write")).toBe(filteredWrite); // no unfiltered reload interval
		await pi.runSessionShutdown({ reason: "quit" });
		expect(cursorSdkProcessErrorGuardTestUtils.activeSessionCount()).toBe(0);
		expect(methodIdentity(process.stdout, "write")).toBe(filteredWrite); // intentional process lifetime
	});

	it("registers Cursor runtime controls and one provider with correct fields", async () => {
		const mockModels = [makeProviderModelConfig("composer-2", { name: "Cursor Composer 2" })];
		mockedDiscover.mockResolvedValueOnce(mockModels);

		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const pi = createExtensionPi();
		await extensionFactory(pi);
		await pi.runSessionStart();

		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-fast",
			expect.objectContaining({ type: "boolean", default: false }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-no-fast",
			expect.objectContaining({ type: "boolean", default: false }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-mode",
			expect.objectContaining({ type: "string", default: "" }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-runtime",
			expect.objectContaining({ type: "string", default: "" }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-cloud-repo",
			expect.objectContaining({ type: "string", default: "" }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-cloud-branch",
			expect.objectContaining({ type: "string", default: "" }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-cloud-context",
			expect.objectContaining({ type: "string", default: "" }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-cloud-direct-push",
			expect.objectContaining({ type: "boolean", default: false }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-cloud-auto-create-pr",
			expect.objectContaining({ type: "boolean", default: false }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-cloud-skip-reviewer-request",
			expect.objectContaining({ type: "boolean", default: false }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-cloud-allow-local-state",
			expect.objectContaining({ type: "boolean", default: false }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-cloud-env",
			expect.objectContaining({ type: "string", default: "" }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-cloud-env-from-files",
			expect.objectContaining({ type: "boolean", default: false }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-cloud-env-type",
			expect.objectContaining({ type: "string", default: "" }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-cloud-env-name",
			expect.objectContaining({ type: "string", default: "" }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-auto-review",
			expect.objectContaining({ type: "boolean", default: false }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-sandbox",
			expect.objectContaining({ type: "boolean", default: false }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-local-resume",
			expect.objectContaining({ type: "boolean", default: false }),
		);
		expect(pi.registerFlag).toHaveBeenCalledWith(
			"cursor-no-local-resume",
			expect.objectContaining({ type: "boolean", default: false }),
		);
		expect(pi.registerCommand).toHaveBeenCalledWith("cursor-fast", commandWithDescription("Toggle Cursor fast"));
		expect(pi.registerCommand).toHaveBeenCalledWith(
			"cursor-mode",
			commandWithDescription("Set Cursor SDK conversation mode"),
		);
		expect(pi.registerCommand).toHaveBeenCalledWith("cursor-runtime", commandWithDescription("Set Cursor runtime"));
		expect(pi.registerCommand).toHaveBeenCalledWith(
			"cursor-tools",
			commandWithDescription("Show current-registry Cursor tool exposure eligibility"),
		);
		expect(pi.registerCommand).toHaveBeenCalledWith(
			"cursor-http",
			commandWithDescription("Toggle Cursor SDK HTTP/1.1"),
		);
		expect(pi.registerCommand).toHaveBeenCalledWith(
			"cursor-cloud",
			commandWithDescription("recorded Cursor cloud agents"),
		);
		expect(pi.registerCommand).toHaveBeenCalledWith(
			"cursor-local-resume-cleanup",
			commandWithDescription("superseded local Cursor SDK agents"),
		);
		expect(pi.registerCommand).toHaveBeenCalledWith(
			"cursor-refresh-models",
			commandWithDescription("Refresh the live Cursor model catalog"),
		);
		expect(pi.registerCommand).toHaveBeenCalledWith("cursor-abort", commandWithDescription("pending local Cursor run"));
		expect(pi.registerCommand).toHaveBeenCalledWith(
			"cursor-refresh-config",
			commandWithDescription("Refresh filesystem Cursor config"),
		);
		expect(pi.registerTool).toHaveBeenCalledTimes(10);
		expect(pi._tools.map((tool) => tool.name)).toEqual([
			CURSOR_ASK_QUESTION_TOOL_NAME,
			CURSOR_ACTIVATE_SKILL_TOOL_NAME,
			"read",
			"bash",
			"edit",
			"write",
			"grep",
			"find",
			"ls",
			"cursor",
		]);
		expect(pi._tools.find((tool) => tool.name === CURSOR_ASK_QUESTION_TOOL_NAME)?.promptSnippet).toContain(
			"Do not prompt",
		);
		const skillTool = pi._tools.find((tool) => tool.name === CURSOR_ACTIVATE_SKILL_TOOL_NAME);
		expect(skillTool?.description).toContain("Agent Skill");
		expect(skillTool?.promptSnippet).toBeUndefined();
		expect(skillTool?.promptGuidelines).toBeUndefined();
		const replayTool = pi._tools.find((tool) => tool.name === "cursor");
		expect(replayTool?.promptSnippet).toBeUndefined();
		expect(replayTool?.promptGuidelines).toBeUndefined();
		expect(pi.setActiveTools).toHaveBeenCalledWith(["read", "bash", "edit", "write", CURSOR_ASK_QUESTION_TOOL_NAME]);
		expect(pi.on).toHaveBeenCalledWith("session_start", expect.any(Function));
		expect(pi.on).toHaveBeenCalledWith("before_agent_start", expect.any(Function));
		expect(pi.on).toHaveBeenCalledWith("turn_start", expect.any(Function));
		expect(pi.on).toHaveBeenCalledWith("model_select", expect.any(Function));
		expect(mockedDiscover).toHaveBeenCalledOnce();
		expect(pi.registerProvider).toHaveBeenCalledOnce();

		const [call] = pi._registered;
		assert.isDefined(call);
		expect(call.name).toBe("cursor");
		expect(call.config.name).toBe("Cursor");
		expect(call.config.apiKey).toBeUndefined();
		expect(call.provider?.auth.apiKey).toHaveProperty("login", expect.any(Function));
		expect(call.config.api).toBe("cursor-sdk");
		expect(call.config.models).toEqual([expect.objectContaining(mockModels[0])]);
		expect(call.config.streamSimple).toEqual(expect.any(Function));
	});

	it("registers a lazy Cursor stream wrapper that delegates only when invoked", async () => {
		const mockModels = [makeProviderModelConfig("composer-2", { name: "Cursor Composer 2" })];
		mockedDiscover.mockResolvedValueOnce(mockModels);
		const inner = createAssistantMessageEventStream();
		mockedStreamCursor.mockImplementationOnce(() => inner);
		const pi = createExtensionPi();
		await extensionFactory(pi);

		expect(mockedStreamCursor).not.toHaveBeenCalled();
		await pi.runSessionStart();
		const headers = {};
		await pi.invokeEvent("before_provider_headers", { type: "before_provider_headers", headers });
		const streamSimple = pi._registered[0]?.config.streamSimple;
		assert.isDefined(streamSimple);
		const stream = streamSimple(makeModel("composer-2"), normalizeContext(makeContext()), {
			apiKey: "test-key",
			headers,
		});
		const resultPromise = stream.result();
		await Promise.resolve();
		const message = makeAssistantMessage("done");
		inner.push({ type: "done", reason: "stop", message });

		await expect(resultPromise).resolves.toBe(message);
		expect(mockedStreamCursor).toHaveBeenCalledOnce();
	});

	it("reports and scrubs synchronous Cursor provider runtime failures through the stream", async () => {
		const apiKey = "cursor-dogfood-secret-key";
		mockedStreamCursor.mockImplementationOnce(() => {
			throw new Error(`synchronous provider failure: Bearer ${apiKey}`);
		});
		mockedDiscover.mockResolvedValueOnce([]);
		const pi = createExtensionPi();
		await extensionFactory(pi);
		await pi.runSessionStart();
		const headers = {};
		await pi.invokeEvent("before_provider_headers", { type: "before_provider_headers", headers });
		const streamSimple = pi._registered[0]?.config.streamSimple;
		assert.isDefined(streamSimple);
		const stream = streamSimple(makeModel("composer-2"), normalizeContext(makeContext()), { apiKey, headers });
		const events: AssistantMessageEvent[] = [];
		const consumeEvents = (async () => {
			for await (const event of stream) {
				events.push(event);
			}
		})();

		const result = await stream.result();
		await consumeEvents;

		expect(events).toHaveLength(1);
		const [errorEvent] = events;
		expect(errorEvent).toMatchObject({ type: "error", reason: "error" });
		if (errorEvent?.type !== "error") {
			throw new Error("Expected a provider error event");
		}
		expect(errorEvent.error).toBe(result);
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toMatch(/^Cursor provider runtime failed: /);
		expect(result.errorMessage).toContain("[redacted]");
		expect(result.errorMessage).not.toContain(apiKey);
	});

	it("keeps registered replay tools inactive by default across model changes", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		mockedDiscover.mockResolvedValueOnce([]);
		const pi = createExtensionPi();
		await extensionFactory(pi);
		await pi.runSessionStart();

		expect(pi._activeToolNames()).not.toContain("cursor");
		expect(pi._activeToolNames()).toContain(CURSOR_ASK_QUESTION_TOOL_NAME);

		await pi.runModelSelect(makeHarnessModel("openai-codex", "openai-codex-responses", "gpt-5.5"));
		expect(pi._activeToolNames()).not.toContain("cursor");
		expect(pi._activeToolNames()).not.toContain(CURSOR_ASK_QUESTION_TOOL_NAME);
		expect(pi._activeToolNames()).not.toContain("grep");
		expect(pi._activeToolNames()).not.toContain("find");
		expect(pi._activeToolNames()).toContain("read");

		await pi.runModelSelect(makeModel("composer-2.5"));
		expect(pi._activeToolNames()).not.toContain("cursor");
		expect(pi._activeToolNames()).toContain(CURSOR_ASK_QUESTION_TOOL_NAME);
	});

	it("registers replay wrappers without activating them when session startup did not know the model", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		mockedDiscover.mockResolvedValueOnce([]);
		const pi = createExtensionPi();
		await extensionFactory(pi);
		await pi.runSessionStart({ model: undefined });

		expect(pi._tools.map((tool) => tool.name)).toEqual([
			CURSOR_ASK_QUESTION_TOOL_NAME,
			CURSOR_ACTIVATE_SKILL_TOOL_NAME,
		]);
		expect(pi._activeToolNames()).not.toContain("cursor");
		expect(pi._activeToolNames()).not.toContain("grep");
		expect(pi._activeToolNames()).not.toContain(CURSOR_ASK_QUESTION_TOOL_NAME);

		await pi.runBeforeAgentStart({ model: makeModel("composer-2.5") });

		expect(pi._tools.map((tool) => tool.name)).toContain("cursor");
		expect(pi._tools.map((tool) => tool.name)).toContain("grep");
		expect(pi._activeToolNames()).not.toContain("cursor");
		expect(pi._activeToolNames()).not.toContain("grep");
		expect(pi._activeToolNames()).toContain(CURSOR_ASK_QUESTION_TOOL_NAME);
		expect(buildCursorPiToolBridgeSnapshot(pi).piToolNameToMcpToolName.get(CURSOR_ASK_QUESTION_TOOL_NAME)).toBe(
			"pi__cursor_ask_question",
		);

		pi.setActiveTools(["read", "bash", "edit", "write"]);
		expect(pi._activeToolNames()).not.toContain("cursor");
		expect(pi._activeToolNames()).not.toContain("grep");
		expect(pi._activeToolNames()).not.toContain(CURSOR_ASK_QUESTION_TOOL_NAME);

		await pi.runTurnStart({ model: makeModel("composer-2.5") });

		expect(pi._activeToolNames()).not.toContain("cursor");
		expect(pi._activeToolNames()).not.toContain("grep");
		expect(pi._activeToolNames()).toContain(CURSOR_ASK_QUESTION_TOOL_NAME);
	});

	it("does not reactivate Cursor-only tools when pi tools are disabled", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		mockedDiscover.mockResolvedValueOnce([]);
		const pi = createExtensionPiWithOptions({ activeTools: [] });
		await extensionFactory(pi);

		await pi.runSessionStart({ model: makeModel("composer-2.5") });
		await pi.runBeforeAgentStart({ model: makeModel("composer-2.5") });
		await pi.runTurnStart({ model: makeModel("composer-2.5") });

		expect(pi._activeToolNames()).toEqual([]);
		expect(buildCursorPiToolBridgeSnapshot(pi).tools).toEqual([]);
	});

	it.each(["json", "rpc"] as const)(
		"registers native replay tools in %s mode for structured host-tool events",
		async (mode) => {
			mockedDiscover.mockResolvedValueOnce([]);
			const pi = createExtensionPi();
			await extensionFactory(pi);

			await pi.runSessionStart({ mode, hasUI: false });
			await pi.runBeforeAgentStart({ mode, hasUI: false, model: makeModel("composer-2.5") });
			await pi.runTurnStart({ mode, hasUI: false, model: makeModel("composer-2.5") });

			expect(pi._tools.map((tool) => tool.name)).toContain("cursor");
			expect(pi._tools.map((tool) => tool.name)).toContain("grep");
			expect(pi._activeToolNames()).toContain(CURSOR_ASK_QUESTION_TOOL_NAME);
			expect(pi._activeToolNames()).not.toContain("cursor");
			expect(pi._activeToolNames()).not.toContain("grep");
		},
	);

	it("keeps print mode native replay registration off by default", async () => {
		mockedDiscover.mockResolvedValueOnce([]);
		const pi = createExtensionPi();
		await extensionFactory(pi);

		await pi.runSessionStart({ mode: "print", hasUI: false });
		await pi.runBeforeAgentStart({ mode: "print", hasUI: false, model: makeModel("composer-2.5") });
		await pi.runTurnStart({ mode: "print", hasUI: false, model: makeModel("composer-2.5") });

		expect(pi._tools.map((tool) => tool.name)).toEqual([
			CURSOR_ASK_QUESTION_TOOL_NAME,
			CURSOR_ACTIVATE_SKILL_TOOL_NAME,
		]);
		expect(pi._activeToolNames()).toContain(CURSOR_ASK_QUESTION_TOOL_NAME);
		expect(pi._activeToolNames()).not.toContain("cursor");
		expect(pi._activeToolNames()).not.toContain("grep");
	});

	it("disables replay in print mode without touching the active loadout", async () => {
		mockedDiscover.mockResolvedValueOnce([]);
		const pi = createExtensionPi();
		await extensionFactory(pi);

		await pi.runSessionStart({ mode: "json", hasUI: false });
		pi.setActiveTools(["grep", CURSOR_ASK_QUESTION_TOOL_NAME]);
		expect(isCursorNativeToolDisplayRuntimeEnabled()).toBe(true);

		await pi.runTurnStart({ mode: "print", hasUI: false, model: makeModel("composer-2.5") });

		expect(isCursorNativeToolDisplayRuntimeEnabled()).toBe(false);
		expect(pi._activeToolNames()).toEqual(["grep", CURSOR_ASK_QUESTION_TOOL_NAME]);

		await pi.runTurnStart({ mode: "json", hasUI: false, model: makeModel("composer-2.5") });

		expect(isCursorNativeToolDisplayRuntimeEnabled()).toBe(true);
		expect(pi._activeToolNames()).toEqual(["grep", CURSOR_ASK_QUESTION_TOOL_NAME]);
	});

	it.each([
		{
			options: [
				{ label: "Web app", value: "web" },
				{ label: "CLI", value: "cli" },
			],
			expectedValue: "web",
		},
		{ options: ["Web app", "CLI"], expectedValue: "Web app" },
	])(
		"asks Cursor questions through pi UI selection with $expectedValue option values",
		async ({ options, expectedValue }) => {
			const { pi, tool } = await startQuestionTool();
			const select = vi.fn<Ui["select"]>().mockResolvedValue("Web app");
			const input = vi.fn<Ui["input"]>();
			const { signal } = new AbortController();
			const listenerPayloads: unknown[] = [];
			const unsubscribe = pi.events.on(CURSOR_ASK_QUESTION_BLOCKED_EVENT, (payload) => {
				listenerPayloads.push(payload);
			});
			const result = await tool.execute(
				"question-1",
				{
					question: "What kind of calculator should Cursor plan?",
					options,
					allowCustom: false,
				},
				signal,
				undefined,
				createExtensionTestContext({
					ui: { notify: vi.fn<Ui["notify"]>(), setStatus: vi.fn<Ui["setStatus"]>(), select, input },
				}),
			);

			unsubscribe();
			expect(listenerPayloads).toEqual([{ active: true }, { active: false }]);
			expect(select).toHaveBeenCalledWith("What kind of calculator should Cursor plan?", ["Web app", "CLI"], {
				signal,
			});
			expect(input).not.toHaveBeenCalled();
			expect(result.content).toEqual([{ type: "text", text: "User answered: Web app" }]);
			expect(result.details).toMatchObject({ uiAvailable: true, cancelled: false });
			expect(result.details).toHaveProperty("answers", [
				{
					id: "question_1",
					question: "What kind of calculator should Cursor plan?",
					answer: "Web app",
					value: expectedValue,
					wasCustom: false,
					cancelled: false,
				},
			]);
			expect(pi._eventsEmitted.filter((entry) => entry.channel === CURSOR_ASK_QUESTION_BLOCKED_EVENT)).toEqual([
				{ channel: CURSOR_ASK_QUESTION_BLOCKED_EVENT, data: { active: true } },
				{ channel: CURSOR_ASK_QUESTION_BLOCKED_EVENT, data: { active: false } },
			]);
			expect(tool.executionMode).toBe("sequential");
		},
	);

	const customLabel = "Type a custom answer";
	it.each([
		{
			scenario: "selects a listed option named like the custom-answer entry",
			params: { question: "Label?", options: [customLabel, "Other"] },
			pick: (choices: string[]) => choices[0],
			typed: undefined,
			dialogs: [["select", "Label?", [customLabel, "Other", `${customLabel} (2)`]]],
			answer: { answer: customLabel, value: customLabel, wasCustom: false, cancelled: false },
		},
		{
			scenario: "keeps that option a selection when custom answers are off",
			params: { question: "Label?", options: [customLabel, "Other"], allowCustom: false },
			pick: (choices: string[]) => choices[0],
			typed: undefined,
			dialogs: [["select", "Label?", [customLabel, "Other"]]],
			answer: { answer: customLabel, value: customLabel, wasCustom: false, cancelled: false },
		},
		{
			scenario: "types a custom answer from the uniquely labelled entry",
			params: { question: "Label?", options: [customLabel, "Other"] },
			pick: (choices: string[]) => choices.at(-1),
			typed: "  Mobile  ",
			dialogs: [
				["select", "Label?", [customLabel, "Other", `${customLabel} (2)`]],
				["input", "Label?", "Type your answer"],
			],
			answer: { answer: "Mobile", value: "Mobile", wasCustom: true, cancelled: false },
		},
		{
			scenario: "records a dismissed free-text answer as cancelled custom input",
			params: { question: "Describe it" },
			pick: () => undefined,
			typed: undefined,
			dialogs: [["input", "Describe it", "Type your answer"]],
			answer: { answer: null, wasCustom: true, cancelled: true },
		},
	])("$scenario", async ({ params, pick, typed, dialogs, answer }) => {
		const { tool } = await startQuestionTool();
		const opened: unknown[] = [];
		const select = vi.fn<Ui["select"]>(async (title: string, choices: string[]) => {
			opened.push(["select", title, choices]);
			return pick(choices);
		});
		const input = vi.fn<Ui["input"]>(async (title: string, placeholder?: string) => {
			opened.push(["input", title, placeholder]);
			return typed;
		});
		const result = await tool.execute(
			"question-custom",
			params,
			undefined,
			undefined,
			createExtensionTestContext({
				ui: { notify: vi.fn<Ui["notify"]>(), setStatus: vi.fn<Ui["setStatus"]>(), select, input },
			}),
		);

		expect(opened).toEqual(dialogs);
		expect(result.details).toMatchObject({ cancelled: answer.cancelled });
		expect(result.details).toHaveProperty("answers", [{ id: "question_1", question: params.question, ...answer }]);
	});

	it("clears pi-cursor-sdk:ask-question:blocked when the Cursor question UI is cancelled", async () => {
		const { pi, tool } = await startQuestionTool();
		const select = vi.fn<Ui["select"]>().mockResolvedValue(undefined);
		const result = await tool.execute(
			"question-cancel",
			{
				question: "Proceed?",
				options: ["Yes", "No"],
				allowCustom: false,
			},
			undefined,
			undefined,
			createExtensionTestContext({
				ui: { notify: vi.fn<Ui["notify"]>(), setStatus: vi.fn<Ui["setStatus"]>(), select, input: vi.fn<Ui["input"]>() },
			}),
		);

		expect(result.details).toMatchObject({ cancelled: true });
		expect(result.details).toHaveProperty("answers", [
			{ id: "question_1", question: "Proceed?", answer: null, wasCustom: false, cancelled: true },
		]);
		expect(pi._eventsEmitted.filter((entry) => entry.channel === CURSOR_ASK_QUESTION_BLOCKED_EVENT)).toEqual([
			{ channel: CURSOR_ASK_QUESTION_BLOCKED_EVENT, data: { active: true } },
			{ channel: CURSOR_ASK_QUESTION_BLOCKED_EVENT, data: { active: false } },
		]);
	});

	it("clears pi-cursor-sdk:ask-question:blocked when the Cursor question UI rejects", async () => {
		const { pi, tool } = await startQuestionTool();
		const select = vi.fn<Ui["select"]>().mockRejectedValue(new Error("UI failed"));
		await expect(
			tool.execute(
				"question-reject",
				{
					question: "Proceed?",
					options: ["Yes", "No"],
					allowCustom: false,
				},
				undefined,
				undefined,
				createExtensionTestContext({
					ui: {
						notify: vi.fn<Ui["notify"]>(),
						setStatus: vi.fn<Ui["setStatus"]>(),
						select,
						input: vi.fn<Ui["input"]>(),
					},
				}),
			),
		).rejects.toThrow("UI failed");

		expect(pi._eventsEmitted.filter((entry) => entry.channel === CURSOR_ASK_QUESTION_BLOCKED_EVENT)).toEqual([
			{ channel: CURSOR_ASK_QUESTION_BLOCKED_EVENT, data: { active: true } },
			{ channel: CURSOR_ASK_QUESTION_BLOCKED_EVENT, data: { active: false } },
		]);
	});

	it("registers Cursor pi tool bridge state and activates the Cursor question tool", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "0";
		mockedDiscover.mockResolvedValueOnce([]);
		const pi = createExtensionPi();

		await extensionFactory(pi);
		await pi.runSessionStart();

		expect(cursorPiToolBridgeTestUtils.getRegisteredBridgeForTests()?.isEnabled()).toBe(true);
		expect(pi.on).toHaveBeenCalledWith("session_shutdown", expect.any(Function));
		expect(pi._activeToolNames()).toContain(CURSOR_ASK_QUESTION_TOOL_NAME);

		const snapshot = buildCursorPiToolBridgeSnapshot(pi);
		expect(snapshot.piToolNameToMcpToolName.get(CURSOR_ASK_QUESTION_TOOL_NAME)).toBe("pi__cursor_ask_question");
		expect(snapshot.tools.find((tool) => tool.piToolName === CURSOR_ASK_QUESTION_TOOL_NAME)?.description).toContain(
			"Ask the user",
		);
	});

	it("leaves the Cursor question tool off unless PI_CURSOR_ASK_QUESTION is enabled", async () => {
		expect(resolveCursorAskQuestionEnabled({})).toBe(false);
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "0";
		process.env["PI_CURSOR_ASK_QUESTION"] = "0";
		mockedDiscover.mockResolvedValueOnce([]);
		const bridgeToolName = "sem_reindex";
		const pi = createExtensionPiWithOptions({
			initialTools: [createTestToolInfo(bridgeToolName)],
			activeTools: [bridgeToolName],
		});

		await extensionFactory(pi);
		await pi.runSessionStart();

		expect(cursorPiToolBridgeTestUtils.getRegisteredBridgeForTests()?.isEnabled()).toBe(true);
		expect(pi._tools.map((tool) => tool.name)).not.toContain(CURSOR_ASK_QUESTION_TOOL_NAME);
		expect(pi._activeToolNames()).not.toContain(CURSOR_ASK_QUESTION_TOOL_NAME);
		const snapshot = buildCursorPiToolBridgeSnapshot(pi);
		expect(snapshot.piToolNameToMcpToolName.has(CURSOR_ASK_QUESTION_TOOL_NAME)).toBe(false);
		expect(snapshot.piToolNameToMcpToolName.get(bridgeToolName)).toBe(`pi__${bridgeToolName}`);
	});

	it("honors PI_CURSOR_PI_TOOL_BRIDGE=0 at the extension registration path", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "0";
		process.env["PI_CURSOR_PI_TOOL_BRIDGE"] = "0";
		mockedDiscover.mockResolvedValueOnce([]);
		const pi = createExtensionPi();

		await extensionFactory(pi);
		await pi.runSessionStart();

		expect(cursorPiToolBridgeTestUtils.getRegisteredBridgeForTests()?.isEnabled()).toBe(false);
		expect(pi.setActiveTools).not.toHaveBeenCalled();
	});

	it.each([
		{ result: { aborted: true, errors: new Map() }, message: "Cursor model catalog refresh was cancelled." },
		{
			result: { aborted: false, errors: new Map([["cursor", new Error("synthetic failure")]]) },
			message: "Cursor model catalog refresh failed; the previous catalog was retained.",
		},
	])("reports native refresh outcome truthfully: $message", async ({ result, message }) => {
		mockedDiscover.mockResolvedValueOnce([]);
		const pi = createExtensionPi();
		await extensionFactory(pi);
		const notify = vi.fn<Ui["notify"]>();
		const signal = new AbortController().signal;
		const context = createExtensionCommandContext({ hasUI: true, signal, ui: { notify } });
		const refresh = vi.spyOn(context.modelRegistry, "refresh").mockResolvedValue(result);
		try {
			await pi.runCommand("cursor-refresh-models", "", context);
			expect(refresh).toHaveBeenCalledWith({ providers: ["cursor"], allowNetwork: true, force: true, signal });
		} finally {
			refresh.mockRestore();
		}
		expect(pi.registerProvider).toHaveBeenCalledOnce();
		expect(mockedDiscover).toHaveBeenCalledOnce();
		expect(notify).toHaveBeenCalledExactlyOnceWith(message, "warning");
	});

	it("refreshes the current Cursor SDK agent config through a command", async () => {
		mockedDiscover.mockResolvedValueOnce([]);
		const pi = createExtensionPi();
		await extensionFactory(pi);
		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: vi.fn<TestContext["sessionManager"]["getSessionFile"]>(
					() => "/tmp/sessions/refresh-config.jsonl",
				),
			},
		});
		const reload = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		await acquireSessionCursorAgent({
			scope: getCursorSessionScopeSnapshot(pi),
			apiKey: "test-key",
			agentMode: "agent",
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent: vi.fn<CreateAgent>().mockResolvedValue(
				asMockSdkAgent({
					agentId: "agent-refresh-config",
					reload,
					[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
				}),
			),
		});
		const notify = vi.fn<Ui["notify"]>();

		await pi.runCommand(
			"cursor-refresh-config",
			"",
			createExtensionCommandContext({ model: makeModel("composer-2.5"), ui: { notify } }),
		);

		expect(reload).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledWith("Cursor SDK agent config refreshed.", "info");
		await sessionAgentTestUtils.disposeAllSessionCursorAgents();
	});

	it("handles cursor-refresh-config before an agent exists", async () => {
		mockedDiscover.mockResolvedValueOnce([]);
		const pi = createExtensionPi();
		await extensionFactory(pi);
		const notify = vi.fn<Ui["notify"]>();

		await pi.runCommand(
			"cursor-refresh-config",
			"",
			createExtensionCommandContext({ model: makeModel("composer-2.5"), ui: { notify } }),
		);

		expect(notify).toHaveBeenCalledWith(
			"No Cursor SDK agent exists yet; config will load on the next Cursor run.",
			"warning",
		);
	});

	it("handles cursor-refresh-config on non-Cursor models", async () => {
		mockedDiscover.mockResolvedValueOnce([]);
		const pi = createExtensionPi();
		await extensionFactory(pi);
		const notify = vi.fn<Ui["notify"]>();

		await pi.runCommand(
			"cursor-refresh-config",
			"",
			createExtensionCommandContext({ model: makeHarnessModel("openai", "openai-chat", "gpt-test"), ui: { notify } }),
		);

		expect(notify).toHaveBeenCalledWith("Cursor config refresh is available only for Cursor models.", "info");
	});

	it("notifies fallback discovery issues after delayed Cursor model selection", async () => {
		mockedDiscover.mockImplementationOnce(async (options: DiscoverOptions) => {
			options?.onCatalog?.({
				source: "bundled",
				issue: {
					reason: "missing-api-key",
					message: "missing key; using fallback models",
				},
			});
			return [makeProviderModelConfig("composer-2", { name: "Cursor Composer 2" })];
		});

		const pi = createExtensionPi();
		await extensionFactory(pi);

		const notify = vi.fn<Ui["notify"]>();
		await pi.runSessionStart({
			hasUI: true,
			model: makeHarnessModel("anthropic", "anthropic-messages", "claude-sonnet-4-5"),
			ui: { notify, setStatus: vi.fn<Ui["setStatus"]>() },
			sessionManager: { getBranch: vi.fn<() => ReturnType<TestContext["sessionManager"]["getBranch"]>>(() => []) },
		});
		expect(notify).not.toHaveBeenCalled();

		await pi.runModelSelect(makeHarnessModel("cursor", "cursor-sdk", "composer-2"), {
			hasUI: true,
			ui: { notify, setStatus: vi.fn<Ui["setStatus"]>() },
		});

		expect(notify).toHaveBeenCalledWith("missing key; using fallback models", "warning");
	});

	it("notifies fallback discovery issues once per Cursor session scope", async () => {
		mockedDiscover.mockImplementationOnce(async (options: DiscoverOptions) => {
			options?.onCatalog?.({
				source: "bundled",
				issue: {
					reason: "missing-api-key",
					message: "missing key; using fallback models",
				},
			});
			return [makeProviderModelConfig("composer-2", { name: "Cursor Composer 2" })];
		});

		const pi = createExtensionPi();
		await extensionFactory(pi);

		const notify = vi.fn<Ui["notify"]>();
		const cursorModel = makeHarnessModel("cursor", "cursor-sdk", "composer-2");
		await pi.runSessionStart({
			hasUI: true,
			model: cursorModel,
			ui: { notify, setStatus: vi.fn<Ui["setStatus"]>() },
			sessionManager: {
				getSessionFile: vi.fn<TestContext["sessionManager"]["getSessionFile"]>(() => "/tmp/session-one.jsonl"),
				getBranch: vi.fn<() => ReturnType<TestContext["sessionManager"]["getBranch"]>>(() => []),
			},
		});
		await pi.runTurnStart({
			hasUI: true,
			model: cursorModel,
			ui: { notify, setStatus: vi.fn<Ui["setStatus"]>() },
			sessionManager: {
				getSessionFile: vi.fn<TestContext["sessionManager"]["getSessionFile"]>(() => "/tmp/session-one.jsonl"),
				getBranch: vi.fn<() => ReturnType<TestContext["sessionManager"]["getBranch"]>>(() => []),
			},
		});
		await pi.runSessionStart({
			hasUI: true,
			model: cursorModel,
			ui: { notify, setStatus: vi.fn<Ui["setStatus"]>() },
			sessionManager: {
				getSessionFile: vi.fn<TestContext["sessionManager"]["getSessionFile"]>(() => "/tmp/session-two.jsonl"),
				getBranch: vi.fn<() => ReturnType<TestContext["sessionManager"]["getBranch"]>>(() => []),
			},
		});

		expect(notify).toHaveBeenCalledTimes(2);
		expect(notify).toHaveBeenNthCalledWith(1, "missing key; using fallback models", "warning");
		expect(notify).toHaveBeenNthCalledWith(2, "missing key; using fallback models", "warning");
	});

	it("does not notify fallback discovery issues without UI", async () => {
		mockedDiscover.mockImplementationOnce(async (options: DiscoverOptions) => {
			options?.onCatalog?.({
				source: "bundled",
				issue: {
					reason: "empty-model-list",
					message: "Cursor model discovery returned no models; using fallback Cursor model list.",
				},
			});
			return [];
		});

		const pi = createExtensionPi();
		await extensionFactory(pi);

		const notify = vi.fn<Ui["notify"]>();
		await pi.runSessionStart({
			hasUI: false,
			ui: { notify, setStatus: vi.fn<Ui["setStatus"]>() },
			sessionManager: { getBranch: vi.fn<() => ReturnType<TestContext["sessionManager"]["getBranch"]>>(() => []) },
		});

		expect(notify).not.toHaveBeenCalled();
	});
});
