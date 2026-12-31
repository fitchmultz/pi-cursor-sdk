import { accessSync, chmodSync, constants, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureCursorRipgrepPath, resolveBundledCursorRipgrepPath } from "../src/cursor-ripgrep-path.js";
import { readInstalledPackageDistText } from "./helpers/installed-package.js";

const platformPackage = `@cursor/sdk-${process.platform}-${process.arch}`;
const rgBinaryName = process.platform === "win32" ? "rg.exe" : "rg";
const tempDirs: string[] = [];

afterEach(() => {
	vi.unstubAllEnvs();
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("Cursor ripgrep path", () => {
	it("resolves the executable from the installed Cursor SDK platform package and env contract", () => {
		const ripgrepPath = resolveBundledCursorRipgrepPath();

		if (ripgrepPath === undefined || ripgrepPath.length === 0) {
			throw new Error("Expected the installed Cursor SDK platform package to include ripgrep");
		}
		expect(ripgrepPath.replaceAll("\\", "/")).toContain(platformPackage);
		expect(() => accessSync(ripgrepPath, constants.X_OK)).not.toThrow();
		expect(readInstalledPackageDistText("@cursor/sdk")).toContain("CURSOR_RIPGREP_PATH");
	});

	it("resolves a platform package nested under @cursor/sdk/node_modules", () => {
		const root = mkdtempSync(join(tmpdir(), "pi-cursor-ripgrep-nested-"));
		tempDirs.push(root);
		const consumerDir = join(root, "consumer");
		const consumerModule = join(consumerDir, "index.js");
		const sdkDir = join(consumerDir, "node_modules", "@cursor", "sdk");
		const nestedPlatformDir = join(sdkDir, "node_modules", "@cursor", `sdk-${process.platform}-${process.arch}`);
		const nestedBinDir = join(nestedPlatformDir, "bin");
		const nestedRg = join(nestedBinDir, rgBinaryName);

		mkdirSync(nestedBinDir, { recursive: true });
		writeFileSync(
			join(sdkDir, "package.json"),
			JSON.stringify({ name: "@cursor/sdk", version: "1.0.32", main: "index.js" }),
		);
		writeFileSync(join(sdkDir, "index.js"), "module.exports = {};\n");
		writeFileSync(
			join(nestedPlatformDir, "package.json"),
			JSON.stringify({ name: platformPackage, version: "1.0.32", bin: { rg: `bin/${rgBinaryName}` } }),
		);
		writeFileSync(nestedRg, "");
		if (process.platform !== "win32") {
			chmodSync(nestedRg, 0o755);
		}
		writeFileSync(consumerModule, "export {};\n");

		expect(resolveBundledCursorRipgrepPath(pathToFileURL(consumerModule))).toBe(realpathSync(nestedRg));
	});

	it("configures an empty or relative path without overriding an existing absolute value", () => {
		vi.stubEnv("CURSOR_RIPGREP_PATH", "");
		const bundledPath = ensureCursorRipgrepPath();
		expect(process.env["CURSOR_RIPGREP_PATH"]).toBe(bundledPath);

		vi.stubEnv("CURSOR_RIPGREP_PATH", rgBinaryName);
		expect(ensureCursorRipgrepPath()).toBe(bundledPath);
		expect(process.env["CURSOR_RIPGREP_PATH"]).toBe(bundledPath);

		const configuredPath = resolve("/custom", rgBinaryName);
		vi.stubEnv("CURSOR_RIPGREP_PATH", configuredPath);
		expect(ensureCursorRipgrepPath()).toBe(configuredPath);
		expect(process.env["CURSOR_RIPGREP_PATH"]).toBe(configuredPath);
	});
});
