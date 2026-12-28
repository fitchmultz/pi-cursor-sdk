import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { discoverModels, type CursorModelCatalogProvenance } from "../src/model-discovery.js";
import { fingerprintApiKey, saveModelListCache } from "../src/model-list-cache.js";

async function runDiscoveryNetworkCase(cached: boolean) {
	const root = mkdtempSync(join(tmpdir(), "cursor-discovery-network-"));
	const apiKey = "synthetic-offline-key";
	vi.stubEnv("PI_CODING_AGENT_DIR", root);
	vi.stubEnv("PI_CURSOR_SDK_DISABLE_MODEL_CACHE", undefined);
	vi.stubEnv("CURSOR_API_KEY", undefined);
	const urls: string[] = [];
	// Keep the real SDK error conversion; only fail its network transport.
	vi.stubGlobal("fetch", (url: unknown) => {
		urls.push(String(url));
		return Promise.reject(
			new TypeError("fetch failed", {
				cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
			}),
		);
	});
	try {
		const seeded = cached
			? saveModelListCache(fingerprintApiKey(apiKey), [{ id: "cached-model", displayName: "Cached model" }])
			: true;
		const catalogs: CursorModelCatalogProvenance[] = [];
		const models = await discoverModels({ apiKey, forceRefresh: true, onCatalog: (catalog) => catalogs.push(catalog) });
		return { apiKey, seeded, urls, catalogs, models };
	} finally {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		rmSync(root, { recursive: true, force: true });
	}
}

it("does not promise an automatic discovery retry when uncached", async () => {
	const { urls, catalogs, models } = await runDiscoveryNetworkCase(false);
	expect(models.length).toBeGreaterThan(0);
	expect(urls.filter((url) => url.endsWith("/v1/models"))).toHaveLength(1);
	expect(catalogs).toHaveLength(1);
	const catalog = catalogs[0];
	if (!catalog) {
		throw new Error("Expected catalog provenance");
	}
	expect(catalog.source).toBe("bundled");
	expect(catalog.keyFingerprint).toBeUndefined();
	expect(catalog.issue?.reason).toBe("discovery-failed");
	expect(catalog.issue?.errorMessage).toContain("Network error");
	expect(catalog.issue?.message).not.toMatch(/automatically|auto-retry/i);
	expect(catalog.issue?.message).toContain("/cursor-refresh-models");
});

it("does not promise an automatic discovery retry when cached", async () => {
	const { apiKey, seeded, urls, catalogs, models } = await runDiscoveryNetworkCase(true);
	expect(seeded).toBe(true);
	expect(models.map((model) => model.id)).toEqual(["cached-model"]);
	expect(urls.filter((url) => url.endsWith("/v1/models"))).toHaveLength(1);
	expect(catalogs).toHaveLength(1);
	const catalog = catalogs[0];
	if (!catalog) {
		throw new Error("Expected catalog provenance");
	}
	expect(catalog.source).toBe("cache");
	expect(catalog.keyFingerprint).toBe(fingerprintApiKey(apiKey));
	expect(catalog.issue?.reason).toBe("cached-after-error");
	expect(catalog.issue?.errorMessage).toContain("Network error");
	expect(catalog.issue?.message).not.toMatch(/automatically|auto-retry/i);
});
