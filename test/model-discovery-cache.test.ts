import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelListItem } from "@cursor/sdk";
import { fingerprintApiKey } from "../src/model-list-cache.js";
import {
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
	let tmpAgentDir: string;

	const MODEL: ModelListItem = {
		id: "composer-2",
		displayName: "Composer 2",
		variants: [{ params: [], displayName: "Composer 2", isDefault: true }],
	};

	beforeEach(() => {
		tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-discovery-cache-"));
		vi.stubEnv("PI_CODING_AGENT_DIR", tmpAgentDir);
		vi.stubEnv("PI_CURSOR_SDK_DISABLE_MODEL_CACHE", undefined);
		vi.stubEnv("PI_CURSOR_SDK_MODEL_CACHE_TTL_MS", undefined);
		mockedList.mockReset();
	});

	afterEach(() => {
		rmSync(tmpAgentDir, { recursive: true, force: true });
		vi.unstubAllEnvs();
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

	it("serves a warm catalog from cache without a second network call and labels it cached", async () => {
		const apiKey = "cache-key";
		mockedList.mockResolvedValueOnce([MODEL]);
		const catalogs: CursorModelCatalogProvenance[] = [];

		await discoverModels({
			apiKey,
			onCatalog: (catalog) => catalogs.push(catalog),
		});
		const second = await discoverModels({
			apiKey,
			onCatalog: (catalog) => catalogs.push(catalog),
		});

		expect(mockedList).toHaveBeenCalledTimes(1);
		expect(second.map((model) => model.id)).toEqual(["composer-2"]);
		// Neither carries a fallback issue; only the response is live.
		const keyFingerprint = fingerprintApiKey("cache-key");
		expect(catalogs).toEqual([
			{ source: "live", keyFingerprint },
			{ source: "cache", keyFingerprint },
		]);
	});

	it("does not read the cache when disabled via env", async () => {
		vi.stubEnv("PI_CURSOR_SDK_DISABLE_MODEL_CACHE", "1");
		const apiKey = "cache-key";
		mockedList.mockResolvedValue([MODEL]);

		await discoverModels({ apiKey });
		await discoverModels({ apiKey });

		expect(mockedList).toHaveBeenCalledTimes(2);
	});

	it("keeps successful live discovery when cache persistence fails", async () => {
		const badAgentDir = join(tmpAgentDir, "not-a-directory");
		writeFileSync(badAgentDir, "file");
		vi.stubEnv("PI_CODING_AGENT_DIR", badAgentDir);
		const apiKey = "cache-key";
		mockedList.mockResolvedValueOnce([MODEL]);
		const issues: CursorModelFallbackIssue[] = [];

		const models = await discoverModels({
			apiKey,
			onCatalog: ({ issue }) => {
				if (issue) {
					issues.push(issue);
				}
			},
		});

		expect(models.map((model) => model.id)).toEqual(["composer-2"]);
		expect(issues).toEqual([]);
	});

	it("reports absent cached-catalog error details without blaming credentials", async () => {
		const apiKey = "cache-key";
		mockedList.mockResolvedValueOnce([MODEL]);
		await discoverModels({ apiKey });

		mockedList.mockRejectedValueOnce({});
		const issues: CursorModelFallbackIssue[] = [];
		await discoverModels({
			apiKey,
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
