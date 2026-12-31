import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { beforeAll, describe, expect, it, vi } from "vitest";
import {
	MAX_COMPRESSED_BUNDLE_BYTES,
	PLATFORM_ARTIFACT_BUNDLE_FILE_MARKER,
	PLATFORM_ARTIFACT_BUNDLE_PATH,
} from "../scripts/platform-smoke/artifact-bundle-contract.mjs";
import {
	buildPlatformArtifactBundle,
	extractPlatformArtifactBundle,
	formatPlatformArtifactBundle,
} from "../scripts/platform-smoke/artifacts.mjs";
import type { runOnLease } from "../scripts/platform-smoke/crabbox-runner.mjs";
import { fetchPlatformArtifactBundle } from "../scripts/platform-smoke/target-runtime.mjs";
import { artifactEntry, platformArtifactWire } from "./helpers/platform-artifact-test-wire.js";
import { runPlatformArtifactWriter } from "./helpers/platform-artifact-test-writer.js";
import { warmUpExtractor } from "./helpers/platform-extractor.js";
import { run } from "./helpers/smoke-command.js";

const spillMetadata = (bytes: Buffer) => ({
	path: PLATFORM_ARTIFACT_BUNDLE_PATH,
	encoding: "gzip",
	size: bytes.length,
	sha256: createHash("sha256").update(bytes).digest("hex"),
});

const spillMarker = (metadata: unknown) => `${PLATFORM_ARTIFACT_BUNDLE_FILE_MARKER}${JSON.stringify(metadata)}\n`;

describe("platform artifact transport", () => {
	beforeAll(warmUpExtractor, 35_000);

	it("reassembles a spill using the remote chunk CLI without clobbering a symlink target or changing scenario exit", async () => {
		using remote = mkdtempDisposableSync(join(tmpdir(), "platform-bundle-remote-"));
		using host = mkdtempDisposableSync(join(tmpdir(), "platform-bundle-host-"));
		const out = join(host.path, "out");
		const sentinel = join(host.path, "sentinel.gz");
		const terminal = randomBytes(150_000).toString("hex");
		mkdirSync(out);
		mkdirSync(join(remote.path, "artifacts"));
		writeFileSync(join(remote.path, "artifacts", "terminal.ansi"), terminal);
		writeFileSync(sentinel, "outside-writer-sentinel");
		symlinkSync(sentinel, join(remote.path, PLATFORM_ARTIFACT_BUNDLE_PATH));

		const writer = runPlatformArtifactWriter(remote.path, "", 7);
		expect(writer.status, writer.stderr).toBe(7);
		expect(writer.stdout).toContain(PLATFORM_ARTIFACT_BUNDLE_FILE_MARKER);
		expect(readFileSync(sentinel, "utf8")).toBe("outside-writer-sentinel");

		const fetchChunk = vi.fn<typeof runOnLease>(async (_target, _lease, command, options) => {
			if (typeof command === "string") {
				throw new Error("Expected chunk command argv");
			}
			const [executable, script, ...args] = command;
			if (executable !== "node" || script === undefined) {
				throw new Error("Expected a Node chunk command");
			}
			expect(options).toMatchObject({ sync: false });
			const result = run(process.execPath, [resolve(script), ...args], process.env, remote.path);
			return { code: result.status ?? 1, signal: result.signal, stdout: result.stdout, stderr: result.stderr };
		});
		const fetched = await fetchPlatformArtifactBundle("macos", "lease", writer.stdout, {}, fetchChunk);
		expect(fetched.ok, fetched.ok ? undefined : fetched.error).toBe(true);
		expect(fetchChunk.mock.calls.length).toBeGreaterThan(1);
		expect(extractPlatformArtifactBundle(out, fetched.stdout).extraction).toBe("committed");
		expect(readFileSync(join(out, "artifacts", "terminal.ansi"), "utf8")).toBe(terminal);
	});

	it.each([
		["offset", { offset: 1 }],
		["total", { total: 5 }],
		["byte count", { bytes: 3 }],
		["base64", { contentBase64: "c2FmZQ==!!!" }],
		["checksum", { contentBase64: "ZmlsZQ==" }],
	])("rejects a remote chunk with an invalid %s", async (field, override) => {
		const bytes = Buffer.from("safe");
		const marker = spillMarker(spillMetadata(bytes));
		const chunk = { offset: 0, total: bytes.length, bytes: bytes.length, contentBase64: bytes.toString("base64") };
		const result = await fetchPlatformArtifactBundle("macos", "lease", marker, {}, async () => ({
			code: 0,
			signal: null,
			stderr: "",
			stdout: `PLATFORM_BUNDLE_CHUNK_JSON=${JSON.stringify({ ...chunk, ...override })}\n`,
		}));
		expect(result).toMatchObject({
			ok: false,
			error: field === "checksum" ? "platform artifact bundle checksum mismatch" : /chunk 0 failed validation/,
		});
	});

	it.each([
		["oversized", { size: MAX_COMPRESSED_BUNDLE_BYTES + 1 }],
		["nested", { path: `parent/${PLATFORM_ARTIFACT_BUNDLE_PATH}` }],
	])("rejects %s spill metadata without a remote read", async (_name, override) => {
		const fetchChunk = vi.fn<typeof runOnLease>();
		const marker = spillMarker({ ...spillMetadata(Buffer.from("safe")), ...override });
		await expect(fetchPlatformArtifactBundle("macos", "lease", marker, {}, fetchChunk)).resolves.toMatchObject({
			ok: false,
			error: "unsafe platform artifact bundle file metadata",
		});
		expect(fetchChunk).not.toHaveBeenCalled();
	});

	it.each([
		[
			"noncanonical envelope base64",
			() =>
				formatPlatformArtifactBundle({ files: [artifactEntry("safe.txt", "x")] }).replace(
					/("contentBase64":"[^"]+)/,
					"$1!!!",
				),
		],
		[
			"incorrect decoded file size",
			() => platformArtifactWire(JSON.stringify({ files: [{ ...artifactEntry("safe.txt", "x"), size: 2 }] })),
		],
	])("rejects %s before writing files", (_name, makeWire) => {
		using out = mkdtempDisposableSync(join(tmpdir(), "platform-bundle-wire-"));
		expect(extractPlatformArtifactBundle(out.path, makeWire())).toMatchObject({ ok: false, extraction: "rejected" });
		expect(readdirSync(out.path)).toEqual([]);
	});

	it("omits unknown binary files but fails closed if binary masquerades as terminal text", () => {
		using source = mkdtempDisposableSync(join(tmpdir(), "platform-bundle-binary-"));
		using out = mkdtempDisposableSync(join(tmpdir(), "platform-bundle-binary-out-"));
		const bytes = Buffer.from([0, 255, 0, 1, 2, 3]);
		writeFileSync(join(source.path, "helper.bin"), bytes);
		expect(buildPlatformArtifactBundle(source.path, "evidence").files).toEqual([]);

		writeFileSync(join(source.path, "terminal.ansi"), bytes);
		const { files } = buildPlatformArtifactBundle(source.path, "evidence");
		expect(files.map((file) => file.path)).toEqual(["evidence/bundle-limit-exceeded.json"]);
		const report: unknown = JSON.parse(Buffer.from(files[0]?.contentBase64 ?? "", "base64").toString("utf8"));
		expect(report).toMatchObject({ reasons: ["binary-content"] });

		for (const entry of [artifactEntry("terminal.ansi", bytes), artifactEntry("helper.bin", "unexpected text")]) {
			const bundle = { files: [entry] };
			expect(() => formatPlatformArtifactBundle(bundle)).toThrow("platform artifact bundle exceeds decoded limits");
			expect(extractPlatformArtifactBundle(out.path, platformArtifactWire(JSON.stringify(bundle))).extraction).toBe(
				"rejected",
			);
			expect(readdirSync(out.path)).toEqual([]);
		}
	});
});
