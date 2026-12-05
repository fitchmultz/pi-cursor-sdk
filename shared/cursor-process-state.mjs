import process from "node:process";

/**
 * Resolve or initialize reload-safe process-wide state on `globalThis` under `Symbol.for(key)`.
 * When `mirrorProcess` is enabled (for `pi-cursor-sdk:output-filter:v1`, which released copies
 * stored on `process`), adopts an existing `process[symbol]` record onto `globalThis` and mirrors
 * initialized state back onto `process` so mixed module evaluations share one record.
 */
export function processState(key, init, options) {
	const symbol = Symbol.for(key);
	const mirrorProcess = options?.mirrorProcess === true;
	const existing = globalThis[symbol] ?? (mirrorProcess ? process[symbol] : undefined);
	const value = existing ?? init();
	globalThis[symbol] = value;
	if (mirrorProcess) process[symbol] = value;
	return value;
}
