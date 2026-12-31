import { spawn } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	getCursorSdkProjectConfigPath,
	getCursorSdkUserConfigPath,
	loadCursorSdkConfig,
	loadCursorSdkUserConfig,
	mergeCursorSdkConfigForUpdate,
	resolveCursorTeamId,
	updateCursorSdkConfig,
} from "../src/cursor-config-file.js";
import { cursorFastDefaultsFromConfig, resolveCursorSdkConfig } from "../src/cursor-config.js";
import { getField } from "../src/cursor-record-utils.js";

function runConfigWriter(path: string, gatePath: string, key: string) {
	const child = spawn(process.execPath, [resolve("test/fixtures/cursor-config-writer.mjs"), path, gatePath, key]);
	let output = "";
	child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
		output += chunk;
	});
	child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
		output += chunk;
	});
	const result = new Promise<{ code: number | null; output: string }>((done, reject) => {
		child.on("error", reject);
		child.on("close", (code) => done({ code, output }));
	});
	return { child, result, output: () => output };
}

describe("Cursor SDK config file persistence and I/O", () => {
	let root: string;
	let agentDir: string;
	let cwd: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "pi-cursor-config-file-"));
		agentDir = join(root, "agent");
		cwd = join(root, "repo");
		mkdirSync(cwd, { recursive: true });
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("resolves billing only from the environment or the personal file", () => {
		const path = getCursorSdkUserConfigPath(agentDir);
		mkdirSync(agentDir);
		updateCursorSdkConfig(getCursorSdkProjectConfigPath(cwd), () => ({ teamId: 99 }));
		expect(loadCursorSdkConfig({ agentDir, cwd, projectTrusted: true }).project).not.toHaveProperty("teamId");
		expect(resolveCursorTeamId({}, path)).toBeUndefined();

		writeFileSync(path, JSON.stringify({ teamId: 23 }));
		expect(resolveCursorTeamId({ PI_CURSOR_TEAM_ID: "  " }, path)).toBe(23);
		expect(resolveCursorTeamId({ PI_CURSOR_TEAM_ID: " 42 " }, path)).toBe(42);
		for (const value of ["oops", "1e3", "0", "-1", "1.5", "9007199254740992"]) {
			expect(() => resolveCursorTeamId({ PI_CURSOR_TEAM_ID: value }, path)).toThrow(
				/PI_CURSOR_TEAM_ID.*positive safe integer/,
			);
		}

		writeFileSync(path, '{"teamId": 23,}');
		const invalidJsonMessage: unknown = expect.stringContaining("Invalid JSON in Cursor SDK config");
		const syntaxErrorCause: unknown = expect.any(SyntaxError);
		expect(() => resolveCursorTeamId({}, path)).toThrow(
			expect.objectContaining({ message: invalidJsonMessage, cause: syntaxErrorCause }),
		);
		expect(loadCursorSdkUserConfig(path)).toEqual({});

		for (const teamId of ["42", null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
			writeFileSync(path, JSON.stringify({ teamId }));
			expect(() => resolveCursorTeamId({}, path)).toThrow(/teamId.*positive safe integer/);
			expect(resolveCursorTeamId({ PI_CURSOR_TEAM_ID: "42" }, path)).toBe(42);
		}
	});

	it.skipIf(process.platform === "win32")("reports unreadable user config on a symlink loop", () => {
		mkdirSync(agentDir);
		const loopPath = join(agentDir, "loop-cursor-sdk.json");
		symlinkSync(loopPath, loopPath);
		expect(() => resolveCursorTeamId({}, loopPath)).toThrow(/Failed to read Cursor SDK config/);
		const symlinkLoopCause: unknown = expect.objectContaining({ code: "ELOOP" });
		expect(() => loadCursorSdkUserConfig(loopPath)).toThrow(expect.objectContaining({ cause: symlinkLoopCause }));
	});

	it("loads project config and subagents only from the caller's snapshotted trust decision", () => {
		const user = { subagents: { userAgent: { description: "D", prompt: "P" } } };
		const project = { runtime: "cloud" as const, subagents: { projectAgent: { description: "Other", prompt: "P" } } };
		const userPath = getCursorSdkUserConfigPath(agentDir);
		updateCursorSdkConfig(userPath, () => user, { newFileMode: 0o600 });
		updateCursorSdkConfig(getCursorSdkProjectConfigPath(cwd), () => project);

		const untrusted = loadCursorSdkConfig({ cwd, agentDir, projectTrusted: false });
		expect(untrusted).toEqual({ user });
		expect(resolveCursorSdkConfig({ env: {}, ...untrusted }).subagents.value).toEqual(user.subagents);

		const trusted = loadCursorSdkConfig({ cwd, agentDir, projectTrusted: true });
		expect(trusted).toEqual({ user, project });
		expect(resolveCursorSdkConfig({ env: {}, ...trusted }).subagents.value).toEqual(project.subagents);

		updateCursorSdkConfig(userPath, (current) => ({
			...mergeCursorSdkConfigForUpdate(current, { runtime: "local", local: { useHttp1ForAgent: true } }),
			fastDefaults: { "composer-2": false },
		}));
		expect(loadCursorSdkUserConfig(userPath).subagents).toEqual(user.subagents);
	});

	it("loads cloud PR controls and legacy fastDefaults from user JSON and writes new user config as 0600", () => {
		const path = getCursorSdkUserConfigPath(agentDir);
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(
			path,
			JSON.stringify({
				cloud: { autoCreatePR: true, skipReviewerRequest: false },
				fastDefaults: { "composer-2": false, bad: "true" },
			}),
		);

		const config = loadCursorSdkUserConfig(path);
		expect(cursorFastDefaultsFromConfig(config)).toEqual(new Map([["composer-2", false]]));
		const resolved = resolveCursorSdkConfig({ env: {}, user: config });
		expect(resolved.cloud.autoCreatePR).toMatchObject({ value: true, source: "user" });
		expect(resolved.cloud.skipReviewerRequest).toMatchObject({ value: false, source: "user" });

		const savedPath = join(agentDir, "saved-cursor-sdk.json");
		updateCursorSdkConfig(savedPath, () => ({ ...config, fastDefaults: { "composer-2": true } }), {
			newFileMode: 0o600,
		});
		expect(JSON.parse(readFileSync(savedPath, "utf-8"))).toEqual({
			cloud: { autoCreatePR: true, skipReviewerRequest: false },
			fastDefaults: { "composer-2": true },
		});
		expect(statSync(savedPath).mode & 0o777).toBe(0o600);
	});

	it("preserves existing config permissions, atomically replaces JSON, and uses normal umask for new project configs", () => {
		const userPath = getCursorSdkUserConfigPath(agentDir);
		const projectPath = getCursorSdkProjectConfigPath(cwd);
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(userPath, "{}\n");
		mkdirSync(join(cwd, ".pi"), { recursive: true });
		writeFileSync(projectPath, "{}\n");
		chmodSync(userPath, 0o660);
		chmodSync(projectPath, 0o640);

		updateCursorSdkConfig(userPath, () => ({ runtime: "cloud" }), { newFileMode: 0o600 });
		updateCursorSdkConfig(projectPath, () => ({ runtime: "local" }));

		expect(JSON.parse(readFileSync(userPath, "utf8"))).toEqual({ runtime: "cloud" });
		expect(JSON.parse(readFileSync(projectPath, "utf8"))).toEqual({ runtime: "local" });
		expect(statSync(userPath).mode & 0o777).toBe(0o660);
		expect(statSync(projectPath).mode & 0o777).toBe(0o640);
		expect(readdirSync(agentDir)).toEqual(["cursor-sdk.json"]);
		expect(readdirSync(join(cwd, ".pi"))).toEqual(["cursor-sdk.json"]);

		const newCwd = join(root, "new-repo");
		mkdirSync(newCwd);
		updateCursorSdkConfig(getCursorSdkProjectConfigPath(newCwd), () => ({ runtime: "local" }));
		const reference = join(newCwd, "ordinary-file");
		writeFileSync(reference, "", { mode: 0o666 });
		expect(statSync(getCursorSdkProjectConfigPath(newCwd)).mode & 0o777).toBe(statSync(reference).mode & 0o777);
	});

	it("preserves invalid storeRoot and cloud environment type across unrelated saves without creating directories", () => {
		const path = getCursorSdkUserConfigPath(agentDir);
		updateCursorSdkConfig(
			path,
			() => ({
				local: { storeRoot: "~/invalid" },
				cloud: { environment: { type: "poll" } },
			}),
			{ newFileMode: 0o600 },
		);

		updateCursorSdkConfig(path, (current) =>
			mergeCursorSdkConfigForUpdate(current, { runtime: "cloud", local: { resume: false } }),
		);

		const persisted: unknown = JSON.parse(readFileSync(path, "utf8"));
		expect(getField(getField(persisted, "cloud"), "environment")).toEqual({ type: "poll" });
		const loaded = loadCursorSdkUserConfig(path);
		expect(loaded.cloud?.environment).toEqual({ type: "poll" });
		expect(resolveCursorSdkConfig({ env: {}, user: loaded }).local.storeRoot).toMatchObject({
			value: "~/invalid",
			source: "user",
		});
		expect(existsSync(join(root, "user"))).toBe(false);
	});

	it("merges nested cursor sdk config and replaces cloud environment atomically", () => {
		expect(
			mergeCursorSdkConfigForUpdate(
				{
					runtime: "local",
					cloud: { repo: "repo", environment: { type: "pool" }, acknowledged: false },
					local: { sandboxOptions: { enabled: true } },
				},
				{ runtime: "cloud", cloud: { environment: { name: "gpu" }, acknowledged: true }, local: { autoReview: true } },
			),
		).toEqual({
			runtime: "cloud",
			cloud: { repo: "repo", environment: { name: "gpu" }, acknowledged: true },
			local: { sandboxOptions: { enabled: true }, autoReview: true },
		});
	});

	it("serializes two process writers without losing unrelated fields", async () => {
		const path = getCursorSdkUserConfigPath(agentDir);
		const gatePath = join(root, "writer-gate");
		const first = runConfigWriter(path, gatePath, "writerA");
		const second = runConfigWriter(path, gatePath, "writerB");
		try {
			await vi.waitFor(
				() => {
					const output = `${first.output()}${second.output()}`;
					expect(existsSync(`${gatePath}.writerA.started`), output).toBe(true);
					expect(existsSync(`${gatePath}.writerB.started`), output).toBe(true);
					expect(
						Number(existsSync(`${gatePath}.writerA.ready`)) + Number(existsSync(`${gatePath}.writerB.ready`)),
						output,
					).toBe(1);
				},
				{ timeout: 20_000, interval: 20 },
			);
			writeFileSync(gatePath, "go");
			const results = await Promise.all([first.result, second.result]);
			for (const result of results) {
				expect(result.code, result.output).toBe(0);
			}
			expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ writerA: true, writerB: true });
			expect(existsSync(`${path}.lock`)).toBe(false);
		} finally {
			first.child.kill();
			second.child.kill();
			await Promise.allSettled([first.result, second.result]);
		}
	}, 60_000);

	it("times out without changing config or removing an existing lock", () => {
		const path = getCursorSdkUserConfigPath(agentDir);
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(path, '{"runtime":"local"}\n');
		writeFileSync(`${path}.lock`, "existing");
		vi.useFakeTimers({ toFake: ["Date"] });
		const started = Date.now();
		const wait = vi.spyOn(Atomics, "wait").mockImplementation((_array, _index, _value, timeout) => {
			vi.setSystemTime(Date.now() + Number(timeout));
			return "timed-out";
		});
		try {
			expect(() => updateCursorSdkConfig(path, (current) => ({ ...current, runtime: "cloud" }))).toThrow(
				"Timed out waiting for Cursor SDK config lock",
			);
			expect(readFileSync(path, "utf8")).toBe('{"runtime":"local"}\n');
			expect(readFileSync(`${path}.lock`, "utf8")).toBe("existing");
			expect(Date.now() - started).toBeGreaterThanOrEqual(5_000);
			expect(Date.now() - started).toBeLessThan(5_100);
		} finally {
			wait.mockRestore();
			vi.useRealTimers();
			rmSync(`${path}.lock`, { force: true });
		}
	});

	it("cleans locks and temporary files on update, parse, and replacement failures", () => {
		const path = getCursorSdkUserConfigPath(agentDir);
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(path, '{"runtime":"local"}\n');
		expect(() =>
			updateCursorSdkConfig(path, () => {
				throw new Error("update failed");
			}),
		).toThrow("update failed");
		expect(readFileSync(path, "utf8")).toBe('{"runtime":"local"}\n');
		expect(existsSync(`${path}.lock`)).toBe(false);

		writeFileSync(path, "{invalid");
		expect(() => updateCursorSdkConfig(path, (current) => current)).toThrow("Invalid JSON in Cursor SDK config");
		expect(readFileSync(path, "utf8")).toBe("{invalid");
		expect(existsSync(`${path}.lock`)).toBe(false);

		writeFileSync(path, "[]");
		expect(() => updateCursorSdkConfig(path, (current) => current)).toThrow("expected a JSON object");
		expect(readFileSync(path, "utf8")).toBe("[]");
		expect(existsSync(`${path}.lock`)).toBe(false);

		writeFileSync(path, "{}\n");
		expect(() =>
			updateCursorSdkConfig(path, (current) => {
				rmSync(path);
				mkdirSync(path);
				return { ...current, runtime: "cloud" };
			}),
		).toThrow(/directory|EISDIR|EPERM|ENOTDIR/i);
		expect(existsSync(`${path}.lock`)).toBe(false);
		expect(readdirSync(agentDir).filter((name) => name.includes(".tmp"))).toEqual([]);
	});
});
