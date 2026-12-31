import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const moduleUrl = new URL("../scripts/lib/release-review-package.mjs", import.meta.url).href;
const integrity = "sha512-7HFR2ICqcVIoIla/xndbZyIef2l1s98vdTxVFAFhk/LkfENDV8rVms2fQSTT3c14zpUIIu13SkMc6Plu+jTYpA==";

/**
 * @param {string} raw
 * @returns {{ tarball: string, receipt: string }}
 */
function parsePackOutput(raw) {
	/** @type {unknown} */
	const parsed = JSON.parse(raw);
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		!("tarball" in parsed) ||
		typeof parsed.tarball !== "string" ||
		!("receipt" in parsed) ||
		typeof parsed.receipt !== "string"
	) {
		throw new Error("Expected pack output with tarball and receipt paths");
	}
	return { tarball: parsed.tarball, receipt: parsed.receipt };
}

/**
 * @param {string} raw
 * @returns {string}
 */
function parseFirstPackIntegrity(raw) {
	/** @type {unknown} */
	const parsed = JSON.parse(raw);
	if (!Array.isArray(parsed) || parsed.length === 0) {
		throw new Error("Expected non-empty npm pack receipt array");
	}
	/** @type {unknown} */
	const first = parsed[0];
	if (typeof first !== "object" || first === null || !("integrity" in first) || typeof first.integrity !== "string") {
		throw new Error("Expected integrity string on first npm pack receipt entry");
	}
	return first.integrity;
}

// The receipt fields and npm argv follow the real npm pack of pi-cursor-sdk@0.5.5.
/**
 * @param {import("node:test").TestContext} t
 * @param {string} archive
 */
function runPack(t, archive) {
	const root = mkdtempSync(join(tmpdir(), "cursor release npm-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const bin = join(root, "bin"),
		evidence = join(root, "evidence");
	mkdirSync(bin);
	mkdirSync(evidence);
	const npm = join(bin, "npm");
	writeFileSync(
		npm,
		`#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2);
if (args[0] !== "pack" || args[1] !== "pi-cursor-sdk@0.5.5" || !args.includes("--min-release-age=0")) process.exit(2);
const destination = args[args.indexOf("--pack-destination") + 1];
const filename = "pi-cursor-sdk-0.5.5.tgz";
fs.writeFileSync(path.join(destination, filename), ${JSON.stringify(archive)});
console.log(JSON.stringify([{ name: "pi-cursor-sdk", version: "0.5.5", filename, integrity: ${JSON.stringify(integrity)} }]));
`,
	);
	chmodSync(npm, 0o755);
	const program = `
process.execPath = ${JSON.stringify(join(bin, "node"))};
const { packPublishedPackage } = await import(${JSON.stringify(moduleUrl)});
const result = packPublishedPackage(${JSON.stringify(root)}, { name: "pi-cursor-sdk", version: "0.5.5" }, ${JSON.stringify(evidence)});
console.log(JSON.stringify(result));
`;
	return spawnSync(process.execPath, ["--input-type=module", "-e", program], {
		encoding: "utf8",
		env: { HOME: root, USERPROFILE: root, PATH: process.env["PATH"] },
	});
}

await test("published npm pack receipt is bound to the downloaded archive", (t) => {
	const result = runPack(t, "reviewed archive bytes\n");
	assert.equal(result.status, 0, result.stderr);
	const receipt = parsePackOutput(result.stdout);
	assert.equal(readFileSync(receipt.tarball, "utf8"), "reviewed archive bytes\n");
	assert.equal(parseFirstPackIntegrity(readFileSync(receipt.receipt, "utf8")), integrity);
});

await test("published npm pack rejects an archive that does not match npm integrity", (t) => {
	const result = runPack(t, "different archive bytes\n");
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Previous npm tarball integrity differs/);
});
