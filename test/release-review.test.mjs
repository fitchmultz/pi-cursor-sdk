import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("../scripts/release-review.mjs", import.meta.url));
const installers = fileURLToPath(new URL("../scripts/qualify-zod-installers.mjs", import.meta.url));

/**
 * @param {string} raw
 * @returns {Record<string, unknown>}
 */
function parseJsonRecord(raw) {
	/** @type {unknown} */
	const parsed = JSON.parse(raw);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error("Expected JSON object");
	}
	return Object.fromEntries(Object.entries(parsed));
}

/**
 * @param {string} cwd
 * @param {string} executable
 * @param {readonly string[]} args
 * @returns {string}
 */
function command(cwd, executable, args) {
	const home = dirname(cwd);
	const result = spawnSync(executable, args, {
		cwd,
		env: {
			PATH: process.env["PATH"],
			HOME: home,
			USERPROFILE: home,
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_CONFIG_GLOBAL: join(home, "gitconfig"),
		},
		encoding: "utf8",
	});
	assert.equal(result.status, 0, result.stderr);
	return result.stdout.trim();
}

/**
 * @param {import("node:test").TestContext} t
 */
function fixture(t) {
	const directory = realpathSync(mkdtempSync(join(tmpdir(), "cursor qualification test-")));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const repo = join(directory, "repo");
	mkdirSync(repo);
	command(repo, "git", ["init", "--quiet"]);
	command(repo, "git", ["config", "user.email", "test@example.invalid"]);
	command(repo, "git", ["config", "user.name", "Qualification Test"]);
	command(repo, "git", ["config", "core.autocrlf", "false"]);
	writeFileSync(join(repo, "package.json"), '{"name":"pi-cursor-sdk","version":"0.9.0"}\n');
	writeFileSync(join(repo, "package-lock.json"), '{"packages":{}}\n');
	command(repo, "git", ["add", "."]);
	command(repo, "git", ["commit", "--quiet", "-m", "baseline"]);
	command(repo, "git", ["tag", "v0.9.0"]);
	const base = command(repo, "git", ["rev-parse", "HEAD"]);
	const receipt = join(directory, "catalog.json");
	const env = {
		PATH: process.env["PATH"],
		HOME: directory,
		USERPROFILE: directory,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: join(directory, "gitconfig"),
		npm_config_cache: join(directory, "npm-cache"),
		npm_config_offline: "true",
		GITHUB_REPOSITORY: "fitchmultz/pi-cursor-sdk",
		GITHUB_RUN_ID: "123",
		GITHUB_RUN_ATTEMPT: "1",
		CURSOR_API_KEY: "catalog-key-for-test",
	};
	return {
		repo,
		base,
		receipt,
		env,
		/**
		 * @param {string[]} args
		 */
		run: (...args) => spawnSync(process.execPath, [script, ...args], { cwd: repo, env, encoding: "utf8" }),
	};
}

await test("release preparation rejects a candidate whose bytes differ from its receipt before accessing GitHub", (t) => {
	const f = fixture(t);
	const artifact = join(f.repo, "artifact");
	mkdirSync(artifact);
	writeFileSync(join(artifact, "candidate.tgz"), "different bytes");
	writeFileSync(
		join(artifact, "release.json"),
		JSON.stringify({
			repository: "fitchmultz/pi-cursor-sdk",
			source: f.base,
			releaseSource: f.base,
			filename: "candidate.tgz",
			sha256: "not-the-candidate-hash",
		}),
	);
	const result = f.run(
		"release-prepare",
		"--source",
		f.base,
		"--release-source",
		f.base,
		"--artifact",
		artifact,
		"--catalog-receipt",
		join(f.repo, "not-needed.json"),
		"--evidence",
		join(f.repo, "evidence"),
	);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Candidate tarball SHA-256 differs/);
});

await test("catalog qualification refuses a staged change instead of binding it to HEAD", (t) => {
	const f = fixture(t);
	writeFileSync(join(f.repo, "candidate.txt"), "staged\n");
	command(f.repo, "git", ["add", "candidate.txt"]);
	const result = f.run("catalog", "--receipt", f.receipt);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /git .*diff.* failed: 1/);
});

/**
 * @param {import("node:test").TestContext} t
 * @param {number} exitCode
 */
function setupCatalogRepo(t, exitCode) {
	const f = fixture(t);
	mkdirSync(join(f.repo, "src"));
	mkdirSync(join(f.repo, "scripts"));
	writeFileSync(join(f.repo, "src/cursor-fallback-models.generated.ts"), "catalog\n");
	writeFileSync(join(f.repo, "scripts/refresh-cursor-model-snapshots.mjs"), "generator\n");
	writeFileSync(
		join(f.repo, "package.json"),
		JSON.stringify({
			name: "pi-cursor-sdk",
			version: "1.0.0",
			scripts: {
				"check:cursor-snapshots": `node -e "console.log('catalog exit ${exitCode}'); process.exit(${exitCode})"`,
			},
		}) + "\n",
	);
	command(f.repo, "git", ["add", "."]);
	command(f.repo, "git", ["commit", "--quiet", "-m", "catalog setup"]);
	const head = command(f.repo, "git", ["rev-parse", "HEAD"]);
	return { ...f, head };
}

await test("catalog qualification passes on a match and fails on service errors", (t) => {
	const passed = setupCatalogRepo(t, 0);
	const passedResult = passed.run("catalog", "--receipt", passed.receipt);
	assert.equal(passedResult.status, 0, passedResult.stderr);
	assert.equal(parseJsonRecord(readFileSync(passed.receipt, "utf8"))["status"], "passed");

	const errored = setupCatalogRepo(t, 1);
	const erroredResult = errored.run("catalog", "--receipt", errored.receipt);
	assert.equal(erroredResult.status, 1, erroredResult.stdout);
	assert.equal(parseJsonRecord(readFileSync(errored.receipt, "utf8"))["status"], "failed");
	assert.match(erroredResult.stderr, /The authenticated Cursor catalog check failed/);
});

await test("stale catalog receipts qualify the retained candidate against the previous release", (t) => {
	const stale = setupCatalogRepo(t, 2);
	const staleResult = stale.run("catalog", "--receipt", stale.receipt);
	assert.equal(staleResult.status, 0, staleResult.stderr);
	const staleReceipt = parseJsonRecord(readFileSync(stale.receipt, "utf8"));
	assert.equal(staleReceipt["status"], "stale");
	assert.match(
		staleResult.stdout,
		/^::warning file=src\/cursor-fallback-models\.generated\.ts,title=Cursor fallback catalog is stale::/m,
	);
	const staleLog = readFileSync(`${stale.receipt}.log`, "utf8");
	assert.equal(staleReceipt["outputSha256"], createHash("sha256").update(staleLog).digest("hex"));
	assert.doesNotMatch(staleLog, /^::warning /m);

	const directory = dirname(stale.receipt);
	const artifact = join(directory, "artifact");
	mkdirSync(artifact);
	const tarballPath = join(artifact, "candidate.tgz");
	command(stale.repo, "git", ["archive", "--format=tar.gz", "--prefix=package/", "-o", tarballPath, stale.head]);
	const previous = join(directory, "previous.tgz");
	command(stale.repo, "git", ["archive", "--format=tar.gz", "--prefix=package/", "-o", previous, stale.base]);
	writeFileSync(join(artifact, "release-notes.md"), "Release notes\n");
	writeFileSync(
		join(artifact, "release.json"),
		JSON.stringify({
			repository: "fitchmultz/pi-cursor-sdk",
			name: "pi-cursor-sdk",
			version: "1.0.0",
			source: stale.head,
			releaseSource: stale.head,
			filename: "candidate.tgz",
			sha256: createHash("sha256").update(readFileSync(tarballPath)).digest("hex"),
			integrity: `sha512-${createHash("sha512").update(readFileSync(tarballPath)).digest("base64")}`,
			notes: "Release notes",
		}),
	);

	// Exercise the scope and installer CLIs, substituting only GitHub and the registry.
	const npm = join(directory, "npm");
	writeFileSync(
		npm,
		`#!/usr/bin/env node
const { copyFileSync } = require("node:fs");
const { join } = require("node:path");
const destination = process.argv[process.argv.indexOf("--pack-destination") + 1];
copyFileSync(${JSON.stringify(previous)}, join(destination, "previous.tgz"));
console.log(JSON.stringify([{ name: "pi-cursor-sdk", version: "0.9.0", filename: "previous.tgz",
	integrity: "sha512-${createHash("sha512").update(readFileSync(previous)).digest("base64")}" }]));
`,
	);
	chmodSync(npm, 0o755);
	const setup = join(directory, "services.mjs");
	writeFileSync(
		setup,
		`
process.execPath = ${JSON.stringify(join(directory, "node"))};
globalThis.fetch = async url => {
	if (url !== "https://api.github.com/repos/fitchmultz/pi-cursor-sdk/releases/latest") throw new Error(url);
	return Response.json({ tag_name: "v0.9.0", draft: false, prerelease: false });
};
`,
	);
	/**
	 * @param {string} name
	 */
	const prepare = (name) =>
		spawnSync(
			process.execPath,
			[
				"--import",
				setup,
				script,
				"release-prepare",
				"--source",
				stale.head,
				"--release-source",
				stale.head,
				"--artifact",
				artifact,
				"--catalog-receipt",
				stale.receipt,
				"--evidence",
				join(directory, name),
			],
			{ cwd: stale.repo, env: { ...stale.env, GH_TOKEN: "fixture" }, encoding: "utf8" },
		);
	const prepared = prepare("scope");
	assert.equal(prepared.status, 0, prepared.stderr);
	const scope = join(directory, "scope/scope.json");
	const receipt = join(directory, "installers/receipt.json");
	const qualified = spawnSync(
		process.execPath,
		[installers, "--scope", scope, "--receipt", receipt, "--pi", process.execPath],
		{ cwd: stale.repo, env: stale.env, encoding: "utf8" },
	);
	assert.equal(qualified.status, 0, qualified.stderr);
	const result = parseJsonRecord(readFileSync(receipt, "utf8"));
	assert.equal(result["status"], "skipped");
	assert.equal(result["source"], stale.head);
	assert.equal(result["previousTarballSha256"], createHash("sha256").update(readFileSync(previous)).digest("hex"));

	writeFileSync(stale.receipt, JSON.stringify({ ...staleReceipt, runAttempt: "2" }));
	const wrongAttempt = prepare("wrong-attempt");
	assert.equal(wrongAttempt.status, 1);
	assert.match(wrongAttempt.stderr, /Catalog check did not cover this source, run, and output/);
	writeFileSync(stale.receipt, JSON.stringify({ ...staleReceipt, status: "failed" }));
	const failed = prepare("failed");
	assert.equal(failed.status, 1);
	assert.match(failed.stderr, /Catalog check did not pass or report drift/);
});
