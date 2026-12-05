import process from "node:process";

/**
 * Resolve or initialize reload-safe process-wide state on `globalThis` under `Symbol.for(key)`.
 * When `mirrorProcess` is enabled (for `pi-cursor-sdk:output-filter:v1`, which released copies
 * stored on `process`), adopts an existing `process[symbol]` record onto `globalThis` and mirrors
 * initialized state back onto `process` so mixed module evaluations share one record.
 */
export function processState(key, init, options) {
	const symbol = Symbol.for(key);
	const matches = typeof options === "function" ? options : options?.matches;
	const mirrorProcess = typeof options === "object" && options !== null && options.mirrorProcess === true;
	const existing = globalThis[symbol] ?? (mirrorProcess ? process[symbol] : undefined);
	if (existing !== undefined && (!matches || matches(existing))) {
		globalThis[symbol] = existing;
		if (mirrorProcess) process[symbol] = existing;
		return existing;
	}
	const created = init();
	globalThis[symbol] = created;
	if (mirrorProcess) process[symbol] = created;
	return created;
}
