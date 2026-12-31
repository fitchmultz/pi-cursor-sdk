import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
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
	type PendingCursorSessionAgentResumeHandle,
} from "../src/cursor-session-agent-resume.js";
import { createPiHarness, makeAssistantMessage } from "./helpers/pi-harness.js";
import { required } from "./helpers/required.js";

const cwd = "/tmp/project";
const handle = {
	runtime: "local",
	agentId: "agent-1",
	poolKey: "pool-1",
	sendState: { bootstrapped: true, contextFingerprint: "fp", incrementalSendCount: 2 },
	storeIdentity: { version: 1, stateRoot: "/tmp/store" },
} satisfies PendingCursorSessionAgentResumeHandle;

async function startResumeSession(manager = SessionManager.inMemory(cwd)) {
	const pi = createPiHarness();
	pi.appendEntry.mockImplementation((type, data) => {
		manager.appendCustomEntry(type, data);
	});
	registerCursorSessionScope(pi);
	registerCursorSessionAgentResume(pi);
	const ctx = { cwd: manager.getCwd(), sessionManager: manager };
	await pi.runSessionStart(ctx);
	const capture = (pending: PendingCursorSessionAgentResumeHandle = handle) =>
		required(captureCursorSessionAgentResumeOrigin(getCursorSessionScopeSnapshot(pi).scopeKey)).capture(pending);
	return {
		pi,
		ctx,
		manager,
		capture,
		current: () =>
			getMatchingCursorSessionAgentResumeHandle(handle.poolKey, getCursorSessionScopeSnapshot(pi).scopeKey),
		turnEnd: () => pi.runTurnEnd({}, ctx),
		entries: () =>
			manager
				.getEntries()
				.filter((entry) => entry.type === "custom" && entry.customType === CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE),
	};
}

type ResumeSession = Awaited<ReturnType<typeof startResumeSession>>;

async function completeResumeTurn(session: ResumeSession, pending = handle) {
	session.manager.appendMessage({ role: "user", content: "request", timestamp: 1 });
	session.capture(pending).publish();
	session.manager.appendMessage(makeAssistantMessage("answer"));
	await session.turnEnd();
}

describe("cursor session resume journal", () => {
	afterEach(() => {
		resumeTestUtils.reset();
		scopeTestUtils.reset();
	});

	it("rejects non-local and malformed agent IDs in persisted resume records", () => {
		const data = {
			...handle,
			version: 2,
			scopeKey: "/tmp/session.jsonl",
			cwd,
			branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
			compactionGeneration: 0,
			createdAt: "2026-07-07T00:00:00.000Z",
		} satisfies CursorSessionAgentResumeEntryData;

		expect(parseCursorSessionAgentResumeEntryData({ ...data, version: 1 })).toBeUndefined();
		expect(parseCursorSessionAgentResumeEntryData({ ...data, storeIdentity: undefined })).toBeUndefined();
		expect(
			parseCursorSessionAgentResumeEntryData({ ...data, agentId: `agent-${"a".repeat(250)}` })?.agentId,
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
			expect(parseCursorSessionAgentResumeEntryData({ ...data, agentId }), agentId).toBeUndefined();
		}
		expect(
			parseCursorSessionAgentResumeEntryData({
				...data,
				cleanupCandidates: ["agent-old", "bc-cloud-1", "agent-*", "agent-with_under"].map((agentId) => ({ agentId })),
			})?.cleanupCandidates,
		).toEqual([{ agentId: "agent-old" }, { agentId: "agent-with_under" }]);
	});

	it("publishes only in the turn delivering the answer and resumes on a subsequent prompt", async () => {
		const session = await startResumeSession();
		const { manager, pi, ctx } = session;
		manager.appendMessage({ role: "user", content: "issue the send", timestamp: 1 });
		const publication = session.capture();
		manager.appendMessage(makeAssistantMessage(""));
		await session.turnEnd();
		expect(session.entries()).toHaveLength(0);

		publication.publish();
		expect(session.entries()).toHaveLength(0);
		manager.appendMessage(makeAssistantMessage("delivered answer"));
		await session.turnEnd();
		expect(manager.getBranch().slice(-2)).toMatchObject([
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "delivered answer" }] } },
			{ type: "custom", customType: CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE, data: handle },
		]);

		await pi.runSessionStart(ctx);
		manager.appendMessage({ role: "user", content: "next prompt", timestamp: 2 });
		await pi.runBeforeAgentStart(ctx);
		expect(session.current()).toMatchObject(handle);
	});

	it("keeps a handle resumable and protected from cleanup across Pi usage-only entries", async () => {
		const session = await startResumeSession();
		const { manager, pi, ctx } = session;
		await completeResumeTurn(session);
		manager.appendUsage("subagent", "cursor", "test-model", {
			...makeAssistantMessage().usage,
			input: 10,
			totalTokens: 10,
		});
		await pi.runBeforeAgentStart(ctx);

		expect(session.current()?.agentId).toBe(handle.agentId);
		expect(
			readResumableCursorSessionAgentIds(manager.getEntries(), {
				scopeKey: cursorSessionScopeKeyForManager(manager),
				sessionId: manager.getSessionId(),
				cwd,
			}),
		).toEqual([handle.agentId]);
	});

	it("rejects a prompt that Pi persisted before a hard-killed provider process exited", async () => {
		using temp = mkdtempDisposableSync(join(tmpdir(), "cursor-resume-hard-kill-"));
		const session = await startResumeSession(SessionManager.create(temp.path, temp.path));
		await completeResumeTurn(session);
		const file = required(session.manager.getSessionFile());
		const child = spawnSync(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				`import { SessionManager } from "@earendil-works/pi-coding-agent"; const manager = SessionManager.open(${JSON.stringify(file)}, ${JSON.stringify(temp.path)}, ${JSON.stringify(temp.path)}); manager.appendMessage({ role: "user", content: "submitted before crash", timestamp: 2 }); process.kill(process.pid, "SIGKILL");`,
			],
			{ encoding: "utf8", timeout: 3_000 },
		);
		expect(child.signal, child.stderr).toBe("SIGKILL");

		const reopened = SessionManager.open(file, temp.path, temp.path);
		const restored = await startResumeSession(reopened);
		await restored.pi.runBeforeAgentStart(restored.ctx);
		expect(reopened.getBranch().at(-1)).toMatchObject({
			type: "message",
			message: { role: "user", content: "submitted before crash" },
		});
		expect(restored.current()).toBeUndefined();
	});

	it("rejects a restored handle if an assistant answered after it", async () => {
		const session = await startResumeSession();
		await completeResumeTurn(session);
		session.manager.appendMessage(makeAssistantMessage("answer without a Cursor resume entry"));
		await session.pi.runSessionStart(session.ctx);
		expect(session.current()).toBeUndefined();
	});

	it("uses append order to supersede an earlier handle on another branch", async () => {
		const session = await startResumeSession();
		await completeResumeTurn(session);
		const oldEntry = required(session.manager.getLeafId());
		const newer = { ...handle, sendState: { ...handle.sendState, contextFingerprint: "new", incrementalSendCount: 3 } };
		await completeResumeTurn(session, newer);
		const newEntry = required(session.manager.getLeafId());

		session.manager.branch(oldEntry);
		await session.pi.runSessionTree({}, session.ctx);
		expect(session.current()).toBeUndefined();
		session.manager.branch(newEntry);
		await session.pi.runSessionTree({}, session.ctx);
		expect(session.current()).toMatchObject(newer);
	});

	it("marks the previous local agent for cleanup when a replacement completes", async () => {
		using temp = mkdtempDisposableSync(join(tmpdir(), "cursor-resume-cleanup-"));
		const session = await startResumeSession(SessionManager.create(temp.path, temp.path));
		await completeResumeTurn(session);
		const replacement = {
			...handle,
			agentId: "agent-new",
			poolKey: "pool-new",
			storeIdentity: { version: 1 as const, stateRoot: "/tmp/new-store" },
		};
		await completeResumeTurn(session, replacement);
		expect(session.entries().at(-1)).toMatchObject({
			data: {
				...replacement,
				cleanupCandidates: [{ agentId: handle.agentId, storeIdentity: handle.storeIdentity }],
			},
		});
	});

	it("rejects a matching branch's resume entry copied from another session identity", async () => {
		const session = await startResumeSession();
		const { manager, pi, ctx } = session;
		manager.appendMessage(makeAssistantMessage("answer"));
		manager.appendCustomEntry(CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE, {
			...handle,
			version: 2,
			scopeKey: cursorSessionScopeKeyForManager(manager),
			sessionId: "donor-session",
			cwd,
			branchPathHash: manager.getBranch().reduce(resumeTestUtils.hashBranchStep, resumeTestUtils.EMPTY_BRANCH_HASH),
			compactionGeneration: 0,
			createdAt: "2026-07-07T00:00:00.000Z",
		} satisfies CursorSessionAgentResumeEntryData);
		await pi.runSessionStart(ctx);
		expect(session.current()).toBeUndefined();
	});

	it("invalidates persisted and pending handles when Pi compacts the branch", async () => {
		const session = await startResumeSession();
		await completeResumeTurn(session);
		expect(session.current()?.agentId).toBe(handle.agentId);
		session.capture().publish();
		const { manager, pi, ctx } = session;
		const compact = manager.getEntry(manager.appendCompaction("compacted", manager.getLeafId(), 50_000));
		if (compact?.type !== "compaction") {
			throw new Error("Expected a compaction entry");
		}
		await pi.runSessionCompact({ compactionEntry: compact }, ctx);
		expect(session.current()).toBeUndefined();
		await session.turnEnd();
		expect(session.entries()).toHaveLength(1);
	});

	it("drops queued publication at compaction start and can still publish a later turn", async () => {
		const session = await startResumeSession();
		session.capture().publish();
		await session.pi.runSessionBeforeCompact({}, session.ctx);
		await session.turnEnd();
		expect(session.entries()).toHaveLength(0);

		await completeResumeTurn(session);
		expect(session.entries()).toHaveLength(1);
		expect(session.current()?.agentId).toBe(handle.agentId);
	});

	it.each([
		["tree navigation", ({ pi, ctx }: ResumeSession) => pi.runSessionTree({}, ctx)],
		["session start", ({ pi, ctx }: ResumeSession) => pi.runSessionStart(ctx)],
		["compaction start", ({ pi, ctx }: ResumeSession) => pi.runSessionBeforeCompact({}, ctx)],
		["compaction completion", ({ pi, ctx }: ResumeSession) => pi.runSessionCompact({}, ctx)],
	] as const)("ignores late publication after %s", async (_event, change) => {
		const session = await startResumeSession();
		const publication = session.capture();
		await change(session);
		publication.publish();
		await session.turnEnd();
		expect(session.entries()).toHaveLength(0);
	});
});
