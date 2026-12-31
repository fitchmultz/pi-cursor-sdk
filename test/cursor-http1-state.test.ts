import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { getCursorSdkUserConfigPath } from "../src/cursor-config-file.js";
import { CURSOR_HTTP1_ENV } from "../src/cursor-config.js";
import { CURSOR_HTTP1_ENTRY_TYPE, getStoredCursorHttp1Enabled } from "../src/cursor-http1.js";
import {
	createCursorStateControlsHarness,
	makeCustomSessionEntry,
	makeRuntimeSessionEntry,
	setupCursorStateTestEnv,
} from "./helpers/cursor-state-controls-harness.js";

describe("Cursor HTTP/1.1 state", () => {
	const env = setupCursorStateTestEnv("pi-cursor-http1-state-");

	it("reports the env source without changing session state", async () => {
		process.env[CURSOR_HTTP1_ENV] = "1";
		const { notify, setStatus, startSession, runCommand } = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			registerSessionScope: false,
		});
		await startSession();

		await runCommand("cursor-http");

		expect(notify).toHaveBeenCalledWith(
			"Cursor HTTP/1.1/SSE transport is enabled (source: environment). Usage: /cursor-http [on|off|toggle]",
			"info",
		);
		expect(getStoredCursorHttp1Enabled()).toBeUndefined();
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · http1");
	});

	it("toggles session state and atomically updates cursor-sdk.json", async () => {
		writeFileSync(
			getCursorSdkUserConfigPath(),
			JSON.stringify({ future: { enabled: true }, local: { futureLocal: "keep" } }),
		);
		const { pi, notify, setStatus, startSession, runCommand } = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			registerSessionScope: false,
		});
		await startSession();

		await runCommand("cursor-http", "on");

		expect(getStoredCursorHttp1Enabled()).toBe(true);
		expect(pi.appendEntry).toHaveBeenCalledWith(CURSOR_HTTP1_ENTRY_TYPE, { enabled: true });
		expect(JSON.parse(readFileSync(getCursorSdkUserConfigPath(), "utf-8"))).toEqual({
			future: { enabled: true },
			local: { futureLocal: "keep", useHttp1ForAgent: true },
		});
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · http1");

		await runCommand("cursor-http", "toggle");

		expect(getStoredCursorHttp1Enabled()).toBe(false);
		expect(JSON.parse(readFileSync(getCursorSdkUserConfigPath(), "utf-8"))).toMatchObject({
			local: { futureLocal: "keep", useHttp1ForAgent: false },
		});
		expect(notify).toHaveBeenCalledWith("Cursor HTTP/1.1/SSE transport disabled", "info");
	});

	it("retains a completed global save after session append failure", async () => {
		process.env[CURSOR_HTTP1_ENV] = "1";
		const { pi, notify, setStatus, startSession, runCommand } = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			registerSessionScope: false,
		});
		await startSession();
		vi.mocked(pi.appendEntry).mockImplementationOnce(() => {
			throw new Error("journal failed");
		});

		await runCommand("cursor-http", "off");

		expect(JSON.parse(readFileSync(getCursorSdkUserConfigPath(), "utf-8"))).toEqual({
			local: { useHttp1ForAgent: false },
		});
		expect(notify).toHaveBeenCalledWith(
			"Cursor HTTP/1.1 preference was saved globally, but persisting the session entry failed: journal failed",
			"error",
		);
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · http1");
	});

	it("keeps the session preference when cursor-sdk.json cannot be saved", async () => {
		const blockedAgentDir = join(env.getAgentDir(), "not-a-directory");
		writeFileSync(blockedAgentDir, "x");
		process.env["PI_CODING_AGENT_DIR"] = blockedAgentDir;
		const { pi, notify, setStatus, startSession, runCommand } = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			registerSessionScope: false,
			branch: [makeCustomSessionEntry("http-on", CURSOR_HTTP1_ENTRY_TYPE, { enabled: true })],
		});
		await startSession();

		await runCommand("cursor-http", "off");

		expect(notify).toHaveBeenCalledWith(expect.stringContaining("Failed to save Cursor HTTP/1.1 preference"), "error");
		expect(pi.appendEntry).not.toHaveBeenCalled();
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · http1");
	});

	it("restores the global preference from cursor-sdk.json", async () => {
		writeFileSync(getCursorSdkUserConfigPath(), JSON.stringify({ local: { useHttp1ForAgent: true } }));
		const { setStatus, startSession } = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			registerSessionScope: false,
		});

		await startSession();

		expect(getStoredCursorHttp1Enabled()).toBeUndefined();
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · http1");
	});

	it("restores branch history on session start and tree navigation", async () => {
		const enabledBranch = [makeCustomSessionEntry("http-on", CURSOR_HTTP1_ENTRY_TYPE, { enabled: true })];
		const { setStatus, getBranch, startSession, triggerTree } = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			registerSessionScope: false,
			branch: enabledBranch,
		});
		await startSession();
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · http1");

		getBranch.mockReturnValue([makeCustomSessionEntry("http-off", CURSOR_HTTP1_ENTRY_TYPE, { enabled: false })]);
		await triggerTree();
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");

		getBranch.mockReturnValue(enabledBranch);
		await triggerTree();
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off · http1");
	});

	it("does not show the local-only marker for cloud runtime", async () => {
		process.env[CURSOR_HTTP1_ENV] = "1";
		const { setStatus, startSession } = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			registerSessionScope: false,
			branch: [makeRuntimeSessionEntry("cloud", true)],
		});

		await startSession();

		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:cloud · fast:n/a");
	});

	it("rejects invalid command arguments", async () => {
		const { notify, runCommand } = createCursorStateControlsHarness({
			modelId: "gpt-5.5@1m",
			registerSessionScope: false,
		});

		await runCommand("cursor-http", "maybe");

		expect(notify).toHaveBeenCalledWith(
			'Invalid Cursor HTTP transport mode "maybe". Usage: /cursor-http [on|off|toggle]',
			"error",
		);
	});
});
