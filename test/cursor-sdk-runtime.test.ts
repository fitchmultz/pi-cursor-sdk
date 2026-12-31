import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { loadInstalledCursorParsers } from "./helpers/cursor-native-parser.js";
import { requireRecord } from "./helpers/cursor-sdk-installed-modules.js";

const require = createRequire(import.meta.url);
const sdkEntry = join(dirname(require.resolve("@cursor/sdk")), "..", "esm", "index.js");
const argv = [...process.argv];
afterEach(() => {
	vi.unstubAllEnvs();
	vi.resetModules();
	process.argv = [...argv];
});

it("initializes real native Bash parsing before SDK import when Pi lives outside the extension tree", async () => {
	vi.stubEnv("CURSOR_TREE_SITTER_VENDOR_DIR", undefined);
	// Neither the launcher nor the Node executable can reach this extension's node_modules.
	process.argv[1] = join(dirname(process.execPath), "pi-sibling", "cli.js");
	// The installed SDK also searches from its own module directory, so the real entry finds the parsers unaided.
	expect(loadInstalledCursorParsers(sdkEntry).map((parser) => parser.available)).toEqual([true, true]);
	// An SDK module path that cannot reach node_modules leaves only the extension's vendor env.
	const unreachableSdkModule = join(dirname(process.execPath), "sdk-sibling", "index.js");
	expect(loadInstalledCursorParsers(sdkEntry, unreachableSdkModule)[0]?.available).toBe(false);
	// Re-import so vendor-env side effects run before the static @cursor/sdk import (#228).
	vi.resetModules();
	const { loadCursorSdk } = await import("../src/cursor-sdk-runtime.js");
	await loadCursorSdk();
	const [parserModule, bashModule] = loadInstalledCursorParsers(sdkEntry, unreachableSdkModule);
	expect(parserModule?.available).toBe(true);
	expect(bashModule?.available).toBe(true);
	if (parserModule?.available !== true || bashModule?.available !== true || typeof parserModule.module !== "function") {
		throw new Error("Expected loaded native parser constructor and bash language module");
	}
	const parser = requireRecord(Reflect.construct(parserModule.module, []));
	if (typeof parser["setLanguage"] !== "function" || typeof parser["parse"] !== "function") {
		throw new Error("Expected setLanguage and parse methods on native parser");
	}
	Reflect.apply(parser["setLanguage"], parser, [bashModule.module]);
	const tree = requireRecord(Reflect.apply(parser["parse"], parser, ["printf '%s\\n' hello | cat > output.txt"]));
	const rootNode = requireRecord(tree["rootNode"]);
	expect(rootNode["type"]).toBe("program");
	expect(rootNode["hasError"]).toBe(false);
	const sexpMethod: unknown = Reflect.get(rootNode, "toString");
	if (typeof sexpMethod !== "function") {
		throw new Error("Expected toString method on tree-sitter rootNode");
	}
	expect(Reflect.apply(sexpMethod, rootNode, [])).toContain("pipeline");
});

it.each(["/explicit/vendor", ""])("preserves the explicit vendor override %j", async (override) => {
	vi.stubEnv("CURSOR_TREE_SITTER_VENDOR_DIR", override);
	vi.resetModules();
	const { loadCursorSdk } = await import("../src/cursor-sdk-runtime.js");
	await loadCursorSdk();
	expect(process.env["CURSOR_TREE_SITTER_VENDOR_DIR"]).toBe(override);
});
