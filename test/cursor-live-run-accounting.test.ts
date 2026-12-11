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

const earlierTurn = { inputTokens: 25_432, outputTokens: 612, cacheReadTokens: 24_000, cacheWriteTokens: 123 };
const laterTurn = { inputTokens: 26_044, outputTokens: 95, cacheReadTokens: 25_408, cacheWriteTokens: 0 };
const callA = { inputTokens: 10, outputTokens: 1, cacheReadTokens: 2, cacheWriteTokens: 1 };
const callB = { inputTokens: 19, outputTokens: 2, cacheReadTokens: 4, cacheWriteTokens: 2 };
const aggregate = { inputTokens: 29, outputTokens: 3, cacheReadTokens: 6, cacheWriteTokens: 3 };
const noSpend = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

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

		const first = takeCursorLiveSdkTurnUsage(state, ["step-1"]);
		expect(first.usage.turn).toEqual(earlierTurn);
		const second = takeCursorLiveSdkTurnUsage(first.state, ["step-2"]);
		expect(second.usage.turn).toEqual(laterTurn);
		expect(takeCursorLiveSdkTurnUsage(second.state, ["step-2"]).usage.turn).toBeUndefined();
	});

	it("discards a step 1 completion that arrives after its tool turn timed out", () => {
		const first = takeCursorLiveSdkTurnUsage(createCursorLiveRunAccountingState(100), ["step-1"]);
		expect(first.usage.turn).toBeUndefined();

		recordCursorLiveSdkModelCallCompleted(first.state, "step-1", earlierTurn);
		expect(first.state.sdkModelCallUsage.get("step-1")).toBeUndefined();
		const second = takeCursorLiveSdkTurnUsage(first.state, ["step-2"]);
		expect(second.usage.turn).toBeUndefined();
	});

	it("separates aggregate spend from the covered model call's occupancy", () => {
		const state = createCursorLiveRunAccountingState(100);
		recordCursorLiveSdkModelCallCompleted(state, "step-1", earlierTurn);
		const taken = takeCursorLiveSdkTurnUsage(recordCursorLiveSdkTurnEnded(state, laterTurn), ["step-1"]);
		expect(taken.usage).toEqual({ turn: earlierTurn, spend: laterTurn });
		expect(takeCursorLiveSdkTurnUsage(taken.state, ["step-1"]).usage.turn).toBeUndefined();
	});

	it.each([false, true])("does not count aggregate and constituent calls twice across drains (aggregate first: %s)", (aggregateFirst) => {
		let state = createCursorLiveRunAccountingState(100);
		recordCursorLiveSdkModelCallCompleted(state, "a", callA);
		recordCursorLiveSdkModelCallCompleted(state, "b", callB);
		if (aggregateFirst) state = recordCursorLiveSdkTurnEnded(state, aggregate);

		const first = takeCursorLiveSdkTurnUsage(state, ["a"]);
		state = aggregateFirst ? first.state : recordCursorLiveSdkTurnEnded(first.state, aggregate);
		const second = takeCursorLiveSdkTurnUsage(state, ["b"]);
		expect(first.usage).toEqual({ turn: callA, spend: aggregateFirst ? aggregate : callA });
		expect(second.usage).toEqual({ turn: callB, spend: aggregateFirst ? noSpend : callB });
	});

	it("attributes every distinct model call in a batch and keeps the latest occupancy", () => {
		const state = createCursorLiveRunAccountingState(100);
		recordCursorLiveSdkModelCallCompleted(state, "a", callA);
		recordCursorLiveSdkModelCallCompleted(state, "b", callB);
		const taken = takeCursorLiveSdkTurnUsage(state, ["a", "b", "b"]);
		expect(taken.usage).toEqual({ turn: callB, spend: aggregate });
		const ended = recordCursorLiveSdkTurnEnded(taken.state, aggregate);
		expect(takeCursorLiveSdkTurnUsage(ended).usage).toEqual({ turn: undefined, spend: noSpend });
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
});
