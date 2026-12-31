import { describe, expect, it } from "vitest";
import { ModelCallCompletedUpdateSchema, TurnEndedUpdateSchema, type InteractionUpdate } from "@cursor/sdk";
import type { AssistantMessage, Context } from "@earendil-works/pi-ai";
import { calculateContextTokens } from "@earendil-works/pi-coding-agent";
import {
	applyCursorUsage,
	isCursorSdkUsageSafeForPiMessage,
	readCursorSdkModelCallUsageFromUpdate,
	readCursorSdkTurnUsageFromUpdate,
} from "../src/cursor-usage-accounting.js";
import { installedCursorModules, requireFunction, requireRecord } from "./helpers/cursor-sdk-installed-modules.js";
import { makeModel } from "./helpers/pi-harness.js";

const OBSERVED_RAW_LOCAL_TURNS = [
	{
		usage: { inputTokens: 46946, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 46944 },
		expected: { input: 2, output: 3, cacheRead: 0, cacheWrite: 46944, totalTokens: 46949 },
	},
	{
		usage: { inputTokens: 46965, outputTokens: 3, cacheReadTokens: 42036, cacheWriteTokens: 4927 },
		expected: { input: 2, output: 3, cacheRead: 42036, cacheWrite: 4927, totalTokens: 46968 },
	},
] as const;

function makeAssistantMessage(): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text: "A" }],
		api: "cursor-sdk",
		provider: "cursor",
		model: "test-model",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: 2,
	};
}

describe("installed Cursor SDK turn-ended usage contract", () => {
	it("passes the same tool object to onStep before the matching model-call ID arrives in onDelta", async () => {
		const modules = (await installedCursorModules())("./src/agent/run-interaction-accumulator.ts");
		const Accumulator = Object.values(modules).find((value) => {
			if (typeof value !== "function") {
				return false;
			}
			const proto: unknown = Reflect.get(value, "prototype");
			return (
				typeof proto === "object" &&
				proto !== null &&
				"apply" in proto &&
				typeof proto.apply === "function" &&
				"flushPendingStep" in proto &&
				typeof proto.flushPendingStep === "function"
			);
		});
		if (typeof Accumulator !== "function") {
			throw new Error("Expected installed RunInteractionAccumulator constructor");
		}
		const seen: string[] = [];
		const toolCall = { type: "read" as const, args: { path: "README.md" } };
		const accumulator = requireRecord(
			Reflect.construct(Accumulator, [
				{
					onStep({ step }: { step: { message: unknown } }) {
						expect(step.message).toBe(toolCall);
						seen.push("step");
					},
					onDelta({ update }: { update: InteractionUpdate }) {
						expect(update).toMatchObject({ type: "tool-call-completed", modelCallId: "model-call-1" });
						expect(update.type === "tool-call-completed" && update.toolCall).toBe(toolCall);
						seen.push("delta");
					},
				},
			]),
		);
		const applyFn = accumulator["apply"];
		if (typeof applyFn !== "function") {
			throw new Error("Expected apply method on installed accumulator");
		}
		const applyUpdate = (update: InteractionUpdate) => Promise.resolve(Reflect.apply(applyFn, accumulator, [update]));
		await applyUpdate({ type: "tool-call-completed", callId: "tool-1", modelCallId: "model-call-1", toolCall });
		expect(seen).toEqual(["step", "delta"]);
	}, 30_000);

	it("installed TokenUsage transforms compute totalTokens as inputTokens + outputTokens without double-counting cache or reasoning", async () => {
		const usageModule = (await installedCursorModules())("./src/agent/usage-types.ts");
		const fns = Object.values(usageModule).map(requireFunction);
		const [first, second] = OBSERVED_RAW_LOCAL_TURNS;
		const singleWithReasoning = { ...first.usage, reasoningTokens: 2 };

		// Locate toTokenUsage and sumTokenUsage structurally by behavior rather than minified export names.
		const toTokenUsageMatches = fns.filter((fn) => {
			try {
				const probe = fn({ custom: true });
				return typeof probe === "object" && probe !== null && !("custom" in probe);
			} catch {
				return false;
			}
		});
		const sumTokenUsageMatches = fns.filter((fn) => {
			try {
				const result = fn([first.usage, second.usage]);
				return (
					typeof result === "object" &&
					result !== null &&
					"inputTokens" in result &&
					typeof result.inputTokens === "number" &&
					Number.isFinite(result.inputTokens)
				);
			} catch {
				return false;
			}
		});
		expect(toTokenUsageMatches).toHaveLength(1);
		expect(sumTokenUsageMatches).toHaveLength(1);
		const [toTokenUsage] = toTokenUsageMatches;
		const [sumTokenUsage] = sumTokenUsageMatches;
		if (!toTokenUsage || !sumTokenUsage) {
			throw new Error("Expected installed toTokenUsage and sumTokenUsage exports");
		}

		expect(toTokenUsage(singleWithReasoning)).toEqual({
			...singleWithReasoning,
			totalTokens: first.usage.inputTokens + first.usage.outputTokens,
		});
		expect(sumTokenUsage([singleWithReasoning, second.usage])).toEqual({
			inputTokens: first.usage.inputTokens + second.usage.inputTokens,
			outputTokens: first.usage.outputTokens + second.usage.outputTokens,
			cacheReadTokens: first.usage.cacheReadTokens + second.usage.cacheReadTokens,
			cacheWriteTokens: first.usage.cacheWriteTokens + second.usage.cacheWriteTokens,
			reasoningTokens: 2,
			totalTokens:
				first.usage.inputTokens + second.usage.inputTokens + first.usage.outputTokens + second.usage.outputTokens,
		});
	}, 30_000);

	it("maps raw turn-ended and model-call-completed usage with full-prompt partition semantics", () => {
		const model = makeModel();
		const context: Context = {
			systemPrompt: "Be helpful.",
			messages: [{ role: "user", content: "Reply with exactly: A", timestamp: 1 }],
		};

		for (const [index, { usage, expected }] of OBSERVED_RAW_LOCAL_TURNS.entries()) {
			const update = { type: "turn-ended", usage };
			expect(TurnEndedUpdateSchema.safeParse(update).success).toBe(true);
			const turn = readCursorSdkTurnUsageFromUpdate(update);
			expect(turn).toEqual(usage);
			if (!turn) {
				throw new Error("Expected parsed turn-ended usage");
			}
			expect(isCursorSdkUsageSafeForPiMessage(turn, model)).toBe(true);

			const partial = makeAssistantMessage();
			// Stale occupancyFloor must not override fresh LOCAL turn counts.
			applyCursorUsage(partial, model, context, 7, { runtime: "local", turn, occupancyFloor: 100000 });
			expect(partial.usage).toMatchObject(expected);
			expect(partial.usage.input + partial.usage.cacheRead + partial.usage.cacheWrite + partial.usage.output).toBe(
				partial.usage.totalTokens,
			);
			expect(partial.usage.totalTokens).toBe(usage.inputTokens + usage.outputTokens);
			expect(calculateContextTokens(partial.usage)).toBe(partial.usage.totalTokens);

			const modelCallUpdate = { type: "model-call-completed", modelCallId: `call-${index + 1}`, usage };
			expect(ModelCallCompletedUpdateSchema.safeParse(modelCallUpdate).success).toBe(true);
			const modelCallUsage = readCursorSdkModelCallUsageFromUpdate(modelCallUpdate);
			expect(modelCallUsage).toEqual(usage);
			if (!modelCallUsage) {
				throw new Error("Expected parsed model-call usage");
			}
			const modelCallPartial = makeAssistantMessage();
			applyCursorUsage(modelCallPartial, model, context, 7, {
				runtime: "local",
				turn: modelCallUsage,
				occupancyFloor: 100000,
			});
			expect(modelCallPartial.usage).toMatchObject(expected);
		}
	});
});
