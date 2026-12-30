#!/usr/bin/env node
/** @import { ModelListItem } from "@cursor/sdk" */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Cursor } from "@cursor/sdk";
import { defaultApiKeyFromEnv, parseArgv } from "./lib/cursor-cli-args.mjs";
import { scrubSensitiveText } from "../shared/cursor-sensitive-text.mjs";
import { createScriptFail } from "./lib/cursor-script-fail.mjs";
import { CATALOG_STALE_EXIT_CODE } from "./lib/cursor-catalog-status.mjs";
import { normalizeCursorContextWindowEntries } from "../shared/cursor-model-selection-identities.mjs";

const FALLBACK_MODELS_PATH = "src/cursor-fallback-models.generated.ts";
const CONTEXT_WINDOWS_PATH = "src/bundled-context-windows.ts";
const DEFAULT_CONTEXT_WINDOW = 200000;

/**
 * @typedef {{
 *   check: boolean;
 *   write: boolean;
 *   apiKey?: string | undefined;
 *   contextWindowsPath?: string | undefined;
 *   fallbackContextWindow: number;
 * }} RefreshArgsDefaults
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function printHelp() {
	console.log(`Refresh reviewable Cursor model fallback snapshots.

Usage:
  npm run check:cursor-snapshots
  npm run refresh:cursor-snapshots -- --write [options]
  node scripts/refresh-cursor-model-snapshots.mjs [options]

Options:
  --check                       Fetch the live catalog and byte-compare
                                ${FALLBACK_MODELS_PATH} without writing.
  --write                       Write ${FALLBACK_MODELS_PATH}. Also write
                                ${CONTEXT_WINDOWS_PATH} when --context-windows is supplied.
                                Without --write, print a summary only.
  --api-key <key>               Cursor API key. Prefer CURSOR_API_KEY to avoid shell history.
  --context-windows <file>      Optional JSON file with {"contextWindows": {"model": 123}}
                                or a plain {"model": 123} map, usually copied from
                                ~/.pi/agent/cursor-sdk-context-windows.json after live runs.
  --fallback-context-window <n> Context window to use for newly seen models that lack
                                a catalog context parameter and no checkpoint override.
                                Default: ${DEFAULT_CONTEXT_WINDOW}.
  -h, --help                    Show this help.

Exit codes:
  0 success
  1 invalid arguments, missing auth, or Cursor SDK failure
  2 fallback catalog is stale (--check only)

Notes:
  - This script prints model IDs/counts only; it never prints API keys.
  - Cursor.models.list() is the source of truth for fallback catalog metadata.
  - Checkpoint-derived context windows are optional input because collecting them
    requires successful local SDK runs; this script does not start agents.
  - Context-window keys are recorded model IDs. Refresh normalization drops IDs
    absent from the current catalog. Redundant :fast/:slow aliases that send the
    default parameters collapse to one key.`);
}

const scriptFail = createScriptFail("refresh-cursor-snapshots");

/**
 * @param {string} message
 * @param {string | string[]} [secrets]
 * @returns {never}
 */
function fail(message, secrets) {
	return scriptFail(message, secrets);
}

/**
 * @param {string} value
 * @param {string} label
 * @returns {number}
 */
function parsePositiveInteger(value, label) {
	const parsed = Number(value);
	if (!Number.isInteger(parsed) || parsed <= 0) {
		fail(`${label} must be a positive integer`);
	}
	return parsed;
}

/**
 * @param {readonly string[]} argv
 * @returns {{
 *   check: boolean;
 *   write: boolean;
 *   apiKey: string;
 *   contextWindowsPath?: string | undefined;
 *   fallbackContextWindow: number;
 * }}
 */
function parseRefreshArgs(argv) {
	if (argv.includes("-h") || argv.includes("--help")) {
		printHelp();
		process.exit(0);
	}
	const check = argv.includes("--check");
	const write = argv.includes("--write");
	if (check && write) {
		fail("--check and --write cannot be used together");
	}
	const filteredArgv = argv.filter((arg) => arg !== "--check" && arg !== "--write");
	/** @type {RefreshArgsDefaults} */
	const defaults = {
		check,
		write,
		fallbackContextWindow: DEFAULT_CONTEXT_WINDOW,
	};
	const envApiKey = defaultApiKeyFromEnv();
	if (envApiKey !== undefined) {
		defaults.apiKey = envApiKey;
	}
	const args = parseArgv(filteredArgv, {
		defaults,
		flags: {
			apiKey: { names: ["--api-key"], assign: (/** @type {string} */ value) => value.trim() },
			contextWindowsPath: { names: ["--context-windows"] },
			fallbackContextWindow: {
				names: ["--fallback-context-window"],
				assign: (/** @type {string} */ value) => parsePositiveInteger(value, "--fallback-context-window"),
			},
		},
		fail,
	});
	const apiKey = args.apiKey;
	if (apiKey === undefined || apiKey === "") {
		fail("missing Cursor API key; set CURSOR_API_KEY or pass --api-key");
	}
	return {
		check: args.check,
		write: args.write,
		apiKey,
		contextWindowsPath: args.contextWindowsPath,
		fallbackContextWindow: args.fallbackContextWindow,
	};
}

/**
 * @param {ModelListItem} item
 * @returns {ModelListItem}
 */
function sanitizeModelItem(item) {
	/** @type {ModelListItem} */
	const sanitized = {
		id: item.id,
		displayName: item.displayName,
	};
	if (item.description !== undefined) {
		sanitized.description = item.description;
	}
	if (Array.isArray(item.aliases)) {
		sanitized.aliases = [...item.aliases];
	}
	if (Array.isArray(item.parameters)) {
		sanitized.parameters = item.parameters.map((parameter) => {
			/** @type {NonNullable<ModelListItem["parameters"]>[number]} */
			const sanitizedParameter =
				parameter.displayName !== undefined
					? { id: parameter.id, displayName: parameter.displayName, values: [] }
					: { id: parameter.id, values: [] };
			if (Array.isArray(parameter.values)) {
				sanitizedParameter.values = parameter.values.map((value) => {
					/** @type {NonNullable<ModelListItem["parameters"]>[number]["values"][number]} */
					const sanitizedValue = { value: value.value };
					if (value.displayName !== undefined) {
						sanitizedValue.displayName = value.displayName;
					}
					return sanitizedValue;
				});
			}
			return sanitizedParameter;
		});
	}
	if (Array.isArray(item.variants)) {
		sanitized.variants = item.variants.map((variant) => {
			/** @type {NonNullable<ModelListItem["variants"]>[number]} */
			const sanitizedVariant = {
				params: Array.isArray(variant.params)
					? variant.params.map((param) => ({ id: param.id, value: param.value }))
					: [],
				displayName: variant.displayName,
			};
			if (variant.description !== undefined) {
				sanitizedVariant.description = variant.description;
			}
			if (variant.isDefault !== undefined) {
				sanitizedVariant.isDefault = variant.isDefault;
			}
			return sanitizedVariant;
		});
	}
	return sanitized;
}

/**
 * @param {readonly ModelListItem[]} models
 * @returns {string}
 */
function stableStringifyModels(models) {
	return `[\n${models.map((model) => `\t${JSON.stringify(model)}`).join(",\n")}\n]`;
}

/**
 * @param {readonly ModelListItem[]} models
 * @param {string} sdkVersion
 * @returns {string}
 */
function formatFallbackModels(models, sdkVersion) {
	return `import type { ModelListItem } from "@cursor/sdk";\n\n// Generated with @cursor/sdk@${sdkVersion} from ${models.length} Cursor models.\n// Refresh with: npm run refresh:cursor-snapshots -- --write\n// Do not add secrets; this file stores public model metadata only.\nexport const FALLBACK_MODEL_ITEMS = ${stableStringifyModels(models)} satisfies ModelListItem[];\n`;
}

/**
 * @returns {Map<string, number>}
 */
function parseExistingContextWindows() {
	if (!existsSync(CONTEXT_WINDOWS_PATH)) {
		return new Map();
	}
	const source = readFileSync(CONTEXT_WINDOWS_PATH, "utf8");
	/** @type {Map<string, number>} */
	const entries = new Map();
	const entryPattern = /(?:"([^"]+)"|([A-Za-z_$][\w$]*)):\s*(\d+)/g;
	for (const match of source.matchAll(entryPattern)) {
		const key = match[1] ?? match[2];
		const valueText = match[3];
		if (key !== undefined && valueText !== undefined) {
			entries.set(key, Number(valueText));
		}
	}
	return entries;
}

/**
 * @param {string | undefined} path
 * @returns {Map<string, number>}
 */
function parseContextWindowsFile(path) {
	if (path === undefined || path === "") {
		return new Map();
	}
	/** @type {unknown} */
	let parsed;
	try {
		parsed = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		fail(`could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!isRecord(parsed)) {
		fail(`could not read ${path}: expected a JSON object`);
	}
	const source = isRecord(parsed["contextWindows"]) ? parsed["contextWindows"] : parsed;
	/** @type {Map<string, number>} */
	const windows = new Map();
	for (const [modelId, contextWindow] of Object.entries(source)) {
		if (typeof contextWindow === "number" && Number.isInteger(contextWindow) && contextWindow > 0) {
			windows.set(modelId, contextWindow);
		}
	}
	return windows;
}

/**
 * @param {ModelListItem} model
 * @returns {boolean}
 */
function hasContextParameter(model) {
	return (model.parameters ?? []).some((parameter) => parameter.id === "context");
}

/**
 * @param {readonly ModelListItem[]} models
 * @param {ReadonlyMap<string, number>} checkpointWindows
 * @param {number} fallbackContextWindow
 * @returns {string}
 */
function formatContextWindows(models, checkpointWindows, fallbackContextWindow) {
	const merged = normalizeCursorContextWindowEntries(
		models,
		parseExistingContextWindows(),
		"existing bundled context windows",
	);
	for (const [modelId, contextWindow] of normalizeCursorContextWindowEntries(
		models,
		checkpointWindows,
		"checkpoint context windows",
	)) {
		merged.set(modelId, contextWindow);
	}
	for (const model of models) {
		if (!hasContextParameter(model) && !merged.has(model.id)) {
			merged.set(model.id, fallbackContextWindow);
		}
	}
	if (!merged.has("default")) {
		merged.set("default", fallbackContextWindow);
	}

	const date = new Date().toISOString().slice(0, 10);
	const sorted = [...merged.entries()].sort(([a], [b]) => {
		if (a === "default") {
			return -1;
		}
		if (b === "default") {
			return 1;
		}
		return a.localeCompare(b);
	});
	const lines = sorted.map(([modelId, contextWindow]) => {
		const key = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(modelId) ? modelId : JSON.stringify(modelId);
		return `\t${key}: ${contextWindow},`;
	});
	return `// Generated from Cursor SDK checkpoint tokenDetails.maxTokens on ${date}.\n// Refresh with: npm run refresh:cursor-snapshots -- --write --context-windows ~/.pi/agent/cursor-sdk-context-windows.json\n// Keys are recorded model IDs. Current-catalog normalization drops IDs absent\n// from that catalog. Equivalent default :fast/:slow selections collapse to one\n// key; stale and ambiguous aliases are omitted. Values are observed or\n// conservative default/non-Max-mode limits and may override a catalog context\n// label when the completed SDK checkpoint reports a different effective limit.\nexport const BUNDLED_CONTEXT_WINDOWS = {\n${lines.join("\n")}\n} as const satisfies Record<string, number>;\n`;
}

/**
 * @returns {string}
 */
function readSdkVersion() {
	/** @type {unknown} */
	const parsed = JSON.parse(readFileSync(new URL("../node_modules/@cursor/sdk/package.json", import.meta.url), "utf8"));
	return isRecord(parsed) && typeof parsed["version"] === "string" ? parsed["version"] : "unknown";
}

const args = parseRefreshArgs(process.argv.slice(2));
const sdkVersion = readSdkVersion();
/** @type {ModelListItem[]} */
let rawModels;
try {
	rawModels = await Cursor.models.list({ apiKey: args.apiKey });
} catch (error) {
	const rawMessage = error instanceof Error ? error.message : String(error);
	fail(`Cursor.models.list() failed: ${scrubSensitiveText(rawMessage, args.apiKey)}`);
}
if (rawModels.length === 0) {
	fail("Cursor.models.list() returned no models");
}

const models = rawModels.map(sanitizeModelItem).sort((a, b) => a.id.localeCompare(b.id));
const checkpointWindows = parseContextWindowsFile(args.contextWindowsPath);
const fallbackSource = formatFallbackModels(models, sdkVersion);
/** @type {string | undefined} */
let contextWindowSource;
try {
	contextWindowSource =
		args.contextWindowsPath !== undefined && args.contextWindowsPath !== ""
			? formatContextWindows(models, checkpointWindows, args.fallbackContextWindow)
			: undefined;
} catch (error) {
	fail(error instanceof Error ? error.message : String(error));
}
const existingContextWindowCount = parseExistingContextWindows().size;

console.log(`Fetched ${models.length} Cursor models with @cursor/sdk@${sdkVersion}.`);
console.log(
	`Context windows: ${checkpointWindows.size} checkpoint input(s), ${existingContextWindowCount} existing bundled entr${existingContextWindowCount === 1 ? "y" : "ies"}.`,
);
console.log(
	`First models: ${models
		.slice(0, 8)
		.map((model) => model.id)
		.join(", ")}${models.length > 8 ? ", ..." : ""}`,
);

if (args.check) {
	if (!existsSync(FALLBACK_MODELS_PATH) || !readFileSync(FALLBACK_MODELS_PATH).equals(Buffer.from(fallbackSource))) {
		console.error(
			`refresh-cursor-snapshots: ${FALLBACK_MODELS_PATH} is stale; refresh it with: npm run refresh:cursor-snapshots -- --write`,
		);
		process.exit(CATALOG_STALE_EXIT_CODE);
	}
	console.log(`${FALLBACK_MODELS_PATH} is current (${models.length} models, @cursor/sdk@${sdkVersion}).`);
} else if (args.write) {
	writeFileSync(FALLBACK_MODELS_PATH, fallbackSource);
	console.log(`Wrote ${FALLBACK_MODELS_PATH}`);
	if (contextWindowSource !== undefined) {
		writeFileSync(CONTEXT_WINDOWS_PATH, contextWindowSource);
		console.log(`Wrote ${CONTEXT_WINDOWS_PATH}`);
	} else {
		console.log(
			`Skipped ${CONTEXT_WINDOWS_PATH}; pass --context-windows to refresh checkpoint-derived context windows.`,
		);
	}
} else {
	console.log("Dry run only. Re-run with --write to update snapshots.");
}
