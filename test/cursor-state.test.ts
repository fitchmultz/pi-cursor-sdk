import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { getCursorSdkUserConfigPath } from "../src/cursor-config-file.js";
import { getCursorCliConfig } from "../src/cursor-runtime-state.js";
import { getCursorProviderAgentModeOrThrow, getEffectiveFastForModelId } from "../src/cursor-state.js";
import {
	createCursorStateControlsHarness,
	makeCustomSessionEntry,
	setupCursorStateTestEnv,
} from "./helpers/cursor-state-controls-harness.js";
import { makeHarnessModel, makeModel } from "./helpers/pi-harness.js";
import { required } from "./helpers/required.js";

describe("Cursor mode, fast, and status state", () => {
	setupCursorStateTestEnv("pi-cursor-state-");

	it.each([
		{
			label: "defaults to agent",
			flags: {},
			branch: [],
			expectedMode: "agent",
			expectedStatus: "cursor:local · fast:off",
		},
		{
			label: "forces plan with --cursor-mode without writing session state",
			flags: { "cursor-mode": "plan" },
			branch: [],
			expectedMode: "plan",
			expectedStatus: "cursor:local · fast:off · plan",
		},
		{
			label: "forces agent with --cursor-mode over persisted plan",
			flags: { "cursor-mode": "agent" },
			branch: [makeCustomSessionEntry("mode-entry", "cursor-mode-state", { mode: "plan" })],
			expectedMode: "agent",
			expectedStatus: "cursor:local · fast:off",
		},
	])("resolves Cursor SDK mode: $label", async ({ flags, branch, expectedMode, expectedStatus }) => {
		const { pi, notify, setStatus, startSession, runCommand } = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			flagValues: flags,
			branch,
		});

		await startSession();

		expect(getCursorProviderAgentModeOrThrow()).toBe(expectedMode);
		expect(setStatus).toHaveBeenLastCalledWith("cursor", expectedStatus);
		expect(pi.appendEntry).not.toHaveBeenCalled();

		await runCommand("cursor-mode", "");
		expect(notify).toHaveBeenCalledWith(`Cursor mode is ${expectedMode}. Usage: /cursor-mode agent|plan`, "info");
	});

	it("reports invalid --cursor-mode once in UI sessions, rejects provider reads, and surfaces it in /cursor-mode status", async () => {
		const { pi, ctx, notify, setStatus, startSession, runCommand } = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			flagValues: { "cursor-mode": "review" },
		});

		await startSession();

		expect(notify).toHaveBeenCalledWith('Invalid --cursor-mode "review". Use "agent" or "plan".', "error");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · mode invalid");
		expect(() => getCursorProviderAgentModeOrThrow()).toThrow('Invalid --cursor-mode "review"');

		await pi.invokeEventWithContext("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 0 }, ctx);
		expect(notify).toHaveBeenCalledTimes(1);

		notify.mockClear();
		await runCommand("cursor-mode", "");
		expect(notify).toHaveBeenCalledWith(
			'Invalid --cursor-mode "review". Use "agent" or "plan". Usage: /cursor-mode agent|plan',
			"error",
		);
	});

	it("keeps one invalid-mode notice per session scope across sibling shutdowns and same-manager re-registration", async () => {
		const startup = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			flagValues: { "cursor-mode": "review" },
		});
		const sibling = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			flagValues: { "cursor-mode": "review" },
		});
		const manager = startup.ctx.sessionManager;
		for (const harness of [startup, sibling]) {
			await harness.startSession();
			expect(harness.notify).toHaveBeenCalledTimes(1);
		}

		// Pi reload and in-memory fork start a new registration with the same public manager.
		await startup.pi.invokeEventWithContext(
			"session_shutdown",
			{ type: "session_shutdown", reason: "reload" },
			startup.ctx,
		);
		const reloaded = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			flagValues: { "cursor-mode": "review" },
			sessionManager: manager,
		});
		await reloaded.startSession("reload");
		expect(reloaded.notify).not.toHaveBeenCalled();

		await reloaded.pi.invokeEventWithContext(
			"session_shutdown",
			{ type: "session_shutdown", reason: "fork" },
			reloaded.ctx,
		);
		vi.spyOn(manager, "getSessionId").mockReturnValue("forked-session");
		const forked = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			flagValues: { "cursor-mode": "review" },
			sessionManager: manager,
		});
		await forked.startSession("fork");
		expect(forked.notify).toHaveBeenCalledTimes(1);
		expect(forked.notify).toHaveBeenCalledWith('Invalid --cursor-mode "review". Use "agent" or "plan".', "error");

		await sibling.pi.invokeEventWithContext(
			"turn_start",
			{ type: "turn_start", turnIndex: 0, timestamp: 0 },
			sibling.ctx,
		);
		expect(sibling.notify).toHaveBeenCalledTimes(1);
	});

	it("recovers from invalid --cursor-mode via /cursor-mode only after persisting the branch entry", async () => {
		const { pi, notify, setStatus, startSession, runCommand } = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			flagValues: { "cursor-mode": "review" },
		});
		const resetFlag = vi.fn<(name: string) => void>();
		Object.assign(pi, { resetFlag });
		await startSession();

		pi.appendEntry.mockImplementationOnce(() => {
			throw new Error("journal write failed");
		});
		await runCommand("cursor-mode", "plan");
		expect(resetFlag).not.toHaveBeenCalled();
		expect(() => getCursorProviderAgentModeOrThrow()).toThrow('Invalid --cursor-mode "review"');

		await runCommand("cursor-mode", "plan");
		expect(pi.appendEntry).toHaveBeenLastCalledWith("cursor-mode-state", { mode: "plan" });
		expect(resetFlag).toHaveBeenCalledExactlyOnceWith("cursor-mode");
		expect(getCursorProviderAgentModeOrThrow()).toBe("plan");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · plan");
		expect(notify).toHaveBeenCalledWith("Cursor mode set to plan; cleared invalid --cursor-mode override", "info");
	});

	it.each([
		["rpc", true],
		["json", false],
	] as const)("does not abort non-Cursor %s sessions for invalid --cursor-mode", async (mode, hasUI) => {
		const { notify, startSession } = createCursorStateControlsHarness({
			provider: "anthropic",
			api: "anthropic-messages",
			modelId: "claude-sonnet-4-5",
			flagValues: { "cursor-mode": "review" },
			mode,
			hasUI,
		});

		await startSession();

		expect(notify).not.toHaveBeenCalled();
		expect(() => getCursorProviderAgentModeOrThrow()).toThrow('Invalid --cursor-mode "review"');
	});

	it("reports invalid --cursor-mode when a non-Cursor session later selects a Cursor model", async () => {
		const { pi, ctx, notify, setStatus, startSession } = createCursorStateControlsHarness({
			provider: "anthropic",
			api: "anthropic-messages",
			modelId: "claude-sonnet-4-5",
			flagValues: { "cursor-mode": "review" },
		});

		await startSession();
		expect(notify).not.toHaveBeenCalled();

		await pi.invokeEventWithContext(
			"model_select",
			{
				type: "model_select",
				model: makeModel("composer-2"),
				previousModel: required(ctx.model, "Expected initial model"),
				source: "set",
			},
			ctx,
		);

		expect(notify).toHaveBeenCalledWith('Invalid --cursor-mode "review". Use "agent" or "plan".', "error");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on · mode invalid");
	});

	it("persists /cursor-mode plan and agent transitions as session mode", async () => {
		const { pi, notify, setStatus, startSession, runCommand } = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
		});
		await startSession();

		await runCommand("cursor-mode", "plan");
		expect(pi.appendEntry).toHaveBeenCalledWith("cursor-mode-state", { mode: "plan" });
		expect(getCursorProviderAgentModeOrThrow()).toBe("plan");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · plan");
		expect(notify).toHaveBeenCalledWith("Cursor mode set to plan", "info");

		await runCommand("cursor-mode", "agent");
		expect(pi.appendEntry).toHaveBeenCalledWith("cursor-mode-state", { mode: "agent" });
		expect(getCursorProviderAgentModeOrThrow()).toBe("agent");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");
		expect(notify).toHaveBeenCalledWith("Cursor mode set to agent", "info");
	});

	it("restores fast and mode together when session tree navigation changes branches", async () => {
		const planBranch = [
			makeCustomSessionEntry("fast-off", "cursor-fast-state", { baseModelId: "composer-2", fast: false }),
			makeCustomSessionEntry("mode-plan", "cursor-mode-state", { mode: "plan" }),
		];
		const { setStatus, getBranch, startSession, triggerTree } = createCursorStateControlsHarness({
			modelId: "composer-2",
			branch: planBranch,
		});
		await startSession();
		expect(getEffectiveFastForModelId("composer-2")).toBe(false);
		expect(getCursorProviderAgentModeOrThrow()).toBe("plan");

		getBranch.mockReturnValue([
			makeCustomSessionEntry("fast-on", "cursor-fast-state", { baseModelId: "composer-2", fast: true }),
			makeCustomSessionEntry("mode-agent", "cursor-mode-state", { mode: "agent" }),
		]);
		await triggerTree();
		expect(getEffectiveFastForModelId("composer-2")).toBe(true);
		expect(getCursorProviderAgentModeOrThrow()).toBe("agent");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on");

		getBranch.mockReturnValue(planBranch);
		await triggerTree();
		expect(getEffectiveFastForModelId("composer-2")).toBe(false);
		expect(getCursorProviderAgentModeOrThrow()).toBe("plan");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · plan");

		getBranch.mockReturnValue([]);
		await triggerTree();
		expect(getEffectiveFastForModelId("composer-2")).toBe(true);
		expect(getCursorProviderAgentModeOrThrow()).toBe("agent");
	});

	it("loads global fast defaults, filters invalid entries, and ignores malformed JSON without throwing", async () => {
		writeFileSync(
			getCursorSdkUserConfigPath(),
			JSON.stringify({ fastDefaults: { "gpt-5.5": true, "composer-2": "false" } }),
		);
		let harness = createCursorStateControlsHarness({ modelId: "composer-2" });
		await harness.startSession();
		expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on");
		expect(getEffectiveFastForModelId("composer-2")).toBe(true);
		expect(getEffectiveFastForModelId("gpt-5.5@1m")).toBe(true);

		writeFileSync(getCursorSdkUserConfigPath(), "{not json");
		harness = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m" });
		await expect(harness.startSession()).resolves.toBeUndefined();
		expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");
		expect(getEffectiveFastForModelId("gpt-5.5@1m")).toBe(false);
	});

	it.each([
		["fast", true, "cursor:local · fast:on"],
		["slow", false, "cursor:local · fast:off"],
	] as const)(
		"lets virtual %s models override stored opposite preferences and blocks /cursor-fast writes",
		async (speed, fast, status) => {
			writeFileSync(getCursorSdkUserConfigPath(), JSON.stringify({ fastDefaults: { "composer-2": !fast } }));
			const modelId = `composer-2:${speed}`;
			const { pi, notify, setStatus, startSession, runCommand } = createCursorStateControlsHarness({ modelId });

			await startSession();
			expect(setStatus).toHaveBeenLastCalledWith("cursor", status);
			expect(getEffectiveFastForModelId(modelId)).toBe(fast);

			await runCommand("cursor-fast", "");
			expect(notify).toHaveBeenCalledWith(
				`Cursor fast is fixed ${fast ? "enabled" : "disabled"} by selected model ${modelId}; choose composer-2 to use /cursor-fast preferences`,
				"info",
			);
			expect(pi.appendEntry).not.toHaveBeenCalled();
			expect(getEffectiveFastForModelId(modelId)).toBe(fast);
		},
	);

	it.each([
		{
			label: "--cursor-fast",
			modelId: "gpt-5.5@1m",
			flags: { "cursor-fast": true },
			expectedFast: true,
			status: "cursor:local · fast:on",
			notice: "Cursor fast is forced by --cursor-fast",
		},
		{
			label: "--cursor-no-fast",
			modelId: "composer-2",
			flags: { "cursor-no-fast": true },
			expectedFast: false,
			status: "cursor:local · fast:off",
			notice: "Cursor fast is forced off by --cursor-no-fast",
		},
		{
			label: "--cursor-no-fast overriding --cursor-fast",
			modelId: "composer-2",
			flags: { "cursor-fast": true, "cursor-no-fast": true },
			expectedFast: false,
			status: "cursor:local · fast:off",
			notice: "Cursor fast is forced off by --cursor-no-fast",
		},
	])(
		"blocks /cursor-fast persistence while $label is active",
		async ({ modelId, flags, expectedFast, status, notice }) => {
			const { pi, notify, setStatus, startSession, runCommand } = createCursorStateControlsHarness({
				modelId,
				flagValues: flags,
			});
			await startSession();

			expect(setStatus).toHaveBeenLastCalledWith("cursor", status);
			expect(getEffectiveFastForModelId(modelId)).toBe(expectedFast);
			expect(pi.appendEntry).not.toHaveBeenCalled();

			await runCommand("cursor-fast", "");

			expect(notify).toHaveBeenCalledWith(notice, "info");
			expect(getEffectiveFastForModelId(modelId)).toBe(expectedFast);
			expect(pi.appendEntry).not.toHaveBeenCalled();
		},
	);

	it.each<[Record<string, boolean | string>, string]>([
		[{ "cursor-no-fast": true }, "cursor:local · fast:n/a"],
		[{ "cursor-fast": true }, "cursor:local · fast:n/a"],
		[{ "cursor-mode": "plan" }, "cursor:local · fast:n/a · plan"],
	])("keeps fast inapplicable on unsupported Cursor models with %j", async (flagValues, status) => {
		const { pi, notify, setStatus, startSession, runCommand } = createCursorStateControlsHarness({
			modelId: "gemini-3.1-pro",
			flagValues,
		});
		await startSession();

		expect(setStatus).toHaveBeenLastCalledWith("cursor", status);
		expect(getEffectiveFastForModelId("gemini-3.1-pro")).toBeUndefined();
		expect(pi.appendEntry).not.toHaveBeenCalled();

		await runCommand("cursor-fast", "");
		expect(notify).toHaveBeenCalledWith("Fast mode not supported by gemini-3.1-pro", "info");
	});

	it("toggles fast by base model id so context sibling variants share the preference", async () => {
		const { startSession, runCommand } = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m" });
		await startSession();

		await runCommand("cursor-fast", "");

		expect(getEffectiveFastForModelId("gpt-5.5@1m")).toBe(true);
		expect(getEffectiveFastForModelId("gpt-5.5@272k")).toBe(true);
		expect(JSON.parse(readFileSync(getCursorSdkUserConfigPath(), "utf-8"))).toEqual({
			fastDefaults: { "gpt-5.5": true },
		});
	});

	it("updates and clears footer status across Cursor and non-Cursor model transitions", async () => {
		const { pi, ctx, setStatus, startSession } = createCursorStateControlsHarness({
			modelId: "composer-2",
			flagValues: { "cursor-mode": "plan" },
		});
		await startSession();
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on · plan");

		const gptModel = makeModel("gpt-5.5@1m");
		await pi.invokeEventWithContext(
			"model_select",
			{
				type: "model_select",
				model: gptModel,
				previousModel: required(ctx.model, "Expected initial model"),
				source: "set",
			},
			ctx,
		);
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · plan");

		await pi.invokeEventWithContext(
			"model_select",
			{
				type: "model_select",
				model: makeHarnessModel("anthropic", "anthropic-messages", "claude-sonnet-4-5"),
				previousModel: gptModel,
				source: "set",
			},
			ctx,
		);
		expect(setStatus).toHaveBeenLastCalledWith("cursor", undefined);
	});

	it("handles model-less session_start, non-Cursor sessions, and custom-provider cursor-sdk models", async () => {
		const nonCursor = createCursorStateControlsHarness({
			provider: "anthropic",
			api: "anthropic-messages",
			modelId: "claude-sonnet-4-5",
		});
		await nonCursor.startSession();
		expect(nonCursor.setStatus).toHaveBeenLastCalledWith("cursor", undefined);

		const deferred = createCursorStateControlsHarness();
		await deferred.startSession();
		expect(deferred.setStatus).toHaveBeenLastCalledWith("cursor", undefined);

		deferred.ctx.model = makeHarnessModel("other-provider", "cursor-sdk", "composer-2");
		await deferred.pi.invokeEventWithContext(
			"turn_start",
			{ type: "turn_start", turnIndex: 1, timestamp: Date.now() },
			deferred.ctx,
		);
		expect(deferred.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on");
	});

	it("maps local resume CLI flags and lets --cursor-no-local-resume win", async () => {
		let harness = createCursorStateControlsHarness({ flagValues: { "cursor-local-resume": true } });
		await harness.pi.runSessionStart({ model: makeModel("composer-2.5") });
		expect(getCursorCliConfig().local?.resume).toBe(true);

		harness = createCursorStateControlsHarness({
			flagValues: { "cursor-local-resume": true, "cursor-no-local-resume": true },
		});
		await harness.pi.runSessionStart({ model: makeModel("composer-2.5") });
		expect(getCursorCliConfig().local?.resume).toBe(false);
	});
});
