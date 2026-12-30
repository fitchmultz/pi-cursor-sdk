import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { commonBooleanFlag, commonRepeatStringFlag, parseArgv } from "./cursor-cli-args.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const DEFAULT_WIDTH = 150;
export const DEFAULT_HEIGHT = 45;
export const DEFAULT_WAIT_MS = 60_000;
export const DEFAULT_STARTUP_MS = 5_000;
export const DEFAULT_HISTORY_LINES = 3_000;
export const DEFAULT_MODEL = "cursor/grok-4.6";
/** @type {VisualSmokeMode} */
export const DEFAULT_MODE = "plan";
export const DEFAULT_SETTING_SOURCES = "none";

export const EXIT_FAILURE = 1;
export const EXIT_USAGE = 2;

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
 *   command: string;
 *   clearEnvNames: readonly string[];
 *   envAssignments: readonly (readonly [string, string])[];
 *   script: string;
 *   shell: string;
 * }} VisualSmokeLaunchPlan
 */

/**
 * @typedef {{
 *   status: number | null;
 *   stdout: Buffer | string | null;
 *   stderr: Buffer | string | null;
 * }} VisualSmokeCommandResult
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

export function printVisualSmokeHelp() {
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
export function fail(message, code = EXIT_FAILURE) {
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
 * @param {readonly string[]} argv
 * @returns {VisualSmokeOptions}
 */
export function parseVisualSmokeArgs(argv) {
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
		printVisualSmokeHelp();
		process.exit(0);
	}
	return finalizeParsedOptions(parsed);
}
