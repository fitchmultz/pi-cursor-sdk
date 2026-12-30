#!/usr/bin/env node
/**
 * Validate assistant presence and usage fields in pi session JSONL files under a smoke directory.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * @typedef {{ line: number; needle: string }} ReplayErrorHit
 */

/**
 * @typedef {{
 *   lineCount: number;
 *   records: unknown[];
 *   parseErrorCount: number;
 * }} ParsedJsonlFile
 */

const REPLAY_TOOL_NOT_FOUND = [
	"Tool grep not found",
	"Tool cursor not found",
	"Tool find not found",
	"Tool ls not found",
];

function printHelp() {
	console.log(`Validate assistant presence and usage metadata in pi smoke session JSONL files.

Usage:
  node scripts/validate-smoke-jsonl.mjs <smoke-dir>
  SMOKE_DIR=/tmp/pi-cursor-smoke node scripts/validate-smoke-jsonl.mjs

Arguments:
  smoke-dir                     Directory containing smoke session subdirs and JSONL files.
                                Defaults to SMOKE_DIR when the positional arg is omitted.

Options:
  -h, --help                    Show this help.
  --replay-errors               Also fail when JSONL contains native replay "Tool * not found" errors.
  --replay-errors-only          Scan only for native replay "Tool * not found" errors (skip usage checks).

Exit codes:
  0  every enforced invariant passed for the selected mode(s)
  1  invalid arguments, unreadable directory, invalid JSONL, empty/no-assistant files, usage validation failures, or replay tool errors
  2  no JSONL files found under the smoke directory

Enforced invariants (default mode):
  - each scanned JSONL file contains parseable JSONL records
  - each scanned JSONL file contains at least one persisted assistant message
  - every persisted assistant message has usage metadata
  - assistant usage input/output/totalTokens/cacheRead/cacheWrite are non-negative numbers

Replay error scan (--replay-errors / --replay-errors-only):
  - no persisted error toolResult or error assistant message contains "Tool grep/cursor/find/ls not found"
  - successful tool/file reads that mention those strings in docs are ignored

Notes:
  - Prints one JSON summary line per scanned session file (usage mode) or one replay summary line (replay-only mode).
  - Does not print session message contents or secrets.`);
}

/**
 * @param {string} message
 * @returns {never}
 */
function fail(message) {
	console.error(`validate-smoke-jsonl: ${message}`);
	process.exit(1);
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareStrings(a, b) {
	if (a < b) {
		return -1;
	}
	if (a > b) {
		return 1;
	}
	return 0;
}

/**
 * @param {string} root
 * @returns {string[]}
 */
function collectJsonlFiles(root) {
	/** @type {string[]} */
	const files = [];
	/**
	 * @param {string} dir
	 * @returns {void}
	 */
	function walk(dir) {
		for (const name of readdirSync(dir)) {
			const path = join(dir, name);
			const st = statSync(path);
			if (st.isDirectory()) {
				walk(path);
			} else if (path.endsWith(".jsonl")) {
				files.push(path);
			}
		}
	}
	walk(root);
	return files.sort(compareStrings);
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isNonNegativeNumber(value) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * @param {unknown} usage
 * @returns {boolean}
 */
function isBadUsage(usage) {
	return (
		!isRecord(usage) ||
		!isNonNegativeNumber(usage["input"]) ||
		!isNonNegativeNumber(usage["output"]) ||
		!isNonNegativeNumber(usage["totalTokens"]) ||
		!isNonNegativeNumber(usage["cacheRead"]) ||
		!isNonNegativeNumber(usage["cacheWrite"])
	);
}

/**
 * @param {string} file
 * @returns {ParsedJsonlFile}
 */
function parseJsonlFile(file) {
	const lines = readFileSync(file, "utf8")
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	/** @type {unknown[]} */
	const records = [];
	let parseErrorCount = 0;
	for (const line of lines) {
		try {
			records.push(JSON.parse(line));
		} catch {
			parseErrorCount += 1;
		}
	}
	return { lineCount: lines.length, records, parseErrorCount };
}

/**
 * @param {unknown} message
 * @returns {string}
 */
function getMessageText(message) {
	if (!isRecord(message)) {
		return "";
	}
	/** @type {string[]} */
	const parts = [];
	if (typeof message["errorMessage"] === "string") {
		parts.push(message["errorMessage"]);
	}
	if (Array.isArray(message["content"])) {
		for (const block of message["content"]) {
			if (isRecord(block) && block["type"] === "text" && typeof block["text"] === "string") {
				parts.push(block["text"]);
			}
		}
	}
	return parts.join("\n");
}

/**
 * @param {Record<string, unknown>} message
 * @param {string} needle
 * @returns {boolean}
 */
function isReplayErrorMessage(message, needle) {
	const text = getMessageText(message);
	if (!text.includes(needle)) {
		return false;
	}
	if (message["role"] === "toolResult" && message["isError"] === true) {
		return true;
	}
	if (
		message["role"] === "assistant" &&
		(message["stopReason"] === "error" || typeof message["errorMessage"] === "string")
	) {
		return true;
	}
	return false;
}

/**
 * @param {readonly unknown[]} records
 * @returns {ReplayErrorHit[]}
 */
function scanReplayErrors(records) {
	/** @type {ReplayErrorHit[]} */
	const hits = [];
	for (const [index, record] of records.entries()) {
		const message = isRecord(record) && record["type"] === "message" ? record["message"] : undefined;
		if (!isRecord(message)) {
			continue;
		}
		for (const needle of REPLAY_TOOL_NOT_FOUND) {
			if (isReplayErrorMessage(message, needle)) {
				hits.push({ line: index + 1, needle });
			}
		}
	}
	return hits;
}

/**
 * @param {string} smokeDir
 * @param {readonly string[]} files
 * @returns {number}
 */
function runReplayErrorsOnly(smokeDir, files) {
	let failures = 0;
	for (const file of files) {
		const { records } = parseJsonlFile(file);
		const hits = scanReplayErrors(records);
		if (hits.length > 0) {
			failures += 1;
		}
		console.log(
			JSON.stringify({
				file: relative(smokeDir, file),
				replayErrorCount: hits.length,
				replayErrors: hits.slice(0, 5),
			}),
		);
	}
	return failures;
}

/**
 * @param {string} smokeDir
 * @param {string} file
 * @param {boolean} replayErrors
 * @returns {{ summary: Record<string, unknown>; failed: boolean }}
 */
function inspectFile(smokeDir, file, replayErrors) {
	try {
		const { lineCount, records, parseErrorCount } = parseJsonlFile(file);
		/** @type {unknown[]} */
		const messages = [];
		for (const record of records) {
			if (!isRecord(record)) {
				throw new TypeError(`Expected JSONL record to be an object, got ${record === null ? "null" : typeof record}`);
			}
			if (record["type"] === "message") {
				messages.push(record["message"]);
			}
		}
		const assistants = messages.filter((message) => isRecord(message) && message["role"] === "assistant");
		const usages = assistants.map((message) => (isRecord(message) ? message["usage"] : undefined));
		const usage = usages.filter((entry) => entry !== undefined && entry !== null);
		const badUsage = usages.filter(isBadUsage);
		const replayHits = replayErrors ? scanReplayErrors(records) : [];
		const failed =
			lineCount === 0 ||
			parseErrorCount > 0 ||
			assistants.length === 0 ||
			usage.length !== assistants.length ||
			badUsage.length > 0 ||
			replayHits.length > 0;
		return {
			failed,
			summary: {
				file: relative(smokeDir, file),
				lineCount,
				parseErrorCount,
				messageCount: messages.length,
				assistantCount: assistants.length,
				usageCount: usage.length,
				badUsageCount: badUsage.length,
				replayErrorCount: replayHits.length,
			},
		};
	} catch (error) {
		return {
			failed: true,
			summary: {
				file: relative(smokeDir, file),
				readError: error instanceof Error ? error.message : String(error),
			},
		};
	}
}

/**
 * @param {readonly string[]} args
 * @returns {{ replayErrorsOnly: boolean; replayErrors: boolean; smokeDir: string }}
 */
function parseCliOptions(args) {
	const replayErrorsOnly = args.includes("--replay-errors-only");
	const replayErrors = replayErrorsOnly || args.includes("--replay-errors");
	const positional = args.filter((arg) => !arg.startsWith("-"));
	if (positional.length > 1) {
		fail("too many arguments; pass only the smoke directory");
	}
	const smokeDir = positional[0] ?? process.env["SMOKE_DIR"];
	if (smokeDir === undefined || smokeDir === "") {
		fail("missing smoke directory; pass a path or set SMOKE_DIR");
	}
	return { replayErrorsOnly, replayErrors, smokeDir };
}

/**
 * @returns {void}
 */
function main() {
	const args = process.argv.slice(2);
	if (args.includes("-h") || args.includes("--help")) {
		printHelp();
		return;
	}

	const { replayErrorsOnly, replayErrors, smokeDir } = parseCliOptions(args);

	/** @type {string[]} */
	let files;
	try {
		files = collectJsonlFiles(smokeDir);
	} catch (error) {
		fail(error instanceof Error ? error.message : String(error));
	}

	if (files.length === 0) {
		console.error(`validate-smoke-jsonl: no JSONL files under ${smokeDir}`);
		process.exit(2);
	}

	if (replayErrorsOnly) {
		const failures = runReplayErrorsOnly(smokeDir, files);
		process.exit(failures === 0 ? 0 : 1);
	}

	let failures = 0;
	for (const file of files) {
		const result = inspectFile(smokeDir, file, replayErrors);
		if (result.failed) {
			failures += 1;
		}
		console.log(JSON.stringify(result.summary));
	}

	process.exit(failures === 0 ? 0 : 1);
}

main();
