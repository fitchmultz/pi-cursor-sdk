#!/usr/bin/env node
/**
 * Remote live suite runner for platform smoke.
 *
 * Runs inside a Crabbox target. It installs the packed extension into a
 * run-scoped pi agent dir, drives pi through node-pty, and prints a
 * base64 artifact bundle for the host-side platform-smoke runner to unpack and
 * render.
 */

import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { describeProcessExit } from "../lib/cursor-child-process.mjs";
import { redactSecrets, writePlatformArtifactBundle } from "./artifacts.mjs";
import {
	collectJsonlToolResults,
	matchesJsonlResult,
	loadJsonRecord,
	nonEmpty,
	jsonlHasAssistantFinalTextMarker,
} from "./jsonl-text.mjs";
import { getScenario, renderPrompt } from "./scenarios.mjs";

/** @typedef {NonNullable<ReturnType<typeof getScenario>>} Scenario */
/** @typedef {Scenario["finalMarker"]} Marker */
/** @typedef {{quit:number,interrupt:number}} Grace */
/** @typedef {{kind:"exited",exitCode:number,signal:number|null}|{kind:"not-observed"}} PtyExit */
/** @typedef {{type:string,elapsedMs:number,[field:string]:unknown}} PtyEvent */
const DEFAULT_MODEL = "cursor/grok-4.6";
const DEFAULT_WAIT_MS = 240_000;
const SESSION_JSONL_WAIT_MS = 60_000;
const COLS = 150;
const ROWS = 45;

/**
 * @param {string} path
 * @param {string|null|undefined} text
 */
function writeRedactedTextFile(path, text) {
	writeFileSync(path, redactSecrets(text ?? ""));
}

/** @param {{stderr:string|null,error?:Error | undefined}} result */
function loggedStderr(result) {
	return result.stderr ?? result.error?.message ?? "";
}
function usage() {
	console.log(`Run one live platform-smoke suite inside a Crabbox target.

Usage:
  node scripts/platform-smoke/live-suite-runner.mjs --suite SUITE --target TARGET [options]

Options:
  --suite <name>      Required suite name.
  --target <name>     Required target name.
  --model <id>        Cursor model id. Default: ${DEFAULT_MODEL}.
  --package-name <n>  Packed package name. Default: pi-cursor-sdk.
  --out-dir <dir>     Remote artifact dir. Default: .platform-smoke-runs/live-<suite>-<timestamp>.
  --prep-dir <dir>    Optional shared packed-install prep dir reused by live suites on one target.
  --prepare-only      Prepare/reuse --prep-dir and print the packed package path without a live run.
  --wait-ms <ms>      Max wait for final marker. Default: ${DEFAULT_WAIT_MS}.
  -h, --help          Show help.
`);
}

/**
 * @param {string} message
 * @param {number} [code]
 * @returns {never}
 */
function fail(message, code = 2) {
	console.error(`[platform-live] ${message}`);
	process.exit(code);
}

/** @param {string[]} argv */
function parseFlags(argv) {
	/** @type {{model:string,packageName:string,waitMs:number,suite?:string,target?:string,outDir?:string,prepDir?:string,help?:boolean,prepareOnly?:boolean}} */
	const out = { model: DEFAULT_MODEL, packageName: "pi-cursor-sdk", waitMs: DEFAULT_WAIT_MS };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i] ?? "";
		if (arg === "-h" || arg === "--help") {
			out.help = true;
			continue;
		}
		const next = () => {
			const value = argv[++i];
			if (value === undefined || value.length === 0) {
				fail(`${arg} requires a value`);
			}
			return value;
		};
		switch (arg) {
			case "--suite":
				out.suite = next();
				break;
			case "--target":
				out.target = next();
				break;
			case "--model":
				out.model = next();
				break;
			case "--package-name":
				out.packageName = next();
				break;
			case "--out-dir":
				out.outDir = resolve(next());
				break;
			case "--prep-dir":
				out.prepDir = resolve(next());
				break;
			case "--prepare-only":
				out.prepareOnly = true;
				break;
			case "--wait-ms":
				out.waitMs = Number(next());
				break;
			default:
				fail(`unknown argument: ${arg}`);
		}
	}
	return out;
}
/** @param {string[]} argv
 * @returns {{kind:"help"} | {kind:"prepare",prepDir:string,packageName:string} | {kind:"run",suite:string,target:string,model:string,packageName:string,outDir:string,waitMs:number,prepDir?:string}}
 */
function parseArgs(argv) {
	const out = parseFlags(argv);
	if (out.help === true) {
		return { kind: "help" };
	}
	if (out.prepareOnly !== true && out.suite === undefined) {
		fail("--suite is required");
	}
	if (out.target === undefined) {
		fail("--target is required");
	}
	if (out.prepareOnly === true && out.prepDir === undefined) {
		fail("--prepare-only requires --prep-dir");
	}
	if (!Number.isSafeInteger(out.waitMs) || out.waitMs <= 0) {
		fail("--wait-ms must be a positive integer");
	}
	if (out.prepareOnly === true && out.prepDir !== undefined) {
		return { kind: "prepare", prepDir: out.prepDir, packageName: out.packageName };
	}
	if (out.suite === undefined) {
		fail("--suite is required");
	}
	return {
		kind: "run",
		...out,
		suite: out.suite,
		target: out.target,
		outDir: out.outDir ?? resolve(".platform-smoke-runs", `live-${out.suite}-${Date.now()}`),
	};
}

/**
 * @param {string} logDir
 * @param {string} label
 * @param {string} command
 * @param {string[]} args
 * @param {{cwd?:string,env?:NodeJS.ProcessEnv,timeout?:number}} [options]
 */
function runLogged(logDir, label, command, args, options = {}) {
	const startedAt = Date.now();
	const result = spawnSync(command, args, {
		cwd: options.cwd ?? process.cwd(),
		env: options.env ?? process.env,
		encoding: "utf8",
		shell: false,
		timeout: options.timeout ?? 300_000,
	});
	const safeLabel = label.replace(/[^A-Za-z0-9_.-]+/g, "-");
	writeRedactedTextFile(join(logDir, `${safeLabel}.stdout.txt`), result.stdout);
	writeRedactedTextFile(join(logDir, `${safeLabel}.stderr.txt`), loggedStderr(result));
	writeFileSync(
		join(logDir, `${safeLabel}.json`),
		JSON.stringify(
			{
				label,
				command,
				args,
				cwd: options.cwd ?? process.cwd(),
				status: result.status,
				signal: result.signal,
				error: result.error?.message,
				elapsedMs: Date.now() - startedAt,
			},
			null,
			2,
		),
	);
	return result;
}

/**
 * @param {{status:number|null,stdout?:string|null,stderr?:string|null,error?:Error|undefined}} result
 * @param {string} label
 */
function requireOk(result, label) {
	if (result.status !== 0) {
		throw new Error(
			`${label} exited ${result.status ?? "null"}: ${([result.stderr, result.stdout, result.error?.message].find(nonEmpty) ?? "").slice(-1000)}`,
		);
	}
}

function resolvePiCli() {
	const local = resolve(process.cwd(), "node_modules", ".bin", "pi");
	return existsSync(local) ? local : "pi";
}

function hasInstalledDependencies() {
	return (
		existsSync(resolve(process.cwd(), "node_modules", ".package-lock.json")) &&
		existsSync(resolve(process.cwd(), "node_modules", ".bin", "pi"))
	);
}

/** @param {string} logDir */
function prepareNodePty(logDir) {
	// node-pty 1.1.0 ships no Linux prebuild. Build only the already allowlisted addon, and only for live PTY runs.
	if (
		process.platform === "linux" &&
		!existsSync(resolve(process.cwd(), "node_modules", "node-pty", "build", "Release", "pty.node"))
	) {
		const rebuild = runLogged(logDir, "node-pty-rebuild", "npm", ["rebuild", "node-pty"]);
		requireOk(rebuild, "npm rebuild node-pty");
	}
	const candidates = [
		resolve(process.cwd(), "node_modules", "node-pty", "build", "Release", "spawn-helper"),
		resolve(
			process.cwd(),
			"node_modules",
			"node-pty",
			"prebuilds",
			`${process.platform}-${process.arch}`,
			"spawn-helper",
		),
	];
	/** @type {string[]} */
	const repaired = [];
	for (const candidate of candidates) {
		if (!existsSync(candidate)) {
			continue;
		}
		chmodSync(candidate, 0o755);
		repaired.push(candidate);
	}
	writeFileSync(join(logDir, "node-pty-spawn-helper.json"), JSON.stringify({ repaired }, null, 2));
}

/** @param {string} workspaceDir */
function copyFixtureWorkspace(workspaceDir) {
	mkdirSync(workspaceDir, { recursive: true });
	for (const file of ["package.json", "README.md"]) {
		writeFileSync(join(workspaceDir, file), readFileSync(resolve(process.cwd(), file)));
	}
	copyDir(resolve(process.cwd(), "src"), join(workspaceDir, "src"));
	mkdirSync(join(workspaceDir, ".debug", "platform-smoke"), { recursive: true });
}

/**
 * @param {string} src
 * @param {string} dest
 */
function copyDir(src, dest) {
	mkdirSync(dest, { recursive: true });
	for (const entry of readdirSync(src, { withFileTypes: true })) {
		const from = join(src, entry.name);
		const to = join(dest, entry.name);
		if (entry.isDirectory()) {
			copyDir(from, to);
		} else if (entry.isFile()) {
			writeFileSync(to, readFileSync(from));
		}
	}
}

/**
 * @param {string} logDir
 * @param {string} label
 * @param {string} reason
 * @param {object} [extra]
 */
function writeSkippedLog(logDir, label, reason, extra = {}) {
	const safeLabel = label.replace(/[^A-Za-z0-9_.-]+/g, "-");
	writeFileSync(join(logDir, `${safeLabel}.stdout.txt`), `skipped: ${reason}\n`);
	writeFileSync(join(logDir, `${safeLabel}.stderr.txt`), "");
	writeFileSync(join(logDir, `${safeLabel}.json`), JSON.stringify({ label, skipped: true, reason, ...extra }, null, 2));
}

/** @param {string} logDir */
function ensureTargetDependencies(logDir) {
	if (hasInstalledDependencies()) {
		writeSkippedLog(logDir, "npm-ci", "node_modules already prepared by target session");
		return;
	}
	const npmCi = runLogged(logDir, "npm-ci", "npm", ["ci", "--ignore-scripts"], { timeout: 300_000 });
	requireOk(npmCi, "npm ci");
}

/**
 * @param {string} logDir
 * @param {string} artifactDir
 * @param {string} packDir
 */
function packExtension(logDir, artifactDir, packDir) {
	const build = runLogged(logDir, "npm-build", "npm", ["run", "build"]);
	requireOk(build, "npm run build");
	const pack = runLogged(logDir, "npm-pack", "npm", ["pack", "--ignore-scripts", "--silent"], { timeout: 120_000 });
	requireOk(pack, "npm pack");
	const tarball = pack.stdout
		.trim()
		.split(/\r?\n/)
		.findLast((line) => line.length > 0);
	if (tarball === undefined || !existsSync(resolve(process.cwd(), tarball))) {
		throw new Error("npm pack did not produce a tarball");
	}
	const tarballPath = resolve(packDir, tarball);
	writeFileSync(tarballPath, readFileSync(resolve(process.cwd(), tarball)));
	rmSync(resolve(process.cwd(), tarball), { force: true });
	writeFileSync(join(artifactDir, "packed-tarball.txt"), `${tarball}\n`);
	return { tarball, tarballPath };
}
/**
 * @param {string} prepDir
 * @param {string} logDir
 * @param {string} artifactDir
 * @param {string} packageName
 */
function prepareSharedPackedInstall(prepDir, logDir, artifactDir, packageName) {
	const readyPath = join(prepDir, "ready.json");
	const ready = loadJsonRecord(readyPath);
	if (
		ready?.["packageName"] === packageName &&
		typeof ready["packagePath"] === "string" &&
		existsSync(ready["packagePath"])
	) {
		writeSkippedLog(logDir, "shared-prep", "reusing target shared packed install", {
			prepDir,
			packagePath: ready["packagePath"],
		});
		writeFileSync(
			join(artifactDir, "packed-tarball.txt"),
			`${typeof ready["tarball"] === "string" ? ready["tarball"] : ""}\n`,
		);
		return { ...ready, packagePath: ready["packagePath"] };
	}

	rmSync(prepDir, { recursive: true, force: true });
	const prepPackDir = join(prepDir, "pack");
	const prepWorkspaceDir = join(prepDir, "packed-workspace");
	for (const dir of [prepDir, prepPackDir, prepWorkspaceDir]) {
		mkdirSync(dir, { recursive: true });
	}

	ensureTargetDependencies(logDir);

	const { tarball, tarballPath } = packExtension(logDir, artifactDir, prepPackDir);

	copyFixtureWorkspace(prepWorkspaceDir);
	const npmInit = runLogged(logDir, "shared-workspace-npm-init", "npm", ["init", "-y"], {
		cwd: prepWorkspaceDir,
		timeout: 60_000,
	});
	requireOk(npmInit, "shared workspace npm init");
	const npmInstallPacked = runLogged(
		logDir,
		"shared-workspace-npm-install-packed",
		"npm",
		["install", "--ignore-scripts", "--no-save", tarballPath],
		{ cwd: prepWorkspaceDir, timeout: 180_000 },
	);
	requireOk(npmInstallPacked, "shared workspace npm install packed tarball");
	const packagePath = join(prepWorkspaceDir, "node_modules", packageName);
	if (!existsSync(packagePath)) {
		throw new Error(`packed package install did not create ${packagePath}`);
	}

	const prepared = {
		packageName,
		tarball,
		tarballPath,
		packagePath,
		preparedAt: new Date().toISOString(),
	};
	writeFileSync(readyPath, JSON.stringify(prepared, null, 2));
	return prepared;
}

/** @param {string[]} args */
function ptySpawnCommand(args) {
	const cliEntry = resolve(process.cwd(), "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");
	if (!existsSync(cliEntry)) {
		throw new Error(`Pi CLI entry not found: ${cliEntry}`);
	}
	return { file: process.execPath, args: [cliEntry, ...args] };
}

/**
 * @param {string} sessionDir
 * @param {Marker} finalMarker
 * @param {number} startedAt
 * @param {PtyEvent[]} events
 */
async function waitForSessionJsonl(sessionDir, finalMarker, startedAt, events) {
	const waitStartedAt = Date.now();
	/** @type {string[]} */
	let files = [];
	while (Date.now() - waitStartedAt < SESSION_JSONL_WAIT_MS) {
		files = findJsonlFiles(sessionDir);
		if (files.length === 0) {
			await delay(500);
			continue;
		}
		if (!nonEmpty(finalMarker)) {
			break;
		}
		for (const file of files) {
			try {
				if (jsonlHasAssistantFinalTextMarker(readFileSync(file, "utf8"), finalMarker)) {
					events.push({
						type: "session_jsonl_seen",
						elapsedMs: Date.now() - startedAt,
						files: files.length,
						finalMarker: true,
					});
					return files;
				}
			} catch {
				// Session writes can overlap the read; retry on the next tick.
			}
		}
		await delay(500);
	}
	events.push({
		type: "session_jsonl_wait_finished",
		elapsedMs: Date.now() - startedAt,
		files: files.length,
		finalMarker: false,
	});
	return files;
}

async function loadPty() {
	try {
		return await import("node-pty");
	} catch (error) {
		throw new Error(
			`node-pty is required for live visual suites: ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}
}
/**
 * @param {typeof import("node-pty")} pty
 * @param {ReturnType<typeof ptySpawnCommand>} ptyCommand
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 */
function startPty(pty, ptyCommand, cwd, env) {
	const { file, args } = ptyCommand;

	try {
		return pty.spawn(file, args, {
			name: "xterm-256color",
			cols: COLS,
			rows: ROWS,
			cwd,
			env,
		});
	} catch (error) {
		throw new Error(
			`PTY spawn failed for ${file} (exists=${String(existsSync(file))}) cwd=${cwd} (exists=${String(existsSync(cwd))}): ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}
}
/** @param {{artifactDir:string,ptyCommand:ReturnType<typeof ptySpawnCommand>,env:NodeJS.ProcessEnv,cwd:string,sessionDir:string,finalMarker:Marker,waitMs:number,abortMode:boolean,scenario:Scenario,exitGraceMs:Grace}} options */
async function runPtyPi({
	artifactDir,
	ptyCommand,
	env,
	cwd,
	sessionDir,
	finalMarker,
	waitMs,
	abortMode,
	scenario,
	exitGraceMs,
}) {
	const pty = await loadPty();
	let ansi = "";
	/** @type {PtyEvent[]} */
	const events = [];
	const startedAt = Date.now();
	const child = startPty(pty, ptyCommand, cwd, env);
	/** @type {{exitCode:number,signal?:number}|undefined} */
	let exitEvent;
	const hasExited = () => exitEvent !== undefined;
	child.onData((data) => {
		ansi += data;
		events.push({ type: "output", elapsedMs: Date.now() - startedAt, bytes: data.length });
	});
	child.onExit((event) => {
		exitEvent = event;
		events.push({ type: "exit", elapsedMs: Date.now() - startedAt, code: event.exitCode, signal: event.signal });
	});

	const responseStartOffset = 0;
	events.push({ type: "response_watch_started", elapsedMs: Date.now() - startedAt, offset: responseStartOffset });

	// How observation ended; set once by the branch that leaves the loop. Process exit is a separate
	// record (ptyExit below): evidence, an interrupt or a quit request never stands in for it.
	let observation = "wait-expired";
	let finalMarkerSeen = false;
	const abortStartedPath = join(cwd, ".debug", "platform-smoke", "abort-started.txt");
	while (Date.now() - startedAt < waitMs) {
		// PTY chunks may split an OSC-8 link. Strip the complete captured stream,
		// not individual chunks, and preserve the label between open/close links.
		const currentPlain = stripVTControlCharacters(ansi);
		const responsePlain = currentPlain.slice(responseStartOffset);
		if (nonEmpty(finalMarker) && responsePlain.includes(finalMarker)) {
			finalMarkerSeen = true;
		}
		if (
			finalMarkerSeen &&
			sessionJsonlMeetsRequirements(sessionDir, scenario) &&
			sessionJsonlHasAssistantMarker(sessionDir, finalMarker)
		) {
			await waitForSessionJsonl(sessionDir, finalMarker, startedAt, events);
			if (
				sessionJsonlMeetsRequirements(sessionDir, scenario) &&
				sessionJsonlHasAssistantMarker(sessionDir, finalMarker)
			) {
				observation = "evidence-observed";
				break;
			}
		}
		if (abortMode && existsSync(abortStartedPath)) {
			child.write("\x03");
			events.push({ type: "interrupt_sent", elapsedMs: Date.now() - startedAt });
			observation = "interrupt-sent";
			await delay(5_000);
			break;
		}
		if (exitEvent) {
			observation = "pi-exited";
			break;
		}
		await delay(500);
	}

	await shutdownPty(child, hasExited, exitGraceMs, events, startedAt);
	// Only a live pi can still persist its session; after node-pty reports exit nothing more will appear.
	if (!exitEvent) {
		await waitForSessionJsonl(sessionDir, null, startedAt, events);
	}
	await delay(1_000);
	/** @type {PtyExit} */
	const ptyExit = exitEvent
		? { kind: "exited", exitCode: exitEvent.exitCode, signal: exitEvent.signal ?? null }
		: { kind: "not-observed" };

	const plain = stripVTControlCharacters(ansi);
	writeRedactedTextFile(join(artifactDir, "terminal.ansi"), ansi);
	writeRedactedTextFile(join(artifactDir, "terminal.txt"), plain);
	writeFileSync(join(artifactDir, "pty.events.jsonl"), events.map((event) => JSON.stringify(event)).join("\n") + "\n");
	writeFileSync(join(artifactDir, "pty.exit.json"), JSON.stringify(ptyExit, null, 2));
	return { observation, ptyExit, plain };
}

// The raw receipt (live-status.json ptyExit, pty.exit.json) keeps both exitCode and signal.
/**
 * @param {import("node-pty").IPty} child
 * @param {()=>boolean} hasExited
 * @param {Grace} exitGraceMs
 * @param {PtyEvent[]} events
 * @param {number} startedAt
 */
async function shutdownPty(child, hasExited, exitGraceMs, events, startedAt) {
	/** @type {[string,string,number][]} */
	const requests = [
		["/quit\r", "quit_command_sent", exitGraceMs.quit],
		["\x04", "eof_sent", exitGraceMs.interrupt],
		["\x03", "interrupt_exit_sent", exitGraceMs.interrupt],
	];
	for (const [input, type, graceMs] of requests) {
		if (hasExited()) {
			break;
		}
		child.write(input);
		events.push({ type, elapsedMs: Date.now() - startedAt });
		const deadline = Date.now() + graceMs;
		while (!hasExited() && Date.now() < deadline) {
			await delay(Math.min(500, deadline - Date.now()));
		}
	}
	if (!hasExited()) {
		try {
			child.kill();
		} catch {
			// Only the exit event confirms termination.
		}
		events.push({ type: "kill_sent", elapsedMs: Date.now() - startedAt });
	}
}
/** @param {PtyExit} ptyExit */
function describePtyExit(ptyExit) {
	return ptyExit.kind === "exited" ? describeProcessExit(ptyExit.exitCode, ptyExit.signal) : "exit not observed";
}

// The suite's behavior requirement, reported by the state observation actually ended in.
/**
 * @param {{scenario:Scenario,abortMode:boolean,waitMs:number}} options
 * @param {{observation:string,ptyExit:PtyExit}} result
 */
function observationFailure({ scenario, abortMode, waitMs }, { observation, ptyExit }) {
	const exited = `pi exited (${describePtyExit(ptyExit)})`;
	if (abortMode) {
		if (observation === "interrupt-sent") {
			return;
		}
		return observation === "pi-exited"
			? `${exited} before the abort work-start marker appeared; no interrupt was sent`
			: `abort work-start marker did not appear within ${waitMs}ms; no interrupt was sent`;
	}
	if (!nonEmpty(scenario.finalMarker) || observation === "evidence-observed") {
		return;
	}
	const evidence = `final marker ${scenario.finalMarker} and its persisted session JSONL evidence`;
	return observation === "pi-exited"
		? `${exited} before ${evidence} were observed`
		: `${evidence} were not observed within ${waitMs}ms`;
}

/**
 * @param {string} sessionDir
 * @param {Marker} finalMarker
 */
function sessionJsonlHasAssistantMarker(sessionDir, finalMarker) {
	if (!nonEmpty(finalMarker)) {
		return true;
	}
	for (const file of findJsonlFiles(sessionDir)) {
		/** @type {string} */
		let raw;
		try {
			raw = readFileSync(file, "utf8");
		} catch {
			continue;
		}
		if (jsonlHasAssistantFinalTextMarker(raw, finalMarker)) {
			return true;
		}
	}
	return false;
}

/**
 * @param {string} sessionDir
 * @param {Scenario} scenario
 */
function sessionJsonlMeetsRequirements(sessionDir, scenario) {
	const required = scenario.requiredJSONLResults ?? [];
	if (required.length === 0) {
		return true;
	}
	const raw = findJsonlFiles(sessionDir)
		.map((file) => {
			try {
				return readFileSync(file, "utf8");
			} catch {
				return "";
			}
		})
		.join("\n");
	if (raw.trim() === "") {
		return false;
	}
	const results = collectJsonlToolResults(raw);
	return required.every((requirement) => results.some((result) => matchesJsonlResult(result, requirement)));
}

/** @param {string} root */
function findJsonlFiles(root) {
	/** @type {string[]} */
	const out = [];
	/** @param {string} dir */
	function visit(dir) {
		/** @type {import("node:fs").Dirent[]} */
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) {
				visit(path);
			} else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
				out.push(path);
			}
		}
	}
	visit(root);
	out.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
	return out;
}

/**
 * @param {string} artifactDir
 * @param {string} sessionDir
 */
function writeJsonlArtifacts(artifactDir, sessionDir) {
	const jsonlFiles = findJsonlFiles(sessionDir);
	writeRedactedTextFile(
		join(artifactDir, "session-jsonl-files.txt"),
		jsonlFiles.join("\n") + (jsonlFiles.length > 0 ? "\n" : ""),
	);
	if (jsonlFiles[0] !== undefined) {
		// The bundle boundary secret-scans structured evidence before transport.
		// Text redaction here corrupts JSON escaping and numeric fields.
		copyFileSync(jsonlFiles[0], join(artifactDir, "session.jsonl"));
	}
	return jsonlFiles;
}

/**
 * @param {string} logDir
 * @param {string} name
 */
function writeProcessSnapshot(logDir, name) {
	const startedAt = Date.now();
	const result = spawnSync("sh", ["-lc", "ps -axo pid,ppid,comm,args"], { encoding: "utf8", timeout: 30_000 });
	writeRedactedTextFile(join(logDir, `${name}.stdout.txt`), result.stdout);
	writeRedactedTextFile(join(logDir, `${name}.stderr.txt`), result.stderr);
	writeFileSync(
		join(logDir, `${name}.json`),
		JSON.stringify(
			{
				label: name,
				status: result.status,
				signal: result.signal,
				durationMs: Date.now() - startedAt,
				error: result.error?.message,
			},
			null,
			2,
		),
	);
	requireOk({ status: result.status, stderr: result.stderr, error: result.error }, `${name} snapshot`);
}

/** @param {string} logDir */
function assertNoAbortLeftover(logDir) {
	const result = runLogged(
		logDir,
		"leftover-process-check",
		"sh",
		["-lc", "if ps -axo pid,command | grep PLATFORM_ABORT_MARKER | grep -v grep; then exit 1; fi"],
		{ timeout: 30_000 },
	);
	requireOk(result, "leftover process check");
}

/**
 * @param {{scenario:Scenario,abortMode:boolean,waitMs:number}} options
 * @param {Awaited<ReturnType<typeof runPtyPi>>} ptyResult
 * @param {string[]} jsonlFiles
 * @param {string} logDir
 */
function verifyObservation(options, ptyResult, jsonlFiles, logDir) {
	const behaviorFailure = observationFailure(options, ptyResult);
	if (behaviorFailure !== undefined) {
		throw new Error(behaviorFailure);
	}
	if (options.abortMode) {
		if (ptyResult.plain.includes("SHOULD_NOT_PRINT")) {
			throw new Error("abort suite printed SHOULD_NOT_PRINT, so cancellation did not happen in time");
		}
		writeProcessSnapshot(logDir, "process-after");
		assertNoAbortLeftover(logDir);
	}
	if (ptyResult.ptyExit.kind !== "exited") {
		throw new Error("pi PTY exit was not observed after /quit, EOF, Ctrl+C and kill; pi may still be running");
	}
	if (jsonlFiles.length === 0) {
		throw new Error("no pi session JSONL artifact was written");
	}
}
export async function main(exitGraceMs = { quit: 10_000, interrupt: 5_000 }) {
	const args = parseArgs(process.argv.slice(2));
	if (args.kind === "help") {
		usage();
		return;
	}
	if (args.kind === "prepare") {
		const bootstrapDir = `${args.prepDir}-bootstrap`;
		const logDir = join(bootstrapDir, "logs");
		const artifactDir = join(bootstrapDir, "artifacts");
		mkdirSync(logDir, { recursive: true });
		mkdirSync(artifactDir, { recursive: true });
		const prep = prepareSharedPackedInstall(args.prepDir, logDir, artifactDir, args.packageName);
		console.log(`PLATFORM_PACKED_PACKAGE_PATH=${prep.packagePath}`);
		return;
	}
	const scenario = getScenario(args.suite);
	if (!scenario || scenario.promptTemplate === undefined) {
		fail(`unknown suite: ${args.suite}`);
	}
	const abortMode = args.suite === "cursor-abort-cleanup";
	const runRoot = args.outDir;
	const artifactDir = join(runRoot, "artifacts");
	const logDir = join(runRoot, "logs");
	const packDir = join(runRoot, "pack");
	const workspaceDir = join(runRoot, "test-workspace");
	const piProjectDir = join(runRoot, "pi-project");
	const packageName = args.packageName;
	const agentDir = join(runRoot, "pi-agent");
	const sessionDir = join(runRoot, "session");
	const debugDir = join(runRoot, "cursor-sdk-events");
	for (const dir of [artifactDir, logDir, packDir, workspaceDir, piProjectDir, agentDir, sessionDir, debugDir]) {
		mkdirSync(dir, { recursive: true });
	}

	let ok = false;
	/** @type {string|undefined} */
	let error;
	/** @type {{suite:string,target:string,model:string,cursorNoFast:boolean,startedAt:string,platform:string,jsonlCount?:number,observation?:string,ptyExit?:PtyExit,ok?:boolean,error?:string|undefined,finishedAt?:string}} */
	const status = {
		suite: args.suite,
		target: args.target,
		model: args.model,
		cursorNoFast: true,
		startedAt: new Date().toISOString(),
		platform: "posix",
	};
	try {
		console.log(`[platform-live] suite=${args.suite} target=${args.target} model=${args.model}`);
		copyFixtureWorkspace(workspaceDir);
		const piEnv = { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" };
		let installPath = `./node_modules/${packageName}`;
		if (args.prepDir !== undefined) {
			const prep = prepareSharedPackedInstall(args.prepDir, logDir, artifactDir, packageName);
			installPath = prep.packagePath;
		} else {
			ensureTargetDependencies(logDir);
			const { tarballPath } = packExtension(logDir, artifactDir, packDir);
			const npmInit = runLogged(logDir, "workspace-npm-init", "npm", ["init", "-y"], {
				cwd: workspaceDir,
				timeout: 60_000,
			});
			requireOk(npmInit, "workspace npm init");
			const npmInstallPacked = runLogged(
				logDir,
				"workspace-npm-install-packed",
				"npm",
				["install", "--ignore-scripts", "--no-save", tarballPath],
				{ cwd: workspaceDir, timeout: 180_000 },
			);
			requireOk(npmInstallPacked, "workspace npm install packed tarball");
		}
		prepareNodePty(logDir);
		const piCli = resolvePiCli();
		const install = runLogged(logDir, "pi-install", piCli, ["install", "--approve", "-l", installPath], {
			cwd: workspaceDir,
			env: piEnv,
			timeout: 120_000,
		});
		requireOk(install, "pi install --approve packed package directory");
		const list = runLogged(logDir, "pi-list", piCli, ["list", "--approve"], {
			cwd: workspaceDir,
			env: piEnv,
			timeout: 60_000,
		});
		requireOk(list, "pi list --approve");

		const suiteEnv = {
			...process.env,
			...scenario.env,
			PI_OFFLINE: "1",
			...(abortMode ? { PLATFORM_ABORT_MARKER: "SHOULD_NOT_PRINT" } : {}),
			PI_CODING_AGENT_DIR: agentDir,
			PI_CURSOR_SDK_EVENT_DEBUG_DIR: debugDir,
			PI_CURSOR_PI_TOOL_BRIDGE_DEBUG_FILE: join(artifactDir, "bridge-diagnostics.jsonl"),
			TERM: "xterm-256color",
		};
		if (abortMode) {
			writeProcessSnapshot(logDir, "process-before");
		}
		const prompt = renderPrompt({ ...scenario, promptTemplate: scenario.promptTemplate });
		writeFileSync(join(artifactDir, "prompt.txt"), prompt);
		const piOptions = [
			"--approve",
			"--cursor-no-fast",
			"--cursor-mode",
			"agent",
			"--model",
			args.model,
			"--session-dir",
			sessionDir,
			"--session-id",
		];
		const piArgs = [...piOptions, `platform-${args.suite}-${Date.now()}`, prompt];
		const ptyCommand = ptySpawnCommand(piArgs);
		writeFileSync(
			join(artifactDir, "pi-command.json"),
			JSON.stringify(
				{
					...ptyCommand,
					cwd: workspaceDir,
					fileExists: existsSync(ptyCommand.file),
					cwdExists: existsSync(workspaceDir),
					env: Object.fromEntries(
						Object.entries(suiteEnv).filter(
							([key]) =>
								key.startsWith("PI_CURSOR_") || key === "PI_CODING_AGENT_DIR" || key === "PI_OFFLINE" || key === "TERM",
						),
					),
				},
				null,
				2,
			),
		);
		const ptyResult = await runPtyPi({
			artifactDir,
			ptyCommand,
			env: suiteEnv,
			cwd: workspaceDir,
			sessionDir,
			finalMarker: scenario.finalMarker,
			waitMs: args.waitMs,
			exitGraceMs,
			abortMode,
			scenario,
		});
		const jsonlFiles = writeJsonlArtifacts(artifactDir, sessionDir);
		status.jsonlCount = jsonlFiles.length;
		status.observation = ptyResult.observation;
		status.ptyExit = ptyResult.ptyExit;
		const abortStartedPath = join(workspaceDir, ".debug", "platform-smoke", "abort-started.txt");
		if (abortMode && existsSync(abortStartedPath)) {
			copyFileSync(abortStartedPath, join(artifactDir, "abort-started.txt"));
		}
		verifyObservation({ scenario, abortMode, waitMs: args.waitMs }, ptyResult, jsonlFiles, logDir);
		ok = true;
	} catch (caught) {
		error = caught instanceof Error ? caught.message : String(caught);
		console.error(`[platform-live] ${error}`);
	} finally {
		status.ok = ok;
		status.error = error;
		status.finishedAt = new Date().toISOString();
		writeFileSync(join(artifactDir, "live-status.json"), JSON.stringify(status, null, 2));
		writePlatformArtifactBundle(runRoot);
	}
	if (!ok) {
		process.exitCode = 1;
	}
}

if (import.meta.main) {
	main()
		.then(() => {
			process.exit(process.exitCode ?? 0);
		})
		.catch((/** @type {unknown} */ error) => {
			console.error(error instanceof Error ? error.message : String(error));
			process.exit(1);
		});
}
