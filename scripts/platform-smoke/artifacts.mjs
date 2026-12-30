/**
 * Artifact management — directory layout, manifest, redaction scanning, packaging.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve, relative, isAbsolute } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import {
	MAX_BUNDLE_AGGREGATE_BYTES,
	MAX_BUNDLE_FILE_BYTES,
	MAX_BUNDLE_FILE_COUNT,
	MAX_BUNDLE_PATH_BYTES,
	MAX_BUNDLE_PATH_COMPONENTS,
	MAX_COMPRESSED_BUNDLE_BYTES,
	MAX_INFLATED_BUNDLE_JSON_BYTES,
	PLATFORM_ARTIFACT_BUNDLE_END,
	PLATFORM_ARTIFACT_BUNDLE_FILE_MARKER,
	PLATFORM_ARTIFACT_BUNDLE_PATH,
	PLATFORM_ARTIFACT_BUNDLE_START,
	decodeCanonicalBase64,
	isCanonicalPlatformBundlePath,
} from "./artifact-bundle-contract.mjs";
import {
	boundedFileSnapshot,
	openRegularFileNoFollow,
	walkArtifactTree,
	writeAtomicUtf8FileSync,
	writeBundleSpillFile,
	writeExtractedFiles,
} from "./artifact-fs-safety.mjs";
import {
	isBinaryArtifactContent,
	redactSecrets,
	scanArtifactSecrets,
	scanForSecrets,
	structuredArtifactViolations,
} from "./artifact-secrets.mjs";

export {
	MAX_BUNDLE_AGGREGATE_BYTES,
	MAX_BUNDLE_FILE_BYTES,
	MAX_BUNDLE_FILE_COUNT,
	MAX_BUNDLE_PATH_BYTES,
	MAX_BUNDLE_PATH_COMPONENTS,
	MAX_COMPRESSED_BUNDLE_BYTES,
	MAX_INFLATED_BUNDLE_JSON_BYTES,
	PLATFORM_ARTIFACT_BUNDLE_END,
	PLATFORM_ARTIFACT_BUNDLE_FILE_MARKER,
	PLATFORM_ARTIFACT_BUNDLE_PATH,
	PLATFORM_ARTIFACT_BUNDLE_START,
	isCanonicalPlatformBundlePath,
};
export { openRegularFileNoFollow };
export { isBinaryArtifactContent, redactSecrets, scanForSecrets };

import { isRecord, isList, parseJson } from "./jsonl-text.mjs";
/** @typedef {{name:string,path:string,timestampMs:number}} RunDir */
/** @typedef {{enabled?:boolean,maxRunDirs?:number,maxAgeDays?:number,preserveRecentHours?:number}} Retention */
/** @typedef {{file:string,violation:string}} Finding */
/** @typedef {{path:string,size:number,contentBase64:string}} BundleFile */
/** @typedef {{ok:boolean,suiteDir?:string,error?:string}} SuiteResult */
/** @typedef {SuiteResult & {results?:SuiteResult[]}} TargetResult */
/** @typedef {{targetName:string,result:TargetResult}} RunResult */
const PLATFORM_SMOKE_RUN_DIR_PATTERN = /^run-(\d+)-[a-z0-9]+$/i;
const HOURS_TO_MS = 60 * 60 * 1000;
const DAYS_TO_MS = 24 * HOURS_TO_MS;
const LATEST_INDEX_NAME = "latest.json";
const INLINE_BUNDLE_MAX_BYTES = 48 * 1024;
const PLATFORM_ARTIFACT_TEXT_EXTENSIONS = new Set([
	"ansi",
	"html",
	"js",
	"json",
	"jsonl",
	"log",
	"md",
	"mjs",
	"ts",
	"txt",
	"yaml",
	"yml",
]);

/** @param {string} path */
function isTransportableTextPath(path) {
	const extension = path.toLowerCase().match(/\.([^./]+)$/)?.[1];
	return extension !== undefined && PLATFORM_ARTIFACT_TEXT_EXTENSIONS.has(extension);
}

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function finiteNonNegativeNumber(value) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function finiteNonNegativeInteger(value) {
	return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** @param {Retention} retention */
function retentionLimits(retention) {
	const maxRunDirs = finiteNonNegativeInteger(retention.maxRunDirs) ? retention.maxRunDirs : undefined;
	const maxAgeDays = finiteNonNegativeNumber(retention.maxAgeDays) ? retention.maxAgeDays : undefined;
	const preserveRecentHours = finiteNonNegativeNumber(retention.preserveRecentHours)
		? retention.preserveRecentHours
		: 24;
	const enabled = retention.enabled !== false && (maxRunDirs !== undefined || maxAgeDays !== undefined);
	return { maxRunDirs, maxAgeDays, preserveRecentHours, enabled };
}
/** Prune old top-level platform-smoke run artifact directories. */
/**
 * @param {string} artifactRoot
 * @param {Retention} [retention]
 * @param {{nowMs?:number}} [options]
 */
export function prunePlatformSmokeArtifacts(artifactRoot, retention = {}, options = {}) {
	const root = resolve(process.cwd(), artifactRoot);
	const { maxRunDirs, maxAgeDays, preserveRecentHours, enabled } = retentionLimits(retention);
	/** @type {{root:string,enabled:boolean,removed:string[],kept:string[],ignored:string[]}} */
	const result = { root, enabled, removed: [], kept: [], ignored: [] };
	if (!enabled || !existsSync(root)) {
		return result;
	}

	const nowMs = finiteNonNegativeNumber(options.nowMs) ? options.nowMs : Date.now();
	const preserveRecentMs = preserveRecentHours * HOURS_TO_MS;
	const maxAgeMs = maxAgeDays === undefined ? undefined : maxAgeDays * DAYS_TO_MS;
	/** @type {RunDir[]} */
	const runDirs = [];

	for (const entry of readdirSync(root, { withFileTypes: true })) {
		if (!entry.isDirectory()) {
			result.ignored.push(entry.name);
			continue;
		}
		const match = PLATFORM_SMOKE_RUN_DIR_PATTERN.exec(entry.name);
		if (!match) {
			result.ignored.push(entry.name);
			continue;
		}
		runDirs.push({ name: entry.name, path: resolve(root, entry.name), timestampMs: Number(match[1]) });
	}

	const removeNames = removalCandidates(runDirs, nowMs, preserveRecentMs, maxAgeMs, maxRunDirs);

	for (const dir of runDirs) {
		if (!removeNames.has(dir.name)) {
			result.kept.push(dir.name);
			continue;
		}
		rmSync(dir.path, { recursive: true, force: true });
		result.removed.push(dir.name);
	}
	result.kept.sort();
	result.removed.sort();
	result.ignored.sort();
	return result;
}

/**
 * @param {RunDir[]} runDirs
 * @param {number} nowMs
 * @param {number} preserveRecentMs
 * @param {number|undefined} maxAgeMs
 * @param {number|undefined} maxRunDirs
 */
function removalCandidates(runDirs, nowMs, preserveRecentMs, maxAgeMs, maxRunDirs) {
	const recentCutoffMs = nowMs - preserveRecentMs;
	const protectedRecent = new Set(runDirs.filter((dir) => dir.timestampMs > recentCutoffMs).map((dir) => dir.name));
	/** @type {Set<string>} */
	const removeNames = new Set();

	if (maxAgeMs !== undefined) {
		const staleCutoffMs = nowMs - maxAgeMs;
		for (const dir of runDirs) {
			if (dir.timestampMs < staleCutoffMs) {
				removeNames.add(dir.name);
			}
		}
	}

	if (maxRunDirs !== undefined && runDirs.length > maxRunDirs) {
		const sortedNewestFirst = [...runDirs].sort((a, b) => b.timestampMs - a.timestampMs);
		let remainingKeepSlots = maxRunDirs - protectedRecent.size;
		for (const dir of sortedNewestFirst) {
			if (protectedRecent.has(dir.name)) {
				continue;
			}
			if (remainingKeepSlots > 0) {
				remainingKeepSlots--;
				continue;
			}
			removeNames.add(dir.name);
		}
	}

	return removeNames;
}
/** Create a suite artifact directory. */
/**
 * @param {string} artifactRoot
 * @param {string} runId
 * @param {string} targetName
 * @param {string} suiteName
 */
export function createSuiteDir(artifactRoot, runId, targetName, suiteName) {
	const dir = resolve(process.cwd(), artifactRoot, runId, targetName, suiteName);
	mkdirSync(dir, { recursive: true });
	return dir;
}

/** Write artifact-manifest.json. */
/**
 * @param {string} dir
 * @param {string[]} [expectedFiles]
 */
export function writeManifest(dir, expectedFiles) {
	/** @type {string[]} */
	const actual = [];
	/** @param {string} d */
	function walk(d) {
		for (const entry of readdirSync(d, { withFileTypes: true })) {
			const fp = resolve(d, entry.name);
			if (entry.isDirectory()) {
				walk(fp);
			} else if (entry.isFile()) {
				actual.push(relative(dir, fp));
			}
		}
	}
	if (existsSync(dir)) {
		walk(dir);
	}

	const manifest = {
		expected: expectedFiles ?? [],
		present: actual,
		missing: (expectedFiles ?? []).filter((f) => !actual.includes(f)),
		writtenAt: new Date().toISOString(),
	};
	writeFileSync(resolve(dir, "artifact-manifest.json"), JSON.stringify(manifest, null, 2));
	return manifest;
}

/**
 * @param {string} root
 * @param {string} path
 */
function artifactRelativePath(root, path) {
	return relative(root, path).replace(/\\/g, "/");
}

/** @param {string} path */
function safeArtifactPath(path) {
	return redactSecrets(path.length > 0 ? path : ".");
}

/**
 * @param {string} root
 * @param {string} path
 */
function isSensitiveTransportPath(root, path) {
	return artifactRelativePath(root, path)
		.split("/")
		.some(
			(name) =>
				/^\.env/i.test(name) || /^auth\.json$/i.test(name) || /^(?:id_rsa|id_ed25519|.*\.pem|.*\.key)$/i.test(name),
		);
}

/** Binary-safe scan of every bounded artifact file except non-artifact infrastructure. */
/** @param {string} dir */
export function scanArtifacts(dir) {
	/** @type {Finding[]} */
	const findings = [];
	/** @type {Finding[]} */
	const failures = [];
	/**
	 * @param {string} root
	 * @param {string} path
	 */
	function relativeDetails(root, path) {
		const rel = artifactRelativePath(root, path);
		const relativePath = rel.length > 0 ? rel : ".";
		const file = safeArtifactPath(relativePath);
		for (const violation of scanForSecrets(relativePath)) {
			findings.push({ file, violation });
		}
		return { relativePath, file };
	}
	walkArtifactTree(dir, {
		directoryRead: (path, _parents, root) =>
			failures.push({ file: relativeDetails(root, path).file, violation: "artifact scan directory-read" }),
		fileRead: (path, _parents, root) =>
			failures.push({ file: relativeDetails(root, path).file, violation: "artifact scan file-read" }),
		nonRegular: (path, _parents, root) =>
			failures.push({ file: relativeDetails(root, path).file, violation: "artifact scan non-regular-entry" }),
		file: (path, parents, root) => {
			const { file } = relativeDetails(root, path);
			const snapshot = boundedFileSnapshot(path, MAX_BUNDLE_FILE_BYTES, parents);
			if (!snapshot.ok) {
				failures.push({ file, violation: `artifact scan ${snapshot.reason}` });
				return;
			}
			for (const violation of [
				...scanArtifactSecrets(path, snapshot.content),
				...structuredArtifactViolations(path, snapshot.content),
			]) {
				findings.push({ file, violation });
			}
		},
	});
	return failures.length > 0 ? failures : findings;
}

/** Write summary.json for a suite. */
/**
 * @param {string} dir
 * @param {object} data
 */
export function writeSummary(dir, data) {
	writeFileSync(
		resolve(dir, "summary.json"),
		JSON.stringify(
			{
				...data,
				writtenAt: new Date().toISOString(),
			},
			null,
			2,
		),
	);
}

/** @param {string} path */
function readJsonFile(path) {
	const snapshot = boundedFileSnapshot(path);
	if (!snapshot.ok) {
		return;
	}
	try {
		const data = parseJson(snapshot.content.toString("utf8"));
		return isRecord(data) ? data : undefined;
	} catch {
		return;
	}
}

/**
 * @param {string} root
 * @param {string} path
 * @param {string} pathPrefix
 */
function shouldTransportBundleFile(root, path, pathPrefix) {
	if (isSensitiveTransportPath(root, path) || !isTransportableTextPath(path)) {
		return false;
	}
	if (pathPrefix.length > 0) {
		return true;
	}
	const rel = relative(root, path).replace(/\\/g, "/");
	return /^(?:artifacts\/(?:terminal\.(?:ansi|txt)|session\.jsonl|live-status\.json|pi-command\.json|bridge-diagnostics\.jsonl|abort-started\.txt)|logs\/(?:process-|leftover-process-check)[^/]*|cursor-sdk-events\/.*\/(?:session|metadata)\.json)$/i.test(
		rel,
	);
}

/**
 * @param {string} pathPrefix
 * @param {string} name
 * @param {unknown} value
 */
function singleFilePlatformArtifactBundle(pathPrefix, name, value) {
	const content = `${JSON.stringify(value, null, 2)}\n`;
	return {
		files: [
			{
				path: [pathPrefix.length > 0 ? pathPrefix : "artifacts", name].join("/"),
				contentBase64: Buffer.from(content).toString("base64"),
				size: Buffer.byteLength(content),
			},
		],
	};
}

/**
 * @param {string} pathPrefix
 * @param {string[]} reasons
 */
function bundleLimitArtifact(pathPrefix, reasons) {
	return singleFilePlatformArtifactBundle(pathPrefix, "bundle-limit-exceeded.json", {
		status: "failed",
		reasons: [...new Set(reasons)],
		limits: {
			maxFileBytes: MAX_BUNDLE_FILE_BYTES,
			maxFileCount: MAX_BUNDLE_FILE_COUNT,
			maxAggregateBytes: MAX_BUNDLE_AGGREGATE_BYTES,
			maxPathBytes: MAX_BUNDLE_PATH_BYTES,
			maxPathComponents: MAX_BUNDLE_PATH_COMPONENTS,
			maxInflatedJsonBytes: MAX_INFLATED_BUNDLE_JSON_BYTES,
			maxCompressedBytes: MAX_COMPRESSED_BUNDLE_BYTES,
		},
	});
}

/** @param {string} root */
export function buildPlatformArtifactBundle(root, pathPrefix = "") {
	const prefixViolations = scanForSecrets(pathPrefix);
	if (prefixViolations.length > 0) {
		return singleFilePlatformArtifactBundle(
			"artifacts",
			"bundle-redaction-violations.json",
			prefixViolations.map((violation) => ({ file: "[artifact-path-prefix]", violation })),
		);
	}
	/** @type {BundleFile[]} */
	const files = [];
	/** @type {Finding[]} */
	const findings = [];
	/** @type {string[]} */
	const limitReasons = [];
	let aggregateBytes = 0;
	walkArtifactTree(root, {
		directoryRead: () => limitReasons.push("directory-read"),
		fileRead: () => limitReasons.push("file-read"),
		nonRegular: () => limitReasons.push("non-regular-entry"),
		file: (path, parents, canonicalRoot) => {
			const rel = artifactRelativePath(canonicalRoot, path);
			const file = safeArtifactPath(rel);
			const pathViolations = scanForSecrets(rel);
			for (const violation of pathViolations) {
				findings.push({ file, violation });
			}
			const snapshot = boundedFileSnapshot(path, MAX_BUNDLE_FILE_BYTES, parents);
			if (!snapshot.ok) {
				limitReasons.push(snapshot.reason);
				return;
			}
			const { content } = snapshot;
			for (const violation of scanArtifactSecrets(path, content)) {
				findings.push({ file, violation });
			}
			if (pathViolations.length > 0 || !shouldTransportBundleFile(canonicalRoot, path, pathPrefix)) {
				return;
			}
			if (isBinaryArtifactContent(content)) {
				limitReasons.push("binary-content");
			} else if (files.length >= MAX_BUNDLE_FILE_COUNT) {
				limitReasons.push("file-count");
			} else if (aggregateBytes + content.length > MAX_BUNDLE_AGGREGATE_BYTES) {
				limitReasons.push("aggregate-bytes");
			} else {
				files.push({
					path: [pathPrefix, rel].filter(Boolean).join("/"),
					contentBase64: content.toString("base64"),
					size: content.length,
				});
				aggregateBytes += content.length;
			}
		},
	});
	if (limitReasons.length > 0) {
		return bundleLimitArtifact(pathPrefix, limitReasons);
	}
	if (findings.length > 0) {
		return singleFilePlatformArtifactBundle(pathPrefix, "bundle-redaction-violations.json", findings);
	}
	return { files };
}

/**
 * @param {unknown} file
 * @returns {file is BundleFile}
 */
function isFileEntry(file) {
	if (
		!isRecord(file) ||
		Object.keys(file).length !== 3 ||
		!Object.hasOwn(file, "path") ||
		!Object.hasOwn(file, "contentBase64") ||
		!Object.hasOwn(file, "size") ||
		typeof file["path"] !== "string" ||
		!isCanonicalPlatformBundlePath(file["path"]) ||
		scanForSecrets(file["path"]).length > 0 ||
		!isTransportableTextPath(file["path"]) ||
		typeof file["size"] !== "number" ||
		typeof file["contentBase64"] !== "string" ||
		!Number.isSafeInteger(file["size"]) ||
		file["size"] < 0 ||
		file["size"] > MAX_BUNDLE_FILE_BYTES
	) {
		return false;
	}
	return true;
}
/** @param {Set<string>} paths */
function hasParentConflict(paths) {
	for (const path of paths) {
		const segments = path.split("/");
		for (let index = 1; index < segments.length; index++) {
			if (paths.has(segments.slice(0, index).join("/"))) {
				return true;
			}
		}
	}
	return false;
}
/**
 * @param {unknown} bundle
 * @returns {bundle is {files: unknown[]}}
 */
function validBundleHeader(bundle) {
	return !(
		!isRecord(bundle) ||
		Object.keys(bundle).length !== 1 ||
		!Object.hasOwn(bundle, "files") ||
		!isList(bundle["files"]) ||
		bundle["files"].length > MAX_BUNDLE_FILE_COUNT
	);
}
/** @param {unknown} bundle */
function validatePlatformArtifactBundle(bundle) {
	if (!validBundleHeader(bundle)) {
		return;
	}
	/** @type {Array<{path:string,content:Buffer}>} */
	const files = [];
	/** @type {Set<string>} */
	const paths = new Set();
	let aggregateBytes = 0;
	let pathComponents = 0;
	for (const file of bundle.files) {
		if (!isFileEntry(file)) {
			return;
		}
		if (paths.has(file.path)) {
			return;
		}
		paths.add(file.path);
		pathComponents += file.path.split("/").length;
		if (pathComponents > MAX_BUNDLE_PATH_COMPONENTS) {
			return;
		}
		aggregateBytes += file.size;
		if (aggregateBytes > MAX_BUNDLE_AGGREGATE_BYTES) {
			return;
		}
		const content = decodeCanonicalBase64(file.contentBase64, file.size);
		if (
			!content ||
			content.length !== file.size ||
			isBinaryArtifactContent(content) ||
			scanArtifactSecrets(file.path, content).length > 0
		) {
			return;
		}
		files.push({ path: file.path, content });
	}
	return hasParentConflict(paths) ? undefined : files;
}

/** @param {unknown} bundle */
function compressPlatformArtifactBundle(bundle) {
	if (!validatePlatformArtifactBundle(bundle)) {
		throw new Error("platform artifact bundle exceeds decoded limits");
	}
	const serialized = Buffer.from(JSON.stringify(bundle));
	if (serialized.length > MAX_INFLATED_BUNDLE_JSON_BYTES) {
		throw new Error("platform artifact bundle exceeds inflated JSON limit");
	}
	/** @type {Buffer} */
	let compressed;
	try {
		compressed = gzipSync(serialized, { level: 9, maxOutputLength: MAX_COMPRESSED_BUNDLE_BYTES });
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ERR_BUFFER_TOO_LARGE") {
			throw new Error("platform artifact bundle exceeds compressed limit", { cause: error });
		}
		throw error;
	}
	if (compressed.length > MAX_COMPRESSED_BUNDLE_BYTES) {
		throw new Error("platform artifact bundle exceeds compressed limit");
	}
	return compressed;
}

/** @param {Buffer} compressed */
function platformArtifactBundleEnvelope(compressed) {
	return {
		encoding: "gzip-base64",
		size: compressed.length,
		sha256: createHash("sha256").update(compressed).digest("hex"),
		contentBase64: compressed.toString("base64"),
	};
}

/** @param {Buffer} compressed */
function formatCompressedPlatformArtifactBundle(compressed) {
	return `${PLATFORM_ARTIFACT_BUNDLE_START}\n${JSON.stringify(platformArtifactBundleEnvelope(compressed))}\n${PLATFORM_ARTIFACT_BUNDLE_END}\n`;
}

/** @param {unknown} bundle */
export function formatPlatformArtifactBundle(bundle) {
	return formatCompressedPlatformArtifactBundle(compressPlatformArtifactBundle(bundle));
}

/** @param {string} root
 * @param {string} [pathPrefix]
 */
export function writePlatformArtifactBundle(root, pathPrefix = "") {
	rmSync(PLATFORM_ARTIFACT_BUNDLE_PATH, { force: true });
	const validPrefix =
		pathPrefix === "" || (isCanonicalPlatformBundlePath(pathPrefix) && scanForSecrets(pathPrefix).length === 0);
	let bundle = validPrefix ? buildPlatformArtifactBundle(root, pathPrefix) : undefined;
	/** @type {Buffer} */
	let compressed;
	if (!bundle || !validatePlatformArtifactBundle(bundle)) {
		bundle = bundleLimitArtifact("artifacts", [validPrefix ? "invalid-bundle" : "invalid-path-prefix"]);
		compressed = compressPlatformArtifactBundle(bundle);
	} else {
		try {
			compressed = compressPlatformArtifactBundle(bundle);
		} catch (error) {
			bundle = bundleLimitArtifact(pathPrefix, [error instanceof Error ? error.message : "bundle-encoding"]);
			compressed = compressPlatformArtifactBundle(bundle);
		}
	}
	const inline = formatCompressedPlatformArtifactBundle(compressed);
	if (Buffer.byteLength(inline) <= INLINE_BUNDLE_MAX_BYTES) {
		process.stdout.write(inline);
		return bundle;
	}
	writeBundleSpillFile(PLATFORM_ARTIFACT_BUNDLE_PATH, compressed);
	process.stdout.write(
		`${PLATFORM_ARTIFACT_BUNDLE_FILE_MARKER}${JSON.stringify({
			path: PLATFORM_ARTIFACT_BUNDLE_PATH,
			...platformArtifactBundleEnvelope(compressed),
			encoding: "gzip",
			contentBase64: undefined,
		})}\n`,
	);
	return bundle;
}

/**
 * @param {string} outputDir
 * @param {unknown} bundlePath
 */
export function isSafePlatformBundlePath(outputDir, bundlePath) {
	if (typeof bundlePath !== "string" || !isCanonicalPlatformBundlePath(bundlePath)) {
		return false;
	}
	const outPath = resolve(outputDir, bundlePath);
	const rel = relative(outputDir, outPath).replace(/\\/g, "/");
	return rel === bundlePath && !isAbsolute(rel);
}

/**
 * @param {string} payload
 * @returns {unknown}
 */
function decodeEnvelope(payload) {
	if (Buffer.byteLength(payload) > MAX_INFLATED_BUNDLE_JSON_BYTES) {
		return;
	}
	try {
		const parsed = parseJson(payload);
		if (
			!isRecord(parsed) ||
			parsed["encoding"] !== "gzip-base64" ||
			typeof parsed["contentBase64"] !== "string" ||
			typeof parsed["size"] !== "number" ||
			!Number.isSafeInteger(parsed["size"]) ||
			parsed["size"] < 1 ||
			parsed["size"] > MAX_COMPRESSED_BUNDLE_BYTES ||
			typeof parsed["sha256"] !== "string" ||
			!/^[0-9a-f]{64}$/.test(parsed["sha256"])
		) {
			return;
		}
		const compressed = decodeCanonicalBase64(parsed["contentBase64"], parsed["size"]);
		if (
			!compressed ||
			compressed.length !== parsed["size"] ||
			createHash("sha256").update(compressed).digest("hex") !== parsed["sha256"]
		) {
			return;
		}
		return parseJson(gunzipSync(compressed, { maxOutputLength: MAX_INFLATED_BUNDLE_JSON_BYTES }).toString("utf8"));
	} catch {
		return;
	}
}
/**
 * @param {string} text
 * @param {string} path
 * @returns {Finding[]}
 */
function redactionFindings(text, path) {
	/** @type {Finding[]} */
	const violations = [];
	try {
		const parsed = parseJson(text);
		if (isList(parsed)) {
			for (const item of parsed) {
				if (isRecord(item) && typeof item["violation"] === "string") {
					violations.push({
						file: typeof item["file"] === "string" ? item["file"] : path,
						violation: item["violation"],
					});
				}
			}
		}
	} catch {
		// Invalid structured evidence was already reported above.
	}
	return violations;
}
/** Extract a transported bundle into `outputDir`. `extraction` is the `writeExtractedFiles` outcome, or
 * `rejected` for an invalid envelope or bundle. `ok` requires a committed extraction of well-formed
 * structured evidence; malformed structured files are still written verbatim with `ok: false`. */
/**
 * @param {string} outputDir
 * @param {string} stdout
 */
export function extractPlatformArtifactBundle(outputDir, stdout) {
	const failed = { ok: false, violations: [], extraction: "rejected" };
	const start = stdout.indexOf(PLATFORM_ARTIFACT_BUNDLE_START);
	const end = stdout.indexOf(PLATFORM_ARTIFACT_BUNDLE_END, start);
	if (start === -1 || end === -1) {
		return failed;
	}
	const bundle = decodeEnvelope(stdout.slice(start + PLATFORM_ARTIFACT_BUNDLE_START.length, end).trim());
	const decodedFiles = validatePlatformArtifactBundle(bundle);
	if (!decodedFiles || decodedFiles.some((file) => !isSafePlatformBundlePath(outputDir, file.path))) {
		return failed;
	}

	/** @type {Array<{path:string,content:Buffer}>} */
	const files = [];
	/** @type {Finding[]} */
	const violations = [];
	let structuredValid = true;
	for (const file of decodedFiles) {
		const text = file.content.toString("utf8");
		const malformed = structuredArtifactViolations(file.path, file.content);
		structuredValid &&= malformed.length === 0;
		violations.push(...malformed.map((violation) => ({ file: file.path, violation })));
		if (file.path.endsWith("redaction-violations.json")) {
			violations.push(...redactionFindings(text, file.path));
		}
		// validatePlatformArtifactBundle already secret-scanned these bytes.
		// Keep even malformed evidence verbatim for diagnosis; never repair it.
		files.push({
			path: file.path,
			content: /\.jsonl?$/i.test(file.path) ? file.content : Buffer.from(redactSecrets(text)),
		});
	}

	const extraction = writeExtractedFiles(outputDir, files);
	return extraction === "committed" ? { ok: structuredValid, violations, extraction } : { ...failed, extraction };
}

/** @param {string} root */
function collectFiles(root) {
	/** @type {string[]} */
	const files = [];
	/** @param {string} dir */
	function walk(dir) {
		/** @type {import("node:fs").Dirent[]} */
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const path = resolve(dir, entry.name);
			if (entry.isDirectory()) {
				walk(path);
			} else if (entry.isFile()) {
				files.push(path);
			}
		}
	}
	if (existsSync(root)) {
		walk(root);
	}
	files.sort();
	return files;
}

/** @param {string} path */
function existingPath(path) {
	return existsSync(path) ? path : undefined;
}

/** @param {string} debugRoot
 * @returns {{providerDebugRoot?:string,providerDebugArtifactCount?:number,providerDebugArtifacts?:string[],providerDebugArtifactsTruncated?:boolean}}
 */
function providerDebugPathFields(debugRoot) {
	if (!existsSync(debugRoot)) {
		return {};
	}
	const providerDebugArtifacts = collectFiles(debugRoot);
	const keyArtifacts = providerDebugArtifacts.filter((path) =>
		/(?:^|[\\/])(?:session|summary|timeline|provider-events|bridge-events|wait-result)\.(?:json|jsonl)$/i.test(path),
	);
	const capped = keyArtifacts.slice(0, 40);
	return {
		providerDebugRoot: debugRoot,
		providerDebugArtifactCount: providerDebugArtifacts.length,
		providerDebugArtifacts: capped,
		...(providerDebugArtifacts.length > capped.length ? { providerDebugArtifactsTruncated: true } : {}),
	};
}

/** @param {string} suiteDir */
function pathFields(suiteDir) {
	const artifactsDir = resolve(suiteDir, "artifacts");
	const debugRoot = resolve(suiteDir, "cursor-sdk-events");
	const localResumeEvidenceRoot = resolve(suiteDir, "local-resume-evidence");
	const paths = {
		artifactManifest: existingPath(resolve(suiteDir, "artifact-manifest.json")),
		summary: existingPath(resolve(suiteDir, "summary.json")),
		assertions: existingPath(resolve(suiteDir, "assertions.json")),
		failures: existingPath(resolve(suiteDir, "failures.md")),
		terminalHtml: existingPath(resolve(artifactsDir, "terminal.html")),
		terminalFullPng: existingPath(resolve(artifactsDir, "terminal.full.png")),
		terminalFinalViewportPng: existingPath(resolve(artifactsDir, "terminal.final-viewport.png")),
		visualEvidence: existingPath(resolve(artifactsDir, "visual-evidence.json")),
		sessionJsonl: existingPath(resolve(artifactsDir, "session.jsonl")),
		jsonlToolResults: existingPath(resolve(artifactsDir, "jsonl-tool-results.json")),
		localResumeEvidence: existingPath(resolve(suiteDir, "local-resume-evidence.json")),
		localResumeEvidenceRoot: existingPath(localResumeEvidenceRoot),
		localResumeRuntimeLaunches: existingPath(resolve(localResumeEvidenceRoot, "runtime-launches.jsonl")),
		...providerDebugPathFields(debugRoot),
	};
	for (const [key, value] of Object.entries(paths)) {
		if (value === undefined) {
			Reflect.deleteProperty(paths, key);
		}
	}
	return paths;
}

/** @param {unknown} value */
function stringField(value) {
	return typeof value === "string" ? value : undefined;
}
/**
 * @param {SuiteResult|undefined} result
 * @param {string} artifactRoot
 */
function suiteIndexFromResult(result, artifactRoot) {
	if (result?.suiteDir === undefined || result.suiteDir.length === 0) {
		return;
	}
	const suiteDir = resolve(result.suiteDir);
	const summary = readJsonFile(resolve(suiteDir, "summary.json"));
	const target = readJsonFile(resolve(suiteDir, "target.json"));
	const suite = readJsonFile(resolve(suiteDir, "suite.json"));
	const rel = relative(resolve(process.cwd(), artifactRoot), suiteDir).split(/[\\/]/);
	return {
		target: stringField(summary?.["target"]) ?? stringField(target?.["targetName"]) ?? rel.at(-2),
		suite: stringField(summary?.["suite"]) ?? stringField(suite?.["suiteName"]) ?? rel.at(-1),
		runId: stringField(target?.["runId"]) ?? rel.at(-3),
		ok: result.ok,
		artifactDir: suiteDir,
		paths: pathFields(suiteDir),
	};
}

/**
 * @param {string} targetName
 * @param {TargetResult|undefined} result
 * @param {string} artifactRoot
 */
function targetIndexesFromRun(targetName, result, artifactRoot) {
	const suiteResults = Array.isArray(result?.results) ? result.results : [result];
	const suites = suiteResults
		.map((suiteResult) => suiteIndexFromResult(suiteResult, artifactRoot))
		.filter((suite) => suite !== undefined);
	const runIds = [
		...new Set(
			suites
				.map((suite) => suite.runId)
				.filter((id) => id !== undefined)
				.filter((id) => id.length > 0),
		),
	];
	return {
		target: targetName,
		ok: result?.ok === true,
		...(result?.error !== undefined && result.error.length > 0 ? { error: redactSecrets(result.error) } : {}),
		runId: runIds.length === 1 ? runIds[0] : undefined,
		runIds,
		suites,
	};
}

/** Build a stable, agent-readable platform-smoke latest index from target run results. */
/**
 * @param {{artifactRoot?:string}|undefined} config
 * @param {RunResult[]} runResults
 * @param {{startedAt?:string,finishedAt?:string,command?:unknown}} [metadata]
 */
export function buildLatestPlatformSmokeIndex(config, runResults, metadata = {}) {
	const artifactRoot = resolve(process.cwd(), config?.artifactRoot ?? ".artifacts/platform-smoke");
	const targets = runResults.map(({ targetName, result }) => targetIndexesFromRun(targetName, result, artifactRoot));
	const runIds = [...new Set(targets.flatMap((target) => target.runIds).filter(Boolean))].sort();
	const newestRunId =
		runIds
			.map((runId) => ({ runId, match: PLATFORM_SMOKE_RUN_DIR_PATTERN.exec(runId) }))
			.filter((entry) => entry.match !== null)
			.sort((a, b) => Number(b.match?.[1]) - Number(a.match?.[1]))[0]?.runId ?? runIds.at(-1);
	return {
		schemaVersion: 1,
		kind: "platform-smoke-latest",
		runId: runIds.length === 1 ? runIds[0] : newestRunId,
		runIds,
		artifactRoot,
		startedAt: metadata.startedAt,
		finishedAt: metadata.finishedAt,
		command: metadata.command,
		pid: process.pid,
		ok: targets.every((target) => target.ok),
		targets,
	};
}

/** Atomically write .artifacts/platform-smoke/latest.json. */
/**
 * @param {{artifactRoot?:string}|undefined} config
 * @param {RunResult[]} runResults
 * @param {Parameters<typeof buildLatestPlatformSmokeIndex>[2]} [metadata]
 */
export function writeLatestPlatformSmokeIndex(config, runResults, metadata = {}) {
	const index = buildLatestPlatformSmokeIndex(config, runResults, metadata);
	mkdirSync(index.artifactRoot, { recursive: true });
	const outPath = resolve(index.artifactRoot, LATEST_INDEX_NAME);
	writeAtomicUtf8FileSync(outPath, `${JSON.stringify(index, null, 2)}\n`);
	return { index, path: outPath };
}

/** Return concise existing evidence paths for a failed suite result. */
/**
 * @param {SuiteResult} result
 * @param {string} [artifactRoot]
 */
export function platformSmokeSuiteEvidence(result, artifactRoot) {
	const suite = suiteIndexFromResult(result, artifactRoot ?? ".artifacts/platform-smoke");
	if (!suite) {
		return;
	}
	return {
		suite: suite.suite,
		artifactDir: suite.artifactDir,
		paths: suite.paths,
	};
}

/** Write command.txt recording the command that was executed. */
/**
 * @param {string} dir
 * @param {string|string[]} cmd
 */
export function writeCommand(dir, cmd) {
	writeFileSync(resolve(dir, "command.txt"), Array.isArray(cmd) ? cmd.join(" ") + "\n" : cmd + "\n");
}

/** Write exit-code.txt. */
/**
 * @param {string} dir
 * @param {number|null} code
 * @param {string|number|null} [signal]
 */
export function writeExitCode(dir, code, signal) {
	writeFileSync(resolve(dir, "exit-code.txt"), `code=${String(code)}\nsignal=${signal ?? "none"}\n`);
}
