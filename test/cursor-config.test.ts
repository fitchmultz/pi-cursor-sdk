import { getField } from "../src/cursor-record-utils.js";
import { required } from "./helpers/required.js";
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
import {
	CURSOR_AUTO_REVIEW_ENV,
	CURSOR_CLOUD_ALLOW_LOCAL_STATE_ENV,
	CURSOR_CLOUD_AUTO_CREATE_PR_ENV,
	CURSOR_CLOUD_BRANCH_ENV,
	CURSOR_CLOUD_CONTEXT_ENV,
	CURSOR_CLOUD_DIRECT_PUSH_ENV,
	CURSOR_CLOUD_ENV_ENV,
	CURSOR_CLOUD_ENV_FROM_FILES_ENV,
	CURSOR_CLOUD_ENV_NAME_ENV,
	CURSOR_CLOUD_ENV_TYPE_ENV,
	CURSOR_CLOUD_ACK_ENV,
	CURSOR_CLOUD_REPO_ENV,
	CURSOR_CLOUD_SKIP_REVIEWER_REQUEST_ENV,
	CURSOR_RUNTIME_ENV,
	CURSOR_SANDBOX_ENV,
	CURSOR_LOCAL_FORCE_ENV,
	CURSOR_LOCAL_RESUME_ENV,
	CURSOR_HTTP1_ENV,
	CURSOR_STATE_ROOT_ENV,
	cursorFastDefaultsFromConfig,
	parseCursorSdkConfig,
	resolveCursorFastDefault,
	resolveCursorSdkConfig,
} from "../src/cursor-config.js";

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

describe("Cursor SDK config resolver", () => {
	let root: string;
	let agentDir: string;
	let cwd: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "pi-cursor-config-"));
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
		for (const value of ["oops", "2x", "1e3", "+1", "0x10", "0", "-1", "1.5", "9007199254740992"]) {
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
		for (const teamId of ["42", false, null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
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

	it("validates named subagents individually without forwarding unsupported fields", () => {
		const valid = {
			description: " Review ",
			prompt: " Be thorough ",
			model: " inherit ",
			thinking: "max",
			fast: false,
			mcpServers: ["secret"],
		};
		const parsed = parseCursorSdkConfig({
			subagents: {
				reviewer: valid,
				constructor: valid,
				toString: valid,
				optional: { description: "D", prompt: "P", model: 1, thinking: "ultra", fast: "true" },
				"bad name": valid,
				["a".repeat(65)]: valid,
				"1start": valid,
				empty: { description: " ", prompt: "P" },
				missing: { description: "D" },
				array: [],
				nil: null,
			},
		});
		const expected = { description: "Review", prompt: "Be thorough", model: "inherit", thinking: "max", fast: false };
		expect(parsed?.subagents).toEqual({
			reviewer: expected,
			constructor: expected,
			toString: expected,
			optional: { description: "D", prompt: "P" },
		});
		expect(Object.hasOwn(required(required(parsed).subagents), "constructor")).toBe(true);
	});

	it("replaces the whole user subagent set only with a usable trusted project set", () => {
		const user = { subagents: { userAgent: { description: "D", prompt: "P" } } };
		const project = { subagents: { projectAgent: { description: "Other", prompt: "P" } } };
		expect(resolveCursorSdkConfig({ env: {}, user, project }).subagents).toEqual({
			value: project.subagents,
			source: "project",
			trustLevel: "trusted-project",
		});
		for (const candidate of [{ subagents: {} }, { subagents: { invalid: { description: "", prompt: "P" } } }]) {
			expect(
				resolveCursorSdkConfig({ env: {}, user, project: parseCursorSdkConfig(candidate) }).subagents.value,
			).toEqual(user.subagents);
		}
		expect(
			resolveCursorSdkConfig({
				env: { PI_CURSOR_SUBAGENTS: JSON.stringify(project.subagents) },
				cli: project,
				session: project,
				builtIn: project,
			}).subagents.value,
		).toBeUndefined();

		updateCursorSdkConfig(getCursorSdkUserConfigPath(agentDir), () => user, { newFileMode: 0o600 });
		updateCursorSdkConfig(getCursorSdkProjectConfigPath(cwd), () => project);
		const loaded = loadCursorSdkConfig({ cwd, agentDir, projectTrusted: false });
		expect(resolveCursorSdkConfig({ env: {}, ...loaded }).subagents.value).toEqual(user.subagents);
		expect(
			resolveCursorSdkConfig({ env: {}, ...loadCursorSdkConfig({ cwd, agentDir, projectTrusted: true }) }).subagents
				.value,
		).toEqual(project.subagents);
		updateCursorSdkConfig(getCursorSdkUserConfigPath(agentDir), (current) => ({
			...mergeCursorSdkConfigForUpdate(current, { runtime: "local", local: { useHttp1ForAgent: true } }),
			fastDefaults: { "composer-2": false },
		}));
		expect(loadCursorSdkUserConfig(getCursorSdkUserConfigPath(agentDir)).subagents).toEqual(user.subagents);
	});

	it("resolves runtime by CLI, env, session, trusted project, user, built-in order", () => {
		const user = { runtime: "cloud" as const };
		const project = { runtime: "local" as const };

		expect(resolveCursorSdkConfig({ user }).runtime).toMatchObject({
			value: "cloud",
			source: "user",
			trustLevel: "user",
		});
		expect(resolveCursorSdkConfig({ user, project }).runtime).toMatchObject({
			value: "local",
			source: "project",
			trustLevel: "trusted-project",
		});
		expect(resolveCursorSdkConfig({ env: { [CURSOR_RUNTIME_ENV]: "cloud" }, user, project }).runtime).toMatchObject({
			value: "cloud",
			source: "environment",
		});
		expect(
			resolveCursorSdkConfig({ cli: { runtime: "local" }, env: { [CURSOR_RUNTIME_ENV]: "cloud" }, user, project })
				.runtime,
		).toMatchObject({ value: "local", source: "cli", trustLevel: "one-shot" });
		expect(resolveCursorSdkConfig().runtime).toMatchObject({ value: "local", source: "builtin" });
		expect(
			resolveCursorSdkConfig({ session: { runtime: "cloud" }, project: { runtime: "local" } }).runtime,
		).toMatchObject({
			value: "cloud",
			source: "session",
		});
		expect(
			resolveCursorSdkConfig({ env: { [CURSOR_RUNTIME_ENV]: "local" }, session: { runtime: "cloud" } }).runtime,
		).toMatchObject({
			value: "local",
			source: "environment",
		});
		expect(resolveCursorSdkConfig({ cli: { runtime: "local" }, session: { runtime: "cloud" } }).runtime).toMatchObject({
			value: "local",
			source: "cli",
		});
	});

	it("resolves HTTP/1.1 as session, env, user, then byte-identical default", () => {
		const user = { local: { useHttp1ForAgent: true } };
		const project = { local: { useHttp1ForAgent: false } };

		expect(resolveCursorSdkConfig({ env: {}, user }).local.useHttp1ForAgent).toMatchObject({
			value: true,
			source: "user",
		});
		expect(
			resolveCursorSdkConfig({
				env: { [CURSOR_HTTP1_ENV]: "false" },
				user,
				project,
			}).local.useHttp1ForAgent,
		).toMatchObject({ value: false, source: "environment" });
		expect(
			resolveCursorSdkConfig({
				env: { [CURSOR_HTTP1_ENV]: "false" },
				session: { local: { useHttp1ForAgent: true } },
				user,
			}).local.useHttp1ForAgent,
		).toMatchObject({ value: true, source: "session" });
		expect(resolveCursorSdkConfig({ env: {}, project }).local.useHttp1ForAgent).toMatchObject({
			value: false,
			source: "builtin",
		});
	});

	it("selects persistent storage only from environment or user and preserves invalid winners across saves", () => {
		const other = { local: { storeRoot: join(root, "ignored") } };
		const layers = { env: {}, cli: other, project: other, session: other, builtIn: other };
		expect(resolveCursorSdkConfig(layers).local.storeRoot).toMatchObject({ value: undefined, source: "builtin" });
		const user = { local: { storeRoot: join(root, "user") } };
		expect(resolveCursorSdkConfig({ ...layers, user }).local.storeRoot).toMatchObject({
			value: user.local.storeRoot,
			source: "user",
		});
		expect(
			resolveCursorSdkConfig({ ...layers, user, env: { [CURSOR_STATE_ROOT_ENV]: "relative/invalid" } }).local.storeRoot,
		).toMatchObject({ value: "relative/invalid", source: "environment" });
		expect(
			resolveCursorSdkConfig({ ...layers, user, env: { [CURSOR_STATE_ROOT_ENV]: "  " } }).local.storeRoot,
		).toMatchObject({ value: user.local.storeRoot, source: "user" });
		const path = getCursorSdkUserConfigPath(agentDir);
		updateCursorSdkConfig(path, () => ({ local: { storeRoot: "~/invalid" } }), { newFileMode: 0o600 });
		updateCursorSdkConfig(path, (current) => mergeCursorSdkConfigForUpdate(current, { local: { resume: false } }));
		expect(resolveCursorSdkConfig({ env: {}, user: loadCursorSdkUserConfig(path) }).local.storeRoot).toMatchObject({
			value: "~/invalid",
			source: "user",
		});
		expect(existsSync(join(root, "user"))).toBe(false);
	});

	it("rejects invalid explicit CLI and env runtime and cloud-context overrides before lower layers", () => {
		expect(() =>
			resolveCursorSdkConfig({
				cli: { runtime: "remote" },
				env: { [CURSOR_RUNTIME_ENV]: "cloud" },
			}),
		).toThrow('Invalid --cursor-runtime "remote". Use "local" or "cloud".');
		expect(() =>
			resolveCursorSdkConfig({
				cli: { cloud: { contextHandoff: "reuse" } },
				user: { cloud: { contextHandoff: "bootstrap" } },
			}),
		).toThrow('Invalid --cursor-cloud-context "reuse". Use "never", "fresh", or "bootstrap".');
		expect(() =>
			resolveCursorSdkConfig({
				env: { [CURSOR_RUNTIME_ENV]: "remote" },
				user: { runtime: "cloud" },
			}),
		).toThrow('Invalid PI_CURSOR_RUNTIME "remote". Use "local" or "cloud".');
		expect(() =>
			resolveCursorSdkConfig({
				env: { [CURSOR_CLOUD_CONTEXT_ENV]: "reuse" },
				user: { runtime: "cloud", cloud: { contextHandoff: "bootstrap" } },
			}),
		).toThrow('Invalid PI_CURSOR_CLOUD_CONTEXT "reuse". Use "never", "fresh", or "bootstrap".');
	});

	it("rejects a nonempty cloud env request when every name is malformed or forbidden", () => {
		expect(() =>
			resolveCursorSdkConfig({
				env: { [CURSOR_CLOUD_ENV_ENV]: "bad-name,CURSOR_SECRET,9INVALID" },
			}),
		).toThrow("Invalid PI_CURSOR_CLOUD_ENV: no valid environment variable names were requested.");
	});

	it("loads cloud PR controls from user JSON", () => {
		const path = getCursorSdkUserConfigPath(agentDir);
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(path, JSON.stringify({ cloud: { autoCreatePR: true, skipReviewerRequest: false } }));

		const resolved = resolveCursorSdkConfig({ env: {}, user: loadCursorSdkUserConfig(path) });
		expect(resolved.cloud.autoCreatePR).toMatchObject({ value: true, source: "user" });
		expect(resolved.cloud.skipReviewerRequest).toMatchObject({ value: false, source: "user" });
	});

	it("keeps legacy fastDefaults shape compatible and writes user config as 0600", () => {
		const path = getCursorSdkUserConfigPath(agentDir);
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(path, JSON.stringify({ fastDefaults: { "composer-2": false, bad: "true" } }));

		const config = loadCursorSdkUserConfig(path);
		expect(cursorFastDefaultsFromConfig(config)).toEqual(new Map([["composer-2", false]]));

		const savedPath = join(agentDir, "saved-cursor-sdk.json");
		updateCursorSdkConfig(savedPath, () => ({ ...config, fastDefaults: { "composer-2": true } }), {
			newFileMode: 0o600,
		});
		expect(JSON.parse(readFileSync(savedPath, "utf-8"))).toEqual({ fastDefaults: { "composer-2": true } });
		expect(statSync(savedPath).mode & 0o777).toBe(0o600);
	});

	it("preserves existing config permissions and atomically replaces user and project JSON", () => {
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
	});

	it("uses normal umask permissions for new project config files", () => {
		const newCwd = join(root, "new-repo");
		mkdirSync(newCwd);

		updateCursorSdkConfig(getCursorSdkProjectConfigPath(newCwd), () => ({ runtime: "local" }));

		const reference = join(newCwd, "ordinary-file");
		writeFileSync(reference, "", { mode: 0o666 });
		expect(statSync(getCursorSdkProjectConfigPath(newCwd)).mode & 0o777).toBe(statSync(reference).mode & 0o777);
	});

	it("preserves current fast precedence through the resolver", () => {
		expect(
			resolveCursorFastDefault({
				cliForceFast: true,
				aliasOverride: false,
				sessionValue: false,
				userValue: false,
				modelDefault: false,
			}),
		).toMatchObject({
			value: true,
			source: "cli",
		});
		expect(
			resolveCursorFastDefault({ aliasOverride: false, sessionValue: true, userValue: true, modelDefault: true }),
		).toMatchObject({
			value: false,
			source: "model-alias",
		});
		expect(resolveCursorFastDefault({ sessionValue: false, userValue: true, modelDefault: true })).toMatchObject({
			value: false,
			source: "session",
		});
		expect(resolveCursorFastDefault({ userValue: false, modelDefault: true })).toMatchObject({
			value: false,
			source: "user",
		});
		expect(resolveCursorFastDefault({ modelDefault: true })).toMatchObject({ value: true, source: "builtin" });
	});

	it("loads project config only from the caller's snapshotted trust decision", () => {
		const projectPath = getCursorSdkProjectConfigPath(cwd);
		mkdirSync(join(cwd, ".pi"), { recursive: true });
		writeFileSync(projectPath, JSON.stringify({ runtime: "cloud" }));

		expect(loadCursorSdkConfig({ cwd, agentDir, projectTrusted: false })).toEqual({ user: {} });
		expect(loadCursorSdkConfig({ cwd, agentDir, projectTrusted: true })).toEqual({
			user: {},
			project: { runtime: "cloud" },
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

	it("keeps explicit env safety allows above project defaults", () => {
		const resolved = resolveCursorSdkConfig({
			env: { [CURSOR_CLOUD_DIRECT_PUSH_ENV]: "true" },
			project: { cloud: { directPush: false } },
		}).cloud.directPush;

		expect(resolved).toMatchObject({ value: true, source: "environment", trustLevel: "environment" });
		expect(resolved).not.toHaveProperty("cappedBy");
	});

	it("caps project cloud runtime with user local runtime denial", () => {
		const projectCloud = resolveCursorSdkConfig({
			project: { runtime: "cloud" },
			user: { runtime: "local" },
		}).runtime;
		const cliCloud = resolveCursorSdkConfig({
			cli: { runtime: "cloud" },
			user: { runtime: "local" },
		}).runtime;

		expect(projectCloud).toMatchObject({ value: "local", source: "user" });
		expect(projectCloud.cappedBy).toMatchObject({ source: "user", cappedSource: "project", cappedValue: "cloud" });
		expect(cliCloud).toMatchObject({ value: "cloud", source: "cli" });
		expect(cliCloud).not.toHaveProperty("cappedBy");
	});

	it("applies user safety caps over explicit env allows", () => {
		const resolved = resolveCursorSdkConfig({
			env: { [CURSOR_CLOUD_DIRECT_PUSH_ENV]: "true" },
			user: { cloud: { directPush: false } },
		}).cloud.directPush;

		expect(resolved).toMatchObject({ value: false, source: "user", trustLevel: "user" });
		expect(resolved.cappedBy).toMatchObject({ source: "user", cappedSource: "environment", cappedValue: true });
	});

	it("ignores project cloud override and safety keys in the initial runtime", () => {
		const resolved = resolveCursorSdkConfig({
			env: {},
			project: {
				cloud: {
					repo: "project-repo",
					branch: "project-branch",
					contextHandoff: "bootstrap",
					directPush: true,
					autoCreatePR: true,
					skipReviewerRequest: true,
					allowLocalState: true,
					envNames: ["GH_TOKEN"],
					envFromFiles: true,
					environment: { type: "pool", name: "project-pool" },
					acknowledged: true,
				},
			},
		}).cloud;

		expect(resolved.repo).toMatchObject({ value: undefined, source: "builtin" });
		expect(resolved.branch).toMatchObject({ value: undefined, source: "builtin" });
		expect(resolved.contextHandoff).toMatchObject({ value: "fresh", source: "builtin" });
		expect(resolved.directPush).toMatchObject({ value: false, source: "builtin" });
		expect(resolved.autoCreatePR).toMatchObject({ value: false, source: "builtin" });
		expect(resolved.skipReviewerRequest).toMatchObject({ value: false, source: "builtin" });
		expect(resolved.allowLocalState).toMatchObject({ value: false, source: "builtin" });
		expect(resolved.envNames).toMatchObject({ value: [], source: "builtin" });
		expect(resolved.envFromFiles).toMatchObject({ value: false, source: "builtin" });
		expect(resolved.environment).toMatchObject({ value: undefined, source: "builtin" });
		expect(resolved.acknowledged).toMatchObject({ value: false, source: "builtin" });
	});

	it.each(["autoCreatePR", "skipReviewerRequest"] as const)(
		"resolves %s through CLI, environment, session, user, and excludes project scope",
		(control) => {
			const envName =
				control === "autoCreatePR" ? CURSOR_CLOUD_AUTO_CREATE_PR_ENV : CURSOR_CLOUD_SKIP_REVIEWER_REQUEST_ENV;
			expect(resolveCursorSdkConfig({ env: {}, user: { cloud: { [control]: true } } }).cloud[control]).toMatchObject({
				value: true,
				source: "user",
			});
			expect(
				resolveCursorSdkConfig({
					env: {},
					session: { cloud: { [control]: true } },
					user: { cloud: { [control]: true } },
				}).cloud[control],
			).toMatchObject({ value: true, source: "session" });
			expect(
				resolveCursorSdkConfig({
					env: { [envName]: "1" },
					session: { cloud: { [control]: true } },
				}).cloud[control],
			).toMatchObject({ value: true, source: "environment" });
			const denied = resolveCursorSdkConfig({
				env: { [envName]: "1" },
				user: { cloud: { [control]: false } },
			}).cloud[control];
			expect(denied).toMatchObject({ value: false, source: "user" });
			expect(denied.cappedBy).toMatchObject({ cappedSource: "environment", cappedValue: true });
			const cliOverride = resolveCursorSdkConfig({
				env: {},
				cli: { cloud: { [control]: true } },
				user: { cloud: { [control]: false } },
			}).cloud[control];
			expect(cliOverride).toMatchObject({ value: true, source: "cli" });
			expect(cliOverride).not.toHaveProperty("cappedBy");
			expect(resolveCursorSdkConfig({ env: {}, project: { cloud: { [control]: true } } }).cloud[control]).toMatchObject(
				{
					value: false,
					source: "builtin",
				},
			);
		},
	);

	it("lets explicit one-shot CLI safety allows override user denials", () => {
		const resolved = resolveCursorSdkConfig({
			cli: { cloud: { contextHandoff: "bootstrap", directPush: true, allowLocalState: true, envFromFiles: true } },
			env: { [CURSOR_CLOUD_CONTEXT_ENV]: "fresh" },
			user: { cloud: { contextHandoff: "never", directPush: false, allowLocalState: false, envFromFiles: false } },
		}).cloud;

		expect(resolved.contextHandoff).toMatchObject({ value: "bootstrap", source: "cli" });
		expect(resolved.contextHandoff).not.toHaveProperty("cappedBy");
		expect(resolved.directPush).toMatchObject({ value: true, source: "cli" });
		expect(resolved.directPush).not.toHaveProperty("cappedBy");
		expect(resolved.allowLocalState).toMatchObject({ value: true, source: "cli" });
		expect(resolved.allowLocalState).not.toHaveProperty("cappedBy");
		expect(resolved.envFromFiles).toMatchObject({ value: true, source: "cli" });
		expect(resolved.envFromFiles).not.toHaveProperty("cappedBy");
	});

	it("filters env cloud env names through the user allowlist unless CLI explicitly overrides", () => {
		const envFiltered = resolveCursorSdkConfig({
			env: { [CURSOR_CLOUD_ENV_ENV]: "GH_TOKEN,NODE_ENV" },
			user: { cloud: { envNames: ["NODE_ENV"] } },
		}).cloud.envNames;
		const cliOverride = resolveCursorSdkConfig({
			cli: { cloud: { envNames: ["GH_TOKEN"] } },
			user: { cloud: { envNames: ["NODE_ENV"] } },
		}).cloud.envNames;

		expect(envFiltered).toMatchObject({ value: ["NODE_ENV"], source: "user" });
		expect(envFiltered.cappedBy).toMatchObject({
			source: "user",
			value: ["NODE_ENV"],
			cappedSource: "environment",
			cappedValue: ["GH_TOKEN", "NODE_ENV"],
		});
		expect(cliOverride).toMatchObject({ value: ["GH_TOKEN"], source: "cli" });
		expect(cliOverride).not.toHaveProperty("cappedBy");
	});

	it("resolves remaining cloud scaffold keys from env without secret values", () => {
		const resolved = resolveCursorSdkConfig({
			env: {
				[CURSOR_CLOUD_REPO_ENV]: " https://github.com/acme/repo ",
				[CURSOR_CLOUD_BRANCH_ENV]: " main ",
				[CURSOR_CLOUD_ALLOW_LOCAL_STATE_ENV]: "true",
				[CURSOR_CLOUD_AUTO_CREATE_PR_ENV]: "1",
				[CURSOR_CLOUD_SKIP_REVIEWER_REQUEST_ENV]: "true",
				[CURSOR_CLOUD_ENV_ENV]: "GH_TOKEN,CURSOR_SECRET,bad-name, NODE_ENV ,GH_TOKEN",
				[CURSOR_CLOUD_ENV_FROM_FILES_ENV]: "1",
				[CURSOR_CLOUD_ENV_TYPE_ENV]: " pool ",
				[CURSOR_CLOUD_ENV_NAME_ENV]: " large-linux ",
				[CURSOR_CLOUD_ACK_ENV]: "1",
			},
		}).cloud;

		expect(resolved.repo).toMatchObject({ value: "https://github.com/acme/repo", source: "environment" });
		expect(resolved.branch).toMatchObject({ value: "main", source: "environment" });
		expect(resolved.allowLocalState).toMatchObject({ value: true, source: "environment" });
		expect(resolved.autoCreatePR).toMatchObject({ value: true, source: "environment" });
		expect(resolved.skipReviewerRequest).toMatchObject({ value: true, source: "environment" });
		expect(resolved.envNames).toMatchObject({ value: ["GH_TOKEN", "NODE_ENV"], source: "environment" });
		expect(resolved.envFromFiles).toMatchObject({ value: true, source: "environment" });
		expect(resolved.environment).toMatchObject({ value: { type: "pool", name: "large-linux" }, source: "environment" });
		expect(resolved.acknowledged).toMatchObject({ value: true, source: "environment" });
	});

	it("resolves cloud environment atomically from one source", () => {
		const resolved = resolveCursorSdkConfig({
			env: { [CURSOR_CLOUD_ENV_NAME_ENV]: "gpu-pool" },
			user: { cloud: { environment: { type: "pool" } } },
		}).cloud;

		expect(resolved.environment).toMatchObject({ value: { name: "gpu-pool" }, source: "environment" });
	});

	it("preserves invalid explicit cloud environment types for preflight", () => {
		const resolved = resolveCursorSdkConfig({
			env: { [CURSOR_CLOUD_ENV_TYPE_ENV]: " poll " },
		}).cloud;

		expect(resolved.environment).toMatchObject({ value: { type: "poll" }, source: "environment" });
	});

	it("preserves invalid cloud environment type across unrelated save and reload", () => {
		mkdirSync(agentDir, { recursive: true });
		const path = getCursorSdkUserConfigPath(agentDir);
		writeFileSync(path, `${JSON.stringify({ cloud: { environment: { type: "poll" } } }, null, 2)}\n`);

		updateCursorSdkConfig(path, (current) => mergeCursorSdkConfigForUpdate(current, { runtime: "cloud" }));

		const persisted: unknown = JSON.parse(readFileSync(path, "utf8"));
		expect(getField(getField(persisted, "cloud"), "environment")).toEqual({ type: "poll" });
		expect(loadCursorSdkUserConfig(path).cloud?.environment).toEqual({ type: "poll" });
	});

	it("merges nested cursor sdk config", () => {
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

	it.each([
		["disabled", false],
		["enabled", true],
		["false", false],
		["true", true],
	] as const)("parses PI_CURSOR_LOCAL_RESUME=%s as %s", (raw, expected) => {
		expect(resolveCursorSdkConfig({ env: { [CURSOR_LOCAL_RESUME_ENV]: raw } }).local.resume).toMatchObject({
			value: expected,
			source: "environment",
		});
	});

	it("ignores session for local fields but honors it for cloud fields (per-field source order)", () => {
		const local = resolveCursorSdkConfig({
			session: { local: { autoReview: true, resume: false } },
		}).local;
		expect(local.autoReview).toMatchObject({ value: false, source: "builtin" });
		expect(local.resume).toMatchObject({ value: true, source: "builtin" });

		const cloud = resolveCursorSdkConfig({
			session: { cloud: { repo: "session-repo" } },
		}).cloud;
		expect(cloud.repo).toMatchObject({ value: "session-repo", source: "session" });
	});

	it("lets a project request sandboxing but never opt out for the user", () => {
		const project = { local: { sandboxOptions: { enabled: false } } };
		const user = { local: { sandbox: true } };
		expect(resolveCursorSdkConfig({ env: {}, project }).local.sandboxEnabled).toMatchObject({
			value: undefined,
			source: "builtin",
		});
		expect(resolveCursorSdkConfig({ env: {}, project, user }).local.sandboxEnabled).toMatchObject({
			value: true,
			source: "user",
		});
		expect(resolveCursorSdkConfig({ env: {}, project: user, user: project }).local.sandboxEnabled).toMatchObject({
			value: true,
			source: "project",
		});
		expect(resolveCursorSdkConfig({ env: {}, user: project }).local.sandboxEnabled).toMatchObject({
			value: false,
			source: "user",
		});
	});

	it("resolves local safety controls by CLI, env, project, user, built-in order", () => {
		const user = { local: { autoReview: true, sandboxOptions: { enabled: true }, force: true, resume: true } };
		const project = { local: { autoReview: false, sandbox: false, force: true, resume: false } };

		expect(resolveCursorSdkConfig().local.autoReview).toMatchObject({ value: false, source: "builtin" });
		expect(resolveCursorSdkConfig().local.force).toMatchObject({ value: false, source: "builtin" });
		expect(resolveCursorSdkConfig().local.resume).toMatchObject({ value: true, source: "builtin" });
		expect(resolveCursorSdkConfig({ user }).local.sandboxEnabled).toMatchObject({ value: true, source: "user" });
		expect(resolveCursorSdkConfig({ env: {}, user, project }).local.sandboxEnabled).toMatchObject({
			value: true,
			source: "user",
		});
		expect(resolveCursorSdkConfig({ user, project }).local.autoReview).toMatchObject({
			value: false,
			source: "project",
		});
		expect(resolveCursorSdkConfig({ user, project }).local.force).toMatchObject({ value: false, source: "builtin" });
		expect(resolveCursorSdkConfig({ user, project }).local.resume).toMatchObject({ value: false, source: "project" });
		expect(
			resolveCursorSdkConfig({
				env: {
					[CURSOR_AUTO_REVIEW_ENV]: "1",
					[CURSOR_SANDBOX_ENV]: "true",
					[CURSOR_LOCAL_FORCE_ENV]: "1",
					[CURSOR_LOCAL_RESUME_ENV]: "1",
				},
				user,
				project,
			}).local,
		).toMatchObject({
			autoReview: { value: true, source: "environment" },
			sandboxEnabled: { value: true, source: "environment" },
			force: { value: true, source: "environment" },
			resume: { value: true, source: "environment" },
		});
		expect(
			resolveCursorSdkConfig({
				cli: { local: { autoReview: false, sandboxOptions: { enabled: false }, force: false, resume: false } },
				env: {
					[CURSOR_AUTO_REVIEW_ENV]: "1",
					[CURSOR_SANDBOX_ENV]: "1",
					[CURSOR_LOCAL_FORCE_ENV]: "1",
					[CURSOR_LOCAL_RESUME_ENV]: "1",
				},
				user,
				project,
			}).local,
		).toMatchObject({
			autoReview: { value: false, source: "cli" },
			sandboxEnabled: { value: false, source: "cli" },
			force: { value: false, source: "cli" },
			resume: { value: false, source: "cli" },
		});
	});
});
