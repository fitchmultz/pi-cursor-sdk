#!/usr/bin/env node
/**
 * Builds a digest-verified schema-1 official Pi installer cache without calling
 * rate-limited GitHub REST API endpoints (required for tokenless Tart VMs and
 * shared hosted macOS runners). Verifies npm registry cohort integrity, release
 * SHA256SUMS, and byte-exact parity with the tagged source commit install-lock.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const CODING_AGENT = "@earendil-works/pi-coding-agent";
const NPM_REGISTRY = "https://registry.npmjs.org/";
const PI_REPO_GIT = "https://github.com/earendil-works/pi.git";
const PI_RELEASES_BASE = "https://github.com/earendil-works/pi/releases";
const PI_RAW_BASE = "https://raw.githubusercontent.com/earendil-works/pi";
const INSTALLER_MANIFEST = "pi-coding-agent-install-package.json";
const INSTALLER_LOCK = "pi-coding-agent-install-package-lock.json";
const FULL_SHA_RE = /^[a-f0-9]{40}$/u;
const SHA256_RE = /^[a-f0-9]{64}$/u;
const COHORT_DECLARATIONS = [
	"dependencies",
	"optionalDependencies",
	"peerDependencies",
	"peerDependenciesMeta",
	"engines",
	"bin",
];

/**
 * @typedef {{
 *   version: string;
 *   integrity: string;
 *   tarball: string;
 *   gitHead: unknown;
 *   cohort: Record<string, string>;
 *   packages: Record<string, Record<string, unknown> & { dist: Record<string, unknown> & { integrity: string; tarball: string } }>;
 * }} OfficialRelease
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
 * @returns {value is (...args: unknown[]) => unknown}
 */
function isCallable(value) {
	return typeof value === "function";
}

/**
 * @param {unknown} value
 * @param {string} message
 * @returns {Record<string, unknown>}
 */
function readRecord(value, message) {
	assert.ok(isRecord(value), message);
	return value;
}

/**
 * @param {Buffer | Uint8Array | string} data
 * @returns {string}
 */
function sha256Hex(data) {
	return createHash("sha256").update(data).digest("hex");
}

/**
 * @param {string} automationDir
 * @returns {Promise<{
 *   officialRelease: (version: string) => Promise<OfficialRelease>;
 *   releaseFetch: (service: string, url: string, options?: { attemptTimeoutMs?: number }) => Promise<Response>;
 * }>}
 */
async function loadAutomationHelpers(automationDir) {
	/** @type {unknown} */
	const installerMod = await import(pathToFileURL(join(automationDir, "scripts", "official-installer.mjs")).href);
	/** @type {unknown} */
	const fetchMod = await import(pathToFileURL(join(automationDir, "scripts", "release-fetch.mjs")).href);
	const officialReleaseFn = isRecord(installerMod) ? installerMod["officialRelease"] : undefined;
	const releaseFetchFn = isRecord(fetchMod) ? fetchMod["releaseFetch"] : undefined;
	assert.ok(isCallable(officialReleaseFn), "Missing officialRelease");
	assert.ok(isCallable(releaseFetchFn), "Missing releaseFetch");
	return {
		officialRelease: async (version) => {
			/** @type {unknown} */
			const result = await officialReleaseFn(version);
			const record = readRecord(result, "Invalid officialRelease result");
			assert.ok(
				typeof record["version"] === "string" &&
					typeof record["integrity"] === "string" &&
					typeof record["tarball"] === "string" &&
					isRecord(record["cohort"]) &&
					isRecord(record["packages"]),
				"Incomplete officialRelease metadata",
			);
			/** @type {Record<string, string>} */
			const cohort = {};
			for (const [k, v] of Object.entries(record["cohort"])) {
				assert.ok(typeof v === "string", `Invalid cohort entry: ${k}`);
				cohort[k] = v;
			}
			/** @type {OfficialRelease["packages"]} */
			const packages = {};
			for (const [k, v] of Object.entries(record["packages"])) {
				const pkg = readRecord(v, `Invalid cohort package: ${k}`);
				const dist = readRecord(pkg["dist"], `Invalid cohort dist: ${k}`);
				assert.ok(
					typeof dist["integrity"] === "string" && typeof dist["tarball"] === "string",
					`Missing dist fields: ${k}`,
				);
				packages[k] = {
					...pkg,
					dist: { ...dist, integrity: dist["integrity"], tarball: dist["tarball"] },
				};
			}
			return {
				version: record["version"],
				integrity: record["integrity"],
				tarball: record["tarball"],
				gitHead: record["gitHead"],
				cohort,
				packages,
			};
		},
		releaseFetch: async (service, url, options) => {
			/** @type {unknown} */
			const response = await releaseFetchFn(service, url, options);
			assert.ok(response instanceof Response, `Invalid fetch response for ${url}`);
			return response;
		},
	};
}

/**
 * Resolves the tagged commit SHA via git smart HTTP (zero GitHub REST API calls).
 *
 * @param {string} tag
 * @returns {string}
 */
function resolveTagCommit(tag) {
	const result = spawnSync("git", ["ls-remote", "--tags", PI_REPO_GIT, `refs/tags/${tag}`, `refs/tags/${tag}^{}`], {
		encoding: "utf8",
		env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
		timeout: 30_000,
	});
	if (result.error !== undefined) {
		throw result.error;
	}
	assert.equal(result.status, 0, `git ls-remote failed for ${tag}: ${result.stderr}`);
	/** @type {Map<string, string>} */
	const refs = new Map();
	for (const line of result.stdout.trim().split("\n")) {
		const trimmed = line.trim();
		if (trimmed.length === 0) {
			continue;
		}
		const [sha, refName] = trimmed.split(/\s+/u);
		if (sha !== undefined && refName !== undefined) {
			refs.set(refName, sha);
		}
	}
	const commitSha = refs.get(`refs/tags/${tag}^{}`) ?? refs.get(`refs/tags/${tag}`);
	assert.ok(commitSha !== undefined && FULL_SHA_RE.test(commitSha), `Could not resolve commit SHA for tag ${tag}`);
	return commitSha;
}

/**
 * @param {Record<string, unknown>} entry
 * @param {string} name
 * @param {OfficialRelease} release
 * @returns {string}
 */
function publishedIntegrity(entry, name, release) {
	const published = release.packages[name];
	assert.ok(published !== undefined, `Official lock contains an unpublished cohort member: ${name}`);
	assert.equal(entry["version"], release.version, `Official lock version mismatch: ${name}`);
	assert.equal(entry["resolved"], published.dist.tarball, `Official lock artifact mismatch: ${name}`);
	for (const key of COHORT_DECLARATIONS) {
		assert.ok(
			isDeepStrictEqual(entry[key] ?? {}, published[key] ?? {}),
			`Official lock declaration mismatch: ${name}/${key}`,
		);
	}
	if (entry["integrity"] !== undefined) {
		assert.equal(entry["integrity"], published.dist.integrity, `Official lock integrity mismatch: ${name}`);
	}
	return published.dist.integrity;
}

/**
 * @param {Record<string, unknown>} packages
 * @param {OfficialRelease} release
 * @returns {Record<string, string>}
 */
function freezeOfficialLock(packages, release) {
	/** @type {Record<string, string>} */
	const cohort = {};
	for (const [pkgPath, value] of Object.entries(packages)) {
		if (pkgPath === "") {
			continue;
		}
		const entry = readRecord(value, `Unfrozen official runtime package: ${pkgPath}`);
		const name = pkgPath.replace(/^.*node_modules\//u, "");
		if (name.startsWith("@earendil-works/")) {
			entry["integrity"] = publishedIntegrity(entry, name, release);
			cohort[name] = release.version;
		}
		const { integrity, resolved } = entry;
		assert.ok(
			typeof integrity === "string" &&
				integrity.length > 0 &&
				typeof resolved === "string" &&
				resolved.startsWith(NPM_REGISTRY),
			`Unfrozen official runtime package: ${pkgPath}`,
		);
	}
	return cohort;
}

/**
 * @param {Awaited<ReturnType<typeof loadAutomationHelpers>>["releaseFetch"]} releaseFetch
 * @param {string} url
 * @returns {Promise<Buffer>}
 */
async function fetchBytes(releaseFetch, url) {
	const response = await releaseFetch("GitHub", url, { attemptTimeoutMs: 30_000 });
	assert.ok(response.ok, `Official installer download failed: ${url} (HTTP ${String(response.status)})`);
	return Buffer.from(await response.arrayBuffer());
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
	for (let i = 0; i < argv.length; i += 1) {
		const flag = argv[i];
		const value = argv[i + 1];
		if (value === undefined) {
			throw new Error(`Missing value for ${String(flag)}`);
		}
		if (flag === "--automation") {
			automation = resolve(value);
		} else if (flag === "--official-version") {
			version = value;
		} else if (flag === "--output") {
			output = resolve(value);
		} else if (flag === "--expected-sha256") {
			assert.ok(SHA256_RE.test(value), `Invalid --expected-sha256 digest: ${value}`);
			expectedSha256 = value;
		} else {
			throw new Error(`Unknown flag: ${String(flag)}`);
		}
		i += 1;
	}
	assert.ok(
		automation !== undefined && output !== undefined,
		"Usage: --automation DIR --output FILE [--official-version VER] [--expected-sha256 SHA256]",
	);
	return { automation, version, output, expectedSha256 };
}

const { automation, version, output, expectedSha256 } = parseArgs(process.argv.slice(2));
const { officialRelease, releaseFetch } = await loadAutomationHelpers(automation);
const release = await officialRelease(version);
const tag = `v${release.version}`;
const sourceRef = resolveTagCommit(tag);

const [manifestBytes, lockBytes, sumsBytes] = await Promise.all([
	fetchBytes(releaseFetch, `${PI_RELEASES_BASE}/download/${tag}/${INSTALLER_MANIFEST}`),
	fetchBytes(releaseFetch, `${PI_RELEASES_BASE}/download/${tag}/${INSTALLER_LOCK}`),
	fetchBytes(releaseFetch, `${PI_RELEASES_BASE}/download/${tag}/SHA256SUMS`),
]);

const manifestSha256 = sha256Hex(manifestBytes);
const lockSha256 = sha256Hex(lockBytes);
const sumsSha256 = sha256Hex(sumsBytes);
const sumsLines = sumsBytes.toString("utf8").trim().split(/\r?\n/u);

for (const { name, hash, source } of [
	{ name: INSTALLER_MANIFEST, hash: manifestSha256, source: "package.json" },
	{ name: INSTALLER_LOCK, hash: lockSha256, source: "package-lock.json" },
]) {
	assert.ok(sumsLines.includes(`${hash}  ${name}`), `Official SHA256SUMS mismatch: ${name}`);
	const lockedBytes = await fetchBytes(
		releaseFetch,
		`${PI_RAW_BASE}/${sourceRef}/packages/coding-agent/install-lock/${source}`,
	);
	assert.ok(
		sha256Hex(lockedBytes) === hash,
		`Official installer differs from tagged source lock: ${source} at ${sourceRef}`,
	);
}

/** @type {unknown} */
const parsedManifest = JSON.parse(manifestBytes.toString("utf8"));
/** @type {unknown} */
const parsedLock = JSON.parse(lockBytes.toString("utf8"));
const manifest = readRecord(parsedManifest, "Invalid official installer manifest");
const lock = readRecord(parsedLock, "Invalid official installer lock");
assert.equal(manifest["name"], `${CODING_AGENT}-install`);
assert.equal(manifest["version"], release.version);
assert.deepEqual(manifest["dependencies"], { [CODING_AGENT]: release.version });
assert.equal(lock["lockfileVersion"], 3);
const packages = readRecord(lock["packages"], "Invalid official installer lock packages");
const root = readRecord(packages[""], "Invalid official installer root package");
assert.equal(root["version"], release.version);
assert.deepEqual(root["dependencies"], manifest["dependencies"]);
assert.ok(
	isDeepStrictEqual(freezeOfficialLock(packages, release), release.cohort),
	"Official installer cohort differs from resolved npm release",
);

const bundle = {
	schema: 1,
	release,
	installer: {
		manifest,
		lock,
		provenance: {
			sourceRef,
			releaseUrl: `${PI_RELEASES_BASE}/tag/${tag}`,
			manifestSha256,
			lockSha256,
			sumsSha256,
		},
	},
};

const bytes = Buffer.from(`${JSON.stringify(bundle)}\n`, "utf8");
const actualSha256 = sha256Hex(bytes);
if (expectedSha256 !== undefined) {
	assert.ok(
		actualSha256 === expectedSha256,
		`Official installer cache SHA-256 mismatch: expected ${expectedSha256}, got ${actualSha256}`,
	);
}
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, bytes);
process.stdout.write(`${release.version}\t${actualSha256}\n`);
