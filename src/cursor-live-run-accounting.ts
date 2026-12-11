import type { Context, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { CURSOR_APPROX_CHARS_PER_TOKEN, estimateCursorPromptMessageTokens } from "./context.js";
import {
	addCursorSdkUsage,
	hasValidCursorSdkUsagePartition,
	subtractCursorSdkUsage,
	type CursorSdkTurnUsage,
	type CursorSdkUsageApplyOptions,
} from "./cursor-usage-accounting.js";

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
	nextModelCallSeq: number;
	representedModelCallSeq: number;
	modelCallSeqById: Map<string, number>;
	/** A present key with no usage marks a call whose Pi tool turn already emitted. */
	sdkModelCallUsage: Map<string, { usage: CursorSdkTurnUsage; seq: number; turnIndex: number; coveredByAggregate: boolean } | undefined>;
	/** Calls charged since the last SDK turn-ended event. */
	attributedModelCallSpend?: CursorSdkTurnUsage;
	/** Uncharged per-call partitions and aggregate residuals from ended turns. */
	pendingSpend?: readonly CursorSdkTurnUsage[];
}

export type CursorLiveSdkUsage = Pick<CursorSdkUsageApplyOptions, "turn" | "spend">;

export interface CursorLiveSdkUsageDelivery {
	modelCallIds?: readonly (string | undefined)[];
	/** Consume untaken post-tool model calls at terminal delivery. */
	terminal?: boolean;
	/** Only estimate spend when no later aggregate can arrive for this delivery. */
	estimateMissingSpend?: boolean;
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
		nextModelCallSeq: 1,
		representedModelCallSeq: 0,
		modelCallSeqById: new Map(),
		sdkModelCallUsage: new Map(),
	};
}

export function recordCursorLiveSdkTurnEnded(
	state: CursorLiveRunAccountingState,
	usage?: CursorSdkTurnUsage,
): CursorLiveRunAccountingState {
	const aggregate = usage && hasValidCursorSdkUsagePartition(usage) ? usage : undefined;
	const spend = aggregate ? [...(state.pendingSpend ?? [])] : undefined;
	let attributed = state.attributedModelCallSpend;
	let latestCoveredCall: CursorSdkTurnUsage | undefined;
	for (const call of state.sdkModelCallUsage.values()) {
		if (call?.turnIndex === state.sdkTurnIndex) {
			latestCoveredCall = call.usage;
			if (spend) {
				call.coveredByAggregate = true;
				if (hasValidCursorSdkUsagePartition(call.usage)) {
					spend.push(call.usage);
					attributed = addCursorSdkUsage(attributed, call.usage);
				}
			}
		}
	}
	if (aggregate && spend) {
		const residual = subtractCursorSdkUsage(aggregate, attributed);
		if (residual.inputTokens > 0 || residual.outputTokens > 0) spend.push(residual);
	}
	return {
		...state,
		sdkTurnIndex: state.sdkTurnIndex + 1,
		sdkTurnUsage: state.sdkTurnUsage.kind === "suppressed" ? state.sdkTurnUsage : { kind: "available", usage: latestCoveredCall ?? usage },
		attributedModelCallSpend: undefined,
		pendingSpend: spend ?? state.pendingSpend,
	};
}

export function noteCursorLiveSdkModelCall(
	state: CursorLiveRunAccountingState,
	modelCallId: string,
): number {
	const existing = state.modelCallSeqById.get(modelCallId);
	if (existing !== undefined) return existing;
	const seq = state.nextModelCallSeq;
	state.nextModelCallSeq += 1;
	state.modelCallSeqById.set(modelCallId, seq);
	return seq;
}

export function recordCursorLiveSdkModelCallCompleted(
	state: CursorLiveRunAccountingState,
	modelCallId: string,
	usage: CursorSdkTurnUsage,
): void {
	const seq = noteCursorLiveSdkModelCall(state, modelCallId);
	if (!state.sdkModelCallUsage.has(modelCallId)) {
		state.sdkModelCallUsage.set(modelCallId, {
			usage,
			seq,
			turnIndex: state.sdkTurnIndex,
			coveredByAggregate: false,
		});
	}
}

export function hasRecordedCursorLiveSdkModelCallUsage(
	state: CursorLiveRunAccountingState,
	modelCallId: string,
): boolean {
	return state.sdkModelCallUsage.get(modelCallId) !== undefined;
}

/**
 * Use the latest represented model call for context occupancy; charge every new call or its
 * aggregate exactly once. Mark emitted calls even when the SDK hasn't reported their usage yet.
 */
export function takeCursorLiveSdkTurnUsage(
	state: CursorLiveRunAccountingState,
	{ modelCallIds = [], terminal = false, estimateMissingSpend = false }: CursorLiveSdkUsageDelivery = {},
): {
	state: CursorLiveRunAccountingState;
	usage: CursorLiveSdkUsage;
} {
	const observation = state.sdkTurnUsage;
	let turn: CursorSdkTurnUsage | undefined;
	let spend = state.pendingSpend && [...state.pendingSpend];
	let attributedModelCallSpend = state.attributedModelCallSpend;
	let representedModelCallSeq = state.representedModelCallSeq;
	const chargeCall = (call: { usage: CursorSdkTurnUsage; turnIndex: number; coveredByAggregate: boolean }): void => {
		if (call.coveredByAggregate) {
			spend ??= [];
		} else if (hasValidCursorSdkUsagePartition(call.usage)) {
			(spend ??= []).push(call.usage);
			if (call.turnIndex === state.sdkTurnIndex) attributedModelCallSpend = addCursorSdkUsage(attributedModelCallSpend, call.usage);
		}
	};
	let sawModelCallId = false;
	for (const id of modelCallIds) {
		if (id === undefined) continue;
		sawModelCallId = true;
		const seq = noteCursorLiveSdkModelCall(state, id);
		representedModelCallSeq = Math.max(representedModelCallSeq, seq);
		const call = state.sdkModelCallUsage.get(id);
		state.sdkModelCallUsage.set(id, undefined);
		if (!call) continue;
		turn = call.usage;
		chargeCall(call);
	}
	if (!terminal && !sawModelCallId) {
		representedModelCallSeq = Math.max(representedModelCallSeq, state.nextModelCallSeq - 1);
	}
	if (terminal) {
		let untakenTurn: CursorSdkTurnUsage | undefined;
		for (const [id, call] of state.sdkModelCallUsage) {
			if (!call) continue;
			state.sdkModelCallUsage.set(id, undefined);
			chargeCall(call);
			if (call.seq > representedModelCallSeq) {
				untakenTurn = call.usage;
				representedModelCallSeq = call.seq;
			}
		}
		if (turn === undefined && (observation.kind !== "available" || observation.usage === undefined)) {
			turn = untakenTurn;
		}
	}
	return {
		state: {
			...state,
			sdkTurnUsage: observation.kind === "available" ? { kind: "awaiting" } : { kind: "suppressed" },
			pendingSpend: undefined,
			attributedModelCallSpend,
			representedModelCallSeq,
		},
		usage: {
			turn: turn ?? (observation.kind === "available" ? observation.usage : undefined),
			spend: spend ?? (estimateMissingSpend ? undefined : []),
		},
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
