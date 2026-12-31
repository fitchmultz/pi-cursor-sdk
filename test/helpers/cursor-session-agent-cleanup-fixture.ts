import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { vi, type Mock } from "vitest";
import {
	CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE,
	type runCursorSessionAgentCleanupCommand,
	__testUtils as cleanupTestUtils,
	type CursorSessionAgentCleanupEntryData,
	type CursorSessionAgentCleanupScope,
} from "../../src/cursor-session-agent-cleanup.js";
import {
	CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE,
	type CursorSessionAgentResumeEntryData,
} from "../../src/cursor-session-agent-resume.js";
import { __testUtils as scopeTestUtils } from "../../src/cursor-session-scope.js";
import { __testUtils as storeTestUtils } from "../../src/cursor-session-store.js";
import { installCursorSessionStoreMock } from "./cursor-session-store.js";
import { makeAssistantMessage } from "./pi-harness.js";
import { required } from "./required.js";

export type CleanupAppendEntry = Parameters<typeof runCursorSessionAgentCleanupCommand>[0]["appendEntry"];
export type CleanupDeleteAgent = NonNullable<Parameters<typeof cleanupTestUtils.setSdkOperations>[0]>["delete"];
export type CleanupNotify = Parameters<typeof runCursorSessionAgentCleanupCommand>[2]["ui"]["notify"];

export const DEFAULT_CLEANUP_SCOPE: CursorSessionAgentCleanupScope = {
	scopeKey: "/tmp/session.jsonl",
	sessionFile: "/tmp/session.jsonl",
	sessionId: "session-1",
	cwd: "/tmp/project",
};

export function resumeData(
	agentId: string,
	extra: Partial<CursorSessionAgentResumeEntryData> = {},
): CursorSessionAgentResumeEntryData {
	return {
		version: 2,
		storeIdentity: { version: 1, stateRoot: "/tmp/cursor-sdk-state/workspace" },
		runtime: "local",
		agentId,
		scopeKey: DEFAULT_CLEANUP_SCOPE.scopeKey,
		sessionFile: "/tmp/session.jsonl",
		sessionId: "session-1",
		cwd: DEFAULT_CLEANUP_SCOPE.cwd,
		poolKey: "pool-1",
		branchPathHash: "hash",
		compactionGeneration: 0,
		sendState: { bootstrapped: true, contextFingerprint: "fp", incrementalSendCount: 0 },
		createdAt: "2026-07-08T00:00:00.000Z",
		...extra,
	};
}

export function resumeEntry(id: string, data: CursorSessionAgentResumeEntryData): SessionEntry {
	return {
		type: "custom",
		id,
		parentId: null,
		timestamp: data.createdAt,
		customType: CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE,
		data,
	};
}

export function messageEntry(id: string, parentId: string | null, role: "user" | "assistant"): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp: "2026-07-08T00:00:00.000Z",
		message: role === "assistant" ? makeAssistantMessage("") : { role: "user", content: "hello", timestamp: 1 },
	};
}

export function cleanupEntry(
	id: string,
	data: CursorSessionAgentCleanupEntryData,
	parentId: string | null = null,
): SessionEntry {
	return {
		type: "custom",
		id,
		parentId,
		timestamp: data.timestamp,
		customType: CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE,
		data,
	};
}

export function linearEntries(entries: SessionEntry[]): SessionEntry[] {
	return entries.map((entry, index) => ({ ...entry, parentId: entries[index - 1]?.id ?? null }));
}

export function parseCleanupPhase(value: unknown): string | undefined {
	return cleanupTestUtils.parseCleanupEntryData(value)?.phase;
}

export function makeRecordingAppendEntry(entries: SessionEntry[]): Mock<CleanupAppendEntry> {
	let appendId = 0;
	return vi.fn<CleanupAppendEntry>((_type: string, value?: unknown) => {
		entries.push(
			cleanupEntry(
				`c${++appendId}`,
				required(cleanupTestUtils.parseCleanupEntryData(value), "Invalid cleanup test entry"),
				entries.at(-1)?.id ?? null,
			),
		);
	});
}

export function makeCleanupContext(
	entries: SessionEntry[],
	branch: SessionEntry[] = entries,
): {
	cwd: string;
	sessionManager: {
		getEntries: Mock<() => SessionEntry[]>;
		getBranch: Mock<() => SessionEntry[]>;
		getSessionFile: Mock<() => string>;
		getSessionId: Mock<() => string>;
	};
	ui: { notify: Mock<CleanupNotify> };
} {
	return {
		cwd: DEFAULT_CLEANUP_SCOPE.cwd,
		sessionManager: {
			getEntries: vi.fn<() => SessionEntry[]>(() => entries),
			getBranch: vi.fn<() => SessionEntry[]>(() => branch),
			getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
			getSessionId: vi.fn<() => string>(() => "session-1"),
		},
		ui: { notify: vi.fn<CleanupNotify>() },
	};
}

export function resetCleanupTestState(): void {
	installCursorSessionStoreMock();
	cleanupTestUtils.reset();
	cleanupTestUtils.setAppendDurability(() => true);
	scopeTestUtils.reset();
	scopeTestUtils.set(DEFAULT_CLEANUP_SCOPE.cwd, "/tmp/session.jsonl", "session-1");
	vi.clearAllMocks();
}

export function teardownCleanupTestState(): void {
	vi.unstubAllEnvs();
	cleanupTestUtils.reset();
	storeTestUtils.setSdkOperations(undefined);
	scopeTestUtils.reset();
}
