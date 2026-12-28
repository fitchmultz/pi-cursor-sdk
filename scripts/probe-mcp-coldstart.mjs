#!/usr/bin/env node
/** @import { Agent as CursorAgent, SDKAgent, SettingSource } from "@cursor/sdk" */
/**
 * Maintainer probe: measure Cursor SDK cold-start timing with/without ambient MCP settings
 * and with the pi-cursor-sdk MCP connect timeout override installed.
 */
import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
	installCursorMcpToolTimeoutOverride,
	restoreCursorMcpToolTimeoutOverride,
} from "../src/cursor-mcp-timeout-override.ts";
import { apiKeySecretsFromProcess, defaultApiKeyFromEnv, parseArgv } from "./lib/cursor-cli-args.mjs";
import { scrubSensitiveText } from "../shared/cursor-sensitive-text.mjs";
import { createScriptFail } from "./lib/cursor-script-fail.mjs";
import { installCursorSdkOutputFilter, suppressCursorSdkOutput } from "./lib/cursor-sdk-output-filter.mjs";

/**
 * @typedef {{
 *   label: string;
 *   settingSources: SettingSource[] | undefined;
 *   installConnectOverride?: boolean;
 * }} ProbeScenario
 */

/**
 * @typedef {{
 *   apiKey?: string | undefined;
 *   scenario?: string | undefined;
 * }} ProbeArgsDefaults
 */

const SCRIPT_PATH = fileURLToPath(import.meta.url);

/** @type {readonly ProbeScenario[]} */
const SCENARIOS = [
	{ label: "with-all-settings", settingSources: ["all"] },
	{ label: "with-all-settings+connect-override", settingSources: ["all"], installConnectOverride: true },
	{ label: "no-setting-sources", settingSources: undefined },
];

function printHelp() {
	console.log(`Measure Cursor SDK first-send MCP cold-start timing.

Usage:
  CURSOR_API_KEY=... npm run debug:mcp-coldstart
  node scripts/probe-mcp-coldstart.mjs [options]

Options:
  --api-key <key>     Cursor API key. Prefer CURSOR_API_KEY to avoid shell history.
  --scenario <label>  Run one scenario in this process. Used by the orchestrator.
  -h, --help          Show this help without importing or calling the Cursor SDK.

Stdout:
  Emits one JSON object per scenario. Human status lines go to stderr.

Scenarios:
  with-all-settings                   Cursor settingSources=["all"]
  with-all-settings+connect-override  Same, with pi-cursor-sdk timeout override installed
  no-setting-sources                  No explicit settingSources

Safety:
  - --help never performs live Cursor calls.
  - Each default scenario runs in a fresh child process before its first Cursor SDK import.
  - SDK startup noise is suppressed.
  - Error messages are scrubbed for API keys, bearer tokens, cookies, and bridge endpoints.`);
}

const exitWithFailure = createScriptFail("probe-mcp-coldstart");

/**
 * @param {string} message
 * @param {string | readonly (string | undefined)[]} [secrets]
 * @returns {never}
 */
function fail(message, secrets) {
	/** @type {string[]} */
	const secretList = [];
	if (typeof secrets === "string") {
		if (secrets !== "") {
			secretList.push(secrets);
		}
	} else if (Array.isArray(secrets)) {
		for (const entry of secrets) {
			if (typeof entry === "string" && entry !== "") {
				secretList.push(entry);
			}
		}
	}
	return exitWithFailure(message, secretList);
}

/**
 * @param {string} label
 * @returns {ProbeScenario | undefined}
 */
function findScenario(label) {
	return SCENARIOS.find((scenario) => scenario.label === label);
}

/**
 * @param {readonly string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {ProbeArgsDefaults & { help: boolean }}
 */
function parseArgs(argv, env = process.env) {
	/** @type {ProbeArgsDefaults} */
	const defaults = {};
	const apiKey = defaultApiKeyFromEnv(env);
	if (apiKey !== undefined) {
		defaults.apiKey = apiKey;
	}
	const args = parseArgv(argv, {
		defaults,
		flags: {
			apiKey: { names: ["--api-key"], assign: (/** @type {string} */ value) => value.trim() },
			scenario: { names: ["--scenario"], assign: (/** @type {string} */ value) => value.trim() },
		},
		fail: (message) => fail(message, defaultApiKeyFromEnv(env)),
	});
	if (args.scenario !== undefined && args.scenario !== "" && !findScenario(args.scenario)) {
		fail(`unknown scenario: ${args.scenario}`, args.apiKey);
	}
	return args;
}

/**
 * @param {typeof CursorAgent} Agent
 * @param {string} apiKey
 * @param {string} label
 * @param {{ settingSources?: SettingSource[] | undefined; installConnectOverride?: boolean }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function probe(Agent, apiKey, label, { settingSources, installConnectOverride = false } = {}) {
	/** @type {SDKAgent | undefined} */
	let agent;
	try {
		/** @type {{ name: string; ms: number }[]} */
		const marks = [];
		const t0 = performance.now();
		/**
		 * @param {string} name
		 * @returns {void}
		 */
		const mark = (name) => {
			marks.push({ name, ms: Math.round(performance.now() - t0) });
		};

		mark("start");
		agent = await suppressCursorSdkOutput(() =>
			Agent.create({
				apiKey,
				model: { id: "composer-2.5" },
				local: settingSources !== undefined ? { cwd: process.cwd(), settingSources } : { cwd: process.cwd() },
			}),
		);
		const activeAgent = agent;
		mark("agent.create");

		/** @type {number | undefined} */
		let firstDeltaMs;
		const run = await suppressCursorSdkOutput(() =>
			activeAgent.send("Reply with exactly: pong", {
				onDelta: ({ update }) => {
					if (firstDeltaMs === undefined && update.type === "text-delta") {
						firstDeltaMs = Math.round(performance.now() - t0);
						mark("first-delta");
					}
				},
			}),
		);
		mark("agent.send-returned");

		const result = await suppressCursorSdkOutput(() => run.wait());
		mark("run.wait");

		await suppressCursorSdkOutput(() => activeAgent[Symbol.asyncDispose]());
		agent = undefined;
		mark("dispose");

		const sendReturnedMs = marks.find((entry) => entry.name === "agent.send-returned")?.ms;
		const mcpBlockingMs =
			firstDeltaMs !== undefined && sendReturnedMs !== undefined ? firstDeltaMs - sendReturnedMs : undefined;

		return {
			label,
			settingSources: settingSources ?? null,
			installConnectOverride,
			marks,
			firstDeltaMs,
			mcpBlockingMs,
			status: result.status,
			text: typeof result.result === "string" ? result.result.slice(0, 120) : null,
		};
	} finally {
		if (agent !== undefined) {
			const remainingAgent = agent;
			await suppressCursorSdkOutput(() => remainingAgent[Symbol.asyncDispose]()).catch(() => undefined);
		}
	}
}

/**
 * @param {string} apiKey
 * @param {ProbeScenario} scenario
 * @returns {Promise<void>}
 */
async function runScenarioInThisProcess(apiKey, scenario) {
	const restoreOutputFilter = installCursorSdkOutputFilter();
	try {
		if (scenario.installConnectOverride === true) {
			const state = installCursorMcpToolTimeoutOverride();
			console.error(
				`probe-mcp-coldstart: installed connect override (${state.connectTimeoutMs}ms initialize/listTools, ${state.timeoutMs}ms callTool)`,
			);
		}
		const { Agent } = await suppressCursorSdkOutput(() => import("@cursor/sdk"));
		console.log(JSON.stringify(await probe(Agent, apiKey, scenario.label, scenario)));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.log(
			JSON.stringify({
				label: scenario.label,
				error: scrubSensitiveText(message, apiKey),
			}),
		);
	} finally {
		restoreCursorMcpToolTimeoutOverride();
		restoreOutputFilter();
	}
}

/**
 * @param {string} apiKey
 * @param {ProbeScenario} scenario
 * @returns {Promise<void>}
 */
function runScenarioChild(apiKey, scenario) {
	return new Promise((resolve) => {
		const child = spawn(process.execPath, [SCRIPT_PATH, "--scenario", scenario.label], {
			cwd: process.cwd(),
			env: { ...process.env, CURSOR_API_KEY: apiKey },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";

		child.stdout.on("data", (/** @type {Buffer | string} */ chunk) => {
			stdout += String(chunk);
		});
		child.stderr.on("data", (/** @type {Buffer | string} */ chunk) => {
			stderr += String(chunk);
		});
		child.on("error", (error) => {
			stderr += error.message;
		});
		child.on("close", (code) => {
			const scrubbedStderr = scrubSensitiveText(stderr, apiKey);
			if (scrubbedStderr !== "") {
				process.stderr.write(scrubbedStderr.endsWith("\n") ? scrubbedStderr : `${scrubbedStderr}\n`);
			}
			if (code === 0 && stdout.trim() !== "") {
				process.stdout.write(stdout.endsWith("\n") ? stdout : `${stdout}\n`);
				resolve();
				return;
			}
			const trimmedStderr = scrubbedStderr.trim();
			const error = trimmedStderr !== "" ? trimmedStderr : `child process exited with code ${code ?? "unknown"}`;
			console.log(JSON.stringify({ label: scenario.label, error }));
			resolve();
		});
	});
}

/**
 * @param {readonly string[]} [argv]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<void>}
 */
async function main(argv = process.argv.slice(2), env = process.env) {
	const args = parseArgs(argv, env);
	if (args.help) {
		printHelp();
		return;
	}
	const apiKey = args.apiKey;
	if (apiKey === undefined || apiKey === "") {
		fail("CURSOR_API_KEY is required. Set CURSOR_API_KEY or pass --api-key.");
	}

	const scenario = args.scenario !== undefined && args.scenario !== "" ? findScenario(args.scenario) : undefined;
	if (scenario !== undefined) {
		await runScenarioInThisProcess(apiKey, scenario);
		return;
	}

	for (const scenarioToRun of SCENARIOS) {
		await runScenarioChild(apiKey, scenarioToRun);
	}
}

if (import.meta.main) {
	main().catch((/** @type {unknown} */ error) => {
		const message = error instanceof Error ? error.message : String(error);
		fail(message, apiKeySecretsFromProcess());
	});
}
