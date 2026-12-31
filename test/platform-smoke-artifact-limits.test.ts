import { createHash, randomBytes } from "node:crypto";
import {
	existsSync,
	mkdtempDisposableSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { beforeAll, describe, expect, it } from "vitest";
import {
	buildPlatformArtifactBundle,
	extractPlatformArtifactBundle,
	MAX_BUNDLE_AGGREGATE_BYTES,
	MAX_BUNDLE_FILE_BYTES,
	MAX_BUNDLE_FILE_COUNT,
	MAX_INFLATED_BUNDLE_JSON_BYTES,
	PLATFORM_ARTIFACT_BUNDLE_END,
	PLATFORM_ARTIFACT_BUNDLE_START,
	scanArtifacts,
} from "../scripts/platform-smoke/artifacts.mjs";
import { runPlatformArtifactWriter } from "./helpers/platform-artifact-test-writer.js";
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

	it("reports an oversized sparse artifact without transporting it", () => {
		using source = mkdtempDisposableSync(join(tmpdir(), "platform-sparse-artifact-"));
		const sparse = join(source.path, "oversized.txt");
		writeFileSync(sparse, "");
		truncateSync(sparse, MAX_BUNDLE_FILE_BYTES + 1);
		const bundle = buildPlatformArtifactBundle(source.path, "evidence");
		expect(bundle.files.map((file) => file.path)).toEqual(["evidence/bundle-limit-exceeded.json"]);
		expect(readLimitReasons(bundle)).toContain("file-size");
		expect(scanArtifacts(source.path)).toContainEqual({ file: "oversized.txt", violation: "artifact scan file-size" });
	});

	it.each([
		{ reason: "file-count", count: MAX_BUNDLE_FILE_COUNT + 1, bytes: 1 },
		{
			reason: "aggregate-bytes",
			count: Math.floor(MAX_BUNDLE_AGGREGATE_BYTES / MAX_BUNDLE_FILE_BYTES) + 1,
			bytes: MAX_BUNDLE_FILE_BYTES,
		},
	])("reports $reason without returning partial evidence", ({ reason, count, bytes }) => {
		using source = mkdtempDisposableSync(join(tmpdir(), "platform-bundle-limit-source-"));
		const content = Buffer.alloc(bytes, 65);
		for (let index = 0; index < count; index++) {
			writeFileSync(join(source.path, `${index}.txt`), content);
		}
		const bundle = buildPlatformArtifactBundle(source.path, "evidence");
		expect(bundle.files.map((file) => file.path)).toEqual(["evidence/bundle-limit-exceeded.json"]);
		expect(readLimitReasons(bundle)).toContain(reason);
	});

	it("writes only a bounded report when gzip output exceeds the compressed cap", () => {
		using source = mkdtempDisposableSync(join(tmpdir(), "platform-bundle-compression-"));
		using out = mkdtempDisposableSync(join(tmpdir(), "platform-bundle-compression-out-"));
		for (let index = 0; index < 8; index++) {
			writeFileSync(join(source.path, `${index}.ansi`), randomBytes(3_375_000).toString("base64"));
		}
		const result = runPlatformArtifactWriter(source.path, "evidence");
		expect(result.status, result.stderr).toBe(0);
		expect(extractPlatformArtifactBundle(out.path, result.stdout).extraction).toBe("committed");
		expect(readdirSync(join(out.path, "evidence"))).toEqual(["bundle-limit-exceeded.json"]);
		const report: unknown = JSON.parse(readFileSync(join(out.path, "evidence", "bundle-limit-exceeded.json"), "utf8"));
		expect(report).toMatchObject({ reasons: ["platform artifact bundle exceeds compressed limit"] });
	}, 25_000);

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
