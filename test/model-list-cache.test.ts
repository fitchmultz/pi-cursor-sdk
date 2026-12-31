import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ModelListItem } from "@cursor/sdk";
import {
	clearModelListCache,
	fingerprintApiKey,
	loadAnyCachedModelCatalog,
	loadFreshCachedModels,
	saveModelListCache,
} from "../src/model-list-cache.js";

const MODELS: ModelListItem[] = [
	{
		id: "composer-2",
		displayName: "Composer 2",
		variants: [{ params: [], displayName: "Composer 2", isDefault: true }],
	},
];
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

describe("model-list-cache", () => {
	let tmpAgentDir: string;
	let cachePath: string;
	const fp = fingerprintApiKey("test-key");

	beforeEach(() => {
		vi.stubEnv("PI_CURSOR_SDK_DISABLE_MODEL_CACHE", undefined);
		vi.stubEnv("PI_CURSOR_SDK_MODEL_CACHE_TTL_MS", undefined);
		tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-model-cache-"));
		vi.stubEnv("PI_CODING_AGENT_DIR", tmpAgentDir);
		cachePath = join(tmpAgentDir, "cursor-sdk-model-list.json");
	});

	afterEach(() => {
		vi.useRealTimers();
		rmSync(tmpAgentDir, { recursive: true, force: true });
		vi.unstubAllEnvs();
	});

	it("removes only a valid owned catalog and leaves invalid files untouched", () => {
		saveModelListCache(fp, MODELS);
		clearModelListCache();
		expect(loadFreshCachedModels(fp)).toBeUndefined();
		writeFileSync(cachePath, "corrupt");
		clearModelListCache();
		expect(readFileSync(cachePath, "utf8")).toBe("corrupt");
	});

	it("writes a matching catalog with 0600 permissions and no API key", () => {
		expect(saveModelListCache(fp, MODELS)).toBe(true);
		expect(loadFreshCachedModels(fp)).toEqual(MODELS);
		expect(statSync(cachePath).mode & 0o777).toBe(0o600);
		const raw = readFileSync(cachePath, "utf-8");
		expect(raw).not.toContain("test-key");
		const parsed: unknown = JSON.parse(raw);
		expect(parsed).toMatchObject({ keyFingerprint: fp });
	});

	it("replaces an existing loose catalog with a private file", () => {
		writeFileSync(cachePath, "{}", { mode: 0o644 });

		expect(saveModelListCache(fp, MODELS)).toBe(true);

		expect(statSync(cachePath).mode & 0o777).toBe(0o600);
	});

	it("keeps the historic digest unless the billing team is explicit", () => {
		expect(fp).toBe("62af8704764faf8e");
		expect(fingerprintApiKey("test-key", 1)).not.toBe(fp);
		expect(fingerprintApiKey("test-key", 1)).not.toBe(fingerprintApiKey("test-key", 2));
	});

	it("misses when the key fingerprint differs", () => {
		saveModelListCache(fp, MODELS);
		expect(loadFreshCachedModels(fingerprintApiKey("other-key"))).toBeUndefined();
	});

	it("ignores a corrupt cache file", () => {
		writeFileSync(cachePath, "{ not json");
		expect(loadFreshCachedModels(fp)).toBeUndefined();
		expect(loadAnyCachedModelCatalog(fp)).toBeUndefined();
	});

	it("does not treat a directory at the cache path as a cache miss", () => {
		mkdirSync(cachePath);
		expect(() => loadFreshCachedModels(fp)).toThrow(expect.objectContaining({ code: "EISDIR" }));
	});

	it.each([
		["non-finite", "1e309"],
		["negative", "-1"],
		["finite Date-invalid", "1e100"],
		["far-future", "4102444800000"],
	])("ignores cache files with %s timestamps", (_label, fetchedAt) => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
		writeFileSync(
			cachePath,
			`{"version":1,"fetchedAt":${fetchedAt},"keyFingerprint":${JSON.stringify(fp)},"models":${JSON.stringify(MODELS)}}`,
		);

		expect(loadFreshCachedModels(fp)).toBeUndefined();
		expect(loadAnyCachedModelCatalog(fp)).toBeUndefined();
	});

	it.each([
		["missing displayName", { id: "missing-display-name" }],
		["parameter without values", { id: "raw-id", displayName: "Raw", parameters: [{ id: "context" }] }],
		[
			"parameter value without string value",
			{ id: "raw-id", displayName: "Raw", parameters: [{ id: "context", values: [{ displayName: "1M" }] }] },
		],
		[
			"variant param without string id/value",
			{
				id: "raw-id",
				displayName: "Raw",
				variants: [{ params: [{ id: "context" }], displayName: "Raw", isDefault: true }],
			},
		],
	])("ignores cache files with invalid model shapes: %s", (_label, model) => {
		writeFileSync(
			cachePath,
			JSON.stringify({
				version: 1,
				fetchedAt: Date.now(),
				keyFingerprint: fp,
				models: [model],
			}),
		);

		expect(loadFreshCachedModels(fp)).toBeUndefined();
		expect(loadAnyCachedModelCatalog(fp)).toBeUndefined();
	});

	it.each(["1", "true", "on", "yes", "enabled"])("disables persisted reads and writes with env flag %s", (value) => {
		vi.stubEnv("PI_CURSOR_SDK_DISABLE_MODEL_CACHE", value);
		expect(saveModelListCache(fp, MODELS)).toBe(false);
		expect(existsSync(cachePath)).toBe(false);
		vi.stubEnv("PI_CURSOR_SDK_DISABLE_MODEL_CACHE", undefined);
		expect(saveModelListCache(fp, MODELS)).toBe(true);
		const bytes = readFileSync(cachePath);
		vi.stubEnv("PI_CURSOR_SDK_DISABLE_MODEL_CACHE", value);
		expect(loadFreshCachedModels(fp)).toBeUndefined();
		expect(loadAnyCachedModelCatalog(fp)).toBeUndefined();
		expect(saveModelListCache(fp, [{ id: "replacement", displayName: "Replacement" }])).toBe(false);
		expect(readFileSync(cachePath)).toEqual(bytes);
	});

	it("honors a custom TTL from the environment", () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.stubEnv("PI_CURSOR_SDK_MODEL_CACHE_TTL_MS", "1000");
		saveModelListCache(fp, MODELS);
		const savedAt = Date.now();
		vi.setSystemTime(savedAt + 1000);
		expect(loadFreshCachedModels(fp)).toEqual(MODELS);
		vi.setSystemTime(savedAt + 1001);
		expect(loadFreshCachedModels(fp)).toBeUndefined();
		expect(loadAnyCachedModelCatalog(fp)?.models).toEqual(MODELS);
	});

	it.each([undefined, "not-a-number", "-1"])("uses the default TTL when env is unset or invalid: %s", (value) => {
		vi.useFakeTimers({ toFake: ["Date"] });
		if (value !== undefined) {
			vi.stubEnv("PI_CURSOR_SDK_MODEL_CACHE_TTL_MS", value);
		}
		saveModelListCache(fp, MODELS);
		const savedAt = Date.now();
		vi.setSystemTime(savedAt + DEFAULT_TTL_MS);
		expect(loadFreshCachedModels(fp)).toEqual(MODELS);
		vi.setSystemTime(savedAt + DEFAULT_TTL_MS + 1);
		expect(loadFreshCachedModels(fp)).toBeUndefined();
		expect(loadAnyCachedModelCatalog(fp)?.models).toEqual(MODELS);
	});
});
