import type { ModelListItem } from "@cursor/sdk";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import {
	getCursorModelSelectionIdentities,
	normalizeCursorContextWindowEntries,
} from "../shared/cursor-model-selection-identities.mjs";
import { BUNDLED_CONTEXT_WINDOWS } from "../src/bundled-context-windows.js";
import { FALLBACK_MODEL_ITEMS } from "../src/cursor-fallback-models.generated.js";
import { __testUtils, getBundledCursorRouterModels } from "../src/model-discovery.js";

// Compare bundled rows without applying the user's checkpoint overrides.
vi.mock("../src/context-window-cache.js", () => ({
	loadContextWindowCache: () => new Map(Object.entries(BUNDLED_CONTEXT_WINDOWS)),
}));

const models = [
	{
		id: "model-a",
		displayName: "Model A",
		aliases: ["alias-a", "shared", "model-b"],
		parameters: [
			{ id: "context", displayName: "Context", values: [{ value: "1m", displayName: "1M" }] },
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{ value: "true", displayName: "On" },
					{ value: "false", displayName: "Off" },
				],
			},
		],
		variants: [
			{
				displayName: "Default",
				isDefault: true,
				params: [
					{ id: "context", value: "1m" },
					{ id: "fast", value: "false" },
				],
			},
		],
	},
	{ id: "model-b", displayName: "Model B", aliases: ["shared"] },
] satisfies ModelListItem[];

describe("Cursor model-selection identities", () => {
	it("keeps lightweight Router lookup rows in sync with the generated catalog", () => {
		const catalog = __testUtils.registerModelItems(FALLBACK_MODEL_ITEMS, new Map());
		const modes = catalog.filter(({ id }) => id.startsWith("auto-smart@"));
		expect(new Set(getBundledCursorRouterModels())).toEqual(new Set(modes));
	});

	it("keeps advertised Router measurements distinct and drops removed modes without treating them as context", () => {
		const router = [
			{
				id: "auto-smart",
				displayName: "Auto",
				parameters: [{ id: "optimize_for", values: [{ value: "cost" }] }],
			},
		];
		const ids = getCursorModelSelectionIdentities(router);
		expect(
			ids.map(({ piModelId, selectionModelId, optimizeFor, context }) => [
				piModelId,
				selectionModelId,
				optimizeFor,
				context,
			]),
		).toEqual([
			["auto-smart", "auto-smart", undefined, undefined],
			["auto-smart@cost", "auto-smart", "cost", undefined],
		]);
		const windows = new Map([
			["auto-smart", 200_000],
			["auto-smart@cost", 150_000],
			["auto-smart@removed", 100_000],
		]);
		expect(Object.fromEntries(normalizeCursorContextWindowEntries(router, windows))).toEqual({
			"auto-smart": 200_000,
			"auto-smart@cost": 150_000,
		});
	});

	it("canonicalizes default fast aliases and preserves base context keys", () => {
		const identities = getCursorModelSelectionIdentities(models);
		expectTypeOf(identities).items.toHaveProperty("model").toEqualTypeOf<ModelListItem>();
		expect(
			Object.fromEntries(
				identities.map(({ piModelId, contextWindowKey, baseContextWindowKey }) => [
					piModelId,
					{ contextWindowKey, baseContextWindowKey },
				]),
			),
		).toEqual({
			"model-a@1m": { contextWindowKey: "model-a@1m", baseContextWindowKey: "model-a@1m" },
			"model-a@1m:fast": { contextWindowKey: "model-a@1m:fast", baseContextWindowKey: "model-a@1m:fast" },
			"model-a@1m:slow": { contextWindowKey: "model-a@1m", baseContextWindowKey: "model-a@1m" },
			"alias-a@1m": { contextWindowKey: "alias-a@1m", baseContextWindowKey: "model-a@1m" },
			"alias-a@1m:fast": { contextWindowKey: "alias-a@1m:fast", baseContextWindowKey: "model-a@1m:fast" },
			"alias-a@1m:slow": { contextWindowKey: "alias-a@1m", baseContextWindowKey: "model-a@1m" },
			"model-b": { contextWindowKey: "model-b", baseContextWindowKey: "model-b" },
		});
	});

	it("omits stale and ambiguous IDs while collapsing equivalent entries", () => {
		const normalized = normalizeCursorContextWindowEntries(
			models,
			new Map([
				["default", 200_000],
				["model-a@1m:slow", 300_000],
				["model-a@1m:fast", 1_000_000],
				["alias-a@1m:slow", 300_000],
				["shared", 123_000],
				["removed-model", 456_000],
			]),
		);
		expect(Object.fromEntries(normalized)).toEqual({
			default: 200_000,
			"model-a@1m": 300_000,
			"model-a@1m:fast": 1_000_000,
			"alias-a@1m": 300_000,
		});
	});

	it("rejects conflicting windows for equivalent selections", () => {
		expect(() =>
			normalizeCursorContextWindowEntries(
				models,
				new Map([
					["model-a@1m", 1_000_000],
					["model-a@1m:slow", 300_000],
				]),
				"checkpoint input",
			),
		).toThrow("checkpoint input assigns conflicting windows to equivalent selection model-a@1m");
	});

	it("keeps retained bundled keys canonical while omitting catalog removals", () => {
		const bundled = new Map(Object.entries(BUNDLED_CONTEXT_WINDOWS));
		const selectable = new Set(
			getCursorModelSelectionIdentities(FALLBACK_MODEL_ITEMS).map(({ contextWindowKey }) => contextWindowKey),
		);
		const retained = new Map([...bundled].filter(([id]) => id === "default" || selectable.has(id)));
		expect(normalizeCursorContextWindowEntries(FALLBACK_MODEL_ITEMS, bundled, "bundled snapshot")).toEqual(retained);
	});
});
