#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const VERSION_RE = /^v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*))?$/u;
const WAIVER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const DATE_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/u;
const WORKFLOW_PIN_RULE = "agent-baseline/workflow-pin";
const WORKFLOW_SCOPE_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/u;

const TOP_LEVEL_KEYS = new Set(["$schema", "standards", "waivers", "sizeOverrides"]);
const STANDARD_KEYS = new Set(["slug", "version", "url"]);
const WAIVER_KEYS = new Set([
	"id",
	"rule",
	"scope",
	"approvedBy",
	"decisionRef",
	"decidedBy",
	"program",
	"approvedAt",
	"reason",
	"compensatingCheck",
	"expiresOn",
	"removalCommand",
]);
const SIZE_OVERRIDE_KEYS = new Set(["path", "maxBytes", "maxLines", "reason"]);

/**
 * @typedef {{
 *   filePath: string | undefined;
 *   rootDir: string | undefined;
 *   today: string;
 *   probe: boolean;
 *   help: boolean;
 * }} CliOptions
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {value is readonly unknown[]}
 */
function isUnknownArray(value) {
	return Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isNonEmptyString(value) {
	return typeof value === "string" && value.trim().length > 0;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isPositiveSafeInt(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

/**
 * @param {string} value
 * @returns {boolean}
 */
function isValidDateString(value) {
	const match = DATE_RE.exec(value);
	if (match === null) {
		return false;
	}
	const year = Number.parseInt(match[1] ?? "", 10);
	const month = Number.parseInt(match[2] ?? "", 10);
	const day = Number.parseInt(match[3] ?? "", 10);
	if (month < 1 || month > 12 || day < 1 || day > 31) {
		return false;
	}
	const utc = new Date(Date.UTC(year, month - 1, day));
	return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isValidHttpsUrl(value) {
	if (typeof value !== "string" || !/^https:\/\/\S+$/u.test(value)) {
		return false;
	}
	try {
		const parsed = new URL(value);
		return parsed.protocol === "https:" && parsed.hostname.length > 0;
	} catch {
		return false;
	}
}

/**
 * @param {string} value
 * @param {boolean} allowDot
 * @returns {boolean}
 */
function isSafeRelativePath(value, allowDot) {
	if (
		value.trim() === "" ||
		value.startsWith("/") ||
		value.startsWith("./") ||
		value.includes("\0") ||
		value.includes("\r") ||
		value.includes("\n") ||
		value.includes("\t")
	) {
		return false;
	}
	if (value === ".") {
		return allowDot;
	}
	return !value.split("/").includes("..");
}

/**
 * @param {Record<string, unknown>} obj
 * @param {ReadonlySet<string>} allowed
 * @param {string} label
 * @param {string[]} errors
 */
function checkAllowedKeys(obj, allowed, label, errors) {
	for (const key of Object.keys(obj)) {
		if (!allowed.has(key)) {
			errors.push(`${label}: unexpected property "${key}".`);
		}
	}
}

/**
 * @param {string[]} argv
 * @returns {{ options: CliOptions; errors: string[] }}
 */
function parseArgs(argv) {
	/** @type {CliOptions} */
	const options = {
		filePath: undefined,
		rootDir: undefined,
		today: new Date().toISOString().slice(0, 10),
		probe: false,
		help: false,
	};
	/** @type {string[]} */
	const errors = [];

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--help" || arg === "-h") {
			options.help = true;
		} else if (arg === "--probe") {
			options.probe = true;
		} else if (arg === "--file" || arg === "--root" || arg === "--today") {
			const next = argv[i + 1];
			if (next === undefined || next.startsWith("-")) {
				errors.push(`Option ${arg} requires a value.`);
			} else {
				i += 1;
				if (arg === "--file") {
					options.filePath = next;
				} else if (arg === "--root") {
					options.rootDir = next;
				} else {
					options.today = next;
				}
			}
		} else {
			errors.push(`Unknown argument: ${arg ?? ""}`);
		}
	}

	if (!isValidDateString(options.today)) {
		errors.push(`Invalid --today date "${options.today}" (expected YYYY-MM-DD).`);
	}

	return { options, errors };
}

/**
 * @param {string | undefined} rootDir
 * @returns {string}
 */
function resolveRepoRoot(rootDir) {
	if (rootDir !== undefined) {
		return path.resolve(rootDir);
	}
	const result = spawnSync("git", ["rev-parse", "--show-toplevel"], {
		encoding: "utf8",
	});
	if (result.status === 0 && result.stdout.trim().length > 0) {
		return path.resolve(result.stdout.trim());
	}
	return process.cwd();
}

/**
 * @param {string} repoRoot
 * @param {string[]} errors
 * @returns {string[] | undefined}
 */
function listTrackedFiles(repoRoot, errors) {
	const result = spawnSync("git", ["ls-files", "-z"], {
		cwd: repoRoot,
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
	if (result.error !== undefined) {
		errors.push(`Failed to run git ls-files: ${result.error.message}`);
		return;
	}
	if (result.status !== 0) {
		const detail = result.stderr.trim();
		errors.push(`git ls-files failed in ${repoRoot}${detail.length > 0 ? `: ${detail}` : "."}`);
		return;
	}
	return result.stdout.split("\0").filter((entry) => entry.length > 0);
}

/**
 * @param {string} scope
 * @param {readonly string[]} trackedFiles
 * @param {boolean} exactScope
 * @returns {string | undefined}
 */
function untrackedScopeReason(scope, trackedFiles, exactScope) {
	if (exactScope) {
		return trackedFiles.includes(scope) ? undefined : "is not a Git-tracked workflow file.";
	}
	const normalized = scope.replace(/\/+$/u, "");
	const prefix = `${normalized}/`;
	const matches =
		scope === "."
			? trackedFiles.length > 0
			: normalized.length > 0 && trackedFiles.some((file) => file === normalized || file.startsWith(prefix));
	return matches ? undefined : "matches zero tracked files.";
}

/**
 * @param {unknown} rawStandards
 * @param {string[]} errors
 */
function validateStandards(rawStandards, errors) {
	if (!isUnknownArray(rawStandards) || rawStandards.length === 0) {
		errors.push("standards: must be a non-empty array.");
		return;
	}
	/** @type {Set<string>} */
	const seenSlugs = new Set();
	for (let i = 0; i < rawStandards.length; i += 1) {
		const entry = rawStandards[i];
		const label = `standards[${String(i)}]`;
		if (!isRecord(entry)) {
			errors.push(`${label}: must be an object.`);
			continue;
		}
		checkAllowedKeys(entry, STANDARD_KEYS, label, errors);
		const { slug, version, url } = entry;
		if (typeof slug !== "string" || !SLUG_RE.test(slug)) {
			errors.push(`${label}.slug: must match ^[a-z0-9]+(?:-[a-z0-9]+)*$.`);
		} else if (seenSlugs.has(slug)) {
			errors.push(`${label}.slug: duplicate standard "${slug}".`);
		} else {
			seenSlugs.add(slug);
		}
		if (typeof version !== "string" || !VERSION_RE.test(version)) {
			errors.push(`${label}.version: must match ${VERSION_RE.source}.`);
		}
		if (!isValidHttpsUrl(url)) {
			errors.push(`${label}.url: must be a valid https:// URL.`);
		}
	}
}

/**
 * @param {Record<string, unknown>} entry
 * @param {string} label
 * @param {string[]} errors
 * @returns {{
 *   expiresOn: string | undefined;
 *   removalCommand: string | undefined;
 * }}
 */
function validateWaiverLifecycle(entry, label, errors) {
	const { expiresOn: rawExpiresOn, removalCommand: rawRemovalCommand } = entry;
	/** @type {string | undefined} */
	let expiresOn;
	if (rawExpiresOn !== undefined) {
		if (typeof rawExpiresOn !== "string" || !isValidDateString(rawExpiresOn)) {
			errors.push(`${label}.expiresOn: must be a valid YYYY-MM-DD date.`);
		} else {
			expiresOn = rawExpiresOn;
		}
	}

	/** @type {string | undefined} */
	let removalCommand;
	if (rawRemovalCommand !== undefined) {
		if (!isNonEmptyString(rawRemovalCommand)) {
			errors.push(`${label}.removalCommand: must be a non-empty string.`);
		} else {
			removalCommand = rawRemovalCommand;
		}
	}

	if (rawExpiresOn === undefined && rawRemovalCommand === undefined) {
		errors.push(`${label}: must specify expiresOn (YYYY-MM-DD), removalCommand, or both.`);
	}

	return { expiresOn, removalCommand };
}

/**
 * @param {Record<string, unknown>} entry
 * @param {string} label
 * @param {string[]} errors
 */
function validateWaiverMetadata(entry, label, errors) {
	const { decisionRef, decidedBy, program } = entry;
	for (const [field, value] of Object.entries({
		decisionRef,
		decidedBy,
		program,
	})) {
		if (value !== undefined && !isNonEmptyString(value)) {
			errors.push(`${label}.${field}: must be a non-empty string.`);
		}
	}
	if (decidedBy !== undefined && decisionRef === undefined) {
		errors.push(`${label}.decisionRef: required when decidedBy is present.`);
	}
}

/**
 * @param {Record<string, unknown>} entry
 * @param {string} label
 * @param {Set<string>} seenIds
 * @param {string[]} errors
 * @returns {{
 *   id: string;
 *   scope: string | undefined;
 *   exactScope: boolean;
 *   expiresOn: string | undefined;
 *   removalCommand: string | undefined;
 * }}
 */
function validateWaiverFields(entry, label, seenIds, errors) {
	checkAllowedKeys(entry, WAIVER_KEYS, label, errors);

	const { id: rawId, rule, approvedAt, scope: rawScope } = entry;
	const exactScope = rule === WORKFLOW_PIN_RULE;
	const id = typeof rawId === "string" ? rawId : label;
	if (typeof rawId !== "string" || !WAIVER_ID_RE.test(rawId)) {
		errors.push(`${label}.id: must match ^[A-Za-z0-9][A-Za-z0-9._-]*$.`);
	} else if (seenIds.has(rawId)) {
		errors.push(`${label}.id: duplicate waiver id "${rawId}".`);
	} else {
		seenIds.add(rawId);
	}

	for (const field of ["rule", "approvedBy", "reason", "compensatingCheck"]) {
		if (!isNonEmptyString(entry[field])) {
			errors.push(`${label}.${field}: must be a non-empty string.`);
		}
	}

	validateWaiverMetadata(entry, label, errors);

	if (typeof approvedAt !== "string" || !isValidDateString(approvedAt)) {
		errors.push(`${label}.approvedAt: must be a valid YYYY-MM-DD date.`);
	}

	/** @type {string | undefined} */
	let scope;
	if (typeof rawScope !== "string" || !isSafeRelativePath(rawScope, true)) {
		errors.push(`${label}.scope: must be a safe relative POSIX path or ".".`);
	} else if (exactScope && !WORKFLOW_SCOPE_RE.test(rawScope)) {
		errors.push(
			`${label}.scope: ${WORKFLOW_PIN_RULE} requires an exact .github/workflows/<filename>.yml or .yaml path.`,
		);
	} else {
		scope = rawScope;
	}

	const lifecycle = validateWaiverLifecycle(entry, label, errors);
	return { id, scope, exactScope, ...lifecycle };
}

/**
 * @param {unknown} rawWaivers
 * @param {string} repoRoot
 * @param {string} today
 * @param {boolean} probe
 * @param {readonly string[] | undefined} trackedFiles
 * @param {string[]} errors
 */
function validateWaivers(rawWaivers, repoRoot, today, probe, trackedFiles, errors) {
	if (!isUnknownArray(rawWaivers)) {
		errors.push("waivers: must be an array.");
		return;
	}
	/** @type {Set<string>} */
	const seenIds = new Set();

	for (let i = 0; i < rawWaivers.length; i += 1) {
		const entry = rawWaivers[i];
		const label = `waivers[${String(i)}]`;
		if (!isRecord(entry)) {
			errors.push(`${label}: must be an object.`);
			continue;
		}
		const waiver = validateWaiverFields(entry, label, seenIds, errors);

		if (waiver.expiresOn !== undefined && waiver.expiresOn < today) {
			errors.push(`Waiver ${waiver.id} expired on ${waiver.expiresOn} (today UTC: ${today}).`);
		}

		if (waiver.scope !== undefined && trackedFiles !== undefined) {
			const detail = untrackedScopeReason(waiver.scope, trackedFiles, waiver.exactScope);
			if (detail !== undefined) {
				errors.push(`Waiver ${waiver.id} is stale/orphaned: scope "${waiver.scope}" ${detail}`);
			}
		}

		if (probe && waiver.removalCommand !== undefined) {
			const probeResult = spawnSync("sh", ["-c", waiver.removalCommand], {
				cwd: repoRoot,
				stdio: "ignore",
			});
			if (probeResult.error !== undefined) {
				errors.push(`Waiver ${waiver.id}: failed to execute removalCommand: ${probeResult.error.message}`);
			} else if (probeResult.status === 0) {
				errors.push(`Waiver ${waiver.id} is stale: removalCommand exited 0.`);
			} else if (probeResult.status !== 1) {
				const detail =
					probeResult.signal !== null
						? `was terminated by ${probeResult.signal}`
						: `exited ${String(probeResult.status)}`;
				errors.push(`Waiver ${waiver.id}: broken removalCommand ${detail}; expected exit 1 while active.`);
			}
		}
	}
}

/**
 * @param {Record<string, unknown>} entry
 * @param {string} label
 * @param {Set<string>} seenPaths
 * @param {ReadonlySet<string> | undefined} trackedFiles
 * @param {string[]} errors
 */
function validateSizeOverrideEntry(entry, label, seenPaths, trackedFiles, errors) {
	checkAllowedKeys(entry, SIZE_OVERRIDE_KEYS, label, errors);

	const { path: filePath, maxBytes, maxLines, reason } = entry;
	if (typeof filePath !== "string" || !isSafeRelativePath(filePath, false)) {
		errors.push(`${label}.path: must be a safe relative POSIX file path.`);
	} else if (seenPaths.has(filePath)) {
		errors.push(`${label}.path: duplicate override for "${filePath}".`);
	} else {
		seenPaths.add(filePath);
		if (trackedFiles !== undefined && !trackedFiles.has(filePath)) {
			errors.push(`${label}.path: "${filePath}" is not a Git-tracked file.`);
		}
	}

	if (!isPositiveSafeInt(maxBytes)) {
		errors.push(`${label}.maxBytes: must be a positive integer.`);
	}

	if (maxLines !== undefined && !isPositiveSafeInt(maxLines)) {
		errors.push(`${label}.maxLines: must be a positive integer.`);
	}

	if (!isNonEmptyString(reason)) {
		errors.push(`${label}.reason: must be a non-empty string.`);
	}
}

/**
 * @param {unknown} rawOverrides
 * @param {readonly string[] | undefined} trackedFiles
 * @param {string[]} errors
 */
function validateSizeOverrides(rawOverrides, trackedFiles, errors) {
	if (rawOverrides === undefined) {
		return;
	}
	if (!isUnknownArray(rawOverrides)) {
		errors.push("sizeOverrides: must be an array.");
		return;
	}
	/** @type {Set<string>} */
	const seenPaths = new Set();
	const trackedPaths = trackedFiles === undefined ? undefined : new Set(trackedFiles);

	for (let i = 0; i < rawOverrides.length; i += 1) {
		const entry = rawOverrides[i];
		const label = `sizeOverrides[${String(i)}]`;
		if (!isRecord(entry)) {
			errors.push(`${label}: must be an object.`);
			continue;
		}
		validateSizeOverrideEntry(entry, label, seenPaths, trackedPaths, errors);
	}
}

/**
 * @returns {number}
 */
function main() {
	const { options, errors } = parseArgs(process.argv.slice(2));
	if (options.help) {
		process.stderr.write("Usage: check-waivers.mjs [--file <path>] [--root <dir>] [--today YYYY-MM-DD] [--probe]\n");
		return 0;
	}
	if (errors.length > 0) {
		for (const message of errors) {
			process.stderr.write(`${message}\n`);
		}
		return 1;
	}

	const repoRoot = resolveRepoRoot(options.rootDir);
	const recordPath =
		options.filePath !== undefined
			? path.resolve(options.filePath)
			: path.join(repoRoot, ".fitchhub", "standards-record.json");

	/** @type {unknown} */
	let parsed;
	try {
		const raw = readFileSync(recordPath, "utf8");
		parsed = JSON.parse(raw);
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		process.stderr.write(`Failed to read standards record at ${recordPath}: ${detail}\n`);
		return 1;
	}

	if (!isRecord(parsed)) {
		process.stderr.write(`Standards record at ${recordPath} must be a JSON object.\n`);
		return 1;
	}

	checkAllowedKeys(parsed, TOP_LEVEL_KEYS, "record", errors);

	const { $schema, standards, waivers, sizeOverrides } = parsed;
	if ($schema !== undefined && !isValidHttpsUrl($schema)) {
		errors.push("record.$schema: must be a valid https:// URL.");
	}

	validateStandards(standards, errors);
	const trackedFiles = [waivers, sizeOverrides].some((entries) => isUnknownArray(entries) && entries.length > 0)
		? listTrackedFiles(repoRoot, errors)
		: undefined;
	validateWaivers(waivers, repoRoot, options.today, options.probe, trackedFiles, errors);
	validateSizeOverrides(sizeOverrides, trackedFiles, errors);

	if (errors.length > 0) {
		for (const message of errors) {
			process.stderr.write(`${message}\n`);
		}
		return 1;
	}
	return 0;
}

process.exitCode = main();
