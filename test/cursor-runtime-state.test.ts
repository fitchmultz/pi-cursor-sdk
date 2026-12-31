import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getCursorSdkUserConfigPath } from "../src/cursor-config-file.js";
import { getCursorCliConfig, getCursorSessionConfig } from "../src/cursor-runtime-state.js";
import { __testUtils as cursorSessionScopeTestUtils } from "../src/cursor-session-scope.js";
import { __testUtils, CURSOR_FOOTER_ENV } from "../src/cursor-state.js";
import {
	createCursorStateControlsHarness,
	makeRuntimeSessionEntry,
	setupCursorStateTestEnv,
} from "./helpers/cursor-state-controls-harness.js";
import { required } from "./helpers/required.js";

const RUNTIME_ENV_NAMES = [
	"PI_CURSOR_RUNTIME",
	"PI_CURSOR_CLOUD_CONTEXT",
	"PI_CURSOR_CLOUD_AUTO_CREATE_PR",
	"PI_CURSOR_CLOUD_SKIP_REVIEWER_REQUEST",
	"PI_CURSOR_CLOUD_ACK",
	CURSOR_FOOTER_ENV,
] as const;

describe("Cursor runtime state and /cursor-runtime controls", () => {
	const env = setupCursorStateTestEnv("pi-cursor-runtime-state-", RUNTIME_ENV_NAMES);

	it.each(["0", " OFF "])(
		"clears an existing footer when PI_CURSOR_FOOTER=%s and restores on 1",
		async (disabledValue) => {
			const harness = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m" });
			await harness.startSession();
			expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");

			process.env[CURSOR_FOOTER_ENV] = disabledValue;
			await harness.triggerTree();
			expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", undefined);

			process.env[CURSOR_FOOTER_ENV] = "1";
			await harness.triggerTree();
			expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");
		},
	);

	it("keeps the default footer visible when PI_CURSOR_FOOTER is unset, blank, unknown, or truthy", async () => {
		for (const value of [undefined, "", "unknown", "1"]) {
			if (value === undefined) {
				delete process.env[CURSOR_FOOTER_ENV];
			} else {
				process.env[CURSOR_FOOTER_ENV] = value;
			}
			__testUtils.resetCursorModeStateForTests();
			const harness = createCursorStateControlsHarness({
				modelId: "gpt-5.5@1m",
				flagValues: { "cursor-runtime": "cloud" },
			});
			await harness.startSession();
			expect(harness.setStatus, String(value)).toHaveBeenLastCalledWith("cursor", "cursor:cloud · fast:n/a");
		}
	});

	it("reflects CLI, environment, user, trusted project, and safety-cap runtime selection in status and /cursor-runtime", async () => {
		// CLI overriding persisted session cloud -> local
		let harness = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			flagValues: { "cursor-runtime": "local" },
			branch: [makeRuntimeSessionEntry("cloud", true)],
		});
		await harness.startSession();
		expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");
		await harness.runCommand("cursor-runtime");
		expect(harness.notify).toHaveBeenCalledWith(
			"Cursor runtime is local (source: cli). Usage: /cursor-runtime local|cloud [--save-user|--save-project]",
			"info",
		);

		// CLI overriding persisted session local -> cloud
		__testUtils.resetCursorModeStateForTests();
		harness = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			flagValues: { "cursor-runtime": "cloud" },
			branch: [makeRuntimeSessionEntry("local")],
		});
		await harness.startSession();
		expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:cloud · fast:n/a");

		// Trimmed environment runtime overriding session
		__testUtils.resetCursorModeStateForTests();
		process.env["PI_CURSOR_RUNTIME"] = " cloud ";
		harness = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			branch: [makeRuntimeSessionEntry("local")],
		});
		await harness.startSession();
		expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:cloud · fast:n/a");
		await harness.runCommand("cursor-runtime");
		expect(harness.notify).toHaveBeenCalledWith(
			"Cursor runtime is cloud (source: environment). Usage: /cursor-runtime local|cloud [--save-user|--save-project]",
			"info",
		);
		delete process.env["PI_CURSOR_RUNTIME"];

		// User config cloud status and user safety cap over session cloud
		__testUtils.resetCursorModeStateForTests();
		writeFileSync(getCursorSdkUserConfigPath(), JSON.stringify({ runtime: "cloud" }));
		harness = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m" });
		await harness.startSession();
		expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:cloud · fast:n/a");

		__testUtils.resetCursorModeStateForTests();
		writeFileSync(getCursorSdkUserConfigPath(), JSON.stringify({ runtime: "local" }));
		harness = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			branch: [makeRuntimeSessionEntry("cloud", true)],
		});
		await harness.startSession();
		await harness.runCommand("cursor-runtime");
		expect(harness.notify).toHaveBeenCalledWith(
			"Cursor runtime is local (source: user safety cap over session cloud). Usage: /cursor-runtime local|cloud [--save-user|--save-project]",
			"info",
		);

		// Trusted project config cloud status
		__testUtils.resetCursorModeStateForTests();
		writeFileSync(getCursorSdkUserConfigPath(), "{}");
		const cwd = join(env.getAgentDir(), "project-runtime-status");
		mkdirSync(join(cwd, ".pi"), { recursive: true });
		writeFileSync(join(cwd, ".pi", "settings.json"), "{}\n");
		writeFileSync(join(cwd, ".pi", "cursor-sdk.json"), JSON.stringify({ runtime: "cloud" }));
		harness = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m", cwd });
		cursorSessionScopeTestUtils.recordProjectTrustResolution(cwd);
		await harness.startSession();
		expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:cloud · fast:n/a");
	});

	it("shows invalid status and refuses writes for invalid explicit runtime and cloud-context overrides", async () => {
		const runtimeInvalid = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			flagValues: { "cursor-runtime": "remote" },
		});
		await runtimeInvalid.startSession();
		expect(runtimeInvalid.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:invalid · fast:n/a");

		await runtimeInvalid.runCommand("cursor-runtime");
		await runtimeInvalid.runCommand("cursor-runtime", "cloud");
		expect(runtimeInvalid.notify).toHaveBeenCalledWith(
			'Invalid --cursor-runtime "remote". Use "local" or "cloud". Usage: /cursor-runtime local|cloud [--save-user|--save-project]',
			"error",
		);
		expect(runtimeInvalid.notify).toHaveBeenCalledWith(
			'Invalid --cursor-runtime "remote". Use "local" or "cloud". Fix the explicit override before changing the session runtime.',
			"error",
		);
		expect(runtimeInvalid.pi.appendEntry).not.toHaveBeenCalled();

		__testUtils.resetCursorModeStateForTests();
		const cliContextInvalid = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			flagValues: { "cursor-cloud-context": "reuse" },
		});
		await cliContextInvalid.startSession();
		expect(cliContextInvalid.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:invalid · fast:n/a");

		__testUtils.resetCursorModeStateForTests();
		process.env["PI_CURSOR_CLOUD_CONTEXT"] = "reuse";
		const envContextInvalid = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m" });
		await envContextInvalid.startSession();
		expect(envContextInvalid.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:invalid · fast:n/a");
	});

	it("preserves invalid CLI cloud environment type for cloud preflight", async () => {
		const harness = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			flagValues: { "cursor-cloud-env-type": "poll" },
		});
		await harness.startSession();
		expect(getCursorCliConfig().cloud?.environment).toEqual({ type: "poll" });
	});

	it("shows the complete first-use disclosure before persisting cloud state", async () => {
		const harness = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m", confirm: true });
		await harness.startSession();

		await harness.runCommand("cursor-runtime", "cloud");

		expect(harness.confirm).toHaveBeenCalledOnce();
		expect(harness.confirm).toHaveBeenCalledWith("Enable Cursor Cloud runtime?", expect.any(String));
		const disclosure = harness.confirm.mock.calls[0]?.[1];
		for (const clause of [
			"remotely",
			"bootstrap opt-in",
			"Pi-local tools",
			"branch",
			"archive or delete",
			"Max Mode",
			"Cursor API pricing",
			"spend-limit",
		]) {
			expect(disclosure).toContain(clause);
		}
		expect(harness.pi.appendEntry).toHaveBeenCalledWith("cursor-runtime-state", {
			runtime: "cloud",
			cloudAcknowledged: true,
		});
		expect(harness.confirm).toHaveBeenCalledBefore(harness.pi.appendEntry);
	});

	it("keeps cloud acknowledgement monotonically across switches and active branch history", async () => {
		const interactive = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m", confirm: true });
		await interactive.startSession();

		await interactive.runCommand("cursor-runtime", "cloud");
		await interactive.runCommand("cursor-runtime", "local");
		await interactive.runCommand("cursor-runtime", "cloud");

		expect(interactive.confirm).toHaveBeenCalledOnce();
		expect(interactive.pi.appendEntry).toHaveBeenNthCalledWith(2, "cursor-runtime-state", {
			runtime: "local",
			cloudAcknowledged: true,
		});
		expect(interactive.pi.appendEntry).toHaveBeenNthCalledWith(3, "cursor-runtime-state", {
			runtime: "cloud",
			cloudAcknowledged: true,
		});

		__testUtils.resetCursorModeStateForTests();
		const restored = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			branch: [makeRuntimeSessionEntry("cloud", true), makeRuntimeSessionEntry("local")],
		});
		await restored.startSession();
		await restored.runCommand("cursor-runtime", "cloud");
		expect(restored.confirm).not.toHaveBeenCalled();
		expect(restored.pi.appendEntry).toHaveBeenCalledWith("cursor-runtime-state", {
			runtime: "cloud",
			cloudAcknowledged: true,
		});
	});

	it("restores branch-scoped runtime and acknowledgement on session tree navigation", async () => {
		const harness = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			branch: [makeRuntimeSessionEntry("local")],
		});
		await harness.startSession();
		expect(getCursorSessionConfig()).toEqual({ runtime: "local" });

		harness.getBranch.mockReturnValue([makeRuntimeSessionEntry("cloud", true)]);
		await harness.triggerTree();
		expect(getCursorSessionConfig()).toEqual({ runtime: "cloud", cloud: { acknowledged: true } });
		expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:cloud · fast:n/a");

		harness.getBranch.mockReturnValue([]);
		await harness.triggerTree();
		expect(getCursorSessionConfig()).toEqual({});
		expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");

		await harness.runCommand("cursor-runtime", "cloud");
		expect(harness.confirm).toHaveBeenCalledOnce();
		expect(harness.pi.appendEntry).not.toHaveBeenCalled();
	});

	it("skips prompt with --cursor-cloud-ack and requires explicit acknowledgement when noninteractive", async () => {
		const withFlag = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			flagValues: { "cursor-cloud-ack": true },
		});
		await withFlag.startSession();
		await withFlag.runCommand("cursor-runtime", "cloud");
		expect(withFlag.confirm).not.toHaveBeenCalled();
		expect(withFlag.pi.appendEntry).toHaveBeenCalledWith("cursor-runtime-state", {
			runtime: "cloud",
			cloudAcknowledged: true,
		});

		__testUtils.resetCursorModeStateForTests();
		const headless = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m", hasUI: false });
		await headless.startSession();
		await headless.runCommand("cursor-runtime", "cloud");
		expect(headless.confirm).not.toHaveBeenCalled();
		expect(headless.pi.appendEntry).not.toHaveBeenCalled();
		expect(headless.notify).toHaveBeenCalledWith(expect.stringContaining("--cursor-cloud-ack"), "error");
	});

	it("reports usage, rejects invalid values, and preserves runtime when session append fails", async () => {
		const harness = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m", confirm: true });
		await harness.startSession();

		await harness.runCommand("cursor-runtime");
		await harness.runCommand("cursor-runtime", "remote");
		expect(harness.notify).toHaveBeenCalledWith(
			"Cursor runtime is local (source: builtin). Usage: /cursor-runtime local|cloud [--save-user|--save-project]",
			"info",
		);
		expect(harness.notify).toHaveBeenLastCalledWith(
			"Invalid Cursor runtime arguments. Usage: /cursor-runtime local|cloud [--save-user|--save-project]",
			"error",
		);
		expect(harness.pi.appendEntry).not.toHaveBeenCalled();

		harness.pi.appendEntry.mockImplementationOnce(() => {
			throw new Error("journal unavailable");
		});
		await harness.runCommand("cursor-runtime", "cloud");
		expect(harness.notify).toHaveBeenCalledWith(
			"Persisting the session runtime entry failed. journal unavailable. Effective runtime is local (source: builtin).",
			"error",
		);
		expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");
		expect(getCursorSessionConfig()).toEqual({});
	});

	it("cancels user save without writing config or session state", async () => {
		const harness = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m", confirm: false });
		await harness.startSession();

		await harness.runCommand("cursor-runtime", "cloud --save-user");

		expect(harness.confirm).toHaveBeenCalledOnce();
		expect(harness.pi.appendEntry).not.toHaveBeenCalled();
		expect(() => readFileSync(join(env.getAgentDir(), "cursor-sdk.json"), "utf8")).toThrow(/ENOENT/);
		expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");
	});

	it.each([
		{
			label: "project trust provenance was never recorded",
			withSettingsFile: false,
			recordTrust: false,
			projectTrusted: true,
			expectedNotice: "Project-local package installs must use --approve on every run",
		},
		{
			label: "recognized project resource is not trusted",
			withSettingsFile: true,
			recordTrust: true,
			projectTrusted: false,
			expectedNotice: "Ensure .pi/settings.json or another Pi project resource exists, trust the project",
		},
	])("rejects project saves when $label", async ({ withSettingsFile, recordTrust, projectTrusted, expectedNotice }) => {
		const cwd = join(env.getAgentDir(), withSettingsFile ? "untrusted-project" : "standalone-project");
		mkdirSync(join(cwd, ".pi"), { recursive: true });
		if (withSettingsFile) {
			writeFileSync(join(cwd, ".pi", "settings.json"), "{}\n");
		}
		const configPath = join(cwd, ".pi", "cursor-sdk.json");
		writeFileSync(configPath, JSON.stringify({ runtime: "local" }));

		const harness = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			cwd,
			confirm: true,
			projectTrusted,
		});
		if (recordTrust) {
			cursorSessionScopeTestUtils.recordProjectTrustResolution(cwd);
		}
		await harness.startSession();

		await harness.runCommand("cursor-runtime", "cloud --save-project");

		expect(JSON.parse(readFileSync(configPath, "utf8"))).toEqual({ runtime: "local" });
		expect(existsSync(join(cwd, ".pi", "settings.json"))).toBe(withSettingsFile);
		expect(harness.confirm).not.toHaveBeenCalled();
		expect(harness.pi.appendEntry).not.toHaveBeenCalled();
		expect(harness.notify).toHaveBeenCalledWith(expect.stringContaining(expectedNotice), "error");
	});

	it("preserves the trusted project snapshot when its trust resource disappears before save", async () => {
		const cwd = join(env.getAgentDir(), "resource-removed-project");
		mkdirSync(join(cwd, ".pi"), { recursive: true });
		const settingsPath = join(cwd, ".pi", "settings.json");
		writeFileSync(settingsPath, "{}\n");
		const configPath = join(cwd, ".pi", "cursor-sdk.json");
		writeFileSync(
			configPath,
			JSON.stringify({ runtime: "cloud", fastDefaults: { "composer-2": false }, local: { resume: false } }),
		);
		const harness = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m", cwd });
		cursorSessionScopeTestUtils.recordProjectTrustResolution(cwd);
		await harness.startSession();
		rmSync(settingsPath);

		await harness.runCommand("cursor-runtime", "local --save-project");

		expect(JSON.parse(readFileSync(configPath, "utf8"))).toEqual({
			runtime: "local",
			fastDefaults: { "composer-2": false },
			local: { resume: false },
		});
	});

	it("saves new user cloud default with acknowledgement and project cloud default without acknowledgement", async () => {
		const userHarness = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m", confirm: true });
		await userHarness.startSession();
		await userHarness.runCommand("cursor-runtime", "cloud --save-user");
		expect(JSON.parse(readFileSync(join(env.getAgentDir(), "cursor-sdk.json"), "utf8"))).toEqual({
			runtime: "cloud",
			cloud: { acknowledged: true },
		});

		__testUtils.resetCursorModeStateForTests();
		const cwd = join(env.getAgentDir(), "trusted-project");
		mkdirSync(join(cwd, ".pi"), { recursive: true });
		writeFileSync(join(cwd, ".pi", "settings.json"), "{}\n");
		writeFileSync(
			join(cwd, ".pi", "cursor-sdk.json"),
			JSON.stringify({ fastDefaults: { "composer-2": false }, local: { resume: false } }),
		);
		const projectHarness = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m", cwd, confirm: true });
		cursorSessionScopeTestUtils.recordProjectTrustResolution(cwd);
		await projectHarness.startSession();
		await projectHarness.runCommand("cursor-runtime", "cloud --save-project");
		expect(JSON.parse(readFileSync(join(cwd, ".pi", "cursor-sdk.json"), "utf8"))).toEqual({
			fastDefaults: { "composer-2": false },
			local: { resume: false },
			runtime: "cloud",
		});
		expect(JSON.parse(readFileSync(join(cwd, ".pi", "settings.json"), "utf8"))).toEqual({});
	});

	it.each(["user", "project"] as const)("preserves forward-compatible fields on %s runtime save", async (target) => {
		const agentDir = env.getAgentDir();
		const cwd = join(agentDir, `future-${target}`);
		const configPath = target === "user" ? join(agentDir, "cursor-sdk.json") : join(cwd, ".pi", "cursor-sdk.json");
		mkdirSync(target === "user" ? agentDir : join(cwd, ".pi"), { recursive: true });
		if (target === "project") {
			writeFileSync(join(cwd, ".pi", "settings.json"), "{}\n");
		}
		writeFileSync(
			configPath,
			JSON.stringify({
				runtime: "local",
				future: { enabled: true },
				cloud: { acknowledged: false, futureCloud: "kept" },
				local: { resume: false, futureLocal: 7 },
			}),
		);
		const harness = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m", cwd, confirm: true });
		if (target === "project") {
			cursorSessionScopeTestUtils.recordProjectTrustResolution(cwd);
		}
		await harness.startSession();

		await harness.runCommand("cursor-runtime", `cloud --save-${target}`);

		expect(JSON.parse(readFileSync(configPath, "utf8"))).toEqual({
			runtime: "cloud",
			future: { enabled: true },
			cloud: { acknowledged: target === "user", futureCloud: "kept" },
			local: { resume: false, futureLocal: 7 },
		});
	});

	it.each(["user", "project"] as const)(
		"rejects malformed %s config before write or session append without leaking file contents",
		async (target) => {
			const agentDir = env.getAgentDir();
			const cwd = join(agentDir, `malformed-${target}`);
			const configPath = target === "user" ? join(agentDir, "cursor-sdk.json") : join(cwd, ".pi", "cursor-sdk.json");
			mkdirSync(target === "user" ? agentDir : join(cwd, ".pi"), { recursive: true });
			if (target === "project") {
				writeFileSync(join(cwd, ".pi", "settings.json"), "{}\n");
			}
			const sentinel = "PI_CURSOR_MALFORMED_SECRET";
			writeFileSync(configPath, `{"secret":"${sentinel}`);
			const harness = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m", cwd });
			if (target === "project") {
				cursorSessionScopeTestUtils.recordProjectTrustResolution(cwd);
			}
			await harness.startSession();

			await harness.runCommand("cursor-runtime", `local --save-${target}`);

			expect(readFileSync(configPath, "utf8")).toBe(`{"secret":"${sentinel}`);
			expect(harness.pi.appendEntry).not.toHaveBeenCalled();
			expect(harness.notify).toHaveBeenCalledWith(
				expect.stringContaining(`Failed to save Cursor runtime preference to ${target} config`),
				"error",
			);
			expect(harness.notify.mock.calls.flat().join("\n")).not.toContain(sentinel);
		},
	);

	it.each(["user", "project"] as const)(
		"does not append session state when %s config persistence fails",
		async (target) => {
			const agentDir = env.getAgentDir();
			let cwd: string | undefined;
			if (target === "user") {
				const blockedAgentDir = join(agentDir, "blocked-agent-dir");
				writeFileSync(blockedAgentDir, "not a directory");
				process.env["PI_CODING_AGENT_DIR"] = blockedAgentDir;
			} else {
				cwd = join(agentDir, "blocked-project");
				mkdirSync(join(cwd, ".pi"), { recursive: true });
				writeFileSync(join(cwd, ".pi", "settings.json"), "{}\n");
				writeFileSync(join(cwd, ".pi", "cursor-sdk.json"), "[]\n");
			}
			const harness = createCursorStateControlsHarness({
				modelId: "gpt-5.5@1m",
				...(cwd !== undefined && { cwd }),
				confirm: true,
			});
			if (cwd !== undefined) {
				cursorSessionScopeTestUtils.recordProjectTrustResolution(cwd);
			}
			await harness.startSession();

			await harness.runCommand("cursor-runtime", `cloud --save-${target}`);

			expect(harness.pi.appendEntry).not.toHaveBeenCalled();
			expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");
			expect(harness.notify).toHaveBeenCalledWith(
				expect.stringContaining(`Failed to save Cursor runtime preference to ${target} config`),
				"error",
			);
			expect(harness.notify).toHaveBeenCalledWith(
				expect.stringContaining("Effective runtime remains local (source: builtin)"),
				"error",
			);
		},
	);

	it.each(["user", "project"] as const)("reports persisted %s config when the session append fails", async (target) => {
		const agentDir = env.getAgentDir();
		const cwd = target === "project" ? join(agentDir, "partial-project") : undefined;
		if (cwd !== undefined) {
			mkdirSync(join(cwd, ".pi"), { recursive: true });
			writeFileSync(join(cwd, ".pi", "settings.json"), "{}\n");
		}
		const harness = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			...(cwd !== undefined && { cwd }),
			confirm: true,
		});
		if (cwd !== undefined) {
			cursorSessionScopeTestUtils.recordProjectTrustResolution(cwd);
		}
		await harness.startSession();
		harness.pi.appendEntry.mockImplementationOnce(() => {
			throw new Error("journal unavailable");
		});

		await harness.runCommand("cursor-runtime", `cloud --save-${target}`);

		const configPath =
			target === "user"
				? join(agentDir, "cursor-sdk.json")
				: join(required(cwd, "Expected project cwd"), ".pi", "cursor-sdk.json");
		expect(JSON.parse(readFileSync(configPath, "utf8"))).toMatchObject({ runtime: "cloud" });
		expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", "cursor:cloud · fast:n/a");
		expect(harness.notify).toHaveBeenCalledWith(
			expect.stringContaining(
				`${target === "user" ? "User" : "Project"} config was saved, but persisting the session runtime entry failed.`,
			),
			"error",
		);
		expect(harness.notify).toHaveBeenCalledWith(
			expect.stringContaining(`Effective runtime is cloud (source: ${target})`),
			"error",
		);
	});
});
