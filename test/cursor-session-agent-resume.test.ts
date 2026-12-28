import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent";
import {
	cursorSessionScopeKeyForManager,
	getCursorSessionScopeSnapshot,
	registerCursorSessionScope,
	__testUtils as scopeTestUtils,
} from "../src/cursor-session-scope.js";
import {
	captureCursorSessionAgentResumeOrigin,
	CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE,
	getMatchingCursorSessionAgentResumeHandle,
	parseCursorSessionAgentResumeEntryData,
	readResumableCursorSessionAgentIds,
	registerCursorSessionAgentResume,
	__testUtils as resumeTestUtils,
	type CursorSessionAgentResumeEntryData,
	type CursorSessionAgentResumeOrigin,
	type PendingCursorSessionAgentResumeHandle,
} from "../src/cursor-session-agent-resume.js";
import { createPiHarness, makeAssistantMessage } from "./helpers/pi-harness.js";

const runtimeScopeKey = (pi: object) => getCursorSessionScopeSnapshot(pi).scopeKey;

function captureOrigin(pi: object): CursorSessionAgentResumeOrigin {
	const origin = captureCursorSessionAgentResumeOrigin(runtimeScopeKey(pi));
	if (!origin) {
		throw new Error("resume state is not bound to this session");
	}
	return origin;
}

/** A send issued and committed in the current turn, as the direct provider path does. */
function publishSend(pi: object, handle: PendingCursorSessionAgentResumeHandle): void {
	captureOrigin(pi).capture(handle).publish();
}

function messageEntry(id: string, parentId: string | null, role: "user" | "assistant" = "user"): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp: "2026-07-07T00:00:00.000Z",
		message: role === "assistant" ? makeAssistantMessage("") : { role: "user", content: "hello", timestamp: 1 },
	};
}

function resumeEntry(id: string, parentId: string | null, data: CursorSessionAgentResumeEntryData): SessionEntry {
	return {
		type: "custom",
		id,
		parentId,
		timestamp: "2026-07-07T00:00:00.000Z",
		customType: CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE,
		data,
	};
}

describe("cursor-session-agent-resume", () => {
	beforeEach(() => {
		scopeTestUtils.reset();
		resumeTestUtils.reset();
		vi.clearAllMocks();
	});

	it("rejects non-local and malformed agent IDs in persisted resume records", () => {
		const valid = {
			version: 2,
			storeIdentity: { version: 1, stateRoot: "/tmp/cursor-sdk-state/workspace" },
			runtime: "local",
			agentId: "agent-local-1",
			scopeKey: "/tmp/session.jsonl",
			cwd: "/tmp/project",
			poolKey: "pool-1",
			branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
			compactionGeneration: 0,
			sendState: { bootstrapped: true, contextFingerprint: "fp", incrementalSendCount: 0 },
			createdAt: "2026-07-07T00:00:00.000Z",
		};

		expect(parseCursorSessionAgentResumeEntryData(valid)?.agentId).toBe("agent-local-1");
		expect(parseCursorSessionAgentResumeEntryData({ ...valid, version: 1 })).toBeUndefined();
		expect(parseCursorSessionAgentResumeEntryData({ ...valid, storeIdentity: undefined })).toBeUndefined();
		expect(
			parseCursorSessionAgentResumeEntryData({ ...valid, agentId: `agent-${"a".repeat(250)}` })?.agentId,
		).toHaveLength(256);
		for (const agentId of [
			"bc-cloud-1",
			"not-local",
			"agent-",
			"agent-with space",
			"agent-path/value",
			"agent-dot.value",
			"agent-control\nvalue",
			"agent-*",
			"agent-?",
			`agent-${"a".repeat(251)}`,
		]) {
			expect(parseCursorSessionAgentResumeEntryData({ ...valid, agentId }), agentId).toBeUndefined();
		}
		expect(
			parseCursorSessionAgentResumeEntryData({
				...valid,
				cleanupCandidates: ["agent-old", "bc-cloud-1", "agent-*", "agent-with_under"].map((agentId) => ({ agentId })),
			})?.cleanupCandidates,
		).toEqual([{ agentId: "agent-old" }, { agentId: "agent-with_under" }]);
	});

	it("restores only resume handles recorded on the active pi branch prefix", async () => {
		const pi = createPiHarness();
		registerCursorSessionScope(pi);
		registerCursorSessionAgentResume(pi);
		const first = messageEntry("u1", null);
		const branchHash = resumeTestUtils.hashBranchStep(resumeTestUtils.EMPTY_BRANCH_HASH, first);
		const handle: CursorSessionAgentResumeEntryData = {
			version: 2,
			storeIdentity: { version: 1, stateRoot: "/tmp/cursor-sdk-state/workspace" },
			runtime: "local",
			agentId: "agent-1",
			scopeKey: "/tmp/session.jsonl",
			sessionFile: "/tmp/session.jsonl",
			sessionId: "session-1",
			cwd: "/tmp/project",
			poolKey: "pool-1",
			branchPathHash: branchHash,
			compactionGeneration: 0,
			sendState: { bootstrapped: true, contextFingerprint: "fp", incrementalSendCount: 2 },
			createdAt: "2026-07-07T00:00:00.000Z",
		};

		const persistedBranch = [first, resumeEntry("r1", "u1", handle)];
		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
				getSessionId: vi.fn<() => string>(() => "session-1"),
				getBranch: vi.fn<() => SessionEntry[]>(() => persistedBranch),
			},
		});
		await pi.runBeforeAgentStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
				getSessionId: vi.fn<() => string>(() => "session-1"),
				getBranch: vi.fn<() => SessionEntry[]>(() => [...persistedBranch, messageEntry("u2", "r1")]),
			},
		});

		expect(getMatchingCursorSessionAgentResumeHandle("pool-1", runtimeScopeKey(pi))).toMatchObject({
			agentId: "agent-1",
			sendState: { bootstrapped: true, contextFingerprint: "fp", incrementalSendCount: 2 },
		});
	});

	it("keeps a handle resumable and protected from cleanup across Pi usage-only entries", async () => {
		const manager = SessionManager.inMemory("/tmp/project");
		const pi = createPiHarness();
		pi.appendEntry.mockImplementation((type, data) => {
			manager.appendCustomEntry(type, data);
		});
		registerCursorSessionScope(pi);
		registerCursorSessionAgentResume(pi);
		const ctx = { cwd: manager.getCwd(), sessionManager: manager };
		await pi.runSessionStart(ctx);
		manager.appendMessage({ role: "user", content: "Hello", timestamp: 1 });
		manager.appendMessage(makeAssistantMessage("Done"));
		publishSend(pi, {
			runtime: "local",
			agentId: "agent-1",
			poolKey: "pool-1",
			sendState: { bootstrapped: true, contextFingerprint: "fp", incrementalSendCount: 0 },
			storeIdentity: { version: 1, stateRoot: "/tmp/store" },
		});
		await pi.runTurnEnd({}, ctx);
		manager.appendUsage("subagent", "cursor", "test-model", {
			...makeAssistantMessage().usage,
			input: 10,
			totalTokens: 10,
		});
		await pi.runBeforeAgentStart(ctx);

		expect(getMatchingCursorSessionAgentResumeHandle("pool-1", runtimeScopeKey(pi))?.agentId).toBe("agent-1");
		expect(
			readResumableCursorSessionAgentIds(manager.getEntries(), {
				scopeKey: cursorSessionScopeKeyForManager(manager),
				sessionId: manager.getSessionId(),
				cwd: ctx.cwd,
			}),
		).toEqual(["agent-1"]);
	});

	it("rejects a prompt that Pi persisted before a hard-killed provider process exited", async () => {
		const tempDir = mkdtempSync(join(tmpdir(), "cursor-resume-hard-kill-"));
		try {
			const manager = SessionManager.create(tempDir, tempDir, { id: "hard-kill-session" });
			manager.appendMessage({ role: "user", content: "completed prompt", timestamp: 1 });
			manager.appendMessage(makeAssistantMessage("completed answer"));
			const branch = manager.getBranch();
			const branchPathHash = branch.reduce(resumeTestUtils.hashBranchStep, resumeTestUtils.EMPTY_BRANCH_HASH);
			const sessionFile = manager.getSessionFile();
			assert.isDefined(sessionFile);
			manager.appendCustomEntry(CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE, {
				version: 2,
				storeIdentity: { version: 1, stateRoot: "/tmp/cursor-sdk-state/workspace" },
				runtime: "local",
				agentId: "agent-before-crash",
				scopeKey: sessionFile,
				sessionFile,
				sessionId: manager.getSessionId(),
				cwd: tempDir,
				poolKey: "pool-1",
				branchPathHash,
				compactionGeneration: 0,
				sendState: { bootstrapped: true, contextFingerprint: "fp", incrementalSendCount: 1 },
				createdAt: "2026-07-07T00:00:00.000Z",
			} satisfies CursorSessionAgentResumeEntryData);
			const child = spawnSync(
				process.execPath,
				[
					"--input-type=module",
					"-e",
					`import { SessionManager } from "@earendil-works/pi-coding-agent"; const manager = SessionManager.open(${JSON.stringify(sessionFile)}); manager.appendMessage({ role: "user", content: "submitted before crash", timestamp: 2 }); process.kill(process.pid, "SIGKILL");`,
				],
				{ cwd: process.cwd(), encoding: "utf8" },
			);
			expect(child.status).not.toBe(0);

			const reopened = SessionManager.open(sessionFile, tempDir, tempDir);
			const pi = createPiHarness();
			registerCursorSessionScope(pi);
			registerCursorSessionAgentResume(pi);
			await pi.runSessionStart({ cwd: tempDir, sessionManager: reopened });
			await pi.runBeforeAgentStart({ cwd: tempDir, sessionManager: reopened });

			expect(reopened.getBranch().at(-1)).toMatchObject({ type: "message", message: { role: "user" } });
			expect(getMatchingCursorSessionAgentResumeHandle("pool-1", runtimeScopeKey(pi))).toBeUndefined();
		} finally {
			rmSync(tempDir, { recursive: true, force: true });
		}
	}, 5_000);

	it("defers resume handle persistence until turn end so it records the completed assistant path", async () => {
		const pi = createPiHarness();
		registerCursorSessionScope(pi);
		registerCursorSessionAgentResume(pi);
		const first = messageEntry("u1", null);
		const second = messageEntry("u2", "u1");
		const assistant = messageEntry("a1", "u2", "assistant");
		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
				getSessionId: vi.fn<() => string>(() => "session-1"),
				getBranch: vi.fn<() => SessionEntry[]>(() => [first]),
			},
		});
		await pi.runBeforeAgentStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
				getSessionId: vi.fn<() => string>(() => "session-1"),
				getBranch: vi.fn<() => SessionEntry[]>(() => [first, second]),
			},
		});

		pi.appendEntry.mockClear();
		publishSend(pi, {
			runtime: "local",
			agentId: "agent-1",
			poolKey: "pool-1",
			sendState: { bootstrapped: true, contextFingerprint: "fp", incrementalSendCount: 0 },
			storeIdentity: { version: 1, stateRoot: "/tmp/store" },
		});

		expect(pi.appendEntry).not.toHaveBeenCalled();
		await pi.runTurnEnd(
			{},
			{
				cwd: "/tmp/project",
				sessionManager: {
					getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
					getSessionId: vi.fn<() => string>(() => "session-1"),
					getBranch: vi.fn<() => SessionEntry[]>(() => [first, second, assistant]),
				},
			},
		);

		const expectedHash = resumeTestUtils.hashBranchStep(
			resumeTestUtils.hashBranchStep(resumeTestUtils.hashBranchStep(resumeTestUtils.EMPTY_BRANCH_HASH, first), second),
			assistant,
		);
		expect(pi.appendEntry).toHaveBeenCalledWith(
			CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE,
			expect.objectContaining({ branchPathHash: expectedHash }),
		);
	});

	it("rejects restored handles when a later assistant exists without a newer resume entry", async () => {
		const pi = createPiHarness();
		registerCursorSessionScope(pi);
		registerCursorSessionAgentResume(pi);
		const first = messageEntry("u1", null);
		const branchHash = resumeTestUtils.hashBranchStep(resumeTestUtils.EMPTY_BRANCH_HASH, first);
		const handle: CursorSessionAgentResumeEntryData = {
			version: 2,
			storeIdentity: { version: 1, stateRoot: "/tmp/cursor-sdk-state/workspace" },
			runtime: "local",
			agentId: "agent-1",
			scopeKey: "/tmp/session.jsonl",
			sessionFile: "/tmp/session.jsonl",
			sessionId: "session-1",
			cwd: "/tmp/project",
			poolKey: "pool-1",
			branchPathHash: branchHash,
			compactionGeneration: 0,
			sendState: { bootstrapped: true, contextFingerprint: "fp", incrementalSendCount: 2 },
			createdAt: "2026-07-07T00:00:00.000Z",
		};

		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
				getSessionId: vi.fn<() => string>(() => "session-1"),
				getBranch: vi.fn<() => SessionEntry[]>(() => [
					first,
					resumeEntry("r1", "u1", handle),
					messageEntry("a1", "r1", "assistant"),
				]),
			},
		});

		expect(getMatchingCursorSessionAgentResumeHandle("pool-1", runtimeScopeKey(pi))).toBeUndefined();
	});

	it("uses append order to supersede an earlier handle with its successor", async () => {
		const pi = createPiHarness();
		registerCursorSessionScope(pi);
		registerCursorSessionAgentResume(pi);
		const first = messageEntry("u1", null);
		const assistant = messageEntry("a1", "u1", "assistant");
		const baseHash = resumeTestUtils.hashBranchStep(
			resumeTestUtils.hashBranchStep(resumeTestUtils.EMPTY_BRANCH_HASH, first),
			assistant,
		);
		const oldHandle: CursorSessionAgentResumeEntryData = {
			version: 2,
			storeIdentity: { version: 1, stateRoot: "/tmp/cursor-sdk-state/workspace" },
			runtime: "local",
			agentId: "agent-1",
			scopeKey: "/tmp/session.jsonl",
			sessionFile: "/tmp/session.jsonl",
			sessionId: "session-1",
			cwd: "/tmp/project",
			poolKey: "pool-1",
			branchPathHash: baseHash,
			compactionGeneration: 0,
			sendState: { bootstrapped: true, contextFingerprint: "fp-old", incrementalSendCount: 0 },
			createdAt: "2026-07-07T00:01:00.000Z",
		};
		const oldResume = resumeEntry("r1", "a1", oldHandle);
		const futureUser = messageEntry("u2", "r1");
		const futureAssistant = messageEntry("a2", "u2", "assistant");
		const futureHash = resumeTestUtils.hashBranchStep(
			resumeTestUtils.hashBranchStep(baseHash, futureUser),
			futureAssistant,
		);
		const newerHandle: CursorSessionAgentResumeEntryData = {
			...oldHandle,
			branchPathHash: futureHash,
			sendState: { bootstrapped: true, contextFingerprint: "fp-new", incrementalSendCount: 1 },
			createdAt: "2026-07-07T00:00:00.000Z",
		};
		const newerResume = resumeEntry("r2", "a2", newerHandle);
		const treeUser = messageEntry("u3", "r1");
		const allEntries = [first, assistant, oldResume, futureUser, futureAssistant, newerResume, treeUser];

		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
				getSessionId: vi.fn<() => string>(() => "session-1"),
				getBranch: vi.fn<() => SessionEntry[]>(() => [first, assistant, oldResume, treeUser]),
				getEntries: vi.fn<() => SessionEntry[]>(() => allEntries),
			},
		});

		expect(getMatchingCursorSessionAgentResumeHandle("pool-1", runtimeScopeKey(pi))).toBeUndefined();

		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
				getSessionId: vi.fn<() => string>(() => "session-1"),
				getBranch: vi.fn<() => SessionEntry[]>(() => [
					first,
					assistant,
					oldResume,
					futureUser,
					futureAssistant,
					newerResume,
				]),
				getEntries: vi.fn<() => SessionEntry[]>(() => allEntries),
			},
		});

		expect(getMatchingCursorSessionAgentResumeHandle("pool-1", runtimeScopeKey(pi))).toMatchObject({
			agentId: "agent-1",
			sendState: { contextFingerprint: "fp-new", incrementalSendCount: 1 },
		});
	});

	it("restores a long resume history without positional array rescans", async () => {
		const pi = createPiHarness();
		registerCursorSessionScope(pi);
		registerCursorSessionAgentResume(pi);
		const entries = Array.from({ length: 2_000 }, (_, index) =>
			resumeEntry(`r${index}`, index === 0 ? null : `r${index - 1}`, {
				version: 2,
				storeIdentity: { version: 1, stateRoot: "/tmp/cursor-sdk-state/workspace" },
				runtime: "local",
				agentId: "agent-1",
				scopeKey: "/tmp/session.jsonl",
				sessionFile: "/tmp/session.jsonl",
				sessionId: "session-1",
				cwd: "/tmp/project",
				poolKey: "pool-1",
				branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
				compactionGeneration: 0,
				sendState: { bootstrapped: true, contextFingerprint: `fp-${index}`, incrementalSendCount: index },
				createdAt: "2026-07-07T00:00:00.000Z",
			}),
		);
		entries.indexOf = vi.fn<typeof entries.indexOf>(() => {
			throw new Error("indexOf rescan");
		});
		entries.findIndex = vi.fn<typeof entries.findIndex>(() => {
			throw new Error("findIndex rescan");
		});

		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
				getSessionId: vi.fn<() => string>(() => "session-1"),
				getBranch: vi.fn<() => SessionEntry[]>(() => entries),
				getEntries: vi.fn<() => SessionEntry[]>(() => entries),
			},
		});

		expect(entries.indexOf).not.toHaveBeenCalled();
		expect(entries.findIndex).not.toHaveBeenCalled();
		expect(getMatchingCursorSessionAgentResumeHandle("pool-1", runtimeScopeKey(pi))).toMatchObject({
			sendState: { contextFingerprint: "fp-1999", incrementalSendCount: 1999 },
		});
	});

	it("records the previous local agent as a cleanup candidate when a new agent replaces it", async () => {
		const pi = createPiHarness();
		registerCursorSessionScope(pi);
		registerCursorSessionAgentResume(pi);
		const first = messageEntry("u1", null);
		const branchHash = resumeTestUtils.hashBranchStep(resumeTestUtils.EMPTY_BRANCH_HASH, first);
		const oldHandle: CursorSessionAgentResumeEntryData = {
			version: 2,
			storeIdentity: { version: 1, stateRoot: "/tmp/cursor-sdk-state/workspace" },
			runtime: "local",
			agentId: "agent-old",
			scopeKey: "/tmp/session.jsonl",
			sessionFile: "/tmp/session.jsonl",
			sessionId: "session-1",
			cwd: "/tmp/project",
			poolKey: "pool-old",
			branchPathHash: branchHash,
			compactionGeneration: 0,
			sendState: { bootstrapped: true, contextFingerprint: "fp-old", incrementalSendCount: 1 },
			createdAt: "2026-07-07T00:00:00.000Z",
		};
		const oldResume = resumeEntry("r1", "u1", oldHandle);
		const branch = [first, oldResume, messageEntry("u2", "r1")];

		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
				getSessionId: vi.fn<() => string>(() => "session-1"),
				getBranch: vi.fn<() => SessionEntry[]>(() => branch),
				getEntries: vi.fn<() => SessionEntry[]>(() => branch),
			},
		});
		publishSend(pi, {
			runtime: "local",
			agentId: "agent-new",
			poolKey: "pool-new",
			sendState: { bootstrapped: true, contextFingerprint: "fp-new", incrementalSendCount: 0 },
			storeIdentity: { version: 1, stateRoot: "/tmp/store-new" },
		});

		await pi.runTurnEnd({}, { sessionManager: { getBranch: vi.fn<() => SessionEntry[]>(() => branch) } });

		expect(pi.appendEntry).toHaveBeenCalledWith(
			CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE,
			expect.objectContaining({
				version: 2,
				agentId: "agent-new",
				storeIdentity: { version: 1, stateRoot: "/tmp/store-new" },
				cleanupCandidates: [{ agentId: "agent-old", storeIdentity: oldHandle.storeIdentity }],
			}),
		);
	});

	it("rejects copied resume entries from another session identity", async () => {
		const pi = createPiHarness();
		registerCursorSessionScope(pi);
		registerCursorSessionAgentResume(pi);
		const first = messageEntry("u1", null);
		const branchHash = resumeTestUtils.hashBranchStep(resumeTestUtils.EMPTY_BRANCH_HASH, first);
		const copied: CursorSessionAgentResumeEntryData = {
			version: 2,
			storeIdentity: { version: 1, stateRoot: "/tmp/cursor-sdk-state/workspace" },
			runtime: "local",
			agentId: "agent-1",
			scopeKey: "/tmp/original.jsonl",
			sessionFile: "/tmp/original.jsonl",
			sessionId: "original-session",
			cwd: "/tmp/project",
			poolKey: "pool-1",
			branchPathHash: branchHash,
			compactionGeneration: 0,
			sendState: { bootstrapped: true, contextFingerprint: "fp", incrementalSendCount: 0 },
			createdAt: "2026-07-07T00:00:00.000Z",
		};

		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: vi.fn<() => string>(() => "/tmp/clone.jsonl"),
				getSessionId: vi.fn<() => string>(() => "clone-session"),
				getBranch: vi.fn<() => SessionEntry[]>(() => [first, resumeEntry("r1", "u1", copied)]),
			},
		});

		expect(getMatchingCursorSessionAgentResumeHandle("pool-1", runtimeScopeKey(pi))).toBeUndefined();
	});

	it("clears restored handles on tree navigation and compaction", async () => {
		const pi = createPiHarness();
		registerCursorSessionScope(pi);
		registerCursorSessionAgentResume(pi);
		await pi.runSessionStart({ cwd: "/tmp/project", sessionManager: { getSessionFile: () => "/tmp/session.jsonl" } });
		resumeTestUtils.set({
			scopeKey: "/tmp/session.jsonl",
			runtimeScopeKey: runtimeScopeKey(pi),
			sessionFile: "/tmp/session.jsonl",
			cwd: "/tmp/project",
			branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
			compactionGeneration: 0,
			activeHandle: {
				version: 2,
				storeIdentity: { version: 1, stateRoot: "/tmp/cursor-sdk-state/workspace" },
				runtime: "local",
				agentId: "agent-1",
				scopeKey: "/tmp/session.jsonl",
				sessionFile: "/tmp/session.jsonl",
				cwd: "/tmp/project",
				poolKey: "pool-1",
				branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
				compactionGeneration: 0,
				sendState: { bootstrapped: true, contextFingerprint: "fp", incrementalSendCount: 0 },
				createdAt: "2026-07-07T00:00:00.000Z",
			},
		});
		await pi.runSessionTree();
		expect(getMatchingCursorSessionAgentResumeHandle("pool-1", runtimeScopeKey(pi))).toBeUndefined();

		resumeTestUtils.set({
			scopeKey: "/tmp/session.jsonl",
			runtimeScopeKey: runtimeScopeKey(pi),
			activeHandle: {
				version: 2,
				storeIdentity: { version: 1, stateRoot: "/tmp/cursor-sdk-state/workspace" },
				runtime: "local",
				agentId: "agent-1",
				scopeKey: "/tmp/session.jsonl",
				sessionFile: "/tmp/session.jsonl",
				cwd: "/tmp/project",
				poolKey: "pool-1",
				branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
				compactionGeneration: 0,
				sendState: { bootstrapped: true, contextFingerprint: "fp", incrementalSendCount: 0 },
				createdAt: "2026-07-07T00:00:00.000Z",
			},
		});
		await pi.runSessionCompact();
		expect(getMatchingCursorSessionAgentResumeHandle("pool-1", runtimeScopeKey(pi))).toBeUndefined();
	});

	it("invalidates an ordinary pending handle when compaction completes", async () => {
		const pi = createPiHarness();
		registerCursorSessionScope(pi);
		registerCursorSessionAgentResume(pi);
		const first = messageEntry("u1", null);
		const compact = {
			type: "compaction" as const,
			id: "c1",
			parentId: "u1",
			timestamp: "2026-07-07T00:00:00.000Z",
			summary: "compacted",
			firstKeptEntryId: "u2",
			tokensBefore: 50_000,
		};
		const after = messageEntry("u2", "c1");

		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
				getSessionId: vi.fn<() => string>(() => "session-1"),
				getBranch: vi.fn<() => SessionEntry[]>(() => [first]),
				getEntries: vi.fn<() => SessionEntry[]>(() => [first]),
			},
		});
		publishSend(pi, {
			runtime: "local",
			agentId: "agent-conversation",
			poolKey: "pool-1",
			sendState: { bootstrapped: true, contextFingerprint: "ordinary-context", incrementalSendCount: 0 },
			storeIdentity: { version: 1, stateRoot: "/tmp/store" },
		});
		expect(resumeTestUtils.stateFor(runtimeScopeKey(pi))?.pendingPublication?.agentId).toBe("agent-conversation");

		await pi.runSessionCompact(
			{
				compactionEntry: compact,
			},
			{
				sessionManager: {
					getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
					getSessionId: vi.fn<() => string>(() => "session-1"),
					getBranch: vi.fn<() => SessionEntry[]>(() => [first, compact, after]),
					getEntries: vi.fn<() => SessionEntry[]>(() => [first, compact, after]),
				},
			},
		);
		expect(resumeTestUtils.stateFor(runtimeScopeKey(pi))?.pendingPublication).toBeUndefined();

		pi.appendEntry.mockClear();
		await pi.runTurnEnd(
			{},
			{
				sessionManager: {
					getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
					getSessionId: vi.fn<() => string>(() => "session-1"),
					getBranch: vi.fn<() => SessionEntry[]>(() => [first, compact, after]),
				},
			},
		);
		expect(pi.appendEntry).not.toHaveBeenCalled();
	});

	it("drops the ordinary pending handle at compaction start without disabling later conversation commits", async () => {
		const manager = SessionManager.inMemory("/tmp/project");
		const pi = createPiHarness();
		pi.appendEntry.mockImplementation((type, data) => {
			manager.appendCustomEntry(type, data);
		});
		registerCursorSessionScope(pi);
		registerCursorSessionAgentResume(pi);
		const ctx = { cwd: "/tmp/project", sessionManager: manager };
		await pi.runSessionStart(ctx);
		const pending = {
			runtime: "local" as const,
			agentId: "agent-conversation",
			poolKey: "pool-1",
			sendState: { bootstrapped: true as const, contextFingerprint: "ordinary-context", incrementalSendCount: 0 },
			storeIdentity: { version: 1 as const, stateRoot: "/tmp/store" },
		};
		publishSend(pi, pending);
		await pi.runSessionBeforeCompact();
		await pi.runTurnEnd({}, ctx);
		expect(manager.getEntries()).toHaveLength(0);
		publishSend(pi, pending);
		await pi.runTurnEnd({}, ctx);
		const entries = manager.getEntries();
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			type: "custom",
			customType: CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE,
			data: { agentId: "agent-conversation", compactionGeneration: 0 },
		});
	});

	it("publishes a send only at a turn boundary in the session lineage that issued it", async () => {
		const manager = SessionManager.inMemory("/tmp/project");
		const pi = createPiHarness();
		pi.appendEntry.mockImplementation((type, data) => {
			manager.appendCustomEntry(type, data);
		});
		registerCursorSessionScope(pi);
		registerCursorSessionAgentResume(pi);
		const ctx = { cwd: "/tmp/project", sessionManager: manager };
		await pi.runSessionStart(ctx);
		const handle: PendingCursorSessionAgentResumeHandle = {
			runtime: "local",
			agentId: "agent-live",
			poolKey: "pool-1",
			sendState: { bootstrapped: true, contextFingerprint: "issued-context", incrementalSendCount: 0 },
			storeIdentity: { version: 1, stateRoot: "/tmp/store" },
		};
		const resumeEntries = () =>
			manager
				.getEntries()
				.filter((entry) => entry.type === "custom" && entry.customType === CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE);

		// A live run is issued in one turn and committed in a later replay turn; earlier boundaries carry nothing.
		manager.appendMessage({ role: "user", content: "issue the send", timestamp: 1 });
		const issued = captureOrigin(pi);
		manager.appendMessage(makeAssistantMessage(""));
		const committed = issued.capture(handle);
		await pi.runTurnEnd({}, ctx);
		expect(resumeEntries()).toHaveLength(0);
		manager.appendMessage(makeAssistantMessage("delivered answer"));
		committed.publish();
		await pi.runTurnEnd({}, ctx);
		const tail = manager.getBranch().slice(-2);
		expect(tail).toHaveLength(2);
		expect(tail[0]).toMatchObject({ type: "message", message: { role: "assistant" } });
		expect(tail[1]).toMatchObject({ data: { agentId: "agent-live" } });
		assert(tail[1]?.type === "custom" && typeof tail[1].data === "object" && tail[1].data !== null);
		expect("sendState" in tail[1].data ? tail[1].data.sendState : undefined).toEqual(handle.sendState);

		for (const [lineageChange, change] of [
			["tree navigation", () => pi.runSessionTree({}, ctx)],
			["session start", () => pi.runSessionStart(ctx)],
			["compaction start", () => pi.runSessionBeforeCompact({}, ctx)],
			["compaction", () => pi.runSessionCompact({}, ctx)],
		] as const) {
			const before = resumeEntries().length;
			const origin = captureOrigin(pi);
			await change();
			origin.capture({ ...handle, agentId: "agent-crossed" }).publish();
			await pi.runTurnEnd({}, ctx);
			expect(resumeEntries(), lineageChange).toHaveLength(before);
		}
	});
});
