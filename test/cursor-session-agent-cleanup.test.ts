import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE,
	readCursorSessionAgentCleanupPlan,
	runCursorSessionAgentCleanupCommand,
	__testUtils as cleanupTestUtils,
} from "../src/cursor-session-agent-cleanup.js";
import { __testUtils as resumeTestUtils } from "../src/cursor-session-agent-resume.js";
import {
	cleanupEntry,
	DEFAULT_CLEANUP_SCOPE,
	linearEntries,
	makeCleanupContext,
	makeRecordingAppendEntry,
	messageEntry,
	resetCleanupTestState,
	resumeData,
	resumeEntry,
	teardownCleanupTestState,
	type CleanupAppendEntry,
	type CleanupDeleteAgent,
} from "./helpers/cursor-session-agent-cleanup-fixture.js";

describe("cursor-session-agent-cleanup", () => {
	beforeEach(() => {
		resetCleanupTestState();
	});

	afterEach(() => {
		teardownCleanupTestState();
	});

	it("plans only recorded cleanup candidates and protects the active branch agent, even after a retryable cleanup failure", () => {
		const oldEntry = resumeEntry("r1", resumeData("agent-old"));
		const activeEntry = resumeEntry(
			"r2",
			resumeData("agent-active", {
				cleanupCandidates: [
					{ agentId: "agent-old" },
					{ agentId: "agent-old" },
					{ agentId: "agent-*" },
					{ agentId: "bc-cloud" },
				],
			}),
		);

		const entries = linearEntries([oldEntry, activeEntry]);
		expect(readCursorSessionAgentCleanupPlan(entries, entries, DEFAULT_CLEANUP_SCOPE)).toEqual({
			candidateAgentIds: ["agent-old"],
			protectedAgentIds: ["agent-active"],
		});

		const afterFailure = linearEntries([
			...entries,
			cleanupEntry("c1", {
				action: "delete",
				phase: "intent",
				runtime: "local",
				timestamp: "2026-07-08T00:01:00.000Z",
				candidateAgentIds: ["agent-old"],
			}),
			cleanupEntry("c2", {
				action: "delete",
				phase: "result",
				runtime: "local",
				timestamp: "2026-07-08T00:02:00.000Z",
				candidateAgentIds: ["agent-old"],
				deletedAgentIds: [],
				failedAgentIds: [{ agentId: "agent-old", error: "still busy" }],
			}),
		]);
		expect(
			readCursorSessionAgentCleanupPlan(afterFailure, afterFailure, DEFAULT_CLEANUP_SCOPE).candidateAgentIds,
		).toEqual(["agent-old"]);
		// Navigating back to agent-old's branch makes it the current handle again.
		expect(readCursorSessionAgentCleanupPlan(afterFailure, afterFailure.slice(0, 1), DEFAULT_CLEANUP_SCOPE)).toEqual({
			candidateAgentIds: [],
			protectedAgentIds: ["agent-old"],
		});
	});

	it("protects an original agent still resumable from a sibling session-tree branch", async () => {
		const rootUser = messageEntry("u1", null, "user");
		const rootAssistant = messageEntry("a1", "u1", "assistant");
		const rootHash = resumeTestUtils.hashBranchStep(
			resumeTestUtils.hashBranchStep(resumeTestUtils.EMPTY_BRANCH_HASH, rootUser),
			rootAssistant,
		);
		const original = resumeEntry("r-old", resumeData("agent-old", { branchPathHash: rootHash }));
		original.parentId = "a1";
		const siblingUser = messageEntry("u-sibling", "r-old", "user");
		const forkUser = messageEntry("u-fork", "r-old", "user");
		const forkAssistant = messageEntry("a-fork", "u-fork", "assistant");
		const forkHash = resumeTestUtils.hashBranchStep(resumeTestUtils.hashBranchStep(rootHash, forkUser), forkAssistant);
		const replacement = resumeEntry(
			"r-new",
			resumeData("agent-new", {
				poolKey: "pool-2",
				branchPathHash: forkHash,
				cleanupCandidates: [{ agentId: "agent-old" }],
			}),
		);
		replacement.parentId = "a-fork";
		const entries = [rootUser, rootAssistant, original, siblingUser, forkUser, forkAssistant, replacement];
		const activeBranch = [rootUser, rootAssistant, original, forkUser, forkAssistant, replacement];

		expect(readCursorSessionAgentCleanupPlan(entries, activeBranch, DEFAULT_CLEANUP_SCOPE)).toEqual({
			candidateAgentIds: [],
			protectedAgentIds: ["agent-new", "agent-old"],
		});

		const appendEntry = vi.fn<CleanupAppendEntry>();
		const deleteAgent = vi.fn<CleanupDeleteAgent>();
		cleanupTestUtils.setSdkOperations({ delete: deleteAgent });
		await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", makeCleanupContext(entries, activeBranch));
		expect(deleteAgent).not.toHaveBeenCalled();
		expect(appendEntry).toHaveBeenCalledWith(
			CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE,
			expect.objectContaining({
				candidateAgentIds: [],
				protectedAgentIds: ["agent-new", "agent-old"],
			}),
		);
	});

	it("fails closed without deleting when a corrupted session has multiple roots", async () => {
		const oldEntry = resumeEntry("root-old", resumeData("agent-old"));
		const replacement = resumeEntry(
			"root-new",
			resumeData("agent-new", {
				cleanupCandidates: [{ agentId: "agent-old" }],
			}),
		);
		const entries = [oldEntry, replacement];
		expect(readCursorSessionAgentCleanupPlan(entries, [replacement], DEFAULT_CLEANUP_SCOPE)).toEqual({
			candidateAgentIds: [],
			protectedAgentIds: ["agent-new", "agent-old"],
		});

		const appendEntry = vi.fn<CleanupAppendEntry>();
		const deleteAgent = vi.fn<CleanupDeleteAgent>();
		cleanupTestUtils.setSdkOperations({ delete: deleteAgent });
		await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", makeCleanupContext(entries, [replacement]));
		expect(deleteAgent).not.toHaveBeenCalled();
	});

	it("rejects cloud and malformed resume and cleanup records before planning", () => {
		const cloudEntry = resumeEntry(
			"r1",
			resumeData("bc-cloud-agent", { cleanupCandidates: [{ agentId: "agent-old" }] }),
		);
		const malformedEntry = resumeEntry(
			"r2",
			resumeData("agent-*", { cleanupCandidates: [{ agentId: "agent-other" }] }),
		);

		expect(
			readCursorSessionAgentCleanupPlan([cloudEntry, malformedEntry], [cloudEntry], DEFAULT_CLEANUP_SCOPE),
		).toEqual({
			candidateAgentIds: [],
			protectedAgentIds: [],
		});
		expect(
			cleanupTestUtils.parseCleanupEntryData({
				action: "delete",
				phase: "unknown",
				runtime: "local",
				timestamp: "2026-07-08T00:00:00.000Z",
				candidateAgentIds: ["agent-old"],
			}),
		).toBeUndefined();
		expect(
			cleanupTestUtils.parseCleanupEntryData({
				action: "dry-run",
				phase: "intent",
				runtime: "local",
				timestamp: "2026-07-08T00:00:00.000Z",
				candidateAgentIds: ["agent-old"],
			}),
		).toBeUndefined();
	});

	it("reconciles durable intents, successful results, failed results, and recorded deletions, keeping deletions and rejections final", () => {
		const oldEntry = resumeEntry("r1", resumeData("agent-old"));
		const activeEntry = resumeEntry(
			"r2",
			resumeData("agent-active", {
				cleanupCandidates: [
					{ agentId: "agent-old" },
					{ agentId: "agent-pending" },
					{ agentId: "agent-deleted" },
					{ agentId: "agent-failed" },
					{ agentId: "agent-invalid" },
				],
			}),
		);
		const recordedDeletion = cleanupEntry("c1", {
			action: "delete",
			runtime: "local",
			timestamp: "2026-07-08T00:01:00.000Z",
			candidateAgentIds: ["agent-old"],
			deletedAgentIds: ["agent-old"],
		});
		const intent = cleanupEntry("c2", {
			action: "delete",
			phase: "intent",
			runtime: "local",
			timestamp: "2026-07-08T00:02:00.000Z",
			candidateAgentIds: ["agent-pending", "agent-deleted", "agent-failed", "agent-invalid"],
		});
		const result = cleanupEntry("c3", {
			action: "delete",
			phase: "result",
			runtime: "local",
			timestamp: "2026-07-08T00:03:00.000Z",
			candidateAgentIds: ["agent-deleted", "agent-failed", "agent-invalid"],
			deletedAgentIds: ["agent-deleted"],
			failedAgentIds: [
				{ agentId: "agent-failed", error: "failed" },
				{ agentId: "agent-invalid", error: "invalid store", retryable: false },
			],
		});

		const expectedPlan = { candidateAgentIds: ["agent-failed"], protectedAgentIds: ["agent-active"] };
		const entries = linearEntries([oldEntry, activeEntry, recordedDeletion, intent, result]);
		expect(readCursorSessionAgentCleanupPlan(entries, entries.slice(0, 2), DEFAULT_CLEANUP_SCOPE)).toEqual(
			expectedPlan,
		);

		// A later intent and retryable failures cannot revive a deleted or rejected agent.
		const finalAgentIds = ["agent-deleted", "agent-invalid", "agent-old"];
		const laterEntries = linearEntries([
			...entries,
			cleanupEntry("c4", {
				action: "delete",
				phase: "intent",
				runtime: "local",
				timestamp: "2026-07-08T00:04:00.000Z",
				candidateAgentIds: finalAgentIds,
			}),
			cleanupEntry("c5", {
				action: "delete",
				phase: "result",
				runtime: "local",
				timestamp: "2026-07-08T00:05:00.000Z",
				candidateAgentIds: finalAgentIds,
				deletedAgentIds: [],
				failedAgentIds: finalAgentIds.map((agentId) => ({ agentId, error: "still busy" })),
			}),
		]);
		expect(readCursorSessionAgentCleanupPlan(laterEntries, laterEntries.slice(0, 2), DEFAULT_CLEANUP_SCOPE)).toEqual(
			expectedPlan,
		);
	});

	it("ignores cleanup candidates copied from another session scope", () => {
		const copiedEntry = resumeEntry(
			"r1",
			resumeData("agent-copied", {
				scopeKey: "/tmp/other-session.jsonl",
				sessionFile: "/tmp/other-session.jsonl",
				sessionId: "other-session",
				cleanupCandidates: [{ agentId: "agent-foreign" }],
			}),
		);
		const activeEntry = resumeEntry(
			"r2",
			resumeData("agent-active", { cleanupCandidates: [{ agentId: "agent-old" }] }),
		);

		expect(readCursorSessionAgentCleanupPlan([copiedEntry, activeEntry], [activeEntry], DEFAULT_CLEANUP_SCOPE)).toEqual(
			{
				candidateAgentIds: ["agent-old"],
				protectedAgentIds: ["agent-active"],
			},
		);
		expect(readCursorSessionAgentCleanupPlan([copiedEntry], [copiedEntry], DEFAULT_CLEANUP_SCOPE)).toEqual({
			candidateAgentIds: [],
			protectedAgentIds: [],
		});
	});

	it("dry-runs without deleting and records exact candidates", async () => {
		const entries = linearEntries([
			resumeEntry("r1", resumeData("agent-old")),
			resumeEntry("r2", resumeData("agent-active", { cleanupCandidates: [{ agentId: "agent-old" }] })),
		]);
		const appendEntry = vi.fn<CleanupAppendEntry>();
		const deleteAgent = vi.fn<CleanupDeleteAgent>();
		cleanupTestUtils.setSdkOperations({ delete: deleteAgent });

		await runCursorSessionAgentCleanupCommand({ appendEntry }, "--dry-run", makeCleanupContext(entries));

		expect(deleteAgent).not.toHaveBeenCalled();
		expect(appendEntry).toHaveBeenCalledWith(
			CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE,
			expect.objectContaining({
				action: "dry-run",
				candidateAgentIds: ["agent-old"],
				protectedAgentIds: ["agent-active"],
			}),
		);
	});

	it("reports an invalid billing selection before recording any deletion intent", async () => {
		const entries = linearEntries([
			resumeEntry("r1", resumeData("agent-old")),
			resumeEntry("r2", resumeData("agent-active", { cleanupCandidates: [{ agentId: "agent-old" }] })),
		]);
		const appendEntry = vi.fn<CleanupAppendEntry>();
		const ctx = makeCleanupContext(entries);
		vi.stubEnv("PI_CURSOR_TEAM_ID", "bad");

		await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", ctx);

		expect(appendEntry).not.toHaveBeenCalled();
		expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("PI_CURSOR_TEAM_ID"), "error");
	});

	it("records partial success so only failed IDs remain retryable", async () => {
		const entries = linearEntries([
			resumeEntry("r1", resumeData("agent-old-1")),
			resumeEntry(
				"r2",
				resumeData("agent-active", {
					cleanupCandidates: [{ agentId: "agent-old-1" }, { agentId: "agent-old-2" }],
				}),
			),
		]);
		const appendEntry = makeRecordingAppendEntry(entries);
		const deleteAgent = vi.fn<CleanupDeleteAgent>(async (agentId: string) => {
			if (agentId === "agent-old-2") {
				throw new Error("still busy");
			}
		});
		cleanupTestUtils.setSdkOperations({ delete: deleteAgent });

		await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", makeCleanupContext(entries));

		expect(readCursorSessionAgentCleanupPlan(entries, entries.slice(0, 2), DEFAULT_CLEANUP_SCOPE)).toEqual({
			candidateAgentIds: ["agent-old-2"],
			protectedAgentIds: ["agent-active"],
		});
		expect(appendEntry).toHaveBeenLastCalledWith(
			CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE,
			expect.objectContaining({
				phase: "result",
				deletedAgentIds: ["agent-old-1"],
				failedAgentIds: [{ agentId: "agent-old-2", error: "still busy" }],
			}),
		);
	});

	it("does not call delete when no exact recorded candidates exist", async () => {
		const entries = [resumeEntry("r1", resumeData("agent-active"))];
		const appendEntry = vi.fn<CleanupAppendEntry>();
		const deleteAgent = vi.fn<CleanupDeleteAgent>();
		cleanupTestUtils.setSdkOperations({ delete: deleteAgent });

		await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", makeCleanupContext(entries));

		expect(deleteAgent).not.toHaveBeenCalled();
		expect(appendEntry).toHaveBeenCalledWith(
			CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE,
			expect.objectContaining({
				action: "delete",
				phase: "result",
				candidateAgentIds: [],
				deletedAgentIds: [],
			}),
		);
	});
});
