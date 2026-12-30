import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, vi } from "vitest";
import ts from "@typescript/typescript6";
import { resolveInstalledPackageRoot } from "./helpers/installed-package.js";
import { buildCursorModelSelection, getCursorModelMetadata, __testUtils } from "../src/model-discovery.js";
import type { ModelListItem } from "@cursor/sdk";
import { FALLBACK_MODEL_ITEMS } from "../src/cursor-fallback-models.generated.js";

// Keep model-selection fixtures independent of user context-window overrides.
vi.mock("../src/context-window-cache.js", () => ({ loadContextWindowCache: () => new Map() }));

function register(items: ModelListItem[]) {
	return __testUtils.registerModelItems(items);
}

function grok47Fixture(): ModelListItem {
	// Retained SDK catalog capture, not an invented model/default contract.
	const item = FALLBACK_MODEL_ITEMS.find(({ id }) => id === "grok-4.7");
	if (!item) {
		throw new Error("grok-4.7 fallback fixture missing");
	}
	return structuredClone(item);
}

describe("buildCursorModelSelection", () => {
	it("uses selected context, pi thinking, and fast state", () => {
		register([
			{
				id: "gpt-5.4",
				displayName: "GPT-5.4",
				parameters: [
					{ id: "context", displayName: "Context", values: [{ value: "1m" }, { value: "272k" }] },
					{
						id: "reasoning",
						displayName: "Reasoning",
						values: [
							{ value: "none" },
							{ value: "low" },
							{ value: "medium" },
							{ value: "high" },
							{ value: "extra-high" },
						],
					},
					{ id: "fast", displayName: "Fast", values: [{ value: "false" }, { value: "true" }] },
				],
				variants: [
					{
						params: [
							{ id: "context", value: "1m" },
							{ id: "reasoning", value: "medium" },
							{ id: "fast", value: "false" },
						],
						displayName: "GPT-5.4",
						isDefault: true,
					},
				],
			},
		]);
		expect(buildCursorModelSelection("gpt-5.4@272k", "xhigh", true)).toEqual({
			id: "gpt-5.4",
			params: [
				{ id: "context", value: "272k" },
				{ id: "reasoning", value: "extra-high" },
				{ id: "fast", value: "true" },
			],
		});
	});

	it.each([{ id: "gemini-3.8-flash", defaultEffort: "high" }])(
		"maps generated $id reasoning_effort controls without changing catalog defaults",
		({ id, defaultEffort }) => {
			const gemini = FALLBACK_MODEL_ITEMS.find((item) => item.id === id);
			if (!gemini) {
				throw new Error(`${id} fallback fixture missing`);
			}
			const original = structuredClone(gemini);
			const [model] = register([gemini]);

			expect(model).toMatchObject({
				id: gemini.id,
				reasoning: true,
				thinkingLevelMap: {
					off: null,
					minimal: null,
					low: "low",
					medium: "medium",
					high: "high",
					xhigh: null,
					max: null,
				},
			});
			for (const level of ["low", "medium", "high"] as const) {
				expect(buildCursorModelSelection(gemini.id, level)).toEqual({
					id: gemini.id,
					params: [{ id: "reasoning_effort", value: level }],
				});
			}
			for (const level of ["off", "minimal", "xhigh", "max"] as const) {
				expect(buildCursorModelSelection(gemini.id, level)).toEqual({
					id: gemini.id,
					params: [{ id: "reasoning_effort", value: defaultEffort }],
				});
			}
			expect(getCursorModelMetadata(gemini.id)?.defaultParams).toEqual([
				{ id: "reasoning_effort", value: defaultEffort },
			]);
			expect(gemini).toEqual(original);
		},
	);

	it.each([
		{ id: "gemini-4-argon", defaultEffort: "medium", defaultContext: "1m", contexts: ["300k", "1m"] as const },
		{ id: "gemini-4-carbon", defaultEffort: "medium", defaultContext: "1m", contexts: ["300k", "1m"] as const },
		{
			id: "gemini-4-hydrogen",
			defaultEffort: "high",
			defaultContext: "1m",
			contexts: ["300k", "1m"] as const,
			xhigh: "xhigh" as const,
		},
		{
			id: "gemini-4-neon",
			defaultEffort: "high",
			defaultContext: "1m",
			contexts: ["300k", "1m"] as const,
			xhigh: "xhigh" as const,
		},
	])(
		"maps generated $id context and reasoning_effort controls without changing catalog defaults",
		({ id, defaultEffort, defaultContext, contexts, xhigh }) => {
			const gemini = FALLBACK_MODEL_ITEMS.find((item) => item.id === id);
			if (!gemini) {
				throw new Error(`${id} fallback fixture missing`);
			}
			const original = structuredClone(gemini);
			const models = register([gemini]);
			const expectedIds = contexts.map((context) => `${id}@${context}`);
			expect(models.map((model) => model.id).sort()).toEqual([...expectedIds].sort());

			const supportedLevels =
				xhigh !== undefined ? (["low", "medium", "high", "xhigh"] as const) : (["low", "medium", "high"] as const);
			const unsupportedLevels =
				xhigh !== undefined ? (["off", "minimal", "max"] as const) : (["off", "minimal", "xhigh", "max"] as const);
			for (const context of contexts) {
				const modelId = `${id}@${context}`;
				const model = models.find((entry) => entry.id === modelId);
				expect(model).toMatchObject({
					id: modelId,
					reasoning: true,
					thinkingLevelMap: {
						off: null,
						minimal: null,
						low: "low",
						medium: "medium",
						high: "high",
						xhigh: xhigh ?? null,
						max: null,
					},
				});
				for (const level of supportedLevels) {
					expect(buildCursorModelSelection(modelId, level)).toEqual({
						id,
						params: [
							{ id: "context", value: context },
							{ id: "reasoning_effort", value: level },
						],
					});
				}
				for (const level of unsupportedLevels) {
					expect(buildCursorModelSelection(modelId, level)).toEqual({
						id,
						params: [
							{ id: "context", value: context },
							{ id: "reasoning_effort", value: defaultEffort },
						],
					});
				}
				expect(getCursorModelMetadata(modelId)).toMatchObject({
					catalogDefaultContext: defaultContext,
					defaultParams: [
						{ id: "context", value: context },
						{ id: "reasoning_effort", value: defaultEffort },
					],
				});
			}
			expect(gemini).toEqual(original);
		},
	);

	it("keeps captured Fable 5.2 context and fast identities with slow defaults", () => {
		const fable = FALLBACK_MODEL_ITEMS.find(({ id }) => id === "claude-fable-5-2");
		if (!fable) {
			throw new Error("claude-fable-5-2 fallback fixture missing");
		}
		const original = structuredClone(fable);
		const models = register([fable]);
		const expectedIds: string[] = [];
		for (const id of ["claude-fable-5-2", "fable-5-2", "fable-5.2"]) {
			for (const context of ["300k", "1m"]) {
				for (const suffix of ["", ":fast", ":slow"]) {
					const modelId = `${id}@${context}${suffix}`;
					expectedIds.push(modelId);
					const params = [
						{ id: "context", value: context },
						{ id: "effort", value: "high" },
						{ id: "fast", value: String(suffix === ":fast") },
					];
					expect(getCursorModelMetadata(modelId)).toMatchObject({
						catalogDefaultContext: "1m",
						supportsFast: true,
						defaultFast: suffix === ":fast",
						defaultParams: params,
					});
					expect(buildCursorModelSelection(modelId, "high")).toEqual({ id, params });
				}
			}
		}
		expect(models.map(({ id }) => id).sort()).toEqual(expectedIds.sort());
		expect(fable).toEqual(original);
	});

	it("maps generated Muse Wonder contexts and reasoning without mutating its catalog defaults", () => {
		const muse = FALLBACK_MODEL_ITEMS.find(({ id }) => id === "muse-wonder-1.0");
		if (!muse) {
			throw new Error("muse-wonder-1.0 fallback fixture missing");
		}
		const original = structuredClone(muse);
		register([muse]);
		expect(getCursorModelMetadata(`${muse.id}@1m`)?.defaultParams).toEqual([
			{ id: "context", value: "1m" },
			{ id: "reasoning_effort", value: "xhigh" },
		]);
		for (const context of ["300k", "1m"]) {
			for (const effort of ["minimal", "low", "medium", "high", "xhigh", "max"] as const) {
				expect(buildCursorModelSelection(`${muse.id}@${context}`, effort, true)).toEqual({
					id: muse.id,
					params: [
						{ id: "context", value: context },
						{ id: "reasoning_effort", value: effort },
					],
				});
			}
		}
		expect(muse).toEqual(original);
	});

	it("retains the installed SDK catalog, optional params and max-mode declaration contract", () => {
		const path = join(resolveInstalledPackageRoot("@cursor/sdk"), "dist/esm/options.d.ts");
		const ast = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
		const shapes = Object.fromEntries(
			ast.statements
				.filter(ts.isInterfaceDeclaration)
				.map((node) => [node.name.text, node.members.map((member) => member.getText(ast))]),
		);
		expect(shapes["ModelParameterValue"]).toEqual(expect.arrayContaining(["id: string;", "value: string;"]));
		expect(shapes["ModelSelection"]).toEqual(
			expect.arrayContaining(["id: string;", "params?: ModelParameterValue[];", "maxMode?: boolean;"]),
		);
		expect(shapes["ModelVariant"]).toEqual(
			expect.arrayContaining(["params: ModelParameterValue[];", "isDefault?: boolean;", "isMaxMode?: boolean;"]),
		);
		expect(shapes["ModelListItem"]).toEqual(
			expect.arrayContaining([
				"id: string;",
				"aliases?: string[];",
				"parameters?: ModelParameterDefinition[];",
				"variants?: ModelVariant[];",
			]),
		);
	});

	it.each(
		["256k", "500k"].flatMap((context) =>
			(["low", "medium", "high", "xhigh"] as const).flatMap((effort) =>
				[false, true].map((fast) => ({ context, effort, fast })),
			),
		),
	)("keeps effort=$effort and fast=$fast explicit at context=$context", ({ context, effort, fast }) => {
		const item = grok47Fixture();
		const original = structuredClone(item);
		register([item]);
		expect(buildCursorModelSelection(`grok-4.7@${context}`, effort, fast)).toEqual({
			id: "grok-4.7",
			params: [
				...(context === "500k" ? [] : [{ id: "context", value: context }]),
				{ id: "reasoning_effort", value: effort },
				{ id: "fast", value: String(fast) },
			],
		});
		expect(item).toEqual(original);
	});

	it("applies the base rule to SDK aliases and speed variants without mutating metadata", () => {
		const item = { ...grok47Fixture(), aliases: ["grok-latest"] };
		register([item]);
		for (const id of ["grok-4.7", "grok-latest"]) {
			for (const context of ["256k", "500k"]) {
				for (const suffix of ["", ":fast", ":slow"]) {
					const modelId = `${id}@${context}${suffix}`;
					const metadata = getCursorModelMetadata(modelId);
					if (!metadata) {
						throw new Error(`Expected metadata for ${modelId}`);
					}
					const original = structuredClone(metadata);
					expect(metadata.catalogDefaultContext).toBe("500k");
					expect(metadata.contextWindow).toBe(Number(context.slice(0, -1)) * 1000);
					for (const level of ["off", "minimal", "high", "max"] as const) {
						expect(buildCursorModelSelection(modelId, level)).toEqual({
							id,
							params: [
								...(context === "500k" ? [] : [{ id: "context", value: context }]),
								{ id: "reasoning_effort", value: "high" },
								{ id: "fast", value: suffix === ":slow" ? "false" : "true" },
							],
						});
					}
					const selection = buildCursorModelSelection(modelId, "medium", false);
					const firstParam = selection.params?.[0];
					if (!firstParam) {
						throw new Error("Expected selection params");
					}
					firstParam.value = "mutated result";
					expect(metadata).toEqual(original);
				}
			}
		}
	});

	it("refreshes the catalog baseline independently of selected context and falls back to the first variant", () => {
		const item = grok47Fixture();
		register([item]);
		expect(buildCursorModelSelection("grok-4.7@256k", "medium", true).params).toContainEqual({
			id: "context",
			value: "256k",
		});
		const refreshed = grok47Fixture();
		const defaultVariant = refreshed.variants?.find(({ isDefault }) => isDefault === true);
		const contextParam = defaultVariant?.params.find(({ id }) => id === "context");
		if (!contextParam) {
			throw new Error("Expected default variant context param");
		}
		contextParam.value = "256k";
		register([refreshed]);
		expect(buildCursorModelSelection("grok-4.7@256k", "medium", true).params).not.toContainEqual({
			id: "context",
			value: "256k",
		});
		expect(buildCursorModelSelection("grok-4.7@500k", "medium", true).params).toContainEqual({
			id: "context",
			value: "500k",
		});
		const refreshedVariants = refreshed.variants;
		if (!refreshedVariants) {
			throw new Error("Expected variants in refreshed fixture");
		}
		for (const itemVariant of refreshedVariants) {
			delete itemVariant.isDefault;
		}
		register([refreshed]);
		expect(getCursorModelMetadata("grok-4.7@500k")?.catalogDefaultContext).toBe("256k");
		expect(buildCursorModelSelection("grok-4.7@500k", "high", false).params).toContainEqual({
			id: "context",
			value: "500k",
		});
	});

	it.each(["missing-context", "missing-variants"])("does not infer a baseline with %s", (missing) => {
		const item = grok47Fixture();
		if (missing === "missing-variants") {
			delete item.variants;
		} else {
			const itemVariants = item.variants;
			if (!itemVariants) {
				throw new Error("Expected variants in grok47 fixture");
			}
			for (const variant of itemVariants) {
				variant.params = variant.params.filter(({ id }) => id !== "context");
			}
		}
		register([item]);
		expect(getCursorModelMetadata("grok-4.7@500k")?.catalogDefaultContext).toBeUndefined();
		expect(buildCursorModelSelection("grok-4.7@500k", "high", true).params).toContainEqual({
			id: "context",
			value: "500k",
		});
	});

	it("keeps matching catalog defaults explicit for other models, even a Grok-named alias", () => {
		const item = { ...grok47Fixture(), id: "another-model", aliases: ["grok-4.7"] };
		register([item]);
		for (const id of ["another-model", "grok-4.7"]) {
			expect(buildCursorModelSelection(`${id}@500k`, "high", true)).toEqual({
				id,
				params: [
					{ id: "context", value: "500k" },
					{ id: "reasoning_effort", value: "high" },
					{ id: "fast", value: "true" },
				],
			});
		}
	});

	it("passes unknown model IDs through plainly", () => {
		expect(buildCursorModelSelection("gemini-3.1-pro", "off")).toEqual({ id: "gemini-3.1-pro" });
	});
});
