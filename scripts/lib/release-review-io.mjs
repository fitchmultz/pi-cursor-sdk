import assert from "node:assert/strict";
import { closeSync, openSync, writeFileSync } from "node:fs";
import { spawnSync } from "cross-spawn";

export { hash } from "./release-review-hash.mjs";

/**
 * @param {string} command
 * @param {readonly string[]} args
 * @param {{ cwd?: string | undefined, env?: NodeJS.ProcessEnv | undefined, output?: string | undefined }} [options]
 * @returns {string}
 */
export function run(command, args, { cwd, env, output } = {}) {
	const fd = output !== undefined && output.length > 0 ? openSync(output, "w") : undefined;
	let result;
	try {
		result = spawnSync(command, args, { cwd, env, encoding: "utf8", stdio: ["ignore", fd ?? "pipe", "pipe"] });
	} finally {
		if (fd !== undefined) {
			closeSync(fd);
		}
	}
	if (result.error) {
		throw result.error;
	}
	const detail = typeof result.stderr === "string" ? result.stderr.trim() : "";
	assert.equal(
		result.status,
		0,
		`${command} ${args.slice(0, 3).join(" ")} failed: ${String(result.status)}${detail.length > 0 ? `\n${detail}` : ""}`,
	);
	return typeof result.stdout === "string" ? result.stdout.trim() : "";
}

/**
 * @param {import("node:fs").PathOrFileDescriptor} path
 * @param {unknown} value
 * @returns {void}
 */
export function writeJson(path, value) {
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}
