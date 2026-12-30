import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	registerCursorRuntimeControls,
	getEffectiveFastForModelId,
	getCursorProviderAgentModeOrThrow,
	__testUtils,
} from "../src/cursor-state.js";
import { __testUtils as modelDiscoveryTestUtils } from "../src/model-discovery.js";
import type { ModelListItem } from "@cursor/sdk";
import type { Api } from "@earendil-works/pi-ai";
import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { required } from "./helpers/required.js";
import { getCursorSdkUserConfigPath } from "../src/cursor-config-file.js";
import { CURSOR_HTTP1_ENV } from "../src/cursor-config.js";
import { getCursorCliConfig } from "../src/cursor-runtime-state.js";
import { registerCursorSessionScope } from "../src/cursor-session-scope.js";
import {
	createExtensionCommandContext,
	createExtensionTestContext,
	createPiHarness,
	makeHarnessModel,
	makeModel,
} from "./helpers/pi-harness.js";
import { createTestToolInfo } from "./helpers/tool-fixtures.js";
import {
	__testUtils as cleanupTestUtils,
	CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE,
} from "../src/cursor-session-agent-cleanup.js";

const modelItems: ModelListItem[] = [
	{
		id: "composer-2",
		displayName: "Cursor Composer 2",
		parameters: [{ id: "fast", displayName: "Fast", values: [{ value: "false" }, { value: "true" }] }],
		variants: [
			{
				params: [{ id: "fast", value: "true" }],
				displayName: "Cursor Composer 2",
				isDefault: true,
			},
		],
	},
	{
		id: "composer-2.5",
		displayName: "Cursor Composer 2.5",
		aliases: ["composer-2-5"],
		parameters: [{ id: "fast", displayName: "Fast", values: [{ value: "false" }, { value: "true" }] }],
		variants: [
			{
				params: [{ id: "fast", value: "true" }],
				displayName: "Cursor Composer 2.5",
				isDefault: true,
			},
		],
	},
	{
		id: "gpt-5.5",
		displayName: "GPT-5.5",
		parameters: [
			{ id: "context", displayName: "Context", values: [{ value: "1m" }, { value: "272k" }] },
			{ id: "reasoning", displayName: "Reasoning", values: [{ value: "none" }, { value: "medium" }] },
			{ id: "fast", displayName: "Fast", values: [{ value: "false" }, { value: "true" }] },
		],
		variants: [
			{
				params: [
					{ id: "context", value: "1m" },
					{ id: "reasoning", value: "medium" },
					{ id: "fast", value: "false" },
				],
				displayName: "GPT-5.5",
				isDefault: true,
			},
		],
	},
	{
		id: "gemini-3.1-pro",
		displayName: "Gemini 3.1 Pro",
		variants: [{ params: [], displayName: "Gemini 3.1 Pro", isDefault: true }],
	},
];

function createCursorRuntimeHarness(
	options: {
		modelId?: string;
		provider?: string;
		api?: Api;
		branch?: SessionEntry[];
		cursorFastFlag?: boolean;
		cursorNoFastFlag?: boolean;
		cursorModeFlag?: boolean | string;
		cursorLocalResumeFlag?: boolean;
		cursorNoLocalResumeFlag?: boolean;
		mode?: ExtensionContext["mode"];
		hasUI?: boolean;
		cwd?: string;
		sessionManager?: ExtensionContext["sessionManager"];
	} = {},
) {
	const pi = createPiHarness({
		flagValues: {
			"cursor-fast": options.cursorFastFlag ?? false,
			"cursor-no-fast": options.cursorNoFastFlag ?? false,
			"cursor-mode": options.cursorModeFlag ?? "",
			"cursor-local-resume": options.cursorLocalResumeFlag ?? false,
			"cursor-no-local-resume": options.cursorNoLocalResumeFlag ?? false,
		},
	});
	const notify = vi.fn<ExtensionContext["ui"]["notify"]>();
	const setStatus = vi.fn<ExtensionContext["ui"]["setStatus"]>();
	const getBranch = vi.fn<() => SessionEntry[]>(() => options.branch ?? []);
	const ctx = createExtensionTestContext({
		cwd: options.cwd ?? process.cwd(),
		mode: options.mode ?? "tui",
		hasUI: options.hasUI ?? true,
		model:
			options.modelId !== undefined
				? makeHarnessModel(options.provider ?? "cursor", options.api ?? "cursor-sdk", options.modelId)
				: undefined,
		ui: { notify, setStatus },
		sessionManager: options.sessionManager ?? { getBranch },
	});
	registerCursorSessionScope(pi);
	registerCursorRuntimeControls(pi);
	const commandCtx = createExtensionCommandContext({
		cwd: ctx.cwd,
		model: ctx.model,
		ui: ctx.ui,
		sessionManager: ctx.sessionManager,
	});
	const runRegisteredCommand = (name: string, args: string) =>
		required(pi._commands.get(name), `Expected ${name} command`).handler(args, commandCtx);
	return { pi, ctx, commandCtx, commands: pi._commands, notify, setStatus, getBranch, runRegisteredCommand };
}

describe("Cursor runtime state", () => {
	let tmpAgentDir: string;
	const originalAgentDir = process.env["PI_CODING_AGENT_DIR"];
	const originalHttp1Env = process.env[CURSOR_HTTP1_ENV];

	beforeEach(() => {
		tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-state-"));
		process.env["PI_CODING_AGENT_DIR"] = tmpAgentDir;
		delete process.env[CURSOR_HTTP1_ENV];
		__testUtils.resetCursorModeStateForTests();
		modelDiscoveryTestUtils.registerModelItems(modelItems);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		if (originalAgentDir === undefined) {
			delete process.env["PI_CODING_AGENT_DIR"];
		} else {
			process.env["PI_CODING_AGENT_DIR"] = originalAgentDir;
		}
		if (originalHttp1Env === undefined) {
			delete process.env[CURSOR_HTTP1_ENV];
		} else {
			process.env[CURSOR_HTTP1_ENV] = originalHttp1Env;
		}
		rmSync(tmpAgentDir, { recursive: true, force: true });
		vi.clearAllMocks();
	});

	it("defaults Cursor SDK mode to agent", async () => {
		const { pi, ctx, setStatus } = createCursorRuntimeHarness({ modelId: "gpt-5.5@1m" });

		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

		expect(getCursorProviderAgentModeOrThrow()).toBe("agent");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");
	});

	it("forces Cursor SDK plan mode with --cursor-mode without writing session state", async () => {
		const { pi, ctx, setStatus } = createCursorRuntimeHarness({ modelId: "gpt-5.5@1m", cursorModeFlag: "plan" });

		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

		expect(getCursorProviderAgentModeOrThrow()).toBe("plan");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · plan");
		expect(pi.appendEntry).not.toHaveBeenCalled();
	});

	it("forces Cursor SDK agent mode with --cursor-mode over a persisted plan preference", async () => {
		const { pi, ctx, setStatus } = createCursorRuntimeHarness({
			modelId: "gpt-5.5@1m",
			cursorModeFlag: "agent",
			branch: [
				{
					type: "custom",
					id: "mode-entry",
					parentId: null,
					timestamp: new Date(0).toISOString(),
					customType: "cursor-mode-state",
					data: { mode: "plan" },
				},
			],
		});

		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

		expect(getCursorProviderAgentModeOrThrow()).toBe("agent");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");
		expect(pi.appendEntry).not.toHaveBeenCalled();
	});

	it("reports invalid --cursor-mode values in UI sessions and rejects provider mode reads", async () => {
		const { pi, ctx, notify, setStatus } = createCursorRuntimeHarness({
			modelId: "gpt-5.5@1m",
			cursorModeFlag: "review",
		});

		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

		expect(notify).toHaveBeenCalledWith('Invalid --cursor-mode "review". Use "agent" or "plan".', "error");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · mode invalid");
		expect(() => getCursorProviderAgentModeOrThrow()).toThrow('Invalid --cursor-mode "review"');

		await pi.invokeEventWithContext("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 0 }, ctx);
		expect(notify).toHaveBeenCalledTimes(1);
	});

	it("keeps one invalid-mode notice per session scope across sibling shutdowns and same-manager re-registration", async () => {
		const startup = createCursorRuntimeHarness({ modelId: "gpt-5.5@1m", cursorModeFlag: "review" });
		const sibling = createCursorRuntimeHarness({ modelId: "gpt-5.5@1m", cursorModeFlag: "review" });
		const manager = startup.ctx.sessionManager;
		for (const { pi, ctx, notify } of [startup, sibling]) {
			await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);
			expect(notify).toHaveBeenCalledTimes(1);
		}

		// Pi reload and in-memory fork start a new registration with the same public manager.
		await startup.pi.invokeEventWithContext(
			"session_shutdown",
			{ type: "session_shutdown", reason: "reload" },
			startup.ctx,
		);
		const reloaded = createCursorRuntimeHarness({
			modelId: "gpt-5.5@1m",
			cursorModeFlag: "review",
			sessionManager: manager,
		});
		await reloaded.pi.invokeEventWithContext(
			"session_start",
			{ type: "session_start", reason: "reload" },
			reloaded.ctx,
		);
		expect(reloaded.notify).not.toHaveBeenCalled();

		await reloaded.pi.invokeEventWithContext(
			"session_shutdown",
			{ type: "session_shutdown", reason: "fork" },
			reloaded.ctx,
		);
		vi.spyOn(manager, "getSessionId").mockReturnValue("forked-session");
		const forked = createCursorRuntimeHarness({
			modelId: "gpt-5.5@1m",
			cursorModeFlag: "review",
			sessionManager: manager,
		});
		await forked.pi.invokeEventWithContext("session_start", { type: "session_start", reason: "fork" }, forked.ctx);
		expect(forked.notify).toHaveBeenCalledTimes(1);
		expect(forked.notify).toHaveBeenCalledWith('Invalid --cursor-mode "review". Use "agent" or "plan".', "error");

		await sibling.pi.invokeEventWithContext(
			"turn_start",
			{ type: "turn_start", turnIndex: 0, timestamp: 0 },
			sibling.ctx,
		);
		expect(sibling.notify).toHaveBeenCalledTimes(1);
	});

	it("reports invalid --cursor-mode from /cursor-mode status instead of soft defaulting", async () => {
		const { pi, ctx, notify, runRegisteredCommand } = createCursorRuntimeHarness({
			modelId: "gpt-5.5@1m",
			cursorModeFlag: "review",
		});
		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);
		notify.mockClear();

		await runRegisteredCommand("cursor-mode", "");

		expect(notify).toHaveBeenCalledWith(
			'Invalid --cursor-mode "review". Use "agent" or "plan". Usage: /cursor-mode agent|plan',
			"error",
		);
		expect(notify).not.toHaveBeenCalledWith("Cursor mode is agent. Usage: /cursor-mode agent|plan", "info");
	});

	it("only clears the invalid host override after saving the corrected branch mode", async () => {
		const { pi, ctx, runRegisteredCommand } = createCursorRuntimeHarness({
			modelId: "gpt-5.5@1m",
			cursorModeFlag: "review",
		});
		const resetFlag = vi.fn<(name: string) => void>();
		Object.assign(pi, { resetFlag });
		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);
		pi.appendEntry.mockImplementationOnce(() => {
			throw new Error("journal write failed");
		});
		await runRegisteredCommand("cursor-mode", "plan");
		expect(resetFlag).not.toHaveBeenCalled();
		expect(() => getCursorProviderAgentModeOrThrow()).toThrow('Invalid --cursor-mode "review"');
		await runRegisteredCommand("cursor-mode", "plan");
		expect(resetFlag).toHaveBeenCalledExactlyOnceWith("cursor-mode");
		expect(getCursorProviderAgentModeOrThrow()).toBe("plan");
	});

	it("allows /cursor-mode to recover an interactive session from invalid --cursor-mode", async () => {
		const { pi, ctx, notify, setStatus, runRegisteredCommand } = createCursorRuntimeHarness({
			modelId: "gpt-5.5@1m",
			cursorModeFlag: "review",
		});
		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);
		expect(() => getCursorProviderAgentModeOrThrow()).toThrow('Invalid --cursor-mode "review"');

		await runRegisteredCommand("cursor-mode", "plan");

		expect(pi.appendEntry).toHaveBeenCalledWith("cursor-mode-state", { mode: "plan" });
		expect(getCursorProviderAgentModeOrThrow()).toBe("plan");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · plan");
		expect(notify).toHaveBeenCalledWith("Cursor mode set to plan; cleared invalid --cursor-mode override", "info");
	});

	it.each([
		["rpc", true],
		["json", false],
	] as const)("does not abort non-Cursor %s sessions for invalid --cursor-mode", async (mode, hasUI) => {
		const { pi, ctx, notify } = createCursorRuntimeHarness({
			provider: "anthropic",
			api: "anthropic-messages",
			modelId: "claude-sonnet-4-5",
			cursorModeFlag: "review",
			mode,
			hasUI,
		});

		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

		expect(notify).not.toHaveBeenCalled();
		expect(() => getCursorProviderAgentModeOrThrow()).toThrow('Invalid --cursor-mode "review"');
	});

	it("reports invalid --cursor-mode when a non-Cursor session later selects a Cursor model", async () => {
		const { pi, ctx, notify, setStatus } = createCursorRuntimeHarness({
			provider: "anthropic",
			api: "anthropic-messages",
			modelId: "claude-sonnet-4-5",
			cursorModeFlag: "review",
		});

		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);
		expect(notify).not.toHaveBeenCalled();

		await pi.invokeEventWithContext(
			"model_select",
			{
				type: "model_select",
				model: { ...makeModel("composer-2"), provider: "cursor", api: "cursor-sdk" },
				previousModel: required(ctx.model, "Expected initial model"),
				source: "set",
			},
			ctx,
		);

		expect(notify).toHaveBeenCalledWith('Invalid --cursor-mode "review". Use "agent" or "plan".', "error");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on · mode invalid");
	});

	it("persists /cursor-mode plan as session mode", async () => {
		const { pi, ctx, notify, setStatus, runRegisteredCommand } = createCursorRuntimeHarness({ modelId: "gpt-5.5@1m" });
		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

		await runRegisteredCommand("cursor-mode", "plan");

		expect(pi.appendEntry).toHaveBeenCalledWith("cursor-mode-state", { mode: "plan" });
		expect(getCursorProviderAgentModeOrThrow()).toBe("plan");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · plan");
		expect(notify).toHaveBeenCalledWith("Cursor mode set to plan", "info");
	});

	it("persists /cursor-mode agent as session mode", async () => {
		const { pi, ctx, notify, setStatus, runRegisteredCommand } = createCursorRuntimeHarness({
			modelId: "gpt-5.5@1m",
			branch: [
				{
					type: "custom",
					id: "mode-entry",
					parentId: null,
					timestamp: new Date(0).toISOString(),
					customType: "cursor-mode-state",
					data: { mode: "plan" },
				},
			],
		});
		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);
		expect(getCursorProviderAgentModeOrThrow()).toBe("plan");

		await runRegisteredCommand("cursor-mode", "agent");

		expect(pi.appendEntry).toHaveBeenCalledWith("cursor-mode-state", { mode: "agent" });
		expect(getCursorProviderAgentModeOrThrow()).toBe("agent");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");
		expect(notify).toHaveBeenCalledWith("Cursor mode set to agent", "info");
	});

	it("reports current mode and usage for /cursor-mode with no args", async () => {
		const { pi, ctx, notify, runRegisteredCommand } = createCursorRuntimeHarness({
			modelId: "gpt-5.5@1m",
			cursorModeFlag: "plan",
		});
		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

		await runRegisteredCommand("cursor-mode", "");

		expect(notify).toHaveBeenCalledWith("Cursor mode is plan. Usage: /cursor-mode agent|plan", "info");
	});

	it("updates Cursor mode status when switching between Cursor models", async () => {
		const { pi, ctx, setStatus } = createCursorRuntimeHarness({ modelId: "composer-2", cursorModeFlag: "plan" });
		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on · plan");

		await pi.invokeEventWithContext(
			"model_select",
			{
				type: "model_select",
				model: { ...makeModel("gpt-5.5@1m"), provider: "cursor", api: "cursor-sdk" },
				previousModel: required(ctx.model, "Expected initial model"),
				source: "set",
			},
			ctx,
		);

		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · plan");
	});

	it("restores fast and mode together when session tree navigation changes branches", async () => {
		const entry = (id: string, customType: string, data: Record<string, unknown>): SessionEntry => ({
			type: "custom",
			id,
			parentId: null,
			timestamp: new Date(0).toISOString(),
			customType,
			data,
		});
		const planBranch = [
			entry("fast-off", "cursor-fast-state", { baseModelId: "composer-2", fast: false }),
			entry("mode-plan", "cursor-mode-state", { mode: "plan" }),
		];
		const { pi, ctx, setStatus, getBranch } = createCursorRuntimeHarness({
			modelId: "composer-2",
			branch: planBranch,
		});
		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);
		expect(getEffectiveFastForModelId("composer-2")).toBe(false);
		expect(getCursorProviderAgentModeOrThrow()).toBe("plan");

		getBranch.mockReturnValue([
			entry("fast-on", "cursor-fast-state", { baseModelId: "composer-2", fast: true }),
			entry("mode-agent", "cursor-mode-state", { mode: "agent" }),
		]);
		await pi.invokeEventWithContext("session_tree", { type: "session_tree", oldLeafId: null, newLeafId: null }, ctx);
		expect(getEffectiveFastForModelId("composer-2")).toBe(true);
		expect(getCursorProviderAgentModeOrThrow()).toBe("agent");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on");

		getBranch.mockReturnValue(planBranch);
		await pi.invokeEventWithContext("session_tree", { type: "session_tree", oldLeafId: null, newLeafId: null }, ctx);
		expect(getEffectiveFastForModelId("composer-2")).toBe(false);
		expect(getCursorProviderAgentModeOrThrow()).toBe("plan");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · plan");

		getBranch.mockReturnValue([]);
		await pi.invokeEventWithContext("session_tree", { type: "session_tree", oldLeafId: null, newLeafId: null }, ctx);
		expect(getEffectiveFastForModelId("composer-2")).toBe(true);
		expect(getCursorProviderAgentModeOrThrow()).toBe("agent");
	});

	it("uses global fast defaults for new sessions", async () => {
		writeFileSync(getCursorSdkUserConfigPath(), JSON.stringify({ fastDefaults: { "gpt-5.5": true } }));
		const { pi, ctx, setStatus } = createCursorRuntimeHarness({ modelId: "gpt-5.5@1m" });

		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on");
		expect(getEffectiveFastForModelId("gpt-5.5@1m")).toBe(true);
	});

	it.each([
		["fast", true, "cursor:local · fast:on"],
		["slow", false, "cursor:local · fast:off"],
	] as const)("lets virtual %s models override stored opposite preferences", async (speed, fast, status) => {
		writeFileSync(getCursorSdkUserConfigPath(), JSON.stringify({ fastDefaults: { "composer-2": !fast } }));
		const modelId = `composer-2:${speed}`;
		const { pi, ctx, setStatus } = createCursorRuntimeHarness({ modelId });

		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

		expect(setStatus).toHaveBeenLastCalledWith("cursor", status);
		expect(getEffectiveFastForModelId(modelId)).toBe(fast);
	});

	it("does not persist /cursor-fast while a virtual fast model is selected", async () => {
		const { pi, ctx, notify, runRegisteredCommand } = createCursorRuntimeHarness({ modelId: "composer-2:slow" });
		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

		await runRegisteredCommand("cursor-fast", "");

		expect(notify).toHaveBeenCalledWith(
			"Cursor fast is fixed disabled by selected model composer-2:slow; choose composer-2 to use /cursor-fast preferences",
			"info",
		);
		expect(pi.appendEntry).not.toHaveBeenCalled();
		expect(getEffectiveFastForModelId("composer-2:slow")).toBe(false);
	});

	it("maps local resume CLI flags and lets --cursor-no-local-resume win", async () => {
		let harness = createCursorRuntimeHarness({ cursorLocalResumeFlag: true });
		await harness.pi.runSessionStart({ model: makeModel("composer-2.5") });
		expect(getCursorCliConfig().local?.resume).toBe(true);

		harness = createCursorRuntimeHarness({ cursorLocalResumeFlag: true, cursorNoLocalResumeFlag: true });
		await harness.pi.runSessionStart({ model: makeModel("composer-2.5") });
		expect(getCursorCliConfig().local?.resume).toBe(false);
	});

	it.each([
		[{ cursorNoFastFlag: true }, "cursor:local · fast:n/a"],
		[{ cursorFastFlag: true }, "cursor:local · fast:n/a"],
		[{ cursorModeFlag: "plan" }, "cursor:local · fast:n/a · plan"],
	] as const)("keeps fast inapplicable on unsupported Cursor models with %j", async (options, status) => {
		const { pi, ctx, setStatus } = createCursorRuntimeHarness({ modelId: "gemini-3.1-pro", ...options });

		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

		expect(setStatus).toHaveBeenLastCalledWith("cursor", status);
		expect(getEffectiveFastForModelId("gemini-3.1-pro")).toBeUndefined();
		expect(pi.appendEntry).not.toHaveBeenCalled();
	});

	it.each([false, true])(
		"does not let /cursor-fast persist while --cursor-no-fast is active (also --cursor-fast: %s)",
		async (cursorFastFlag) => {
			const { pi, ctx, notify, setStatus, runRegisteredCommand } = createCursorRuntimeHarness({
				modelId: "composer-2",
				cursorNoFastFlag: true,
				cursorFastFlag,
			});
			await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

			expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");
			expect(getEffectiveFastForModelId("composer-2")).toBe(false);
			expect(pi.appendEntry).not.toHaveBeenCalled();

			await runRegisteredCommand("cursor-fast", "");

			expect(notify).toHaveBeenCalledWith("Cursor fast is forced off by --cursor-no-fast", "info");
			expect(getEffectiveFastForModelId("composer-2")).toBe(false);
			expect(pi.appendEntry).not.toHaveBeenCalled();
		},
	);

	it("does not let /cursor-fast persist an opposite value when --cursor-fast is active", async () => {
		const { pi, ctx, notify, setStatus, runRegisteredCommand } = createCursorRuntimeHarness({
			modelId: "gpt-5.5@1m",
			cursorFastFlag: true,
		});
		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on");
		expect(getEffectiveFastForModelId("gpt-5.5@1m")).toBe(true);
		expect(pi.appendEntry).not.toHaveBeenCalled();

		await runRegisteredCommand("cursor-fast", "");

		expect(notify).toHaveBeenCalledWith("Cursor fast is forced by --cursor-fast", "info");
		expect(getEffectiveFastForModelId("gpt-5.5@1m")).toBe(true);
		expect(pi.appendEntry).not.toHaveBeenCalled();
	});

	it("notifies and no-ops when the selected model does not support fast", async () => {
		const { ctx, notify, runRegisteredCommand, pi } = createCursorRuntimeHarness({ modelId: "gemini-3.1-pro" });
		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

		await runRegisteredCommand("cursor-fast", "");

		expect(notify).toHaveBeenCalledWith("Fast mode not supported by gemini-3.1-pro", "info");
	});

	it("toggles fast by base model id so context sibling variants share the preference", async () => {
		const { ctx, runRegisteredCommand, pi } = createCursorRuntimeHarness({ modelId: "gpt-5.5@1m" });
		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

		await runRegisteredCommand("cursor-fast", "");

		expect(getEffectiveFastForModelId("gpt-5.5@1m")).toBe(true);
		expect(getEffectiveFastForModelId("gpt-5.5@272k")).toBe(true);
		expect(JSON.parse(readFileSync(getCursorSdkUserConfigPath(), "utf-8"))).toEqual({
			fastDefaults: { "gpt-5.5": true },
		});
	});

	it("clears Cursor status when model_select moves from Cursor fast model to non-cursor model", async () => {
		const { pi, ctx, setStatus } = createCursorRuntimeHarness({ modelId: "composer-2" });
		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on");

		await pi.invokeEventWithContext(
			"model_select",
			{
				type: "model_select",
				model: makeHarnessModel("anthropic", "anthropic-messages", "claude-sonnet-4-5"),
				previousModel: required(ctx.model, "Expected initial model"),
				source: "set",
			},
			ctx,
		);

		expect(setStatus).toHaveBeenLastCalledWith("cursor", undefined);
	});

	it("ignores malformed global config without throwing", async () => {
		writeFileSync(getCursorSdkUserConfigPath(), "{not json");
		const { pi, ctx, setStatus } = createCursorRuntimeHarness({ modelId: "gpt-5.5@1m" });

		await expect(
			pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx),
		).resolves.toBeUndefined();

		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");
		expect(getEffectiveFastForModelId("gpt-5.5@1m")).toBe(false);
	});

	it("filters global config entries with invalid fast default values", async () => {
		writeFileSync(
			getCursorSdkUserConfigPath(),
			JSON.stringify({ fastDefaults: { "gpt-5.5": true, "composer-2": "false" } }),
		);
		const { pi, ctx, setStatus } = createCursorRuntimeHarness({ modelId: "composer-2" });

		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on");
		expect(getEffectiveFastForModelId("composer-2")).toBe(true);
		expect(getEffectiveFastForModelId("gpt-5.5@1m")).toBe(true);
	});

	it("clears Cursor status for non-cursor models", async () => {
		const { pi, ctx, setStatus } = createCursorRuntimeHarness({
			provider: "anthropic",
			api: "anthropic-messages",
			modelId: "claude-sonnet-4-5",
		});

		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);

		expect(setStatus).toHaveBeenLastCalledWith("cursor", undefined);
	});

	it("refreshes Cursor fast status on turn_start after session_start without a model", async () => {
		const { pi, ctx, setStatus } = createCursorRuntimeHarness();
		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);
		expect(setStatus).toHaveBeenLastCalledWith("cursor", undefined);

		ctx.model = makeModel("composer-2");
		await pi.invokeEventWithContext("turn_start", { type: "turn_start", turnIndex: 1, timestamp: Date.now() }, ctx);

		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on");
	});

	it("recognizes cursor-sdk api models when updating footer status", async () => {
		const { pi, ctx, setStatus } = createCursorRuntimeHarness({
			modelId: "composer-2",
			provider: "other-provider",
		});
		ctx.model = { ...makeModel("composer-2"), provider: "other-provider", api: "cursor-sdk" };

		await pi.invokeEventWithContext("turn_start", { type: "turn_start", turnIndex: 1, timestamp: Date.now() }, ctx);

		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on");
	});

	it("registers /cursor-tools and reports bridge and setting sources", async () => {
		const originalBridgeEnv = process.env["PI_CURSOR_PI_TOOL_BRIDGE"];
		const originalSettingSourcesEnv = process.env["PI_CURSOR_SETTING_SOURCES"];
		process.env["PI_CURSOR_PI_TOOL_BRIDGE"] = "1";
		process.env["PI_CURSOR_SETTING_SOURCES"] = "none";
		try {
			const pi = createPiHarness({
				activeTools: ["custom_bridge_tool"],
				initialTools: [createTestToolInfo("custom_bridge_tool", undefined, "Custom bridge tool")],
			});
			registerCursorSessionScope(pi);
			registerCursorRuntimeControls(pi);
			const notify = vi.fn<ExtensionContext["ui"]["notify"]>();
			const ctx = createExtensionTestContext({ ui: { notify } });
			await pi.runCommand("cursor-tools", "", { ui: ctx.ui, hasUI: true });

			expect(notify).toHaveBeenCalledWith(expect.stringContaining("PI_CURSOR_PI_TOOL_BRIDGE: enabled"), "info");
			expect(notify).toHaveBeenCalledWith(
				expect.stringContaining("PI_CURSOR_SETTING_SOURCES: none (effective: none)"),
				"info",
			);
			expect(notify).toHaveBeenCalledWith(expect.stringContaining("current registry snapshot; not a live run"), "info");
			expect(notify).toHaveBeenCalledWith(expect.stringContaining("pi__custom_bridge_tool"), "info");
			expect(notify).toHaveBeenCalledWith(expect.stringContaining("Cursor host/MCP"), "info");
			expect(notify).toHaveBeenCalledWith(
				expect.stringContaining("Pi tool toggles affect pi tools/bridge exposure only"),
				"info",
			);
			const report = notify.mock.calls[0]?.[0];
			expect(report).toContain("Pi bridge exposure eligibility: pi__custom_bridge_tool");
			expect(report).toContain(
				"does not prove a run's endpoint attachment, MCP initialization, catalog fetch, or tool calls",
			);
			expect(report).toContain("mcp_initialized records a validated notifications/initialized receipt");
			expect(report).toContain(
				"mcp_tools_list records catalog-handler output (toolCount), not client/model consumption",
			);
			expect(report).toContain("request_queued/resolved/rejected record actual bridge call handling");
			expect(report).not.toContain("Callable tool surfaces this run:");
		} finally {
			if (originalBridgeEnv === undefined) {
				delete process.env["PI_CURSOR_PI_TOOL_BRIDGE"];
			} else {
				process.env["PI_CURSOR_PI_TOOL_BRIDGE"] = originalBridgeEnv;
			}
			if (originalSettingSourcesEnv === undefined) {
				delete process.env["PI_CURSOR_SETTING_SOURCES"];
			} else {
				process.env["PI_CURSOR_SETTING_SOURCES"] = originalSettingSourcesEnv;
			}
		}
	});

	it("reports disabled bridge and manifest through /cursor-tools", async () => {
		vi.stubEnv("PI_CURSOR_PI_TOOL_BRIDGE", "0");
		vi.stubEnv("PI_CURSOR_TOOL_MANIFEST", "0");
		vi.stubEnv("PI_CURSOR_SETTING_SOURCES", "project");
		const { pi, ctx, notify } = createCursorRuntimeHarness();
		await pi.runCommand("cursor-tools", "", { ui: ctx.ui, hasUI: true });
		const report = notify.mock.calls[0]?.[0];
		expect(report).toContain("PI_CURSOR_PI_TOOL_BRIDGE: disabled");
		expect(report).toContain("Pi bridge: disabled (PI_CURSOR_PI_TOOL_BRIDGE=0).");
		expect(report).toContain("PI_CURSOR_TOOL_MANIFEST: disabled");
		expect(report).toContain("PI_CURSOR_SETTING_SOURCES: project (effective: project)");
		expect(report).not.toContain("Callable tool surfaces this run:");
	});

	it("honors builtin exposure configuration in /cursor-tools", async () => {
		vi.stubEnv("PI_CURSOR_PI_TOOL_BRIDGE", "1");
		vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "0");
		const pi = createPiHarness({
			activeTools: ["read"],
			initialTools: [createTestToolInfo("read")],
		});
		registerCursorSessionScope(pi);
		registerCursorRuntimeControls(pi);
		const notify = vi.fn<ExtensionContext["ui"]["notify"]>();
		const ctx = createExtensionTestContext({ ui: { notify } });
		await pi.runCommand("cursor-tools", "", { ui: ctx.ui, hasUI: true });
		expect(notify).toHaveBeenLastCalledWith(
			expect.stringContaining("Pi bridge exposure eligibility: no eligible pi__* tools."),
			"info",
		);
		vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "1");
		await pi.runCommand("cursor-tools", "", { ui: ctx.ui, hasUI: true });
		expect(notify).toHaveBeenLastCalledWith(
			expect.stringContaining("Pi bridge exposure eligibility: pi__read."),
			"info",
		);
	});

	it.each([
		["", "No recorded superseded local Cursor SDK agents are cleanup-eligible.", "info", { action: "dry-run" }],
		[
			"--dry-run",
			"No recorded superseded local Cursor SDK agents are cleanup-eligible.",
			"info",
			{ action: "dry-run" },
		],
		[
			"--yes",
			"No recorded superseded local Cursor SDK agents to delete.",
			"info",
			{ action: "delete", phase: "result", deletedAgentIds: [] },
		],
	] as const)(
		"registered local cleanup %s ignores unrelated invalid runtime config",
		async (args, message, level, ledger) => {
			const originalRuntime = process.env["PI_CURSOR_RUNTIME"];
			const deleteAgent =
				vi.fn<NonNullable<NonNullable<Parameters<typeof cleanupTestUtils.setSdkOperations>[0]>["delete"]>>();
			cleanupTestUtils.setSdkOperations({ delete: deleteAgent });
			process.env["PI_CURSOR_RUNTIME"] = "invalid-unrelated-runtime";
			try {
				const { pi, notify, runRegisteredCommand } = createCursorRuntimeHarness();
				await runRegisteredCommand("cursor-local-resume-cleanup", args);
				expect(notify).toHaveBeenCalledWith(message, level);
				expect(pi.appendEntry).toHaveBeenCalledOnce();
				expect(pi.appendEntry).toHaveBeenCalledWith(
					CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE,
					expect.objectContaining({ ...ledger, runtime: "local", candidateAgentIds: [] }),
				);
				expect(deleteAgent).not.toHaveBeenCalled();
			} finally {
				cleanupTestUtils.reset();
				if (originalRuntime === undefined) {
					delete process.env["PI_CURSOR_RUNTIME"];
				} else {
					process.env["PI_CURSOR_RUNTIME"] = originalRuntime;
				}
			}
		},
	);

	it.each(["--help", "--invalid"] as const)(
		"registered local cleanup %s rejects invalid arguments while ignoring unrelated invalid runtime config",
		async (args) => {
			const originalRuntime = process.env["PI_CURSOR_RUNTIME"];
			const deleteAgent =
				vi.fn<NonNullable<NonNullable<Parameters<typeof cleanupTestUtils.setSdkOperations>[0]>["delete"]>>();
			cleanupTestUtils.setSdkOperations({ delete: deleteAgent });
			process.env["PI_CURSOR_RUNTIME"] = "invalid-unrelated-runtime";
			try {
				const { pi, notify, runRegisteredCommand } = createCursorRuntimeHarness();
				await runRegisteredCommand("cursor-local-resume-cleanup", args);
				expect(notify).toHaveBeenCalledWith(
					"Invalid Cursor local resume cleanup arguments. Usage: /cursor-local-resume-cleanup [--dry-run|--yes]",
					"error",
				);
				expect(pi.appendEntry).not.toHaveBeenCalled();
				expect(deleteAgent).not.toHaveBeenCalled();
			} finally {
				cleanupTestUtils.reset();
				if (originalRuntime === undefined) {
					delete process.env["PI_CURSOR_RUNTIME"];
				} else {
					process.env["PI_CURSOR_RUNTIME"] = originalRuntime;
				}
			}
		},
	);

	it("writes /cursor-tools to stderr when UI is unavailable", async () => {
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			const pi = createPiHarness();
			registerCursorSessionScope(pi);
			registerCursorRuntimeControls(pi);
			await pi.runCommand("cursor-tools", "", { hasUI: false });

			expect(stderr).toHaveBeenCalledWith(
				expect.stringContaining("Cursor tool surfaces (current registry snapshot; not a live run):"),
			);
			expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/does not prove a run's endpoint attachment.*\n$/s));
			expect(stdout).not.toHaveBeenCalled();
		} finally {
			stdout.mockRestore();
			stderr.mockRestore();
		}
	});
});
