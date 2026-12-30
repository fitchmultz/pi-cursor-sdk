import { hash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { AgentUsage, SDKAgent, TokenUsage, UsageCost } from "@cursor/sdk";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";
import { cursorTeamOptions } from "./cursor-config.js";
import {
	appendDurableFrame,
	fsyncExistingRegularFile,
	readDurableFramesValidated,
	type DurableFrameValidator,
} from "./cursor-durable-fs.js";
import {
	fetchCursorSdkAgentUsage,
	readCursorBilledSnapshot,
	readCursorUsageTokens,
	type CursorBillingObservation,
} from "./cursor-sdk-billed-usage.js";
import { asRecord } from "./cursor-record-utils.js";
import {
	ClaimSchema,
	cleanModel,
	cleanSelection,
	validateRecord,
	type CursorBillingRevision as BillingRevision,
	type CursorUsageEvent as Event,
	type CursorUsageOrigin,
	type CursorUsageRecord,
	type CursorUsageStartData as StartData,
} from "./cursor-usage-ledger-schema.js";

export type { CursorUsageOrigin, CursorUsageRecord } from "./cursor-usage-ledger-schema.js";

export type CursorUsageApi = Pick<ExtensionAPI, "appendEntry">;
export type CursorUsageLedgerApi = Pick<ExtensionAPI, "appendEntry" | "on">;
const CUSTOM_TYPE = "pi-cursor-sdk:usage-v1";
const CLAIM_TYPE = "pi-cursor-sdk:usage-origin-v1";
const JOURNAL_LIMIT = "16MiB per origin session";
export interface CursorUsageStart {
	teamId?: number;
	agent: SDKAgent;
	runtime: "local" | "cloud";
	model: Pick<Model<Api>, "id" | "provider" | "cost">;
	modelSelection: unknown;
	purpose: "normal" | "compaction" | "tree";
	storeIdentity?: string;
	resumed: boolean;
	newlyCreated: boolean;
}
export interface CursorUsageTurnRecorder {
	observeRawTurn: (usage: unknown) => void;
	recordRun: (ids: { runId?: string; requestId?: string | undefined }) => Promise<void>;
	recordTerminal: (result: {
		status: "success" | "error" | "abort" | "abandon";
		waitUsage?: unknown;
		handleUsage?: unknown;
	}) => Promise<CursorBillingObservation | undefined>;
	recordSnapshot: () => Promise<CursorBillingObservation>;
	notePersistenceFailure: (error: unknown) => void;
}
export interface CursorUsageRecorder {
	start: (input: CursorUsageStart) => Promise<CursorUsageTurnRecorder>;
	notePersistenceFailure: (error: unknown) => void;
}
type UsageAggregate = Pick<AgentUsage, "usage" | "cost">;
type BillingFold = {
	origin: CursorUsageOrigin;
	lastAttempt: BillingRevision;
	latestAggregate?: UsageAggregate | undefined;
	wholeAgent?: AgentUsage | undefined;
};
type OriginObservation = BillingFold & { incompleteHistory: boolean };
export interface CursorUsageAgentView {
	teamId?: number;
	agentId: string;
	unknownHistory: boolean;
	sharedAcrossBranches: boolean;
	billingStatus: "pending" | "unavailable" | "observed-pending-settlement" | "ambiguous-shared-lineage";
	observationsByOrigin: OriginObservation[];
	lastAttempt?: BillingRevision;
	latestAggregate?: UsageAggregate | undefined;
	wholeAgent?: AgentUsage | undefined;
	aggregateOnly?: TokenUsage;
	aggregateOnlyCost?: UsageCost;
	costReconciliation?: "not-reported" | "observed" | "inconsistent";
}
export interface CursorUsageView {
	version: 1;
	durability: "durable" | "ephemeral";
	origin: CursorUsageOrigin;
	persistenceStatus: "ok" | "incomplete";
	lineageGaps: string[];
	journalLimit: string;
	nativeConfiguredEstimates: string;
	records: CursorUsageRecord[];
	otherBranchRecords: CursorUsageRecord[];
	unclaimedRecords: CursorUsageRecord[];
	inheritedUnclaimedRecords: CursorUsageRecord[];
	incompleteJournals: string[];
	agents: CursorUsageAgentView[];
	correctedRawTotal: TokenUsage;
}
const bindings = new WeakMap<CursorUsageApi, ExtensionContext>();
const failures = new WeakMap<CursorUsageApi, Set<string>>();
const ephemeral = new WeakMap<CursorUsageApi, Map<string, CursorUsageRecord[]>>();
const tokenKeys = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens"] as const;
const zero = (): TokenUsage => ({
	inputTokens: 0,
	outputTokens: 0,
	cacheReadTokens: 0,
	cacheWriteTokens: 0,
	totalTokens: 0,
});
const ownerKey = (origin: CursorUsageOrigin) => JSON.stringify([origin.sessionFile, origin.sessionId]);
function originOf(ctx: ExtensionContext): CursorUsageOrigin {
	const manager = ctx.sessionManager;
	const sessionFile = manager.getSessionFile();
	return {
		sessionFile: sessionFile === undefined ? undefined : resolve(sessionFile),
		sessionId: manager.getSessionId(),
		anchorId: manager.getLeafId(),
	};
}
function journalPath(origin: CursorUsageOrigin): string | undefined {
	if (origin.sessionFile === undefined || origin.sessionFile.length === 0) {
		return undefined;
	}
	const digest = hash("sha256", origin.sessionId, "hex").slice(0, 32);
	return join(dirname(origin.sessionFile), `cursor-usage-${digest}.journal`);
}
const storageKey = (origin: CursorUsageOrigin) => journalPath(origin) ?? origin.sessionId;
function indexTurnAgents(records: CursorUsageRecord[]): Map<string, string> {
	const turns = new Map<string, string>();
	for (const record of records) {
		if (record.kind === "start") {
			turns.set(record.turnId, record.data.agentId);
		}
		if (record.kind === "refresh") {
			turns.set(record.turnId, record.agentId);
		}
	}
	return turns;
}
/** Canonical per-agent billing fold for one origin, in append order. Runs are rebuilt only from complete history; a revision that cannot rebuild is invalid history. */
function foldOriginBilling(
	records: CursorUsageRecord[],
	{ reconstructRuns }: { reconstructRuns: boolean },
): Map<string, BillingFold> {
	const turns = indexTurnAgents(records);
	const folds = new Map<string, BillingFold>();
	for (const record of records) {
		const agentId = turns.get(record.turnId);
		if ((record.kind !== "billing" && record.kind !== "refresh") || agentId === undefined || agentId.length === 0) {
			continue;
		}
		folds.set(agentId, foldHistoryRecord(folds.get(agentId), record, { reconstructRuns }));
	}
	return folds;
}
function billingRevision(observation: CursorBillingObservation, previous?: AgentUsage): BillingRevision {
	if (observation.status === "unavailable") {
		return observation;
	}
	const { usage, cost, runs } = observation.snapshot;
	const oldRows = new Map(previous?.runs.map((row) => [row.runId, row]));
	const newIds = new Set(runs.map((row) => row.runId));
	return {
		status: observation.status,
		usage,
		cost,
		upsertRuns: runs.filter((row) => JSON.stringify(oldRows.get(row.runId)) !== JSON.stringify(row)),
		deletedRunIds: [...oldRows.keys()].filter((id) => !newIds.has(id)),
	};
}
type HistoryStartRecord = CursorUsageRecord & ({ kind: "start" } | { kind: "refresh" });

interface HistoryValidationState {
	sessionId: string;
	records: CursorUsageRecord[];
	ids: Set<string>;
	starts: Map<string, HistoryStartRecord>;
	turns: Map<string, string>;
	folds: Map<string, BillingFold>;
}

interface HistoryRecordPlan {
	record: CursorUsageRecord;
	turn?: { turnId: string; agentId: string };
	start?: HistoryStartRecord;
	fold?: { agentId: string; fold: BillingFold };
}

function emptyHistoryState(sessionId: string): HistoryValidationState {
	return {
		sessionId,
		records: [],
		ids: new Set(),
		starts: new Map(),
		turns: new Map(),
		folds: new Map(),
	};
}

function assertValidRawPartition(
	start: Extract<CursorUsageRecord, { kind: "start" | "refresh" }>,
	record: Extract<CursorUsageRecord, { kind: "raw" }>,
): void {
	if (!record.corrected) {
		return;
	}
	const expected = record.reported.inputTokens - record.reported.cacheReadTokens - record.reported.cacheWriteTokens;
	const corrected = record.corrected;
	const expectedTotal =
		expected + record.reported.cacheReadTokens + record.reported.cacheWriteTokens + record.reported.outputTokens;
	const mismatchedPart = (["outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const).some(
		(key) => corrected[key] !== record.reported[key],
	);
	if (
		start.kind !== "start" ||
		start.data.runtime !== "local" ||
		corrected.inputTokens !== expected ||
		corrected.totalTokens !== expectedTotal ||
		mismatchedPart
	) {
		throw new Error("Cursor usage raw partition mismatch");
	}
}

function resolveRecordStartAndTurn(
	state: HistoryValidationState,
	record: CursorUsageRecord,
): Pick<HistoryRecordPlan, "turn" | "start"> {
	if (record.kind === "start" || record.kind === "refresh") {
		if (state.starts.has(record.turnId)) {
			throw new Error("duplicate Cursor usage turn");
		}
		return {
			start: record,
			turn: {
				turnId: record.turnId,
				agentId: record.kind === "start" ? record.data.agentId : record.agentId,
			},
		};
	}
	const start = state.starts.get(record.turnId);
	if (!start || JSON.stringify(start.origin) !== JSON.stringify(record.origin)) {
		throw new Error("Cursor usage lineage mismatch");
	}
	if (record.kind === "raw") {
		assertValidRawPartition(start, record);
	}
	return {};
}

function planHistoryRecord(state: HistoryValidationState, value: unknown): HistoryRecordPlan {
	const record = validateRecord(value);
	if (record.origin.sessionId !== state.sessionId || state.ids.has(record.id)) {
		throw new Error("Cursor usage journal origin or identity mismatch");
	}
	const { turn, start } = resolveRecordStartAndTurn(state, record);
	let fold: HistoryRecordPlan["fold"];
	if (record.kind === "billing" || record.kind === "refresh") {
		const agentId = turn ? turn.agentId : state.turns.get(record.turnId);
		if (agentId !== undefined && agentId.length > 0) {
			fold = { agentId, fold: foldHistoryRecord(state.folds.get(agentId), record, { reconstructRuns: true }) };
		}
	}
	return {
		record,
		...(turn ? { turn } : {}),
		...(start ? { start } : {}),
		...(fold ? { fold } : {}),
	};
}

function foldHistoryRecord(
	previous: BillingFold | undefined,
	record: Extract<CursorUsageRecord, { kind: "billing" | "refresh" }>,
	{ reconstructRuns }: { reconstructRuns: boolean },
): BillingFold {
	const revision = record.observation;
	let { latestAggregate, wholeAgent } = previous ?? {};
	if (revision.status === "observed-pending-settlement") {
		latestAggregate = { usage: revision.usage, ...(revision.cost ? { cost: revision.cost } : {}) };
		if (reconstructRuns) {
			const rows = new Map(wholeAgent?.runs.map((row) => [row.runId, row]));
			for (const id of revision.deletedRunIds) {
				rows.delete(id);
			}
			for (const row of revision.upsertRuns) {
				rows.set(row.runId, row);
			}
			wholeAgent = readCursorBilledSnapshot({ ...latestAggregate, runs: [...rows.values()] });
			if (!wholeAgent) {
				throw new Error("invalid Cursor billing revision history");
			}
		}
	}
	return {
		origin: record.origin,
		lastAttempt: revision,
		...(latestAggregate ? { latestAggregate } : {}),
		...(wholeAgent ? { wholeAgent } : {}),
	};
}

function commitHistoryPlan(state: HistoryValidationState, plan: HistoryRecordPlan): void {
	state.records.push(plan.record);
	state.ids.add(plan.record.id);
	if (plan.turn && plan.start) {
		state.starts.set(plan.turn.turnId, plan.start);
		state.turns.set(plan.turn.turnId, plan.turn.agentId);
	}
	if (plan.fold) {
		state.folds.set(plan.fold.agentId, plan.fold.fold);
	}
}

function validateHistoryState(values: unknown[], origin: CursorUsageOrigin): HistoryValidationState {
	const state = emptyHistoryState(origin.sessionId);
	for (const value of values) {
		commitHistoryPlan(state, planHistoryRecord(state, value));
	}
	return state;
}

function validateHistoryNext(state: HistoryValidationState, frame: unknown): HistoryValidationState {
	const plan = planHistoryRecord(state, frame);
	const ids = new Set(state.ids);
	ids.add(plan.record.id);
	let starts = state.starts;
	let turns = state.turns;
	if (plan.turn && plan.start) {
		starts = new Map(state.starts);
		starts.set(plan.turn.turnId, plan.start);
		turns = new Map(state.turns);
		turns.set(plan.turn.turnId, plan.turn.agentId);
	}
	let folds = state.folds;
	if (plan.fold) {
		folds = new Map(state.folds);
		folds.set(plan.fold.agentId, plan.fold.fold);
	}
	return {
		sessionId: state.sessionId,
		records: [...state.records, plan.record],
		ids,
		starts,
		turns,
		folds,
	};
}

function isHistoryValidationState(value: unknown): value is HistoryValidationState {
	return (
		typeof value === "object" &&
		value !== null &&
		"sessionId" in value &&
		typeof value.sessionId === "string" &&
		"records" in value &&
		Array.isArray(value.records) &&
		"ids" in value &&
		value.ids instanceof Set &&
		"starts" in value &&
		value.starts instanceof Map &&
		"turns" in value &&
		value.turns instanceof Map &&
		"folds" in value &&
		value.folds instanceof Map
	);
}

function historyValidator(origin: CursorUsageOrigin): DurableFrameValidator<HistoryValidationState> {
	return {
		cacheKey: `usage:${origin.sessionId}`,
		validateAll: (frames) => validateHistoryState(frames, origin),
		validateNext: (state, frame) => validateHistoryNext(state, frame),
		isCachedState: isHistoryValidationState,
	};
}

function readOrigin(pi: CursorUsageApi, origin: CursorUsageOrigin): HistoryValidationState {
	const path = journalPath(origin);
	if (path === undefined) {
		return validateHistoryState(ephemeral.get(pi)?.get(origin.sessionId) ?? [], origin);
	}
	return readDurableFramesValidated(path, historyValidator(origin)).state;
}
function persist(pi: CursorUsageApi, record: CursorUsageRecord): void {
	const path = journalPath(record.origin);
	if (path !== undefined) {
		appendDurableFrame(path, record, historyValidator(record.origin));
	} else {
		let sessions = ephemeral.get(pi);
		if (!sessions) {
			sessions = new Map();
			ephemeral.set(pi, sessions);
		}
		const records = sessions.get(record.origin.sessionId) ?? [];
		validateHistoryState([...records, record], record.origin);
		records.push(structuredClone(record));
		sessions.set(record.origin.sessionId, records);
	}
}
function currentMatches(pi: CursorUsageApi, origin: CursorUsageOrigin): boolean {
	const ctx = bindings.get(pi);
	if (!ctx) {
		return false;
	}
	const current = originOf(ctx);
	return (
		ownerKey(current) === ownerKey(origin) &&
		(origin.anchorId !== null
			? ctx.sessionManager.getBranch().some((entry) => entry.id === origin.anchorId)
			: current.anchorId === null)
	);
}
function claimOrigin(pi: CursorUsageApi, captured: CursorUsageOrigin, turnId: string): CursorUsageOrigin {
	if (!currentMatches(pi, captured)) {
		throw new Error("Cursor usage origin changed before operation");
	}
	pi.appendEntry(CLAIM_TYPE, { version: 1, turnId, origin: captured });
	const current = bindings.get(pi);
	if (!current) {
		throw new Error("Cursor usage origin changed during claim");
	}
	const entry = current.sessionManager.getLeafEntry();
	if (entry?.type !== "custom" || entry.customType !== CLAIM_TYPE || asRecord(entry.data)?.["turnId"] !== turnId) {
		throw new Error("Cursor usage origin claim was not appended");
	}
	const origin = originOf(current);
	if (ownerKey(origin) !== ownerKey(captured)) {
		throw new Error("Cursor usage origin changed during claim");
	}
	if (
		origin.sessionFile !== undefined &&
		origin.sessionFile.length > 0 &&
		existsSync(origin.sessionFile) &&
		!fsyncExistingRegularFile(origin.sessionFile)
	) {
		throw new Error("Cursor usage origin claim was not durable");
	}
	return origin;
}
export function captureCursorUsageRecorder(pi: CursorUsageApi, ctx: ExtensionContext): CursorUsageRecorder {
	const captured = originOf(ctx);
	bindings.set(pi, ctx);
	const notePersistenceFailure = (_error: unknown) => {
		let owners = failures.get(pi);
		if (!owners) {
			owners = new Set();
			failures.set(pi, owners);
		}
		const key = ownerKey(captured);
		if (owners.has(key)) {
			return;
		}
		owners.add(key);
		if (currentMatches(pi, captured)) {
			bindings
				.get(pi)
				?.ui.notify(
					"Cursor usage persistence failed; accounting is incomplete. New sends require a recorded origin. See /cursor-usage help for recovery.",
					"warning",
				);
		}
	};
	return {
		notePersistenceFailure,
		async start(input) {
			const turnId = randomUUID();
			const data: StartData = {
				agentId: input.agent.agentId,
				...cursorTeamOptions(input.teamId),
				runtime: input.runtime,
				model: cleanModel({ id: input.model.id, provider: input.model.provider, cost: input.model.cost }),
				modelSelection: cleanSelection(input.modelSelection),
				purpose: input.purpose,
				...(input.storeIdentity !== undefined ? { storeIdentity: input.storeIdentity } : {}),
				resumed: input.resumed,
				newlyCreated: input.newlyCreated,
			};
			if (input.resumed && input.newlyCreated) {
				throw new Error("Cursor usage lineage cannot be both resumed and newly created");
			}
			// Unique public branch claim before spend; ordinary optional mirrors cannot establish ownership.
			const origin = claimOrigin(pi, captured, turnId);
			const write = (event: Event) => {
				const record: CursorUsageRecord = {
					...event,
					version: 1,
					id: randomUUID(),
					turnId,
					timestamp: new Date().toISOString(),
					origin: structuredClone(origin),
				};
				persist(pi, record);
				if (currentMatches(pi, origin)) {
					try {
						pi.appendEntry(CUSTOM_TYPE, record);
					} catch {
						/* Fsynced journal and unique native claim are authoritative. */
					}
				}
			};
			write({ kind: "start", data });
			const recordSnapshot = async () => {
				const observation = await fetchCursorSdkAgentUsage(input.agent);
				write({
					kind: "billing",
					observation: billingRevision(observation, readOrigin(pi, origin).folds.get(input.agent.agentId)?.wholeAgent),
				});
				return observation;
			};
			return {
				observeRawTurn(value) {
					const raw = asRecord(value);
					if (!raw) {
						return;
					}
					const reported = readCursorUsageTokens({
						...raw,
						totalTokens:
							raw["totalTokens"] ??
							Number(raw["inputTokens"]) +
								Number(raw["outputTokens"]) +
								Number(raw["cacheReadTokens"]) +
								Number(raw["cacheWriteTokens"]),
					});
					if (!reported) {
						throw new Error("invalid Cursor raw numeric usage");
					}
					const reportedTotalSource =
						raw["totalTokens"] === undefined ? ("derived-additive" as const) : ("sdk" as const);
					if (input.runtime === "cloud") {
						write({ kind: "raw", reported, reportedTotalSource, normalization: "cloud-unqualified" });
						return;
					}
					const inputTokens = reported.inputTokens - reported.cacheReadTokens - reported.cacheWriteTokens;
					const corrected = readCursorUsageTokens({
						...reported,
						inputTokens,
						totalTokens: inputTokens + reported.cacheReadTokens + reported.cacheWriteTokens + reported.outputTokens,
					});
					write({
						kind: "raw",
						reported,
						reportedTotalSource,
						normalization: corrected ? "local-full-prompt" : "invalid-local-partition",
						...(corrected ? { corrected } : {}),
					});
				},
				async recordRun({ requestId, ...ids }) {
					write({ kind: "run", ...ids, ...(requestId !== undefined ? { requestId } : {}) });
				},
				async recordTerminal(result) {
					const waitUsage = readCursorUsageTokens(result.waitUsage);
					const handleUsage = readCursorUsageTokens(result.handleUsage);
					write({
						kind: "terminal",
						status: result.status,
						waitUsage,
						handleUsage,
						...((result.waitUsage !== undefined && !waitUsage) || (result.handleUsage !== undefined && !handleUsage)
							? { invalidReportedUsage: true }
							: {}),
					});
					return result.status === "abandon" ? undefined : recordSnapshot();
				},
				recordSnapshot,
				notePersistenceFailure,
			};
		},
	};
}

function readUsageOriginClaims(
	entries: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>,
	lineageGaps: string[],
	recordGap: boolean,
) {
	return entries.flatMap((entry) => {
		if (entry.type !== "custom" || entry.customType !== CLAIM_TYPE) {
			return [];
		}
		if (!Value.Check(ClaimSchema, entry.data)) {
			throw new Error("invalid Cursor usage origin claim");
		}
		const { turnId, origin: rawOrigin } = entry.data;
		if (rawOrigin.sessionFile !== undefined && !isAbsolute(rawOrigin.sessionFile)) {
			if (recordGap) {
				lineageGaps.push(
					`Origin ${rawOrigin.sessionId}: skipped legacy usage claim with relative sessionFile; accounting may be incomplete.`,
				);
			}
			return [];
		}
		return [{ entryId: entry.id, turnId, origin: rawOrigin }];
	});
}

function loadUsageOriginGroups(
	pi: CursorUsageApi,
	origin: CursorUsageOrigin,
	origins: Map<string, CursorUsageOrigin>,
	mirrors: CursorUsageRecord[],
	claims: ReturnType<typeof readUsageOriginClaims>,
	lineageGaps: string[],
) {
	const groups = new Map<string, CursorUsageRecord[]>();
	const incompleteGroups = new Set<string>();
	const incompleteJournals: string[] = [];
	for (const [key, owner] of origins) {
		let records: CursorUsageRecord[];
		try {
			const path = journalPath(owner);
			if (path !== undefined) {
				const journal = readDurableFramesValidated(path, historyValidator(owner));
				records = journal.state.records;
				if (journal.incompleteTail) {
					incompleteJournals.push(owner.sessionId);
				}
			} else {
				records = readOrigin(pi, owner).records;
			}
			if (
				records.length === 0 &&
				(mirrors.some((record) => storageKey(record.origin) === key) ||
					claims.some((claim) => storageKey(claim.origin) === key))
			) {
				records = mirrors.filter((record) => storageKey(record.origin) === key);
				incompleteGroups.add(key);
				lineageGaps.push(
					`Origin ${owner.sessionId}: journal missing or without recognized frames; only native branch claim/mirror facts remain, accounting is incomplete.`,
				);
			}
		} catch {
			if (key === storageKey(origin)) {
				throw new Error("current Cursor usage journal unavailable or invalid");
			}
			// The inherited branch is the authority for these mirror facts, not a directory guess or sibling scan.
			records = mirrors.filter((record) => storageKey(record.origin) === key);
			incompleteGroups.add(key);
			lineageGaps.push(
				`Inherited origin ${owner.sessionId}: journal unavailable; preserved branch mirrors may be incomplete.`,
			);
		}
		groups.set(key, records);
	}
	return { groups, incompleteGroups, incompleteJournals };
}

function resolveUsageAgentSource(record: CursorUsageRecord): { agentId: string; teamId?: number } | undefined {
	if (record.kind === "start") {
		return record.data;
	}
	return record.kind === "refresh" ? record : undefined;
}

function populateAgentBillingView(
	agent: CursorUsageAgentView,
	all: CursorUsageRecord[],
	selected: Set<string>,
	turnAgents: Map<string, string>,
	originBilling: Array<{ incompleteHistory: boolean; folds: Map<string, BillingFold> }>,
): void {
	const agentRecords = all.filter((record) => turnAgents.get(record.turnId) === agent.agentId);
	agent.sharedAcrossBranches =
		agentRecords.some((record) => !selected.has(record.turnId)) ||
		new Set(agentRecords.map((record) => ownerKey(record.origin))).size > 1;
	agent.unknownHistory = !agentRecords.some((record) => record.kind === "start" && record.data.newlyCreated);
	for (const { incompleteHistory, folds } of originBilling) {
		const fold = folds.get(agent.agentId);
		if (fold) {
			agent.observationsByOrigin.push({ ...fold, incompleteHistory });
		}
	}
	if (agent.observationsByOrigin.length > 1) {
		agent.billingStatus = "ambiguous-shared-lineage";
		return;
	}
	const observation = agent.observationsByOrigin[0];
	if (!observation) {
		return;
	}
	agent.lastAttempt = observation.lastAttempt;
	agent.latestAggregate = observation.latestAggregate;
	agent.wholeAgent = observation.wholeAgent;
	agent.billingStatus = observation.lastAttempt.status;
	if (!agent.wholeAgent || observation.incompleteHistory) {
		return;
	}
	const remainder = { ...agent.wholeAgent.usage };
	for (const row of agent.wholeAgent.runs) {
		for (const key of tokenKeys) {
			remainder[key] -= row.usage[key];
		}
	}
	agent.aggregateOnly = remainder;
	agent.costReconciliation = "not-reported";
	const runCosts = agent.wholeAgent.runs.map((row) => row.cost);
	if (agent.wholeAgent.cost && runCosts.every((cost) => cost !== undefined)) {
		const cost = {
			rawCostCents: agent.wholeAgent.cost.rawCostCents - runCosts.reduce((sum, row) => sum + row.rawCostCents, 0),
			chargedCents: agent.wholeAgent.cost.chargedCents - runCosts.reduce((sum, row) => sum + row.chargedCents, 0),
		};
		if (cost.rawCostCents >= 0 && cost.chargedCents >= 0) {
			agent.aggregateOnlyCost = cost;
			agent.costReconciliation = "observed";
		} else {
			agent.costReconciliation = "inconsistent";
		}
	}
}

function collectClaimedTurnIds(items: ReturnType<typeof readUsageOriginClaims>, all: CursorUsageRecord[]): Set<string> {
	return new Set(
		items
			.filter((claim) =>
				all.some(
					(record) =>
						(record.kind === "start" || record.kind === "refresh") &&
						record.turnId === claim.turnId &&
						record.origin.anchorId === claim.entryId &&
						ownerKey(record.origin) === ownerKey(claim.origin),
				),
			)
			.map((claim) => claim.turnId),
	);
}

function summarizeViewRecords(records: CursorUsageRecord[]) {
	const agents = new Map<string, CursorUsageAgentView>();
	const correctedRawTotal = zero();
	for (const record of records) {
		if (record.kind === "raw" && record.corrected) {
			for (const key of tokenKeys) {
				correctedRawTotal[key] += record.corrected[key];
				if (!Number.isSafeInteger(correctedRawTotal[key])) {
					throw new Error("Cursor usage total exceeds safe integer range");
				}
			}
		}
		const source = resolveUsageAgentSource(record);
		if (source && !agents.has(source.agentId)) {
			agents.set(source.agentId, {
				agentId: source.agentId,
				...cursorTeamOptions(source.teamId),
				unknownHistory: true,
				sharedAcrossBranches: false,
				billingStatus: "pending",
				observationsByOrigin: [],
			});
		}
	}
	return { agents, correctedRawTotal };
}

/** Append chronology owns revisions. Wall clocks are display metadata, never reconciliation authority. */
export function readCursorUsageView(pi: CursorUsageApi, ctx: ExtensionContext): CursorUsageView {
	const origin = originOf(ctx);
	const branch = ctx.sessionManager.getBranch();
	const mirrors = branch.flatMap((entry) =>
		entry.type === "custom" && entry.customType === CUSTOM_TYPE ? [validateRecord(entry.data)] : [],
	);
	const lineageGaps: string[] = [];
	const claims = readUsageOriginClaims(branch, lineageGaps, true);
	const sessionClaims = readUsageOriginClaims(ctx.sessionManager.getEntries(), lineageGaps, false);
	const origins = new Map<string, CursorUsageOrigin>();
	for (const inherited of [...claims.map((claim) => claim.origin), ...mirrors.map((record) => record.origin), origin]) {
		origins.set(storageKey(inherited), inherited);
	}
	const { groups, incompleteGroups, incompleteJournals } = loadUsageOriginGroups(
		pi,
		origin,
		origins,
		mirrors,
		claims,
		lineageGaps,
	);
	const all = [...groups.values()].flat();
	const selected = collectClaimedTurnIds(claims, all);
	const knownClaims = collectClaimedTurnIds(sessionClaims, all);
	const records = all.filter((record) => selected.has(record.turnId));
	const outsideBranch = all.filter((record) => !selected.has(record.turnId));
	const otherBranchRecords = outsideBranch.filter((record) => knownClaims.has(record.turnId));
	const unclaimedRecords = outsideBranch.filter(
		(record) => !knownClaims.has(record.turnId) && storageKey(record.origin) === storageKey(origin),
	);
	const inheritedUnclaimedRecords = outsideBranch.filter(
		(record) => !knownClaims.has(record.turnId) && storageKey(record.origin) !== storageKey(origin),
	);
	const turnAgents = indexTurnAgents(all);
	const { agents, correctedRawTotal } = summarizeViewRecords(records);
	const originBilling = [...groups].map(([key, group]) => {
		const incompleteHistory = incompleteGroups.has(key);
		return { incompleteHistory, folds: foldOriginBilling(group, { reconstructRuns: !incompleteHistory }) };
	});
	for (const agent of agents.values()) {
		populateAgentBillingView(agent, all, selected, turnAgents, originBilling);
	}
	const hasFailures = failures.get(pi)?.has(ownerKey(origin)) === true;
	const incomplete = hasFailures || lineageGaps.length > 0 || incompleteJournals.length > 0;
	return {
		version: 1,
		durability: origin.sessionFile !== undefined && origin.sessionFile.length > 0 ? "durable" : "ephemeral",
		origin,
		persistenceStatus: incomplete ? "incomplete" : "ok",
		lineageGaps,
		incompleteJournals,
		journalLimit: JOURNAL_LIMIT,
		records,
		otherBranchRecords,
		unclaimedRecords,
		inheritedUnclaimedRecords,
		agents: [...agents.values()],
		correctedRawTotal,
		nativeConfiguredEstimates:
			"Native Pi /stats retains configured-price estimates for emitted messages, not full Cursor invoice totals. Raw telemetry and whole-agent billed snapshots are separate overlapping sources; do not sum them.",
	};
}
export async function refreshCursorUsageView(
	pi: CursorUsageApi,
	ctx: ExtensionContext,
	fetchAgent: (agentId: string, teamId?: number) => Promise<CursorBillingObservation>,
): Promise<CursorUsageView> {
	const view = readCursorUsageView(pi, ctx);
	bindings.set(pi, ctx);
	for (const agent of view.agents.slice(0, 32)) {
		const source = view.records.find(
			(record) =>
				(record.kind === "start" && record.data.agentId === agent.agentId) ||
				(record.kind === "refresh" && record.agentId === agent.agentId),
		);
		if (!source) {
			continue;
		}
		const turnId = randomUUID();
		const origin = claimOrigin(pi, view.origin, turnId);
		// Refresh belongs to the invoking branch, never to an inherited or switched sibling journal.
		const record: CursorUsageRecord = {
			version: 1,
			id: randomUUID(),
			turnId,
			timestamp: new Date().toISOString(),
			origin,
			kind: "refresh",
			agentId: agent.agentId,
			...cursorTeamOptions(agent.teamId),
			sourceOrigin: source.origin,
			observation: billingRevision(
				await fetchAgent(agent.agentId, agent.teamId),
				readOrigin(pi, origin).folds.get(agent.agentId)?.wholeAgent,
			),
		};
		persist(pi, record);
		if (currentMatches(pi, origin)) {
			try {
				pi.appendEntry(CUSTOM_TYPE, record);
			} catch {
				/* Unique claim retains ownership. */
			}
		}
	}
	return readCursorUsageView(pi, ctx);
}
export function registerCursorUsageLedger(pi: CursorUsageLedgerApi): void {
	const capture = (_event: unknown, ctx: ExtensionContext) => {
		bindings.set(pi, ctx);
	};
	pi.on("session_start", capture);
	pi.on("session_tree", capture);
	pi.on("session_compact", capture);
	pi.on("before_agent_start", capture);
	pi.on("session_info_changed", capture);
	pi.on("session_shutdown", () => {
		bindings.delete(pi);
	});
}
