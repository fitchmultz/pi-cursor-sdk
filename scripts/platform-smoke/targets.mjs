/**
 * Target runner — real suite execution, artifact writing, and fail-through.
 *
 * Each target session: warmup → run suites → artifacts → stop.
 * Live suites execute real Cursor-backed PTY runs and fail through with artifacts.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { scanArtifactSecrets } from "./artifact-secrets.mjs";
import { resolve } from "node:path";

import {
	createSuiteDir,
	extractPlatformArtifactBundle,
	writeCommand,
	writeExitCode,
	scanArtifacts,
	scanForSecrets,
} from "./artifacts.mjs";

export { isSafePlatformBundlePath as isSafeBundlePath } from "./artifacts.mjs";
import { getScenario } from "./scenarios.mjs";
import { warmupLease, runOnLease } from "./crabbox-runner.mjs";
import { renderAll } from "./render-ansi.mjs";
import { assertRequiredCards } from "./card-detect.mjs";
import { collectVisualEvidence } from "./visual-evidence.mjs";
/** @import {SmokeConfig,CommandResult} from "./crabbox-runner.mjs" */
/** @import {LeaseSession} from "./target-runtime.mjs" */
/** @typedef {NonNullable<ReturnType<typeof getScenario>>} Scenario */
import {
	collectJsonlToolResults,
	matchesJsonlResult,
	extractFinalTextContent,
	isList,
	isRecord,
	jsonlMessages,
	jsonlRecords,
	loadJsonRecord,
	nonEmpty,
} from "./jsonl-text.mjs";
import { executeLocalResumeSuite } from "./local-resume-runner.mjs";
import { LOCAL_RESUME_SUITE_BY_NAME } from "./local-resume-suites.mjs";
import {
	bundleExtractedCheck,
	failSuite,
	failWarmup,
	fetchPlatformArtifactBundle,
	finalizeSuiteArtifacts,
	runOnLeaseWithTransientRetry,
	stopAfterSuiteError,
	stopLeaseCheck,
	stopOwnedLease,
	withTargetLease,
	writeRedactedFile,
	writeStopLeaseArtifacts,
	writeSuiteRunArtifacts,
} from "./target-runtime.mjs";

export { finalizeSuiteArtifacts };

function makeRunId() {
	return `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * @param {SmokeConfig} config
 * @param {string} targetName
 * @param {string} leaseId
 * @param {CommandResult} stopResult
 */
export function createLeaseCleanupResult(config, targetName, leaseId, stopResult, runId = makeRunId()) {
	const suiteName = "lease-cleanup";
	const suiteDir = createSuiteDir(config.artifactRoot, runId, targetName, suiteName);
	writeFileSync(
		resolve(suiteDir, "target.json"),
		JSON.stringify(
			{
				targetName,
				platform: "posix",
				slug: `${config.packageName ?? "pi-cursor-sdk"}-${targetName}`,
				runId,
				writtenAt: new Date().toISOString(),
			},
			null,
			2,
		),
	);
	writeFileSync(
		resolve(suiteDir, "suite.json"),
		JSON.stringify(
			{
				suiteName,
				leaseId,
				writtenAt: new Date().toISOString(),
			},
			null,
			2,
		),
	);
	writeCommand(suiteDir, `crabbox stop ${targetName} --id ${leaseId}`);
	writeExitCode(suiteDir, stopResult.code, stopResult.signal);
	writeStopLeaseArtifacts(suiteDir, stopResult);
	const { assertions } = finalizeSuiteArtifacts(
		suiteDir,
		[stopLeaseCheck(stopResult)],
		{ target: targetName, suite: suiteName, exitCode: stopResult.code, signal: stopResult.signal, elapsedMs: 0 },
		[
			"summary.json",
			"target.json",
			"suite.json",
			"command.txt",
			"exit-code.txt",
			"crabbox.stop.stdout.txt",
			"crabbox.stop.stderr.txt",
			"crabbox.stop.exit-code.txt",
			"assertions.json",
		],
	);
	return { ok: assertions.ok, suiteDir, assertions };
}

/**
 * Execute a single suite on a target.
 * Returns { ok, suiteDir, assertions }.
 * Unexpected command or artifact errors propagate after owned-lease cleanup.
 */
/**
 * @param {SmokeConfig} config
 * @param {string} targetName
 * @param {string} suiteName
 * @param {LeaseSession} [leaseSession]
 */
export async function runTargetSuite(config, targetName, suiteName, leaseSession) {
	const scenario = getScenario(suiteName);
	const runId = leaseSession?.runId ?? makeRunId();
	const suiteDir = createSuiteDir(config.artifactRoot, runId, targetName, suiteName);
	const slug = `${config.packageName ?? "pi-cursor-sdk"}-${targetName}`;

	console.log(`\n── [${targetName}] ${suiteName} ──`);
	console.log(`  runId: ${runId}`);
	console.log(`  suiteDir: ${suiteDir}`);

	// Write metadata
	writeFileSync(
		resolve(suiteDir, "target.json"),
		JSON.stringify(
			{
				targetName,
				platform: "posix",
				slug,
				runId,
				writtenAt: new Date().toISOString(),
			},
			null,
			2,
		),
	);

	writeFileSync(
		resolve(suiteDir, "suite.json"),
		JSON.stringify(
			{
				suiteName,
				cursorCalls: scenario?.cursorCalls ?? 0,
				writtenAt: new Date().toISOString(),
			},
			null,
			2,
		),
	);

	if (!scenario) {
		const result = failSuite(suiteDir, targetName, suiteName, `unknown suite: ${suiteName}`);
		result.ok = false;
		return result;
	}

	if (LOCAL_RESUME_SUITE_BY_NAME.has(suiteName)) {
		return await executeLocalResumeSuite(config, targetName, suiteName, suiteDir, slug, leaseSession);
	}

	// Route to suite-specific executor
	switch (suiteName) {
		case "platform-build":
			return await executePlatformBuild(config, targetName, suiteDir, slug, leaseSession);
		case "cursor-native-visual-matrix":
		case "cursor-http1-live":
		case "cursor-bridge-visual-matrix":
		case "cursor-abort-cleanup":
			return await executeLiveSuite(config, targetName, suiteName, suiteDir, slug, leaseSession);
		default:
			return failSuite(suiteDir, targetName, suiteName, `unknown suite: ${suiteName}`);
	}
}

/**
 * Execute a target session: warm once, sync once, run suites fail-fast, stop once.
 * Focused checks select one suite; this path owns the optional comprehensive run.
 * The stop is recorded in a lease-cleanup result, also when a suite throws; the suite error then
 * propagates, combined with any stop or recording failure (see stopAfterSuiteError).
 */
/**
 * @param {SmokeConfig} config
 * @param {string} targetName
 * @param {string[]} suiteNames
 */
export async function runTargetSuites(config, targetName, suiteNames) {
	const slug = `${config.packageName ?? "pi-cursor-sdk"}-${targetName}`;
	const runId = makeRunId();
	console.log(`  targetRunId: ${runId}`);
	console.log(`  warmup ${targetName}...`);
	const warmup = await warmupLease(targetName, slug, config);
	if (!warmup.ok) {
		const suiteName = suiteNames[0] ?? "platform-build";
		const suiteDir = createSuiteDir(config.artifactRoot, runId, targetName, suiteName);
		writeFileSync(
			resolve(suiteDir, "target.json"),
			JSON.stringify(
				{
					targetName,
					platform: "posix",
					slug,
					runId,
					writtenAt: new Date().toISOString(),
				},
				null,
				2,
			),
		);
		writeFileSync(
			resolve(suiteDir, "suite.json"),
			JSON.stringify(
				{
					suiteName,
					writtenAt: new Date().toISOString(),
				},
				null,
				2,
			),
		);
		return { ok: false, results: [failWarmup(suiteDir, targetName, suiteName, warmup)] };
	}

	/** @type {ReturnType<typeof failSuite>[]} */
	const results = [];
	let sync = true;
	const livePrepDir = `.platform-smoke-runs/live-prep-${Date.now()}-${targetName}`;
	const stop = () =>
		stopOwnedLease(targetName, warmup.leaseId, config, (stopResult) => {
			results.push(createLeaseCleanupResult(config, targetName, warmup.leaseId, stopResult, runId));
		});
	try {
		for (const suiteName of suiteNames) {
			config.signal?.throwIfAborted();
			console.log(`  Suite: ${suiteName}`);
			const result = await runTargetSuite(config, targetName, suiteName, { ...warmup, sync, livePrepDir, runId });
			results.push(result);
			sync = false;
			if (!result.ok) {
				break;
			}
		}
	} catch (suiteError) {
		const failure = await stopAfterSuiteError(suiteError, warmup.leaseId, stop);
		if (failure instanceof SuppressedError) {
			throw failure;
		}
		throw suiteError;
	}
	await stop();
	return { ok: results.every((result) => result.ok), results };
}

/**
 * Execute the platform-build suite on a target.
 *
 * Steps:
 * 1. Warm an owned lease unless the target session lends one (withTargetLease)
 * 2. Run combined build shell: npm ci, test, typecheck, pack
 * 3. Stop an owned lease, even when the run or its artifact writes throw
 * 4. Run separate asserts on output
 * 5. Write failure artifacts on any failure
 */
/**
 * @param {SmokeConfig} config
 * @param {string} targetName
 * @param {string} suiteDir
 * @param {string} slug
 * @param {LeaseSession} [leaseSession]
 */
async function executePlatformBuild(config, targetName, suiteDir, slug, leaseSession) {
	const startedAt = Date.now();
	const packageName = config.packageName ?? "pi-cursor-sdk";
	const command = buildPlatformBuildCommand(packageName, config.nodeValidationMajor ?? 26);
	writeCommand(suiteDir, command);
	const leased = await withTargetLease(
		{ config, targetName, suiteName: "platform-build", suiteDir, slug, leaseSession },
		async (lease) => {
			console.log(`  executing build shell on ${targetName}...`);
			const result = await runOnLease(targetName, lease.leaseId, command, {
				shell: true,
				timeout: 900_000,
				sync: leaseSession?.sync,
				config,
			});

			const elapsed = Date.now() - startedAt;
			writeSuiteRunArtifacts(suiteDir, result, startedAt, elapsed);
			return { result, elapsed };
		},
	);
	if (!leased.ok) {
		return leased.warmupFailure;
	}
	const {
		value: { result, elapsed },
		stopResult,
	} = leased;

	writePlatformBuildExtracts(suiteDir, result.stdout);

	// Run redaction scan
	const violations = scanForSecrets(result.stdout + result.stderr);
	if (violations.length > 0) {
		writeFileSync(resolve(suiteDir, "redaction-violations.json"), JSON.stringify(violations, null, 2));
	}

	const checks = buildChecks(result, packageName, config.nodeValidationMajor ?? 26, violations);
	if (stopResult) {
		checks.push(stopLeaseCheck(stopResult));
	}

	const expectedFiles = [
		"summary.json",
		"target.json",
		"suite.json",
		"command.txt",
		"exit-code.txt",
		"crabbox.stdout.txt",
		"crabbox.stderr.txt",
		"crabbox.timing.json",
		"node-version.txt",
		"npm-version.txt",
		"npm-ci.stdout.txt",
		"npm-ci.stderr.txt",
		"check-platform-smoke.stdout.txt",
		"check-platform-smoke.stderr.txt",
		"npm-test.stdout.txt",
		"npm-test.stderr.txt",
		"typecheck.stdout.txt",
		"typecheck.stderr.txt",
		"npm-pack.stdout.txt",
		"npm-pack.stderr.txt",
		"packed-tarball.txt",
		"packed-node-install.stdout.txt",
		"packed-node-install.stderr.txt",
		"pi-install.stdout.txt",
		"pi-install.stderr.txt",
		"pi-list.stdout.txt",
		"pi-list.stderr.txt",
		"assertions.json",
	];
	if (stopResult) {
		expectedFiles.push("crabbox.stop.stdout.txt", "crabbox.stop.stderr.txt", "crabbox.stop.exit-code.txt");
	}
	const { assertions } = finalizeSuiteArtifacts(
		suiteDir,
		checks,
		{
			target: targetName,
			suite: "platform-build",
			exitCode: result.code,
			signal: result.signal,
			elapsedMs: elapsed,
		},
		expectedFiles,
	);

	console.log(`  ${assertions.ok ? "PASS" : "FAIL"} platform-build on ${targetName} (${elapsed}ms)`);

	return { ok: assertions.ok, suiteDir, assertions };
}

/**
 * Build a POSIX shell command that runs the full platform-build pipeline
 * and prints a success/failure marker.
 */
/**
 * @param {CommandResult} result
 * @param {string} packageName
 * @param {number} nodeValidationMajor
 * @param {string[]} violations
 */
function buildChecks(result, packageName, nodeValidationMajor, violations) {
	// Build assertions
	const stdout = result.stdout;
	const exitOk = result.code === 0;
	const markerOk = stdout.includes("PLATFORM_BUILD_OK");
	const nodeMajor = Number(stdout.match(/PLATFORM_NODE_VERSION=v?(\d+)\./)?.[1] ?? 0);
	const nodeVersionOk = nodeMajor >= nodeValidationMajor;
	const npmCiOk = /PLATFORM_NPM_CI_EXIT=0/.test(stdout);
	const checkPlatformSmokeOk = /PLATFORM_CHECK_PLATFORM_SMOKE_EXIT=0/.test(stdout);
	const npmTestOk = /PLATFORM_NPM_TEST_EXIT=0/.test(stdout);
	const typecheckOk = /PLATFORM_TYPECHECK_EXIT=0/.test(stdout);
	const npmPackOk = /PLATFORM_NPM_PACK_EXIT=0/.test(stdout) && /PLATFORM_PACKED_TARBALL=\S+/.test(stdout);
	const fixtureOk = /PLATFORM_FIXTURE_EXIT=0/.test(stdout);
	const packedNodeInstallOk = /PLATFORM_PACKED_NODE_INSTALL_EXIT=0/.test(stdout);
	const installOk = /PLATFORM_PI_INSTALL_EXIT=0/.test(stdout);
	const listOutput = section(stdout, "PI_LIST_STDOUT");
	const packageInstallSegment = `node_modules/${packageName}`;
	const listOk =
		/PLATFORM_PI_LIST_EXIT=0/.test(stdout) &&
		listOutput.includes(packageName) &&
		listOutput.includes(packageInstallSegment);
	const noPiEDot = !/\bpi\s+-e\s+\./.test(stdout) && !/\bpi\s+--extension\s+\./.test(stdout);
	const noSecrets = violations.length === 0;

	/** @type {import("./assertions.mjs").Check[]} */
	const checks = [
		{ id: "build-exit-zero", fn: () => exitOk },
		{ id: "build-marker", fn: () => markerOk },
		{ id: "node-version", fn: () => nodeVersionOk },
		{ id: "npm-ci", fn: () => npmCiOk },
		{ id: "check-platform-smoke", fn: () => checkPlatformSmokeOk },
		{ id: "npm-test", fn: () => npmTestOk },
		{ id: "typecheck", fn: () => typecheckOk },
		{ id: "npm-pack", fn: () => npmPackOk },
		{ id: "fixture-workspace", fn: () => fixtureOk },
		{ id: "packed-node-install", fn: () => packedNodeInstallOk },
		{ id: "packed-install", fn: () => installOk },
		{ id: "pi-list", fn: () => listOk },
		{ id: "no-pi-e-dot", fn: () => noPiEDot },
		{ id: "no-secrets", fn: () => noSecrets },
	];

	if (result.code !== 0 && !markerOk) {
		checks.push({ id: "build-stderr", fn: () => false, error: `exit ${result.code}, check crabbox.stderr.txt` });
	}
	return checks;
}
/**
 * @param {string} text
 * @param {string} name
 */
function section(text, name) {
	const start = `--- ${name} START ---`;
	const end = `--- ${name} END ---`;
	const startIndex = text.indexOf(start);
	if (startIndex === -1) {
		return "";
	}
	const contentStart = startIndex + start.length;
	const endIndex = text.indexOf(end, contentStart);
	const raw = endIndex === -1 ? text.slice(contentStart) : text.slice(contentStart, endIndex);
	return raw.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
}

/**
 * @param {string} text
 * @param {string} name
 */
function markerValue(text, name) {
	const match = text.match(new RegExp(`^${name}=(.*)$`, "m"));
	return match?.[1]?.trim() ?? "";
}

/**
 * @param {string} suiteDir
 * @param {string} stdout
 */
function writePlatformBuildExtracts(suiteDir, stdout) {
	writeRedactedFile(resolve(suiteDir, "node-version.txt"), `${markerValue(stdout, "PLATFORM_NODE_VERSION")}\n`);
	writeRedactedFile(resolve(suiteDir, "npm-version.txt"), `${markerValue(stdout, "PLATFORM_NPM_VERSION")}\n`);
	writeRedactedFile(resolve(suiteDir, "npm-ci.stdout.txt"), section(stdout, "NPM_CI_STDOUT"));
	writeRedactedFile(resolve(suiteDir, "npm-ci.stderr.txt"), section(stdout, "NPM_CI_STDERR"));
	writeRedactedFile(
		resolve(suiteDir, "check-platform-smoke.stdout.txt"),
		section(stdout, "CHECK_PLATFORM_SMOKE_STDOUT"),
	);
	writeRedactedFile(
		resolve(suiteDir, "check-platform-smoke.stderr.txt"),
		section(stdout, "CHECK_PLATFORM_SMOKE_STDERR"),
	);
	writeRedactedFile(resolve(suiteDir, "npm-test.stdout.txt"), section(stdout, "NPM_TEST_STDOUT"));
	writeRedactedFile(resolve(suiteDir, "npm-test.stderr.txt"), section(stdout, "NPM_TEST_STDERR"));
	writeRedactedFile(resolve(suiteDir, "typecheck.stdout.txt"), section(stdout, "TYPECHECK_STDOUT"));
	writeRedactedFile(resolve(suiteDir, "typecheck.stderr.txt"), section(stdout, "TYPECHECK_STDERR"));
	writeRedactedFile(resolve(suiteDir, "npm-pack.stdout.txt"), section(stdout, "NPM_PACK_STDOUT"));
	writeRedactedFile(resolve(suiteDir, "npm-pack.stderr.txt"), section(stdout, "NPM_PACK_STDERR"));
	writeRedactedFile(resolve(suiteDir, "packed-tarball.txt"), `${markerValue(stdout, "PLATFORM_PACKED_TARBALL")}\n`);
	writeRedactedFile(resolve(suiteDir, "packed-node-install.stdout.txt"), section(stdout, "PACKED_NODE_INSTALL_STDOUT"));
	writeRedactedFile(resolve(suiteDir, "packed-node-install.stderr.txt"), section(stdout, "PACKED_NODE_INSTALL_STDERR"));
	writeRedactedFile(resolve(suiteDir, "pi-install.stdout.txt"), section(stdout, "PI_INSTALL_STDOUT"));
	writeRedactedFile(resolve(suiteDir, "pi-install.stderr.txt"), section(stdout, "PI_INSTALL_STDERR"));
	writeRedactedFile(resolve(suiteDir, "pi-list.stdout.txt"), section(stdout, "PI_LIST_STDOUT"));
	writeRedactedFile(resolve(suiteDir, "pi-list.stderr.txt"), section(stdout, "PI_LIST_STDERR"));
}

/**
 * @param {string} name
 * @param {string} command
 */
function posixSection(name, command) {
	return [`echo "--- ${name} START ---"`, command, `echo "--- ${name} END ---"`];
}

/**
 * Build a shell command that runs the full platform-build pipeline and packed-install contract.
 */
export function buildPlatformBuildCommand(packageName = "pi-cursor-sdk", nodeValidationMajor = 26) {
	/** @type {string[]} */
	const lines = [];
	lines.push("set -o pipefail");
	lines.push('echo "Starting platform-build in $(pwd) at $(date -u +%Y-%m-%dT%H:%M:%SZ)"');
	lines.push('RUN_ROOT=".platform-smoke-runs/platform-build-$(date -u +%Y%m%dT%H%M%SZ)-$$"');
	lines.push('SOURCE_ROOT="$(pwd)"');
	lines.push('PACK_DIR="$SOURCE_ROOT/$RUN_ROOT/pack"');
	lines.push('TEST_WORKSPACE="$SOURCE_ROOT/$RUN_ROOT/test-workspace"');
	lines.push('PI_PROJECT="$SOURCE_ROOT/$RUN_ROOT/pi-project"');
	lines.push('mkdir -p "$PACK_DIR" "$TEST_WORKSPACE" "$PI_PROJECT"');
	lines.push('echo "PLATFORM_RUN_ROOT=$RUN_ROOT"');
	lines.push('echo "PLATFORM_TEST_WORKSPACE=$TEST_WORKSPACE"');
	lines.push('echo "PLATFORM_PI_PROJECT=$PI_PROJECT"');
	lines.push("");
	lines.push("NODE_VERSION=$(node --version)");
	lines.push("NPM_VERSION=$(npm --version)");
	lines.push("NODE_MAJOR=${NODE_VERSION#v}");
	lines.push("NODE_MAJOR=${NODE_MAJOR%%.*}");
	lines.push('printf "%s\\n" "$NODE_VERSION" > "$PACK_DIR/node-version.txt"');
	lines.push('printf "%s\\n" "$NPM_VERSION" > "$PACK_DIR/npm-version.txt"');
	lines.push('echo "PLATFORM_NODE_VERSION=$NODE_VERSION"');
	lines.push('echo "PLATFORM_NPM_VERSION=$NPM_VERSION"');
	lines.push(`if [ "$NODE_MAJOR" -ge ${nodeValidationMajor} ]; then NODE_VERSION_EXIT=0; else NODE_VERSION_EXIT=1; fi`);
	lines.push('echo "PLATFORM_NODE_VERSION_EXIT=$NODE_VERSION_EXIT"');
	lines.push(...posixSection("NODE_VERSION_STDOUT", 'cat "$PACK_DIR/node-version.txt"'));
	lines.push(...posixSection("NPM_VERSION_STDOUT", 'cat "$PACK_DIR/npm-version.txt"'));
	lines.push("");
	lines.push('echo "=== npm ci ==="');
	lines.push('npm ci >"$PACK_DIR/npm-ci.stdout.txt" 2>"$PACK_DIR/npm-ci.stderr.txt"');
	lines.push("CI_EXIT=$?");
	lines.push('echo "PLATFORM_NPM_CI_EXIT=$CI_EXIT"');
	lines.push(...posixSection("NPM_CI_STDOUT", 'cat "$PACK_DIR/npm-ci.stdout.txt" 2>/dev/null || true'));
	lines.push(...posixSection("NPM_CI_STDERR", 'cat "$PACK_DIR/npm-ci.stderr.txt" 2>/dev/null || true'));
	lines.push("");
	lines.push('echo "=== check:platform-smoke ==="');
	lines.push(
		'npm run check:platform-smoke >"$PACK_DIR/check-platform-smoke.stdout.txt" 2>"$PACK_DIR/check-platform-smoke.stderr.txt"',
	);
	lines.push("CHECK_PLATFORM_SMOKE_EXIT=$?");
	lines.push('echo "PLATFORM_CHECK_PLATFORM_SMOKE_EXIT=$CHECK_PLATFORM_SMOKE_EXIT"');
	lines.push(
		...posixSection(
			"CHECK_PLATFORM_SMOKE_STDOUT",
			'cat "$PACK_DIR/check-platform-smoke.stdout.txt" 2>/dev/null || true',
		),
	);
	lines.push(
		...posixSection(
			"CHECK_PLATFORM_SMOKE_STDERR",
			'cat "$PACK_DIR/check-platform-smoke.stderr.txt" 2>/dev/null || true',
		),
	);
	lines.push("");
	lines.push('echo "=== npm test ==="');
	lines.push('npm test -- --testTimeout=15000 >"$PACK_DIR/npm-test.stdout.txt" 2>"$PACK_DIR/npm-test.stderr.txt"');
	lines.push("TEST_EXIT=$?");
	lines.push('echo "PLATFORM_NPM_TEST_EXIT=$TEST_EXIT"');
	lines.push(...posixSection("NPM_TEST_STDOUT", 'cat "$PACK_DIR/npm-test.stdout.txt" 2>/dev/null || true'));
	lines.push(...posixSection("NPM_TEST_STDERR", 'cat "$PACK_DIR/npm-test.stderr.txt" 2>/dev/null || true'));
	lines.push("");
	lines.push('echo "=== typecheck ==="');
	lines.push('npm run typecheck >"$PACK_DIR/typecheck.stdout.txt" 2>"$PACK_DIR/typecheck.stderr.txt"');
	lines.push("TC_EXIT=$?");
	lines.push('echo "PLATFORM_TYPECHECK_EXIT=$TC_EXIT"');
	lines.push(...posixSection("TYPECHECK_STDOUT", 'cat "$PACK_DIR/typecheck.stdout.txt" 2>/dev/null || true'));
	lines.push(...posixSection("TYPECHECK_STDERR", 'cat "$PACK_DIR/typecheck.stderr.txt" 2>/dev/null || true'));
	lines.push("");
	lines.push('echo "=== npm pack ==="');
	lines.push(
		'PACK_TARBALL=$(npm pack --silent >"$PACK_DIR/npm-pack.stdout.txt" 2>"$PACK_DIR/npm-pack.stderr.txt" && cat "$PACK_DIR/npm-pack.stdout.txt")',
	);
	lines.push("PACK_EXIT=$?");
	lines.push('echo "PLATFORM_NPM_PACK_EXIT=$PACK_EXIT"');
	lines.push(...posixSection("NPM_PACK_STDOUT", 'cat "$PACK_DIR/npm-pack.stdout.txt" 2>/dev/null || true'));
	lines.push(...posixSection("NPM_PACK_STDERR", 'cat "$PACK_DIR/npm-pack.stderr.txt" 2>/dev/null || true'));
	lines.push(
		'if [ -n "$PACK_TARBALL" ] && [ -f "$PACK_TARBALL" ]; then mv "$PACK_TARBALL" "$PACK_DIR/$PACK_TARBALL"; fi',
	);
	lines.push('echo "PLATFORM_PACKED_TARBALL=$PACK_TARBALL"');
	lines.push('printf "%s\\n" "$PACK_TARBALL" > "$PACK_DIR/packed-tarball.txt"');
	lines.push("");
	lines.push('echo "=== fixture workspace ==="');
	lines.push('cp package.json README.md "$TEST_WORKSPACE"/ 2>"$PACK_DIR/fixture.stderr.txt"');
	lines.push("FIXTURE_COPY_EXIT=$?");
	lines.push('cp -R src "$TEST_WORKSPACE"/ 2>>"$PACK_DIR/fixture.stderr.txt"');
	lines.push("SRC_COPY_EXIT=$?");
	lines.push(
		'if [ "$FIXTURE_COPY_EXIT" -eq 0 ] && [ "$SRC_COPY_EXIT" -eq 0 ]; then FIXTURE_EXIT=0; else FIXTURE_EXIT=1; fi',
	);
	lines.push('cat "$PACK_DIR/fixture.stderr.txt"');
	lines.push('echo "PLATFORM_FIXTURE_EXIT=$FIXTURE_EXIT"');
	lines.push("");
	lines.push('echo "=== pi install packed tarball ==="');
	lines.push('PI_CLI="$(pwd)/node_modules/.bin/pi"');
	lines.push('if [ ! -x "$PI_CLI" ]; then PI_CLI="$(command -v pi || true)"; fi');
	lines.push('echo "PLATFORM_PI_CLI=$PI_CLI"');
	lines.push(
		'if [ -n "$PACK_TARBALL" ] && [ -n "$PI_CLI" ] && [ -f "$PACK_DIR/$PACK_TARBALL" ]; then (cd "$PI_PROJECT" && npm init -y >"$PACK_DIR/packed-node-install.stdout.txt" 2>"$PACK_DIR/packed-node-install.stderr.txt" && npm install --no-save "$PACK_DIR/$PACK_TARBALL" >>"$PACK_DIR/packed-node-install.stdout.txt" 2>>"$PACK_DIR/packed-node-install.stderr.txt"); PACKED_NODE_INSTALL_EXIT=$?; else echo "missing pi cli or tarball" >"$PACK_DIR/packed-node-install.stderr.txt"; PACKED_NODE_INSTALL_EXIT=1; fi',
	);
	lines.push('echo "PLATFORM_PACKED_NODE_INSTALL_EXIT=$PACKED_NODE_INSTALL_EXIT"');
	lines.push(
		...posixSection("PACKED_NODE_INSTALL_STDOUT", 'cat "$PACK_DIR/packed-node-install.stdout.txt" 2>/dev/null || true'),
	);
	lines.push(
		...posixSection("PACKED_NODE_INSTALL_STDERR", 'cat "$PACK_DIR/packed-node-install.stderr.txt" 2>/dev/null || true'),
	);
	lines.push(
		`if [ "$PACKED_NODE_INSTALL_EXIT" -eq 0 ] && [ -n "$PI_CLI" ]; then (cd "$PI_PROJECT" && PI_OFFLINE=1 "$PI_CLI" install --approve -l ./node_modules/${packageName} >"$PACK_DIR/pi-install.stdout.txt" 2>"$PACK_DIR/pi-install.stderr.txt"); PI_INSTALL_EXIT=$?; else echo "packed npm install failed or missing pi cli" >"$PACK_DIR/pi-install.stderr.txt"; PI_INSTALL_EXIT=1; fi`,
	);
	lines.push('echo "PLATFORM_PI_INSTALL_EXIT=$PI_INSTALL_EXIT"');
	lines.push(...posixSection("PI_INSTALL_STDOUT", 'cat "$PACK_DIR/pi-install.stdout.txt" 2>/dev/null || true'));
	lines.push(...posixSection("PI_INSTALL_STDERR", 'cat "$PACK_DIR/pi-install.stderr.txt" 2>/dev/null || true'));
	lines.push("");
	lines.push('echo "=== pi list ==="');
	lines.push(
		'if [ -n "$PI_CLI" ]; then (cd "$PI_PROJECT" && PI_OFFLINE=1 "$PI_CLI" list --approve >"$PACK_DIR/pi-list.stdout.txt" 2>"$PACK_DIR/pi-list.stderr.txt"); PI_LIST_EXIT=$?; else echo "missing pi cli" >"$PACK_DIR/pi-list.stderr.txt"; PI_LIST_EXIT=1; fi',
	);
	lines.push('echo "PLATFORM_PI_LIST_EXIT=$PI_LIST_EXIT"');
	lines.push(...posixSection("PI_LIST_STDOUT", 'cat "$PACK_DIR/pi-list.stdout.txt" 2>/dev/null || true'));
	lines.push(...posixSection("PI_LIST_STDERR", 'cat "$PACK_DIR/pi-list.stderr.txt" 2>/dev/null || true'));
	lines.push("");
	lines.push(
		'echo "node=$NODE_VERSION_EXIT ci=$CI_EXIT checkPlatformSmoke=$CHECK_PLATFORM_SMOKE_EXIT test=$TEST_EXIT typecheck=$TC_EXIT pack=$PACK_EXIT fixture=$FIXTURE_EXIT packedNodeInstall=$PACKED_NODE_INSTALL_EXIT install=$PI_INSTALL_EXIT list=$PI_LIST_EXIT"',
	);
	lines.push(
		'if [ "$NODE_VERSION_EXIT" -ne 0 ] || [ "$CI_EXIT" -ne 0 ] || [ "$CHECK_PLATFORM_SMOKE_EXIT" -ne 0 ] || [ "$TEST_EXIT" -ne 0 ] || [ "$TC_EXIT" -ne 0 ] || [ "$PACK_EXIT" -ne 0 ] || [ "$FIXTURE_EXIT" -ne 0 ] || [ "$PACKED_NODE_INSTALL_EXIT" -ne 0 ] || [ "$PI_INSTALL_EXIT" -ne 0 ] || [ "$PI_LIST_EXIT" -ne 0 ]; then',
	);
	lines.push(
		'  echo "PLATFORM_BUILD_FAILED: node=$NODE_VERSION_EXIT ci=$CI_EXIT checkPlatformSmoke=$CHECK_PLATFORM_SMOKE_EXIT test=$TEST_EXIT typecheck=$TC_EXIT pack=$PACK_EXIT fixture=$FIXTURE_EXIT packedNodeInstall=$PACKED_NODE_INSTALL_EXIT install=$PI_INSTALL_EXIT list=$PI_LIST_EXIT"',
	);
	lines.push("  exit 1");
	lines.push("fi");
	lines.push('echo "PLATFORM_BUILD_OK"');
	return lines.join("\n");
}

/**
 * @param {SmokeConfig} config
 * @param {string} targetName
 * @param {string} suiteName
 * @param {string} suiteDir
 * @param {string} slug
 * @param {LeaseSession} [leaseSession]
 */
async function executeLiveSuite(config, targetName, suiteName, suiteDir, slug, leaseSession) {
	const scenario = getScenario(suiteName);
	if (!scenario) {
		return failSuite(suiteDir, targetName, suiteName, `unknown suite: ${suiteName}`);
	}
	const startedAt = Date.now();
	const command = buildLiveSuiteCommand(config, targetName, suiteName, leaseSession?.livePrepDir);
	writeCommand(suiteDir, command);
	const leased = await withTargetLease(
		{ config, targetName, suiteName, suiteDir, slug, leaseSession },
		async (lease) => {
			console.log(`  executing live suite on ${targetName}...`);
			const result = await runOnLeaseWithTransientRetry(suiteDir, targetName, lease.leaseId, command, {
				shell: true,
				timeout: 900_000,
				allowEnv: ["CURSOR_API_KEY"],
				sync: leaseSession?.sync,
				config,
			});
			const bundleTransport = await fetchPlatformArtifactBundle(targetName, lease.leaseId, result.stdout, config);
			if (!bundleTransport.ok) {
				result.stderr = `${result.stderr}\n[platform-smoke] ${bundleTransport.error}`.trim();
			}
			const elapsed = Date.now() - startedAt;
			writeSuiteRunArtifacts(suiteDir, result, startedAt, elapsed);
			return { result, bundleTransport, elapsed };
		},
	);
	if (!leased.ok) {
		return leased.warmupFailure;
	}
	const {
		value: { result, bundleTransport, elapsed },
		stopResult,
	} = leased;

	const bundle = extractPlatformArtifactBundle(suiteDir, bundleTransport.stdout);
	const liveArtifactDir = resolve(suiteDir, "artifacts");
	mkdirSync(liveArtifactDir, { recursive: true });
	const { terminalAnsi, terminalText, jsonlPath, jsonlRaw, renderResult, status, commandArgs } = await liveInputs(
		liveArtifactDir,
		targetName,
		suiteName,
		config,
	);
	const jsonlToolNames = collectJsonlToolNames(jsonlRaw);
	const jsonlResults = collectJsonlToolResults(jsonlRaw);
	const usageChecks = collectUsageChecks(jsonlRaw);
	writeFileSync(resolve(liveArtifactDir, "jsonl-tool-names.json"), JSON.stringify([...jsonlToolNames].sort(), null, 2));
	writeFileSync(resolve(liveArtifactDir, "jsonl-tool-results.json"), JSON.stringify(jsonlResults, null, 2));
	const sessionChecks = jsonlChecks(scenario, jsonlToolNames, jsonlResults);
	const bridgeDiagnostics = [
		...collectBridgeDiagnostics(terminalText),
		...collectBridgeDiagnosticFile(resolve(liveArtifactDir, "bridge-diagnostics.jsonl")),
	];
	writeFileSync(resolve(liveArtifactDir, "bridge-diagnostics.json"), JSON.stringify(bridgeDiagnostics, null, 2));
	const bridgeDiagnosticChecks = bridgeChecks(bridgeDiagnostics, scenario.requiredBridgeDiagnostics);
	const { visualEvidence, cardChecks, visualEvidenceResultChecks } = await visualChecks(
		scenario,
		liveArtifactDir,
		jsonlResults,
	);
	const violations = [
		...scanForSecrets(result.stdout + result.stderr + terminalText).map((violation) => ({
			file: "process-output",
			violation,
		})),
		...scanArtifactSecrets(jsonlPath, jsonlRaw).map((violation) => ({ file: "artifacts/session.jsonl", violation })),
		...bundle.violations,
		...scanArtifacts(suiteDir),
	];
	if (violations.length > 0) {
		writeFileSync(resolve(suiteDir, "redaction-violations.json"), JSON.stringify(violations, null, 2));
	}
	const providerDebugFiles = findFiles(resolve(suiteDir, "cursor-sdk-events"));

	/** @type {import("./assertions.mjs").Check[]} */
	const checks = [
		{ id: "live-exit-zero", fn: () => result.code === 0 },
		bundleExtractedCheck("bundle-extracted", bundle),
		{ id: "live-status-ok", fn: () => status?.ok === true },
		{
			id: "cursor-no-fast",
			fn: () => commandArgs.includes("--cursor-no-fast"),
		},
		{
			id: "cursor-model",
			fn: () => commandArgs.includes(config.cursorModel),
		},
		{ id: "terminal-ansi", fn: () => existsSync(terminalAnsi) && readFileSync(terminalAnsi).length > 0 },
		{ id: "terminal-text", fn: () => terminalText.length > 0 },
		{ id: "terminal-html", fn: () => existsSync(resolve(liveArtifactDir, "terminal.html")) },
		{
			id: "terminal-png",
			fn: () => renderResult.pngOk && existsSync(resolve(liveArtifactDir, "terminal.final-viewport.png")),
		},
		{ id: "session-jsonl", fn: () => jsonlRaw.length > 0 },
		{
			id: "provider-debug-artifacts",
			fn: () => providerDebugFiles.some((file) => file.endsWith("session.json")) && providerDebugFiles.length > 1,
		},
		...(suiteName !== "cursor-abort-cleanup"
			? [{ id: "jsonl-usage-non-negative", fn: () => usageChecks.seen && usageChecks.nonNegative }]
			: []),
		{
			id: "final-marker",
			fn: () => (nonEmpty(scenario.finalMarker) ? status?.observation === "evidence-observed" : status?.ok === true),
			error: `live-status.json observation: ${nonEmpty(status?.observation) ? status.observation : "not recorded"}`,
		},
		{
			id: "pi-exit",
			fn: () => isRecord(status?.ptyExit) && status.ptyExit.kind === "exited",
			error: `live-status.json ptyExit: ${JSON.stringify(status?.ptyExit ?? null)}`,
		},
		...(suiteName === "cursor-abort-cleanup"
			? [{ id: "abort-no-successful-answer", fn: () => !hasAbortSuccessClaim(jsonlRaw) }]
			: []),
		{ id: "no-secrets", fn: () => violations.length === 0 },
		...cardChecks.map((check) => ({ id: check.id, fn: () => check.ok })),
		...sessionChecks,
		...bridgeDiagnosticChecks,
		...visualEvidence.checks.map((check) => ({
			id: check.id,
			fn: () => check.ok,
			error: check.error,
		})),
		...visualEvidenceResultChecks,
	];
	if (stopResult) {
		checks.push(stopLeaseCheck(stopResult));
	}
	const expectedFiles = [
		"summary.json",
		"target.json",
		"suite.json",
		"command.txt",
		"exit-code.txt",
		"crabbox.stdout.txt",
		"crabbox.stderr.txt",
		"crabbox.timing.json",
		"assertions.json",
		"artifacts/terminal.ansi",
		"artifacts/terminal.txt",
		"artifacts/terminal.html",
		"artifacts/terminal.full.png",
		"artifacts/terminal.final-viewport.png",
		"artifacts/session.jsonl",
		"artifacts/live-status.json",
		"artifacts/cards/cards.json",
		"artifacts/cards/index.html",
		"artifacts/visual-evidence.json",
		"artifacts/jsonl-tool-results.json",
		"artifacts/bridge-diagnostics.json",
		"artifacts/bridge-diagnostics.jsonl",
	];
	if (suiteName === "cursor-abort-cleanup") {
		expectedFiles.push(
			"artifacts/abort-started.txt",
			"logs/process-before.stdout.txt",
			"logs/process-after.stdout.txt",
			"logs/leftover-process-check.stdout.txt",
		);
	}
	if (stopResult) {
		expectedFiles.push("crabbox.stop.stdout.txt", "crabbox.stop.stderr.txt", "crabbox.stop.exit-code.txt");
	}
	const { assertions } = finalizeSuiteArtifacts(
		suiteDir,
		checks,
		{
			target: targetName,
			suite: suiteName,
			exitCode: result.code,
			signal: result.signal,
			elapsedMs: elapsed,
		},
		expectedFiles,
	);
	console.log(`  ${assertions.ok ? "PASS" : "FAIL"} ${suiteName} on ${targetName} (${elapsed}ms)`);
	return { ok: assertions.ok, suiteDir, assertions };
}

/**
 * @param {string} liveArtifactDir
 * @param {string} targetName
 * @param {string} suiteName
 * @param {SmokeConfig} config
 */
async function liveInputs(liveArtifactDir, targetName, suiteName, config) {
	const terminalAnsi = resolve(liveArtifactDir, "terminal.ansi");
	const terminalTxt = resolve(liveArtifactDir, "terminal.txt");
	let renderResult = { pngOk: false };
	if (existsSync(terminalAnsi)) {
		renderResult = await renderAll(terminalAnsi, liveArtifactDir, {
			label: `${targetName}-${suiteName}`,
			model: config.cursorModel ?? "cursor/grok-4.6",
			mode: "agent",
			sessionId: `${targetName}-${suiteName}`,
		});
	}

	const statusPath = resolve(liveArtifactDir, "live-status.json");
	const status = loadJsonRecord(statusPath);
	const args = loadJsonRecord(resolve(liveArtifactDir, "pi-command.json"))?.args;
	const commandArgs = isList(args) ? args : [];
	const terminalText = existsSync(terminalTxt) ? readFileSync(terminalTxt, "utf8") : "";
	const jsonlPath = resolve(liveArtifactDir, "session.jsonl");
	const jsonlRaw = existsSync(jsonlPath) ? readFileSync(jsonlPath, "utf8") : "";
	return { terminalAnsi, terminalText, jsonlPath, jsonlRaw, renderResult, status, commandArgs };
}
/**
 * @param {SmokeConfig} config
 * @param {string} targetName
 * @param {string} suiteName
 * @param {string} [prepDir]
 */
function buildLiveSuiteCommand(config, targetName, suiteName, prepDir) {
	const model = config.cursorModel ?? "cursor/grok-4.6";
	const packageName = config.packageName ?? "pi-cursor-sdk";
	const prepArgs = prepDir !== undefined && prepDir.length > 0 ? ` --prep-dir ${shellQuote(prepDir)}` : "";

	return `node scripts/platform-smoke/live-suite-runner.mjs --suite ${shellQuote(suiteName)} --target ${shellQuote(targetName)} --model ${shellQuote(model)} --package-name ${shellQuote(packageName)}${prepArgs}`;
}

/**
 * @param {Record<string,unknown>[]} events
 * @param {Scenario["requiredBridgeDiagnostics"]} required
 */
function bridgeChecks(events, required) {
	if (required !== true && required !== "abort") {
		return [];
	}
	const checks = [
		{ id: "bridge-diagnostic-run-created", fn: () => events.some((event) => event.event === "run_created") },
		{ id: "bridge-diagnostic-tools-exposed", fn: () => events.some((event) => event.event === "tools_exposed") },
	];
	if (required === "abort") {
		checks.push(
			{
				id: "bridge-diagnostic-request-queued",
				fn: () => events.some((event) => event.event === "request_queued" && event.piToolName === "bash"),
			},
			{ id: "bridge-diagnostic-run-cancelled", fn: () => events.some((event) => event.event === "run_cancelled") },
			{
				id: "bridge-diagnostic-request-rejected",
				fn: () =>
					events.some(
						(event) =>
							event.event === "request_rejected" && event.piToolName === "bash" && event.rejectionKind === "cancelled",
					),
			},
		);
	} else {
		checks.push({
			id: "bridge-diagnostic-request-resolved",
			fn: () => events.some((event) => event.event === "request_resolved"),
		});
	}
	return checks;
}
/**
 * @param {Scenario} scenario
 * @param {Set<string>} jsonlToolNames
 * @param {ReturnType<typeof collectJsonlToolResults>} jsonlResults
 */
function jsonlChecks(scenario, jsonlToolNames, jsonlResults) {
	const jsonlToolChecks = (scenario.requiredJSONLTools ?? []).map(({ name }) => ({
		id: `jsonl-tool-${name}`,
		fn: () => jsonlToolNames.has(name),
	}));
	const jsonlResultChecks = (scenario.requiredJSONLResults ?? []).map((requirement) => ({
		id: `jsonl-result-${String(requirement.id)}`,
		fn: () => jsonlResults.some((result) => matchesJsonlResult(result, requirement)),
	}));
	const expectedJSONLResultToolOrder = scenario.expectedJSONLResultToolOrder;
	const jsonlResultOrderChecks = Array.isArray(expectedJSONLResultToolOrder)
		? [
				{
					id: "jsonl-result-tool-order",
					fn: () =>
						jsonlResults.map((result) => result.toolName).join("\n") === expectedJSONLResultToolOrder.join("\n"),
				},
			]
		: [];
	return [...jsonlToolChecks, ...jsonlResultChecks, ...jsonlResultOrderChecks];
}
/**
 * @param {Scenario} scenario
 * @param {string} liveArtifactDir
 * @param {ReturnType<typeof collectJsonlToolResults>} jsonlResults
 */
async function visualChecks(scenario, liveArtifactDir, jsonlResults) {
	const visualEvidenceSpecs = scenario.visualEvidence ?? [];
	const visualEvidence = await collectVisualEvidence({
		htmlPath: resolve(liveArtifactDir, "terminal.html"),
		pngPath: resolve(liveArtifactDir, "terminal.full.png"),
		outDir: liveArtifactDir,
		specs: visualEvidenceSpecs,
	});
	const cardChecks = assertRequiredCards(liveArtifactDir, visualEvidence.cards, scenario.requiredCards ?? []);
	const visualEvidenceResultChecks = visualEvidenceSpecs
		.filter((spec) => Boolean(spec.jsonlResultId))
		.map((spec) => ({
			id: `visual-jsonl-state-${String(spec.id)}`,
			fn: () => {
				const visualItem = visualEvidence.items.find((item) => item.id === spec.id);
				const resultRequirement = scenario.requiredJSONLResults?.find(
					(requirement) => requirement.id === spec.jsonlResultId,
				);
				return (
					visualItem?.ok === true &&
					Boolean(resultRequirement && jsonlResults.some((result) => matchesJsonlResult(result, resultRequirement)))
				);
			},
		}));
	return { visualEvidence, cardChecks, visualEvidenceResultChecks };
}
/** @param {string} root */
function findFiles(root) {
	/** @type {string[]} */
	const files = [];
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
			const path = resolve(dir, entry.name);
			if (entry.isDirectory()) {
				visit(path);
			} else if (entry.isFile()) {
				files.push(path);
			}
		}
	}
	visit(root);
	return files;
}

/** @param {string} path */
function collectBridgeDiagnosticFile(path) {
	/** @type {string} */
	let raw;
	try {
		raw = readFileSync(path, "utf8");
	} catch {
		return [];
	}
	return [...jsonlRecords(raw)];
}

/** @param {string} terminalText */
function collectBridgeDiagnostics(terminalText) {
	const prefix = "[pi-cursor-sdk:bridge] ";
	/** @type {Record<string,unknown>[]} */
	const events = [];
	for (const line of terminalText.split(/\r?\n/)) {
		const index = line.indexOf(prefix);
		if (index === -1) {
			continue;
		}
		const jsonText = line.slice(index + prefix.length).trim();
		events.push(...jsonlRecords(jsonText));
	}
	return events;
}

/** @param {string} jsonlRaw */
function collectUsageChecks(jsonlRaw) {
	let seen = false;
	let nonNegative = true;
	for (const message of jsonlMessages(jsonlRaw)) {
		const usage = message.usage;
		if (!isRecord(usage)) {
			continue;
		}
		seen = true;
		for (const value of Object.values(usage)) {
			if (typeof value === "number" && value < 0) {
				nonNegative = false;
			}
		}
	}
	return { seen, nonNegative };
}

/** @param {string} jsonlRaw */
export function hasAbortSuccessClaim(jsonlRaw) {
	for (const message of jsonlMessages(jsonlRaw)) {
		if (message.role !== "assistant") {
			continue;
		}
		const text = extractFinalTextContent(message.content);
		if (/\b(?:done|complete|completed|success|succeeded|finished)\b/i.test(text)) {
			return true;
		}
	}
	return false;
}

/** @param {string} jsonlRaw */
function collectJsonlToolNames(jsonlRaw) {
	/** @type {Set<string>} */
	const names = new Set();
	for (const message of jsonlMessages(jsonlRaw)) {
		if (typeof message.toolName === "string") {
			names.add(message.toolName);
		}
		for (const block of isList(message.content) ? message.content : []) {
			if (!isRecord(block)) {
				continue;
			}
			if (typeof block.name === "string") {
				names.add(block.name);
			}
			addSourceTool(names, block);
		}
		addSourceTool(names, message);
	}
	return names;
}
/**
 * @param {Set<string>} names
 * @param {Record<string,unknown>} entry
 */
function addSourceTool(names, entry) {
	if (isRecord(entry.details) && typeof entry.details.sourceToolName === "string") {
		names.add(entry.details.sourceToolName);
	}
}
/** @param {string} value */
function shellQuote(value) {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}
