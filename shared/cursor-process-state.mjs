/** Share reload-safe state across Pi's separate extension module graphs. */
export function processState(key, init) {
	const symbol = Symbol.for(key);
	if (globalThis[symbol] === undefined) {
		// oxlint-disable-next-line typescript/no-unsafe-assignment -- Untyped JS module stores caller-provided state value; typed by cursor-process-state.d.mts.
		globalThis[symbol] = init();
	}
	return globalThis[symbol];
}
