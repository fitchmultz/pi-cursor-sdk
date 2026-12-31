import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { discoverModels, type CursorModelCatalogProvenance } from "../src/model-discovery.js";
import { fingerprintApiKey, saveModelListCache } from "../src/model-list-cache.js";

it.each([
	{ source: "bundled", reason: "discovery-failed", hint: "/cursor-refresh-models" },
	{ source: "cache", reason: "cached-after-error", hint: "using cached Cursor model catalog" },
] as const)("uses the $source catalog after a real SDK transport failure", async ({ source, reason, hint }) => {
	const root = mkdtempSync(join(tmpdir(), "cursor-discovery-network-"));
	onTestFinished(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		rmSync(root, { recursive: true, force: true });
	});
	const apiKey = "synthetic-offline-key";
	vi.stubEnv("PI_CODING_AGENT_DIR", root);
	vi.stubEnv("PI_CURSOR_SDK_DISABLE_MODEL_CACHE", undefined);
	const cachedModel = { id: "cached-model", displayName: "Cached model" };
	if (source === "cache" && !saveModelListCache(fingerprintApiKey(apiKey), [cachedModel])) {
		throw new Error("Could not seed the model catalog cache");
	}

	// Keep the real SDK error conversion; only fail the network transport.
	const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(
		new TypeError("fetch failed", {
			cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
		}),
	);
	vi.stubGlobal("fetch", fetch);
	let catalog: CursorModelCatalogProvenance | undefined;
	const models = await discoverModels({
		apiKey,
		forceRefresh: true,
		onCatalog: (published) => {
			catalog = published;
		},
	});
	const paths = fetch.mock.calls.map(([request]) => {
		const url = typeof request === "string" || request instanceof URL ? request : request.url;
		return new URL(url).pathname;
	});
	expect(paths).toContain("/v1/models");
	expect(catalog?.source).toBe(source);
	expect(catalog?.issue?.reason).toBe(reason);
	expect(catalog?.issue?.errorMessage).toContain("Network error");
	expect(catalog?.issue?.message).not.toMatch(/automatically|auto-retry|API key|\/login/);
	expect(catalog?.issue?.message).toContain(hint);
	expect(models.length).toBeGreaterThan(0);
	expect(models.some(({ id }) => id === cachedModel.id)).toBe(source === "cache");
});
