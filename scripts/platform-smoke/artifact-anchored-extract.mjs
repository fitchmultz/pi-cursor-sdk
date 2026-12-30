import { createHash } from "node:crypto";
import {
	chmodSync,
	closeSync,
	existsSync,
	mkdtempSync,
	openSync,
	readFileSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
	MAX_BUNDLE_AGGREGATE_BYTES,
	MAX_BUNDLE_FILE_BYTES,
	MAX_BUNDLE_FILE_COUNT,
	MAX_BUNDLE_PATH_BYTES,
	MAX_BUNDLE_PATH_COMPONENTS,
	MAX_INFLATED_BUNDLE_JSON_BYTES,
} from "./artifact-bundle-contract.mjs";

/** @typedef {readonly {path: string, content: Uint8Array}[]} Files */
/** @typedef {{dev: number|bigint, ino: number|bigint}} Root */
const MAGIC = Buffer.from([80, 73, 65, 82, 84, 48, 49, 0]);
/** Exit statuses documented in `artifact-openat-extract.c` `main()`. */
const HELPER_EXIT_OUTCOMES = new Map([
	[0, "committed"],
	[2, "rejected"],
	[3, "rolled-back"],
	[4, "rollback-incomplete"],
	[5, "unknown"], // A cleanup failure after commit leaves the extracted files in place.
]);
/** Compiled once per process: `unattempted`, then `ready` with its path or `unavailable`. */
/** @type {{kind:"unattempted"|"unavailable"} | {kind:"ready",path:string}} */
let helper = { kind: "unattempted" };

const C23_COMPILER_FLAGS = [
	"-std=c23",
	"-Wall",
	"-Wextra",
	"-Werror",
	"-Wpedantic",
	"-Wswitch-enum",
	"-Wformat=2",
	"-Wmissing-prototypes",
	"-Wundef",
	"-Wconversion",
	"-Wsign-conversion",
	"-Wshadow",
];
const C23_COMPILER_CANDIDATES = ["cc", "clang", "gcc-16", "gcc-15", "gcc-14", "gcc"];
const C23_FLOOR_PROBE_SOURCE = [
	"#if defined(__apple_build_version__)",
	'static_assert(__clang_major__ >= 21, "Apple Clang 21+ required");',
	"#elif defined(__clang__)",
	'static_assert(__clang_major__ >= 19, "Clang 19+ required");',
	"#elif defined(__GNUC__)",
	'static_assert(__GNUC__ >= 14, "GCC 14+ required");',
	"#endif",
	"void *p = nullptr;",
	"",
].join("\n");

/** @typedef {{compiler: string, isClang: boolean, supportsFunctionSanitizer: boolean}} SelectedArtifactCompiler */

/** @returns {SelectedArtifactCompiler | undefined} */
export function selectArtifactCompiler() {
	/** @type {import("node:child_process").SpawnSyncOptionsWithStringEncoding} */
	const options = { encoding: "utf8", timeout: 30_000, maxBuffer: 1024 * 1024 };
	for (const compiler of C23_COMPILER_CANDIDATES) {
		const probe = spawnSync(compiler, [...C23_COMPILER_FLAGS, "-x", "c", "-fsyntax-only", "-"], {
			...options,
			input: C23_FLOOR_PROBE_SOURCE,
		});
		if (probe.status === 0) {
			const clangProbe = spawnSync(compiler, ["-std=c23", "-Werror", "-x", "c", "-E", "-P", "-"], {
				...options,
				// Use the compiler's target; Apple Clang on arm64 silently ignores -fsanitize=function.
				input: [
					"#if !defined(__clang__)",
					"#error not clang",
					"#elif defined(__apple_build_version__) && defined(__aarch64__)",
					"no",
					"#else",
					"yes",
					"#endif",
					"",
				].join("\n"),
			});
			const isClang = clangProbe.status === 0;
			return { compiler, isClang, supportsFunctionSanitizer: isClang && clangProbe.stdout.trim() === "yes" };
		}
	}
	return;
}

/**
 * @param {readonly string[]} args
 * @param {SelectedArtifactCompiler} [selected]
 */
export function compileArtifactExtractor(args, selected = selectArtifactCompiler()) {
	/** @type {import("node:child_process").SpawnSyncOptionsWithStringEncoding} */
	const options = { encoding: "utf8", timeout: 30_000, maxBuffer: 1024 * 1024 };
	if (selected) {
		return spawnSync(selected.compiler, [...C23_COMPILER_FLAGS, ...args], options);
	}
	console.error(
		`Artifact extraction requires an ISO C23 compiler on PATH (tried ${C23_COMPILER_CANDIDATES.join(", ")}).`,
	);
	return;
}

function compileHelper() {
	if (helper.kind !== "unattempted") {
		return helper;
	}
	const source = fileURLToPath(new URL("./artifact-openat-extract.c", import.meta.url));
	const content = readFileSync(source);
	const nativeLimits = [
		MAX_INFLATED_BUNDLE_JSON_BYTES,
		MAX_BUNDLE_FILE_COUNT,
		MAX_BUNDLE_FILE_BYTES,
		MAX_BUNDLE_AGGREGATE_BYTES,
		MAX_BUNDLE_PATH_BYTES,
		MAX_BUNDLE_PATH_COMPONENTS,
	];
	const key = createHash("sha256")
		.update(content)
		.update(process.platform)
		.update(process.arch)
		.update(nativeLimits.join(":"))
		.digest("hex")
		.slice(0, 16);
	const directory = mkdtempSync(join(tmpdir(), `pi-cursor-artifact-openat-${key}-`));
	function cleanup() {
		process.off("exit", cleanup);
		process.off("SIGINT", interrupted);
		process.off("SIGTERM", interrupted);
		try {
			rmSync(directory, { recursive: true, force: true });
		} catch {
			// Cleanup must not intercept another shutdown handler or change its exit code.
		}
	}
	/** @param {NodeJS.Signals} signal */
	function interrupted(signal) {
		cleanup();
		// The CLI may also own a lease. Let its signal handler finish that cleanup.
		if (process.listenerCount(signal) === 0) {
			process.exit(signal === "SIGINT" ? 130 : 143);
		}
	}
	process.once("exit", cleanup);
	process.on("SIGINT", interrupted);
	process.on("SIGTERM", interrupted);
	try {
		chmodSync(directory, 0o700);
		const output = join(directory, "extract");
		const compiled = compileArtifactExtractor([
			"-O2",
			"-DNDEBUG",
			`-DARTIFACT_MAX_INPUT=${MAX_INFLATED_BUNDLE_JSON_BYTES}`,
			`-DMAX_FILES=${MAX_BUNDLE_FILE_COUNT}`,
			`-DMAX_FILE_BYTES=${MAX_BUNDLE_FILE_BYTES}`,
			`-DMAX_TOTAL_BYTES=${MAX_BUNDLE_AGGREGATE_BYTES}`,
			`-DMAX_PATH_BYTES=${MAX_BUNDLE_PATH_BYTES}`,
			`-DMAX_PATH_COMPONENTS=${MAX_BUNDLE_PATH_COMPONENTS}`,
			"-o",
			output,
			source,
		]);
		if (compiled?.status !== 0 || compiled.error || !existsSync(output)) {
			helper = { kind: "unavailable" };
			return helper;
		}
		chmodSync(output, 0o700);
		helper = { kind: "ready", path: output };
		return helper;
	} finally {
		if (helper.kind !== "ready") {
			cleanup();
		}
	}
}

/** @param {Files} files */
function encodeFiles(files) {
	const count = Buffer.alloc(4);
	count.writeUInt32LE(files.length);
	/** @type {Uint8Array[]} */
	const chunks = [MAGIC, count];
	for (const file of files) {
		const path = Buffer.from(file.path, "utf8");
		const lengths = Buffer.alloc(8);
		lengths.writeUInt32LE(path.length, 0);
		lengths.writeUInt32LE(file.content.length, 4);
		chunks.push(lengths, path, file.content);
	}
	return Buffer.concat(chunks);
}

/**
 * @param {string} outputDir
 * @param {Files} files
 * @param {Root} expectedRoot
 */
function writePosix(outputDir, files, expectedRoot) {
	const prepared = compileHelper();
	if (prepared.kind !== "ready") {
		return "rejected";
	}
	/** @type {string|undefined} */
	let inputDirectory;
	/** @type {number|undefined} */
	let inputFd;
	try {
		inputDirectory = mkdtempSync(join(tmpdir(), "pi-cursor-artifact-input-"));
		chmodSync(inputDirectory, 0o700);
		const inputPath = join(inputDirectory, "frame");
		writeFileSync(inputPath, encodeFiles(files), { flag: "wx", mode: 0o600 });
		inputFd = openSync(inputPath, "r");
		unlinkSync(inputPath);
		const result = spawnSync(prepared.path, [outputDir, String(expectedRoot.dev), String(expectedRoot.ino)], {
			stdio: [inputFd, "pipe", "pipe"],
			encoding: "buffer",
			maxBuffer: 1024 * 1024,
		});
		// A signal, spawn error, or unrecognized status reports nothing about created entries.
		if (result.error || result.status === null) {
			return "unknown";
		}
		return HELPER_EXIT_OUTCOMES.get(result.status) ?? "unknown";
	} catch {
		// spawnSync reports helper failures in its result, so only frame staging throws.
		return "rejected";
	} finally {
		try {
			if (inputFd !== undefined) {
				closeSync(inputFd);
			}
		} catch {
			// Continue to remove the private input directory.
		} finally {
			if (inputDirectory !== undefined) {
				try {
					rmSync(inputDirectory, { recursive: true, force: true });
				} catch {
					// Preserve the reported extraction outcome.
				}
			}
		}
	}
}

/** Extracts prevalidated files without permitting a nested host-path swap to redirect writes and
 * returns the extraction outcome:
 * - `committed`: every file was written and verified beneath the pinned root.
 * - `rejected`: refused before any destination entry was created.
 * - `rolled-back`: failed after creating entries and removed every entry it created.
 * - `rollback-incomplete`: failed, and an entry it created could not be confirmed removed.
 * - `unknown`: the native helper could not confirm clean completion, so created entries may remain. */
/**
 * @param {string} outputDir
 * @param {Files} files
 * @param {Root} expectedRoot
 */
export function writeExtractedFilesAnchored(outputDir, files, expectedRoot) {
	return writePosix(outputDir, files, expectedRoot);
}
