/** Share reload-safe state across Pi's separate extension module graphs. */
export function processState(key, init) {
	return (globalThis[Symbol.for(key)] ??= init());
}
