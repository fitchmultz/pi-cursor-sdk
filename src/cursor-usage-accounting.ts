import { calculateCost, type Api, type AssistantMessage, type Context, type Model } from "@earendil-works/pi-ai";
import {
	CURSOR_APPROX_CHARS_PER_TOKEN,
	CURSOR_IMAGE_TOKEN_ESTIMATE,
	estimateCursorContextTokens,
	estimateCursorTextTokens,
	type CursorPromptOptions,
} from "./context.js";
import { asRecord, getNumber } from "./cursor-record-utils.js";
import type { CursorRuntime } from "./cursor-config.js";

export interface CursorUsagePromptOptions extends CursorPromptOptions {
	maxInputTokens: number;
	charsPerToken: number;
	imageTokenEstimate: number;
}

export interface CursorSdkTurnUsage {
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
}

export function addCursorSdkUsage(left: CursorSdkTurnUsage, right: CursorSdkTurnUsage): CursorSdkTurnUsage {
	return {
		inputTokens: left.inputTokens + right.inputTokens,
		outputTokens: left.outputTokens + right.outputTokens,
		cacheReadTokens: left.cacheReadTokens + right.cacheReadTokens,
		cacheWriteTokens: left.cacheWriteTokens + right.cacheWriteTokens,
	};
}

export function subtractCursorSdkUsage(total: CursorSdkTurnUsage, attributed: CursorSdkTurnUsage): CursorSdkTurnUsage {
	const cacheReadTokens = Math.max(0, total.cacheReadTokens - attributed.cacheReadTokens);
	const cacheWriteTokens = Math.max(0, total.cacheWriteTokens - attributed.cacheWriteTokens);
	const uncached = Math.max(0, getCursorSdkUncachedInputTokens(total) - getCursorSdkUncachedInputTokens(attributed));
	return {
		inputTokens: uncached + cacheReadTokens + cacheWriteTokens,
		outputTokens: Math.max(0, total.outputTokens - attributed.outputTokens),
		cacheReadTokens,
		cacheWriteTokens,
	};
}

function getPromptInputTokenBudget(model: Model<Api>): number {
	const outputReserveTokens = Math.min(model.maxTokens, Math.max(1, Math.floor(model.contextWindow * 0.2)));
	return Math.max(1, model.contextWindow - outputReserveTokens);
}

export function getCursorPromptOptions(model: Model<Api>): CursorUsagePromptOptions {
	return {
		maxInputTokens: getPromptInputTokenBudget(model),
		charsPerToken: CURSOR_APPROX_CHARS_PER_TOKEN,
		imageTokenEstimate: CURSOR_IMAGE_TOKEN_ESTIMATE,
	};
}

function getNonNegativeTokenCount(record: Record<string, unknown> | undefined, key: string): number | undefined {
	const value = getNumber(record, key);
	return value === undefined || value < 0 ? undefined : Math.floor(value);
}

export function readCursorSdkTurnUsage(value: unknown): CursorSdkTurnUsage | undefined {
	const record = asRecord(value);
	const inputTokens = getNonNegativeTokenCount(record, "inputTokens");
	const outputTokens = getNonNegativeTokenCount(record, "outputTokens");
	const cacheReadTokens = getNonNegativeTokenCount(record, "cacheReadTokens");
	const cacheWriteTokens = getNonNegativeTokenCount(record, "cacheWriteTokens");
	if (
		inputTokens === undefined ||
		outputTokens === undefined ||
		cacheReadTokens === undefined ||
		cacheWriteTokens === undefined
	) {
		return undefined;
	}
	return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens };
}

export function readCursorSdkTurnUsageFromUpdate(update: unknown): CursorSdkTurnUsage | undefined {
	const record = asRecord(update);
	return record?.["type"] === "turn-ended" ? readCursorSdkTurnUsage(record["usage"]) : undefined;
}

/** One model request's usage; the SDK counts it like turn-ended usage (full prompt, cache partitioned). */
export function readCursorSdkModelCallUsageFromUpdate(update: unknown): CursorSdkTurnUsage | undefined {
	const record = asRecord(update);
	return record?.["type"] === "model-call-completed" ? readCursorSdkTurnUsage(record["usage"]) : undefined;
}

function stringifyUsageValue(value: unknown): string {
	try {
		const serialized: unknown = JSON.stringify(value);
		return typeof serialized === "string" ? serialized : "";
	} catch {
		return String(value);
	}
}

export function estimateCursorAssistantSessionOutputTokens(message: AssistantMessage): number {
	const parts = message.content
		.map((block) => {
			switch (block.type) {
				case "text":
					return block.text;
				case "thinking":
					return block.thinking;
				case "toolCall":
					return `Tool call (${block.name}, call ${block.id}): ${stringifyUsageValue(block.arguments)}`;
				default:
					return "";
			}
		})
		.filter(Boolean);
	return estimateCursorTextTokens(parts.join("\n"), { charsPerToken: CURSOR_APPROX_CHARS_PER_TOKEN });
}

function withAssistantMessage(context: Context, partial: AssistantMessage): Context {
	return { ...context, messages: [...context.messages, partial] };
}

export function estimateCursorContextTotalTokens(
	partial: AssistantMessage,
	model: Model<Api>,
	context: Context,
): number {
	return estimateCursorContextTokens(withAssistantMessage(context, partial), getCursorPromptOptions(model));
}

function getCursorSdkUncachedInputTokens(turnUsage: CursorSdkTurnUsage): number {
	// Raw local turn-ended.usage: inputTokens is the full prompt; cache fields partition it.
	// The SDK documents this and totals inputTokens + outputTokens, as this module does.
	return turnUsage.inputTokens - turnUsage.cacheReadTokens - turnUsage.cacheWriteTokens;
}

export function hasValidCursorSdkUsagePartition(turnUsage: CursorSdkTurnUsage): boolean {
	const counts = [turnUsage.inputTokens, turnUsage.outputTokens, turnUsage.cacheReadTokens, turnUsage.cacheWriteTokens];
	const uncachedInput = getCursorSdkUncachedInputTokens(turnUsage);
	return (
		counts.every((count) => Number.isFinite(count) && count >= 0) &&
		Number.isFinite(uncachedInput) &&
		uncachedInput >= 0
	);
}

export function isCursorSdkUsagePartitionSafe(turnUsage: CursorSdkTurnUsage, model: Model<Api>): boolean {
	return hasValidCursorSdkUsagePartition(turnUsage) && turnUsage.outputTokens <= model.maxTokens;
}

export function isCursorSdkUsageSafeForPiMessage(turnUsage: CursorSdkTurnUsage, model: Model<Api>): boolean {
	return (
		isCursorSdkUsagePartitionSafe(turnUsage, model) &&
		turnUsage.inputTokens + turnUsage.outputTokens <= model.contextWindow
	);
}

export type CursorSdkSpend =
	| { kind: "estimate" }
	/** Price only these independent partitions. An empty charge is explicitly zero. */
	| { kind: "charge"; entries: CursorSdkTurnUsage[] };

export interface CursorSdkUsageApplyOptions {
	runtime: CursorRuntime;
	turn?: CursorSdkTurnUsage | undefined;
	spend?: CursorSdkSpend;
	occupancyFloor?: number | undefined;
}

function getCursorSdkUsageCounts(turnUsage: CursorSdkTurnUsage): Omit<AssistantMessage["usage"], "cost"> {
	return {
		// Pi treats input/cacheRead/cacheWrite as disjoint additive prompt components.
		input: getCursorSdkUncachedInputTokens(turnUsage),
		output: turnUsage.outputTokens,
		cacheRead: turnUsage.cacheReadTokens,
		cacheWrite: turnUsage.cacheWriteTokens,
		totalTokens: turnUsage.inputTokens + turnUsage.outputTokens,
	};
}

export function applyCursorApproximateUsage(
	partial: AssistantMessage,
	model: Model<Api>,
	context: Context,
	sessionInputTokens: number,
	occupancyFloor?: number,
): void {
	const outputTokens = estimateCursorAssistantSessionOutputTokens(partial);
	const floor =
		occupancyFloor !== undefined &&
		Number.isFinite(occupancyFloor) &&
		occupancyFloor > 0 &&
		occupancyFloor <= model.contextWindow
			? occupancyFloor
			: 0;
	const totalTokens = Math.max(
		Math.max(0, sessionInputTokens) + outputTokens,
		estimateCursorContextTotalTokens(partial, model, context),
		floor,
	);
	// Estimated prompt components describe the same occupancy as totalTokens.
	partial.usage.input = totalTokens - outputTokens;
	partial.usage.output = outputTokens;
	partial.usage.cacheRead = 0;
	partial.usage.cacheWrite = 0;
	partial.usage.totalTokens = totalTokens;
}

export function applyCursorUsage(
	partial: AssistantMessage,
	model: Model<Api>,
	context: Context,
	sessionInputTokens: number,
	sdkUsage?: CursorSdkUsageApplyOptions,
): void {
	const localTurn = sdkUsage?.runtime === "local" ? sdkUsage.turn : undefined;
	if (localTurn && isCursorSdkUsageSafeForPiMessage(localTurn, model)) {
		// Fresh LOCAL occupancy supersedes any previous request-provenance floor.
		Object.assign(partial.usage, getCursorSdkUsageCounts(localTurn));
	} else {
		applyCursorApproximateUsage(partial, model, context, sessionInputTokens, sdkUsage?.occupancyFloor);
	}
	if (sdkUsage?.runtime !== "local" || sdkUsage.spend?.kind !== "charge") {
		calculateCost(model, partial.usage);
		return;
	}
	const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
	// Pi overwrites this scratch cost on every call; only cost accumulates.
	const partitionCost = { ...cost };
	for (const partition of sdkUsage.spend.entries) {
		const priced = calculateCost(model, { ...getCursorSdkUsageCounts(partition), cost: partitionCost });
		cost.input += priced.input;
		cost.output += priced.output;
		cost.cacheRead += priced.cacheRead;
		cost.cacheWrite += priced.cacheWrite;
		cost.total += priced.total;
	}
	partial.usage.cost = cost;
}
