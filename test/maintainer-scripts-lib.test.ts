import { delimiter, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseJsonLines } from "../scripts/lib/cursor-child-process.mjs";
import {
	apiKeySecretsFromProcess,
	commonBooleanFlag,
	commonProbeFlags,
	commonRepeatStringFlag,
	defaultApiKeyFromEnv,
	defaultSettingSourcesFromEnv,
	parseArgv,
	readArgvApiKey,
	requireApiKey,
} from "../scripts/lib/cursor-cli-args.mjs";
import { createScriptFail } from "../scripts/lib/cursor-script-fail.mjs";
import { buildCursorSmokeEnv, buildCursorSmokeEnvPlan, sealedNodePath } from "../scripts/lib/cursor-smoke-env.mjs";
import { CURSOR_SDK_EVENT_DEBUG_ENV_NAMES } from "../shared/cursor-sdk-event-debug-env.mjs";
import { serializeCursorSettingSources } from "../shared/cursor-setting-sources.mjs";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("maintainer scripts shared lib", () => {
	it("builds sealed smoke env without leaking debug or setting-source state", () => {
		expect(sealedNodePath("/opt/node/bin/node", `/tmp/bin${delimiter}/usr/bin`)).toBe(
			`/opt/node/bin${delimiter}/tmp/bin${delimiter}/usr/bin`,
		);
		expect(sealedNodePath("/opt/node/bin/node", "")).toBe("/opt/node/bin");

		const env = buildCursorSmokeEnv({
			baseEnv: {
				PATH: "/tmp/fake:/usr/bin",
				PI_CURSOR_SETTING_SOURCES: "all",
				PI_CURSOR_SDK_EVENT_DEBUG: "1",
				PI_CURSOR_SDK_EVENT_DEBUG_DIR: "/tmp/stale",
			},
			nodePath: "/opt/node/bin/node",
			settingSources: "none",
			nativeToolDisplay: true,
			registerNativeTools: true,
			bridge: false,
			exposeBuiltinTools: false,
		});
		expect(env["PATH"]).toBe(`/opt/node/bin${delimiter}/tmp/fake:/usr/bin`);
		expect(env["PI_CURSOR_SETTING_SOURCES"]).toBe("none");
		expect(env["PI_CURSOR_NATIVE_TOOL_DISPLAY"]).toBe("1");
		expect(env["PI_CURSOR_REGISTER_NATIVE_TOOLS"]).toBe("1");
		expect(env["PI_CURSOR_PI_TOOL_BRIDGE"]).toBe("0");
		expect(env["PI_CURSOR_EXPOSE_BUILTIN_TOOLS"]).toBe("0");
		expect(env["PI_CURSOR_SDK_EVENT_DEBUG"]).toBeUndefined();
		expect(env["PI_CURSOR_SDK_EVENT_DEBUG_DIR"]).toBeUndefined();
		expect(() => {
			Reflect.apply(Array.prototype.push, CURSOR_SDK_EVENT_DEBUG_ENV_NAMES, ["MUTATED"]);
		}).toThrow(TypeError);

		const defaultSettingsEnv = buildCursorSmokeEnv({
			baseEnv: { PATH: "/usr/bin", PI_CURSOR_SETTING_SOURCES: "none" },
			nodePath: "/opt/node/bin/node",
			settingSources: null,
		});
		expect(defaultSettingsEnv["PI_CURSOR_SETTING_SOURCES"]).toBeUndefined();

		const plan = buildCursorSmokeEnvPlan({
			baseEnv: { PATH: "/bin", PI_CURSOR_NATIVE_TOOL_DISPLAY: "0", PI_CURSOR_PI_TOOL_BRIDGE: "1", TERM: "bad" },
			nodePath: "/opt/node/bin/node",
		});
		expect(plan.envEntries).toEqual([]);
		expect(plan.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"]).toBe("0");
	});

	it("serializes setting sources for child env forwarding", () => {
		expect(serializeCursorSettingSources(["all"])).toBe("all");
		expect(serializeCursorSettingSources(["project", "user"])).toBe("project,user");
		expect(serializeCursorSettingSources(undefined)).toBe("none");
		expect(serializeCursorSettingSources([])).toBe("none");
	});

	it("reads api keys from argv and process env for failure scrubbing", () => {
		expect(readArgvApiKey(["--api-key", " argv-key "])).toBe("argv-key");
		expect(readArgvApiKey(["--api-key=inline-key"])).toBe("inline-key");
		expect(readArgvApiKey(["--model", "composer-2.5"])).toBeUndefined();
		expect(apiKeySecretsFromProcess(["--api-key", "argv-key"], { CURSOR_API_KEY: "env-key" })).toEqual([
			"env-key",
			"argv-key",
		]);
	});

	it("parses common probe flags, rejects malformed args, and enforces api key requirements", () => {
		expect(defaultSettingSourcesFromEnv({ PI_CURSOR_SETTING_SOURCES: "none" })).toBeUndefined();
		const fail = vi.fn<(message: string) => never>((message: string) => {
			throw new Error(message);
		});
		const args = parseArgv(
			["--cwd", "/tmp/work", "--model", "composer-2.5", "--prompt", "hi", "--setting-sources", "none"],
			{
				defaults: {
					cwd: process.cwd(),
					model: "default",
					prompt: undefined,
					settingSources: defaultSettingSourcesFromEnv({ PI_CURSOR_SETTING_SOURCES: "all" }),
					apiKey: defaultApiKeyFromEnv({ CURSOR_API_KEY: "from-env" }),
				},
				flags: {
					cwd: commonProbeFlags.cwd,
					model: commonProbeFlags.model,
					prompt: commonProbeFlags.prompt,
					apiKey: commonProbeFlags.apiKey,
					settingSources: commonProbeFlags.settingSources,
				},
				fail,
			},
		);
		expect(args).toMatchObject({
			cwd: resolve("/tmp/work"),
			model: "composer-2.5",
			prompt: "hi",
			settingSources: undefined,
			apiKey: "from-env",
		});

		const leftoverPatterns: string[] = [];
		const flagArgs = parseArgv(
			["--self-test", "--leftover-pattern", "one", "--leftover-pattern=two", "--prompt", "--starts-with-dash"],
			{
				defaults: { selfTest: false, leftoverPatterns, prompt: "" },
				flags: {
					selfTest: commonBooleanFlag("--self-test"),
					leftoverPatterns: commonRepeatStringFlag("--leftover-pattern"),
					prompt: { names: ["--prompt"], allowDashValue: true },
				},
				fail,
			},
		);
		expect(flagArgs).toMatchObject({ selfTest: true, leftoverPatterns: ["one", "two"], prompt: "--starts-with-dash" });

		expect(() =>
			parseArgv(["--self-test=true"], {
				defaults: { selfTest: false },
				flags: { selfTest: commonBooleanFlag("--self-test") },
				fail,
			}),
		).toThrow(/--self-test does not accept a value/);

		expect(() =>
			parseArgv(["--model", "--model=bad"], {
				defaults: { model: "default" },
				flags: { model: commonProbeFlags.model },
				fail,
			}),
		).toThrow(/--model requires a value/);

		expect(requireApiKey({ apiKey: "key" }, {}, fail)).toBe("key");
		expect(() => requireApiKey({}, {}, fail)).toThrow(/Cursor API key is required/);
	});

	it("parses JSONL stdout while ignoring blank and partial lines", () => {
		expect(parseJsonLines('{"type":"a"}\n\n{partial\n{"type":"b"}\n')).toEqual([{ type: "a" }, { type: "b" }]);
	});

	it("createScriptFail scrubs generic secrets before applying explicit secrets", () => {
		const exitSentinel = new Error("mock-exit");
		const exit = vi.spyOn(process, "exit").mockImplementation(() => {
			throw exitSentinel;
		});
		const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const firstSecret = "super-secret-cursor-key-12345";
		const secondSecret = "another-secret-token-67890";
		const fail = createScriptFail("test-script");

		expect(() =>
			fail(
				`failed with Bearer generic-token apiKey=raw-key http://127.0.0.1:4242/cursor-pi-tool-bridge/abc/mcp ${firstSecret} and ${secondSecret}`,
				[firstSecret, secondSecret],
			),
		).toThrow(exitSentinel);
		expect(exit).toHaveBeenCalledWith(1);
		const output = stderr.mock.calls.join("");
		expect(output).toContain("Bearer [redacted]");
		expect(output).toContain("apiKey=[redacted]");
		expect(output).toContain("[redacted-bridge-endpoint]");
		expect(output).not.toContain(firstSecret);
		expect(output).not.toContain(secondSecret);
	});
});
