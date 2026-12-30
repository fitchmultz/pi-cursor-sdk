import type { AgentUsage, TokenUsage, UsageCost } from "@cursor/sdk";
import { asRecord } from "./cursor-record-utils.js";

export type CursorBillingObservation =
	| { status: "observed-pending-settlement"; snapshot: AgentUsage }
	| { status: "unavailable"; reason: "timeout" | "unsupported" | "request-failed" | "invalid-response" };

const fields = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens"] as const;
function readNonNegativeSafeInt(value: unknown): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function readNonNegativeFinite(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function readCursorUsageTokens(value: unknown): TokenUsage | undefined {
	const record = asRecord(value);
	if (!record) {
		return undefined;
	}
	const inputTokens = readNonNegativeSafeInt(record["inputTokens"]);
	const outputTokens = readNonNegativeSafeInt(record["outputTokens"]);
	const cacheReadTokens = readNonNegativeSafeInt(record["cacheReadTokens"]);
	const cacheWriteTokens = readNonNegativeSafeInt(record["cacheWriteTokens"]);
	const totalTokens = readNonNegativeSafeInt(record["totalTokens"]);
	if (
		inputTokens === undefined ||
		outputTokens === undefined ||
		cacheReadTokens === undefined ||
		cacheWriteTokens === undefined ||
		totalTokens === undefined
	) {
		return undefined;
	}
	if (record["reasoningTokens"] === undefined) {
		return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens };
	}
	const reasoningTokens = readNonNegativeSafeInt(record["reasoningTokens"]);
	if (reasoningTokens === undefined || reasoningTokens > outputTokens) {
		return undefined;
	}
	return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens, reasoningTokens };
}
function readCost(value: unknown): UsageCost | undefined {
	const record = asRecord(value);
	if (!record) {
		return undefined;
	}
	const rawCostCents = readNonNegativeFinite(record["rawCostCents"]);
	const chargedCents = readNonNegativeFinite(record["chargedCents"]);
	if (rawCostCents === undefined || chargedCents === undefined) {
		return undefined;
	}
	return { rawCostCents, chargedCents };
}
function billedTokens(value: unknown): TokenUsage | undefined {
	const usage = readCursorUsageTokens(value);
	if (
		!usage ||
		usage.totalTokens !== usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
	) {
		return undefined;
	}
	return usage;
}
function parseBilledRunRow(item: unknown, seenIds: Set<string>): AgentUsage["runs"][number] | undefined {
	const row = asRecord(item);
	const tokens = billedTokens(row?.["usage"]);
	if (!row || typeof row["runId"] !== "string" || row["runId"].length === 0 || row["runId"].length > 256 || !tokens) {
		return undefined;
	}
	if (seenIds.has(row["runId"])) {
		return undefined;
	}
	const rowCost = row["cost"] === undefined ? undefined : readCost(row["cost"]);
	if (row["cost"] !== undefined && !rowCost) {
		return undefined;
	}
	seenIds.add(row["runId"]);
	return { runId: row["runId"], usage: tokens, ...(rowCost ? { cost: rowCost } : {}) };
}
export function readCursorBilledSnapshot(value: unknown): AgentUsage | undefined {
	const record = asRecord(value);
	const usage = billedTokens(record?.["usage"]);
	if (!record || !usage || !Array.isArray(record["runs"])) {
		return undefined;
	}
	const cost = record["cost"] === undefined ? undefined : readCost(record["cost"]);
	if (record["cost"] !== undefined && !cost) {
		return undefined;
	}
	const runs: AgentUsage["runs"] = [];
	const ids = new Set<string>();
	for (const item of record["runs"]) {
		const parsed = parseBilledRunRow(item, ids);
		if (!parsed) {
			return undefined;
		}
		runs.push(parsed);
	}
	if (fields.some((key) => runs.reduce((sum, row) => sum + row.usage[key], 0) > usage[key])) {
		return undefined;
	}
	return { usage, runs, ...(cost ? { cost } : {}) };
}

/** Fetch is only observation; the origin journal owns recognition. No run-ID guesses or private fallback. */
export async function fetchCursorSdkAgentUsage(agent: {
	getUsage?: () => Promise<unknown>;
}): Promise<CursorBillingObservation> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const timeout = new Promise<CursorBillingObservation>((resolve) => {
			timer = setTimeout(() => resolve({ status: "unavailable", reason: "timeout" }), 5000);
			timer.unref();
		});
		const attempt = Promise.resolve()
			.then(async (): Promise<CursorBillingObservation> => {
				const getUsage = agent.getUsage;
				if (typeof getUsage !== "function") {
					return { status: "unavailable", reason: "unsupported" };
				}
				const snapshot = readCursorBilledSnapshot(await getUsage.call(agent));
				return snapshot
					? { status: "observed-pending-settlement", snapshot }
					: { status: "unavailable", reason: "invalid-response" };
			})
			.catch((): CursorBillingObservation => ({ status: "unavailable", reason: "request-failed" }));
		return await Promise.race([attempt, timeout]);
	} finally {
		if (timer) {
			clearTimeout(timer);
		}
	}
}
