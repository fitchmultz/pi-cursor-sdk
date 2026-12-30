#!/usr/bin/env node
/** @import { ChildProcess } from "node:child_process" */
/** @import {
	CursorDebugCaptureCounts,
	CursorDebugCaptureSummary,
	CursorDebugProviderEventsArgs,
	CursorDebugProviderEventsRunSummary,
	CursorPiSessionSnapshotState,
} from "./debug-provider-events.d.mts" */
/**
 * Maintainer probe: run one prompt through pi's Cursor provider and capture raw SDK callbacks.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	apiKeySecretsFromProcess,
	commonProbeFlags,
	defaultApiKeyFromEnv,
	defaultSettingSourcesFromEnv,
	parseArgv,
	requireApiKey,
} from "./lib/cursor-cli-args.mjs";
import { CHILD_PROCESS_TREE_SPAWN_OPTIONS, parseJsonLines, terminateChild } from "./lib/cursor-child-process.mjs";
import { scrubSensitiveText } from "../shared/cursor-sensitive-text.mjs";
import { createScriptFail } from "./lib/cursor-script-fail.mjs";
import { ensureBuilt } from "./lib/ensure-built.mjs";
import { serializeCursorSettingSources } from "../shared/cursor-setting-sources.mjs";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_MODEL = "cursor/grok-4.6";
const DEFAULT_OUT_BASE = ".debug/cursor-sdk-events";
const SDK_EVENT_DEBUG_LOG_PREFIX = "[pi-cursor-sdk:sdk-events]";
const PI_SESSION_SNAPSHOT_ARTIFACT = "pi-session-snapshot.jsonl";
const SESSION_PI_SESSION_SNAPSHOT = "pi-session.jsonl";
const SUMMARY_ARTIFACT = "summary.json";

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {string} packagePath
 * @returns {string}
 */
function readPackageVersion(packagePath) {
	/** @type {unknown} */
	const parsed = JSON.parse(readFileSync(packagePath, "utf8"));
	return isRecord(parsed) && typeof parsed["version"] === "string" ? parsed["version"] : "unknown";
}

const extensionVersion = readPackageVersion(join(root, "package.json"));

/**
 * @returns {string}
 */
function readSdkVersion() {
	try {
		const sdkEntry = require.resolve("@cursor/sdk");
		const sdkPackagePath = join(dirname(sdkEntry), "../../package.json");
		return readPackageVersion(sdkPackagePath);
	} catch {
		return "unknown";
	}
}

function printHelp() {
	console.log(`Capture raw Cursor SDK onDelta/onStep payloads through pi's provider path.

Usage:
  CURSOR_API_KEY=... npm run debug:provider-events -- [options]
  node scripts/debug-provider-events.mjs [options]

Options:
  --cwd <path>                 Working directory for pi and artifacts. Default: repo root.
  --model <id>                 pi model id. Default: ${DEFAULT_MODEL}.
  --prompt <text>              Required user prompt for the run.
  --prompt-file <path>         Read prompt text from a file instead of --prompt.
  --out <dir>                  Artifact directory. Default: ${DEFAULT_OUT_BASE}/<timestamp> under --cwd.
  --setting-sources <value>    Cursor setting sources (comma-separated, all, or none).
                               Default: PI_CURSOR_SETTING_SOURCES env, otherwise all.
  --session-dir <path>         pi session directory. Default: <out>/session.
  --api-key <key>              Cursor API key. Prefer CURSOR_API_KEY to avoid shell history.
  -h, --help                   Show this help.

Environment:
  PI_PROVIDER_EVENT_DEBUG_TIMEOUT_MS
                               Milliseconds to wait for agent_settled, then for pi to exit after
                               its input closes. Default: 600000. Descendants still holding pi's
                               output are then terminated with its process tree. A non-finite
                               value is rejected before pi starts.

Artifacts (gitignored when under .debug/):
  metadata.json                Model, cwd, send plan metadata.
  on-delta.jsonl               Raw InteractionUpdate payloads from agent.send(onDelta).
  on-step.jsonl                Raw onStep payloads from agent.send(onStep).
  wait-result.json             run.wait() result object.
  summary.json                 Counts and artifact paths.

Stdout:
  Prints one JSON summary line on success. Raw payloads stay on disk only.

Exit codes:
  0  capture completed
  1  invalid arguments, missing auth, pi failure, or missing capture summary

Safety:
  - Never prints CURSOR_API_KEY or --api-key values.
  - Raw artifact files may contain local paths, tool args/results, or secrets. Do not commit or share them.`);
}

/** @type {(message: string, secrets?: string | string[]) => never} */
const fail = createScriptFail("debug-provider-events");

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {CursorDebugProviderEventsArgs}
 */
export function parseDebugProviderEventsArgs(argv, env = process.env) {
	/** @type {Omit<CursorDebugProviderEventsArgs, "help">} */
	const defaults = {
		cwd: root,
		model: DEFAULT_MODEL,
		settingSources: defaultSettingSourcesFromEnv(env),
	};
	const apiKey = defaultApiKeyFromEnv(env);
	if (apiKey !== undefined) {
		defaults.apiKey = apiKey;
	}
	return parseArgv(argv, {
		defaults,
		flags: {
			cwd: commonProbeFlags.cwd,
			model: commonProbeFlags.model,
			prompt: commonProbeFlags.prompt,
			promptFile: commonProbeFlags.promptFile,
			out: commonProbeFlags.out,
			sessionDir: commonProbeFlags.sessionDir,
			apiKey: commonProbeFlags.apiKey,
			settingSources: commonProbeFlags.settingSources,
		},
		fail,
	});
}

/**
 * @param {string} cwd
 * @returns {string}
 */
function defaultOutDir(cwd) {
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	return join(cwd, DEFAULT_OUT_BASE, stamp);
}

/**
 * @param {unknown} value
 * @returns {Record<string, string> | undefined}
 */
function parseStringRecord(value) {
	if (!isRecord(value)) {
		return;
	}
	/** @type {Record<string, string>} */
	const result = {};
	for (const [key, entry] of Object.entries(value)) {
		if (typeof entry === "string") {
			result[key] = entry;
		}
	}
	return result;
}

/**
 * @param {unknown} value
 * @returns {CursorDebugCaptureCounts | undefined}
 */
function parseCountsRecord(value) {
	if (!isRecord(value)) {
		return;
	}
	/** @type {CursorDebugCaptureCounts} */
	const result = {};
	for (const [key, entry] of Object.entries(value)) {
		if (typeof entry === "number") {
			result[key] = entry;
		} else if (isRecord(entry)) {
			/** @type {Record<string, number>} */
			const nested = {};
			for (const [nestedKey, nestedValue] of Object.entries(entry)) {
				if (typeof nestedValue === "number") {
					nested[nestedKey] = nestedValue;
				}
			}
			result[key] = nested;
		}
	}
	return result;
}

/**
 * @param {unknown} value
 * @returns {CursorPiSessionSnapshotState | undefined}
 */
function parseSnapshotState(value) {
	if (!isRecord(value) || typeof value["copied"] !== "boolean") {
		return;
	}
	/** @type {CursorPiSessionSnapshotState} */
	const state = { copied: value["copied"] };
	if (typeof value["sessionFile"] === "string") {
		state.sessionFile = value["sessionFile"];
	}
	if (typeof value["reason"] === "string") {
		state.reason = value["reason"];
	}
	if (typeof value["recoveredAfterChildExit"] === "boolean") {
		state.recoveredAfterChildExit = value["recoveredAfterChildExit"];
	}
	return state;
}

/**
 * @param {string} raw
 * @returns {CursorDebugCaptureSummary | undefined}
 */
function parseCaptureSummary(raw) {
	/** @type {unknown} */
	const parsed = JSON.parse(raw);
	if (!isRecord(parsed) || typeof parsed["artifactDir"] !== "string") {
		return;
	}
	const counts = parseCountsRecord(parsed["counts"]);
	if (!counts) {
		return;
	}
	/** @type {CursorDebugCaptureSummary} */
	const summary = {
		artifactDir: parsed["artifactDir"],
		counts,
	};
	if (typeof parsed["sessionFile"] === "string") {
		summary.sessionFile = parsed["sessionFile"];
	}
	const piSessionSnapshot = parseSnapshotState(parsed["piSessionSnapshot"]);
	if (piSessionSnapshot) {
		summary.piSessionSnapshot = piSessionSnapshot;
	}
	const artifacts = parseStringRecord(parsed["artifacts"]);
	if (artifacts) {
		summary.artifacts = artifacts;
	}
	if (typeof parsed["elapsedMs"] === "number") {
		summary.elapsedMs = parsed["elapsedMs"];
	}
	if (typeof parsed["waitResultRecorded"] === "boolean") {
		summary.waitResultRecorded = parsed["waitResultRecorded"];
	}
	return summary;
}

/**
 * @param {string} artifactDir
 * @param {string} stderr
 * @returns {CursorDebugCaptureSummary | undefined}
 */
function readCaptureSummary(artifactDir, stderr) {
	const summaryPath = join(artifactDir, SUMMARY_ARTIFACT);
	try {
		return parseCaptureSummary(readFileSync(summaryPath, "utf8"));
	} catch {
		for (const line of stderr.split("\n").reverse()) {
			const markerIndex = line.indexOf(SDK_EVENT_DEBUG_LOG_PREFIX);
			if (markerIndex === -1) {
				continue;
			}
			const payload = line.slice(markerIndex + SDK_EVENT_DEBUG_LOG_PREFIX.length).trim();
			try {
				const parsed = parseCaptureSummary(payload);
				if (parsed) {
					return parsed;
				}
			} catch {
				// keep scanning
			}
		}
	}
	return;
}

/**
 * @param {CursorDebugCaptureSummary | undefined} captureSummary
 * @param {string} artifactDir
 * @param {string} apiKey
 * @returns {CursorDebugCaptureSummary & { artifacts: Record<string, string>; elapsedMs: number; waitResultRecorded: boolean }}
 */
function assertCompleteCaptureSummary(captureSummary, artifactDir, apiKey) {
	if (captureSummary === undefined || captureSummary.artifactDir === "") {
		fail(`missing summary.json in ${artifactDir}`, [apiKey]);
	}
	if (captureSummary.artifacts === undefined) {
		fail(`summary.json missing artifacts in ${artifactDir}`, [apiKey]);
	}
	if (captureSummary.elapsedMs === undefined) {
		fail(`summary.json missing elapsedMs in ${artifactDir}`, [apiKey]);
	}
	if (captureSummary.waitResultRecorded === undefined) {
		fail(`summary.json missing waitResultRecorded in ${artifactDir}`, [apiKey]);
	}
	return {
		...captureSummary,
		artifacts: captureSummary.artifacts,
		elapsedMs: captureSummary.elapsedMs,
		waitResultRecorded: captureSummary.waitResultRecorded,
	};
}

/**
 * @param {CursorDebugCaptureSummary | undefined} captureSummary
 * @param {string} artifactDir
 * @param {string} sessionDir
 * @returns {CursorDebugCaptureSummary | undefined}
 */
export function backfillPiSessionSnapshot(captureSummary, artifactDir, sessionDir) {
	const sessionFile = captureSummary?.piSessionSnapshot?.sessionFile ?? captureSummary?.sessionFile;
	if (
		captureSummary === undefined ||
		captureSummary.piSessionSnapshot?.copied === true ||
		sessionFile === undefined ||
		sessionFile === "" ||
		!existsSync(sessionFile)
	) {
		return captureSummary;
	}
	try {
		copyFileSync(sessionFile, join(artifactDir, PI_SESSION_SNAPSHOT_ARTIFACT));
		if (sessionDir !== "") {
			copyFileSync(sessionFile, join(sessionDir, SESSION_PI_SESSION_SNAPSHOT));
		}
		const updated = {
			...captureSummary,
			piSessionSnapshot: {
				copied: true,
				sessionFile,
				recoveredAfterChildExit: true,
			},
		};
		writeFileSync(join(artifactDir, SUMMARY_ARTIFACT), `${JSON.stringify(updated, null, 2)}\n`);
		return updated;
	} catch {
		return captureSummary;
	}
}

/**
 * @param {ChildProcess} child
 * @param {number} timeoutMs
 * @returns {Promise<void>}
 */
export async function waitForDebugPiExit(child, timeoutMs) {
	if (child.exitCode !== null || child.signalCode !== null) {
		return;
	}
	// Node converts delays above 2^31 - 1 ms to 1 ms.
	const signal = AbortSignal.timeout(Math.min(Math.max(1, Math.trunc(timeoutMs)), 2 ** 31 - 1));
	try {
		await once(child, "exit", { signal });
	} catch (error) {
		if (!signal.aborted) {
			throw error;
		}
	}
}

/**
 * @param {CursorDebugProviderEventsArgs} args
 * @param {NodeJS.ProcessEnv} [envInput]
 * @returns {Promise<CursorDebugProviderEventsRunSummary>}
 */
export async function runDebugProviderEvents(args, envInput = process.env) {
	if (args.promptFile !== undefined && args.promptFile !== "") {
		args.prompt = readFileSync(args.promptFile, "utf8");
	}
	if (args.prompt === undefined || args.prompt.trim() === "") {
		fail("--prompt or --prompt-file is required");
	}
	const apiKey = requireApiKey(args, envInput, fail);
	args.apiKey = apiKey;
	const timeoutMs = Number(envInput["PI_PROVIDER_EVENT_DEBUG_TIMEOUT_MS"] ?? 600_000);
	if (!Number.isFinite(timeoutMs)) {
		fail("PI_PROVIDER_EVENT_DEBUG_TIMEOUT_MS must be a finite number of milliseconds");
	}

	const artifactDir = args.out ?? defaultOutDir(args.cwd);
	const sessionDir = args.sessionDir ?? join(artifactDir, "session");
	mkdirSync(artifactDir, { recursive: true });
	mkdirSync(sessionDir, { recursive: true });

	const piArgs = [
		"--approve",
		"-e",
		root,
		"--cursor-no-fast",
		"--model",
		args.model,
		"--mode",
		"rpc",
		"--session-dir",
		sessionDir,
	];
	const env = {
		...envInput,
		CURSOR_API_KEY: apiKey,
		PI_CURSOR_SDK_EVENT_DEBUG: "1",
		PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR: artifactDir,
		PI_CURSOR_SETTING_SOURCES: serializeCursorSettingSources(args.settingSources),
		PI_CURSOR_NATIVE_TOOL_DISPLAY: envFlag(envInput["PI_CURSOR_NATIVE_TOOL_DISPLAY"], "1"),
		PI_CURSOR_PI_TOOL_BRIDGE: envFlag(envInput["PI_CURSOR_PI_TOOL_BRIDGE"], "1"),
	};

	const child = spawn("pi", piArgs, {
		cwd: args.cwd,
		env,
		stdio: ["pipe", "pipe", "pipe"],
		...CHILD_PROCESS_TREE_SPAWN_OPTIONS,
	});
	let closed = false;
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (/** @type {Buffer | string} */ chunk) => {
		stdout += String(chunk);
	});
	child.stderr.on("data", (/** @type {Buffer | string} */ chunk) => {
		stderr += String(chunk);
	});

	/**
	 * @param {Record<string, unknown>} obj
	 * @returns {void}
	 */
	const send = (obj) => {
		if (!child.stdin.writable) {
			fail("pi stdin closed before prompt could be sent");
		}
		child.stdin.write(`${JSON.stringify(obj)}\n`);
	};

	try {
		send({ type: "prompt", message: args.prompt });
		await new Promise((/** @type {(value: unknown[]) => void} */ resolve, reject) => {
			const start = Date.now();
			const tick = () => {
				const events = parseJsonLines(stdout);
				if (events.some((event) => isRecord(event) && event["type"] === "agent_settled")) {
					resolve(events);
					return;
				}
				if (Date.now() - start > timeoutMs) {
					reject(new Error(`timeout after ${timeoutMs}ms`));
					return;
				}
				setTimeout(tick, 250);
			};
			tick();
		});
		child.stdin.end();
		// Pi's RPC shutdown disposes the session before exiting, so it gets the run's timeout. The
		// verified tree shutdown then reaps descendants that still hold its stdout or stderr.
		await waitForDebugPiExit(child, timeoutMs);
		await terminateChild(child);
		closed = true;
		const exitCode = child.exitCode ?? 1;
		if (exitCode !== 0) {
			const status = child.signalCode !== null ? `was killed by ${child.signalCode}` : `exited ${exitCode}`;
			fail(`pi ${status}\nstderr=${scrubSensitiveText(stderr.slice(-2000), apiKey)}`, [apiKey]);
		}

		const captureSummary = assertCompleteCaptureSummary(
			backfillPiSessionSnapshot(readCaptureSummary(artifactDir, stderr), artifactDir, sessionDir),
			artifactDir,
			apiKey,
		);

		return {
			artifactDir: captureSummary.artifactDir,
			artifacts: captureSummary.artifacts,
			counts: captureSummary.counts,
			elapsedMs: captureSummary.elapsedMs,
			model: args.model,
			cwd: args.cwd,
			sessionDir,
			extensionVersion,
			sdkVersion: readSdkVersion(),
			waitResultRecorded: captureSummary.waitResultRecorded,
		};
	} finally {
		if (!closed) {
			await terminateChild(child);
		}
	}
}

/**
 * @param {string | undefined} raw
 * @param {string} defaultValue
 * @returns {string}
 */
function envFlag(raw, defaultValue) {
	if (raw === undefined || raw === "") {
		return defaultValue;
	}
	return raw;
}

/**
 * @param {string[]} [argv]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<void>}
 */
async function main(argv = process.argv.slice(2), env = process.env) {
	const args = parseDebugProviderEventsArgs(argv, env);
	if (args.help) {
		printHelp();
		return;
	}
	ensureBuilt();
	console.log(JSON.stringify(await runDebugProviderEvents(args, env)));
}

if (import.meta.main) {
	main().catch((/** @type {unknown} */ error) => {
		fail(
			error instanceof Error ? error.message : String(error),
			apiKeySecretsFromProcess().filter((secret) => secret !== undefined),
		);
	});
}
