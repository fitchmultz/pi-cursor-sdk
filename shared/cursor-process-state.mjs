/**
 * Share reload-safe state across Pi's separate extension module graphs.
 * @template T
 * @param {string} key
 * @param {() => T} init
 * @param {(value: unknown) => value is T} isValid
 * @returns {T}
 */
export function processState(key, init, isValid) {
	const symbol = Symbol.for(key);
	/** @type {unknown} */
	const existing = Reflect.get(globalThis, symbol);
	if (isValid(existing)) {
		return existing;
	}
	const created = init();
	Reflect.set(globalThis, symbol, created);
	return created;
}
