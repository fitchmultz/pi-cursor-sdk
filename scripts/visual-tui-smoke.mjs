#!/usr/bin/env node
/** @import { SpawnSyncReturns, StdioOptions } from "node:child_process" */
/** @import { VisualSmokeArtifactPaths, VisualSmokeArtifacts, VisualSmokeCommands, VisualSmokeLaunchOptions, VisualSmokeLaunchPlan, VisualSmokePiState } from "./lib/cursor-visual-cli.mjs" */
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
import { describeProcessExit } from "./lib/cursor-child-process.mjs";
import { buildCursorSmokeEnvPlan, CURSOR_SDK_EVENT_DEBUG_ENV_NAMES, sealedNodePath } from "./lib/cursor-smoke-env.mjs";
import {
	DEFAULT_MODE,
	DEFAULT_MODEL,
	DEFAULT_SETTING_SOURCES,
	EXIT_USAGE,
	fail,
	parseVisualSmokeArgs,
	ROOT,
} from "./lib/cursor-visual-cli.mjs";
import { writeVisualManifest } from "./lib/cursor-visual-manifest.mjs";
import { runVisualSmokeSelfTest } from "./visual-tui-smoke-self-test.mjs";
import { buildTerminalHtml, writeTerminalScreenshot } from "./lib/cursor-visual-render.mjs";

const DEBUG_ENV_NAMES = CURSOR_SDK_EVENT_DEBUG_ENV_NAMES;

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
function resolveCommand(command, envPath = process.env["PATH"] ?? "") {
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
	const path = resolveCommand(command, options.envPath ?? process.env["PATH"] ?? "");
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
 * @returns {VisualSmokeLaunchPlan}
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
	const shellEnv = process.env["SHELL"];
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

const options = parseVisualSmokeArgs(process.argv.slice(2));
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
			parseArgs: parseVisualSmokeArgs,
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
