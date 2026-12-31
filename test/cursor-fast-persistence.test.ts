import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { getCursorSdkUserConfigPath } from "../src/cursor-config-file.js";
import { getEffectiveFastForModelId } from "../src/cursor-state.js";
import {
	createCursorStateControlsHarness,
	makeCustomSessionEntry,
	setupCursorStateTestEnv,
} from "./helpers/cursor-state-controls-harness.js";
import { makeAssistantMessage } from "./helpers/pi-harness.js";
import { required } from "./helpers/required.js";

describe("Cursor fast preference persistence", () => {
	const env = setupCursorStateTestEnv("pi-cursor-fast-persistence-");

	it("toggles fast per session and writes the global default", async () => {
		const { pi, setStatus, startSession, runCommand } = createCursorStateControlsHarness({
			modelId: "composer-2",
			registerSessionScope: false,
		});
		await startSession();
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on");

		await runCommand("cursor-fast");

		expect(pi.appendEntry).toHaveBeenCalledWith("cursor-fast-state", {
			modelId: "composer-2",
			fast: false,
		});
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");
		expect(getEffectiveFastForModelId("composer-2")).toBe(false);
		expect(JSON.parse(readFileSync(getCursorSdkUserConfigPath(), "utf-8"))).toEqual({
			fastDefaults: { "composer-2": false },
		});
	});

	it("rejects malformed config before saving fast defaults or appending session state", async () => {
		const sentinel = "PI_CURSOR_MALFORMED_SECRET";
		writeFileSync(getCursorSdkUserConfigPath(), `{"secret":"${sentinel}`);
		const { pi, notify, startSession, runCommand } = createCursorStateControlsHarness({
			modelId: "composer-2",
			registerSessionScope: false,
		});
		await startSession();

		await runCommand("cursor-fast");

		expect(readFileSync(getCursorSdkUserConfigPath(), "utf-8")).toBe(`{"secret":"${sentinel}`);
		expect(pi.appendEntry).not.toHaveBeenCalled();
		expect(notify).toHaveBeenCalledWith(expect.stringContaining("Failed to save Cursor fast preference"), "error");
		expect(notify.mock.calls.flat().join("\n")).not.toContain(sentinel);
	});

	it("uses the selected Cursor SDK alias as the fast preference key", async () => {
		const { pi, setStatus, startSession, runCommand } = createCursorStateControlsHarness({
			modelId: "composer-2-5",
			registerSessionScope: false,
		});
		await startSession();
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on");

		await runCommand("cursor-fast");

		expect(pi.appendEntry).toHaveBeenCalledWith("cursor-fast-state", {
			modelId: "composer-2-5",
			fast: false,
		});
		expect(getEffectiveFastForModelId("composer-2-5")).toBe(false);
		expect(JSON.parse(readFileSync(getCursorSdkUserConfigPath(), "utf-8"))).toEqual({
			fastDefaults: { "composer-2-5": false },
		});
	});

	it("keeps legacy session fast preferences above global alias defaults", async () => {
		writeFileSync(getCursorSdkUserConfigPath(), JSON.stringify({ fastDefaults: { "composer-2-5": true } }));
		const { setStatus, startSession } = createCursorStateControlsHarness({
			modelId: "composer-2-5",
			registerSessionScope: false,
			branch: [makeCustomSessionEntry("fast-entry", "cursor-fast-state", { baseModelId: "composer-2.5", fast: false })],
		});

		await startSession();

		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");
		expect(getEffectiveFastForModelId("composer-2-5")).toBe(false);
	});

	it("does not update fast state when the global config cannot be saved", async () => {
		const blockedAgentDir = join(env.getAgentDir(), "not-a-directory");
		writeFileSync(blockedAgentDir, "x");
		process.env["PI_CODING_AGENT_DIR"] = blockedAgentDir;
		const { pi, notify, setStatus, startSession, runCommand } = createCursorStateControlsHarness({
			modelId: "composer-2",
			registerSessionScope: false,
		});
		await startSession();

		await runCommand("cursor-fast");

		expect(notify).toHaveBeenCalledWith(expect.stringContaining("Failed to save Cursor fast preference"), "error");
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:on");
		expect(getEffectiveFastForModelId("composer-2")).toBe(true);
		expect(pi.appendEntry).not.toHaveBeenCalled();
	});

	it("keeps the global fast save authoritative and forward-compatible when session append fails", async () => {
		const path = getCursorSdkUserConfigPath();
		writeFileSync(
			path,
			JSON.stringify({
				future: { enabled: true },
				cloud: { futureCloud: "kept" },
				fastDefaults: { "composer-2": "future-value", other: true },
			}),
		);
		const { pi, notify, setStatus, startSession, runCommand } = createCursorStateControlsHarness({
			modelId: "composer-2",
			registerSessionScope: false,
		});
		pi.appendEntry.mockImplementationOnce(() => {
			throw new Error("journal unavailable");
		});
		await startSession();

		await runCommand("cursor-fast");

		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
			future: { enabled: true },
			cloud: { futureCloud: "kept" },
			fastDefaults: { "composer-2": false, other: true },
		});
		expect(notify).toHaveBeenCalledWith(
			expect.stringContaining("was saved globally, but persisting the session entry failed"),
			"error",
		);
		expect(setStatus).toHaveBeenLastCalledWith("cursor", "cursor:local · fast:off");
		expect(getEffectiveFastForModelId("composer-2")).toBe(false);
		expect(existsSync(`${path}.lock`)).toBe(false);
	});

	it.each([false, true])(
		"keeps failed append globally authoritative across tree restore (side effect: %s)",
		async (sideEffect) => {
			writeFileSync(getCursorSdkUserConfigPath(), JSON.stringify({ fastDefaults: { "composer-2": true } }));
			const branch: SessionEntry[] = [
				makeCustomSessionEntry("existing-fast", "cursor-fast-state", { modelId: "composer-2", fast: true }),
			];
			const { pi, startSession, triggerTree, runCommand } = createCursorStateControlsHarness({
				modelId: "composer-2",
				branch,
				registerSessionScope: false,
			});
			pi.appendEntry.mockImplementationOnce((customType, data) => {
				if (sideEffect) {
					branch.push({
						type: "custom",
						id: "partially-appended-fast",
						parentId: "existing-fast",
						timestamp: new Date(1).toISOString(),
						customType,
						data,
					});
				}
				throw new Error("journal unavailable");
			});
			await startSession();

			await runCommand("cursor-fast");
			await triggerTree();

			expect(getEffectiveFastForModelId("composer-2")).toBe(false);
			expect(JSON.parse(readFileSync(getCursorSdkUserConfigPath(), "utf8"))).toEqual({
				fastDefaults: { "composer-2": false },
			});
		},
	);

	it("clears failed-append authority after a later successful append", async () => {
		writeFileSync(getCursorSdkUserConfigPath(), JSON.stringify({ fastDefaults: { "composer-2": true } }));
		const branch: SessionEntry[] = [
			makeCustomSessionEntry("initial-fast", "cursor-fast-state", { modelId: "composer-2", fast: true }),
		];
		const { pi, startSession, triggerTree, runCommand } = createCursorStateControlsHarness({
			modelId: "composer-2",
			branch,
			registerSessionScope: false,
		});
		pi.appendEntry.mockImplementationOnce(() => {
			throw new Error("journal unavailable");
		});
		await startSession();

		await runCommand("cursor-fast");
		await runCommand("cursor-fast");
		branch.splice(0, branch.length, {
			...makeCustomSessionEntry("contrary-fast", "cursor-fast-state", { modelId: "composer-2", fast: false }),
			timestamp: new Date(1).toISOString(),
		});
		await triggerTree();

		expect(getEffectiveFastForModelId("composer-2")).toBe(false);
	});

	it("clears failed-append authority on session start", async () => {
		writeFileSync(getCursorSdkUserConfigPath(), JSON.stringify({ fastDefaults: { "composer-2": true } }));
		const branch: SessionEntry[] = [
			makeCustomSessionEntry("contrary-fast", "cursor-fast-state", { modelId: "composer-2", fast: true }),
		];
		const { pi, startSession, runCommand } = createCursorStateControlsHarness({
			modelId: "composer-2",
			branch,
			registerSessionScope: false,
		});
		pi.appendEntry.mockImplementationOnce(() => {
			throw new Error("journal unavailable");
		});
		await startSession();

		await runCommand("cursor-fast");
		await startSession("reload");

		expect(getEffectiveFastForModelId("composer-2")).toBe(true);
	});

	it("keeps failed alias authority scoped away from legacy base-model preferences", async () => {
		writeFileSync(getCursorSdkUserConfigPath(), JSON.stringify({ fastDefaults: { "composer-2-5": false } }));
		const branch: SessionEntry[] = [
			makeCustomSessionEntry("legacy-fast", "cursor-fast-state", { baseModelId: "composer-2.5", fast: false }),
		];
		const { pi, startSession, triggerTree, runCommand } = createCursorStateControlsHarness({
			modelId: "composer-2-5",
			branch,
			registerSessionScope: false,
		});
		pi.appendEntry.mockImplementationOnce(() => {
			throw new Error("journal unavailable");
		});
		await startSession();

		await runCommand("cursor-fast");
		await triggerTree();

		expect(getEffectiveFastForModelId("composer-2-5")).toBe(true);
		expect(getEffectiveFastForModelId("composer-2.5")).toBe(false);
	});

	it("contracts Pi append failure as either an in-memory partial commit or a clean rollback", () => {
		const agentDir = env.getAgentDir();
		const manager = SessionManager.create(agentDir, agentDir, { id: "fast-append-contract" });
		manager.appendMessage({ role: "user", content: "hello", timestamp: 1 });
		manager.appendMessage(makeAssistantMessage("ready"));
		const before = manager.getBranch();
		const sessionFile = required(manager.getSessionFile());
		const savedSessionFile = `${sessionFile}.saved`;
		renameSync(sessionFile, savedSessionFile);
		mkdirSync(sessionFile);

		try {
			expect(() => manager.appendCustomEntry("cursor-fast-state", { modelId: "composer-2", fast: false })).toThrow(
				/EISDIR|directory|EPERM/i,
			);
		} finally {
			// Restore the same journal before reading; native managers may refresh it from disk.
			rmSync(sessionFile, { recursive: true });
			renameSync(savedSessionFile, sessionFile);
		}
		// Official Pi rolls the failed entry back; the maintained fork keeps it in memory.
		// persistFastPreference must hold for both observed host outcomes.
		const after = manager.getBranch();
		const partialCommit: unknown = expect.objectContaining({
			type: "custom",
			customType: "cursor-fast-state",
			data: { modelId: "composer-2", fast: false },
		});
		expect(after).toEqual(after.length === before.length ? before : [...before, partialCommit]);
	});
});
