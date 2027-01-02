#!/usr/bin/env node
/**
 * Builds a digest-verified schema-1 official Pi installer cache using the pinned
 * shared automation's tokenless `resolveOfficialHost()` path (required for
 * tokenless Tart VMs and shared hosted macOS runners).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const LATEST_OFFICIAL_URL = "https://registry.npmjs.org/@earendil-works/pi-coding-agent/latest";
const SEMVER_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
const SHA256_RE = /^[a-f0-9]{64}$/u;

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {value is (...args: unknown[]) => unknown}
 */
function isCallable(value) {
	return typeof value === "function";
}

/**
 * @param {readonly string[]} argv
 * @returns {{ automation: string; version: string; output: string; expectedSha256: string | undefined }}
 */
function parseArgs(argv) {
	/** @type {string | undefined} */
	let automation;
	let version = "latest";
	/** @type {string | undefined} */
	let output;
	/** @type {string | undefined} */
	let expectedSha256;
	for (let i = 0; i < argv.length; i += 2) {
		const flag = argv[i];
		const value = argv[i + 1];
		if (value === undefined || value.length === 0) {
			throw new Error(`Missing value for ${String(flag)}`);
		}
		if (flag === "--automation") {
			automation = resolve(value);
		} else if (flag === "--official-version") {
			assert.ok(
				value === "latest" || SEMVER_RE.test(value),
				`Invalid --official-version (exact stable semver or "latest" required): ${value}`,
			);
			version = value;
		} else if (flag === "--output") {
			output = resolve(value);
		} else if (flag === "--expected-sha256") {
			assert.ok(SHA256_RE.test(value), `Invalid --expected-sha256 digest: ${value}`);
			expectedSha256 = value;
		} else {
			throw new Error(`Unknown flag: ${String(flag)}`);
		}
	}
	assert.ok(
		automation !== undefined && output !== undefined,
		"Usage: --automation DIR --output FILE [--official-version VER] [--expected-sha256 SHA256]",
	);
	return { automation, version, output, expectedSha256 };
}

/**
 * @param {string} automationDir
 * @returns {Promise<string>}
 */
async function resolveLatestStableVersion(automationDir) {
	/** @type {unknown} */
	const fetchMod = await import(pathToFileURL(join(automationDir, "scripts", "release-fetch.mjs")).href);
	const releaseFetchFn = isRecord(fetchMod) ? fetchMod["releaseFetch"] : undefined;
	assert.ok(isCallable(releaseFetchFn), "Missing releaseFetch");
	/** @type {unknown} */
	const response = await releaseFetchFn("npm", LATEST_OFFICIAL_URL, {
		headers: { accept: "application/json" },
		attemptTimeoutMs: 30_000,
	});
	assert.ok(response instanceof Response, "Invalid releaseFetch response");
	assert.ok(response.ok, `Official Pi latest metadata lookup failed: HTTP ${String(response.status)}`);
	/** @type {unknown} */
	const metadata = JSON.parse(await response.text());
	assert.ok(
		isRecord(metadata) &&
			metadata["name"] === "@earendil-works/pi-coding-agent" &&
			typeof metadata["version"] === "string" &&
			SEMVER_RE.test(metadata["version"]),
		"Invalid official Pi latest version metadata",
	);
	return metadata["version"];
}

/**
 * @param {string} automationDir
 * @returns {Promise<(version: string, options: { cachePath: string; tokenless: true }) => Promise<{ releaseVersion: string; cacheSha256: string }>>}
 */
async function loadOfficialHostResolver(automationDir) {
	/** @type {unknown} */
	const installerMod = await import(pathToFileURL(join(automationDir, "scripts", "official-installer.mjs")).href);
	const resolveOfficialHostFn = isRecord(installerMod) ? installerMod["resolveOfficialHost"] : undefined;
	assert.ok(isCallable(resolveOfficialHostFn), "Missing resolveOfficialHost");
	return async (version, options) => {
		/** @type {unknown} */
		const resolved = await resolveOfficialHostFn(version, options);
		assert.ok(isRecord(resolved), "Invalid resolveOfficialHost result");
		const release = resolved["release"];
		assert.ok(isRecord(release) && typeof release["version"] === "string", "Missing resolved release.version");
		const cacheSha256 = resolved["cacheSha256"];
		assert.ok(
			typeof cacheSha256 === "string" && SHA256_RE.test(cacheSha256),
			"Missing or invalid resolved cacheSha256",
		);
		return { releaseVersion: release["version"], cacheSha256 };
	};
}

const { automation, version, output, expectedSha256 } = parseArgs(process.argv.slice(2));
const exactVersion = version === "latest" ? await resolveLatestStableVersion(automation) : version;
const resolveOfficialHost = await loadOfficialHostResolver(automation);
const outputDir = dirname(output);
mkdirSync(outputDir, { recursive: true });
const stagingPath = join(outputDir, `.${basename(output)}.${String(process.pid)}.${randomUUID()}.tmp`);

let committed = false;
try {
	const { releaseVersion, cacheSha256 } = await resolveOfficialHost(exactVersion, {
		cachePath: stagingPath,
		tokenless: true,
	});
	assert.ok(
		releaseVersion === exactVersion,
		`Official installer version mismatch: expected ${exactVersion}, got ${releaseVersion}`,
	);
	if (expectedSha256 !== undefined) {
		assert.ok(
			cacheSha256 === expectedSha256,
			`Official installer cache SHA-256 mismatch: expected ${expectedSha256}, got ${cacheSha256}`,
		);
	}
	renameSync(stagingPath, output);
	committed = true;
	process.stdout.write(`${releaseVersion}\t${cacheSha256}\n`);
} finally {
	if (!committed) {
		rmSync(stagingPath, { force: true });
	}
}
