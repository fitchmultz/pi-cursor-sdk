import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { run } from "./helpers/smoke-command.js";

const artifactsModule = "../scripts/platform-smoke/artifacts.mjs";

describe("platform smoke artifact races", () => {
	it("fails closed when a regular file changes in place without changing identity or size", async () => {
		const { buildPlatformArtifactBundle, MAX_BUNDLE_FILE_BYTES } = await import(artifactsModule);
		const root = mkdtempSync(join(tmpdir(), "platform-same-size-race-"));
		const path = join(root, "evidence.txt");
		writeFileSync(path, Buffer.alloc(MAX_BUNDLE_FILE_BYTES, 65));
		const writer = spawn(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				String.raw`
import { openSync, writeSync } from "node:fs";
const [path, sizeText] = process.argv.slice(1);
const size = Number(sizeText);
const fd = openSync(path, "r+");
const first = Buffer.alloc(size, 65);
const second = Buffer.alloc(size, 66);
process.stdout.write("ready\n");
while (true) {
  writeSync(fd, first, 0, first.length, 0);
  writeSync(fd, second, 0, second.length, 0);
}
`,
				path,
				String(MAX_BUNDLE_FILE_BYTES),
			],
			{ stdio: ["ignore", "pipe", "ignore"] },
		);
		try {
			await new Promise<void>((resolveReady, reject) => {
				const timer = setTimeout(() => reject(new Error("same-size writer did not start")), 2_000);
				writer.stdout.once("data", () => {
					clearTimeout(timer);
					resolveReady();
				});
				writer.once("error", reject);
			});
			let detected = false;
			for (let attempt = 0; attempt < 30 && !detected; attempt++) {
				const bundle = buildPlatformArtifactBundle(root, "evidence");
				if (bundle.files[0]?.path === "evidence/bundle-limit-exceeded.json") {
					const reasons = JSON.parse(Buffer.from(bundle.files[0].contentBase64, "base64").toString("utf8")).reasons;
					detected = reasons.includes("file-changed");
				}
			}
			expect(detected).toBe(true);
		} finally {
			if (writer.exitCode === null) {
				writer.kill();
				await new Promise((resolveExit) => writer.once("exit", resolveExit));
			}
			rmSync(root, { recursive: true, force: true });
		}
	}, 20_000);

	it("accepts only the exact root bundle path and rejects static and racing final symlinks", async () => {
		const root = mkdtempSync(join(tmpdir(), "bundle-nofollow-test-"));
		const outside = mkdtempSync(join(tmpdir(), "bundle-nofollow-outside-"));
		const chunkScript = resolve("scripts/platform-smoke/artifact-bundle-chunk.mjs");
		const bundlePath = join(root, ".platform-artifact-bundle.gz");
		const sentinelPath = join(outside, "sentinel.gz");
		const sentinel = "outside-sentinel-must-not-transport";
		let toggler: ReturnType<typeof spawn> | undefined;
		try {
			writeFileSync(sentinelPath, sentinel);
			symlinkSync(outside, join(root, "parent"));
			const nestedResult = run(
				process.execPath,
				[chunkScript, "--path", "parent/.platform-artifact-bundle.gz", "--offset", "0", "--length", "32"],
				process.env,
				root,
			);
			expect(nestedResult.status).toBe(2);

			symlinkSync(sentinelPath, bundlePath);
			const staticResult = run(
				process.execPath,
				[chunkScript, "--path", ".platform-artifact-bundle.gz", "--offset", "0", "--length", "32"],
				process.env,
				root,
			);
			expect(staticResult.status).toBe(2);
			expect(staticResult.stdout).toBe("");
			expect(staticResult.stdout + staticResult.stderr).not.toContain(sentinel);

			rmSync(bundlePath);
			writeFileSync(bundlePath, "safe-bundle");
			const runningToggler = spawn(
				process.execPath,
				[
					"--input-type=module",
					"-e",
					String.raw`
import { renameSync, symlinkSync } from "node:fs";
const [path, sentinel] = process.argv.slice(1);
const safe = path + ".safe";
const link = path + ".link";
symlinkSync(sentinel, link);
const wait = new Int32Array(new SharedArrayBuffer(4));
const end = Date.now() + 5000;
let ready = false;
while (Date.now() < end) {
  renameSync(path, safe);
  renameSync(link, path);
  if (!ready) { process.stdout.write("ready\n"); ready = true; }
  Atomics.wait(wait, 0, 0, 4);
  renameSync(path, link);
  renameSync(safe, path);
  Atomics.wait(wait, 0, 0, 1);
}
`,
					bundlePath,
					sentinelPath,
				],
				{ stdio: ["ignore", "pipe", "pipe"] },
			);
			toggler = runningToggler;
			await new Promise<void>((resolveReady, reject) => {
				const timer = setTimeout(() => reject(new Error("symlink toggler did not start")), 2_000);
				runningToggler.stdout!.once("data", () => {
					clearTimeout(timer);
					resolveReady();
				});
				runningToggler.once("error", reject);
			});
			let successfulReads = 0;
			for (let index = 0; index < 30; index++) {
				const result = run(
					process.execPath,
					[chunkScript, "--path", ".platform-artifact-bundle.gz", "--offset", "0", "--length", "32"],
					process.env,
					root,
				);
				expect([0, 2]).toContain(result.status);
				expect(result.stdout + result.stderr).not.toContain(Buffer.from(sentinel).toString("base64"));
				if (result.status === 0) {
					successfulReads += 1;
					const payload = JSON.parse(result.stdout.slice(result.stdout.indexOf("=") + 1));
					expect(Buffer.from(payload.contentBase64, "base64").toString()).toBe("safe-bundle");
				}
			}
			expect(successfulReads).toBeGreaterThan(0);
		} finally {
			if (toggler?.exitCode === null) {
				toggler.kill();
				await new Promise((resolveExit) => toggler!.once("exit", resolveExit));
			}
			rmSync(root, { recursive: true, force: true });
			rmSync(outside, { recursive: true, force: true });
		}
	});
});
