import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { discoverModels, type CursorModelCatalogProvenance } from "../src/model-discovery.js";
import { fingerprintApiKey, saveModelListCache } from "../src/model-list-cache.js";
import { required } from "./helpers/required.js";

it.each([
	{ source: "bundled", reason: "discovery-failed", modelId: "composer-2.5", hint: "/cursor-refresh-models" },
	{ source: "cache", reason: "cached-after-error", modelId: "cached-model", hint: "using cached Cursor model catalog" },
] as const)(
	"uses the $source catalog after a real SDK transport failure",
	async ({ source, reason, modelId, hint }) => {
		const root = mkdtempSync(join(tmpdir(), "cursor-discovery-network-"));
		onTestFinished(() => {
			vi.unstubAllGlobals();
			vi.unstubAllEnvs();
			rmSync(root, { recursive: true, force: true });
		});
		const apiKey = "synthetic-offline-key";
		vi.stubEnv("PI_CODING_AGENT_DIR", root);
		vi.stubEnv("PI_CURSOR_SDK_DISABLE_MODEL_CACHE", undefined);
		const keyFingerprint = fingerprintApiKey(apiKey);
		if (source === "cache" && !saveModelListCache(keyFingerprint, [{ id: modelId, displayName: "Cached model" }])) {
			throw new Error("Could not seed the model catalog cache");
		}

		// Keep the real SDK error conversion; only fail the network transport.
		const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(
			new TypeError("fetch failed", {
				cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
			}),
		);
		vi.stubGlobal("fetch", fetch);
		const catalogs: CursorModelCatalogProvenance[] = [];
		const models = await discoverModels({ apiKey, forceRefresh: true, onCatalog: (catalog) => catalogs.push(catalog) });
		expect(fetch).toHaveBeenCalledTimes(1);
		const request = required(fetch.mock.calls[0])[0];
		let url: string;
		if (typeof request === "string") {
			url = request;
		} else {
			url = request instanceof URL ? request.href : request.url;
		}
		expect(url).toMatch(/\/v1\/models$/);
		expect(catalogs).toHaveLength(1);
		const catalog = required(catalogs[0]);
		expect(catalog.source).toBe(source);
		expect(catalog.keyFingerprint).toBe(source === "cache" ? keyFingerprint : undefined);
		expect(catalog.issue?.reason).toBe(reason);
		expect(catalog.issue?.errorMessage).toContain("Network error");
		expect(catalog.issue?.message).not.toMatch(/automatically|auto-retry|API key|\/login/);
		expect(catalog.issue?.message).toContain(hint);
		expect(models.map(({ id }) => id)).toContain(modelId);
	},
);
