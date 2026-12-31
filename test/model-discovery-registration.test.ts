import type { ModelListItem } from "@cursor/sdk";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { __testUtils, buildCursorModelSelection, getCursorModelMetadata } from "../src/model-discovery.js";
import { FALLBACK_MODEL_ITEMS } from "../src/cursor-fallback-models.generated.js";

vi.mock("../src/context-window-cache.js", () => ({ loadContextWindowCache: () => new Map() }));
const register = __testUtils.registerModelItems;
beforeEach(() => {
	register([]);
});

describe("Cursor model registration", () => {
	it("registers the bundled Router default and every named mode with the same SDK id and context window", () => {
		const models = register(FALLBACK_MODEL_ITEMS).filter(({ id }) => id.startsWith("auto-smart"));
		expect(Object.fromEntries(models.map(({ id, name }) => [id, name]))).toEqual({
			"auto-smart": "Auto",
			"auto-smart@cost": "Auto Cost",
			"auto-smart@balanced": "Auto Balance",
			"auto-smart@intelligence": "Auto Intelligence",
		});
		for (const { id } of models) {
			expect(buildCursorModelSelection(id, "high")).toEqual({
				id: "auto-smart",
				params: [{ id: "optimize_for", value: id.split("@")[1] ?? "balanced" }],
			});
		}
	});

	it("follows the advertised Router values and moving default, without flattening unrelated parameters", () => {
		const router: ModelListItem = {
			id: "auto-smart",
			displayName: "Auto",
			parameters: [
				{ id: "optimize_for", values: [{ value: "balanced" }, { value: "low_latency", displayName: "Quick" }] },
				{ id: "opaque", values: [{ value: "a" }, { value: "b" }] },
			],
			variants: [
				{ displayName: "Auto Cost", params: [{ id: "optimize_for", value: "cost" }] },
				{ displayName: "Balanced Router", params: [{ id: "optimize_for", value: "balanced" }] },
				{
					displayName: "Quick Router",
					isDefault: true,
					params: [
						{ id: "optimize_for", value: "low_latency" },
						{ id: "opaque", value: "b" },
					],
				},
			],
		};
		expect(register([router]).map(({ id, name }) => [id, name])).toEqual([
			["auto-smart", "Auto"],
			["auto-smart@balanced", "Balanced Router"],
			["auto-smart@low_latency", "Quick Router"],
		]);
		for (const id of ["auto-smart", "auto-smart@low_latency"]) {
			expect(buildCursorModelSelection(id, "off")).toEqual({
				id: "auto-smart",
				params: [
					{ id: "optimize_for", value: "low_latency" },
					{ id: "opaque", value: "b" },
				],
			});
		}
		expect(buildCursorModelSelection("auto-smart@balanced", "off").params).toEqual([
			{ id: "optimize_for", value: "balanced" },
			{ id: "opaque", value: "b" },
		]);
		expect(() => buildCursorModelSelection("auto-smart@cost", "off")).toThrow(/auto-smart@cost.*unavailable.*\/model/);
		register([]);
		expect(() => buildCursorModelSelection("auto-smart@low_latency", "off")).toThrow(
			/auto-smart@low_latency.*unavailable/,
		);
		expect(buildCursorModelSelection("custom@cost", "off")).toEqual({ id: "custom@cost" });
	});

	it("sorts by base id while preserving Cursor SDK context value order inside each model", () => {
		const models = register([
			{
				id: "z-model",
				displayName: "Z Model",
				parameters: [{ id: "context", displayName: "Context", values: [{ value: "long" }, { value: "short" }] }],
				variants: [{ params: [{ id: "context", value: "short" }], displayName: "Z Model", isDefault: true }],
			},
			{
				id: "a-model",
				displayName: "A Model",
				parameters: [{ id: "context", displayName: "Context", values: [{ value: "300k" }, { value: "1m" }] }],
				variants: [{ params: [{ id: "context", value: "1m" }], displayName: "A Model", isDefault: true }],
			},
		]);

		expect(models[0]?.name).toBe("A Model @ 300k");
		expect(models.map((model) => model.id)).toEqual(["a-model@300k", "a-model@1m", "z-model@long", "z-model@short"]);
	});

	it("registers Cursor model aliases with the same params and context variants", () => {
		const models = register([
			{
				id: "gpt-5.5",
				displayName: "GPT-5.5",
				aliases: ["gpt-latest", "gpt-latest", ""],
				parameters: [
					{ id: "context", displayName: "Context", values: [{ value: "1m" }, { value: "272k" }] },
					{ id: "reasoning", displayName: "Reasoning", values: [{ value: "none" }, { value: "medium" }] },
				],
				variants: [
					{
						params: [
							{ id: "context", value: "1m" },
							{ id: "reasoning", value: "medium" },
						],
						displayName: "GPT-5.5",
						isDefault: true,
					},
				],
			},
		]);

		expect(models.map((model) => model.id)).toEqual(["gpt-5.5@1m", "gpt-5.5@272k", "gpt-latest@1m", "gpt-latest@272k"]);
		expect(models[2]?.name).toBe("GPT-5.5 (gpt-latest) @ 1m");
		expect(buildCursorModelSelection("gpt-latest@272k", "medium")).toEqual({
			id: "gpt-latest",
			params: [
				{ id: "context", value: "272k" },
				{ id: "reasoning", value: "medium" },
			],
		});
	});

	it("registers one pi model per Cursor context value", () => {
		const models = register([
			{
				id: "gpt-5.4",
				displayName: "GPT-5.4",
				parameters: [
					{ id: "context", displayName: "Context", values: [{ value: "272k" }, { value: "1m" }] },
					{
						id: "reasoning",
						displayName: "Reasoning",
						values: [{ value: "none" }, { value: "medium" }],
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
		expect(models.map((model) => model.id)).toEqual([
			"gpt-5.4@272k",
			"gpt-5.4@272k:fast",
			"gpt-5.4@272k:slow",
			"gpt-5.4@1m",
			"gpt-5.4@1m:fast",
			"gpt-5.4@1m:slow",
		]);
		expect(models[0]?.name).toBe("GPT-5.4 @ 272k");
		expect(models[1]?.name).toBe("GPT-5.4 (fast) @ 272k");
		expect(models[2]?.name).toBe("GPT-5.4 (slow) @ 272k");

		expect(buildCursorModelSelection("gpt-5.4@272k:fast", "medium")).toEqual({
			id: "gpt-5.4",
			params: [
				{ id: "context", value: "272k" },
				{ id: "reasoning", value: "medium" },
				{ id: "fast", value: "true" },
			],
		});
		expect(buildCursorModelSelection("gpt-5.4@272k:slow", "medium")).toEqual({
			id: "gpt-5.4",
			params: [
				{ id: "context", value: "272k" },
				{ id: "reasoning", value: "medium" },
				{ id: "fast", value: "false" },
			],
		});
	});

	it("maps Cursor reasoning values to pi thinking levels", () => {
		const models = register([
			{
				id: "gpt-5.4",
				displayName: "GPT-5.4",
				parameters: [
					{
						id: "reasoning",
						displayName: "Reasoning",
						values: [
							{ value: "none" },
							{ value: "minimal" },
							{ value: "low" },
							{ value: "medium" },
							{ value: "high" },
							{ value: "extra-high" },
						],
					},
				],
				variants: [
					{
						params: [{ id: "reasoning", value: "medium" }],
						displayName: "GPT-5.4",
						isDefault: true,
					},
				],
			},
		]);
		expect(models[0]?.thinkingLevelMap).toEqual({
			off: "none",
			minimal: "minimal",
			low: "low",
			medium: "medium",
			high: "high",
			xhigh: "extra-high",
			max: null,
		});
	});

	it("maps boolean Cursor thinking values to off and high with explicit unsupported nulls", () => {
		const models = register([
			{
				id: "claude-haiku-4-5",
				displayName: "Haiku 4.5",
				parameters: [
					{
						id: "thinking",
						displayName: "Thinking",
						values: [{ value: "false" }, { value: "true" }],
					},
				],
				variants: [
					{
						params: [{ id: "thinking", value: "true" }],
						displayName: "Haiku 4.5",
						isDefault: true,
					},
				],
			},
		]);
		expect(models[0]?.thinkingLevelMap).toEqual({
			off: "false",
			minimal: null,
			low: null,
			medium: null,
			high: "true",
			xhigh: null,
			max: null,
		});
	});

	it("maps reasoning off to unsupported null when Cursor exposes no none or off value", () => {
		const models = register([
			{
				id: "reasoning-only",
				displayName: "Reasoning Only",
				parameters: [
					{
						id: "reasoning",
						displayName: "Reasoning",
						values: [{ value: "low" }, { value: "medium" }, { value: "high" }],
					},
				],
				variants: [
					{ params: [{ id: "reasoning", value: "medium" }], displayName: "Reasoning Only" },
					{ params: [{ id: "reasoning", value: "high" }], displayName: "Reasoning Only" },
				],
			},
		]);

		expect(models[0]?.thinkingLevelMap).toEqual({
			off: null,
			minimal: null,
			low: "low",
			medium: "medium",
			high: "high",
			xhigh: null,
			max: null,
		});
		expect(buildCursorModelSelection("reasoning-only", "off")).toEqual({
			id: "reasoning-only",
			params: [{ id: "reasoning", value: "medium" }],
		});
	});

	it.each(["effort", "reasoning_effort"])(
		"maps boolean thinking plus %s to enabled effort levels and off without effort",
		(effortId) => {
			const models = register([
				{
					id: "claude-like",
					displayName: "Claude Like",
					parameters: [
						{ id: "context", displayName: "Context", values: [{ value: "300k" }, { value: "1m" }] },
						{ id: "thinking", displayName: "Thinking", values: [{ value: "false" }, { value: "true" }] },
						{
							id: effortId,
							displayName: "Effort",
							values: [
								{ value: "low" },
								{ value: "medium" },
								{ value: "high" },
								{ value: "xhigh" },
								{ value: "max" },
								{ value: "extra-high" },
							],
						},
					],
					variants: [
						{
							params: [
								{ id: "thinking", value: "true" },
								{ id: effortId, value: "medium" },
								{ id: "context", value: "1m" },
							],
							displayName: "Claude Like",
							isDefault: true,
						},
					],
				},
			]);

			expect(models[0]?.thinkingLevelMap).toEqual({
				off: "false",
				minimal: null,
				low: "low",
				medium: "medium",
				high: "high",
				xhigh: "xhigh",
				max: "max",
			});
			expect(buildCursorModelSelection("claude-like@300k", "xhigh")).toEqual({
				id: "claude-like",
				params: [
					{ id: "thinking", value: "true" },
					{ id: effortId, value: "xhigh" },
					{ id: "context", value: "300k" },
				],
			});
			expect(buildCursorModelSelection("claude-like@300k", "minimal")).toEqual({
				id: "claude-like",
				params: [
					{ id: "thinking", value: "true" },
					{ id: effortId, value: "medium" },
					{ id: "context", value: "300k" },
				],
			});
			expect(buildCursorModelSelection("claude-like@300k", "off")).toEqual({
				id: "claude-like",
				params: [
					{ id: "thinking", value: "false" },
					{ id: "context", value: "300k" },
				],
			});
		},
	);

	it("preserves variant-only default params without exposing them as known controls", () => {
		register([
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
});
