import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { BUNDLED_CONTEXT_WINDOWS } from "./bundled-context-windows.js";
import { replaceDurableFile } from "./cursor-durable-fs.js";
import { asRecord, isErrnoException } from "./cursor-record-utils.js";

const bundledContextWindows = new Map(Object.entries(BUNDLED_CONTEXT_WINDOWS));
const CONTEXT_WINDOW_CACHE_FILE = "cursor-sdk-context-windows.json";

interface ContextWindowCacheFile {
	contextWindows?: Record<string, number>;
}

function getCachePath(): string {
	return join(getAgentDir(), CONTEXT_WINDOW_CACHE_FILE);
}

function isPositiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function parseContextWindowCacheFile(value: unknown): ContextWindowCacheFile | undefined {
	const record = asRecord(value);
	if (!record) {
		return undefined;
	}
	const { contextWindows } = record;
	if (contextWindows === undefined) {
		return {};
	}
	const contextWindowRecord = asRecord(contextWindows);
	if (!contextWindowRecord) {
		return undefined;
	}
	return {
		contextWindows: Object.fromEntries(
			Object.entries(contextWindowRecord).filter((entry): entry is [string, number] => isPositiveInteger(entry[1])),
		),
	};
}

function loadUserContextWindowOverrides(): Map<string, number> {
	const path = getCachePath();
	let value: unknown;
	try {
		value = JSON.parse(readFileSync(path, "utf-8"));
	} catch (error) {
		if (error instanceof SyntaxError || isErrnoException(error, "ENOENT") || isErrnoException(error, "ENOTDIR")) {
			return new Map();
		}
		throw error;
	}
	const parsed = parseContextWindowCacheFile(value);
	return new Map(Object.entries(parsed?.contextWindows ?? {}));
}

export function loadContextWindowCache(): Map<string, number> {
	const cache = new Map<string, number>(bundledContextWindows);
	for (const [modelId, contextWindow] of loadUserContextWindowOverrides()) {
		cache.set(modelId, contextWindow);
	}
	return cache;
}

export function getCheckpointContextWindow(checkpoint: unknown): number | undefined {
	const tokenDetails = asRecord(checkpoint)?.["tokenDetails"];
	const maxTokens = asRecord(tokenDetails)?.["maxTokens"];
	return isPositiveInteger(maxTokens) ? maxTokens : undefined;
}

export function saveCachedContextWindow(modelId: string, contextWindow: number): void {
	if (!Number.isInteger(contextWindow) || contextWindow <= 0) {
		return;
	}
	const overrides = loadUserContextWindowOverrides();
	const bundledContextWindow = bundledContextWindows.get(modelId) ?? BUNDLED_CONTEXT_WINDOWS.default;
	if (bundledContextWindow === contextWindow) {
		if (!overrides.has(modelId)) {
			return;
		}
		overrides.delete(modelId);
	} else {
		if (overrides.get(modelId) === contextWindow) {
			return;
		}
		overrides.set(modelId, contextWindow);
	}
	const data: ContextWindowCacheFile = {
		contextWindows: Object.fromEntries([...overrides.entries()].sort(([a], [b]) => a.localeCompare(b))),
	};
	replaceDurableFile(getCachePath(), `${JSON.stringify(data, null, 2)}\n`, 0o600);
}

export const __testUtils = {
	getCachePath,
};
