import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelListItem } from "@cursor/sdk";
import { fingerprintApiKey } from "../src/model-list-cache.js";
import {
	buildCursorModelSelection,
	discoverModels,
	getCursorModelMetadata,
	invalidateCursorModelMetadataForCredential,
	type CursorModelCatalogProvenance,
	type CursorModelFallbackIssue,
} from "../src/model-discovery.js";

const { mockedList } = vi.hoisted(() => ({
	mockedList: vi.fn<() => Promise<ModelListItem[]>>(),
}));

vi.mock("@cursor/sdk", () => ({
	Cursor: { models: { list: mockedList } },
}));

describe("discoverModels model-list cache", () => {
	const originalEnv = process.env;
	const originalArgv = process.argv;
	let tmpAgentDir: string;

	const MODEL: ModelListItem = {
		id: "composer-2",
		displayName: "Composer 2",
		variants: [{ params: [], displayName: "Composer 2", isDefault: true }],
	};

	beforeEach(() => {
		process.env = { ...originalEnv };
		delete process.env["CURSOR_API_KEY"];
		delete process.env["PI_CURSOR_SDK_DISABLE_MODEL_CACHE"];
		delete process.env["PI_CURSOR_SDK_MODEL_CACHE_TTL_MS"];
		tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-discovery-cache-"));
		process.env["PI_CODING_AGENT_DIR"] = tmpAgentDir;
		process.argv = ["node", "vitest"];
	});

	afterEach(() => {
		rmSync(tmpAgentDir, { recursive: true, force: true });
		process.env = originalEnv;
		process.argv = originalArgv;
		vi.clearAllMocks();
	});

	it("isolates published metadata and cache hits across teams sharing one key", async () => {
		const id = "team-one-only";
		const apiKey = "test-key";
		mockedList.mockResolvedValueOnce([{ ...MODEL, id }]);
		await discoverModels({ apiKey, teamId: 1 });
		expect(mockedList.mock.calls).toStrictEqual([[{ apiKey, teamId: 1 }]]);
		expect(getCursorModelMetadata(id)).toBeDefined();
		invalidateCursorModelMetadataForCredential(fingerprintApiKey(apiKey, 2), 2);
		expect(getCursorModelMetadata(id)).toBeUndefined();
		await discoverModels({ apiKey, teamId: 1, allowNetwork: false });
		expect(getCursorModelMetadata(id)).toBeDefined();
		await discoverModels({ apiKey, teamId: 2, allowNetwork: false });
		expect(getCursorModelMetadata(id)).toBeUndefined();
		expect(mockedList).toHaveBeenCalledOnce();
	});

	it("preserves variant-only default params without exposing them as known controls", async () => {
		process.env["CURSOR_API_KEY"] = "test-key-123";
		mockedList.mockResolvedValueOnce([
			{
				id: "claude-opus-4-8",
				displayName: "Opus 4.8",
				parameters: [
					{ id: "thinking", displayName: "Thinking", values: [{ value: "false" }, { value: "true" }] },
					{ id: "effort", displayName: "Effort", values: [{ value: "low" }, { value: "high" }] },
				],
				variants: [
					{
						params: [
							{ id: "cyber", value: "false" },
							{ id: "thinking", value: "true" },
							{ id: "effort", value: "high" },
						],
						displayName: "Opus 4.8",
						isDefault: true,
					},
				],
			},
		]);
		await discoverModels({ apiKey: process.env["CURSOR_API_KEY"] });
		expect(getCursorModelMetadata("claude-opus-4-8")?.parameterIds).toEqual({
			context: false,
			reasoning: false,
			effort: true,
			thinking: true,
			reasoning_effort: false,
			fast: false,
		});
		expect(buildCursorModelSelection("claude-opus-4-8", "low")).toEqual({
			id: "claude-opus-4-8",
			params: [
				{ id: "cyber", value: "false" },
				{ id: "thinking", value: "true" },
				{ id: "effort", value: "low" },
			],
		});
	});

	it("serves a warm catalog from cache without a second network call and labels it cached", async () => {
		process.env["CURSOR_API_KEY"] = "cache-key";
		mockedList.mockResolvedValueOnce([MODEL]);
		const catalogs: CursorModelCatalogProvenance[] = [];

		const first = await discoverModels({
			apiKey: process.env["CURSOR_API_KEY"],
			onCatalog: (catalog) => catalogs.push(catalog),
		});
		const second = await discoverModels({
			apiKey: process.env["CURSOR_API_KEY"],
			onCatalog: (catalog) => catalogs.push(catalog),
		});

		expect(mockedList).toHaveBeenCalledTimes(1);
		expect(second.map((model) => model.id)).toEqual(first.map((model) => model.id));
		// Neither carries a fallback issue; only the response is live.
		const keyFingerprint = fingerprintApiKey("cache-key");
		expect(catalogs).toEqual([
			{ source: "live", keyFingerprint },
			{ source: "cache", keyFingerprint },
		]);
	});

	it("does not read the cache when disabled via env", async () => {
		process.env["PI_CURSOR_SDK_DISABLE_MODEL_CACHE"] = "1";
		process.env["CURSOR_API_KEY"] = "cache-key";
		mockedList.mockResolvedValue([MODEL]);

		await discoverModels({ apiKey: process.env["CURSOR_API_KEY"] });
		await discoverModels({ apiKey: process.env["CURSOR_API_KEY"] });

		expect(mockedList).toHaveBeenCalledTimes(2);
	});

	it("keeps successful live discovery when cache persistence fails", async () => {
		const badAgentDir = join(tmpAgentDir, "not-a-directory");
		writeFileSync(badAgentDir, "file");
		process.env["PI_CODING_AGENT_DIR"] = badAgentDir;
		process.env["CURSOR_API_KEY"] = "cache-key";
		mockedList.mockResolvedValueOnce([MODEL]);
		const issues: CursorModelFallbackIssue[] = [];

		const models = await discoverModels({
			apiKey: process.env["CURSOR_API_KEY"],
			onCatalog: ({ issue }) => {
				if (issue) {
					issues.push(issue);
				}
			},
		});

		expect(models.map((model) => model.id)).toEqual(["composer-2"]);
		expect(issues).toEqual([]);
	});

	it("falls back to the cached catalog with a warning when a forced refresh fails", async () => {
		process.env["CURSOR_API_KEY"] = "cache-key";
		mockedList.mockResolvedValueOnce([MODEL]);
		await discoverModels({ apiKey: process.env["CURSOR_API_KEY"] });

		mockedList.mockRejectedValueOnce(new Error("network down"));
		const issues: CursorModelFallbackIssue[] = [];
		const refreshed = await discoverModels({
			apiKey: process.env["CURSOR_API_KEY"],
			forceRefresh: true,
			onCatalog: ({ issue }) => {
				if (issue) {
					issues.push(issue);
				}
			},
		});

		expect(refreshed.map((model) => model.id)).toEqual(["composer-2"]);
		expect(issues).toHaveLength(1);
		assert.isDefined(issues[0]);
		expect(issues[0].reason).toBe("cached-after-error");
		expect(issues[0].message).toContain("using cached Cursor model catalog");
		expect(issues[0].errorMessage).toContain("network down");
	});

	it("reports absent cached-catalog error details without blaming credentials", async () => {
		process.env["CURSOR_API_KEY"] = "cache-key";
		mockedList.mockResolvedValueOnce([MODEL]);
		await discoverModels({ apiKey: process.env["CURSOR_API_KEY"] });

		mockedList.mockRejectedValueOnce({});
		const issues: CursorModelFallbackIssue[] = [];
		await discoverModels({
			apiKey: process.env["CURSOR_API_KEY"],
			forceRefresh: true,
			onCatalog: ({ issue }) => {
				if (issue) {
					issues.push(issue);
				}
			},
		});

		expect(issues).toHaveLength(1);
		assert.isDefined(issues[0]);
		expect(issues[0].reason).toBe("cached-after-error");
		expect(issues[0].errorMessage).toBe("Cursor SDK request failed without further error details.");
		expect(issues[0].message).not.toMatch(/API key|\/login/);
		expect(issues[0].message).not.toContain("undefined");
	});
});
