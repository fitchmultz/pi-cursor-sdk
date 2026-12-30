import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";
import { isCursorLocalAgentId, isValidLocalAgentIdFormat } from "./cursor-session-agent-resume.js";
import { getCursorSessionScopeSnapshot } from "./cursor-session-scope.js";
import { asRecord } from "./cursor-record-utils.js";

export const CURSOR_SESSION_AGENT_LINEAGE_ENTRY_TYPE = "cursor-sdk-agent-lineage";

const LINEAGE_ENTRY_VERSION = 1;

function isIsoTimestamp(value: unknown): value is string {
	if (typeof value !== "string" || value.length === 0) {
		return false;
	}
	const timestamp = Date.parse(value);
	return !Number.isNaN(timestamp) && new Date(timestamp).toISOString() === value;
}

export interface CursorSessionAgentLineageEntryData {
	version: 1;
	runtime: "local";
	agentId: string;
	sessionId: string;
	sessionFile?: string;
	scopeKey: string;
	cwd: string;
	timestamp: string;
}

interface CursorSessionAgentLineageState {
	appendEntry?: ExtensionAPI["appendEntry"] | undefined;
	sessionId?: string | undefined;
	sessionFile?: string | undefined;
	scopeKey?: string | undefined;
	runtimeScopeKey?: string | undefined;
	cwd?: string | undefined;
	recordedAgentIds: Set<string>;
}

let state: CursorSessionAgentLineageState = {
	recordedAgentIds: new Set(),
};

const statesByScope = new Map<string, CursorSessionAgentLineageState>();

function readNonEmptyStringField(record: Record<string, unknown>, key: string): string | undefined {
	const value = record[key];
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function parseCursorSessionAgentLineageEntryData(
	value: unknown,
): CursorSessionAgentLineageEntryData | undefined {
	const record = asRecord(value);
	if (
		record?.["version"] !== LINEAGE_ENTRY_VERSION ||
		record["runtime"] !== "local" ||
		!isCursorLocalAgentId(record["agentId"]) ||
		!isIsoTimestamp(record["timestamp"])
	) {
		return undefined;
	}
	const sessionId = readNonEmptyStringField(record, "sessionId");
	const scopeKey = readNonEmptyStringField(record, "scopeKey");
	const cwd = readNonEmptyStringField(record, "cwd");
	if (sessionId === undefined || scopeKey === undefined || cwd === undefined) {
		return undefined;
	}
	const sessionFile = record["sessionFile"] === undefined ? undefined : readNonEmptyStringField(record, "sessionFile");
	if (record["sessionFile"] !== undefined && sessionFile === undefined) {
		return undefined;
	}
	return {
		version: LINEAGE_ENTRY_VERSION,
		runtime: "local",
		agentId: record["agentId"],
		sessionId,
		...(sessionFile !== undefined ? { sessionFile } : {}),
		scopeKey,
		cwd,
		timestamp: record["timestamp"],
	};
}

function readRecordedAgentIds(entries: readonly SessionEntry[], sessionId: string): Set<string> {
	return new Set(
		entries.flatMap((entry) => {
			if (entry.type !== "custom" || entry.customType !== CURSOR_SESSION_AGENT_LINEAGE_ENTRY_TYPE) {
				return [];
			}
			const data = parseCursorSessionAgentLineageEntryData(entry.data);
			return data?.sessionId === sessionId ? [data.agentId] : [];
		}),
	);
}

function hasRequiredLineageIdentity(
	sessionState: CursorSessionAgentLineageState,
): sessionState is CursorSessionAgentLineageState & {
	appendEntry: ExtensionAPI["appendEntry"];
	sessionId: string;
	scopeKey: string;
	cwd: string;
} {
	return (
		sessionState.appendEntry !== undefined &&
		sessionState.sessionId !== undefined &&
		sessionState.sessionId.length > 0 &&
		sessionState.scopeKey !== undefined &&
		sessionState.scopeKey.length > 0 &&
		sessionState.cwd !== undefined &&
		sessionState.cwd.length > 0
	);
}

/** Best-effort forensic lineage at the local Agent.send() boundary. Independent of resume. */
export function recordCursorSessionAgentLineage(agentId: string, turnScopeKey?: string): void {
	const sessionState =
		turnScopeKey === undefined
			? state
			: (statesByScope.get(turnScopeKey) ??
				((state.runtimeScopeKey ?? state.scopeKey) === turnScopeKey ? state : undefined));
	if (
		!sessionState ||
		!hasRequiredLineageIdentity(sessionState) ||
		!isValidLocalAgentIdFormat(agentId) ||
		sessionState.recordedAgentIds.has(agentId)
	) {
		return;
	}
	const { appendEntry, sessionId, sessionFile, scopeKey, cwd } = sessionState;
	const data: CursorSessionAgentLineageEntryData = {
		version: LINEAGE_ENTRY_VERSION,
		runtime: "local",
		agentId,
		sessionId,
		...(sessionFile !== undefined && sessionFile.length > 0 ? { sessionFile } : {}),
		scopeKey,
		cwd,
		timestamp: new Date().toISOString(),
	};
	try {
		appendEntry<CursorSessionAgentLineageEntryData>(CURSOR_SESSION_AGENT_LINEAGE_ENTRY_TYPE, data);
		sessionState.recordedAgentIds.add(agentId);
	} catch {
		// Lineage is forensic metadata; a failed stock pi append must not affect the session.
	}
}

interface CursorSessionAgentLineageExtensionApi {
	appendEntry: ExtensionAPI["appendEntry"];
	on: ExtensionAPI["on"];
}

export function registerCursorSessionAgentLineage(pi: CursorSessionAgentLineageExtensionApi): void {
	const sessionState: CursorSessionAgentLineageState = { recordedAgentIds: new Set() };
	pi.on("session_start", (_event, ctx) => {
		state = sessionState;
		const record = sessionState;
		if (
			record.runtimeScopeKey !== undefined &&
			record.runtimeScopeKey.length > 0 &&
			statesByScope.get(record.runtimeScopeKey) === record
		) {
			statesByScope.delete(record.runtimeScopeKey);
		}
		record.appendEntry = pi.appendEntry;
		record.sessionId = ctx.sessionManager.getSessionId();
		record.sessionFile = ctx.sessionManager.getSessionFile() ?? undefined;
		const scope = getCursorSessionScopeSnapshot(pi);
		record.runtimeScopeKey = scope.scopeKey;
		record.scopeKey = scope.persistentScopeKey ?? scope.scopeKey;
		statesByScope.set(scope.scopeKey, record);
		record.cwd = ctx.cwd;
		record.recordedAgentIds = readRecordedAgentIds(ctx.sessionManager.getEntries(), record.sessionId);
	});
	pi.on("session_shutdown", () => {
		const activeState = sessionState;
		if (
			activeState.runtimeScopeKey !== undefined &&
			activeState.runtimeScopeKey.length > 0 &&
			statesByScope.get(activeState.runtimeScopeKey) === activeState
		) {
			statesByScope.delete(activeState.runtimeScopeKey);
		}
		activeState.appendEntry = undefined;
		activeState.sessionId = undefined;
		activeState.sessionFile = undefined;
		activeState.scopeKey = undefined;
		activeState.runtimeScopeKey = undefined;
		activeState.cwd = undefined;
		activeState.recordedAgentIds = new Set();
	});
}

function resetStateForTests(): void {
	statesByScope.clear();
	state.appendEntry = undefined;
	state.sessionId = undefined;
	state.sessionFile = undefined;
	state.scopeKey = undefined;
	state.runtimeScopeKey = undefined;
	state.cwd = undefined;
	state.recordedAgentIds = new Set();
}

export const __testUtils = {
	reset: resetStateForTests,
};
