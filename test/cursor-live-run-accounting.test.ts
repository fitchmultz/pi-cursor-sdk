import { describe, expect, it } from "vitest";
import type { Context, ToolResultMessage } from "@earendil-works/pi-ai";
import { estimateCursorPromptMessageTokens } from "../src/context.js";
import {
	consumeCursorLiveToolResults,
	createCursorLiveRunAccountingState,
	CursorLiveSdkUsageLedger,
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
		const expectedToolResultInput =
			estimateCursorPromptMessageTokens(matchingFirst) + estimateCursorPromptMessageTokens(matchingSecond);

		expect(firstConsumption.toolCallIds).toEqual([matchingFirst.toolCallId, matchingSecond.toolCallId]);
		expect(firstConsumption.toolResults).toEqual([matchingFirst, matchingSecond]);
		expect(firstConsumption.toolResultInputTokens).toBe(expectedToolResultInput);
		expect(firstConsumption.state.consumedToolResultIds.has(nonmatching.toolCallId)).toBe(false);

		const firstTurn = takeCursorLiveTurnInputTokens(firstConsumption.state, firstConsumption.toolResultInputTokens);
		expect(firstTurn.sessionInputTokens).toBe(promptInputTokens + expectedToolResultInput);

		const secondConsumption = consumeCursorLiveToolResults(firstTurn.state, context, (toolResult) =>
			toolResult.toolCallId.startsWith("cursor-replay-run-"),
		);
		const secondTurn = takeCursorLiveTurnInputTokens(secondConsumption.state, secondConsumption.toolResultInputTokens);

		expect(secondConsumption.toolCallIds).toEqual([]);
		expect(secondConsumption.toolResultInputTokens).toBe(0);
		expect(secondTurn.sessionInputTokens).toBe(0);
	});

	it("takes the latest ended SDK turn usage once and transfers every uncharged partition", () => {
		const ledger = new CursorLiveSdkUsageLedger();
		ledger.recordTurnEnded(earlierTurn);
		ledger.recordTurnEnded(laterTurn);
		const first = ledger.takeUsage();
		expect(ledger.takeUsage().turn).toBeUndefined();
		expect(first).toEqual({ turn: laterTurn, spend: { kind: "charge", entries: [earlierTurn, laterTurn] } });
	});

	it("keeps attributing later SDK usage after a turn ends without usage", () => {
		const ledger = new CursorLiveSdkUsageLedger();
		ledger.recordTurnEnded();
		expect(ledger.takeUsage().turn).toBeUndefined();
		ledger.recordTurnEnded(laterTurn);
		expect(ledger.takeUsage().turn).toEqual(laterTurn);
	});

	it("does not subtract a prior turn's unaggregated call from the next aggregate", () => {
		const ledger = new CursorLiveSdkUsageLedger();
		ledger.recordModelCallCompleted("prior", callA);
		ledger.recordTurnEnded();
		ledger.recordModelCallCompleted("current", callB);
		expect(ledger.takeUsage({ modelCallIds: ["prior"] }).spend).toEqual({ kind: "charge", entries: [callA] });
		ledger.recordTurnEnded(aggregate);
		expect(ledger.takeUsage({ modelCallIds: ["current"] }).spend).toEqual({ kind: "charge", entries: [callB, callA] });
	});

	it("only attributes usage to the tool turn with the matching model call", () => {
		const ledger = new CursorLiveSdkUsageLedger();
		ledger.recordModelCallCompleted("step-2", laterTurn);
		ledger.recordModelCallCompleted("step-1", earlierTurn);
		expect(ledger.takeUsage({ modelCallIds: ["step-1"] }).turn).toEqual(earlierTurn);
		expect(ledger.takeUsage({ modelCallIds: ["step-2"] }).turn).toEqual(laterTurn);
		expect(ledger.takeUsage({ modelCallIds: ["step-2"] }).turn).toBeUndefined();
	});

	it("discards a completion after its tool turn timed out without suppressing the same ID on another run", () => {
		const ledger = new CursorLiveSdkUsageLedger();
		const other = new CursorLiveSdkUsageLedger();
		const delivery = { modelCallIds: ["step-1"] };
		expect(ledger.takeUsage(delivery).turn).toBeUndefined();
		ledger.recordModelCallCompleted("step-1", earlierTurn);
		other.recordModelCallCompleted("step-1", laterTurn);
		expect(ledger.takeUsage(delivery)).toEqual({ turn: undefined, spend: { kind: "charge", entries: [] } });
		expect(other.takeUsage(delivery).turn).toEqual(laterTurn);
	});

	it("estimates missing spend only on final delivery and never estimates a reported zero", () => {
		const ledger = new CursorLiveSdkUsageLedger();
		expect(ledger.takeUsage().spend).toEqual({ kind: "charge", entries: [] });
		expect(ledger.takeUsage({ estimateMissingSpend: true }).spend).toEqual({ kind: "estimate" });
		ledger.recordTurnEnded({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
		expect(ledger.takeUsage({ estimateMissingSpend: true }).spend).toEqual({ kind: "charge", entries: [] });
	});

	it("prices a late aggregate once, leaving the earlier estimated occupancy uncharged", () => {
		const model = { ...makeModel(), cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } };
		const context = makeContext();
		const ledger = new CursorLiveSdkUsageLedger();
		const first = ledger.takeUsage({ modelCallIds: ["a"] });
		const toolTurn = makeAssistantMessage();
		applyCursorUsage(toolTurn, model, context, 100, { runtime: "local", ...first });
		expect(toolTurn.usage.input).toBeGreaterThanOrEqual(100);
		expect(toolTurn.usage.cost.total).toBe(0);

		ledger.recordModelCallCompleted("a", callA);
		ledger.recordTurnEnded(callA);
		const second = ledger.takeUsage({ estimateMissingSpend: true });
		expect(second).toEqual({ turn: undefined, spend: { kind: "charge", entries: [callA] } });
		const stopTurn = makeAssistantMessage();
		applyCursorUsage(stopTurn, model, context, 0, { runtime: "local", ...second });
		expect(toolTurn.usage.cost.total + stopTurn.usage.cost.total).toBeCloseTo(19 / 1_000_000, 12);
	});

	it("separates aggregate spend from the covered model call's occupancy", () => {
		const ledger = new CursorLiveSdkUsageLedger();
		ledger.recordModelCallCompleted("step-1", callA);
		ledger.recordTurnEnded(aggregate);
		const delivery = { modelCallIds: ["step-1"] };
		expect(ledger.takeUsage(delivery)).toEqual({ turn: callA, spend: { kind: "charge", entries: [callA, callB] } });
		expect(ledger.takeUsage(delivery).turn).toBeUndefined();
	});

	it.each([false, true])(
		"does not count aggregate and constituent calls twice across drains (aggregate first: %s)",
		(aggregateFirst) => {
			const ledger = new CursorLiveSdkUsageLedger();
			ledger.recordModelCallCompleted("a", callA);
			ledger.recordModelCallCompleted("b", callB);
			if (aggregateFirst) {
				ledger.recordTurnEnded(aggregate);
			}

			const first = ledger.takeUsage({ modelCallIds: ["a"] });
			if (!aggregateFirst) {
				ledger.recordTurnEnded(aggregate);
			}
			const second = ledger.takeUsage({ modelCallIds: ["b"], estimateMissingSpend: true });
			expect(first).toEqual({
				turn: callA,
				spend: { kind: "charge", entries: aggregateFirst ? [callA, callB] : [callA] },
			});
			expect(second).toEqual({ turn: callB, spend: { kind: "charge", entries: aggregateFirst ? [] : [callB] } });
		},
	);

	it("attributes every distinct model call in a batch and keeps the latest occupancy", () => {
		const ledger = new CursorLiveSdkUsageLedger();
		ledger.recordModelCallCompleted("a", callA);
		ledger.recordModelCallCompleted("b", callB);
		const taken = ledger.takeUsage({ modelCallIds: ["a", "b", "b"] });
		expect(taken).toEqual({ turn: callB, spend: { kind: "charge", entries: [callA, callB] } });
		ledger.recordTurnEnded(aggregate);
		expect(ledger.takeUsage({ estimateMissingSpend: true })).toEqual({
			turn: undefined,
			spend: { kind: "charge", entries: [] },
		});
	});

	it("does not treat late aggregates as occupancy after emitting a split turn", () => {
		const ledger = new CursorLiveSdkUsageLedger();
		ledger.takeUsage();
		for (const lateTurns of [[earlierTurn], [undefined, laterTurn], [laterTurn, earlierTurn]]) {
			for (const usage of lateTurns) {
				ledger.recordTurnEnded(usage);
			}
			expect(ledger.takeUsage().turn).toBeUndefined();
		}
	});

	it.each([false, true])(
		"uses an untaken trailing model call for terminal stop occupancy and charges it once (with aggregate: %s)",
		(withAggregate) => {
			const ledger = new CursorLiveSdkUsageLedger();
			ledger.recordModelCallCompleted("tool-step", callA);
			expect(ledger.takeUsage({ modelCallIds: ["tool-step"] })).toEqual({
				turn: callA,
				spend: { kind: "charge", entries: [callA] },
			});

			ledger.recordModelCallCompleted("stop-step", callB);
			if (withAggregate) {
				ledger.recordTurnEnded(aggregate);
			}

			expect(ledger.takeUsage({ terminal: true, estimateMissingSpend: true })).toEqual({
				turn: callB,
				spend: { kind: "charge", entries: [callB] },
			});
			expect(ledger.takeUsage({ terminal: true })).toEqual({
				turn: undefined,
				spend: { kind: "charge", entries: [] },
			});
		},
	);

	it("does not regress terminal occupancy to an untaken call from before a later taken tool step", () => {
		const ledger = new CursorLiveSdkUsageLedger();
		// Bridge tool turn emitted before its model-call-completed arrived.
		ledger.takeUsage();
		ledger.recordModelCallCompleted("bridge-step", callA);
		ledger.recordModelCallCompleted("native-step", callB);

		expect(ledger.takeUsage({ modelCallIds: ["native-step"] })).toEqual({
			turn: callB,
			spend: { kind: "charge", entries: [callB] },
		});

		expect(ledger.takeUsage({ terminal: true, estimateMissingSpend: true })).toEqual({
			turn: undefined,
			spend: { kind: "charge", entries: [callA] },
		});
	});

	it.each([false, true])(
		"keeps completion order when both tool and stop samples arrive before the first take (with aggregate: %s)",
		(withAggregate) => {
			const ledger = new CursorLiveSdkUsageLedger();
			ledger.recordModelCallCompleted("tool-step", callA);
			ledger.recordModelCallCompleted("stop-step", callB);
			if (withAggregate) {
				ledger.recordTurnEnded(aggregate);
			}

			expect(ledger.takeUsage({ modelCallIds: ["tool-step"] })).toEqual({
				turn: callA,
				spend: { kind: "charge", entries: withAggregate ? [callA, callB] : [callA] },
			});

			expect(ledger.takeUsage({ terminal: true, estimateMissingSpend: true })).toEqual({
				turn: callB,
				spend: { kind: "charge", entries: withAggregate ? [] : [callB] },
			});
		},
	);

	it("does not regress terminal occupancy when a later tool step timed out without a sample", () => {
		const ledger = new CursorLiveSdkUsageLedger();
		ledger.takeUsage();
		ledger.recordModelCallCompleted("bridge-step", callA);

		expect(ledger.takeUsage({ modelCallIds: ["native-timeout"] })).toEqual({
			turn: undefined,
			spend: { kind: "charge", entries: [] },
		});

		expect(ledger.takeUsage({ terminal: true, estimateMissingSpend: true })).toEqual({
			turn: undefined,
			spend: { kind: "charge", entries: [callA] },
		});
	});
});
