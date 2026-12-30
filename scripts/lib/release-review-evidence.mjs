import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { ACCEPTED_CATALOG_STATUSES } from "./cursor-catalog-status.mjs";
import { latestPublishedRelease } from "./release-review-github.mjs";
import { hash, run } from "./release-review-io.mjs";
import { packPublishedPackage } from "./release-review-package.mjs";

const shaPattern = /^[a-f0-9]{40}$/;

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {string} json
 * @param {string} label
 * @returns {Record<string, unknown>}
 */
function parseJsonRecord(json, label) {
	/** @type {unknown} */
	const parsed = JSON.parse(json);
	assert.ok(isRecord(parsed), `Expected JSON object for ${label}`);
	return parsed;
}

/**
 * @param {Record<string, unknown>} record
 * @param {string} key
 * @param {string} label
 * @returns {string}
 */
function requireString(record, key, label) {
	const value = record[key];
	assert.ok(typeof value === "string", `Expected string ${label}.${key}`);
	return value;
}

/**
 * @param {string} root
 * @param {...string} args
 * @returns {string}
 */
function git(root, ...args) {
	return run("git", args, { cwd: root });
}

/**
 * @param {string} root
 * @returns {void}
 */
export function requireCleanCheckout(root) {
	git(root, "diff", "--quiet", "--no-ext-diff", "--no-textconv");
	git(root, "diff", "--cached", "--quiet", "--no-ext-diff", "--no-textconv");
}

/**
 * @param {string} root
 * @param {string} ref
 * @returns {string}
 */
function commit(root, ref) {
	const sha = git(root, "rev-parse", "--verify", `${ref}^{commit}`);
	assert.match(sha, shaPattern, `Not a commit: ${ref}`);
	return sha;
}

/**
 * @returns {string}
 */
export function repositoryRoot() {
	return git(process.cwd(), "rev-parse", "--show-toplevel");
}

/**
 * @param {string} root
 * @returns {{
 *   source: string,
 *   catalogSha256: string,
 *   generatorSha256: string,
 *   runId: string | undefined,
 *   runAttempt: string | undefined,
 * }}
 */
export function catalogIdentity(root) {
	return {
		source: commit(root, "HEAD"),
		catalogSha256: hash(join(root, "src/cursor-fallback-models.generated.ts")),
		generatorSha256: hash(join(root, "scripts/refresh-cursor-model-snapshots.mjs")),
		runId: process.env["GITHUB_RUN_ID"],
		runAttempt: process.env["GITHUB_RUN_ATTEMPT"],
	};
}

/**
 * @param {string} manifestPath
 * @returns {Record<string, unknown>}
 */
function parseCandidateManifest(manifestPath) {
	return parseJsonRecord(readFileSync(manifestPath, "utf8"), "candidate manifest");
}

/**
 * @param {string} json
 * @param {string} label
 * @returns {{ name: string, version: string }}
 */
function parsePackageManifest(json, label) {
	const record = parseJsonRecord(json, label);
	return {
		name: requireString(record, "name", label),
		version: requireString(record, "version", label),
	};
}

/**
 * @typedef {{
 *   source: string,
 *   releaseSource?: string | undefined,
 *   artifact: string,
 *   catalogReceipt: string,
 * }} ReleaseScopeOptions
 */

/**
 * @param {unknown} actual
 * @param {string} expected
 * @param {string} [message]
 * @returns {void}
 */
function assertStringEqual(actual, expected, message) {
	assert.equal(actual, expected, message);
}

/**
 * @param {string} root
 * @param {ReleaseScopeOptions} options
 * @param {string} directory
 * @returns {Promise<{
 *   base: string,
 *   baselineTag: string,
 *   head: string,
 *   releaseSource: string,
 *   tarball: string,
 *   candidateSha256: string,
 *   candidateManifest: string,
 *   candidateManifestSha256: string,
 *   previousTarball: string,
 *   previousTarballSha256: string,
 *   patch: string,
 *   diffSha256: string,
 *   catalogReceiptSha256: string,
 *   runId: string,
 *   runAttempt: string,
 * }>}
 */
export async function captureReleaseScope(root, options, directory) {
	requireCleanCheckout(root);
	const source = commit(root, "HEAD");
	assertStringEqual(source, options.source, "Checkout differs from the planned release source");
	const releaseSource = options.releaseSource ?? "";
	assert.match(releaseSource, shaPattern, "Missing original release source");
	run("git", ["merge-base", "--is-ancestor", releaseSource, source], { cwd: root });
	const artifact = resolve(options.artifact);
	const candidateManifest = join(artifact, "release.json");
	const candidate = parseCandidateManifest(candidateManifest);
	const repository = process.env["GITHUB_REPOSITORY"] ?? "";
	assert.ok(repository.length > 0, "Missing GITHUB_REPOSITORY");
	assertStringEqual(candidate["repository"], repository, "Candidate repository differs from this run");
	assertStringEqual(candidate["source"], source, "Candidate source differs from the checkout");
	assertStringEqual(
		candidate["releaseSource"] ?? candidate["source"],
		releaseSource,
		"Candidate covers a different original merge",
	);
	const candidateFilename = requireString(candidate, "filename", "candidate manifest");
	assertStringEqual(basename(candidateFilename), candidateFilename, "Candidate filename is not local to its artifact");
	const tarball = join(artifact, candidateFilename);
	assert.equal(hash(tarball), candidate["sha256"], "Candidate tarball SHA-256 differs");
	assert.equal(
		`sha512-${hash(tarball, "sha512", "base64")}`,
		candidate["integrity"],
		"Candidate tarball integrity differs",
	);
	const manifest = parsePackageManifest(git(root, "show", `${source}:package.json`), "head package.json");
	assertStringEqual(candidate["name"], manifest.name);
	assertStringEqual(candidate["version"], manifest.version);
	const notes = join(artifact, "release-notes.md");
	const candidateNotes = requireString(candidate, "notes", "candidate manifest");
	assertStringEqual(
		readFileSync(notes, "utf8"),
		`${candidateNotes}\n`,
		"Candidate release notes differ from its receipt",
	);
	const catalogReceipt = resolve(options.catalogReceipt);
	const catalogOutput = `${catalogReceipt}.log`;
	const catalog = parseJsonRecord(readFileSync(catalogReceipt, "utf8"), "catalog receipt");
	const catalogStatus = typeof catalog["status"] === "string" ? catalog["status"] : "";
	assert.ok(ACCEPTED_CATALOG_STATUSES.has(catalogStatus), "Catalog check did not pass or report drift");
	assert.deepEqual(
		catalog,
		{ ...catalogIdentity(root), status: catalogStatus, outputSha256: hash(catalogOutput) },
		"Catalog check did not cover this source, run, and output",
	);
	assert.match(process.env["GITHUB_RUN_ID"] ?? "", /^\d+$/, "Missing GitHub run ID");
	assert.match(process.env["GITHUB_RUN_ATTEMPT"] ?? "", /^\d+$/, "Missing GitHub run attempt");

	const release = await latestPublishedRelease(repository, process.env["GH_TOKEN"]);
	assert.ok(!release.draft && !release.prerelease, "The previous GitHub release is not published and stable");
	const base = commit(root, `refs/tags/${release.tag_name}`);
	const previousManifest = parsePackageManifest(git(root, "show", `${base}:package.json`), "previous package.json");
	assertStringEqual(previousManifest.name, manifest.name);
	assertStringEqual(release.tag_name, `v${previousManifest.version}`, "Published tag and manifest version differ");
	const previous = packPublishedPackage(root, previousManifest, directory);
	const patch = join(directory, "source.diff");
	run("git", ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--binary", base, source, "--"], {
		cwd: root,
		output: patch,
	});
	return {
		base,
		baselineTag: release.tag_name,
		head: source,
		releaseSource,
		tarball,
		candidateSha256: requireString(candidate, "sha256", "candidate manifest"),
		candidateManifest,
		candidateManifestSha256: hash(candidateManifest),
		previousTarball: previous.tarball,
		previousTarballSha256: hash(previous.tarball),
		patch,
		diffSha256: hash(patch),
		catalogReceiptSha256: hash(catalogReceipt),
		runId: requireString(catalog, "runId", "catalog receipt"),
		runAttempt: requireString(catalog, "runAttempt", "catalog receipt"),
	};
}
