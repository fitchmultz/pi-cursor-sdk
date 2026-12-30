#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const TSC_PATH = join(REPO_ROOT, "node_modules", "typescript", "bin", "tsc");
const DIAGNOSTIC_HEADER_RE = /^(.+?)\(\d+,\d+\): error (TS\d+):/u;
const FILELESS_DIAGNOSTIC_RE = /^error TS\d+:/u;

/**
 * @typedef {{
 *   readonly tscArgs: readonly string[];
 *   readonly allowedDiagnostics: readonly { readonly filePattern: RegExp; readonly code: string }[];
 * }} WaiverProbeSpec
 */

/** @type {Readonly<Record<string, WaiverProbeSpec>>} */
const PROBES = {
	"ts-skip-lib-check": {
		tscArgs: ["-p", "tsconfig.check.json", "--skipLibCheck", "false", "--pretty", "false"],
		allowedDiagnostics: [
			{ filePattern: /^node_modules\/@cursor\/sdk\/dist\/(?:esm|cjs)\/stubs\.d\.ts$/u, code: "TS2420" },
			{ filePattern: /^node_modules\/@modelcontextprotocol\/client\/dist\/.*\.d\.mts$/u, code: "TS2344" },
		],
	},
	"sdk-exact-optional-properties": {
		tscArgs: ["-p", "tsconfig.sdk-declarations.json", "--exactOptionalPropertyTypes", "--pretty", "false"],
		allowedDiagnostics: [
			{ filePattern: /^node_modules\/@cursor\/sdk\/dist\/(?:esm|cjs)\/stubs\.d\.ts$/u, code: "TS2420" },
		],
	},
};

/**
 * @param {string} output
 * @param {WaiverProbeSpec} spec
 * @returns {number}
 */
function classifyDiagnostics(output, spec) {
	let matchedCount = 0;
	for (const line of output.split(/\r?\n/u)) {
		if (FILELESS_DIAGNOSTIC_RE.test(line)) {
			return 2;
		}
		const match = DIAGNOSTIC_HEADER_RE.exec(line);
		if (match === null) {
			continue;
		}
		const filePath = (match[1] ?? "").replace(/\\/gu, "/");
		const code = match[2] ?? "";
		const allowed = spec.allowedDiagnostics.some((entry) => entry.code === code && entry.filePattern.test(filePath));
		if (!allowed) {
			return 2;
		}
		matchedCount += 1;
	}
	return matchedCount > 0 ? 1 : 2;
}

/**
 * @returns {number}
 */
function main() {
	const waiverId = process.argv[2];
	const spec = waiverId !== undefined ? PROBES[waiverId] : undefined;
	if (spec === undefined || process.argv.length !== 3) {
		process.stderr.write("Usage: probe-ts-waiver.mjs <ts-skip-lib-check|sdk-exact-optional-properties>\n");
		return 2;
	}
	if (!existsSync(TSC_PATH)) {
		process.stderr.write(`Missing TypeScript compiler at ${TSC_PATH}\n`);
		return 2;
	}
	const result = spawnSync(process.execPath, [TSC_PATH, ...spec.tscArgs], {
		cwd: REPO_ROOT,
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
	if (result.error !== undefined || result.signal !== null) {
		return 2;
	}
	if (result.status === 0) {
		return 0;
	}
	if (result.status !== 2) {
		return 2;
	}
	const combinedOutput = `${result.stdout}\n${result.stderr}`;
	return classifyDiagnostics(combinedOutput, spec);
}

process.exitCode = main();
