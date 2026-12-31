/**
 * Platform-build suite execution, command construction, output extraction, and assertions.
 */

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { scanForSecrets, writeCommand } from "./artifacts.mjs";
import { runOnLease } from "./crabbox-runner.mjs";
import {
	finalizeSuiteArtifacts,
	stopLeaseCheck,
	withTargetLease,
	writeRedactedFile,
	writeSuiteRunArtifacts,
} from "./target-runtime.mjs";

/** @import { SmokeConfig, CommandResult } from "./crabbox-runner.mjs" */
/** @import { LeaseSession } from "./target-runtime.mjs" */

/**
 * Execute the platform-build suite on a target.
 *
 * Steps:
 * 1. Warm an owned lease unless the target session lends one (withTargetLease)
 * 2. Run combined build shell: npm ci, test, typecheck, pack
 * 3. Stop an owned lease, even when the run or its artifact writes throw
 * 4. Run separate asserts on output
 * 5. Write failure artifacts on any failure
 *
 * @param {SmokeConfig} config
 * @param {string} targetName
 * @param {string} suiteDir
 * @param {string} slug
 * @param {LeaseSession} [leaseSession]
 */
export async function executePlatformBuild(config, targetName, suiteDir, slug, leaseSession) {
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
	lines.push('echo "=== npm ci and build ==="');
	lines.push(
		'(npm ci --ignore-scripts && npm run build) >"$PACK_DIR/npm-ci.stdout.txt" 2>"$PACK_DIR/npm-ci.stderr.txt"',
	);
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
		'PACK_TARBALL=$(npm pack --ignore-scripts --silent >"$PACK_DIR/npm-pack.stdout.txt" 2>"$PACK_DIR/npm-pack.stderr.txt" && cat "$PACK_DIR/npm-pack.stdout.txt")',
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
		'if [ -n "$PACK_TARBALL" ] && [ -n "$PI_CLI" ] && [ -f "$PACK_DIR/$PACK_TARBALL" ]; then (cd "$PI_PROJECT" && npm init -y >"$PACK_DIR/packed-node-install.stdout.txt" 2>"$PACK_DIR/packed-node-install.stderr.txt" && npm install --ignore-scripts --no-save "$PACK_DIR/$PACK_TARBALL" >>"$PACK_DIR/packed-node-install.stdout.txt" 2>>"$PACK_DIR/packed-node-install.stderr.txt"); PACKED_NODE_INSTALL_EXIT=$?; else echo "missing pi cli or tarball" >"$PACK_DIR/packed-node-install.stderr.txt"; PACKED_NODE_INSTALL_EXIT=1; fi',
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
