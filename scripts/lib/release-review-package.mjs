import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { sealedNodePath } from "./cursor-smoke-env.mjs";
import { hash, run } from "./release-review-io.mjs";

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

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
 * @param {{ name: string, version: string }} manifest
 * @param {string} directory
 * @returns {{ tarball: string, receipt: string }}
 */
export function packPublishedPackage(root, manifest, directory) {
	const destination = join(directory, "previous-tarball");
	mkdirSync(destination);
	const output = join(directory, "npm-pack.json");
	const env = {
		PATH: sealedNodePath(),
		HOME: directory,
		TMPDIR: directory,
		npm_config_cache: join(directory, "npm-cache"),
		npm_config_registry: "https://registry.npmjs.org/",
	};
	run(
		"npm",
		[
			"pack",
			`${manifest.name}@${manifest.version}`,
			"--ignore-scripts",
			"--min-release-age=0",
			"--pack-destination",
			destination,
			"--json",
		],
		{ cwd: root, env, output },
	);
	/** @type {unknown} */
	const data = JSON.parse(readFileSync(output, "utf8"));
	/** @type {unknown[]} */
	let entries = [];
	if (Array.isArray(data)) {
		entries = data;
	} else if (isRecord(data)) {
		entries = Object.values(data);
	}
	assert.equal(entries.length, 1, "Expected one previously published npm tarball");
	const [packed] = entries;
	assert.ok(
		isRecord(packed) &&
			typeof packed["name"] === "string" &&
			typeof packed["version"] === "string" &&
			typeof packed["filename"] === "string" &&
			typeof packed["integrity"] === "string",
		"Expected npm pack metadata entry",
	);
	assertStringEqual(packed["name"], manifest.name);
	assertStringEqual(packed["version"], manifest.version);
	assertStringEqual(basename(packed["filename"]), packed["filename"]);
	const tarball = join(destination, packed["filename"]);
	assertStringEqual(
		`sha512-${hash(tarball, "sha512", "base64")}`,
		packed["integrity"],
		"Previous npm tarball integrity differs",
	);
	return { tarball, receipt: output };
}
