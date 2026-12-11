import type { Context, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { CURSOR_APPROX_CHARS_PER_TOKEN, estimateCursorPromptMessageTokens } from "./context.js";
import { addCursorSdkUsage, subtractCursorSdkUsage, type CursorSdkTurnUsage } from "./cursor-usage-accounting.js";

/**
 * SDK usage for the next emitted Pi turn; an ended SDK turn may omit usage. Suppression lasts for the
 * rest of the run because, once a Pi turn is emitted before its SDK turn ended, later turn-ended usage
 * describes an already emitted turn.
 */
type CursorLiveSdkTurnUsageObservation =
	| { kind: "awaiting" }
	| { kind: "available"; usage?: CursorSdkTurnUsage }
	| { kind: "suppressed" };

export interface CursorLiveRunAccountingState {
	promptInputTokens: number;
	promptInputTokensReported: boolean;
	consumedToolResultIds: ReadonlySet<string>;
	sdkTurnUsage: CursorLiveSdkTurnUsageObservation;
	sdkTurnIndex: number;
	/** A present key with no usage marks a call whose Pi tool turn already emitted. */
	sdkModelCallUsage: Map<string, { usage: CursorSdkTurnUsage; turnIndex: number; coveredByAggregate: boolean } | undefined>;
	/** Calls charged since the last SDK turn-ended event, and any remaining uncharged aggregates. */
	attributedModelCallSpend?: CursorSdkTurnUsage;
	pendingAggregateSpend?: CursorSdkTurnUsage;
}

export interface CursorLiveSdkUsage {
	turn?: CursorSdkTurnUsage;
	spend?: CursorSdkTurnUsage;
}

export interface CursorLiveToolResultConsumption {
	state: CursorLiveRunAccountingState;
	toolResults: ToolResultMessage[];
	toolResultInputTokens: number;
	toolCallIds: string[];
}

export function createCursorLiveRunAccountingState(promptInputTokens: number): CursorLiveRunAccountingState {
	return {
		promptInputTokens,
		promptInputTokensReported: false,
		consumedToolResultIds: new Set(),
		sdkTurnUsage: { kind: "awaiting" },
		sdkTurnIndex: 0,
		sdkModelCallUsage: new Map(),
	};
}

export function recordCursorLiveSdkTurnEnded(
	state: CursorLiveRunAccountingState,
	usage?: CursorSdkTurnUsage,
): CursorLiveRunAccountingState {
	let latestCoveredCall: CursorSdkTurnUsage | undefined;
	for (const call of state.sdkModelCallUsage.values()) {
		if (call?.turnIndex === state.sdkTurnIndex) {
			latestCoveredCall = call.usage;
			if (usage) call.coveredByAggregate = true;
		}
	}
	return {
		...state,
		sdkTurnIndex: state.sdkTurnIndex + 1,
		sdkTurnUsage: state.sdkTurnUsage.kind === "suppressed" ? state.sdkTurnUsage : { kind: "available", usage: latestCoveredCall ?? usage },
		attributedModelCallSpend: undefined,
		pendingAggregateSpend: usage
			? addCursorSdkUsage(state.pendingAggregateSpend, subtractCursorSdkUsage(usage, state.attributedModelCallSpend))
			: state.pendingAggregateSpend,
	};
}

export function recordCursorLiveSdkModelCallCompleted(
	state: CursorLiveRunAccountingState,
	modelCallId: string,
	usage: CursorSdkTurnUsage,
): void {
	if (!state.sdkModelCallUsage.has(modelCallId)) {
		state.sdkModelCallUsage.set(modelCallId, { usage, turnIndex: state.sdkTurnIndex, coveredByAggregate: false });
	}
}

/**
 * Use the latest represented model call for context occupancy; charge every new call or its
 * aggregate exactly once. Mark emitted calls even when the SDK hasn't reported their usage yet.
 */
export function takeCursorLiveSdkTurnUsage(
	state: CursorLiveRunAccountingState,
	modelCallIds: readonly (string | undefined)[] = [],
): {
	state: CursorLiveRunAccountingState;
	usage: CursorLiveSdkUsage;
} {
	const observation = state.sdkTurnUsage;
	let turn: CursorSdkTurnUsage | undefined;
	let spend = state.pendingAggregateSpend;
	let attributedModelCallSpend = state.attributedModelCallSpend;
	for (const id of modelCallIds) {
		if (id === undefined) continue;
		const call = state.sdkModelCallUsage.get(id);
		state.sdkModelCallUsage.set(id, undefined);
		if (!call) continue;
		turn = call.usage;
		if (!call.coveredByAggregate) {
			spend = addCursorSdkUsage(spend, call.usage);
			if (call.turnIndex === state.sdkTurnIndex) attributedModelCallSpend = addCursorSdkUsage(attributedModelCallSpend, call.usage);
		} else if (!spend) {
			spend = subtractCursorSdkUsage(call.usage, call.usage);
		}
	}
	return {
		state: {
			...state,
			sdkTurnUsage: observation.kind === "available" ? { kind: "awaiting" } : { kind: "suppressed" },
			pendingAggregateSpend: undefined,
			attributedModelCallSpend,
		},
		usage: { turn: turn ?? (observation.kind === "available" ? observation.usage : undefined), spend },
	};
}

function asToolResultMessage(message: Message): ToolResultMessage | undefined {
	return message.role === "toolResult" ? message : undefined;
}

export function consumeCursorLiveToolResults(
	state: CursorLiveRunAccountingState,
	context: Context,
	isMatchingToolResult: (toolResult: ToolResultMessage) => boolean,
): CursorLiveToolResultConsumption {
	const consumedToolResultIds = new Set(state.consumedToolResultIds);
	const toolResults: ToolResultMessage[] = [];
	let toolResultInputTokens = 0;

	for (const message of context.messages) {
		const toolResult = asToolResultMessage(message);
		if (!toolResult) continue;
		if (consumedToolResultIds.has(toolResult.toolCallId)) continue;
		if (!isMatchingToolResult(toolResult)) continue;
		consumedToolResultIds.add(toolResult.toolCallId);
		toolResults.push(toolResult);
		toolResultInputTokens += estimateCursorPromptMessageTokens(toolResult, { charsPerToken: CURSOR_APPROX_CHARS_PER_TOKEN });
	}

	return {
		state: { ...state, consumedToolResultIds },
		toolResults,
		toolResultInputTokens,
		toolCallIds: toolResults.map((toolResult) => toolResult.toolCallId),
	};
}

export function takeCursorLiveTurnInputTokens(
	state: CursorLiveRunAccountingState,
	toolResultInputTokens: number,
): { state: CursorLiveRunAccountingState; sessionInputTokens: number } {
	const promptInputTokens = state.promptInputTokensReported ? 0 : state.promptInputTokens;
	return {
		state: state.promptInputTokensReported ? state : { ...state, promptInputTokensReported: true },
		sessionInputTokens: promptInputTokens + toolResultInputTokens,
	};
}
