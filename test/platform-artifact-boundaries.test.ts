import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { compileArtifactExtractor } from "../scripts/platform-smoke/artifact-anchored-extract.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { warmUpExtractor } from "./helpers/platform-extractor.js";

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function firstBundleFile(result: { files: Array<{ path: string; contentBase64: string }> }) {
	const first = result.files[0];
	if (!first) {
		throw new Error("Expected at least one file in artifact bundle");
	}
	return first;
}

function readReasons(jsonText: string): string[] {
	const parsed: unknown = JSON.parse(jsonText);
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		!("reasons" in parsed) ||
		!Array.isArray(parsed.reasons) ||
		!parsed.reasons.every((item): item is string => typeof item === "string")
	) {
		throw new Error("Expected reasons string array in artifact report");
	}
	return parsed.reasons;
}

function bundle(path: string) {
	const content = Buffer.from("safe");
	return { files: [{ path, contentBase64: content.toString("base64"), size: content.length }] };
}

function envelope(value: unknown) {
	const compressed = gzipSync(Buffer.from(JSON.stringify(value)));
	return `PLATFORM_LIVE_BUNDLE_JSON_START\n${JSON.stringify({
		encoding: "gzip-base64",
		size: compressed.length,
		sha256: createHash("sha256").update(compressed).digest("hex"),
		contentBase64: compressed.toString("base64"),
	})}\nPLATFORM_LIVE_BUNDLE_JSON_END\n`;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
	vi.restoreAllMocks();
});

describe("platform artifact bundle boundaries", () => {
	beforeAll(warmUpExtractor, 35_000);

	it("rejects a raw marker payload without writing files", async () => {
		const { extractPlatformArtifactBundle, PLATFORM_ARTIFACT_BUNDLE_END, PLATFORM_ARTIFACT_BUNDLE_START } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		const out = tempDir("platform-raw-bundle-");
		const stdout = `${PLATFORM_ARTIFACT_BUNDLE_START}\n${JSON.stringify(bundle("artifacts/raw.txt"))}\n${PLATFORM_ARTIFACT_BUNDLE_END}\n`;

		expect(extractPlatformArtifactBundle(out, stdout).ok).toBe(false);
		expect(readdirSync(out)).toEqual([]);
	});

	it("round-trips an empty canonical bundle without filesystem mutation", async () => {
		const { extractPlatformArtifactBundle, formatPlatformArtifactBundle } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		const out = tempDir("platform-empty-bundle-");

		expect(extractPlatformArtifactBundle(out, formatPlatformArtifactBundle({ files: [] }))).toEqual({
			ok: true,
			violations: [],
			extraction: "committed",
		});
		expect(readdirSync(out)).toEqual([]);
	});

	it.each([
		"",
		".",
		"..",
		"/absolute.txt",
		"C:/drive.txt",
		"C:\\drive.txt",
		"dir\\file.txt",
		"dir//file.txt",
		"dir/./file.txt",
		"dir/../file.txt",
		"dir/",
		`${"a/".repeat(2048)}file.txt`,
	])("rejects noncanonical writer and extractor path %j before writes", async (path) => {
		const {
			extractPlatformArtifactBundle,
			formatPlatformArtifactBundle,
			PLATFORM_ARTIFACT_BUNDLE_END,
			PLATFORM_ARTIFACT_BUNDLE_START,
		} = await import("../scripts/platform-smoke/artifacts.mjs");
		const invalidBundle = bundle(path);
		expect(() => formatPlatformArtifactBundle(invalidBundle)).toThrow(Error);

		const compressed = gzipSync(Buffer.from(JSON.stringify(invalidBundle)));
		const rawEnvelope = {
			encoding: "gzip-base64",
			size: compressed.length,
			sha256: createHash("sha256").update(compressed).digest("hex"),
			contentBase64: compressed.toString("base64"),
		};
		const out = tempDir("platform-path-bundle-");
		const stdout = `${PLATFORM_ARTIFACT_BUNDLE_START}\n${JSON.stringify(rawEnvelope)}\n${PLATFORM_ARTIFACT_BUNDLE_END}\n`;
		expect(extractPlatformArtifactBundle(out, stdout).ok).toBe(false);
		expect(readdirSync(out)).toEqual([]);
	});

	it("rejects aggregate path-component work before extraction", async () => {
		const { extractPlatformArtifactBundle, formatPlatformArtifactBundle } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		const files = Array.from({ length: 512 }, (_, index) => ({
			path: `root-${index}/a/b/c/d/e/f/g/file.txt`,
			contentBase64: "",
			size: 0,
		}));
		const out = tempDir("platform-path-work-");

		expect(() => formatPlatformArtifactBundle({ files })).toThrow(Error);
		expect(readdirSync(out)).toEqual([]);
		expect(extractPlatformArtifactBundle(out, envelope({ files })).ok).toBe(false);
		expect(readdirSync(out)).toEqual([]);
	});

	it("fails closed on file and directory symlinks without following them", async () => {
		const { buildPlatformArtifactBundle, scanArtifacts } = await import("../scripts/platform-smoke/artifacts.mjs");
		const root = tempDir("platform-symlink-root-");
		const outside = tempDir("platform-symlink-target-");
		writeFileSync(join(outside, "secret.txt"), "outside target");
		symlinkSync(join(outside, "secret.txt"), join(root, "file-link.txt"));
		symlinkSync(join(outside, "secret.txt"), join(root, ".platform-artifact-bundle.gz"));
		symlinkSync(outside, join(root, "directory-link"));

		const findings = scanArtifacts(root);
		expect(findings).toHaveLength(3);
		expect(findings).toEqual(
			expect.arrayContaining([
				{ file: ".platform-artifact-bundle.gz", violation: "artifact scan non-regular-entry" },
				{ file: "directory-link", violation: "artifact scan non-regular-entry" },
				{ file: "file-link.txt", violation: "artifact scan non-regular-entry" },
			]),
		);
		const result = buildPlatformArtifactBundle(root, "evidence");
		const firstFile = firstBundleFile(result);
		expect(firstFile.path).toBe("evidence/bundle-limit-exceeded.json");
		expect(readReasons(Buffer.from(firstFile.contentBase64, "base64").toString("utf8"))).toEqual(["non-regular-entry"]);
	});

	it("rejects intermediate root links and never reports or bundles bytes from a racing nested ancestor", async () => {
		const { buildPlatformArtifactBundle, scanArtifacts } = await import("../scripts/platform-smoke/artifacts.mjs");
		const root = tempDir("platform-traversal-race-");
		const outside = tempDir("platform-traversal-race-outside-");
		const linkedBase = tempDir("platform-traversal-linked-base-");
		const actualParent = tempDir("platform-traversal-actual-parent-");
		mkdirSync(join(actualParent, "root"));
		symlinkSync(actualParent, join(linkedBase, "parent"));
		const linkedRoot = join(linkedBase, "parent", "root");
		expect(scanArtifacts(linkedRoot)).toEqual([{ file: ".", violation: "artifact scan directory-read" }]);
		const linkedBundle = buildPlatformArtifactBundle(linkedRoot, "evidence");
		expect(readReasons(Buffer.from(firstBundleFile(linkedBundle).contentBase64, "base64").toString("utf8"))).toContain(
			"directory-read",
		);

		const child = join(root, "nested");
		mkdirSync(join(child, "deep"), { recursive: true });
		mkdirSync(join(outside, "deep"));
		writeFileSync(join(child, "deep", "safe.txt"), "safe-evidence");
		writeFileSync(join(outside, "deep", "sentinel.txt"), "Authorization: Bearer outside-secret-123456789");
		const toggler = spawn(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				String.raw`
import { renameSync, symlinkSync } from "node:fs";
const [path, outside] = process.argv.slice(1);
const safe = path + ".safe";
const link = path + ".link";
symlinkSync(outside, link);
const wait = new Int32Array(new SharedArrayBuffer(4));
process.stdout.write("ready\n");
while (true) {
  renameSync(path, safe); renameSync(link, path); Atomics.wait(wait, 0, 0, 2);
  renameSync(path, link); renameSync(safe, path); Atomics.wait(wait, 0, 0, 1);
}
`,
				child,
				outside,
			],
			{ stdio: ["ignore", "pipe", "ignore"] },
		);
		try {
			await new Promise<void>((resolveReady, reject) => {
				const timer = setTimeout(() => reject(new Error("traversal race toggler did not start")), 2_000);
				toggler.stdout.once("data", () => {
					clearTimeout(timer);
					resolveReady();
				});
				toggler.once("error", reject);
			});
			for (let attempt = 0; attempt < 80; attempt++) {
				const findings = scanArtifacts(root);
				expect(JSON.stringify(findings)).not.toMatch(/outside-secret|sentinel\.txt|bearer token/);
				const result = buildPlatformArtifactBundle(root, "evidence");
				const decoded = result.files.map((file) => Buffer.from(file.contentBase64, "base64").toString()).join("\n");
				expect(decoded).not.toMatch(/outside-secret|sentinel\.txt|bearer token/);
				const paths = result.files.map((file) => file.path);
				const isSafe = result.files[0]?.path === "evidence/nested/deep/safe.txt";
				expect(isSafe ? decoded : paths).toEqual(isSafe ? "safe-evidence" : ["evidence/bundle-limit-exceeded.json"]);
			}
		} finally {
			if (toggler.exitCode === null) {
				toggler.kill();
				await new Promise<void>((resolveExit) => {
					toggler.once("exit", () => {
						resolveExit();
					});
				});
			}
		}
	});

	it("rejects duplicate and file-prefix paths before filesystem mutation", async () => {
		const { extractPlatformArtifactBundle } = await import("../scripts/platform-smoke/artifacts.mjs");
		const out = tempDir("platform-conflicting-paths-");
		const entry = (path: string, content = "safe") => ({
			path,
			contentBase64: Buffer.from(content).toString("base64"),
			size: Buffer.byteLength(content),
		});

		expect(
			extractPlatformArtifactBundle(out, envelope({ files: [entry("duplicate.txt"), entry("duplicate.txt")] })).ok,
		).toBe(false);
		expect(
			extractPlatformArtifactBundle(
				out,
				envelope({ files: [entry("prefix.txt"), entry("prefix.txt-child.txt"), entry("prefix.txt/child.txt")] }),
			).ok,
		).toBe(false);
		expect(readdirSync(out)).toEqual([]);
	});

	it("rejects symlinked output, parent, and final destinations without changing outside files", async () => {
		const { extractPlatformArtifactBundle, formatPlatformArtifactBundle } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		const root = tempDir("platform-destination-links-");
		const outside = tempDir("platform-destination-outside-");
		const sentinel = join(outside, "sentinel.txt");
		writeFileSync(sentinel, "outside-sentinel");

		const linkedOutput = join(root, "linked-output");
		symlinkSync(outside, linkedOutput);
		expect(extractPlatformArtifactBundle(linkedOutput, formatPlatformArtifactBundle(bundle("new.txt"))).ok).toBe(false);

		symlinkSync(outside, join(root, "linked-parent"));
		expect(
			extractPlatformArtifactBundle(root, formatPlatformArtifactBundle(bundle("linked-parent/sentinel.txt"))).ok,
		).toBe(false);

		symlinkSync(sentinel, join(root, "linked-final.txt"));
		expect(extractPlatformArtifactBundle(root, formatPlatformArtifactBundle(bundle("linked-final.txt"))).ok).toBe(
			false,
		);

		writeFileSync(join(root, "existing.txt"), "existing");
		const first = Buffer.from("first");
		const existing = Buffer.from("replacement");
		// Preflight refuses the pre-existing final path before anything, including new-parent, is created.
		expect(
			extractPlatformArtifactBundle(
				root,
				formatPlatformArtifactBundle({
					files: [
						{ path: "new-parent/first.txt", contentBase64: first.toString("base64"), size: first.length },
						{ path: "existing.txt", contentBase64: existing.toString("base64"), size: existing.length },
					],
				}),
			),
		).toEqual({ ok: false, violations: [], extraction: "rejected" });
		expect(readdirSync(root)).not.toContain("new-parent");
		expect(readFileSync(join(root, "existing.txt"), "utf8")).toBe("existing");
		expect(readFileSync(sentinel, "utf8")).toBe("outside-sentinel");
		expect(readdirSync(outside)).toEqual(["sentinel.txt"]);
	});

	it("fails closed while a destination parent races with an outside symlink", async () => {
		const { extractPlatformArtifactBundle, formatPlatformArtifactBundle } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		const out = tempDir("platform-destination-race-");
		const outside = tempDir("platform-destination-race-outside-");
		const parent = join(out, "parent");
		mkdirSync(parent);
		const sentinelPaths = Array.from({ length: 24 }, (_, index) => `parent/file-${index}.txt`);
		for (const path of sentinelPaths) {
			writeFileSync(join(outside, path.slice("parent/".length)), "outside-sentinel");
		}
		const paths = ["parent/outside-new.txt", ...sentinelPaths];
		const files = paths.map((path) => ({
			path,
			contentBase64: Buffer.from("bundle-content").toString("base64"),
			size: 14,
		}));
		const stdout = formatPlatformArtifactBundle({ files });
		const toggler = spawn(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				String.raw`
import { renameSync, symlinkSync } from "node:fs";
const [path, outside] = process.argv.slice(1);
const safe = path + ".safe";
const link = path + ".link";
symlinkSync(outside, link);
const wait = new Int32Array(new SharedArrayBuffer(4));
process.stdout.write("ready\n");
while (true) {
  renameSync(path, safe); renameSync(link, path); Atomics.wait(wait, 0, 0, 1);
  renameSync(path, link); renameSync(safe, path); Atomics.wait(wait, 0, 0, 1);
}
`,
				parent,
				outside,
			],
			{ stdio: ["ignore", "pipe", "ignore"] },
		);
		try {
			await new Promise<void>((resolveReady, reject) => {
				const timer = setTimeout(() => reject(new Error("destination race toggler did not start")), 2_000);
				toggler.stdout.once("data", () => {
					clearTimeout(timer);
					resolveReady();
				});
				toggler.once("error", reject);
			});
			for (let attempt = 0; attempt < 30; attempt++) {
				expect(toggler.exitCode).toBeNull();
				expect([true, false]).toContain(extractPlatformArtifactBundle(out, stdout).ok);
			}
			expect(toggler.exitCode).toBeNull();
		} finally {
			if (toggler.exitCode === null) {
				toggler.kill();
				await new Promise<void>((resolveExit) => {
					toggler.once("exit", () => {
						resolveExit();
					});
				});
			}
		}
		for (const path of sentinelPaths) {
			expect(readFileSync(join(outside, path.slice("parent/".length)), "utf8")).toBe("outside-sentinel");
		}
		expect(readdirSync(outside).sort()).toEqual(sentinelPaths.map((path) => path.slice("parent/".length)).sort());
	});

	it("rolls back through a parent descriptor after the opened directory moves outside", () => {
		const out = tempDir("platform-moved-parent-");
		const outside = tempDir("platform-moved-parent-outside-");
		const parent = join(out, "parent");
		const escaped = join(outside, "escaped");
		mkdirSync(parent);
		const parentIdentity = lstatSync(parent);
		const executable = join(tempDir("platform-moved-parent-helper-"), "extract");
		const compiled = compileArtifactExtractor([
			"-O2",
			"-DNDEBUG",
			"-o",
			executable,
			"test/fixtures/artifact-moved-parent.c",
		]);
		expect(compiled?.status, compiled?.stderr).toBe(0);

		const path = Buffer.from("parent/payload.txt");
		const content = Buffer.from("safe");
		const header = Buffer.alloc(20);
		header.write("PIART01\0");
		header.writeUInt32LE(1, 8);
		header.writeUInt32LE(path.length, 12);
		header.writeUInt32LE(content.length, 16);
		const root = lstatSync(out);
		// The fixture moves the parent after the real write, before the real verification/rollback.
		const result = spawnSync(executable, [out, String(root.dev), String(root.ino), parent, escaped], {
			input: Buffer.concat([header, path, content]),
			encoding: "utf8",
			timeout: 5_000,
		});

		// Status 3: extraction failed after creating entries and removed every entry it created.
		expect(result.status, result.stderr).toBe(3);
		expect(result.stdout).toBe("moved-after-write\n");
		expect(lstatSync(escaped)).toMatchObject({ dev: parentIdentity.dev, ino: parentIdentity.ino });
		expect(readdirSync(out)).toEqual([]);
		expect(readdirSync(escaped)).toEqual([]);
	}, 20_000);

	it("pins the output root while its host path races with an outside symlink", async () => {
		const { extractPlatformArtifactBundle, formatPlatformArtifactBundle } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		const container = tempDir("platform-output-root-race-");
		const out = join(container, "output");
		const outside = tempDir("platform-output-root-race-outside-");
		mkdirSync(out);
		writeFileSync(join(outside, "sentinel.txt"), "outside-sentinel");
		const files = Array.from({ length: 128 }, (_, index) => {
			const content = Buffer.from(`bundle-${index}`);
			return { path: `file-${index}.txt`, contentBase64: content.toString("base64"), size: content.length };
		});
		const stdout = formatPlatformArtifactBundle({ files });
		const toggler = spawn(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				String.raw`
import { renameSync, symlinkSync } from "node:fs";
const [path, outside] = process.argv.slice(1);
const safe = path + ".safe";
const link = path + ".link";
symlinkSync(outside, link);
const wait = new Int32Array(new SharedArrayBuffer(4));
process.stdout.write("ready\n");
while (true) {
  renameSync(path, safe); renameSync(link, path); Atomics.wait(wait, 0, 0, 1);
  renameSync(path, link); renameSync(safe, path); Atomics.wait(wait, 0, 0, 1);
}
`,
				out,
				outside,
			],
			{ stdio: ["ignore", "pipe", "ignore"] },
		);
		try {
			await new Promise<void>((resolveReady, reject) => {
				const timer = setTimeout(() => reject(new Error("output-root race toggler did not start")), 2_000);
				toggler.stdout.once("data", () => {
					clearTimeout(timer);
					resolveReady();
				});
				toggler.once("error", reject);
			});
			for (let attempt = 0; attempt < 20; attempt++) {
				expect(toggler.exitCode).toBeNull();
				expect([true, false]).toContain(extractPlatformArtifactBundle(out, stdout).ok);
			}
			expect(toggler.exitCode).toBeNull();
		} finally {
			if (toggler.exitCode === null) {
				toggler.kill();
				await new Promise<void>((resolveExit) => {
					toggler.once("exit", () => {
						resolveExit();
					});
				});
			}
		}
		expect(readdirSync(outside)).toEqual(["sentinel.txt"]);
		expect(readFileSync(join(outside, "sentinel.txt"), "utf8")).toBe("outside-sentinel");
	});

	it("extracts a large frame without a stdin pipe deadlock", async () => {
		const out = tempDir("platform-native-large-frame-");
		const moduleUrl = new URL("../scripts/platform-smoke/artifact-anchored-extract.mjs", import.meta.url).href;
		const code = String.raw`
import { lstatSync } from "node:fs";
const { writeExtractedFilesAnchored } = await import(${JSON.stringify(moduleUrl)});
const out = process.argv[1];
const content = Buffer.alloc(4 * 1024 * 1024, 97);
const files = Array.from({ length: 4 }, (_, index) => ({ path: "large-" + index + ".txt", content }));
console.log(JSON.stringify({ outcome: writeExtractedFilesAnchored(out, files, lstatSync(out)) }));
`;
		const child = spawn(process.execPath, ["--input-type=module", "-e", code, out], {
			detached: true,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
			stderr += chunk;
		});
		const status = await new Promise<number | null>((resolveStatus, reject) => {
			const timer = setTimeout(() => {
				const pid = child.pid;
				if (pid !== undefined) {
					try {
						process.kill(-pid, "SIGKILL");
					} catch {
						// Child process group may have already exited before the timeout fired.
					}
				}
				reject(new Error("large-frame extractor timed out"));
			}, 20_000);
			child.once("error", (error) => {
				clearTimeout(timer);
				reject(error);
			});
			child.once("close", (exitCode) => {
				clearTimeout(timer);
				resolveStatus(exitCode);
			});
		});

		expect(status, stderr).toBe(0);
		const parsedStdout: unknown = JSON.parse(stdout);
		expect(parsedStdout).toEqual({ outcome: "committed" });
		for (let index = 0; index < 4; index++) {
			expect(statSync(join(out, `large-${index}.txt`)).size).toBe(4 * 1024 * 1024);
		}
	}, 25_000);

	it("has the native helper validate the complete frame before mutation", async () => {
		const { writeExtractedFilesAnchored } = await import("../scripts/platform-smoke/artifact-anchored-extract.mjs");
		const out = tempDir("platform-native-frame-");
		const root = lstatSync(out);
		const files = [
			{ path: "safe.txt", content: Buffer.from("safe") },
			{ path: "../escape.txt", content: Buffer.from("escape") },
		];

		expect(writeExtractedFilesAnchored(out, files, root)).toBe("rejected");
		expect(readdirSync(out)).toEqual([]);
	});

	// This child compiles its own extractor, so its 30s deadline must fire before Vitest's.
	it("distinguishes helper rollback from controller spawn failure at the descriptor limit", () => {
		const out = tempDir("platform-native-low-fd-");
		const moduleUrl = new URL("../scripts/platform-smoke/artifact-anchored-extract.mjs", import.meta.url).href;
		const code = String.raw`
import { closeSync, lstatSync, openSync, readdirSync } from "node:fs";
const { writeExtractedFilesAnchored } = await import(${JSON.stringify(moduleUrl)});
const out = process.argv[1];
const root = lstatSync(out);
const files = Array.from({ length: 100 }, (_, index) => ({ path: "f-" + index + ".txt", content: Buffer.from("safe") }));
const rollback = { outcome: writeExtractedFilesAnchored(out, files, root), files: readdirSync(out) };
const descriptors = [];
let exhausted;
let outcome;
try {
  try { while (true) descriptors.push(openSync("/dev/null", "r")); }
  catch (error) {
    if (error.code !== "EMFILE") throw error;
    exhausted = error.code;
  }
  // The helper is already compiled/cached. Leave one slot for frame staging, but none for spawnSync.
  closeSync(descriptors.pop());
  outcome = writeExtractedFilesAnchored(out, [{ path: "controller.txt", content: Buffer.from("safe") }], root);
} finally {
  for (const fd of descriptors) closeSync(fd);
}
console.log(JSON.stringify({ rollback, exhausted, spawn: { outcome, files: readdirSync(out) } }));
`;
		const result = spawnSync(
			"/bin/sh",
			["-c", 'ulimit -n 64; exec "$@"', "sh", process.execPath, "--input-type=module", "-e", code, out],
			{
				encoding: "utf8",
				timeout: 30_000,
			},
		);

		expect(result.status, result.stderr).toBe(0);
		const parsedResult: unknown = JSON.parse(result.stdout);
		expect(parsedResult).toEqual({
			rollback: { outcome: "rolled-back", files: [] },
			exhausted: "EMFILE",
			spawn: { outcome: "unknown", files: [] },
		});
	}, 35_000);

	it.skipIf(process.platform !== "darwin")(
		"reports an incomplete rollback when the filesystem refuses to remove a created entry",
		async () => {
			const { writeExtractedFilesAnchored } = await import("../scripts/platform-smoke/artifact-anchored-extract.mjs");
			const out = tempDir("platform-native-append-only-");
			const appendOnly = join(out, "append-only");
			mkdirSync(appendOnly);
			writeFileSync(join(out, "existing.txt"), "existing");
			// The owner may mark a macOS directory append-only: entries can be created in it but not removed.
			// Linux reserves the equivalent attribute for CAP_LINUX_IMMUTABLE, so this check is macOS-only.
			expect(spawnSync("chflags", ["uappnd", appendOnly], { encoding: "utf8" }).status).toBe(0);
			try {
				// Calling the native writer directly lets its exclusive create, not host preflight, hit the existing file.
				const outcome = writeExtractedFilesAnchored(
					out,
					[
						{ path: "append-only/created.txt", content: Buffer.from("created") },
						{ path: "existing.txt", content: Buffer.from("replacement") },
					],
					lstatSync(out),
				);

				expect(outcome).toBe("rollback-incomplete");
				expect(readdirSync(appendOnly)).toEqual(["created.txt"]);
				expect(readFileSync(join(out, "existing.txt"), "utf8")).toBe("existing");
			} finally {
				expect.soft(spawnSync("chflags", ["nouappnd", appendOnly], { encoding: "utf8" }).status).toBe(0);
			}
		},
	);

	it("prunes non-artifact infrastructure", async () => {
		const { buildPlatformArtifactBundle, scanArtifacts } = await import("../scripts/platform-smoke/artifacts.mjs");
		const root = tempDir("platform-infrastructure-");
		mkdirSync(join(root, "node_modules", "dependency"), { recursive: true });
		mkdirSync(join(root, ".git", "objects"), { recursive: true });
		writeFileSync(
			join(root, "node_modules", "dependency", "leak.txt"),
			"Authorization: Bearer abcdefghijklmnopqrstuvwxyz",
		);
		writeFileSync(join(root, ".git", "objects", "leak.txt"), "Authorization: Bearer abcdefghijklmnopqrstuvwxyz");
		writeFileSync(join(root, "evidence.txt"), "safe");

		expect(scanArtifacts(root)).toEqual([]);
		const result = buildPlatformArtifactBundle(root, "evidence");
		expect(result.files.map((file) => file.path)).toEqual(["evidence/evidence.txt"]);
	});

	it("turns an invalid production path prefix into safe bounded evidence", async () => {
		const { extractPlatformArtifactBundle, writePlatformArtifactBundle } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		const root = tempDir("platform-writer-prefix-");
		const out = tempDir("platform-writer-prefix-out-");
		writeFileSync(join(root, "evidence.txt"), "safe");
		let stdout = "";
		vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
			stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
			return true;
		});

		const result = writePlatformArtifactBundle(root, "../escape");

		expect(result.files).toHaveLength(1);
		const firstFile = firstBundleFile(result);
		expect(firstFile.path).toBe("artifacts/bundle-limit-exceeded.json");
		expect(extractPlatformArtifactBundle(out, stdout).ok).toBe(true);
		expect(readReasons(readFileSync(join(out, firstFile.path), "utf8"))).toEqual(["invalid-path-prefix"]);
	});
});
