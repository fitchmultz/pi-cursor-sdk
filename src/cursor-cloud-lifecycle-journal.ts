import { hash } from "node:crypto";
import {
	closeSync,
	constants,
	existsSync,
	fchmodSync,
	fstatSync,
	fsyncSync,
	readFileSync,
	readSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { cursorTeamOptions } from "./cursor-config.js";
import { isCursorTeamId } from "./cursor-config-file.js";
import { MAX_CLOUD_REPORT_BRANCHES, type CursorCloudRunReport } from "./cursor-cloud-reporting.js";
import {
	CLOUD_AGENT_ID_PATTERN,
	CLOUD_LIFECYCLE_ENTRY_TYPE,
	CLOUD_LIFECYCLE_JOURNAL_PREFIX,
} from "../shared/cursor-cloud-lifecycle-constants.mjs";
import {
	createRegularFileExclusive,
	fsyncDirectoryIfSupported,
	fsyncExistingRegularFile,
	openExistingRegularFileNoFollow,
} from "./cursor-durable-fs.js";
import { truncateCursorDisplayLine } from "./cursor-display-text.js";
import { asRecord, hasUsableText, isErrnoException } from "./cursor-record-utils.js";
import { scrubSensitiveText } from "./cursor-sensitive-text.js";

export const MAX_LEDGER_RUN_ID_LENGTH = 256;
const MAX_LEDGER_TIMESTAMP_LENGTH = 64;
export const MAX_LEDGER_BRANCH_LENGTH = 160;
export const MAX_LEDGER_PR_URL_LENGTH = 240;
const DURABLE_LEDGER_VERSION = 1;
const DURABLE_LEDGER_PREFIX = CLOUD_LIFECYCLE_JOURNAL_PREFIX;

type CloudLifecycleAction = "record" | "archive_intent" | "delete_intent" | "archive" | "delete";

export interface CursorCloudLifecycleBranchEntry {
	branch?: string;
	prUrl?: string;
}

export interface CursorCloudLifecycleEntryData {
	action: CloudLifecycleAction;
	runtime: "cloud";
	agentId: string;
	teamId?: number;
	runId?: string;
	timestamp: string;
	branches?: CursorCloudLifecycleBranchEntry[];
}

interface DurableCloudLifecycleEntry extends CursorCloudLifecycleEntryData {
	version: 1;
	sessionId: string;
	sessionFile: string;
	anchorEntryId: string | null;
}

interface ParsedDurableCloudLifecycleEntry {
	data: CursorCloudLifecycleEntryData;
	sessionFile: string;
	anchorEntryId: string | null;
}

export interface CloudLifecycleSessionState {
	sessionFile?: string | undefined;
	sessionId?: string;
	getBranch?: () => SessionEntry[];
}

let durableWriterForTests: ((data: CursorCloudLifecycleEntryData) => boolean) | undefined;
let sessionFsyncForTests: (() => boolean) | undefined;

function isCloudLifecycleAction(value: unknown): value is CloudLifecycleAction {
	return (
		value === "record" ||
		value === "archive_intent" ||
		value === "delete_intent" ||
		value === "archive" ||
		value === "delete"
	);
}

export function sanitizeLedgerString(value: string, maxLength: number, apiKey?: string): string {
	return truncateCursorDisplayLine(scrubSensitiveText(value, apiKey), maxLength);
}

export function isValidExactCloudAgentId(value: unknown): value is string {
	return typeof value === "string" && CLOUD_AGENT_ID_PATTERN.test(value);
}

function requiredBoundedString(record: Record<string, unknown>, key: string, maxLength: number): string | undefined {
	const value = record[key];
	if (typeof value !== "string") {
		return undefined;
	}
	const sanitized = sanitizeLedgerString(value, maxLength);
	return sanitized === "" ? undefined : sanitized;
}

function optionalString(
	record: Record<string, unknown>,
	key: string,
	maxLength: number,
	apiKey?: string,
): string | undefined | false {
	const value = record[key];
	if (value === undefined) {
		return undefined;
	}
	if (typeof value !== "string") {
		return false;
	}
	const sanitized = sanitizeLedgerString(value, maxLength, apiKey);
	return sanitized === "" ? undefined : sanitized;
}

function parseBranch(value: unknown, apiKey?: string): CursorCloudLifecycleBranchEntry | undefined {
	const record = asRecord(value);
	if (!record) {
		return undefined;
	}
	const branch = optionalString(record, "branch", MAX_LEDGER_BRANCH_LENGTH, apiKey);
	const prUrl = optionalString(record, "prUrl", MAX_LEDGER_PR_URL_LENGTH, apiKey);
	if (branch === false || prUrl === false || (branch === undefined && prUrl === undefined)) {
		return undefined;
	}
	return {
		...(branch !== undefined ? { branch } : {}),
		...(prUrl !== undefined ? { prUrl } : {}),
	};
}

function parseArray<T>(value: unknown, parseItem: (item: unknown) => T | undefined): T[] | undefined {
	if (value === undefined) {
		return undefined;
	}
	if (!Array.isArray(value)) {
		return undefined;
	}
	const parsed = value.map(parseItem).filter((item): item is T => item !== undefined);
	return parsed.length > 0 ? parsed : undefined;
}

function parseCloudLifecycleEntryData(value: unknown): CursorCloudLifecycleEntryData | undefined {
	const record = asRecord(value);
	if (!record || !isCloudLifecycleAction(record["action"]) || record["runtime"] !== "cloud") {
		return undefined;
	}
	const agentId = record["agentId"];
	if (record["teamId"] !== undefined && !isCursorTeamId(record["teamId"])) {
		return undefined;
	}
	const timestamp = requiredBoundedString(record, "timestamp", MAX_LEDGER_TIMESTAMP_LENGTH);
	if (!isValidExactCloudAgentId(agentId) || timestamp === undefined) {
		return undefined;
	}
	const runId = optionalString(record, "runId", MAX_LEDGER_RUN_ID_LENGTH);
	if (runId === false) {
		return undefined;
	}
	const branches = parseArray(record["branches"], (branch) => parseBranch(branch))?.slice(0, MAX_CLOUD_REPORT_BRANCHES);
	return {
		action: record["action"],
		runtime: "cloud",
		agentId,
		...cursorTeamOptions(record["teamId"]),
		timestamp,
		...(hasUsableText(runId) ? { runId } : {}),
		...(branches ? { branches } : {}),
	};
}

function buildBranchEntries(
	report: Pick<CursorCloudRunReport, "branches">,
	apiKey?: string,
): CursorCloudLifecycleBranchEntry[] | undefined {
	if (!Array.isArray(report.branches)) {
		return undefined;
	}
	return parseArray(report.branches.slice(0, MAX_CLOUD_REPORT_BRANCHES), (branch) => parseBranch(branch, apiKey));
}

export function buildBaseEntry(
	agentId: string,
	action: CloudLifecycleAction,
	teamId?: number,
): CursorCloudLifecycleEntryData | undefined {
	if (!CLOUD_AGENT_ID_PATTERN.test(agentId)) {
		return undefined;
	}
	return {
		action,
		runtime: "cloud",
		agentId,
		...cursorTeamOptions(teamId),
		timestamp: new Date().toISOString(),
	};
}

export function buildCloudLifecycleRunEntry(
	report: Omit<CursorCloudRunReport, "runId"> & { runId?: string },
	apiKey?: string,
	teamId?: number,
): CursorCloudLifecycleEntryData | undefined {
	const baseEntry = buildBaseEntry(report.agentId, "record", teamId);
	if (!baseEntry) {
		return undefined;
	}
	const branches = buildBranchEntries(report, apiKey);
	const runId =
		typeof report.runId === "string" ? sanitizeLedgerString(report.runId, MAX_LEDGER_RUN_ID_LENGTH, apiKey) : "";
	return {
		...baseEntry,
		...(runId !== "" ? { runId } : {}),
		...(branches ? { branches } : {}),
	};
}

function durableLedgerPath(sessionFile: string, sessionId: string): string {
	const sessionHash = hash("sha256", sessionId, "hex").slice(0, 32);
	return join(dirname(sessionFile), `${DURABLE_LEDGER_PREFIX}-${sessionHash}.journal`);
}

function fsyncCloudLifecycleSessionFile(session: CloudLifecycleSessionState): boolean {
	if (sessionFsyncForTests) {
		return sessionFsyncForTests();
	}
	const sessionFile = session.sessionFile;
	if (!hasUsableText(sessionFile) || !existsSync(sessionFile)) {
		return true;
	}
	return fsyncExistingRegularFile(sessionFile);
}

function appendDurableCloudLifecycleEntry(
	data: CursorCloudLifecycleEntryData,
	anchorEntryId: string,
	session: CloudLifecycleSessionState,
): boolean {
	if (durableWriterForTests) {
		return durableWriterForTests(data);
	}
	const { sessionFile, sessionId } = session;
	if (!hasUsableText(sessionFile) || !hasUsableText(sessionId)) {
		return false;
	}
	const entry: DurableCloudLifecycleEntry = {
		...data,
		version: DURABLE_LEDGER_VERSION,
		sessionId,
		sessionFile,
		anchorEntryId: existsSync(sessionFile) ? anchorEntryId : null,
	};
	const path = durableLedgerPath(sessionFile, sessionId);
	let created = false;
	let fd: number | undefined;
	try {
		const flags = constants.O_RDWR | constants.O_APPEND;
		try {
			fd = createRegularFileExclusive(path, flags, 0o600);
			created = true;
		} catch (error) {
			if (!isErrnoException(error, "EEXIST")) {
				throw error;
			}
			fd = openExistingRegularFileNoFollow(path, flags);
		}
		fchmodSync(fd, 0o600);
		const { size } = fstatSync(fd);
		const lastByte = Buffer.allocUnsafe(1);
		const needsFrameBoundary = size > 0 && readSync(fd, lastByte, 0, 1, size - 1) === 1 && lastByte[0] !== 0x0a;
		writeFileSync(fd, `${needsFrameBoundary ? "\n" : ""}${JSON.stringify(entry)}\n`);
		fsyncSync(fd);
		if (created) {
			fsyncDirectoryIfSupported(dirname(path));
		}
		return true;
	} catch {
		return false;
	} finally {
		if (fd !== undefined) {
			try {
				closeSync(fd);
			} catch {
				// fsync already established the durability decision.
			}
		}
	}
}

function hasJournalDestination(session: CloudLifecycleSessionState): boolean {
	return (
		durableWriterForTests !== undefined || (hasUsableText(session.sessionFile) && hasUsableText(session.sessionId))
	);
}

export function appendCloudLifecycleEntry(
	pi: Pick<ExtensionAPI, "appendEntry">,
	data: CursorCloudLifecycleEntryData | undefined,
	session: CloudLifecycleSessionState,
): boolean {
	if (!data || !hasJournalDestination(session)) {
		return false;
	}
	let anchorEntryId: string | undefined;
	try {
		const previousEntryId = durableWriterForTests ? undefined : session.getBranch?.().at(-1)?.id;
		pi.appendEntry<CursorCloudLifecycleEntryData>(CLOUD_LIFECYCLE_ENTRY_TYPE, data);
		const anchor = session.getBranch?.().at(-1);
		if (durableWriterForTests) {
			anchorEntryId = "test-cloud-lifecycle-entry";
		} else if (
			anchor?.type === "custom" &&
			anchor.customType === CLOUD_LIFECYCLE_ENTRY_TYPE &&
			anchor.id !== previousEntryId
		) {
			anchorEntryId = anchor.id;
		}
	} catch {
		return false;
	}
	return (
		anchorEntryId !== undefined &&
		fsyncCloudLifecycleSessionFile(session) &&
		appendDurableCloudLifecycleEntry(data, anchorEntryId, session)
	);
}

export function appendCloudLifecycleMutationEntry(
	pi: Pick<ExtensionAPI, "appendEntry"> | undefined,
	data: CursorCloudLifecycleEntryData | undefined,
	session: CloudLifecycleSessionState,
	anchorEntryId: string | undefined,
): boolean {
	if (
		!data ||
		!hasUsableText(anchorEntryId) ||
		!fsyncCloudLifecycleSessionFile(session) ||
		!appendDurableCloudLifecycleEntry(data, anchorEntryId, session)
	) {
		return false;
	}
	try {
		pi?.appendEntry<CursorCloudLifecycleEntryData>(CLOUD_LIFECYCLE_ENTRY_TYPE, data);
	} catch {
		// The fsynced mutation journal is authoritative.
	}
	return true;
}

export function readCursorCloudLifecycleEntries(entries: readonly SessionEntry[]): CursorCloudLifecycleEntryData[] {
	return entries.flatMap((entry) => {
		if (entry.type !== "custom" || entry.customType !== CLOUD_LIFECYCLE_ENTRY_TYPE) {
			return [];
		}
		const data = parseCloudLifecycleEntryData(entry.data);
		return data ? [data] : [];
	});
}

function readJournalLines(path: string): string[] {
	let fd: number;
	try {
		fd = openExistingRegularFileNoFollow(path, constants.O_RDONLY);
	} catch (error) {
		if (isErrnoException(error, "ENOENT")) {
			return [];
		}
		throw error;
	}
	try {
		return readFileSync(fd, "utf8").split(/\r?\n/);
	} finally {
		closeSync(fd);
	}
}

export function readDurableCloudLifecycleJournal(
	session: CloudLifecycleSessionState,
): ParsedDurableCloudLifecycleEntry[] {
	const { sessionFile, sessionId } = session;
	if (!hasUsableText(sessionFile) || !hasUsableText(sessionId)) {
		return [];
	}
	const lines = readJournalLines(durableLedgerPath(sessionFile, sessionId));
	const entries: ParsedDurableCloudLifecycleEntry[] = [];
	for (const line of lines) {
		if (line === "") {
			continue;
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch (error) {
			if (error instanceof SyntaxError) {
				continue;
			}
			throw error;
		}
		const raw = asRecord(parsed);
		if (
			raw?.["version"] !== DURABLE_LEDGER_VERSION ||
			raw["sessionId"] !== sessionId ||
			typeof raw["sessionFile"] !== "string"
		) {
			continue;
		}
		const anchorEntryId = raw["anchorEntryId"];
		if (anchorEntryId !== null && typeof anchorEntryId !== "string") {
			continue;
		}
		const data = parseCloudLifecycleEntryData(raw);
		if (data) {
			entries.push({ data, sessionFile: raw["sessionFile"], anchorEntryId });
		}
	}
	return entries;
}

export function readDurableCloudLifecycleEntries(session: CloudLifecycleSessionState): CursorCloudLifecycleEntryData[] {
	const { sessionFile } = session;
	if (!hasUsableText(sessionFile)) {
		return [];
	}
	const fileless = !existsSync(sessionFile);
	const branchIds = new Set((session.getBranch?.() ?? []).map((entry) => entry.id));
	return readDurableCloudLifecycleJournal(session).flatMap((entry) => {
		if (entry.data.action !== "record") {
			return [entry.data];
		}
		if (fileless) {
			return entry.anchorEntryId === null ? [entry.data] : [];
		}
		return entry.anchorEntryId !== null && branchIds.has(entry.anchorEntryId) ? [entry.data] : [];
	});
}

export function cloudLifecycleEntryKey(data: CursorCloudLifecycleEntryData): string {
	return JSON.stringify([data.action, data.agentId, data.teamId, data.runId, data.timestamp, data.branches]);
}

function reconcileDurableCloudLifecycleOrphans(
	pi: Pick<ExtensionAPI, "appendEntry">,
	session: CloudLifecycleSessionState,
): boolean {
	const { sessionFile } = session;
	if (!hasUsableText(sessionFile) || !existsSync(sessionFile)) {
		return true;
	}
	const journal = readDurableCloudLifecycleJournal(session);
	const claimedAgentIds = new Set(
		journal.flatMap((entry) =>
			entry.data.action === "record" && entry.anchorEntryId !== null ? [entry.data.agentId] : [],
		),
	);
	const latestOrphanByAgent = new Map<string, ParsedDurableCloudLifecycleEntry>();
	for (const entry of journal) {
		if (entry.data.action === "record" && entry.anchorEntryId === null) {
			latestOrphanByAgent.set(entry.data.agentId, entry);
		}
	}
	const branch = session.getBranch?.() ?? [];
	for (const [agentId, orphan] of latestOrphanByAgent) {
		if (claimedAgentIds.has(agentId)) {
			continue;
		}
		const matchingEntry = branch.findLast((entry) => {
			if (entry.type !== "custom" || entry.customType !== CLOUD_LIFECYCLE_ENTRY_TYPE) {
				return false;
			}
			const data = parseCloudLifecycleEntryData(entry.data);
			return data !== undefined && cloudLifecycleEntryKey(data) === cloudLifecycleEntryKey(orphan.data);
		});
		if (matchingEntry) {
			if (
				!fsyncCloudLifecycleSessionFile(session) ||
				!appendDurableCloudLifecycleEntry(orphan.data, matchingEntry.id, session)
			) {
				return false;
			}
			continue;
		}
		if (orphan.sessionFile !== sessionFile && !appendCloudLifecycleEntry(pi, orphan.data, session)) {
			return false;
		}
	}
	return true;
}

export function reconcileDurableCloudLifecycleOrphansForCommand(
	pi: Pick<ExtensionAPI, "appendEntry">,
	ui: ExtensionCommandContext["ui"],
	session: CloudLifecycleSessionState,
): boolean {
	if (reconcileDurableCloudLifecycleOrphans(pi, session)) {
		return true;
	}
	ui.notify("Unable to reconcile the durable Cursor cloud lifecycle journal with this session branch.", "error");
	return false;
}

export const __testUtils = {
	reset: (): void => {
		durableWriterForTests = undefined;
		sessionFsyncForTests = undefined;
	},
	setDurableWriter: (writer: ((data: CursorCloudLifecycleEntryData) => boolean) | undefined): void => {
		durableWriterForTests = writer;
	},
	setSessionFsync: (fsync: (() => boolean) | undefined): void => {
		sessionFsyncForTests = fsync;
	},
	durableLedgerPath,
};
