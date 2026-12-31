import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, matchesGlob, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

/**
 * @typedef {import("./cloud-smoke-cleanup-evidence.mjs").CloudSmokeEvidenceProvenance} CloudSmokeEvidenceProvenance
 * @typedef {import("./cloud-smoke-github.mjs").CloudSmokeSpawnSync} CloudSmokeSpawnSync
 */

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {string} message
 * @param {string} [details]
 * @returns {never}
 */
function fail(message, details = "") {
	const error = Object.assign(new Error(message), { details, isCloudSmokeFailure: true });
	throw error;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeRelativePath(value) {
	const raw = String(value);
	const normalized = raw
		.replaceAll("\\", "/")
		.replace(/^\.\/+/, "")
		.replace(/\/+$/, "");
	if (
		normalized.length === 0 ||
		normalized.startsWith("/") ||
		normalized.split("/").some((part) => part === ".." || part === "")
	) {
		fail(`published package path is unsafe: ${raw}`);
	}
	return normalized;
}

/**
 * @param {typeof import("node:fs").lstatSync} lstat
 * @param {string} absolutePath
 * @param {string} relativePath
 * @returns {import("node:fs").Stats}
 */
function readCheckedLstat(lstat, absolutePath, relativePath) {
	try {
		return lstat(absolutePath);
	} catch (error) {
		fail(
			`published package path is unreadable: ${relativePath}`,
			error instanceof Error ? error.message : String(error),
		);
	}
}

/**
 * @param {string} absolutePath
 * @param {string} relativePath
 * @param {import("node:fs").Dirent} entry
 * @param {typeof import("node:fs").lstatSync} lstat
 * @param {Set<string>} paths
 * @param {(nextPath: string) => void} visit
 * @returns {void}
 */
function visitPackageDirectoryEntry(absolutePath, relativePath, entry, lstat, paths, visit) {
	const childRelative = `${relativePath}/${entry.name}`;
	if (entry.isSymbolicLink()) {
		fail(`published package path must not be a symlink: ${childRelative}`);
	}
	if (entry.isDirectory()) {
		visit(childRelative);
		return;
	}
	if (!entry.isFile()) {
		fail(`published package path must be a regular file or directory: ${childRelative}`);
	}
	const childStats = readCheckedLstat(lstat, join(absolutePath, entry.name), childRelative);
	if (childStats.isSymbolicLink() || !childStats.isFile()) {
		fail(`published package path must be a regular file: ${childRelative}`);
	}
	paths.add(childRelative);
}

/**
 * @param {{
 *   root?: string | undefined,
 *   readFileSync?: typeof import("node:fs").readFileSync | undefined,
 *   lstatSync?: typeof import("node:fs").lstatSync | undefined,
 *   readdirSync?: typeof import("node:fs").readdirSync | undefined,
 * }} [options]
 * @returns {string[]}
 */
export function listCloudSmokePackageSourcePaths(options = {}) {
	const root = resolve(options.root ?? DEFAULT_ROOT);
	const readFile = options.readFileSync ?? readFileSync;
	const lstat = options.lstatSync ?? lstatSync;
	const readdir = options.readdirSync ?? readdirSync;
	/** @type {unknown} */
	const packageJson = JSON.parse(readFile(join(root, "package.json"), "utf8"));
	if (!isRecord(packageJson) || !Array.isArray(packageJson["files"])) {
		fail("package.json files must be an array");
	}
	const seeds = ["package.json", ...packageJson["files"].map((entry) => normalizeRelativePath(entry))];
	/** @type {Set<string>} */
	const paths = new Set();

	/** @param {string} relativePath */
	const visit = (relativePath) => {
		const absolutePath = join(root, ...relativePath.split("/"));
		const stats = readCheckedLstat(lstat, absolutePath, relativePath);
		if (stats.isSymbolicLink()) {
			fail(`published package path must not be a symlink: ${relativePath}`);
		}
		if (stats.isFile()) {
			paths.add(relativePath);
			return;
		}
		if (!stats.isDirectory()) {
			fail(`published package path must be a regular file or directory: ${relativePath}`);
		}
		/** @type {import("node:fs").Dirent[]} */
		let entries;
		try {
			entries = readdir(absolutePath, { withFileTypes: true });
		} catch (error) {
			fail(
				`published package directory is unreadable: ${relativePath}`,
				error instanceof Error ? error.message : String(error),
			);
		}
		for (const entry of entries) {
			visitPackageDirectoryEntry(absolutePath, relativePath, entry, lstat, paths, visit);
		}
	};

	// Walk the literal directory before matching patterns so every parent still
	// passes the same symlink and regular-file checks as a plain files entry.
	for (const seed of seeds) {
		const wildcard = seed.indexOf("*");
		if (wildcard < 0) {
			visit(seed);
			continue;
		}
		const prefix = seed.slice(0, seed.lastIndexOf("/", wildcard) + 1);
		if (prefix.length === 0) {
			fail(`published package glob needs a directory: ${seed}`);
		}
		visit(normalizeRelativePath(prefix));
	}
	return [...paths]
		.filter((path) => seeds.some((seed) => path.startsWith(`${seed}/`) || matchesGlob(path, seed)))
		.sort((left, right) => left.localeCompare(right));
}

/**
 * @param {typeof import("node:fs").readFileSync} readFile
 * @param {string} filePath
 * @param {string} label
 * @returns {string}
 */
function readPackageVersion(readFile, filePath, label) {
	/** @type {unknown} */
	const parsed = JSON.parse(readFile(filePath, "utf8"));
	if (!isRecord(parsed) || typeof parsed["version"] !== "string") {
		fail(`${label} package.json is missing version`);
	}
	return parsed["version"];
}

/**
 * @param {{
 *   root?: string | undefined,
 *   packageSourcePaths?: readonly string[] | undefined,
 *   gitRevision?: string | undefined,
 *   readFileSync?: typeof import("node:fs").readFileSync | undefined,
 *   lstatSync?: typeof import("node:fs").lstatSync | undefined,
 *   readdirSync?: typeof import("node:fs").readdirSync | undefined,
 *   spawnSync?: CloudSmokeSpawnSync | undefined,
 *   env?: NodeJS.ProcessEnv | undefined,
 *   timeoutMs?: number | undefined,
 * }} [options]
 * @returns {CloudSmokeEvidenceProvenance}
 */
export function buildCloudSmokeEvidenceProvenance(options = {}) {
	const root = resolve(options.root ?? DEFAULT_ROOT);
	const readFile = options.readFileSync ?? readFileSync;
	const packageSourcePaths = options.packageSourcePaths ?? listCloudSmokePackageSourcePaths(options);
	const hash = createHash("sha256");
	for (const relativePath of packageSourcePaths) {
		const normalized = normalizeRelativePath(relativePath);
		hash.update(normalized);
		hash.update("\0");
		hash.update(readFile(join(root, ...normalized.split("/"))));
		hash.update("\0");
	}
	const extensionVersion = readPackageVersion(readFile, join(root, "package.json"), "extension");
	const cursorSdkVersion = readPackageVersion(
		readFile,
		join(root, "node_modules", "@cursor", "sdk", "package.json"),
		"@cursor/sdk",
	);
	let gitRevision = options.gitRevision;
	if (gitRevision === undefined) {
		const run = options.spawnSync ?? spawnSync;
		const result = run("git", ["rev-parse", "HEAD"], {
			cwd: root,
			encoding: "utf8",
			env: options.env ?? process.env,
			timeout: options.timeoutMs ?? 30_000,
		});
		if (result.error || result.status !== 0) {
			const details = [result.error?.message, result.stderr, result.stdout]
				.filter((part) => typeof part === "string" && part.length > 0)
				.join("\n");
			fail("cloud smoke provenance could not read git revision", details);
		}
		gitRevision = (typeof result.stdout === "string" ? result.stdout : "").trim();
	}
	if (gitRevision.length === 0) {
		fail("cloud smoke provenance git revision was empty");
	}
	return {
		extensionVersion,
		cursorSdkVersion,
		gitRevision,
		packageSourceSha256: hash.digest("hex"),
	};
}
