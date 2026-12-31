import { describe, it, expect, expectTypeOf, beforeEach, vi } from "vitest";
import type {
	ModelListItem,
	ModelParameterDefinition,
	ModelParameterValue,
	ModelSelection,
	ModelVariant,
} from "@cursor/sdk";
import { buildCursorModelSelection, __testUtils } from "../src/model-discovery.js";
import { FALLBACK_MODEL_ITEMS } from "../src/cursor-fallback-models.generated.js";
import { required } from "./helpers/required.js";

const register = __testUtils.registerModelItems;

function capturedModel(id: string): ModelListItem {
	return structuredClone(required(FALLBACK_MODEL_ITEMS.find((item) => item.id === id)));
}

// Compiled against the actual installed SDK declarations by the test typecheck.
expectTypeOf<ModelParameterValue>().toEqualTypeOf<{ id: string; value: string }>();
expectTypeOf<Pick<ModelSelection, "id" | "params" | "maxMode">>().toEqualTypeOf<{
	id: string;
	params?: ModelParameterValue[];
	maxMode?: boolean;
}>();
expectTypeOf<Pick<ModelVariant, "params" | "isDefault" | "isMaxMode">>().toEqualTypeOf<{
	params: ModelParameterValue[];
	isDefault?: boolean;
	isMaxMode?: boolean;
}>();
expectTypeOf<Pick<ModelListItem, "id" | "aliases" | "parameters" | "variants">>().toEqualTypeOf<{
	id: string;
	aliases?: string[];
	parameters?: ModelParameterDefinition[];
	variants?: ModelVariant[];
}>();

// Keep metadata and selection fixtures independent of the user's cached context windows.
vi.mock("../src/context-window-cache.js", () => ({ loadContextWindowCache: () => new Map() }));
beforeEach(() => {
	register([]);
});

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

	it.each([
		{ id: "gemini-3.8-flash", context: undefined, effort: "low", expected: "low" },
		{ id: "gemini-4-argon", context: "300k", effort: "xhigh", expected: "medium" },
		{ id: "gemini-4-neon", context: "300k", effort: "xhigh", expected: "xhigh" },
		{ id: "muse-wonder-1.0", context: "1m", effort: "max", expected: "max" },
	] as const)("maps $id $effort to $expected", ({ id, context, effort, expected }) => {
		register([capturedModel(id)]);
		expect(buildCursorModelSelection(context !== undefined ? `${id}@${context}` : id, effort)).toEqual({
			id,
			params: [
				...(context !== undefined ? [{ id: "context", value: context }] : []),
				{ id: "reasoning_effort", value: expected },
			],
		});
	});

	it.each([
		{ context: "256k", effort: "low", fast: false, expectedContext: "256k", expectedEffort: "low" },
		{ context: "500k", effort: "medium", fast: true, expectedContext: undefined, expectedEffort: "medium" },
		{ context: "500k", effort: "xhigh", fast: false, expectedContext: undefined, expectedEffort: "xhigh" },
	] as const)(
		"uses Grok 4.7 $effort and fast=$fast at $context",
		({ context, effort, fast, expectedContext, expectedEffort }) => {
			register([capturedModel("grok-4.7")]);
			expect(buildCursorModelSelection(`grok-4.7@${context}`, effort, fast)).toEqual({
				id: "grok-4.7",
				params: [
					...(expectedContext !== undefined ? [{ id: "context", value: expectedContext }] : []),
					{ id: "reasoning_effort", value: expectedEffort },
					{ id: "fast", value: String(fast) },
				],
			});
		},
	);

	it("applies Grok's rule to a speed alias without letting callers mutate catalog defaults", () => {
		const item = { ...capturedModel("grok-4.7"), aliases: ["grok-latest"] };
		register([item]);
		const id = "grok-latest@500k:slow";
		const selection = buildCursorModelSelection(id, "off");
		expect(selection).toEqual({
			id: "grok-latest",
			params: [
				{ id: "reasoning_effort", value: "high" },
				{ id: "fast", value: "false" },
			],
		});
		required(selection.params?.[0]).value = "mutated result";
		expect(buildCursorModelSelection(id, "off").params).toEqual([
			{ id: "reasoning_effort", value: "high" },
			{ id: "fast", value: "false" },
		]);
		expect(required(item.variants?.find(({ isDefault }) => isDefault === true)).params).toContainEqual({
			id: "context",
			value: "500k",
		});
	});

	it("refreshes the catalog baseline independently of selected context and falls back to the first variant", () => {
		const item = capturedModel("grok-4.7");
		register([item]);
		expect(buildCursorModelSelection("grok-4.7@256k", "medium", true).params).toContainEqual({
			id: "context",
			value: "256k",
		});
		const refreshed = capturedModel("grok-4.7");
		const defaultVariant = refreshed.variants?.find(({ isDefault }) => isDefault === true);
		const contextParam = required(defaultVariant?.params.find(({ id }) => id === "context"));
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
		const refreshedVariants = required(refreshed.variants);
		for (const itemVariant of refreshedVariants) {
			delete itemVariant.isDefault;
		}
		register([refreshed]);
		expect(buildCursorModelSelection("grok-4.7@500k", "high", false).params).toContainEqual({
			id: "context",
			value: "500k",
		});
	});

	it.each(["missing-context", "missing-variants"])("does not infer a baseline with %s", (missing) => {
		const item = capturedModel("grok-4.7");
		if (missing === "missing-variants") {
			delete item.variants;
		} else {
			const itemVariants = required(item.variants);
			for (const variant of itemVariants) {
				variant.params = variant.params.filter(({ id }) => id !== "context");
			}
		}
		register([item]);
		expect(buildCursorModelSelection("grok-4.7@500k", "high", true).params).toContainEqual({
			id: "context",
			value: "500k",
		});
	});

	it("keeps matching catalog defaults explicit for other models, even a Grok-named alias", () => {
		const item = { ...capturedModel("grok-4.7"), id: "another-model", aliases: ["grok-4.7"] };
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
