import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { beforeAll, describe, expect, it, vi } from "vitest";
import {
	buildPlatformArtifactBundle,
	extractPlatformArtifactBundle,
	MAX_BUNDLE_AGGREGATE_BYTES,
	MAX_BUNDLE_FILE_BYTES,
	MAX_BUNDLE_FILE_COUNT,
	MAX_INFLATED_BUNDLE_JSON_BYTES,
	PLATFORM_ARTIFACT_BUNDLE_END,
	PLATFORM_ARTIFACT_BUNDLE_START,
	writePlatformArtifactBundle,
} from "../scripts/platform-smoke/artifacts.mjs";
import { run } from "./helpers/smoke-command.js";
import { warmUpExtractor } from "./helpers/platform-extractor.js";

function readLimitReasons(bundle: { files: Array<{ contentBase64: string }> }): string[] {
	const firstFile = bundle.files[0];
	if (!firstFile) {
		throw new Error("Expected at least one file in limit bundle");
	}
	const parsed: unknown = JSON.parse(Buffer.from(firstFile.contentBase64, "base64").toString("utf8"));
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		!("reasons" in parsed) ||
		!Array.isArray(parsed.reasons) ||
		!parsed.reasons.every((item): item is string => typeof item === "string")
	) {
		throw new Error("Expected reasons string array in limit report");
	}
	return parsed.reasons;
}

describe("platform smoke artifact limits", () => {
	beforeAll(warmUpExtractor, 35_000);

	it("bounds actual gzip output at the public compressed bundle cap", () => {
		const script = `
			import assert from 'node:assert/strict';
			import zlib from 'node:zlib';
			import { syncBuiltinESMExports } from 'node:module';
			const { MAX_COMPRESSED_BUNDLE_BYTES } = await import('./scripts/platform-smoke/artifact-bundle-contract.mjs');
			const original = zlib.gzipSync;
			let calls = 0;
			zlib.gzipSync = (input, options) => {
				assert.equal(options.maxOutputLength, MAX_COMPRESSED_BUNDLE_BYTES);
				calls++;
				return original(input, options);
			};
			syncBuiltinESMExports();
			const { formatPlatformArtifactBundle } = await import('./scripts/platform-smoke/artifacts.mjs');
			const output = formatPlatformArtifactBundle({ files: [{ path: 'evidence/result.txt', contentBase64: 'b2s=', size: 2 }] });
			assert.equal(calls, 1);
			assert.match(output, /gzip-base64/);
			const failure = new Error('unrelated compressor failure');
			zlib.gzipSync = () => { throw failure; };
			syncBuiltinESMExports();
			assert.throws(() => formatPlatformArtifactBundle({ files: [] }), error => error === failure);
		`;
		const result = run(process.execPath, ["--input-type=module", "-e", script]);
		expect(result.status, result.stderr).toBe(0);
	});

	it("fails closed when the artifact writer exceeds count, aggregate, or compressed limits", async () => {
		let phaseStarted = performance.now();
		const recordPhase = (phase: string) => {
			const now = performance.now();
			if (process.env["CI"] !== undefined && process.env["CI"].length > 0) {
				process.stderr.write(`artifact-writer-limits ${phase}: ${Math.round(now - phaseStarted)}ms\n`);
			}
			phaseStarted = now;
		};
		recordPhase("module-import");
		const root = mkdtempSync(join(tmpdir(), "bundle-writer-limits-"));
		const out = mkdtempSync(join(tmpdir(), "bundle-writer-limits-out-"));
		try {
			for (let index = 0; index <= MAX_BUNDLE_FILE_COUNT; index++) {
				writeFileSync(join(root, `${index}.txt`), "x");
			}
			recordPhase("count-setup");
			expect(readLimitReasons(buildPlatformArtifactBundle(root, "evidence"))).toContain("file-count");
			recordPhase("count-build");

			rmSync(root, { recursive: true, force: true });
			mkdirSync(root, { recursive: true });
			const content = Buffer.alloc(MAX_BUNDLE_FILE_BYTES, 65);
			for (let index = 0; index <= MAX_BUNDLE_AGGREGATE_BYTES / MAX_BUNDLE_FILE_BYTES; index++) {
				writeFileSync(join(root, `${index}.txt`), content);
			}
			recordPhase("aggregate-setup");
			expect(readLimitReasons(buildPlatformArtifactBundle(root, "evidence"))).toContain("aggregate-bytes");
			recordPhase("aggregate-build");

			rmSync(root, { recursive: true, force: true });
			mkdirSync(root, { recursive: true });
			for (let index = 0; index < 8; index++) {
				const incompressibleText = randomBytes(3_375_000).toString("base64");
				writeFileSync(join(root, `${index}.ansi`), incompressibleText);
			}
			recordPhase("compressed-setup");
			let stdoutText = "";
			const stdout = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
				stdoutText += chunk.toString();
				return true;
			});
			let bundle;
			try {
				bundle = writePlatformArtifactBundle(root, "evidence");
			} finally {
				stdout.mockRestore();
			}
			recordPhase("compressed-write");
			expect(readLimitReasons(bundle)).toContain("platform artifact bundle exceeds compressed limit");
			expect(extractPlatformArtifactBundle(out, stdoutText).ok).toBe(true);
			expect(existsSync(join(out, "evidence", "bundle-limit-exceeded.json"))).toBe(true);
			recordPhase("extract");
		} finally {
			rmSync(root, { recursive: true, force: true });
			rmSync(out, { recursive: true, force: true });
			recordPhase("cleanup");
		}
	}, 20_000);

	it("rejects inflated, over-count, over-aggregate, and corrupt bundles before writing files", () => {
		const out = mkdtempSync(join(tmpdir(), "bundle-extract-limits-"));
		const envelope = (value: unknown, whitespaceBytes = 0) => {
			const compressed = gzipSync(Buffer.from(" ".repeat(whitespaceBytes) + JSON.stringify(value)), { level: 1 });
			return `${PLATFORM_ARTIFACT_BUNDLE_START}\n${JSON.stringify({
				encoding: "gzip-base64",
				size: compressed.length,
				sha256: createHash("sha256").update(compressed).digest("hex"),
				contentBase64: compressed.toString("base64"),
			})}\n${PLATFORM_ARTIFACT_BUNDLE_END}\n`;
		};
		try {
			// Legal JSON whitespace exceeds only the gunzip cap, not the bundle schema.
			expect(extractPlatformArtifactBundle(out, envelope({ files: [] }, MAX_INFLATED_BUNDLE_JSON_BYTES)).ok).toBe(
				false,
			);
			expect(readdirSync(out)).toEqual([]);
			expect(
				extractPlatformArtifactBundle(
					out,
					envelope({
						files: Array.from({ length: MAX_BUNDLE_FILE_COUNT + 1 }, (_, index) => ({
							path: `count/${index}.txt`,
							contentBase64: "",
							size: 0,
						})),
					}),
				).ok,
			).toBe(false);
			expect(readdirSync(out)).toEqual([]);
			const content = Buffer.alloc(MAX_BUNDLE_FILE_BYTES - 1, 65);
			const contentBase64 = content.toString("base64");
			const files = Array.from({ length: Math.floor(MAX_BUNDLE_AGGREGATE_BYTES / content.length) }, (_, index) => ({
				path: `aggregate/${index}.txt`,
				contentBase64,
				size: content.length,
			}));
			const tail = Buffer.alloc(MAX_BUNDLE_AGGREGATE_BYTES - files.length * content.length + 1, 65);
			expect(
				extractPlatformArtifactBundle(
					out,
					envelope({
						files: [
							...files,
							{ path: "aggregate/tail.txt", contentBase64: tail.toString("base64"), size: tail.length },
						],
					}),
				).ok,
			).toBe(false);
			expect(readdirSync(out)).toEqual([]);
			expect(
				extractPlatformArtifactBundle(
					out,
					envelope({
						files: [
							{ path: "partial/first.txt", contentBase64: Buffer.from("first").toString("base64"), size: 5 },
							{ path: "partial/second.txt", contentBase64: "not-base64", size: 3 },
						],
					}),
				).ok,
			).toBe(false);
			expect(existsSync(join(out, "partial", "first.txt"))).toBe(false);
			expect(readdirSync(out)).toEqual([]);

			expect(extractPlatformArtifactBundle(out, envelope({ files }, 1)).ok).toBe(true);
			for (const file of files) {
				expect(readFileSync(join(out, file.path)).equals(content)).toBe(true);
			}
		} finally {
			rmSync(out, { recursive: true, force: true });
		}
	}, 15_000);
});
