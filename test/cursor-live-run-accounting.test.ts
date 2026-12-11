import { describe, expect, it } from "vitest";
import type { Context, ToolResultMessage } from "@earendil-works/pi-ai";
import { estimateCursorPromptMessageTokens } from "../src/context.js";
import {
	consumeCursorLiveToolResults,
	createCursorLiveRunAccountingState,
	recordCursorLiveSdkModelCallCompleted,
	recordCursorLiveSdkTurnEnded,
	takeCursorLiveSdkTurnUsage,
	takeCursorLiveTurnInputTokens,
} from "../src/cursor-live-run-accounting.js";
import { applyCursorUsage } from "../src/cursor-usage-accounting.js";
import { makeAssistantMessage, makeContext, makeModel } from "./helpers/pi-harness.js";

const earlierTurn = { inputTokens: 25_432, outputTokens: 612, cacheReadTokens: 24_000, cacheWriteTokens: 123 };
const laterTurn = { inputTokens: 26_044, outputTokens: 95, cacheReadTokens: 25_408, cacheWriteTokens: 0 };
const callA = { inputTokens: 10, outputTokens: 1, cacheReadTokens: 2, cacheWriteTokens: 1 };
const callB = { inputTokens: 19, outputTokens: 2, cacheReadTokens: 4, cacheWriteTokens: 2 };
const aggregate = { inputTokens: 29, outputTokens: 3, cacheReadTokens: 6, cacheWriteTokens: 3 };

function makeToolResult(toolCallId: string, text: string): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId,
		toolName: "read",
		content: [{ type: "text", text }],
		isError: false,
		timestamp: 1,
	};
}

describe("cursor live-run accounting", () => {
	it("counts the original prompt once and consumes matching tool results once", () => {
		const promptInputTokens = 100;
		const matchingFirst = makeToolResult("cursor-replay-run-tool-1", "first result");
		const matchingDuplicate = makeToolResult("cursor-replay-run-tool-1", "duplicate result should not count");
		const matchingSecond = makeToolResult("cursor-replay-run-tool-2", "second result");
		const nonmatching = makeToolResult("other-run-tool-1", "other result");
		const context: Context = {
			systemPrompt: "",
			messages: [
				{ role: "user", content: "Run tools", timestamp: 0 },
				nonmatching,
				matchingFirst,
				matchingDuplicate,
				matchingSecond,
			],
		};

		const firstConsumption = consumeCursorLiveToolResults(
			createCursorLiveRunAccountingState(promptInputTokens),
			context,
			(toolResult) => toolResult.toolCallId.startsWith("cursor-replay-run-"),
		);
		const expectedToolResultInput = estimateCursorPromptMessageTokens(matchingFirst) + estimateCursorPromptMessageTokens(matchingSecond);

		expect(firstConsumption.toolCallIds).toEqual([matchingFirst.toolCallId, matchingSecond.toolCallId]);
		expect(firstConsumption.toolResults).toEqual([matchingFirst, matchingSecond]);
		expect(firstConsumption.toolResultInputTokens).toBe(expectedToolResultInput);
		expect(firstConsumption.state.consumedToolResultIds.has(nonmatching.toolCallId)).toBe(false);

		const firstTurn = takeCursorLiveTurnInputTokens(firstConsumption.state, firstConsumption.toolResultInputTokens);
		expect(firstTurn.sessionInputTokens).toBe(promptInputTokens + expectedToolResultInput);

		const secondConsumption = consumeCursorLiveToolResults(
			firstTurn.state,
			context,
			(toolResult) => toolResult.toolCallId.startsWith("cursor-replay-run-"),
		);
		const secondTurn = takeCursorLiveTurnInputTokens(secondConsumption.state, secondConsumption.toolResultInputTokens);

		expect(secondConsumption.toolCallIds).toEqual([]);
		expect(secondConsumption.toolResultInputTokens).toBe(0);
		expect(secondTurn.sessionInputTokens).toBe(0);
	});

	it("takes the latest ended SDK turn usage once", () => {
		const state = recordCursorLiveSdkTurnEnded(
			recordCursorLiveSdkTurnEnded(createCursorLiveRunAccountingState(100), earlierTurn),
			laterTurn,
		);

		const first = takeCursorLiveSdkTurnUsage(state);
		const second = takeCursorLiveSdkTurnUsage(first.state);

		expect(first.usage.turn).toEqual(laterTurn);
		expect(second.usage.turn).toBeUndefined();
	});

	it("keeps attributing later SDK usage after a turn ends without usage", () => {
		const unreported = takeCursorLiveSdkTurnUsage(recordCursorLiveSdkTurnEnded(createCursorLiveRunAccountingState(100)));
		const next = takeCursorLiveSdkTurnUsage(recordCursorLiveSdkTurnEnded(unreported.state, laterTurn));

		expect(unreported.usage.turn).toBeUndefined();
		expect(next.usage.turn).toEqual(laterTurn);
	});

	it("only attributes usage to the tool turn with the matching model call", () => {
		const state = createCursorLiveRunAccountingState(100);
		recordCursorLiveSdkModelCallCompleted(state, "step-2", laterTurn);
		recordCursorLiveSdkModelCallCompleted(state, "step-1", earlierTurn);

		const first = takeCursorLiveSdkTurnUsage(state, { modelCallIds: ["step-1"] });
		expect(first.usage.turn).toEqual(earlierTurn);
		const second = takeCursorLiveSdkTurnUsage(first.state, { modelCallIds: ["step-2"] });
		expect(second.usage.turn).toEqual(laterTurn);
		expect(takeCursorLiveSdkTurnUsage(second.state, { modelCallIds: ["step-2"] }).usage.turn).toBeUndefined();
	});

	it("discards a step 1 completion that arrives after its tool turn timed out", () => {
		const first = takeCursorLiveSdkTurnUsage(createCursorLiveRunAccountingState(100), { modelCallIds: ["step-1"] });
		expect(first.usage.turn).toBeUndefined();

		recordCursorLiveSdkModelCallCompleted(first.state, "step-1", earlierTurn);
		expect(first.state.sdkModelCallUsage.get("step-1")).toBeUndefined();
		const second = takeCursorLiveSdkTurnUsage(first.state, { modelCallIds: ["step-2"] });
		expect(second.usage.turn).toBeUndefined();
	});

	it("prices a late aggregate once, leaving the earlier estimated occupancy uncharged", () => {
		const model = { ...makeModel(), cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } };
		const context = makeContext();
		const first = takeCursorLiveSdkTurnUsage(createCursorLiveRunAccountingState(100), { modelCallIds: ["a"] });
		const toolTurn = makeAssistantMessage();
		applyCursorUsage(toolTurn, model, context, 100, { runtime: "local", ...first.usage });
		expect(toolTurn.usage.input).toBeGreaterThanOrEqual(100);
		expect(toolTurn.usage.cost.total).toBe(0);

		recordCursorLiveSdkModelCallCompleted(first.state, "a", callA);
		const ended = recordCursorLiveSdkTurnEnded(first.state, callA);
		const second = takeCursorLiveSdkTurnUsage(ended, { estimateMissingSpend: true });
		expect(second.usage).toEqual({ turn: undefined, spend: [callA] });
		const stopTurn = makeAssistantMessage();
		applyCursorUsage(stopTurn, model, context, 0, { runtime: "local", ...second.usage });
		expect(toolTurn.usage.cost.total + stopTurn.usage.cost.total).toBeCloseTo(19 / 1_000_000, 12);
	});

	it("separates aggregate spend from the covered model call's occupancy", () => {
		const state = createCursorLiveRunAccountingState(100);
		recordCursorLiveSdkModelCallCompleted(state, "step-1", callA);
		const taken = takeCursorLiveSdkTurnUsage(recordCursorLiveSdkTurnEnded(state, aggregate), { modelCallIds: ["step-1"] });
		expect(taken.usage).toEqual({ turn: callA, spend: [callA, callB] });
		expect(takeCursorLiveSdkTurnUsage(taken.state, { modelCallIds: ["step-1"] }).usage.turn).toBeUndefined();
	});

	it.each([false, true])("does not count aggregate and constituent calls twice across drains (aggregate first: %s)", (aggregateFirst) => {
		let state = createCursorLiveRunAccountingState(100);
		recordCursorLiveSdkModelCallCompleted(state, "a", callA);
		recordCursorLiveSdkModelCallCompleted(state, "b", callB);
		if (aggregateFirst) state = recordCursorLiveSdkTurnEnded(state, aggregate);

		const first = takeCursorLiveSdkTurnUsage(state, { modelCallIds: ["a"] });
		state = aggregateFirst ? first.state : recordCursorLiveSdkTurnEnded(first.state, aggregate);
		const second = takeCursorLiveSdkTurnUsage(state, { modelCallIds: ["b"] });
		expect(first.usage).toEqual({ turn: callA, spend: aggregateFirst ? [callA, callB] : [callA] });
		expect(second.usage).toEqual({ turn: callB, spend: aggregateFirst ? [] : [callB] });
	});

	it("attributes every distinct model call in a batch and keeps the latest occupancy", () => {
		const state = createCursorLiveRunAccountingState(100);
		recordCursorLiveSdkModelCallCompleted(state, "a", callA);
		recordCursorLiveSdkModelCallCompleted(state, "b", callB);
		const taken = takeCursorLiveSdkTurnUsage(state, { modelCallIds: ["a", "b", "b"] });
		expect(taken.usage).toEqual({ turn: callB, spend: [callA, callB] });
		const ended = recordCursorLiveSdkTurnEnded(taken.state, aggregate);
		expect(takeCursorLiveSdkTurnUsage(ended, { estimateMissingSpend: true }).usage).toEqual({ turn: undefined, spend: [] });
	});

	it("does not treat late aggregates as occupancy after emitting a split turn", () => {
		let state = takeCursorLiveSdkTurnUsage(createCursorLiveRunAccountingState(100)).state;

		for (const lateTurns of [[earlierTurn], [undefined, laterTurn], [laterTurn, earlierTurn]]) {
			for (const usage of lateTurns) state = recordCursorLiveSdkTurnEnded(state, usage);
			const taken = takeCursorLiveSdkTurnUsage(state);
			expect(taken.usage.turn).toBeUndefined();
			state = taken.state;
		}
	});

	it.each([false, true])("uses an untaken trailing model call for terminal stop occupancy and charges it once (with aggregate: %s)", (withAggregate) => {
		let state = createCursorLiveRunAccountingState(100);
		recordCursorLiveSdkModelCallCompleted(state, "tool-step", callA);
		const toolDelivery = takeCursorLiveSdkTurnUsage(state, { modelCallIds: ["tool-step"] });
		expect(toolDelivery.usage).toEqual({ turn: callA, spend: [callA] });

		state = toolDelivery.state;
		recordCursorLiveSdkModelCallCompleted(state, "stop-step", callB);
		if (withAggregate) state = recordCursorLiveSdkTurnEnded(state, aggregate);

		const stopDelivery = takeCursorLiveSdkTurnUsage(state, { terminal: true, estimateMissingSpend: true });
		expect(stopDelivery.usage).toEqual({ turn: callB, spend: [callB] });
		expect(takeCursorLiveSdkTurnUsage(stopDelivery.state, { terminal: true }).usage).toEqual({
			turn: undefined,
			spend: [],
		});
	});

	it("does not regress terminal occupancy to an untaken call from before a later taken tool step", () => {
		let state = createCursorLiveRunAccountingState(100);
		// Bridge tool turn emitted before its model-call-completed arrived.
		state = takeCursorLiveSdkTurnUsage(state).state;
		recordCursorLiveSdkModelCallCompleted(state, "bridge-step", callA);
		recordCursorLiveSdkModelCallCompleted(state, "native-step", callB);

		const nativeDelivery = takeCursorLiveSdkTurnUsage(state, { modelCallIds: ["native-step"] });
		expect(nativeDelivery.usage).toEqual({ turn: callB, spend: [callB] });

		const stopDelivery = takeCursorLiveSdkTurnUsage(nativeDelivery.state, { terminal: true, estimateMissingSpend: true });
		expect(stopDelivery.usage).toEqual({ turn: undefined, spend: [callA] });
	});

	it.each([false, true])("keeps completion order when both tool and stop samples arrive before the first take (with aggregate: %s)", (withAggregate) => {
		let state = createCursorLiveRunAccountingState(100);
		recordCursorLiveSdkModelCallCompleted(state, "tool-step", callA);
		recordCursorLiveSdkModelCallCompleted(state, "stop-step", callB);
		if (withAggregate) state = recordCursorLiveSdkTurnEnded(state, aggregate);

		const toolDelivery = takeCursorLiveSdkTurnUsage(state, { modelCallIds: ["tool-step"] });
		expect(toolDelivery.usage).toEqual({
			turn: callA,
			spend: withAggregate ? [callA, callB] : [callA],
		});

		const stopDelivery = takeCursorLiveSdkTurnUsage(toolDelivery.state, { terminal: true, estimateMissingSpend: true });
		expect(stopDelivery.usage).toEqual({
			turn: callB,
			spend: withAggregate ? [] : [callB],
		});
	});

	it("does not regress terminal occupancy when a later tool step timed out without a sample", () => {
		let state = createCursorLiveRunAccountingState(100);
		state = takeCursorLiveSdkTurnUsage(state).state;
		recordCursorLiveSdkModelCallCompleted(state, "bridge-step", callA);

		const timedOutNative = takeCursorLiveSdkTurnUsage(state, { modelCallIds: ["native-timeout"] });
		expect(timedOutNative.usage).toEqual({ turn: undefined, spend: [] });

		const stopDelivery = takeCursorLiveSdkTurnUsage(timedOutNative.state, { terminal: true, estimateMissingSpend: true });
		expect(stopDelivery.usage).toEqual({ turn: undefined, spend: [callA] });
	});
});
