import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import { installedCursorEntryPathBinding, requireFunction, requireRecord } from "./cursor-sdk-installed-modules.js";

export type InstalledCursorParserResult = { available: true; module: unknown } | { available: false; reason: string };

function isParserLoadResult(value: unknown): value is InstalledCursorParserResult {
	if (value === null || typeof value !== "object" || !("available" in value)) {
		return false;
	}
	if (value.available === true) {
		return "module" in value;
	}
	return value.available === false && "reason" in value && typeof value.reason === "string";
}

/**
 * Exercise the installed SDK's private vendor loader, not a reimplementation of its lookup.
 * `sdkModulePath` is the file path the loader sees as its own module; the default is the real entry.
 */
export function loadInstalledCursorParsers(sdkEntry: string, sdkModulePath = sdkEntry): InstalledCursorParserResult[] {
	const require = createRequire(sdkEntry);
	const source = readFileSync(join(dirname(sdkEntry), "index.js"), "utf8");
	const vendorName = "./src/agent/native/vendored-tree-sitter.ts";
	const end = source.indexOf(',"./src/agent/run-interaction-accumulator.ts"(');
	const start = source.indexOf(`"${vendorName}"(`);
	if (start < 0 || end <= start) {
		throw new Error("Installed SDK vendor loader contract changed");
	}
	const factories = requireRecord(
		runInNewContext(`({${source.slice(start, end)}})`, {
			process,
			[installedCursorEntryPathBinding(source)]: sdkModulePath,
		}),
	);
	const cache = new Map<string, Record<string, unknown>>();
	const webpackRequire = Object.assign(
		(name: string): unknown => {
			if (name.startsWith("node:")) {
				return require(name);
			}
			const cached = cache.get(name);
			if (cached !== undefined) {
				return cached;
			}
			const exports: Record<string, unknown> = {};
			cache.set(name, exports);
			requireFunction(factories[name])({}, exports, webpackRequire);
			return exports;
		},
		{
			r: () => {},
			d: (target: object, getters: Record<string, () => unknown>) => {
				for (const [key, get] of Object.entries(getters)) {
					Object.defineProperty(target, key, { get });
				}
			},
		},
	);
	const vendor = requireRecord(webpackRequire(vendorName));
	const loadVendoredTreeSitterModule = requireFunction(vendor["loadVendoredTreeSitterModule"]);
	return ["tree-sitter", "tree-sitter-bash"].map((packageName) => {
		const loaded = loadVendoredTreeSitterModule({ packageName, nativeRequire: require });
		if (!isParserLoadResult(loaded)) {
			throw new Error(`Installed SDK vendor loader returned invalid result for ${packageName}`);
		}
		return loaded;
	});
}
