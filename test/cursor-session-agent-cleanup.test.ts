import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join, toNamespacedPath } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent";
import {
	CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE,
	readCursorSessionAgentCleanupPlan,
	runCursorSessionAgentCleanupCommand,
	__testUtils as cleanupTestUtils,
	type CursorSessionAgentCleanupEntryData,
} from "../src/cursor-session-agent-cleanup.js";
import {
	CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE,
	__testUtils as resumeTestUtils,
	type CursorSessionAgentResumeEntryData,
} from "../src/cursor-session-agent-resume.js";
import { makeAssistantMessage } from "./helpers/pi-harness.js";
import { cursorSessionScopeKeyForManager, __testUtils as scopeTestUtils } from "../src/cursor-session-scope.js";
import { installCursorSessionStoreMock } from "./helpers/cursor-session-store.js";
import { buildCursorSessionStateRoot } from "../src/cursor-session-store.js";

import { required } from "./helpers/required.js";

type AppendEntry = Parameters<typeof runCursorSessionAgentCleanupCommand>[0]["appendEntry"];
type DeleteAgent = NonNullable<Parameters<typeof cleanupTestUtils.setSdkOperations>[0]>["delete"];
type Notify = Parameters<typeof runCursorSessionAgentCleanupCommand>[2]["ui"]["notify"];

function resumeData(
	agentId: string,
	extra: Partial<CursorSessionAgentResumeEntryData> = {},
): CursorSessionAgentResumeEntryData {
	return {
		version: 2,
		storeIdentity: { version: 1, stateRoot: "/tmp/cursor-sdk-state/workspace" },
		runtime: "local",
		agentId,
		scopeKey: "/tmp/session.jsonl",
		sessionFile: "/tmp/session.jsonl",
		sessionId: "session-1",
		cwd: "/tmp/project",
		poolKey: "pool-1",
		branchPathHash: "hash",
		compactionGeneration: 0,
		sendState: { bootstrapped: true, contextFingerprint: "fp", incrementalSendCount: 0 },
		createdAt: "2026-07-08T00:00:00.000Z",
		...extra,
	};
}

const cleanupScope = {
	scopeKey: "/tmp/session.jsonl",
	sessionFile: "/tmp/session.jsonl",
	sessionId: "session-1",
	cwd: "/tmp/project",
};

function resumeEntry(id: string, data: CursorSessionAgentResumeEntryData): SessionEntry {
	return {
		type: "custom",
		id,
		parentId: null,
		timestamp: data.createdAt,
		customType: CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE,
		data,
	};
}

function messageEntry(id: string, parentId: string | null, role: "user" | "assistant"): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp: "2026-07-08T00:00:00.000Z",
		message: role === "assistant" ? makeAssistantMessage("") : { role: "user", content: "hello", timestamp: 1 },
	};
}

function parseCleanupPhase(value: unknown): string | undefined {
	return cleanupTestUtils.parseCleanupEntryData(value)?.phase;
}

function cleanupEntry(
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

function linearEntries(entries: SessionEntry[]): SessionEntry[] {
	return entries.map((entry, index) => ({ ...entry, parentId: entries[index - 1]?.id ?? null }));
}

function makeContext(entries: SessionEntry[], branch: SessionEntry[] = entries) {
	return {
		cwd: "/tmp/project",
		sessionManager: {
			getEntries: vi.fn<() => SessionEntry[]>(() => entries),
			getBranch: vi.fn<() => SessionEntry[]>(() => branch),
			getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
			getSessionId: vi.fn<() => string>(() => "session-1"),
		},
		ui: { notify: vi.fn<Notify>() },
	};
}

describe("cursor-session-agent-cleanup", () => {
	beforeEach(() => {
		installCursorSessionStoreMock();
		cleanupTestUtils.reset();
		cleanupTestUtils.setAppendDurability(() => true);
		scopeTestUtils.set("/tmp/project", "/tmp/session.jsonl", "session-1");
		vi.clearAllMocks();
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
		expect(readCursorSessionAgentCleanupPlan(entries, entries, cleanupScope)).toEqual({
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
		expect(readCursorSessionAgentCleanupPlan(afterFailure, afterFailure, cleanupScope).candidateAgentIds).toEqual([
			"agent-old",
		]);
		// Navigating back to agent-old's branch makes it the current handle again.
		expect(readCursorSessionAgentCleanupPlan(afterFailure, afterFailure.slice(0, 1), cleanupScope)).toEqual({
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
		const plan = readCursorSessionAgentCleanupPlan(entries, activeBranch, cleanupScope);
		expect(plan).toEqual({
			candidateAgentIds: [],
			protectedAgentIds: ["agent-new", "agent-old"],
		});

		const appendEntry = vi.fn<AppendEntry>();
		const deleteAgent = vi.fn<DeleteAgent>();
		cleanupTestUtils.setSdkOperations({ delete: deleteAgent });
		await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", makeContext(entries, activeBranch));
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
		expect(readCursorSessionAgentCleanupPlan(entries, [replacement], cleanupScope)).toEqual({
			candidateAgentIds: [],
			protectedAgentIds: ["agent-new", "agent-old"],
		});

		const appendEntry = vi.fn<AppendEntry>();
		const deleteAgent = vi.fn<DeleteAgent>();
		cleanupTestUtils.setSdkOperations({ delete: deleteAgent });
		await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", makeContext(entries, [replacement]));
		expect(deleteAgent).not.toHaveBeenCalled();
	});

	it("rejects cloud and malformed resume records before cleanup planning", () => {
		const cloudEntry = resumeEntry(
			"r1",
			resumeData("bc-cloud-agent", { cleanupCandidates: [{ agentId: "agent-old" }] }),
		);
		const malformedEntry = resumeEntry(
			"r2",
			resumeData("agent-*", { cleanupCandidates: [{ agentId: "agent-other" }] }),
		);

		expect(readCursorSessionAgentCleanupPlan([cloudEntry, malformedEntry], [cloudEntry], cleanupScope)).toEqual({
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
		expect(readCursorSessionAgentCleanupPlan(entries, entries.slice(0, 2), cleanupScope)).toEqual(expectedPlan);

		// A later intent and retryable failures cannot revive a deleted or rejected agent.
		const finalAgentIds = ["agent-deleted", "agent-invalid", "agent-old"];
		const laterIntent = cleanupEntry("c4", {
			action: "delete",
			phase: "intent",
			runtime: "local",
			timestamp: "2026-07-08T00:04:00.000Z",
			candidateAgentIds: finalAgentIds,
		});
		const laterResult = cleanupEntry("c5", {
			action: "delete",
			phase: "result",
			runtime: "local",
			timestamp: "2026-07-08T00:05:00.000Z",
			candidateAgentIds: finalAgentIds,
			deletedAgentIds: [],
			failedAgentIds: finalAgentIds.map((agentId) => ({ agentId, error: "still busy" })),
		});
		const laterEntries = linearEntries([...entries, laterIntent, laterResult]);
		expect(readCursorSessionAgentCleanupPlan(laterEntries, laterEntries.slice(0, 2), cleanupScope)).toEqual(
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

		expect(readCursorSessionAgentCleanupPlan([copiedEntry, activeEntry], [activeEntry], cleanupScope)).toEqual({
			candidateAgentIds: ["agent-old"],
			protectedAgentIds: ["agent-active"],
		});
		expect(readCursorSessionAgentCleanupPlan([copiedEntry], [copiedEntry], cleanupScope)).toEqual({
			candidateAgentIds: [],
			protectedAgentIds: [],
		});
	});

	it("dry-runs without deleting and records exact candidates", async () => {
		const entries = linearEntries([
			resumeEntry("r1", resumeData("agent-old")),
			resumeEntry("r2", resumeData("agent-active", { cleanupCandidates: [{ agentId: "agent-old" }] })),
		]);
		const appendEntry = vi.fn<AppendEntry>();
		const deleteAgent = vi.fn<DeleteAgent>();
		cleanupTestUtils.setSdkOperations({ delete: deleteAgent });

		await runCursorSessionAgentCleanupCommand({ appendEntry }, "--dry-run", makeContext(entries));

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

	it.each(
		(["current-session", "legacy-session", "workspace", "identityless"] as const).flatMap((kind) =>
			[false, true].map((wrongDomainFirst) => ({ kind, wrongDomainFirst })),
		),
	)(
		"preserves default cleanup ownership for $kind; prior wrong-domain classification=$wrongDomainFirst",
		async ({ kind, wrongDomainFirst }) => {
			const base = mkdtempSync(join(tmpdir(), "cursor-cleanup-default-"));
			const cwd = cleanupScope.cwd;
			const slug = cwd
				.replace(/[^a-zA-Z0-9]/g, "-")
				.replace(/-+/g, "-")
				.replace(/^-+|-+$/g, "");
			// Legacy identityless records use the SDK's MD5 fallback store; migration admission remains unchanged.
			const algorithm = kind === "legacy-session" || kind === "identityless" ? "md5" : "sha256";
			const hash = createHash(algorithm).update(cwd).digest("hex");
			const defaultRoot = join(homedir(), ".cursor", "projects", slug, "sdk-agent-store", hash);
			const storeIdentity =
				kind === "identityless"
					? undefined
					: {
							version: 1 as const,
							stateRoot:
								kind === "workspace" ? defaultRoot : buildCursorSessionStateRoot(defaultRoot, cleanupScope.scopeKey),
						};
			const fields = storeIdentity ? { version: 2 as const, storeIdentity } : {};
			const entries = linearEntries([
				resumeEntry("r1", resumeData("agent-old", fields)),
				resumeEntry(
					"r2",
					resumeData("agent-active", {
						...fields,
						cleanupCandidates: [
							{
								agentId: "agent-old",
								...(storeIdentity ? { storeIdentity } : {}),
							},
						],
					}),
				),
			]);
			const getter = vi.fn<() => string>(() => defaultRoot);
			const stores = installCursorSessionStoreMock(getter);
			const deleteAgent = vi.fn<DeleteAgent>().mockResolvedValue(undefined);
			cleanupTestUtils.setSdkOperations({ delete: deleteAgent });
			const appendEntry = vi.fn<AppendEntry>((_type: string, value?: unknown) => {
				const data = cleanupTestUtils.parseCleanupEntryData(value);
				if (!data) {
					throw new Error("Invalid cleanup test entry");
				}
				entries.push(cleanupEntry(`cleanup-${entries.length}`, data, entries.at(-1)?.id));
			});
			const ctx = makeContext(entries);
			function expectNoStoreAccess() {
				expect(getter).not.toHaveBeenCalled();
				expect(stores.openSqliteStore).not.toHaveBeenCalled();
				expect(deleteAgent).not.toHaveBeenCalled();
			}
			function expectWrongDomainFailure() {
				const error: unknown = expect.any(String);
				expect(appendEntry).toHaveBeenLastCalledWith(
					CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE,
					expect.objectContaining({
						failedAgentIds: [{ agentId: "agent-old", error, retryable: false }],
					}),
				);
			}
			function expectDefaultDeletion() {
				expect(deleteAgent).toHaveBeenCalledExactlyOnceWith("agent-old", expect.objectContaining({ cwd }));
				expect(stores.openedOptions[0]?.stateRoot).toBe(toNamespacedPath(storeIdentity?.stateRoot ?? defaultRoot));
			}
			try {
				if (wrongDomainFirst) {
					await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", ctx, base);
					expectNoStoreAccess();
					expectWrongDomainFailure();
				}
				await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", ctx);
				if (wrongDomainFirst) {
					expectNoStoreAccess();
				} else {
					expectDefaultDeletion();
				}
				expect(readCursorSessionAgentCleanupPlan(entries, entries, cleanupScope).candidateAgentIds).not.toContain(
					"agent-old",
				);
			} finally {
				vi.unstubAllEnvs();
				rmSync(base, { recursive: true, force: true });
			}
		},
	);

	it("rejects a recorded store root outside the current session identities before SDK delete", async () => {
		const entries = linearEntries([
			resumeEntry("r1", resumeData("agent-old")),
			resumeEntry(
				"r2",
				resumeData("agent-active", {
					version: 2,
					storeIdentity: {
						version: 1,
						stateRoot: buildCursorSessionStateRoot("/tmp/cursor-sdk-state/workspace", cleanupScope.scopeKey),
					},
					cleanupCandidates: [
						{
							agentId: "agent-old",
							storeIdentity: { version: 1, stateRoot: "/tmp/untrusted-store" },
						},
					],
				}),
			),
		]);
		const deleteAgent = vi.fn<DeleteAgent>();
		const appendEntry = vi.fn<AppendEntry>();
		const ctx = makeContext(entries);
		cleanupTestUtils.setSdkOperations({ delete: deleteAgent });

		await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", ctx);

		expect(deleteAgent).not.toHaveBeenCalled();
		expect(appendEntry).toHaveBeenLastCalledWith(
			CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE,
			expect.objectContaining({
				failedAgentIds: [expect.objectContaining({ agentId: "agent-old", retryable: false })],
			}),
		);
		expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("1 failed"), "error");
	});

	it("persists and fsyncs real SessionManager intent before delete and result afterward", async () => {
		cleanupTestUtils.setAppendDurability(undefined);
		const tempDir = mkdtempSync(join(tmpdir(), "cursor-local-cleanup-durable-"));
		try {
			const manager = SessionManager.create(tempDir, tempDir, { id: "cleanup-durable" });
			manager.appendMessage({ role: "user", content: "root", timestamp: 1 });
			manager.appendMessage(makeAssistantMessage("root"));
			const sessionFile = required(manager.getSessionFile());
			scopeTestUtils.set(tempDir, sessionFile, manager.getSessionId());
			const scoped = { scopeKey: sessionFile, sessionFile, sessionId: manager.getSessionId(), cwd: tempDir };
			manager.appendCustomEntry(CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE, resumeData("agent-old", scoped));
			manager.appendCustomEntry(
				CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE,
				resumeData("agent-active", {
					...scoped,
					cleanupCandidates: [{ agentId: "agent-old" }],
				}),
			);
			const order: string[] = [];
			const deleteAgent = vi.fn<DeleteAgent>(async () => {
				const latest = manager.getBranch().at(-1);
				expect(latest?.type).toBe("custom");
				expect(latest?.type === "custom" ? parseCleanupPhase(latest.data) : undefined).toBe("intent");
				order.push("delete");
			});
			cleanupTestUtils.setSdkOperations({ delete: deleteAgent });
			const pi = {
				appendEntry: (customType: string, data: unknown) => {
					manager.appendCustomEntry(customType, data);
					order.push(`append:${required(parseCleanupPhase(data))}`);
				},
			};
			const ctx = { cwd: tempDir, sessionManager: manager, ui: { notify: vi.fn<Notify>() } };

			await runCursorSessionAgentCleanupCommand(pi, "--yes", ctx);

			expect(order).toEqual(["append:intent", "delete", "append:result"]);
			const result = manager.getBranch().at(-1);
			expect(result?.type === "custom" ? parseCleanupPhase(result.data) : undefined).toBe("result");
		} finally {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	it("performs zero deletes when real SessionManager intent fsync fails", async () => {
		cleanupTestUtils.setAppendDurability(undefined);
		const tempDir = mkdtempSync(join(tmpdir(), "cursor-local-cleanup-fsync-fail-"));
		try {
			const manager = SessionManager.create(tempDir, tempDir, { id: "cleanup-fsync-fail" });
			manager.appendMessage({ role: "user", content: "root", timestamp: 1 });
			manager.appendMessage(makeAssistantMessage("root"));
			const sessionFile = required(manager.getSessionFile());
			scopeTestUtils.set(tempDir, sessionFile, manager.getSessionId());
			const scoped = { scopeKey: sessionFile, sessionFile, sessionId: manager.getSessionId(), cwd: tempDir };
			manager.appendCustomEntry(CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE, resumeData("agent-old", scoped));
			manager.appendCustomEntry(
				CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE,
				resumeData("agent-active", {
					...scoped,
					cleanupCandidates: [{ agentId: "agent-old" }],
				}),
			);
			const deleteAgent = vi.fn<DeleteAgent>();
			cleanupTestUtils.setSdkOperations({ delete: deleteAgent });
			const pi = {
				appendEntry: (customType: string, data: unknown) => {
					manager.appendCustomEntry(customType, data);
					if (parseCleanupPhase(data) === "intent") {
						unlinkSync(sessionFile);
					}
				},
			};
			const ctx = { cwd: tempDir, sessionManager: manager, ui: { notify: vi.fn<Notify>() } };

			await runCursorSessionAgentCleanupCommand(pi, "--yes", ctx);

			expect(deleteAgent).not.toHaveBeenCalled();
			expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("No agents were deleted"), "error");
		} finally {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	it("fails closed before SDK delete when the session file is a symlink, leaving its target untouched", async () => {
		cleanupTestUtils.setAppendDurability(undefined);
		const outsideDir = mkdtempSync(join(tmpdir(), "cursor-local-cleanup-target-"));
		const linkDir = mkdtempSync(join(tmpdir(), "cursor-local-cleanup-symlink-"));
		try {
			const target = join(outsideDir, "target.jsonl");
			writeFileSync(target, "original");
			const targetMode = statSync(target).mode & 0o777;
			const sessionFile = join(linkDir, "session.jsonl");
			symlinkSync(target, sessionFile);
			scopeTestUtils.set(linkDir, sessionFile, "session-1");

			const entries = linearEntries([
				resumeEntry(
					"r1",
					resumeData("agent-old", { scopeKey: sessionFile, sessionFile, sessionId: "session-1", cwd: linkDir }),
				),
				resumeEntry(
					"r2",
					resumeData("agent-active", {
						scopeKey: sessionFile,
						sessionFile,
						sessionId: "session-1",
						cwd: linkDir,
						cleanupCandidates: [{ agentId: "agent-old" }],
					}),
				),
			]);
			const appendEntry = vi.fn<AppendEntry>((_type: string, value?: unknown) => {
				entries.push(
					cleanupEntry(
						`c${entries.length}`,
						required(cleanupTestUtils.parseCleanupEntryData(value)),
						entries.at(-1)?.id ?? null,
					),
				);
			});
			const deleteAgent = vi.fn<DeleteAgent>();
			cleanupTestUtils.setSdkOperations({ delete: deleteAgent });
			const ctx = {
				cwd: linkDir,
				sessionManager: {
					getEntries: vi.fn<() => SessionEntry[]>(() => entries),
					getBranch: vi.fn<() => SessionEntry[]>(() => entries),
					getSessionFile: vi.fn<() => string>(() => sessionFile),
					getSessionId: vi.fn<() => string>(() => "session-1"),
				},
				ui: { notify: vi.fn<Notify>() },
			};

			await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", ctx);

			expect(deleteAgent).not.toHaveBeenCalled();
			expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("No agents were deleted"), "error");
			expect(readFileSync(target, "utf8")).toBe("original");
			expect(statSync(target).mode & 0o777).toBe(targetMode);
		} finally {
			rmSync(outsideDir, { recursive: true, force: true });
			rmSync(linkDir, { recursive: true, force: true });
		}
	});

	it.each(["append failure", "fileless context"])(
		"performs zero deletes without durable intent: %s",
		async (failure) => {
			const sessionManager = {
				...makeContext([]).sessionManager,
				getSessionFile: () => (failure === "fileless context" ? undefined : "/tmp/session.jsonl"),
			};
			const scopeKey = cursorSessionScopeKeyForManager(sessionManager);
			const old = resumeData("agent-old", { scopeKey });
			const active = resumeData("agent-active", { scopeKey, cleanupCandidates: [{ agentId: "agent-old" }] });
			if (sessionManager.getSessionFile() === undefined) {
				delete old.sessionFile;
				delete active.sessionFile;
			}
			const entries = linearEntries([resumeEntry("r1", old), resumeEntry("r2", active)]);
			const appendEntry =
				failure === "append failure"
					? vi.fn<AppendEntry>(() => {
							throw new Error("disk full");
						})
					: vi.fn<AppendEntry>();
			const deleteAgent = vi.fn<DeleteAgent>();
			const ctx = {
				...makeContext(entries),
				sessionManager: { ...sessionManager, getEntries: () => entries, getBranch: () => entries },
			};
			cleanupTestUtils.setSdkOperations({ delete: deleteAgent });

			await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", ctx);

			expect(deleteAgent).not.toHaveBeenCalled();
			expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("No agents were deleted"), "error");
		},
	);

	it("reports an invalid billing selection before recording any deletion intent", async () => {
		const entries = linearEntries([
			resumeEntry("r1", resumeData("agent-old")),
			resumeEntry("r2", resumeData("agent-active", { cleanupCandidates: [{ agentId: "agent-old" }] })),
		]);
		const appendEntry = vi.fn<AppendEntry>();
		const ctx = makeContext(entries);
		vi.stubEnv("PI_CURSOR_TEAM_ID", "bad");
		try {
			await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", ctx);
			expect(appendEntry).not.toHaveBeenCalled();
			expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("PI_CURSOR_TEAM_ID"), "error");
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("keeps a durable intent when result append fails after a delete", async () => {
		const entries = linearEntries([
			resumeEntry("r1", resumeData("agent-old")),
			resumeEntry("r2", resumeData("agent-active", { cleanupCandidates: [{ agentId: "agent-old" }] })),
		]);
		const appendEntry = vi.fn<AppendEntry>((_type: string, value?: unknown) => {
			const data = required(cleanupTestUtils.parseCleanupEntryData(value));
			if (data.phase === "result") {
				throw new Error("disk full");
			}
			entries.push(cleanupEntry("c-intent", data, entries.at(-1)?.id ?? null));
		});
		const deleteAgent = vi.fn<DeleteAgent>().mockResolvedValue(undefined);
		const ctx = makeContext(entries);
		cleanupTestUtils.setSdkOperations({ delete: deleteAgent });

		await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", ctx);

		const store: unknown = expect.any(Object);
		expect(deleteAgent).toHaveBeenCalledWith("agent-old", {
			cwd: "/tmp/project",
			store,
		});
		expect(readCursorSessionAgentCleanupPlan(entries, entries.slice(0, 2), cleanupScope).candidateAgentIds).toEqual([]);
		expect(ctx.ui.notify).toHaveBeenCalledWith(
			expect.stringContaining("durable intent blocks automatic retries"),
			"error",
		);
	});

	it("keeps failed IDs unresolved when result append succeeds but result fsync fails", async () => {
		const entries = linearEntries([
			resumeEntry("r1", resumeData("agent-old")),
			resumeEntry("r2", resumeData("agent-active", { cleanupCandidates: [{ agentId: "agent-old" }] })),
		]);
		let appendId = 0;
		const appendEntry = vi.fn<AppendEntry>((_type: string, value?: unknown) => {
			entries.push(
				cleanupEntry(
					`c${++appendId}`,
					required(cleanupTestUtils.parseCleanupEntryData(value)),
					entries.at(-1)?.id ?? null,
				),
			);
		});
		cleanupTestUtils.setAppendDurability((data) => data.phase === "intent");
		cleanupTestUtils.setSdkOperations({ delete: vi.fn<DeleteAgent>().mockRejectedValue(new Error("still busy")) });
		const ctx = makeContext(entries);

		await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", ctx);

		expect(entries.some((entry) => entry.type === "custom" && parseCleanupPhase(entry.data) === "result")).toBe(true);
		expect(readCursorSessionAgentCleanupPlan(entries, entries.slice(0, 2), cleanupScope).candidateAgentIds).toEqual([]);
		expect(ctx.ui.notify).toHaveBeenCalledWith(
			expect.stringContaining("durable intent blocks automatic retries"),
			"error",
		);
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
		let appendId = 0;
		const appendEntry = vi.fn<AppendEntry>((_type: string, value?: unknown) => {
			entries.push(
				cleanupEntry(
					`c${++appendId}`,
					required(cleanupTestUtils.parseCleanupEntryData(value)),
					entries.at(-1)?.id ?? null,
				),
			);
		});
		const deleteAgent = vi.fn<DeleteAgent>(async (agentId: string) => {
			if (agentId === "agent-old-2") {
				throw new Error("still busy");
			}
		});
		cleanupTestUtils.setSdkOperations({ delete: deleteAgent });

		await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", makeContext(entries));

		expect(readCursorSessionAgentCleanupPlan(entries, entries.slice(0, 2), cleanupScope)).toEqual({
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
		const appendEntry = vi.fn<AppendEntry>();
		const deleteAgent = vi.fn<DeleteAgent>();
		cleanupTestUtils.setSdkOperations({ delete: deleteAgent });

		await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", makeContext(entries));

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
