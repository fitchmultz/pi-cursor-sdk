import type { Context, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { CURSOR_APPROX_CHARS_PER_TOKEN, estimateCursorPromptMessageTokens } from "./context.js";
import {
	addCursorSdkUsage,
	hasValidCursorSdkUsagePartition,
	subtractCursorSdkUsage,
	type CursorSdkSpend,
	type CursorSdkTurnUsage,
} from "./cursor-usage-accounting.js";

/**
 * SDK usage for the next emitted Pi turn; an ended SDK turn may omit usage. Suppression lasts for the
 * rest of the run because, once a Pi turn is emitted before its SDK turn ended, later turn-ended usage
 * describes an already emitted turn.
 */
type CursorLiveSdkTurnUsageObservation =
	| { kind: "awaiting" }
	| { kind: "available"; usage?: CursorSdkTurnUsage | undefined }
	| { kind: "suppressed" };

export interface CursorLiveRunAccountingState {
	promptInputTokens: number;
	promptInputTokensReported: boolean;
	consumedToolResultIds: ReadonlySet<string>;
}

export interface CursorLiveSdkUsage {
	turn?: CursorSdkTurnUsage | undefined;
	spend: CursorSdkSpend;
}

export interface CursorLiveSdkUsageDelivery {
	modelCallIds?: readonly string[];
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
	};
}

interface ModelCall {
	readonly usage: CursorSdkTurnUsage;
	readonly seq: number;
	coveredByAggregate: boolean;
}

const ZERO_USAGE: CursorSdkTurnUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

/** Owned by one live run. Mutable SDK events never enter the prompt accounting snapshots. */
export class CursorLiveSdkUsageLedger {
	private nextSeq = 1;
	private representedSeq = 0;
	private readonly seqById = new Map<string, number>();
	private readonly calls = new Map<string, ModelCall | "emitted">();
	private readonly currentCalls = new Set<ModelCall>();
	private observation: CursorLiveSdkTurnUsageObservation = { kind: "awaiting" };
	private attributed = ZERO_USAGE;
	private pendingSpend: CursorSdkSpend = { kind: "estimate" };

	get hasUntakenTurn(): boolean {
		return this.observation.kind === "available";
	}

	noteModelCall(id: string): number {
		const existing = this.seqById.get(id);
		if (existing !== undefined) {
			return existing;
		}
		const seq = this.nextSeq;
		this.nextSeq += 1;
		this.seqById.set(id, seq);
		return seq;
	}

	hasRecordedModelCallUsage(id: string): boolean {
		const call = this.calls.get(id);
		return call !== undefined && call !== "emitted";
	}

	recordModelCallCompleted(id: string, usage: CursorSdkTurnUsage): void {
		const seq = this.noteModelCall(id);
		if (this.calls.has(id)) {
			return;
		}
		const call: ModelCall = { usage, seq, coveredByAggregate: false };
		this.calls.set(id, call);
		this.currentCalls.add(call);
	}

	/** A known charge, including zero, rules out fallback pricing for this delivery. */
	private ensureCharge(): CursorSdkTurnUsage[] {
		if (this.pendingSpend.kind === "estimate") {
			this.pendingSpend = { kind: "charge", entries: [] };
		}
		return this.pendingSpend.entries;
	}

	recordTurnEnded(usage?: CursorSdkTurnUsage): void {
		const aggregate = usage && hasValidCursorSdkUsagePartition(usage) ? usage : undefined;
		let latest = usage;
		for (const call of this.currentCalls) {
			latest = call.usage;
			if (!aggregate) {
				continue;
			}
			call.coveredByAggregate = true;
			if (hasValidCursorSdkUsagePartition(call.usage)) {
				this.ensureCharge().push(call.usage);
				this.attributed = addCursorSdkUsage(this.attributed, call.usage);
			}
		}
		if (aggregate) {
			const charges = this.ensureCharge();
			const residual = subtractCursorSdkUsage(aggregate, this.attributed);
			if (residual.inputTokens > 0 || residual.outputTokens > 0) {
				charges.push(residual);
			}
		}
		this.currentCalls.clear();
		this.attributed = ZERO_USAGE;
		if (this.observation.kind !== "suppressed") {
			this.observation = { kind: "available", usage: latest };
		}
	}

	private chargeCall(call: ModelCall): void {
		const current = this.currentCalls.delete(call);
		if (call.coveredByAggregate) {
			this.ensureCharge();
		} else if (hasValidCursorSdkUsagePartition(call.usage)) {
			this.ensureCharge().push(call.usage);
			if (current) {
				this.attributed = addCursorSdkUsage(this.attributed, call.usage);
			}
		}
	}

	private chargeModelCalls(modelCallIds: readonly string[]): CursorSdkTurnUsage | undefined {
		let turn: CursorSdkTurnUsage | undefined;
		for (const id of modelCallIds) {
			const seq = this.noteModelCall(id);
			this.representedSeq = Math.max(this.representedSeq, seq);
			const call = this.calls.get(id);
			// Preserve the tombstone even if completion arrives after the tool turn.
			this.calls.set(id, "emitted");
			if (call === undefined || call === "emitted") {
				continue;
			}
			turn = call.usage;
			this.chargeCall(call);
		}
		return turn;
	}

	private chargeTerminalCalls(): CursorSdkTurnUsage | undefined {
		let untakenTurn: CursorSdkTurnUsage | undefined;
		for (const [id, call] of this.calls) {
			if (call === "emitted") {
				continue;
			}
			this.calls.set(id, "emitted");
			this.chargeCall(call);
			if (call.seq > this.representedSeq) {
				untakenTurn = call.usage;
				this.representedSeq = call.seq;
			}
		}

		return untakenTurn;
	}

	/**
	 * Use the latest represented model call for context occupancy; charge every new call or its
	 * aggregate exactly once. Mark emitted calls even when the SDK hasn't reported their usage yet.
	 */
	takeUsage({
		modelCallIds = [],
		terminal = false,
		estimateMissingSpend = false,
	}: CursorLiveSdkUsageDelivery = {}): CursorLiveSdkUsage {
		const observation = this.observation;
		this.observation = this.hasUntakenTurn ? { kind: "awaiting" } : { kind: "suppressed" };
		let turn = this.chargeModelCalls(modelCallIds);
		if (!terminal && modelCallIds.length === 0) {
			this.representedSeq = Math.max(this.representedSeq, this.nextSeq - 1);
		}
		const observedTurn = observation.kind === "available" ? observation.usage : undefined;
		const untakenTurn = terminal ? this.chargeTerminalCalls() : undefined;
		turn ??= observedTurn ?? untakenTurn;
		if (!estimateMissingSpend) {
			this.ensureCharge();
		}
		const spend = this.pendingSpend;
		this.pendingSpend = { kind: "estimate" };
		return { turn, spend };
	}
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
		if (!toolResult) {
			continue;
		}
		if (consumedToolResultIds.has(toolResult.toolCallId)) {
			continue;
		}
		if (!isMatchingToolResult(toolResult)) {
			continue;
		}
		consumedToolResultIds.add(toolResult.toolCallId);
		toolResults.push(toolResult);
		toolResultInputTokens += estimateCursorPromptMessageTokens(toolResult, {
			charsPerToken: CURSOR_APPROX_CHARS_PER_TOKEN,
		});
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
