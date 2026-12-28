#!/usr/bin/env node

import { existsSync } from "node:fs";

import {
	platformSmokeSuiteEvidence,
	prunePlatformSmokeArtifacts,
	redactSecrets,
	writeLatestPlatformSmokeIndex,
} from "./platform-smoke/artifacts.mjs";

// ── helpers ────────────────────────────────────────────────────────────────
/** @import {SmokeConfig} from "./platform-smoke/crabbox-runner.mjs" */
/** @import {RunResult, TargetResult} from "./platform-smoke/artifacts.mjs" */
/** @typedef {{target:string|null,suite:string|null,command:string|null}} CliArgs */
const config = await import("../platform-smoke.config.mjs").then((module) => module.default).catch(() => null);

function printHelp() {
	const targetList = (config?.requiredTargets ?? ["macos", "ubuntu"]).join(",");
	const suiteList = (config?.requiredSuites ?? []).join(",");
	console.log(`Usage: node scripts/platform-smoke.mjs <command> [options]

Commands:
  doctor                     Run all preflight checks (no Cursor tokens)
  run --target <names>       Run one or more comma-separated targets sequentially
  run --suite <name>         Run one suite on all or specified targets
  run --target <n> --suite <n>

Options:
  --target       Comma-separated target names: ${targetList}
  --suite        Suite name: ${suiteList}
  --help, -h     Show this help

Examples:
  node scripts/platform-smoke.mjs doctor
  node scripts/platform-smoke.mjs run --target macos
  node scripts/platform-smoke.mjs run --target macos,ubuntu
  node scripts/platform-smoke.mjs run --suite platform-build
  node scripts/platform-smoke.mjs run --target macos --suite cursor-local-resume-restart
  node scripts/platform-smoke.mjs run --target macos --suite cursor-native-visual-matrix

Environment:
  PLATFORM_SMOKE_CRABBOX         Path to Crabbox binary
  CURSOR_API_KEY                 Cursor auth key (required for live suites)
  PLATFORM_SMOKE_MAC_HOST         macOS SSH host (default: localhost)
  PLATFORM_SMOKE_MAC_USER         macOS SSH user (default: $USER)
  PLATFORM_SMOKE_MAC_WORK_ROOT    macOS work root
  PLATFORM_SMOKE_UBUNTU_IMAGE     Ubuntu container image
`);
}

/**
 * @param {CliArgs} args
 * @param {string[]} argv
 * @param {number} i
 * @param {"--suite"|"--target"} arg
 */
function readOption(args, argv, i, arg) {
	const key = arg === "--suite" ? "suite" : "target";
	if (args[key] !== null) {
		throw new Error(`duplicate ${arg}`);
	}
	const value = argv[i + 1];
	if (value === undefined || value.trim() === "" || value.startsWith("-") || value === "doctor" || value === "run") {
		throw new Error(`${arg} requires a value`);
	}
	args[key] = value;
}
/** @param {CliArgs} args */
function validateCommand(args) {
	if (args.command === "doctor" && (args.target !== null || args.suite !== null)) {
		throw new Error("doctor does not accept --target or --suite");
	}
	if (args.command === null && (args.target !== null || args.suite !== null)) {
		throw new Error("--target and --suite require the run command");
	}
}
/** @param {string[]} argv */
function parseArgs(argv) {
	/** @type {CliArgs} */
	const args = { target: null, suite: null, command: null };
	let i = 2;
	while (i < argv.length) {
		const arg = argv[i] ?? "";
		if (arg === "--help" || arg === "-h") {
			return { ...args, command: "help" };
		}
		if (arg === "doctor" || arg === "run") {
			if (args.command !== null) {
				throw new Error(`${args.command === arg ? "duplicate" : "conflicting"} command token: ${arg}`);
			}
			args.command = arg;
			i++;
			continue;
		}
		if (arg === "--target" || arg === "--suite") {
			readOption(args, argv, i, arg);
			i += 2;
			continue;
		}
		throw new Error(`${arg.startsWith("-") ? "unknown option" : "unknown positional argument"}: ${arg}`);
	}
	validateCommand(args);
	return args;
}

/**
 * @param {string[]} targets
 * @param {string[]} suites
 */
function validateSelections(targets, suites) {
	if (targets.length === 0 || targets.some((target) => target.length === 0)) {
		throw new Error("--target requires nonempty target names");
	}
	if (new Set(targets).size !== targets.length) {
		throw new Error("--target contains duplicate target names");
	}
	if (suites.length === 0 || suites.some((suite) => suite.length === 0)) {
		throw new Error("--suite requires a suite name");
	}
	const allowedTargets = new Set(config?.requiredTargets ?? []);
	const allowedSuites = new Set(config?.requiredSuites ?? []);
	const badTargets = targets.filter((target) => !allowedTargets.has(target));
	const badSuites = suites.filter((suite) => !allowedSuites.has(suite));
	if (badTargets.length > 0) {
		throw new Error(`unknown target(s): ${badTargets.join(", ")}; allowed: ${[...allowedTargets].join(", ")}`);
	}
	if (badSuites.length > 0) {
		throw new Error(`unknown suite(s): ${badSuites.join(", ")}; allowed: ${[...allowedSuites].join(", ")}`);
	}
}

/** @param {TargetResult} result */
function failedSuiteResults(result) {
	if (Array.isArray(result.results)) {
		return result.results.filter((suiteResult) => !suiteResult.ok);
	}
	return result.ok ? [] : [result];
}

/**
 * @param {string} label
 * @param {string|undefined} path
 */
function formatExistingPath(label, path) {
	return path !== undefined && path.length > 0 && existsSync(path) ? `  ${label}: ${path}` : undefined;
}

/**
 * @param {RunResult[]} results
 * @param {string} artifactRoot
 */
function printFailureEvidence(results, artifactRoot) {
	/** @type {Array<{targetName:string} & (NonNullable<ReturnType<typeof platformSmokeSuiteEvidence>> | {suite:string,error:string})>} */
	const failed = [];
	for (const { targetName, result } of results) {
		let targetEvidenceCount = 0;
		for (const suiteResult of failedSuiteResults(result)) {
			const evidence = platformSmokeSuiteEvidence(suiteResult, artifactRoot);
			if (evidence) {
				targetEvidenceCount++;
				failed.push({ targetName, ...evidence });
			}
		}
		if (targetEvidenceCount === 0 && !result.ok && result.error !== undefined && result.error.length > 0) {
			failed.push({ targetName, suite: "target", error: result.error });
		}
	}
	if (failed.length === 0) {
		return;
	}
	console.log("\nFailed suite artifacts:");
	for (const item of failed) {
		console.log(`- Suite: ${item.targetName}/${item.suite ?? "undefined"}`);
		if ("error" in item) {
			console.log(`  Target error: ${item.error}`);
			continue;
		}
		const paths = item.paths;
		const lines = [
			formatExistingPath("Artifact dir", item.artifactDir),
			formatExistingPath("Assertions", paths.assertions),
			formatExistingPath("Failures", paths.failures),
			formatExistingPath("Terminal HTML", paths.terminalHtml),
			formatExistingPath("Terminal full PNG", paths.terminalFullPng),
			formatExistingPath("Terminal final viewport PNG", paths.terminalFinalViewportPng),
			formatExistingPath("Visual evidence", paths.visualEvidence),
			formatExistingPath("Session JSONL", paths.sessionJsonl),
			formatExistingPath("JSONL tool results", paths.jsonlToolResults),
			formatExistingPath("Provider/Cursor debug artifacts", paths.providerDebugRoot),
		].filter(Boolean);
		for (const line of lines) {
			console.log(line);
		}
	}
}

// ── commands ───────────────────────────────────────────────────────────────
/** @param {SmokeConfig} selectedConfig */
async function runDoctor(selectedConfig) {
	try {
		const { runDoctor: check } = await import("./platform-smoke/doctor.mjs");
		await check(selectedConfig);
	} catch (err) {
		if (err instanceof Error && "code" in err && err.code === "ERR_MODULE_NOT_FOUND") {
			console.error("doctor module not found. Is scripts/platform-smoke/doctor.mjs present?");
		} else {
			console.error("doctor failed:", err instanceof Error ? err.message : String(err));
		}
		process.exit(1);
	}
}

/**
 * @param {SmokeConfig} selectedConfig
 * @param {string} targetName
 * @param {string} suiteName
 */
async function runSuite(selectedConfig, targetName, suiteName) {
	try {
		const { runTargetSuite } = await import("./platform-smoke/targets.mjs");
		const result = await runTargetSuite(selectedConfig, targetName, suiteName);
		return result;
	} catch (err) {
		const message = redactSecrets(err instanceof Error ? err.message : String(err));
		console.error(`suite ${suiteName} on ${targetName} exception:`, message);
		return { ok: false, error: message };
	}
}

/**
 * @param {SmokeConfig} selectedConfig
 * @param {string} targetName
 * @param {string[]} suites
 */
async function runTarget(selectedConfig, targetName, suites) {
	try {
		const { runTargetSuites } = await import("./platform-smoke/targets.mjs");
		return await runTargetSuites(selectedConfig, targetName, suites);
	} catch (err) {
		const message = redactSecrets(err instanceof Error ? err.message : String(err));
		console.error(`target ${targetName} exception:`, message);
		return { ok: false, error: message };
	}
}

async function main() {
	/** @type {CliArgs} */
	let args;
	try {
		args = parseArgs(process.argv);
	} catch (err) {
		console.error(`usage error: ${err instanceof Error ? err.message : String(err)}`);
		process.exit(2);
	}

	if (args.command === null || args.command === "help") {
		printHelp();
		process.exit(args.command === "help" ? 0 : 1);
	}

	if (!config) {
		console.error("platform-smoke.config.mjs not found or failed to load");
		process.exit(1);
	}

	if (args.command === "doctor") {
		await runDoctor(config);
		return;
	}

	if (args.command === "run") {
		await runSelected(args, config);
		return;
	}
	console.error(`Unknown command: ${args.command}`);
	process.exit(1);
}
/**
 * @param {CliArgs} args
 * @param {typeof import("../platform-smoke.config.mjs").default} baseConfig
 */
async function runSelected(args, baseConfig) {
	const targets = args.target !== null ? args.target.split(",").map((s) => s.trim()) : baseConfig.requiredTargets;

	const suites = args.suite !== null ? [args.suite] : baseConfig.requiredSuites;

	try {
		validateSelections(targets, suites);
	} catch (err) {
		console.error(`usage error: ${err instanceof Error ? err.message : String(err)}`);
		process.exit(2);
	}

	const pruneResult = prunePlatformSmokeArtifacts(baseConfig.artifactRoot, baseConfig.artifactRetention);
	if (pruneResult.removed.length > 0) {
		console.log(`Pruned ${pruneResult.removed.length} old platform smoke artifact run(s) from ${pruneResult.root}`);
	}

	const shutdown = new AbortController();
	const interrupt = (/** @type {NodeJS.Signals} */ signal) => {
		if (shutdown.signal.aborted) {
			return;
		}
		process.exitCode = signal === "SIGINT" ? 130 : 143;
		shutdown.abort();
	};
	process.on("SIGINT", interrupt);
	process.on("SIGTERM", interrupt);
	const runConfig = { ...baseConfig, signal: shutdown.signal };
	const startedAt = new Date().toISOString();
	/** @type {RunResult[]} */
	const results = [];
	for (const targetName of targets) {
		console.log(`\n=== Target: ${targetName} ===`);
		const result =
			args.suite !== null
				? await runSuite(runConfig, targetName, args.suite)
				: await runTarget(runConfig, targetName, suites);
		// The target has finished its owned stop, including when the run was interrupted.
		if (shutdown.signal.aborted) {
			return;
		}
		results.push({ targetName, result });
	}
	const finishedAt = new Date().toISOString();
	const latest = writeLatestPlatformSmokeIndex(runConfig, results, {
		startedAt,
		finishedAt,
		command: {
			cwd: process.cwd(),
			targets,
			suites,
		},
	});
	console.log(`\nArtifact index: ${latest.path}`);
	const anyFailed = results.some(({ result }) => !result.ok);
	if (anyFailed) {
		printFailureEvidence(results, runConfig.artifactRoot);
		console.log("\nOne or more suites failed.");
		process.exit(1);
	}
}

main().catch((/** @type {unknown} */ err) => {
	console.error(err);
	process.exit(1);
});
