#!/usr/bin/env node

import assert from "node:assert/strict";
import {
	NATIVE_COMPATIBILITY_TEST_FILES,
	qualifySelectedHost,
	runCompatibilityCommand,
} from "./ci-compatibility-phases.mjs";
import {
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { hash } from "node:crypto";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * @typedef {{
 *   version: string;
 *   packageDir: string;
 *   index: string;
 *   cli: string;
 *   provenance?: Record<string, unknown>;
 * }} SelectedHost
 */

/**
 * @typedef {{
 *   isolatedEnvironment: (root: string) => NodeJS.ProcessEnv;
 * }} AutomationWorkspaceModule
 */

/**
 * @typedef {{
 *   writeJson: (path: string, value: unknown) => void;
 * }} AutomationJsonIoModule
 */

/**
 * @typedef {{
 *   prepareHost: (
 *     dir: string,
 *     kind: string,
 *     versionOrPackage: string,
 *     env: NodeJS.ProcessEnv,
 *   ) => Promise<{ version: string; packageDir: string; index?: string | undefined; cli?: string | undefined; provenance: Record<string, unknown> }>;
 *   selectDevelopmentHost: (
 *     sourceDir: string,
 *     host: { version: string; packageDir: string; index?: string | undefined; cli?: string | undefined; provenance: Record<string, unknown> },
 *     env: NodeJS.ProcessEnv,
 *   ) => Promise<SelectedHost>;
 * }} AutomationHostsModule
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isObjectLike(value) {
	return typeof value === "object" && value !== null;
}

/**
 * @param {unknown} value
 * @returns {value is (...args: unknown[]) => unknown}
 */
function isCallable(value) {
	return typeof value === "function";
}

/**
 * @param {unknown} value
 * @returns {value is { version: string; packageDir: string; index?: string | undefined; cli?: string | undefined; provenance: Record<string, unknown> }}
 */
function isPreparedHost(value) {
	return (
		isRecord(value) &&
		typeof value["version"] === "string" &&
		typeof value["packageDir"] === "string" &&
		(value["index"] === undefined || typeof value["index"] === "string") &&
		(value["cli"] === undefined || typeof value["cli"] === "string") &&
		isRecord(value["provenance"])
	);
}

/**
 * @param {unknown} value
 * @returns {value is SelectedHost}
 */
function isSelectedHost(value) {
	return (
		isRecord(value) &&
		typeof value["version"] === "string" &&
		typeof value["packageDir"] === "string" &&
		typeof value["index"] === "string" &&
		typeof value["cli"] === "string"
	);
}

/**
 * @param {unknown} error
 * @returns {Error}
 */
function toError(error) {
	return error instanceof Error ? error : new Error(String(error));
}

/**
 * @param {string} source
 * @param {string} gitExtension
 * @param {readonly string[]} files
 * @returns {{ path: string; sha256: string }[]}
 */
function snapshotWorkingTreeFiles(source, gitExtension, files) {
	/** @type {{ path: string; sha256: string }[]} */
	const manifest = [];
	for (const file of new Set(files)) {
		// Exclude local state even when accidentally tracked or symlinked.
		if (
			file
				.split("/")
				.some(
					(part) =>
						["node_modules", ".git", ".pi", ".debug", ".artifacts", "dist", "coverage"].includes(part) ||
						part.startsWith(".env"),
				)
		) {
			continue;
		}
		const from = join(source, file);
		if (!existsSync(from)) {
			continue;
		} // tracked deletion
		assert.ok(lstatSync(from).isFile(), `Snapshot requires regular files: ${file}`);
		const to = join(gitExtension, file);
		mkdirSync(dirname(to), { recursive: true });
		copyFileSync(from, to);
		manifest.push({ path: file, sha256: hash("sha256", readFileSync(to), "hex") });
	}
	return manifest;
}

/**
 * @param {string} cwd
 * @param {string} jsonText
 * @returns {string}
 */
function readPackedTarballFilename(cwd, jsonText) {
	/** @type {unknown} */
	const parsed = JSON.parse(jsonText);
	assert.ok(isObjectLike(parsed), "npm pack --json must return an object or array");
	const packed = Object.values(parsed);
	assert.equal(packed.length, 1);
	const entry = packed[0];
	assert.ok(isRecord(entry) && typeof entry["filename"] === "string", "npm pack --json entry missing filename");
	return join(cwd, entry["filename"]);
}

/**
 * @param {string} filePath
 * @returns {Promise<AutomationWorkspaceModule>}
 */
async function loadAutomationWorkspace(filePath) {
	/** @type {unknown} */
	const mod = await import(pathToFileURL(filePath).href);
	assert.ok(isRecord(mod), `Invalid automation workspace module: ${filePath}`);
	const isolatedEnvironmentFn = mod["isolatedEnvironment"];
	assert.ok(isCallable(isolatedEnvironmentFn), `Invalid automation workspace module: ${filePath}`);
	return {
		isolatedEnvironment: (rootDir) => {
			const result = isolatedEnvironmentFn(rootDir);
			assert.ok(isRecord(result), "isolatedEnvironment must return an env object");
			/** @type {NodeJS.ProcessEnv} */
			const envRecord = {};
			for (const [key, value] of Object.entries(result)) {
				if (typeof value === "string") {
					envRecord[key] = value;
				}
			}
			return envRecord;
		},
	};
}

/**
 * @param {string} filePath
 * @returns {Promise<AutomationJsonIoModule>}
 */
async function loadAutomationJsonIo(filePath) {
	/** @type {unknown} */
	const mod = await import(pathToFileURL(filePath).href);
	assert.ok(isRecord(mod), `Invalid automation json-io module: ${filePath}`);
	const writeJsonFn = mod["writeJson"];
	assert.ok(isCallable(writeJsonFn), `Invalid automation json-io module: ${filePath}`);
	return {
		writeJson: (targetPath, value) => {
			writeJsonFn(targetPath, value);
		},
	};
}

/**
 * @param {string} filePath
 * @returns {Promise<AutomationHostsModule>}
 */
async function loadAutomationHosts(filePath) {
	/** @type {unknown} */
	const mod = await import(pathToFileURL(filePath).href);
	assert.ok(isRecord(mod), `Invalid automation hosts module: ${filePath}`);
	const prepareHostFn = mod["prepareHost"];
	const selectDevelopmentHostFn = mod["selectDevelopmentHost"];
	assert.ok(
		isCallable(prepareHostFn) && isCallable(selectDevelopmentHostFn),
		`Invalid automation hosts module: ${filePath}`,
	);
	return {
		prepareHost: async (dir, kind, versionOrPackage, envArg) => {
			const result = await prepareHostFn(dir, kind, versionOrPackage, envArg);
			assert.ok(isPreparedHost(result), "prepareHost returned an invalid host descriptor");
			return result;
		},
		selectDevelopmentHost: async (sourceDir, host, envArg) => {
			const result = await selectDevelopmentHostFn(sourceDir, host, envArg);
			assert.ok(isSelectedHost(result), "selectDevelopmentHost returned an invalid host descriptor");
			return result;
		},
	};
}

/**
 * @returns {never}
 */
function printHelpAndExit() {
	/** @type {unknown} */
	const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
	assert.ok(
		isRecord(packageJson) &&
			isRecord(packageJson["devDependencies"]) &&
			typeof packageJson["devDependencies"]["@earendil-works/pi-coding-agent"] === "string",
		"package.json missing @earendil-works/pi-coding-agent devDependency",
	);
	const piFloor = packageJson["devDependencies"]["@earendil-works/pi-coding-agent"];
	console.log(`Usage: node scripts/ci-compatibility.mjs --automation PATH [--official-version VERSION] [--fork-ref SHA] [--select-only]
CI resolves latest stable official Pi and maintained fork main once; supplied identities stay frozen.
--select-only installs the selected official graph for subsequent native platform checks and keeps
              its temporary host directory, which node_modules links into.

Manual qualification: node scripts/ci-compatibility.mjs [--working-tree] [--official-only] [--versions ${piFloor}]
Default manual invocation requires a clean checkout and checks official latest and current fork offline.
--working-tree  Build an isolated snapshot of tracked and nonignored new files, without committing.
--official-only Skip the fork clone/build.
--versions      Select exact official releases (manual default: latest).
Manual selection flags cannot be combined with --automation.

Examples:
  node scripts/ci-compatibility.mjs --automation ../automation
  node scripts/ci-compatibility.mjs --working-tree --official-only --versions ${piFloor}
Exit codes: 0 success/help; 1 qualification or invalid argument failure.`);
	process.exit(0);
}

/**
 * @param {readonly string[]} argv
 * @param {{ versions: string[] | undefined; automation: string | undefined }} parsed
 * @returns {void}
 */
function validateSelectionFlags(argv, parsed) {
	if (parsed.automation !== undefined) {
		assert.ok(
			parsed.versions === undefined && !argv.includes("--working-tree") && !argv.includes("--official-only"),
			"Manual selection flags cannot be combined with --automation",
		);
		return;
	}
	assert.ok(
		!argv.some((arg) => ["--official-version", "--fork-ref", "--select-only"].includes(arg)),
		"Pass --automation with the pinned shared helpers for CI selection",
	);
}

/**
 * @param {string} flag
 * @param {string} value
 * @param {{ versions: string[] | undefined; automation: string | undefined; officialVersion: string; forkRef: string }} parsed
 * @returns {void}
 */
function applyValueFlag(flag, value, parsed) {
	if (flag === "--versions" && /^\d+\.\d+\.\d+(,\d+\.\d+\.\d+)*$/.test(value)) {
		parsed.versions = value.split(",");
	} else if (flag === "--automation" && value !== "" && !value.startsWith("--")) {
		parsed.automation = resolve(value);
	} else if (flag === "--official-version" && /^(latest|\d+\.\d+\.\d+)$/.test(value)) {
		parsed.officialVersion = value;
	} else if (flag === "--fork-ref" && /^(main|[a-f0-9]{40})$/.test(value)) {
		parsed.forkRef = value;
	} else {
		throw new Error(`Invalid argument: ${flag}. Use --help.`);
	}
}

/**
 * @param {readonly string[]} argv
 * @returns {{ versions: string[] | undefined; automation: string | undefined; officialVersion: string; forkRef: string }}
 */
function parseCliArgs(argv) {
	if (argv.includes("--help") || argv.includes("-h")) {
		printHelpAndExit();
	}
	/** @type {{ versions: string[] | undefined; automation: string | undefined; officialVersion: string; forkRef: string }} */
	const parsed = { versions: undefined, automation: undefined, officialVersion: "latest", forkRef: "main" };
	for (let index = 0; index < argv.length; index++) {
		const current = argv[index];
		if (current === undefined) {
			break;
		}
		if (["--working-tree", "--official-only", "--select-only"].includes(current)) {
			continue;
		}
		const next = argv[index + 1];
		if (next === undefined) {
			throw new Error(`Invalid argument: ${current}. Use --help.`);
		}
		index += 1;
		applyValueFlag(current, next, parsed);
	}
	validateSelectionFlags(argv, parsed);
	return parsed;
}

const args = process.argv.slice(2);
const { versions: parsedVersions, automation, officialVersion, forkRef } = parseCliArgs(args);
const source = process.cwd();
// Native host tests create nested sockets; keep the POSIX root short.
const root = mkdtempSync(join("/tmp", "pc-"));
/** @type {NodeJS.ProcessEnv} */
let env = {};
let keepHost = false;
const shutdown = new AbortController();
/**
 * @param {NodeJS.Signals} signal
 * @returns {void}
 */
function interrupt(signal) {
	if (shutdown.signal.aborted) {
		return;
	}
	process.exitCode = signal === "SIGINT" ? 130 : 143;
	shutdown.abort();
}
process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);

/**
 * @returns {Promise<void>}
 */
async function prepareEnvironment() {
	if (automation !== undefined) {
		const { isolatedEnvironment } = await loadAutomationWorkspace(join(automation, "scripts/workspace.mjs"));
		env = { ...isolatedEnvironment(root), PI_CURSOR_SETTING_SOURCES: "none" };
	} else {
		const home = join(root, "home");
		mkdirSync(home);
		mkdirSync(join(root, "tmp"));
		const userConfig = join(root, "user.npmrc");
		const globalConfig = join(root, "global.npmrc");
		writeFileSync(userConfig, "");
		writeFileSync(globalConfig, "");
		env = {
			PATH: `${dirname(process.execPath)}${delimiter}${process.env["PATH"] ?? ""}`,
			HOME: home,
			XDG_CONFIG_HOME: home,
			TMPDIR: join(root, "tmp"),
			PI_CODING_AGENT_DIR: join(home, "agent"),
			PI_OFFLINE: "1",
			PI_SKIP_VERSION_CHECK: "1",
			PI_CURSOR_SETTING_SOURCES: "none",
			GIT_TERMINAL_PROMPT: "0",
			CI: "true",
			npm_config_registry: "https://registry.npmjs.org",
			npm_config_cache: process.env["npm_config_cache"] ?? join(root, "npm-cache"),
			npm_config_audit: "false",
			npm_config_fund: "false",
			npm_config_userconfig: userConfig,
			npm_config_globalconfig: globalConfig,
		};
	}
}

/**
 * @param {string} command
 * @param {readonly string[]} commandArgs
 * @param {string} [cwd]
 * @param {boolean} [capture]
 * @param {NodeJS.ProcessEnv} [commandEnv]
 * @returns {Promise<string>}
 */
async function run(command, commandArgs, cwd = source, capture = false, commandEnv = env) {
	console.log(`$ ${command} ${commandArgs.join(" ")}`);
	const result = await runCompatibilityCommand(command, commandArgs, {
		signal: shutdown.signal,
		cwd,
		env: commandEnv,
		stdio: capture ? "pipe" : "inherit",
		maxBuffer: 8 * 1024 * 1024,
	});
	if (result.error !== undefined) {
		throw toError(result.error);
	}
	assert.equal(result.status, 0, `${command} failed: ${result.stderr}`);
	return result.stdout;
}

/**
 * @param {string} fork
 * @returns {Promise<string>}
 */
async function buildFork(fork) {
	const forkSha = (await run("git", ["rev-parse", "HEAD"], fork, true)).trim();
	assert.match(forkSha, /^[a-f0-9]{40}$/);
	console.log(`Fork host: fitchmultz/pi@${forkSha}`);
	await run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], fork);
	await run("npm", ["run", "hydrate:model-data"], fork);
	await run("npm", ["run", "build:offline"], fork);
	return forkSha;
}

/**
 * @param {string} host
 * @returns {{ cli: string; version: string }}
 */
function hostCli(host) {
	/** @type {unknown} */
	const manifest = JSON.parse(readFileSync(join(host, "package.json"), "utf8"));
	assert.ok(isRecord(manifest), `Invalid package.json in ${host}`);
	assert.equal(manifest["name"], "@earendil-works/pi-coding-agent");
	assert.ok(isRecord(manifest["bin"]) && typeof manifest["bin"]["pi"] === "string");
	assert.ok(typeof manifest["version"] === "string");
	const cli = join(host, manifest["bin"]["pi"]);
	assert.ok(existsSync(cli), `Missing Pi CLI: ${cli}`);
	return { cli, version: manifest["version"] };
}

/**
 * @param {string} label
 * @param {string} host
 * @param {string} extension
 * @returns {Promise<void>}
 */
async function probe(label, host, extension) {
	const { cli, version } = hostCli(host);
	const probeHome = join(root, `probe-${label}`);
	mkdirSync(probeHome);
	const input =
		[
			{ id: "models", type: "get_available_models" },
			{ id: "commands", type: "get_commands" },
		]
			.map((item) => JSON.stringify(item))
			.join("\n") + "\n";
	const result = await runCompatibilityCommand(
		process.execPath,
		[
			cli,
			"--offline",
			"--mode",
			"rpc",
			"--no-session",
			"--no-extensions",
			"--no-skills",
			"--no-prompt-templates",
			"--no-context-files",
			"--no-themes",
			"--no-approve",
			"-e",
			extension,
		],
		{
			signal: shutdown.signal,
			cwd: probeHome,
			env: { ...env, HOME: probeHome, XDG_CONFIG_HOME: probeHome, PI_CODING_AGENT_DIR: join(probeHome, "agent") },
			input,
			timeout: 30_000,
			maxBuffer: 8 * 1024 * 1024,
		},
	);
	if (result.error !== undefined) {
		throw toError(result.error);
	}
	assert.equal(result.status, 0, `${label}: Pi exited with ${result.status ?? "null"}: ${result.stderr}`);
	/** @type {unknown[]} */
	const events = result.stdout
		.trim()
		.split("\n")
		.filter(Boolean)
		.map((line) => {
			/** @type {unknown} */
			const parsed = JSON.parse(line);
			return parsed;
		});
	assert.deepEqual(
		events.filter((event) => isRecord(event) && event["type"] === "extension_error"),
		[],
		`${label}: extension load failed`,
	);
	assert.ok(
		!events.some((event) => isRecord(event) && event["type"] === "agent_start"),
		`${label}: unexpected model turn`,
	);
	const modelsEvent = events.find((event) => isRecord(event) && event["id"] === "models");
	const commandsEvent = events.find((event) => isRecord(event) && event["id"] === "commands");
	assert.ok(isRecord(modelsEvent) && modelsEvent["success"] === true, `${label}: model query failed`);
	assert.ok(isRecord(commandsEvent) && commandsEvent["success"] === true, `${label}: command query failed`);
	assert.ok(
		isRecord(modelsEvent["data"]) &&
			Array.isArray(modelsEvent["data"]["models"]) &&
			modelsEvent["data"]["models"].some((model) => isRecord(model) && model["provider"] === "cursor"),
		`${label}: Cursor models missing`,
	);
	assert.ok(
		isRecord(commandsEvent["data"]) &&
			Array.isArray(commandsEvent["data"]["commands"]) &&
			commandsEvent["data"]["commands"].some(
				(command) => isRecord(command) && command["name"] === "cursor-refresh-models",
			),
		`${label}: Cursor extension command missing`,
	);
	console.log(`${label}: Pi ${version}, Cursor extension loaded without a model turn`);
}

/**
 * @param {string} sourceDir
 * @param {string} gitExtension
 * @returns {Promise<void>}
 */
async function prepareWorkingTreeExtension(sourceDir, gitExtension) {
	mkdirSync(gitExtension);
	const sourceFiles = async () =>
		(await run("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], sourceDir, true))
			.split("\0")
			.filter(Boolean);
	const files = await sourceFiles();
	const manifest = snapshotWorkingTreeFiles(sourceDir, gitExtension, files);
	/** @type {unknown} */
	const currentFiles = await sourceFiles();
	assert.deepEqual(currentFiles, files, "Source inventory changed while snapshotting; retry once edits stop");
	for (const file of manifest) {
		if (hash("sha256", readFileSync(join(sourceDir, file.path)), "hex") !== file.sha256) {
			assert.fail(`Source changed while snapshotting: ${file.path}`);
		}
	}
	console.log(
		`Exact working-tree snapshot SHA256: ${hash("sha256", JSON.stringify(manifest), "hex")} (${manifest.length} files)`,
	);
	await run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], gitExtension);
	await run("npm", ["run", "build"], gitExtension);
}

/** @param {string} tarball */
async function installPackedExtension(tarball) {
	const consumer = join(root, "npm-consumer");
	await run("npm", [
		"install",
		"--prefix",
		consumer,
		"--omit=dev",
		"--ignore-scripts",
		"--no-audit",
		"--no-fund",
		tarball,
	]);
	return join(consumer, "node_modules", "pi-cursor-sdk");
}

try {
	await prepareEnvironment();
	if (automation !== undefined) {
		const { prepareHost, selectDevelopmentHost } = await loadAutomationHosts(join(automation, "scripts/hosts.mjs"));
		const { writeJson } = await loadAutomationJsonIo(join(automation, "scripts/json-io.mjs"));
		const automationRelative = relative(source, automation);
		const sourcePaths = automationRelative.startsWith("..") ? [] : ["--", ".", `:(exclude)${automationRelative}`];
		assert.equal(
			await run("git", ["status", "--porcelain", ...sourcePaths], source, true),
			"",
			"Clean checkout required before compatibility qualification",
		);
		const official = await prepareHost(join(root, "official"), "official", officialVersion, env);
		const selected = await selectDevelopmentHost(source, official, env);
		const evidenceDir = process.env["PI_COMPAT_EVIDENCE_DIR"];
		const evidence =
			evidenceDir !== undefined && evidenceDir !== "" ? evidenceDir : join(source, ".artifacts", "ci-compatibility");
		mkdirSync(evidence, { recursive: true });
		writeJson(join(evidence, "official.json"), { provenance: official.provenance, ...selected });
		Object.assign(env, {
			PI_COMPAT_HOST: "official",
			PI_COMPAT_EXPECTED_VERSION: selected.version,
			PI_COMPAT_EXPECTED_PACKAGE_DIR: selected.packageDir,
			PI_PACKAGE_DIR: selected.packageDir,
			PI_HOST_INDEX: selected.index,
			PI_HOST_CLI: selected.cli,
		});
		if (args.includes("--select-only")) {
			keepHost = true;
			console.log(`Selected official Pi ${selected.version} for native platform checks (host kept at ${root}).`);
		} else {
			await qualifySelectedHost((cmd, cmdArgs) => run(cmd, cmdArgs).then(() => undefined));
			await run("npm", ["run", "check:static:built"]);
			// Retain latest-SDK emit, but pack the reviewed locked runtime bundle.
			await run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]);
			assert.ok(
				typeof official.cli === "string" &&
					official.cli.length > 0 &&
					typeof official.index === "string" &&
					official.index.length > 0,
				"prepareHost returned invalid official host index/cli",
			);
			Object.assign(env, {
				PI_COMPAT_EXPECTED_PACKAGE_DIR: official.packageDir,
				PI_PACKAGE_DIR: official.packageDir,
				PI_HOST_INDEX: official.index,
				PI_HOST_CLI: official.cli,
			});
			// npm 11 returns an array; npm 12 keys the same records by package name.
			const tarball = readPackedTarballFilename(
				root,
				await run("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", root], source, true),
			);
			const npmExtension = await installPackedExtension(tarball);
			const gitExtension = join(root, "git-consumer");
			await run("git", ["clone", "--no-hardlinks", "--quiet", source, gitExtension]);
			await run("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], gitExtension);
			await probe(`official-${official.version}`, official.packageDir, npmExtension);
			await probe("official-git", official.packageDir, gitExtension);
			const preparedFork = process.env["PI_COMPAT_FORK_PACKAGE"];
			const forkPackages =
				preparedFork !== undefined && preparedFork !== "" ? preparedFork : join(root, "fork-package");
			if (preparedFork === undefined || preparedFork === "") {
				const fork = join(root, "fork");
				await run("git", ["init", "--quiet", fork]);
				await run("git", ["-C", fork, "remote", "add", "origin", "https://github.com/fitchmultz/pi.git"]);
				await run("git", ["-C", fork, "fetch", "--depth", "1", "origin", forkRef]);
				await run("git", ["-C", fork, "checkout", "--detach", "--quiet", "FETCH_HEAD"]);
				const forkSha = await buildFork(fork);
				await run(process.execPath, [join(automation, "scripts/pack-fork.mjs"), fork, forkPackages, forkSha], fork);
			}
			const forkHost = await prepareHost(join(root, "fork-host"), "fork", forkPackages, env);
			if (forkRef !== "main") {
				assert.equal(forkHost.provenance["ref"], forkRef, "Unexpected fork artifact");
			}
			const forkSelected = await selectDevelopmentHost(source, forkHost, env);
			writeJson(join(evidence, "fork.json"), { provenance: forkHost.provenance, ...forkSelected });
			Object.assign(env, {
				PI_COMPAT_HOST: "fork",
				PI_COMPAT_EXPECTED_VERSION: forkSelected.version,
				PI_COMPAT_EXPECTED_PACKAGE_DIR: forkSelected.packageDir,
				PI_PACKAGE_DIR: forkSelected.packageDir,
				PI_HOST_INDEX: forkSelected.index,
				PI_HOST_CLI: forkSelected.cli,
			});
			await qualifySelectedHost((cmd, cmdArgs) => run(cmd, cmdArgs).then(() => undefined));
			await probe("fork-npm", forkHost.packageDir, npmExtension);
			await probe("fork-git", forkHost.packageDir, gitExtension);
			console.log("Official Pi and the current fork load both installed Cursor extension forms offline.");
		}
	} else {
		if (!args.includes("--working-tree")) {
			assert.equal(
				await run("git", ["status", "--porcelain"], source, true),
				"",
				"Clean checkout required (use --working-tree for authorized uncommitted changes)",
			);
		}
		let versions = parsedVersions;
		if (versions === undefined) {
			/** @type {unknown} */
			const latest = JSON.parse(
				await run("npm", ["view", "@earendil-works/pi-coding-agent", "dist-tags.latest", "--json"], source, true),
			);
			assert.ok(
				typeof latest === "string" && /^\d+\.\d+\.\d+$/.test(latest),
				"Official Pi latest must be a stable release",
			);
			versions = [latest];
		}
		const gitExtension = join(root, "git-consumer");
		if (args.includes("--working-tree")) {
			await prepareWorkingTreeExtension(source, gitExtension);
		} else {
			await run("git", ["clone", "--no-hardlinks", "--quiet", source, gitExtension]);
			await run("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], gitExtension);
		}
		// npm 11 returns an array; npm 12 keys the same records by package name.
		const tarball = readPackedTarballFilename(
			root,
			await run(
				"npm",
				["pack", "--ignore-scripts", "--json", "--pack-destination", root],
				args.includes("--working-tree") ? gitExtension : source,
				true,
			),
		);
		const npmExtension = await installPackedExtension(tarball);
		for (const version of new Set(versions)) {
			const hostRoot = join(root, `official-${version}`);
			await run("npm", [
				"install",
				"--prefix",
				hostRoot,
				"--omit=dev",
				"--ignore-scripts",
				"--no-audit",
				"--no-fund",
				`@earendil-works/pi-coding-agent@${version}`,
			]);
			const host = join(hostRoot, "node_modules", "@earendil-works", "pi-coding-agent");
			await probe(`official-${version}`, host, npmExtension);
			if (args.includes("--working-tree")) {
				const nativeEnv = { ...env, PI_CURSOR_TEST_HOST: join(host, "dist", "index.js") };
				await run(process.execPath, ["--test", ...NATIVE_COMPATIBILITY_TEST_FILES], gitExtension, false, nativeEnv);
			}
		}
		if (!args.includes("--official-only")) {
			const fork = join(root, "fork");
			await run("git", [
				"clone",
				"--depth",
				"1",
				"--branch",
				"main",
				"--quiet",
				"https://github.com/fitchmultz/pi.git",
				fork,
			]);
			await buildFork(fork);
			const forkHost = join(fork, "packages", "coding-agent");
			await probe("fork-npm", forkHost, npmExtension);
			await probe("fork-git", forkHost, gitExtension);
		}
		console.log("Selected compatibility qualification passed offline.");
	}
} catch (error) {
	if (!shutdown.signal.aborted) {
		throw error;
	}
} finally {
	process.off("SIGINT", interrupt);
	process.off("SIGTERM", interrupt);
	// The selected development graph links into the prepared host, so later native steps need it.
	if (!keepHost || shutdown.signal.aborted) {
		rmSync(root, { recursive: true, force: true });
	}
}
