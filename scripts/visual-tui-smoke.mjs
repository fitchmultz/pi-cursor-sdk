#!/usr/bin/env node
/** @import { SpawnSyncReturns, StdioOptions } from "node:child_process" */
import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import {
	accessSync,
	closeSync,
	constants,
	openSync,
	rmSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { commonBooleanFlag, commonRepeatStringFlag, parseArgv } from "./lib/cursor-cli-args.mjs";
import { describeProcessExit } from "./lib/cursor-child-process.mjs";
import { buildCursorSmokeEnvPlan, CURSOR_SDK_EVENT_DEBUG_ENV_NAMES, sealedNodePath } from "./lib/cursor-smoke-env.mjs";
import { writeVisualManifest } from "./lib/cursor-visual-manifest.mjs";
import { runVisualSmokeSelfTest } from "./visual-tui-smoke-self-test.mjs";
import { buildTerminalHtml, writeTerminalScreenshot } from "./lib/cursor-visual-render.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_WIDTH = 150;
const DEFAULT_HEIGHT = 45;
const DEFAULT_WAIT_MS = 60_000;
const DEFAULT_STARTUP_MS = 5_000;
const DEFAULT_HISTORY_LINES = 3_000;
const DEFAULT_MODEL = "cursor/grok-4.6";
const DEFAULT_MODE = "plan";
const DEFAULT_SETTING_SOURCES = "none";
const DEBUG_ENV_NAMES = CURSOR_SDK_EVENT_DEBUG_ENV_NAMES;

const EXIT_FAILURE = 1;
const EXIT_USAGE = 2;

/**
 * @typedef {"agent" | "plan"} VisualSmokeMode
 */

/**
 * @typedef {{
 *   ext: string;
 *   cwd: string;
 *   waitMs: number;
 *   startupMs: number;
 *   model: string;
 *   mode: VisualSmokeMode;
 *   settingSources: string;
 *   bridge: boolean;
 *   exposeBuiltinTools: boolean;
 *   leftoverPatterns: string[];
 *   width: number;
 *   height: number;
 *   historyLines: number;
 *   eventDebug: boolean;
 *   screenshot: boolean;
 *   selfTest: boolean;
 *   label: string;
 *   prompt: string;
 *   outDir: string;
 *   sessionDir: string;
 *   sessionId?: string | undefined;
 *   safeLabel: string;
 *   agentDir: string;
 * }} VisualSmokeOptions
 */

/**
 * @typedef {{
 *   ext: string;
 *   cwd: string;
 *   mode: VisualSmokeMode;
 *   model: string;
 *   label?: string | undefined;
 *   prompt?: string | undefined;
 *   outDir: string;
 *   safeLabel: string;
 *   sessionDir: string;
 *   sessionId?: string | undefined;
 *   agentDir?: string | undefined;
 *   settingSources: string;
 *   bridge: boolean;
 *   exposeBuiltinTools: boolean;
 *   eventDebug: boolean;
 *   startupMs?: number | undefined;
 *   waitMs?: number | undefined;
 *   width?: number | undefined;
 *   height?: number | undefined;
 *   historyLines?: number | undefined;
 * }} VisualSmokeLaunchOptions
 */

/**
 * @typedef {{
 *   pi: string;
 *   node: string;
 *   sealedPath?: string | undefined;
 *   tmux?: string | undefined;
 * }} VisualSmokeCommands
 */

/**
 * @typedef {{ kind: "running"; pid: number } | { kind: "exited"; status: number | null; signal: string | null }} VisualSmokePiState
 */

/**
 * @typedef {{
 *   ansiPath: string;
 *   textPath: string;
 *   htmlPath: string;
 *   pngPath: string;
 *   jsonlPathFile: string;
 *   manifestPath: string;
 * }} VisualSmokeArtifactPaths
 */

/**
 * @typedef {VisualSmokeArtifactPaths & {
 *   pi: VisualSmokePiState;
 *   jsonlPath: string;
 *   pngWritten?: boolean;
 * }} VisualSmokeArtifacts
 */

/**
 * @param {Buffer | string | null | undefined} value
 * @returns {string}
 */
function streamText(value) {
	if (value === null || value === undefined) {
		return "";
	}
	return value.toString();
}

function printHelp() {
	console.log(`Canonical offscreen TUI visual smoke runner for pi-cursor-sdk.

Usage:
  node scripts/visual-tui-smoke.mjs --label LABEL --prompt PROMPT [options]
  npm run smoke:visual -- --label LABEL --prompt PROMPT [options]

Required:
  --label LABEL                 Artifact filename prefix. Sanitized for paths.
  --prompt PROMPT               Prompt to paste into the interactive pi TUI.
                                Use --prompt-file PATH for multi-line prompts.

Common options:
  --ext PATH                    Extension repo to load with pi -e. Default: repo root.
  --cwd PATH                    Working directory for the pi session. Default: current directory.
  --out-dir PATH                Artifact directory. Default: /tmp/pi-cursor-sdk-visual-smoke-<timestamp>.
  --wait-ms N                   Milliseconds to wait after sending the prompt. Default: ${DEFAULT_WAIT_MS}.
  --startup-ms N                Milliseconds to wait before pasting the prompt. Default: ${DEFAULT_STARTUP_MS}.
  --model MODEL                 Cursor model. Default: ${DEFAULT_MODEL}.
  --mode agent|plan             Cursor SDK mode. Default: ${DEFAULT_MODE}.
  --session-dir PATH            pi session directory. Default: <out-dir>/<label>.session.
  --session-id ID               pi session id; pass to resume a prior capture session. Default: pi-assigned, so fresh captures avoid the new-session warning line.
  --width N                     PTY columns. Default: ${DEFAULT_WIDTH}.
  --height N                    PTY rows. Default: ${DEFAULT_HEIGHT}.
  --history-lines N             tmux capture history lines. Default: ${DEFAULT_HISTORY_LINES}.
  --setting-sources VALUE       Cursor setting sources. Default: ${DEFAULT_SETTING_SOURCES}.
  --bridge                      Opt in to the pi tool bridge for bridge-specific visual audits.
  --expose-builtin-tools        Opt in to exposing overlapping built-in pi tools to Cursor. Requires --bridge.
  --event-debug                 Set PI_CURSOR_SDK_EVENT_DEBUG=1 and write debug artifacts under <out-dir>.
  --leftover-pattern REGEX      After capture, fail if a process command still matches REGEX. Repeatable.
  --no-screenshot               Write .ansi/.txt/.html/.jsonl.path only; use agent_browser manually.
  --self-test                   Run the fake-PATH/env isolation probe without launching pi.
  -h, --help                    Show this help.

Native replay isolation defaults:
  PI_CURSOR_NATIVE_TOOL_DISPLAY=1
  PI_CURSOR_REGISTER_NATIVE_TOOLS=1
  PI_CURSOR_SETTING_SOURCES=none
  PI_CURSOR_PI_TOOL_BRIDGE=0
  PI_CURSOR_EXPOSE_BUILTIN_TOOLS=0
  PI_CODING_AGENT_DIR=<out-dir>/pi-agent  (seeded auth.json + quietStartup; host extensions stay out)
  PI_OFFLINE=1
  PI_SKIP_VERSION_CHECK=1
  TERM=xterm-256color
  tmux starts in --cwd with a non-login shell so a stale tmux-server cwd cannot print getcwd errors
  Debug artifact env is cleared before each run; --event-debug sets a deterministic debug dir.

Artifacts written:
  <label>.ansi                  Raw tmux ANSI capture.
  <label>.txt                   Plain tmux text capture.
  <label>.html                  Self-contained browser/xterm render.
  <label>.png                   Browser-rendered screenshot, unless --no-screenshot.
  <label>.jsonl.path            Latest persisted pi session JSONL path.
  <label>.manifest.json         Agent-readable artifact index for this run.

Prerequisites:
  - pi, node, tmux, and npm-installed dev dependencies on PATH / in node_modules.
  - The runner resolves pi/tmux from the parent PATH, uses process.execPath for node, and seals pi-shim PATH for prereq checks and tmux.
  - For automatic PNG capture, install a Playwright browser once when needed:
      npx playwright install chromium
  - In the pi agent harness, --no-screenshot plus agent_browser on the generated HTML is also acceptable.

Examples:
  npm run smoke:visual -- \\
    --label read-package \\
    --prompt 'Read ./package.json using the read/file tool, then answer with the package name.' \\
    --out-dir /tmp/pi-cursor-sdk-visual-review

  npm run smoke:visual -- \\
    --label after-shell-success \\
    --ext /path/to/pi-cursor-sdk \\
    --cwd /path/to/test-workspace \\
    --prompt 'Run a safe shell command that prints "cursor visual smoke" and report the output.' \\
    --wait-ms 60000 \\
    --out-dir /tmp/pi-cursor-sdk-visual-review

Exit codes:
  0  capture and required artifacts were written
  1  TUI run, JSONL discovery, HTML render, or screenshot failed
  2  invalid usage or missing prerequisite command
`);
}

/**
 * @param {string} message
 * @param {number} [code]
 * @returns {never}
 */
function fail(message, code = EXIT_FAILURE) {
	console.error(`[visual-smoke] ${message}`);
	process.exit(code);
}

/**
 * @returns {string}
 */
function timestamp() {
	return new Date()
		.toISOString()
		.replace(/[-:]/g, "")
		.replace(/\.\d{3}Z$/, "Z");
}

/**
 * @param {string} value
 * @param {string} name
 * @returns {number}
 */
function parseInteger(value, name) {
	if (!/^\d+$/.test(value)) {
		fail(`${name} must be a positive integer: ${value}`, EXIT_USAGE);
	}
	const parsed = Number(value);
	if (!Number.isSafeInteger(parsed) || parsed <= 0) {
		fail(`${name} must be a positive integer: ${value}`, EXIT_USAGE);
	}
	return parsed;
}

/**
 * @param {string} path
 * @returns {string}
 */
function readPromptFile(path) {
	try {
		return readFileSync(path, "utf8");
	} catch (error) {
		fail(`failed to read --prompt-file ${path}: ${error instanceof Error ? error.message : String(error)}`, EXIT_USAGE);
	}
}

/**
 * @param {string} value
 * @returns {VisualSmokeMode}
 */
function parseMode(value) {
	if (value !== "agent" && value !== "plan") {
		fail(`--mode must be agent or plan: ${value}`, EXIT_USAGE);
	}
	return value;
}

/**
 * @param {string} value
 * @returns {string}
 */
function parseSettingSources(value) {
	if (value.trim() === "") {
		fail("--setting-sources requires a non-empty value", EXIT_USAGE);
	}
	return value;
}

/**
 * @param {string} label
 * @returns {string}
 */
function sanitizeLabel(label) {
	const safe = label
		.trim()
		.replace(/[^A-Za-z0-9_.-]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return safe !== "" ? safe : "visual-smoke";
}

/**
 * @param {readonly string[]} argv
 * @returns {VisualSmokeOptions}
 */
function parseArgs(argv) {
	/** @type {{
	 *   ext: string;
	 *   cwd: string;
	 *   waitMs: number;
	 *   startupMs: number;
	 *   model: string;
	 *   mode: VisualSmokeMode;
	 *   settingSources: string;
	 *   bridge: boolean;
	 *   exposeBuiltinTools: boolean;
	 *   leftoverPatterns: string[];
	 *   width: number;
	 *   height: number;
	 *   historyLines: number;
	 *   eventDebug: boolean;
	 *   screenshot: boolean;
	 *   selfTest: boolean;
	 *   label?: string | undefined;
	 *   prompt?: string | undefined;
	 *   outDir?: string | undefined;
	 *   sessionDir?: string | undefined;
	 *   sessionId?: string | undefined;
	 *   agentDir?: string | undefined;
	 * }} */
	const defaults = {
		ext: ROOT,
		cwd: process.cwd(),
		waitMs: DEFAULT_WAIT_MS,
		startupMs: DEFAULT_STARTUP_MS,
		model: DEFAULT_MODEL,
		mode: DEFAULT_MODE,
		settingSources: DEFAULT_SETTING_SOURCES,
		bridge: false,
		exposeBuiltinTools: false,
		leftoverPatterns: [],
		width: DEFAULT_WIDTH,
		height: DEFAULT_HEIGHT,
		historyLines: DEFAULT_HISTORY_LINES,
		eventDebug: false,
		screenshot: true,
		selfTest: false,
	};
	const parsed = parseArgv(argv, {
		defaults,
		flags: {
			label: { names: ["--label"] },
			prompt: {
				names: ["--prompt", "--prompt-file"],
				allowDashValue: true,
				assign: (/** @type {string} */ value, /** @type {string} */ flagName) =>
					flagName === "--prompt-file" ? readPromptFile(value) : value,
			},
			ext: { names: ["--ext"], assign: (/** @type {string} */ value) => resolve(value) },
			cwd: { names: ["--cwd"], assign: (/** @type {string} */ value) => resolve(value) },
			outDir: { names: ["--out-dir"], assign: (/** @type {string} */ value) => resolve(value) },
			waitMs: { names: ["--wait-ms"], assign: (/** @type {string} */ value) => parseInteger(value, "--wait-ms") },
			startupMs: {
				names: ["--startup-ms"],
				assign: (/** @type {string} */ value) => parseInteger(value, "--startup-ms"),
			},
			model: { names: ["--model"] },
			mode: { names: ["--mode"], assign: parseMode },
			sessionDir: { names: ["--session-dir"], assign: (/** @type {string} */ value) => resolve(value) },
			sessionId: { names: ["--session-id"] },
			width: { names: ["--width"], assign: (/** @type {string} */ value) => parseInteger(value, "--width") },
			height: { names: ["--height"], assign: (/** @type {string} */ value) => parseInteger(value, "--height") },
			historyLines: {
				names: ["--history-lines"],
				assign: (/** @type {string} */ value) => parseInteger(value, "--history-lines"),
			},
			settingSources: { names: ["--setting-sources"], assign: parseSettingSources },
			bridge: commonBooleanFlag("--bridge"),
			exposeBuiltinTools: commonBooleanFlag("--expose-builtin-tools"),
			eventDebug: commonBooleanFlag("--event-debug"),
			leftoverPatterns: { ...commonRepeatStringFlag("--leftover-pattern"), allowDashValue: true },
			screenshot: { ...commonBooleanFlag("--no-screenshot"), assign: () => false },
			selfTest: commonBooleanFlag("--self-test"),
		},
		fail: (message) => fail(message, EXIT_USAGE),
	});

	if (parsed.help) {
		printHelp();
		process.exit(0);
	}
	return finalizeParsedOptions(parsed);
}

/**
 * @param {string | undefined} value
 * @param {string} flagName
 * @returns {string}
 */
function requireNonEmptyOption(value, flagName) {
	if (value === undefined || value.trim() === "") {
		fail(`${flagName} is required`, EXIT_USAGE);
	}
	return value;
}

/**
 * @param {Omit<VisualSmokeOptions, "label" | "prompt" | "safeLabel" | "outDir" | "sessionDir" | "agentDir"> & {
 *   label?: string | undefined;
 *   prompt?: string | undefined;
 *   outDir?: string | undefined;
 *   sessionDir?: string | undefined;
 *   agentDir?: string | undefined;
 * }} parsed
 * @returns {VisualSmokeOptions}
 */
function finalizeParsedOptions(parsed) {
	if (parsed.selfTest) {
		return {
			...parsed,
			label: parsed.label ?? "",
			prompt: parsed.prompt ?? "",
			safeLabel: "",
			outDir: parsed.outDir ?? "",
			sessionDir: parsed.sessionDir ?? "",
			agentDir: parsed.agentDir ?? "",
		};
	}
	const label = requireNonEmptyOption(parsed.label, "--label");
	const prompt = requireNonEmptyOption(parsed.prompt, "--prompt or --prompt-file");
	if (parsed.exposeBuiltinTools && !parsed.bridge) {
		fail("--expose-builtin-tools requires --bridge", EXIT_USAGE);
	}

	const safeLabel = sanitizeLabel(label);
	const outDir = parsed.outDir ?? resolve(`/tmp/pi-cursor-sdk-visual-smoke-${timestamp()}`);
	const sessionDir = parsed.sessionDir ?? resolve(outDir, `${safeLabel}.session`);
	const agentDir = parsed.agentDir ?? resolve(outDir, "pi-agent");
	return {
		...parsed,
		label,
		prompt,
		safeLabel,
		outDir,
		sessionDir,
		agentDir,
	};
}

/**
 * @param {string} agentDir
 * @param {DisposableStack} resources
 * @returns {void}
 */
function seedVisualAgentDir(agentDir, resources) {
	mkdirSync(agentDir, { recursive: true });
	const srcAuth = join(homedir(), ".pi", "agent", "auth.json");
	const destAuth = join(agentDir, "auth.json");
	/** @type {Buffer | undefined} */
	let auth;
	try {
		auth = readFileSync(srcAuth);
	} catch (error) {
		const isMissing = typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
		if (!isMissing) {
			throw error;
		}
		// CURSOR_API_KEY remains the fallback when host auth.json is absent.
	}
	if (auth !== undefined) {
		const fd = openSync(destAuth, "wx", 0o600);
		resources.defer(() => {
			rmSync(destAuth, { force: true });
		});
		try {
			writeFileSync(fd, auth);
		} finally {
			closeSync(fd);
		}
	}
	writeFileSync(join(agentDir, "settings.json"), `${JSON.stringify({ quietStartup: true })}\n`);
}

/**
 * @param {string} value
 * @returns {string}
 */
function shellQuote(value) {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * @param {string} command
 * @param {readonly string[]} args
 * @param {{ env?: NodeJS.ProcessEnv | undefined; input?: Buffer | undefined; stdio?: StdioOptions | undefined }} [options]
 * @returns {SpawnSyncReturns<Buffer | string>}
 */
function run(command, args, options = {}) {
	/** @type {SpawnSyncReturns<Buffer | string>} */
	const result =
		options.input === undefined
			? spawnSync(command, args, {
					encoding: "utf8",
					env: options.env,
					stdio: options.stdio ?? "pipe",
				})
			: spawnSync(command, args, {
					env: options.env,
					input: options.input,
					stdio: options.stdio ?? ["pipe", "pipe", "pipe"],
				});
	if (result.error) {
		throw result.error;
	}
	return result;
}

/**
 * @param {string} path
 * @returns {boolean}
 */
function isExecutable(path) {
	try {
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * @param {string} command
 * @param {string} [envPath]
 * @returns {string}
 */
function resolveCommand(command, envPath = process.env.PATH ?? "") {
	if (command.trim() === "") {
		fail("empty command name", EXIT_USAGE);
	}
	if (command.includes("/")) {
		const path = resolve(command);
		if (!isExecutable(path)) {
			fail(`${command} is not executable`, EXIT_USAGE);
		}
		return path;
	}
	for (const entry of envPath.split(delimiter)) {
		if (entry === "") {
			continue;
		}
		const candidate = resolve(entry, command);
		if (isExecutable(candidate)) {
			return candidate;
		}
	}
	fail(`${command} is required on PATH`, EXIT_USAGE);
}

/**
 * @param {string} command
 * @param {{ envPath?: string | undefined; env?: NodeJS.ProcessEnv | undefined }} [options]
 * @returns {string}
 */
function requireCommand(command, options = {}) {
	const path = resolveCommand(command, options.envPath ?? process.env.PATH ?? "");
	const args = command === "tmux" ? ["-V"] : ["--version"];
	const result = run(path, args, { env: options.env });
	if (result.status !== 0) {
		fail(`${command} failed prerequisite check at ${path}`, EXIT_USAGE);
	}
	return path;
}

/**
 * @returns {string}
 */
function requireNode() {
	const path = process.execPath;
	if (path === "" || !isExecutable(path)) {
		fail(`current Node executable is not executable: ${path !== "" ? path : "<empty>"}`, EXIT_USAGE);
	}
	return path;
}

/**
 * @param {string} shell
 * @returns {string}
 */
function resolveShell(shell) {
	if (shell.startsWith("/")) {
		if (!isExecutable(shell)) {
			fail(`shell is not executable: ${shell}`, EXIT_USAGE);
		}
		return shell;
	}
	return resolveCommand(shell);
}

/**
 * @param {string} path
 * @param {string} text
 * @returns {void}
 */
function writeUtf8(path, text) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text, "utf8");
}

/**
 * @param {string} tmuxBin
 * @param {string} sessionName
 * @param {readonly string[]} args
 * @returns {string}
 */
function capturePane(tmuxBin, sessionName, args) {
	const result = run(tmuxBin, ["capture-pane", ...args, "-t", sessionName]);
	if (result.status !== 0) {
		const detail = streamText(result.stderr).trim();
		throw new Error(detail !== "" ? detail : `tmux capture-pane exited ${result.status ?? "null"}`);
	}
	return streamText(result.stdout);
}

/**
 * Needs the owned session's remain-on-exit: an exited pi keeps its pane, output and exit status.
 *
 * @param {string} tmuxBin
 * @param {string} sessionName
 * @returns {VisualSmokePiState}
 */
function readPiPaneState(tmuxBin, sessionName) {
	const result = run(tmuxBin, [
		"display-message",
		"-p",
		"-t",
		sessionName,
		"#{pane_dead}|#{pane_dead_status}|#{pane_dead_signal}|#{pane_pid}",
	]);
	if (result.status !== 0) {
		const detail = streamText(result.stderr).trim();
		throw new Error(detail !== "" ? detail : `tmux display-message exited ${result.status ?? "null"}`);
	}
	const [dead, status, signal, pid] = streamText(result.stdout).trim().split("|");
	if (dead !== "1") {
		return { kind: "running", pid: Number(pid) };
	}
	return {
		kind: "exited",
		status: status === undefined || status === "" ? null : Number(status),
		signal: signal !== undefined && signal !== "" ? signal : null,
	};
}

/**
 * tmux leaves both fields empty when it recorded neither an exit status nor a signal.
 *
 * @param {Extract<VisualSmokePiState, { kind: "exited" }>} pi
 * @returns {string}
 */
function describePiExit(pi) {
	return pi.signal !== null || pi.status !== null ? describeProcessExit(pi.status, pi.signal) : "exit code unknown";
}

/**
 * @param {string} root
 * @returns {{ path: string; mtimeMs: number }[]}
 */
function collectJsonlMtimes(root) {
	/** @type {{ path: string; mtimeMs: number }[]} */
	const files = [];
	/**
	 * @param {string} dir
	 * @returns {void}
	 */
	function visit(dir) {
		/** @type {import("node:fs").Dirent[]} */
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const path = resolve(dir, entry.name);
			if (entry.isDirectory()) {
				visit(path);
			} else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
				files.push({ path, mtimeMs: statSync(path).mtimeMs });
			}
		}
	}
	visit(root);
	return files;
}

/**
 * @param {string} root
 * @returns {Map<string, number>}
 */
function snapshotJsonlMtimes(root) {
	return new Map(collectJsonlMtimes(root).map(({ path, mtimeMs }) => [path, mtimeMs]));
}

/**
 * @param {string} root
 * @param {{ sinceMs?: number; previousMtimes?: Map<string, number> }} [options]
 * @returns {string | undefined}
 */
function findLatestJsonl(root, { sinceMs = 0, previousMtimes = new Map() } = {}) {
	/** @type {{ path: string; mtimeMs: number }[]} */
	const matches = [];
	for (const file of collectJsonlMtimes(root)) {
		const previousMtimeMs = previousMtimes.get(file.path);
		if (previousMtimeMs === undefined ? file.mtimeMs >= sinceMs : file.mtimeMs > previousMtimeMs) {
			matches.push(file);
		}
	}
	matches.sort((a, b) => b.mtimeMs - a.mtimeMs);
	return matches[0]?.path;
}

/**
 * @param {readonly string[]} patterns
 * @returns {void}
 */
function checkLeftovers(patterns) {
	if (patterns.length === 0) {
		return;
	}
	const result = run("ps", ["-axo", "pid,etime,command"]);
	if (result.status !== 0) {
		const detail = streamText(result.stderr).trim();
		throw new Error(
			`failed to inspect leftover processes: ${detail !== "" ? detail : String(result.status ?? "null")}`,
		);
	}
	const lines = streamText(result.stdout)
		.split("\n")
		.filter(
			(line) =>
				line.trim() !== "" && !line.includes("scripts/visual-tui-smoke.mjs") && !line.includes("--leftover-pattern"),
		);
	/** @type {string[]} */
	const matches = [];
	for (const pattern of patterns) {
		/** @type {RegExp} */
		let regex;
		try {
			regex = new RegExp(pattern);
		} catch (error) {
			throw new Error(
				`invalid --leftover-pattern ${pattern}: ${error instanceof Error ? error.message : String(error)}`,
				{ cause: error },
			);
		}
		for (const line of lines) {
			if (regex.test(line)) {
				matches.push(line.trim());
			}
		}
	}
	if (matches.length > 0) {
		throw new Error(`leftover process pattern matched after visual smoke:\n${matches.join("\n")}`);
	}
}

/**
 * @param {VisualSmokeLaunchOptions} options
 * @param {VisualSmokeCommands} commands
 * @param {string} shell
 * @returns {{ command: string; clearEnvNames: string[]; envAssignments: [string, string][]; script: string; shell: string }}
 */
function buildLaunchPlan(options, commands, shell) {
	const smokeEnvPlan = buildCursorSmokeEnvPlan({
		baseEnv: process.env,
		nodePath: commands.node,
		settingSources: options.settingSources,
		nativeToolDisplay: true,
		registerNativeTools: true,
		bridge: options.bridge,
		exposeBuiltinTools: options.exposeBuiltinTools,
		term: "xterm-256color",
		...(options.eventDebug ? { eventDebugDir: resolve(options.outDir, `${options.safeLabel}.cursor-sdk-events`) } : {}),
	});
	const sealedPath = commands.sealedPath ?? smokeEnvPlan.sealedPath;
	const agentDir = options.agentDir ?? resolve(options.outDir, "pi-agent");
	/** @type {[string, string][]} */
	const envAssignments = [
		...smokeEnvPlan.envEntries,
		["PI_CODING_AGENT_DIR", agentDir],
		["PI_OFFLINE", "1"],
		["PI_SKIP_VERSION_CHECK", "1"],
	];
	const clearEnvNames = smokeEnvPlan.clearEnvNames;
	const command = [
		...envAssignments.map(([name, value]) => `${name}=${shellQuote(value)}`),
		"exec",
		shellQuote(commands.pi),
		"--approve",
		"-e",
		shellQuote(options.ext),
		"--cursor-no-fast",
		"--cursor-mode",
		shellQuote(options.mode),
		"--session-dir",
		shellQuote(options.sessionDir),
		...(options.sessionId !== undefined && options.sessionId !== ""
			? ["--session-id", shellQuote(options.sessionId)]
			: []),
		"--model",
		shellQuote(options.model),
	].join(" ");
	const clearLines = clearEnvNames.map((name) => `unset ${name}`).join("\n");
	const script = [
		`export PATH=${shellQuote(sealedPath)}`,
		clearLines,
		`cd ${shellQuote(options.cwd)} || exit 97`,
		command,
	]
		.filter(Boolean)
		.join("\n");
	return { command, clearEnvNames, envAssignments, script, shell };
}

/**
 * @param {string} tmuxBin
 * @param {string} sessionName
 * @param {string} bufferName
 * @param {string} prompt
 * @param {DisposableStack} resources
 * @returns {Promise<void>}
 */
async function sendPromptViaTmux(tmuxBin, sessionName, bufferName, prompt, resources) {
	const load = run(tmuxBin, ["load-buffer", "-b", bufferName, "-"], {
		input: Buffer.from(prompt, "utf8"),
	});
	if (load.status !== 0) {
		const detail = streamText(load.stderr).trim();
		throw new Error(`tmux load-buffer failed: ${detail !== "" ? detail : String(load.status ?? "null")}`);
	}
	const buffer = new DisposableStack();
	resources.use(buffer);
	buffer.defer(() => {
		run(tmuxBin, ["delete-buffer", "-b", bufferName]);
	});
	try {
		const paste = run(tmuxBin, ["paste-buffer", "-b", bufferName, "-t", sessionName]);
		if (paste.status !== 0) {
			const detail = streamText(paste.stderr).trim();
			throw new Error(`tmux paste-buffer failed: ${detail !== "" ? detail : String(paste.status ?? "null")}`);
		}
		// Give bracketed paste handling a moment to finish before submitting.
		await sleep(250);
		const enter = run(tmuxBin, ["send-keys", "-t", sessionName, "Enter"]);
		if (enter.status !== 0) {
			const detail = streamText(enter.stderr).trim();
			throw new Error(`tmux send-keys failed: ${detail !== "" ? detail : String(enter.status ?? "null")}`);
		}
	} finally {
		buffer.dispose();
	}
}

/**
 * @param {VisualSmokeLaunchOptions & {
 *   prompt: string;
 *   startupMs: number;
 *   waitMs: number;
 *   width: number;
 *   height: number;
 *   historyLines: number;
 * }} runOptions
 * @returns {Promise<VisualSmokeArtifacts>}
 */
async function runVisualSmoke(runOptions) {
	const node = requireNode();
	const sealedPath = sealedNodePath(node);
	const tmux = requireCommand("tmux");
	const commands = {
		pi: requireCommand("pi", { env: { ...process.env, PATH: sealedPath } }),
		node,
		sealedPath,
		tmux,
	};

	mkdirSync(runOptions.outDir, { recursive: true });
	mkdirSync(runOptions.sessionDir, { recursive: true });
	const agentDir = runOptions.agentDir ?? resolve(runOptions.outDir, "pi-agent");
	const smokeOptions = { ...runOptions, agentDir };

	const sessionName = `pi-visual-${smokeOptions.safeLabel}-${process.pid}`;
	const bufferName = `pi-visual-prompt-${process.pid}`;
	const shellEnv = process.env.SHELL;
	const shell = resolveShell(shellEnv !== undefined && shellEnv !== "" ? shellEnv : "/bin/bash");
	const { script } = buildLaunchPlan(smokeOptions, commands, shell);

	console.log(`[visual-smoke] out-dir=${smokeOptions.outDir}`);
	console.log(`[visual-smoke] session-dir=${smokeOptions.sessionDir}`);
	console.log(`[visual-smoke] tmux-session=${sessionName}`);
	console.log(`[visual-smoke] pi=${commands.pi}`);
	console.log(`[visual-smoke] node=${commands.node}`);
	console.log(`[visual-smoke] tmux=${commands.tmux}`);
	const isNativeOnly =
		!smokeOptions.bridge && !smokeOptions.exposeBuiltinTools && smokeOptions.settingSources === DEFAULT_SETTING_SOURCES;
	console.log(`[visual-smoke] native-replay-only=${isNativeOnly ? "true" : "false"}`);

	const resources = new DisposableStack();
	const jsonlMtimesBeforeRun = snapshotJsonlMtimes(smokeOptions.sessionDir);
	const runStartedAtMs = Date.now();
	const base = resolve(smokeOptions.outDir, smokeOptions.safeLabel);
	/** @type {VisualSmokeArtifactPaths} */
	const artifactPaths = {
		ansiPath: `${base}.ansi`,
		textPath: `${base}.txt`,
		htmlPath: `${base}.html`,
		pngPath: `${base}.png`,
		jsonlPathFile: `${base}.jsonl.path`,
		manifestPath: `${base}.manifest.json`,
	};
	const captureArtifacts = () => {
		const historyStart = `-${smokeOptions.historyLines}`;
		const ansi = capturePane(commands.tmux, sessionName, ["-e", "-p", "-S", historyStart]);
		const plain = capturePane(commands.tmux, sessionName, ["-p", "-S", historyStart]);
		writeUtf8(artifactPaths.ansiPath, ansi);
		writeUtf8(artifactPaths.textPath, plain);
		writeUtf8(
			artifactPaths.htmlPath,
			buildTerminalHtml({
				ansi,
				plain,
				options: {
					label: smokeOptions.label ?? smokeOptions.safeLabel,
					model: smokeOptions.model,
					mode: smokeOptions.mode,
					cwd: smokeOptions.cwd,
					sessionId: smokeOptions.sessionId ?? "",
					width: smokeOptions.width,
					height: smokeOptions.height,
					historyLines: smokeOptions.historyLines,
				},
			}),
		);
	};
	/**
	 * An exited pi fails the run with its own status; its kept pane is the capture.
	 *
	 * @param {VisualSmokePiState} pi
	 * @param {string} phase
	 * @returns {void}
	 */
	const failIfPiExited = (pi, phase) => {
		if (pi.kind !== "exited") {
			return;
		}
		const message = `pi exited (${describePiExit(pi)}) ${phase}; see ${artifactPaths.textPath}`;
		writeVisualManifest(
			artifactPaths.manifestPath,
			smokeOptions,
			{ ...artifactPaths, pi },
			{ message, writtenAt: new Date().toISOString() },
		);
		throw new Error(message);
	};
	try {
		/**
		 * @param {NodeJS.Signals} signal
		 * @returns {never}
		 */
		const interrupt = (signal) => {
			try {
				resources.dispose();
			} finally {
				process.exit(signal === "SIGINT" ? 130 : 143);
			}
		};
		for (const signal of ["SIGINT", "SIGTERM"]) {
			process.on(signal, interrupt);
			resources.defer(() => {
				process.off(signal, interrupt);
			});
		}
		seedVisualAgentDir(agentDir, resources);
		const start = run(commands.tmux, [
			"new-session",
			"-d",
			"-s",
			sessionName,
			"-c",
			smokeOptions.cwd,
			"-x",
			String(smokeOptions.width),
			"-y",
			String(smokeOptions.height),
			"--",
			shell,
			"-c",
			script,
			// Same tmux command, so even an immediate pi exit keeps its pane for capture and status.
			";",
			"set-option",
			"-w",
			"-t",
			sessionName,
			"remain-on-exit",
			"on",
		]);
		if (start.status !== 0) {
			const detail = streamText(start.stderr).trim();
			throw new Error(`tmux new-session failed: ${detail !== "" ? detail : String(start.status ?? "null")}`);
		}
		resources.defer(() => {
			run(commands.tmux, ["kill-session", "-t", sessionName]);
		});

		await sleep(smokeOptions.startupMs);
		const piAtStartup = readPiPaneState(commands.tmux, sessionName);
		if (piAtStartup.kind === "exited") {
			captureArtifacts();
			failIfPiExited(piAtStartup, "before the prompt was pasted");
		}
		await sendPromptViaTmux(commands.tmux, sessionName, bufferName, smokeOptions.prompt, resources);
		await sleep(smokeOptions.waitMs);

		captureArtifacts();
		const pi = readPiPaneState(commands.tmux, sessionName);
		failIfPiExited(pi, "before the capture");

		const partialArtifacts = { ...artifactPaths, pi };
		const jsonlPath = findLatestJsonl(smokeOptions.sessionDir, {
			sinceMs: runStartedAtMs,
			previousMtimes: jsonlMtimesBeforeRun,
		});
		if (jsonlPath === undefined) {
			const message = `no current-run persisted .jsonl found under ${smokeOptions.sessionDir}`;
			writeVisualManifest(artifactPaths.manifestPath, smokeOptions, partialArtifacts, {
				message,
				writtenAt: new Date().toISOString(),
			});
			throw new Error(message);
		}
		writeUtf8(artifactPaths.jsonlPathFile, `${jsonlPath}\n`);

		return { ...partialArtifacts, jsonlPath };
	} finally {
		resources.dispose();
	}
}

const options = parseArgs(process.argv.slice(2));
/** @type {VisualSmokeArtifacts | undefined} */
let artifacts;
try {
	if (options.selfTest) {
		await runVisualSmokeSelfTest({
			ROOT,
			DEFAULT_MODE,
			DEFAULT_MODEL,
			DEFAULT_SETTING_SOURCES,
			DEBUG_ENV_NAMES,
			shellQuote,
			parseArgs,
			snapshotJsonlMtimes,
			findLatestJsonl,
			sealedNodePath,
			resolveCommand,
			requireNode,
			requireCommand,
			buildLaunchPlan,
			run,
			runVisualSmoke,
		});
		process.exit(0);
	}
	artifacts = await runVisualSmoke(options);
	writeVisualManifest(artifacts.manifestPath, options, artifacts);
	checkLeftovers(options.leftoverPatterns);
	if (options.screenshot) {
		await writeTerminalScreenshot(artifacts.htmlPath, artifacts.pngPath, options.width, options.height);
		artifacts.pngWritten = true;
		writeVisualManifest(artifacts.manifestPath, options, artifacts);
	}
	console.log("[visual-smoke] artifacts:");
	console.log(`  ansi:       ${artifacts.ansiPath}`);
	console.log(`  text:       ${artifacts.textPath}`);
	console.log(`  html:       ${artifacts.htmlPath}`);
	if (options.screenshot) {
		console.log(`  png:        ${artifacts.pngPath}`);
	}
	console.log(`  jsonl.path: ${artifacts.jsonlPathFile}`);
	console.log(`  jsonl:      ${artifacts.jsonlPath}`);
	console.log(`  manifest:  ${artifacts.manifestPath}`);
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	if (artifacts !== undefined) {
		try {
			writeVisualManifest(artifacts.manifestPath, options, artifacts, { message, writtenAt: new Date().toISOString() });
		} catch {
			// Preserve the original failure.
		}
	}
	fail(message);
}
