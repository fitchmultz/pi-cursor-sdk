import type { LocalAgentStore } from "@cursor/sdk";
import type { ExtensionAPI, ExtensionCommandContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { fuzzyFilter, type AutocompleteItem } from "@earendil-works/pi-tui";
import { tryResolveCursorTeam } from "./cursor-config-file.js";
import { asRecord, getString } from "./cursor-record-utils.js";
import { fsyncExistingRegularFile } from "./cursor-durable-fs.js";
import { scrubSensitiveText } from "./cursor-sensitive-text.js";
import { loadCursorSdk } from "./cursor-sdk-runtime.js";
import { cursorSessionScopeKeyForManager } from "./cursor-session-scope.js";
import { claimCursorLocalAgent } from "./cursor-local-agent-ownership.js";
import {
	CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE,
	isCursorLocalAgentId,
	matchesResumeScope,
	parseCursorSessionAgentResumeEntryData,
	readResumableCursorSessionAgentIds,
	resolveCursorSessionRepoRoot,
	type CursorSessionAgentCleanupCandidate,
	type CursorSessionAgentResumeEntryData,
	type CursorSessionAgentResumeScope,
} from "./cursor-session-agent-resume.js";
import {
	withCursorSessionStoreIdentities,
	openCursorSessionStore,
	resolveCursorSessionStoreIdentity,
} from "./cursor-session-store.js";

export const CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE = "cursor-sdk-agent-cleanup";

const CURSOR_LOCAL_RESUME_CLEANUP_COMPLETIONS: AutocompleteItem[] = [
	{
		value: "--dry-run",
		label: "--dry-run",
		description: "Preview cleanup-eligible superseded local agents without deleting",
	},
	{ value: "--yes", label: "--yes", description: "Delete recorded superseded local agents eligible for cleanup" },
];

export function getCursorSessionAgentCleanupArgumentCompletions(prefix: string): AutocompleteItem[] | null {
	const query = prefix.trimStart();
	if (/\s/.test(query)) {
		return null;
	}
	const matches = fuzzyFilter(CURSOR_LOCAL_RESUME_CLEANUP_COMPLETIONS, query, (item) => item.label);
	return matches.length > 0 ? matches : null;
}

type CleanupAction = "dry-run" | "delete";
type CleanupPhase = "intent" | "result";

export interface CursorSessionAgentCleanupFailure {
	agentId: string;
	error: string;
	retryable?: boolean;
}

export interface CursorSessionAgentCleanupEntryData {
	action: CleanupAction;
	phase?: CleanupPhase;
	runtime: "local";
	timestamp: string;
	candidateAgentIds: string[];
	protectedAgentIds?: string[];
	deletedAgentIds?: string[];
	failedAgentIds?: CursorSessionAgentCleanupFailure[];
}

export interface CursorSessionAgentCleanupPlan {
	candidateAgentIds: string[];
	protectedAgentIds: string[];
}

export type CursorSessionAgentCleanupScope = CursorSessionAgentResumeScope;

/** Current resume handles decide protection; recorded cleanup results decide the other outcomes. */
type CleanupAgentOutcome = "eligible" | "protected" | "pending" | "deleted" | "rejected";
type RecordedCleanupAgentOutcome = Exclude<CleanupAgentOutcome, "protected">;

type LocalResumeCleanupApi = Pick<ExtensionAPI, "appendEntry">;
type LocalResumeCleanupCommandContext = Pick<ExtensionCommandContext, "cwd"> & {
	sessionManager: Pick<
		ExtensionCommandContext["sessionManager"],
		"getEntries" | "getBranch" | "getSessionFile" | "getSessionId"
	>;
	ui: Pick<ExtensionCommandContext["ui"], "notify">;
};
type LocalResumeCleanupSdkOperations = {
	delete: (agentId: string, options?: { cwd?: string; store?: LocalAgentStore; teamId?: number }) => Promise<void>;
};

class InvalidCursorSessionStoreIdentityError extends Error {}

// ponytail: grows for the process lifetime, but its ceiling is the exact agent IDs this process
// attempted to delete (never global) — it only fills the gap until this process exits; the durable
// intent entry, not this Set, is the authority a restarted process relies on to block retries.
// Tests must call __testUtils.reset() between cases.
const nondurableCleanupResultAgentIds = new Set<string>();
let appendDurabilityForTests: ((data: CursorSessionAgentCleanupEntryData) => boolean) | undefined;
let sdkOperationsForTests: LocalResumeCleanupSdkOperations | undefined;

function uniqueSorted(values: Iterable<string>): string[] {
	return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function readResumeEntries(entries: readonly SessionEntry[]): CursorSessionAgentResumeEntryData[] {
	const records: CursorSessionAgentResumeEntryData[] = [];
	for (const entry of entries) {
		if (entry.type !== "custom" || entry.customType !== CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE) {
			continue;
		}
		const data = parseCursorSessionAgentResumeEntryData(entry.data);
		if (data) {
			records.push(data);
		}
	}
	return records;
}

function getCurrentCleanupScope(ctx: LocalResumeCleanupCommandContext): CursorSessionAgentCleanupScope {
	const sessionFile = ctx.sessionManager.getSessionFile();
	const sessionId = ctx.sessionManager.getSessionId();
	const repoRoot = resolveCursorSessionRepoRoot(ctx.cwd);
	return {
		scopeKey: cursorSessionScopeKeyForManager(ctx.sessionManager),
		...(sessionFile !== undefined && sessionFile.length > 0 ? { sessionFile } : {}),
		...(sessionId.length > 0 ? { sessionId } : {}),
		cwd: ctx.cwd,
		...(repoRoot !== undefined && repoRoot.length > 0 ? { repoRoot } : {}),
	};
}

function parseStringArray(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}
	return value.filter((id): id is string => typeof id === "string");
}

function parseCleanupFailures(
	phase: CursorSessionAgentCleanupEntryData["phase"],
	value: unknown,
): CursorSessionAgentCleanupFailure[] | undefined {
	if (phase !== "result" || !Array.isArray(value)) {
		return undefined;
	}
	return value.flatMap((item): CursorSessionAgentCleanupFailure[] => {
		const failure = asRecord(item);
		if (!isCursorLocalAgentId(failure?.["agentId"]) || typeof failure["error"] !== "string") {
			return [];
		}
		return [
			{
				agentId: failure["agentId"],
				error: failure["error"],
				...(failure["retryable"] === false ? { retryable: false } : {}),
			},
		];
	});
}

function parseOptionalAgentIdList(value: unknown): string[] | undefined {
	const ids = parseStringArray(value);
	return ids !== undefined && ids.length > 0 ? uniqueSorted(ids.filter(isCursorLocalAgentId)) : undefined;
}

function isValidCleanupPhase(
	action: "dry-run" | "delete",
	phase: unknown,
): phase is CursorSessionAgentCleanupEntryData["phase"] {
	if (phase === undefined) {
		return true;
	}
	return action === "delete" && (phase === "intent" || phase === "result");
}

function parseCleanupEntryData(value: unknown): CursorSessionAgentCleanupEntryData | undefined {
	const record = asRecord(value);
	if (!record || (record["action"] !== "dry-run" && record["action"] !== "delete") || record["runtime"] !== "local") {
		return undefined;
	}
	if (typeof record["timestamp"] !== "string" || !isValidCleanupPhase(record["action"], record["phase"])) {
		return undefined;
	}
	const candidateAgentIds = parseStringArray(record["candidateAgentIds"]) ?? [];
	const protectedAgentIds = parseOptionalAgentIdList(record["protectedAgentIds"]);
	const deletedAgentIds = parseOptionalAgentIdList(record["deletedAgentIds"]);
	// Only a recorded result can change retry eligibility. Deletions are always final.
	const failedAgentIds = parseCleanupFailures(record["phase"], record["failedAgentIds"]);
	return {
		action: record["action"],
		...(record["phase"] !== undefined ? { phase: record["phase"] } : {}),
		runtime: "local",
		timestamp: record["timestamp"],
		candidateAgentIds: uniqueSorted(candidateAgentIds.filter(isCursorLocalAgentId)),
		...(protectedAgentIds !== undefined ? { protectedAgentIds } : {}),
		...(deletedAgentIds !== undefined ? { deletedAgentIds } : {}),
		...(failedAgentIds !== undefined && failedAgentIds.length > 0 ? { failedAgentIds } : {}),
	};
}

function readRecordedCleanupAgentOutcomes(entries: readonly SessionEntry[]): Map<string, RecordedCleanupAgentOutcome> {
	const outcomes = new Map<string, RecordedCleanupAgentOutcome>();
	const record = (agentId: string, outcome: RecordedCleanupAgentOutcome) => {
		const previous = outcomes.get(agentId);
		// Deletion and rejection are final; later records cannot revive the agent.
		if (previous !== "deleted" && previous !== "rejected") {
			outcomes.set(agentId, outcome);
		}
	};
	for (const entry of entries) {
		if (entry.type !== "custom" || entry.customType !== CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE) {
			continue;
		}
		const data = parseCleanupEntryData(entry.data);
		if (data?.action !== "delete") {
			continue;
		}
		if (data.phase === "intent") {
			for (const agentId of data.candidateAgentIds) {
				record(agentId, "pending");
			}
			continue;
		}
		for (const agentId of data.deletedAgentIds ?? []) {
			record(agentId, "deleted");
		}
		for (const failure of data.failedAgentIds ?? []) {
			record(failure.agentId, failure.retryable === false ? "rejected" : "eligible");
		}
	}
	// Nondurable results keep agents pending despite earlier durable retryable failures.
	// Deleted and rejected outcomes remain final.
	for (const agentId of nondurableCleanupResultAgentIds) {
		record(agentId, "pending");
	}
	return outcomes;
}

function readLatestBranchAgentId(
	branch: readonly SessionEntry[],
	scope: CursorSessionAgentCleanupScope,
): string | undefined {
	return readResumeEntries(branch).findLast((entry) => matchesResumeScope(entry, scope))?.agentId;
}

function readCursorSessionAgentCleanupPlanDetails(
	entries: readonly SessionEntry[],
	branch: readonly SessionEntry[],
	scope: CursorSessionAgentCleanupScope,
): CursorSessionAgentCleanupPlan & { candidates: CursorSessionAgentCleanupCandidate[] } {
	const recordedOutcomes = readRecordedCleanupAgentOutcomes(entries);
	const latestBranchAgentId = readLatestBranchAgentId(branch, scope);
	const protectedAgentIds = new Set(readResumableCursorSessionAgentIds(entries, scope));
	if (latestBranchAgentId !== undefined && latestBranchAgentId.length > 0) {
		protectedAgentIds.add(latestBranchAgentId);
	}
	const outcomeOf = (agentId: string): CleanupAgentOutcome =>
		protectedAgentIds.has(agentId) ? "protected" : (recordedOutcomes.get(agentId) ?? "eligible");
	const candidates = new Map<string, CursorSessionAgentCleanupCandidate>();
	for (const resume of readResumeEntries(entries)) {
		if (!matchesResumeScope(resume, scope)) {
			continue;
		}
		for (const candidate of resume.cleanupCandidates ?? []) {
			if (outcomeOf(candidate.agentId) !== "eligible") {
				continue;
			}
			const existing = candidates.get(candidate.agentId);
			if (!existing?.storeIdentity || candidate.storeIdentity) {
				candidates.set(candidate.agentId, candidate);
			}
		}
	}
	return {
		candidates: [...candidates.values()].sort((left, right) => left.agentId.localeCompare(right.agentId)),
		candidateAgentIds: uniqueSorted([...candidates.values()].map((candidate) => candidate.agentId)),
		protectedAgentIds: uniqueSorted(protectedAgentIds),
	};
}

export function readCursorSessionAgentCleanupPlan(
	entries: readonly SessionEntry[],
	branch: readonly SessionEntry[],
	scope: CursorSessionAgentCleanupScope,
): CursorSessionAgentCleanupPlan {
	const { candidates: _, ...plan } = readCursorSessionAgentCleanupPlanDetails(entries, branch, scope);
	return plan;
}

function formatCleanupPlan(plan: CursorSessionAgentCleanupPlan): string {
	if (plan.candidateAgentIds.length === 0) {
		return "No recorded superseded local Cursor SDK agents are cleanup-eligible.";
	}
	return [
		"Recorded superseded local Cursor SDK agents eligible for cleanup:",
		...plan.candidateAgentIds.map((agentId) => `- ${agentId}`),
		"Run /cursor-local-resume-cleanup --yes to delete exactly these recorded agent IDs.",
	].join("\n");
}

async function getSdkOperations(): Promise<LocalResumeCleanupSdkOperations> {
	if (sdkOperationsForTests) {
		return sdkOperationsForTests;
	}
	const { Agent } = await loadCursorSdk();
	return {
		delete: (agentId, options) => Agent.delete(agentId, options),
	};
}

function cleanupEntryVerificationKey(data: CursorSessionAgentCleanupEntryData): string {
	return JSON.stringify({
		action: data.action,
		phase: data.phase,
		runtime: data.runtime,
		timestamp: data.timestamp,
		candidateAgentIds: data.candidateAgentIds,
		protectedAgentIds: data.protectedAgentIds ?? [],
		deletedAgentIds: data.deletedAgentIds ?? [],
		failedAgentIds: data.failedAgentIds ?? [],
	});
}

function cleanupEntriesMatch(
	left: CursorSessionAgentCleanupEntryData,
	right: CursorSessionAgentCleanupEntryData,
): boolean {
	return cleanupEntryVerificationKey(left) === cleanupEntryVerificationKey(right);
}

function appendCleanupEntry(pi: LocalResumeCleanupApi, data: CursorSessionAgentCleanupEntryData): void {
	pi.appendEntry<CursorSessionAgentCleanupEntryData>(CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE, data);
}

function appendDurableCleanupEntry(
	pi: LocalResumeCleanupApi,
	ctx: LocalResumeCleanupCommandContext,
	data: CursorSessionAgentCleanupEntryData,
): boolean {
	const sessionFile = ctx.sessionManager.getSessionFile();
	const previousEntryId = ctx.sessionManager.getBranch().at(-1)?.id;
	try {
		appendCleanupEntry(pi, data);
	} catch {
		return false;
	}
	if (appendDurabilityForTests) {
		return appendDurabilityForTests(data);
	}
	const anchor = ctx.sessionManager.getBranch().at(-1);
	const persisted =
		anchor?.type === "custom" &&
		anchor.customType === CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE &&
		anchor.id !== previousEntryId
			? parseCleanupEntryData(anchor.data)
			: undefined;
	if (sessionFile === undefined || sessionFile.length === 0 || !persisted || !cleanupEntriesMatch(persisted, data)) {
		return false;
	}
	return fsyncExistingRegularFile(sessionFile);
}

async function deleteCleanupCandidates(
	ctx: LocalResumeCleanupCommandContext,
	scope: CursorSessionAgentCleanupScope,
	plan: CursorSessionAgentCleanupPlan & { candidates: CursorSessionAgentCleanupCandidate[] },
	storeRoot: string | undefined,
	team: Exclude<ReturnType<typeof tryResolveCursorTeam>, { teamError: string }>,
): Promise<{ deletedAgentIds: string[]; failedAgentIds: CursorSessionAgentCleanupFailure[] }> {
	const deletedAgentIds: string[] = [];
	const failedAgentIds: CursorSessionAgentCleanupFailure[] = [];
	const openedStores = new Map<string, Awaited<ReturnType<typeof openCursorSessionStore>>>();
	try {
		await withCursorSessionStoreIdentities(ctx.cwd, scope.scopeKey, storeRoot, async (identities) => {
			const operations = await getSdkOperations();
			for (const candidate of plan.candidates) {
				const { agentId } = candidate;
				try {
					const identity = await resolveCursorSessionStoreIdentity({
						cwd: ctx.cwd,
						scopeKey: scope.scopeKey,
						identities,
						recordedIdentity: candidate.storeIdentity,
						agentId,
					});
					if (!identity) {
						throw new InvalidCursorSessionStoreIdentityError(
							"Recorded Cursor local store identity is not valid for this pi session",
						);
					}
					let openedStore = openedStores.get(identity.stateRoot);
					if (!openedStore) {
						openedStore = await openCursorSessionStore(
							ctx.cwd,
							identity,
							identities.workspaceRoot,
							identities.storeRoot,
						);
						openedStores.set(identity.stateRoot, openedStore);
					}
					const release = claimCursorLocalAgent(identity, agentId);
					if (!release) {
						throw new Error("Cursor local agent is still owned by an active runtime");
					}
					try {
						await operations.delete(agentId, { cwd: ctx.cwd, store: openedStore.store, ...team });
					} finally {
						release();
					}
					deletedAgentIds.push(agentId);
				} catch (error) {
					failedAgentIds.push({
						agentId,
						error: scrubSensitiveText(getString(asRecord(error), "message") ?? String(error)),
						...(error instanceof InvalidCursorSessionStoreIdentityError ? { retryable: false } : {}),
					});
				}
			}
		});
	} catch (error) {
		const message = scrubSensitiveText(getString(asRecord(error), "message") ?? String(error));
		failedAgentIds.push(...plan.candidateAgentIds.map((agentId) => ({ agentId, error: message })));
	} finally {
		await Promise.all([...openedStores.values()].map((store) => store.dispose().catch(() => undefined)));
	}
	return { deletedAgentIds, failedAgentIds };
}

function parseCleanupCommandMode(args: string): "dry-run" | "delete" | undefined {
	const tokens = args.trim().split(/\s+/).filter(Boolean);
	if (tokens.length === 0 || (tokens.length === 1 && tokens[0] === "--dry-run")) {
		return "dry-run";
	}
	return tokens.length === 1 && tokens[0] === "--yes" ? "delete" : undefined;
}

function recordNoOpCleanupResult(
	pi: LocalResumeCleanupApi,
	ctx: LocalResumeCleanupCommandContext,
	baseEntry: {
		runtime: "local";
		timestamp: string;
		candidateAgentIds: string[];
		protectedAgentIds?: string[];
	},
): void {
	try {
		appendCleanupEntry(pi, { action: "delete", phase: "result", ...baseEntry, deletedAgentIds: [] });
		ctx.ui.notify("No recorded superseded local Cursor SDK agents to delete.", "info");
	} catch {
		ctx.ui.notify("No agents were deleted, but the no-op cleanup result could not be recorded.", "error");
	}
}

export async function runCursorSessionAgentCleanupCommand(
	pi: LocalResumeCleanupApi,
	args: string,
	ctx: LocalResumeCleanupCommandContext,
	storeRoot?: string,
): Promise<void> {
	const usage = "Usage: /cursor-local-resume-cleanup [--dry-run|--yes]";
	const mode = parseCleanupCommandMode(args);
	if (mode === undefined) {
		ctx.ui.notify(`Invalid Cursor local resume cleanup arguments. ${usage}`, "error");
		return;
	}

	const entries = ctx.sessionManager.getEntries();
	const branch = ctx.sessionManager.getBranch();
	const scope = getCurrentCleanupScope(ctx);
	const plan = readCursorSessionAgentCleanupPlanDetails(entries, branch, scope);
	const baseEntry = {
		runtime: "local" as const,
		timestamp: new Date().toISOString(),
		candidateAgentIds: plan.candidateAgentIds,
		...(plan.protectedAgentIds.length > 0 ? { protectedAgentIds: plan.protectedAgentIds } : {}),
	};
	if (mode === "dry-run") {
		appendCleanupEntry(pi, { action: "dry-run", ...baseEntry });
		ctx.ui.notify(formatCleanupPlan(plan), "info");
		return;
	}
	if (plan.candidateAgentIds.length === 0) {
		recordNoOpCleanupResult(pi, ctx, baseEntry);
		return;
	}

	const team = tryResolveCursorTeam();
	if (team.teamError !== undefined && team.teamError.length > 0) {
		ctx.ui.notify(team.teamError, "error");
		return;
	}
	if (
		scope.sessionFile === undefined ||
		scope.sessionFile.length === 0 ||
		!appendDurableCleanupEntry(pi, ctx, { action: "delete", phase: "intent", ...baseEntry })
	) {
		ctx.ui.notify("Cleanup intent could not be durably recorded. No agents were deleted.", "error");
		return;
	}

	const { deletedAgentIds, failedAgentIds } = await deleteCleanupCandidates(ctx, scope, plan, storeRoot, team);
	if (
		!appendDurableCleanupEntry(pi, ctx, {
			action: "delete",
			phase: "result",
			...baseEntry,
			deletedAgentIds,
			...(failedAgentIds.length > 0 ? { failedAgentIds } : {}),
		})
	) {
		for (const agentId of plan.candidateAgentIds) {
			nondurableCleanupResultAgentIds.add(agentId);
		}
		ctx.ui.notify(
			`Deleted ${deletedAgentIds.length} recorded local Cursor SDK agent(s). The cleanup ledger is partial because its result could not be durably recorded; the durable intent blocks automatic retries.`,
			"error",
		);
		return;
	}
	if (failedAgentIds.length > 0) {
		ctx.ui.notify(
			`Deleted ${deletedAgentIds.length} recorded local Cursor SDK agent(s); ${failedAgentIds.length} failed.`,
			"error",
		);
		return;
	}
	ctx.ui.notify(`Deleted ${deletedAgentIds.length} recorded local Cursor SDK agent(s).`, "info");
}

export const __testUtils = {
	reset: (): void => {
		nondurableCleanupResultAgentIds.clear();
		appendDurabilityForTests = undefined;
		sdkOperationsForTests = undefined;
	},
	setAppendDurability: (
		appendDurability: ((data: CursorSessionAgentCleanupEntryData) => boolean) | undefined,
	): void => {
		appendDurabilityForTests = appendDurability;
	},
	setSdkOperations: (operations: LocalResumeCleanupSdkOperations | undefined): void => {
		sdkOperationsForTests = operations;
	},
	parseCleanupEntryData,
};
