#!/usr/bin/env node
import assert from "node:assert/strict";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import { hash, run as captured, writeJson } from "./lib/release-review-io.mjs";

/**
 * @typedef {{
 *   head: string;
 *   base: string;
 *   releaseSource: string;
 *   tarball: string;
 *   previousTarball: string;
 *   patch: string;
 *   candidateManifest: string;
 *   candidateSha256: string;
 *   previousTarballSha256: string;
 *   diffSha256: string;
 *   candidateManifestSha256: string;
 *   runId: unknown;
 *   runAttempt: unknown;
 * }} ReleaseScope
 */

/**
 * @typedef {{
 *   name: string;
 *   version: string;
 *   sha256: string;
 *   source: string;
 *   officialCliSha256?: string | undefined;
 * }} CandidateReceipt
 */

/**
 * @typedef {{
 *   name: string;
 *   installLog: string;
 *   installLogSha256: string;
 *   proofs: Record<string, { path: string; sha256: string; result: unknown }>;
 * }} QualificationModeResult
 */

/**
 * @typedef {{
 *   status: string;
 *   source: string;
 *   candidateSha256: string;
 *   releaseSource?: string;
 *   previousTarballSha256?: string;
 *   diffSha256?: string;
 *   runId?: unknown;
 *   runAttempt?: unknown;
 *   reasons?: string[];
 *   modes?: QualificationModeResult[];
 *   tools?: {
 *     node: string;
 *     npm: string;
 *     pnpm: string;
 *     bun: string;
 *     pi: string;
 *     piSha256: string;
 *   };
 * }} QualificationResult
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {string} actual
 * @param {string} expected
 * @param {string} [message]
 * @returns {void}
 */
function assertEqualString(actual, expected, message) {
	if (actual !== expected) {
		assert.fail(message ?? `Expected ${expected}, got ${actual}`);
	}
}

/**
 * @param {string} path
 * @returns {unknown}
 */
function json(path) {
	return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * @param {string} path
 * @returns {Record<string, unknown>}
 */
function readJsonObject(path) {
	const value = json(path);
	assert.ok(isRecord(value), `${path} must contain a JSON object`);
	return value;
}

/**
 * @param {Record<string, unknown>} record
 * @param {string} key
 * @param {string} label
 * @returns {string}
 */
function requireString(record, key, label) {
	const value = record[key];
	assert.ok(typeof value === "string", `${label}.${key} must be a string`);
	return value;
}

/**
 * @param {string} path
 * @returns {ReleaseScope}
 */
function readScope(path) {
	const raw = readJsonObject(path);
	return {
		head: requireString(raw, "head", "scope"),
		base: requireString(raw, "base", "scope"),
		releaseSource: requireString(raw, "releaseSource", "scope"),
		tarball: requireString(raw, "tarball", "scope"),
		previousTarball: requireString(raw, "previousTarball", "scope"),
		patch: requireString(raw, "patch", "scope"),
		candidateManifest: requireString(raw, "candidateManifest", "scope"),
		candidateSha256: requireString(raw, "candidateSha256", "scope"),
		previousTarballSha256: requireString(raw, "previousTarballSha256", "scope"),
		diffSha256: requireString(raw, "diffSha256", "scope"),
		candidateManifestSha256: requireString(raw, "candidateManifestSha256", "scope"),
		runId: raw["runId"],
		runAttempt: raw["runAttempt"],
	};
}

/**
 * @param {string} path
 * @returns {CandidateReceipt}
 */
function readCandidateReceipt(path) {
	const raw = readJsonObject(path);
	/** @type {CandidateReceipt} */
	const receipt = {
		name: requireString(raw, "name", "receipt"),
		version: requireString(raw, "version", "receipt"),
		sha256: requireString(raw, "sha256", "receipt"),
		source: requireString(raw, "source", "receipt"),
	};
	if (
		isRecord(raw["hosts"]) &&
		isRecord(raw["hosts"]["official"]) &&
		typeof raw["hosts"]["official"]["cliSha256"] === "string"
	) {
		receipt.officialCliSha256 = raw["hosts"]["official"]["cliSha256"];
	}
	return receipt;
}

/**
 * @param {string} command
 * @param {readonly string[]} args
 * @param {{ cwd: string; env: NodeJS.ProcessEnv; log: string; allow?: readonly number[] }} options
 * @returns {number}
 */
function run(command, args, { cwd, env, log, allow = [0] }) {
	const fd = openSync(log, "w");
	let result;
	try {
		result = spawnSync(command, args, { cwd, env, stdio: ["ignore", fd, fd] });
	} finally {
		closeSync(fd);
	}
	if (result.error) {
		throw result.error;
	}
	assert.ok(
		result.status !== null && allow.includes(result.status),
		`${command} ${args.join(" ")} failed: ${result.status ?? "null"}; see ${log}`,
	);
	return result.status;
}

/**
 * @param {string} root
 * @returns {{ PATH: string | undefined; HOME: string; TMPDIR: string; PI_CODING_AGENT_DIR: string; npm_config_cache: string; npm_config_registry: string }}
 */
function environment(root) {
	const home = join(root, "home");
	const temp = join(root, "tmp");
	mkdirSync(home, { recursive: true });
	mkdirSync(temp, { recursive: true });
	return {
		PATH: process.env["PATH"],
		HOME: home,
		TMPDIR: temp,
		PI_CODING_AGENT_DIR: join(root, "agent"),
		npm_config_cache: join(root, "npm-cache"),
		npm_config_registry: "https://registry.npmjs.org/",
	};
}

/**
 * @param {Record<string, unknown>} manifest
 * @returns {Record<string, unknown>}
 */
function dependencyShape(manifest) {
	return Object.fromEntries(
		["dependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta", "bundledDependencies"].map(
			(key) => [key, manifest[key] ?? null],
		),
	);
}

/**
 * @param {string} ref
 * @param {NodeJS.ProcessEnv} env
 * @returns {Record<string, unknown>}
 */
function runtimeLock(ref, env) {
	/** @type {unknown} */
	const lock = JSON.parse(captured("git", ["show", `${ref}:package-lock.json`], { cwd: process.cwd(), env }));
	assert.ok(isRecord(lock) && isRecord(lock["packages"]), "npm lockfile has no package graph");
	return Object.fromEntries(
		Object.entries(lock["packages"]).filter(
			([path, entry]) => path !== "" && (!isRecord(entry) || entry["dev"] !== true),
		),
	);
}

/**
 * @param {ReleaseScope} scope
 * @param {string} directory
 * @param {NodeJS.ProcessEnv} env
 * @param {string} evidence
 * @returns {{ receipt: CandidateReceipt; candidatePath: string; reasons: string[] }}
 */
function inspectScope(scope, directory, env, evidence) {
	assertEqualString(hash(scope.tarball), scope.candidateSha256, "Candidate tarball changed");
	assertEqualString(hash(scope.previousTarball), scope.previousTarballSha256, "Previously published tarball changed");
	assertEqualString(hash(scope.patch), scope.diffSha256, "Release source diff changed");
	assertEqualString(hash(scope.candidateManifest), scope.candidateManifestSha256, "Candidate receipt changed");
	const receipt = readCandidateReceipt(scope.candidateManifest);
	assertEqualString(receipt.sha256, scope.candidateSha256);
	assertEqualString(receipt.source, scope.head);
	const oldDir = join(directory, "previous");
	const newDir = join(directory, "candidate");
	mkdirSync(oldDir);
	mkdirSync(newDir);
	run("tar", ["-xzf", scope.previousTarball, "-C", oldDir], {
		cwd: directory,
		env,
		log: join(evidence, "extract-previous.log"),
	});
	run("tar", ["-xzf", scope.tarball, "-C", newDir], {
		cwd: directory,
		env,
		log: join(evidence, "extract-candidate.log"),
	});
	const oldPackage = join(oldDir, "package");
	const newPackage = join(newDir, "package");
	const previous = readJsonObject(join(oldPackage, "package.json"));
	const candidate = readJsonObject(join(newPackage, "package.json"));
	assert.equal(previous["name"], receipt.name);
	assert.equal(candidate["name"], receipt.name);
	assert.equal(candidate["version"], receipt.version);
	/** @type {string[]} */
	const reasons = [];
	if (JSON.stringify(dependencyShape(previous)) !== JSON.stringify(dependencyShape(candidate))) {
		reasons.push("runtime dependency metadata changed");
	}
	if (!isDeepStrictEqual(runtimeLock(scope.base, env), runtimeLock(scope.head, env))) {
		reasons.push("runtime lockfile graph changed");
	}
	const oldBundle = join(oldPackage, "node_modules");
	const newBundle = join(newPackage, "node_modules");
	if (existsSync(oldBundle) !== existsSync(newBundle)) {
		reasons.push("bundled dependency files changed");
	} else if (
		existsSync(oldBundle) &&
		run(
			"git",
			[
				"-c",
				"core.autocrlf=false",
				"diff",
				"--no-index",
				"--quiet",
				"--no-ext-diff",
				"--no-textconv",
				"--",
				oldBundle,
				newBundle,
			],
			{ cwd: directory, env, log: join(evidence, "bundle-diff.log"), allow: [0, 1] },
		) === 1
	) {
		reasons.push("bundled dependency files changed");
	}
	if (
		readFileSync(scope.patch, "utf8")
			.split("\n")
			.some((line) => /^[+-](?![+-]).*\bzod\b/i.test(line))
	) {
		reasons.push("added or removed source line mentions Zod");
	}
	return { receipt, candidatePath: newPackage, reasons };
}

/**
 * @param {string} modeName
 * @param {string | null} manager
 * @param {{
 *   directory: string;
 *   evidence: string;
 *   pi: string;
 *   receipt: CandidateReceipt;
 *   scope: ReleaseScope;
 *   verifier: string;
 *   candidatePath: string;
 * }} context
 * @returns {QualificationModeResult}
 */
function runQualificationMode(modeName, manager, context) {
	const root = join(context.directory, modeName);
	const env = environment(root);
	mkdirSync(root, { recursive: true });
	const installLog = join(context.evidence, `${modeName}-install.log`);
	/** @type {string} */
	let installed;
	if (manager !== null) {
		mkdirSync(env.PI_CODING_AGENT_DIR, { recursive: true });
		// Exercise Pi's actual package-manager command with that manager's default install policy.
		writeJson(join(env.PI_CODING_AGENT_DIR, "settings.json"), { npmCommand: [manager] });
		run(context.pi, ["install", "-l", "--approve", `npm:${context.receipt.name}@file:${context.scope.tarball}`], {
			cwd: root,
			env,
			log: installLog,
		});
		installed = join(root, ".pi/npm/node_modules", context.receipt.name);
	} else {
		writeJson(join(root, "package.json"), { name: "cursor-release-consumer", private: true });
		const args = [
			"install",
			"--ignore-scripts",
			"--no-audit",
			"--no-fund",
			...(modeName === "npm-omit-peer" ? ["--omit=peer"] : []),
			context.scope.tarball,
		];
		run("npm", args, { cwd: root, env, log: installLog });
		installed = join(root, "node_modules", context.receipt.name);
	}
	/** @type {Record<string, { path: string; sha256: string; result: unknown }>} */
	const proofs = {};
	for (const [runtime, executable] of [
		["node", process.execPath],
		["bun", "bun"],
	]) {
		assert.ok(runtime !== undefined && executable !== undefined);
		const log = join(context.evidence, `${modeName}-${runtime}.json`);
		run(executable, [context.verifier, installed, context.candidatePath], { cwd: root, env, log });
		proofs[runtime] = { path: log, sha256: hash(log), result: json(log) };
	}
	return { name: modeName, installLog, installLogSha256: hash(installLog), proofs };
}

/**
 * @returns {void}
 */
function main() {
	const { values } = parseArgs({
		options: { scope: { type: "string" }, receipt: { type: "string" }, pi: { type: "string" } },
	});
	assert.ok(
		values.scope !== undefined &&
			values.scope !== "" &&
			values.receipt !== undefined &&
			values.receipt !== "" &&
			values.pi !== undefined &&
			values.pi !== "",
		"Use --scope <scope.json> --receipt <path> --pi <official CLI>",
	);
	const scope = readScope(resolve(values.scope));
	const receiptPath = resolve(values.receipt);
	const evidence = dirname(receiptPath);
	mkdirSync(evidence, { recursive: true });
	/** @type {QualificationResult} */
	let result = { status: "pending", source: scope.head, candidateSha256: scope.candidateSha256 };
	writeJson(receiptPath, result);
	const directory = mkdtempSync(join(tmpdir(), "cursor-zod-installers-"));
	const baseEnv = environment(directory);
	try {
		const { receipt, candidatePath, reasons } = inspectScope(scope, directory, baseEnv, evidence);
		/** @type {QualificationModeResult[]} */
		const modes = [];
		result = {
			status: reasons.length > 0 ? "running" : "skipped",
			source: scope.head,
			releaseSource: scope.releaseSource,
			candidateSha256: scope.candidateSha256,
			previousTarballSha256: scope.previousTarballSha256,
			diffSha256: scope.diffSha256,
			runId: scope.runId,
			runAttempt: scope.runAttempt,
			reasons,
			modes,
		};
		if (reasons.length === 0) {
			writeJson(receiptPath, {
				...result,
				reason:
					"Runtime dependency metadata, lockfile graph, and bundled files are unchanged. No changed source line mentions Zod.",
			});
			console.log(`Zod installer qualification skipped: ${receiptPath}`);
			return;
		}
		const pi = realpathSync(resolve(values.pi));
		assert.ok(receipt.officialCliSha256 !== undefined, "candidate receipt missing hosts.official.cliSha256");
		assertEqualString(hash(pi), receipt.officialCliSha256, "Official Pi CLI differs from the selected release host");
		result.tools = {
			node: process.version,
			npm: captured("npm", ["--version"], { cwd: directory, env: baseEnv }),
			pnpm: captured("pnpm", ["--version"], { cwd: directory, env: baseEnv }),
			bun: captured("bun", ["--version"], { cwd: directory, env: baseEnv }),
			pi: captured(pi, ["--version"], { cwd: directory, env: baseEnv }),
			piSha256: hash(pi),
		};
		const verifier = resolve("scripts/lib/verify-release-install.mjs");
		/** @type {readonly (readonly [string, string | null])[]} */
		const matrix = [
			["npm", null],
			["pi-npm", "npm"],
			["npm-omit-peer", null],
			["pi-pnpm", "pnpm"],
			["pi-bun", "bun"],
		];
		for (const [modeName, manager] of matrix) {
			modes.push(
				runQualificationMode(modeName, manager, { directory, evidence, pi, receipt, scope, verifier, candidatePath }),
			);
		}
		assertEqualString(
			hash(scope.tarball),
			scope.candidateSha256,
			"Candidate tarball changed during installer qualification",
		);
		assertEqualString(
			hash(scope.previousTarball),
			scope.previousTarballSha256,
			"Previously published tarball changed during installer qualification",
		);
		assertEqualString(hash(scope.patch), scope.diffSha256, "Source diff changed during installer qualification");
		result.status = "passed";
		writeJson(receiptPath, result);
		console.log(`Zod installer qualification passed: ${receiptPath}`);
	} catch (error) {
		writeJson(receiptPath, {
			...result,
			status: "failed",
			error: error instanceof Error ? error.message : String(error),
		});
		throw error;
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

main();
