import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { sealedNodePath } from "./cursor-smoke-env.mjs";
import { hash, run } from "./release-review-io.mjs";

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
	const data = JSON.parse(readFileSync(output, "utf8"));
	const entries = Array.isArray(data) ? data : Object.values(data);
	assert.equal(entries.length, 1, "Expected one previously published npm tarball");
	const [packed] = entries;
	assert.equal(packed.name, manifest.name);
	assert.equal(packed.version, manifest.version);
	assert.equal(basename(packed.filename), packed.filename);
	const tarball = join(destination, packed.filename);
	assert.equal(
		`sha512-${hash(tarball, "sha512", "base64")}`,
		packed.integrity,
		"Previous npm tarball integrity differs",
	);
	return { tarball, receipt: output };
}
