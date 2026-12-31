import { describe, expect, it } from "vitest";
import {
	CURSOR_AUTO_REVIEW_ENV,
	CURSOR_CLOUD_ACK_ENV,
	CURSOR_CLOUD_ALLOW_LOCAL_STATE_ENV,
	CURSOR_CLOUD_AUTO_CREATE_PR_ENV,
	CURSOR_CLOUD_BRANCH_ENV,
	CURSOR_CLOUD_CONTEXT_ENV,
	CURSOR_CLOUD_DIRECT_PUSH_ENV,
	CURSOR_CLOUD_ENV_ENV,
	CURSOR_CLOUD_ENV_FROM_FILES_ENV,
	CURSOR_CLOUD_ENV_NAME_ENV,
	CURSOR_CLOUD_ENV_TYPE_ENV,
	CURSOR_CLOUD_REPO_ENV,
	CURSOR_CLOUD_SKIP_REVIEWER_REQUEST_ENV,
	CURSOR_HTTP1_ENV,
	CURSOR_LOCAL_FORCE_ENV,
	CURSOR_LOCAL_RESUME_ENV,
	CURSOR_RUNTIME_ENV,
	CURSOR_SANDBOX_ENV,
	CURSOR_STATE_ROOT_ENV,
	parseCursorSdkConfig,
	resolveCursorFastDefault,
	resolveCursorSdkConfig,
} from "../src/cursor-config.js";
import { required } from "./helpers/required.js";

describe("Cursor SDK config parsing and resolution", () => {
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

	it("replaces user subagents only with a usable trusted project set and ignores other layers", () => {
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
	});

	it("resolves runtime by CLI, env, session, trusted project, user, built-in order", () => {
		const user = { runtime: "cloud" as const };
		const project = { runtime: "local" as const };

		expect(resolveCursorSdkConfig().runtime).toMatchObject({ value: "local", source: "builtin" });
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
		expect(resolveCursorSdkConfig({ session: { runtime: "cloud" }, project }).runtime).toMatchObject({
			value: "cloud",
			source: "session",
		});
		expect(
			resolveCursorSdkConfig({ env: { [CURSOR_RUNTIME_ENV]: "local" }, session: { runtime: "cloud" } }).runtime,
		).toMatchObject({ value: "local", source: "environment" });
		expect(
			resolveCursorSdkConfig({
				cli: { runtime: "local" },
				env: { [CURSOR_RUNTIME_ENV]: "cloud" },
				session: { runtime: "cloud" },
				user,
				project,
			}).runtime,
		).toMatchObject({ value: "local", source: "cli", trustLevel: "one-shot" });
	});

	it("resolves HTTP/1.1 as session, env, user, then built-in default while ignoring project", () => {
		const user = { local: { useHttp1ForAgent: true } };
		const project = { local: { useHttp1ForAgent: false } };

		expect(resolveCursorSdkConfig({ env: {}, project }).local.useHttp1ForAgent).toMatchObject({
			value: false,
			source: "builtin",
		});
		expect(resolveCursorSdkConfig({ env: {}, user }).local.useHttp1ForAgent).toMatchObject({
			value: true,
			source: "user",
		});
		expect(
			resolveCursorSdkConfig({ env: { [CURSOR_HTTP1_ENV]: "false" }, user, project }).local.useHttp1ForAgent,
		).toMatchObject({ value: false, source: "environment" });
		expect(
			resolveCursorSdkConfig({
				env: { [CURSOR_HTTP1_ENV]: "false" },
				session: { local: { useHttp1ForAgent: true } },
				user,
			}).local.useHttp1ForAgent,
		).toMatchObject({ value: true, source: "session" });
	});

	it("selects persistent storeRoot only from environment or user and falls back on blank env", () => {
		const ignored = { local: { storeRoot: "/ignored/store" } };
		const layers = { env: {}, cli: ignored, project: ignored, session: ignored, builtIn: ignored };
		const user = { local: { storeRoot: "/user/store" } };

		expect(resolveCursorSdkConfig(layers).local.storeRoot).toMatchObject({ value: undefined, source: "builtin" });
		expect(resolveCursorSdkConfig({ ...layers, user }).local.storeRoot).toMatchObject({
			value: "/user/store",
			source: "user",
		});
		expect(
			resolveCursorSdkConfig({ ...layers, user, env: { [CURSOR_STATE_ROOT_ENV]: "  " } }).local.storeRoot,
		).toMatchObject({ value: "/user/store", source: "user" });
		expect(
			resolveCursorSdkConfig({ ...layers, user, env: { [CURSOR_STATE_ROOT_ENV]: "relative/invalid" } }).local.storeRoot,
		).toMatchObject({ value: "relative/invalid", source: "environment" });
	});

	it.each([
		[
			"CLI runtime",
			{ cli: { runtime: "remote" }, env: { [CURSOR_RUNTIME_ENV]: "cloud" } },
			'Invalid --cursor-runtime "remote". Use "local" or "cloud".',
		],
		[
			"CLI cloud context",
			{ cli: { cloud: { contextHandoff: "reuse" } }, user: { cloud: { contextHandoff: "bootstrap" } } },
			'Invalid --cursor-cloud-context "reuse". Use "never", "fresh", or "bootstrap".',
		],
		[
			"env runtime",
			{ env: { [CURSOR_RUNTIME_ENV]: "remote" }, user: { runtime: "cloud" } },
			'Invalid PI_CURSOR_RUNTIME "remote". Use "local" or "cloud".',
		],
		[
			"env cloud context",
			{
				env: { [CURSOR_CLOUD_CONTEXT_ENV]: "reuse" },
				user: { runtime: "cloud", cloud: { contextHandoff: "bootstrap" } },
			},
			'Invalid PI_CURSOR_CLOUD_CONTEXT "reuse". Use "never", "fresh", or "bootstrap".',
		],
	] as const)("rejects invalid explicit %s overrides before lower layers", (_label, input, expectedError) => {
		expect(() => resolveCursorSdkConfig(input)).toThrow(expectedError);
	});

	it("rejects a nonempty cloud env request when every name is malformed or forbidden", () => {
		expect(() =>
			resolveCursorSdkConfig({
				env: { [CURSOR_CLOUD_ENV_ENV]: "bad-name,CURSOR_SECRET,9INVALID" },
			}),
		).toThrow("Invalid PI_CURSOR_CLOUD_ENV: no valid environment variable names were requested.");
	});

	it("preserves fast precedence across CLI, model alias, session, user, and built-in defaults", () => {
		const cases = [
			[
				{ cliForceFast: true, aliasOverride: false, sessionValue: false, userValue: false, modelDefault: false },
				{ value: true, source: "cli" },
			],
			[
				{ aliasOverride: false, sessionValue: true, userValue: true, modelDefault: true },
				{ value: false, source: "model-alias" },
			],
			[
				{ sessionValue: false, userValue: true, modelDefault: true },
				{ value: false, source: "session" },
			],
			[
				{ userValue: false, modelDefault: true },
				{ value: false, source: "user" },
			],
			[{ modelDefault: true }, { value: true, source: "builtin" }],
		] as const;

		for (const [input, expected] of cases) {
			expect(resolveCursorFastDefault(input)).toMatchObject(expected);
		}
	});

	it("ignores all project cloud override and safety keys", () => {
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

		expect(resolved).toMatchObject({
			repo: { value: undefined, source: "builtin" },
			branch: { value: undefined, source: "builtin" },
			contextHandoff: { value: "fresh", source: "builtin" },
			directPush: { value: false, source: "builtin" },
			autoCreatePR: { value: false, source: "builtin" },
			skipReviewerRequest: { value: false, source: "builtin" },
			allowLocalState: { value: false, source: "builtin" },
			envNames: { value: [], source: "builtin" },
			envFromFiles: { value: false, source: "builtin" },
			environment: { value: undefined, source: "builtin" },
			acknowledged: { value: false, source: "builtin" },
		});
	});

	it("caps project cloud runtime with user local denial unless CLI overrides", () => {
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

	it("applies user safety caps over env allows while keeping env above project and CLI above user", () => {
		const envOverProject = resolveCursorSdkConfig({
			env: { [CURSOR_CLOUD_DIRECT_PUSH_ENV]: "true" },
			project: { cloud: { directPush: false } },
		}).cloud.directPush;
		expect(envOverProject).toMatchObject({ value: true, source: "environment", trustLevel: "environment" });
		expect(envOverProject).not.toHaveProperty("cappedBy");

		const userCapOverEnv = resolveCursorSdkConfig({
			env: { [CURSOR_CLOUD_DIRECT_PUSH_ENV]: "true" },
			user: { cloud: { directPush: false } },
		}).cloud.directPush;
		expect(userCapOverEnv).toMatchObject({ value: false, source: "user", trustLevel: "user" });
		expect(userCapOverEnv.cappedBy).toMatchObject({ source: "user", cappedSource: "environment", cappedValue: true });

		const cliOverUser = resolveCursorSdkConfig({
			cli: { cloud: { contextHandoff: "bootstrap", directPush: true, allowLocalState: true, envFromFiles: true } },
			env: { [CURSOR_CLOUD_CONTEXT_ENV]: "fresh" },
			user: { cloud: { contextHandoff: "never", directPush: false, allowLocalState: false, envFromFiles: false } },
		}).cloud;
		expect(cliOverUser.contextHandoff).toMatchObject({ value: "bootstrap", source: "cli" });
		expect(cliOverUser.contextHandoff).not.toHaveProperty("cappedBy");
		expect(cliOverUser.directPush).toMatchObject({ value: true, source: "cli" });
		expect(cliOverUser.directPush).not.toHaveProperty("cappedBy");
		expect(cliOverUser.allowLocalState).toMatchObject({ value: true, source: "cli" });
		expect(cliOverUser.allowLocalState).not.toHaveProperty("cappedBy");
		expect(cliOverUser.envFromFiles).toMatchObject({ value: true, source: "cli" });
		expect(cliOverUser.envFromFiles).not.toHaveProperty("cappedBy");
	});

	it.each([
		["autoCreatePR", CURSOR_CLOUD_AUTO_CREATE_PR_ENV],
		["skipReviewerRequest", CURSOR_CLOUD_SKIP_REVIEWER_REQUEST_ENV],
	] as const)("resolves %s through CLI, environment, session, user, and user safety cap", (control, envName) => {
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
			resolveCursorSdkConfig({ env: { [envName]: "1" }, session: { cloud: { [control]: true } } }).cloud[control],
		).toMatchObject({ value: true, source: "environment" });

		const denied = resolveCursorSdkConfig({ env: { [envName]: "1" }, user: { cloud: { [control]: false } } }).cloud[
			control
		];
		expect(denied).toMatchObject({ value: false, source: "user" });
		expect(denied.cappedBy).toMatchObject({ cappedSource: "environment", cappedValue: true });

		const cliOverride = resolveCursorSdkConfig({
			env: {},
			cli: { cloud: { [control]: true } },
			user: { cloud: { [control]: false } },
		}).cloud[control];
		expect(cliOverride).toMatchObject({ value: true, source: "cli" });
		expect(cliOverride).not.toHaveProperty("cappedBy");
	});

	it("filters env cloud envNames through the user allowlist unless CLI explicitly overrides", () => {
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

	it("resolves cloud scaffold keys from env without forwarding forbidden or malformed names", () => {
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

		expect(resolved).toMatchObject({
			repo: { value: "https://github.com/acme/repo", source: "environment" },
			branch: { value: "main", source: "environment" },
			allowLocalState: { value: true, source: "environment" },
			autoCreatePR: { value: true, source: "environment" },
			skipReviewerRequest: { value: true, source: "environment" },
			envNames: { value: ["GH_TOKEN", "NODE_ENV"], source: "environment" },
			envFromFiles: { value: true, source: "environment" },
			environment: { value: { type: "pool", name: "large-linux" }, source: "environment" },
			acknowledged: { value: true, source: "environment" },
		});
	});

	it("resolves cloud environment atomically from one source and preserves invalid explicit types", () => {
		expect(
			resolveCursorSdkConfig({
				env: { [CURSOR_CLOUD_ENV_NAME_ENV]: "gpu-pool" },
				user: { cloud: { environment: { type: "pool" } } },
			}).cloud.environment,
		).toMatchObject({ value: { name: "gpu-pool" }, source: "environment" });

		expect(
			resolveCursorSdkConfig({
				env: { [CURSOR_CLOUD_ENV_TYPE_ENV]: " poll " },
			}).cloud.environment,
		).toMatchObject({ value: { type: "poll" }, source: "environment" });
	});

	it("ignores session for local fields while honoring it for cloud fields", () => {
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
		const disabled = { local: { sandboxOptions: { enabled: false } } };
		const enabled = { local: { sandbox: true } };

		expect(resolveCursorSdkConfig({ env: {}, project: disabled }).local.sandboxEnabled).toMatchObject({
			value: undefined,
			source: "builtin",
		});
		expect(resolveCursorSdkConfig({ env: {}, project: disabled, user: enabled }).local.sandboxEnabled).toMatchObject({
			value: true,
			source: "user",
		});
		expect(resolveCursorSdkConfig({ env: {}, project: enabled, user: disabled }).local.sandboxEnabled).toMatchObject({
			value: true,
			source: "project",
		});
		expect(resolveCursorSdkConfig({ env: {}, user: disabled }).local.sandboxEnabled).toMatchObject({
			value: false,
			source: "user",
		});
	});

	it("resolves local safety controls by CLI, env, project, user, built-in order and parses resume env aliases", () => {
		const user = { local: { autoReview: true, sandboxOptions: { enabled: true }, force: true, resume: true } };
		const project = { local: { autoReview: false, sandbox: false, force: true, resume: false } };

		expect(resolveCursorSdkConfig().local).toMatchObject({
			autoReview: { value: false, source: "builtin" },
			force: { value: false, source: "builtin" },
			resume: { value: true, source: "builtin" },
		});
		expect(resolveCursorSdkConfig({ env: {}, user, project }).local).toMatchObject({
			autoReview: { value: false, source: "project" },
			sandboxEnabled: { value: true, source: "user" },
			force: { value: false, source: "builtin" },
			resume: { value: false, source: "project" },
		});
		expect(
			resolveCursorSdkConfig({
				env: {
					[CURSOR_AUTO_REVIEW_ENV]: "1",
					[CURSOR_SANDBOX_ENV]: "true",
					[CURSOR_LOCAL_FORCE_ENV]: "1",
					[CURSOR_LOCAL_RESUME_ENV]: "enabled",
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
		expect(resolveCursorSdkConfig({ env: { [CURSOR_LOCAL_RESUME_ENV]: "disabled" } }).local.resume).toMatchObject({
			value: false,
			source: "environment",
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
