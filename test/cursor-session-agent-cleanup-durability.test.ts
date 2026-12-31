import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, toNamespacedPath } from "node:path";
import { SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE,
	readCursorSessionAgentCleanupPlan,
	runCursorSessionAgentCleanupCommand,
	__testUtils as cleanupTestUtils,
} from "../src/cursor-session-agent-cleanup.js";
import { CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE } from "../src/cursor-session-agent-resume.js";
import { cursorSessionScopeKeyForManager, __testUtils as scopeTestUtils } from "../src/cursor-session-scope.js";
import { buildCursorSessionStateRoot } from "../src/cursor-session-store.js";
import {
	cleanupEntry,
	DEFAULT_CLEANUP_SCOPE,
	linearEntries,
	makeCleanupContext,
	makeRecordingAppendEntry,
	parseCleanupPhase,
	resetCleanupTestState,
	resumeData,
	resumeEntry,
	teardownCleanupTestState,
	type CleanupAppendEntry,
	type CleanupDeleteAgent,
	type CleanupNotify,
} from "./helpers/cursor-session-agent-cleanup-fixture.js";
import { installCursorSessionStoreMock } from "./helpers/cursor-session-store.js";
import { makeAssistantMessage } from "./helpers/pi-harness.js";
import { required } from "./helpers/required.js";

type DefaultDomainKind = "current-session" | "legacy-session" | "workspace" | "identityless";

function buildDefaultDomainFixture(kind: DefaultDomainKind) {
	const cwd = DEFAULT_CLEANUP_SCOPE.cwd;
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
						kind === "workspace"
							? defaultRoot
							: buildCursorSessionStateRoot(defaultRoot, DEFAULT_CLEANUP_SCOPE.scopeKey),
				};
	const fields = storeIdentity ? { version: 2 as const, storeIdentity } : {};
	const entries = linearEntries([
		resumeEntry("r1", resumeData("agent-old", fields)),
		resumeEntry(
			"r2",
			resumeData("agent-active", {
				...fields,
				cleanupCandidates: [{ agentId: "agent-old", ...(storeIdentity ? { storeIdentity } : {}) }],
			}),
		),
	]);
	const getter = vi.fn<() => string>(() => defaultRoot);
	const stores = installCursorSessionStoreMock(getter);
	const deleteAgent = vi.fn<CleanupDeleteAgent>().mockResolvedValue(undefined);
	cleanupTestUtils.setSdkOperations({ delete: deleteAgent });
	const appendEntry = makeRecordingAppendEntry(entries);
	return {
		cwd,
		defaultRoot,
		storeIdentity,
		entries,
		getter,
		stores,
		deleteAgent,
		appendEntry,
		ctx: makeCleanupContext(entries),
	};
}

function createRealSessionFixture(prefix: string, id: string) {
	cleanupTestUtils.setAppendDurability(undefined);
	const tempDir = mkdtempSync(join(tmpdir(), prefix));
	const manager = SessionManager.create(tempDir, tempDir, { id });
	manager.appendMessage({ role: "user", content: "root", timestamp: 1 });
	manager.appendMessage(makeAssistantMessage("root"));
	const sessionFile = required(manager.getSessionFile());
	scopeTestUtils.set(tempDir, sessionFile, manager.getSessionId());
	const scoped = { scopeKey: sessionFile, sessionFile, sessionId: manager.getSessionId(), cwd: tempDir };
	manager.appendCustomEntry(CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE, resumeData("agent-old", scoped));
	manager.appendCustomEntry(
		CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE,
		resumeData("agent-active", { ...scoped, cleanupCandidates: [{ agentId: "agent-old" }] }),
	);
	return {
		tempDir,
		manager,
		sessionFile,
		ctx: { cwd: tempDir, sessionManager: manager, ui: { notify: vi.fn<CleanupNotify>() } },
	};
}

describe("cursor-session-agent-cleanup durability and store safety", () => {
	beforeEach(() => {
		resetCleanupTestState();
	});

	afterEach(() => {
		teardownCleanupTestState();
	});

	it.each(["current-session", "legacy-session", "workspace", "identityless"] as const)(
		"deletes default-domain %s candidates from their resolved store root",
		async (kind) => {
			const fixture = buildDefaultDomainFixture(kind);

			await runCursorSessionAgentCleanupCommand({ appendEntry: fixture.appendEntry }, "--yes", fixture.ctx);

			expect(fixture.deleteAgent).toHaveBeenCalledExactlyOnceWith(
				"agent-old",
				expect.objectContaining({ cwd: fixture.cwd }),
			);
			expect(fixture.stores.openedOptions[0]?.stateRoot).toBe(
				toNamespacedPath(fixture.storeIdentity?.stateRoot ?? fixture.defaultRoot),
			);
			expect(
				readCursorSessionAgentCleanupPlan(fixture.entries, fixture.entries, DEFAULT_CLEANUP_SCOPE).candidateAgentIds,
			).not.toContain("agent-old");
		},
	);

	it.each(["current-session", "identityless"] as const)(
		"rejects default-domain %s candidates permanently under a custom store root without touching default storage",
		async (kind) => {
			const customRoot = mkdtempSync(join(tmpdir(), "cursor-cleanup-custom-"));
			const fixture = buildDefaultDomainFixture(kind);
			try {
				await runCursorSessionAgentCleanupCommand(
					{ appendEntry: fixture.appendEntry },
					"--yes",
					fixture.ctx,
					customRoot,
				);

				expect(fixture.getter).not.toHaveBeenCalled();
				expect(fixture.stores.openSqliteStore).not.toHaveBeenCalled();
				expect(fixture.deleteAgent).not.toHaveBeenCalled();
				const error: unknown = expect.any(String);
				expect(fixture.appendEntry).toHaveBeenLastCalledWith(
					CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE,
					expect.objectContaining({
						failedAgentIds: [{ agentId: "agent-old", error, retryable: false }],
					}),
				);

				await runCursorSessionAgentCleanupCommand({ appendEntry: fixture.appendEntry }, "--yes", fixture.ctx);
				expect(fixture.getter).not.toHaveBeenCalled();
				expect(fixture.stores.openSqliteStore).not.toHaveBeenCalled();
				expect(fixture.deleteAgent).not.toHaveBeenCalled();
				expect(
					readCursorSessionAgentCleanupPlan(fixture.entries, fixture.entries, DEFAULT_CLEANUP_SCOPE).candidateAgentIds,
				).not.toContain("agent-old");
			} finally {
				rmSync(customRoot, { recursive: true, force: true });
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
						stateRoot: buildCursorSessionStateRoot("/tmp/cursor-sdk-state/workspace", DEFAULT_CLEANUP_SCOPE.scopeKey),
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
		const deleteAgent = vi.fn<CleanupDeleteAgent>();
		const appendEntry = vi.fn<CleanupAppendEntry>();
		const ctx = makeCleanupContext(entries);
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
		const { tempDir, manager, ctx } = createRealSessionFixture("cursor-local-cleanup-durable-", "cleanup-durable");
		try {
			const order: string[] = [];
			const deleteAgent = vi.fn<CleanupDeleteAgent>(async () => {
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

			await runCursorSessionAgentCleanupCommand(pi, "--yes", ctx);

			expect(order).toEqual(["append:intent", "delete", "append:result"]);
			const result = manager.getBranch().at(-1);
			expect(result?.type === "custom" ? parseCleanupPhase(result.data) : undefined).toBe("result");
		} finally {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	it("performs zero deletes when real SessionManager intent fsync fails", async () => {
		const { tempDir, manager, sessionFile, ctx } = createRealSessionFixture(
			"cursor-local-cleanup-fsync-fail-",
			"cleanup-fsync-fail",
		);
		try {
			const deleteAgent = vi.fn<CleanupDeleteAgent>();
			cleanupTestUtils.setSdkOperations({ delete: deleteAgent });
			const pi = {
				appendEntry: (customType: string, data: unknown) => {
					manager.appendCustomEntry(customType, data);
					if (parseCleanupPhase(data) === "intent") {
						unlinkSync(sessionFile);
					}
				},
			};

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
			const appendEntry = makeRecordingAppendEntry(entries);
			const deleteAgent = vi.fn<CleanupDeleteAgent>();
			cleanupTestUtils.setSdkOperations({ delete: deleteAgent });
			const ctx = {
				cwd: linkDir,
				sessionManager: {
					getEntries: vi.fn<() => SessionEntry[]>(() => entries),
					getBranch: vi.fn<() => SessionEntry[]>(() => entries),
					getSessionFile: vi.fn<() => string>(() => sessionFile),
					getSessionId: vi.fn<() => string>(() => "session-1"),
				},
				ui: { notify: vi.fn<CleanupNotify>() },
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

	it.each(["append failure", "fileless context"] as const)(
		"performs zero deletes without durable intent: %s",
		async (failure) => {
			const sessionManager = {
				...makeCleanupContext([]).sessionManager,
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
					? vi.fn<CleanupAppendEntry>(() => {
							throw new Error("disk full");
						})
					: vi.fn<CleanupAppendEntry>();
			const deleteAgent = vi.fn<CleanupDeleteAgent>();
			const ctx = {
				...makeCleanupContext(entries),
				sessionManager: { ...sessionManager, getEntries: () => entries, getBranch: () => entries },
			};
			cleanupTestUtils.setSdkOperations({ delete: deleteAgent });

			await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", ctx);

			expect(deleteAgent).not.toHaveBeenCalled();
			expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("No agents were deleted"), "error");
		},
	);

	it("keeps a durable intent when result append fails after a delete", async () => {
		const entries = linearEntries([
			resumeEntry("r1", resumeData("agent-old")),
			resumeEntry("r2", resumeData("agent-active", { cleanupCandidates: [{ agentId: "agent-old" }] })),
		]);
		const appendEntry = vi.fn<CleanupAppendEntry>((_type: string, value?: unknown) => {
			const data = required(cleanupTestUtils.parseCleanupEntryData(value));
			if (data.phase === "result") {
				throw new Error("disk full");
			}
			entries.push(cleanupEntry("c-intent", data, entries.at(-1)?.id ?? null));
		});
		const deleteAgent = vi.fn<CleanupDeleteAgent>().mockResolvedValue(undefined);
		const ctx = makeCleanupContext(entries);
		cleanupTestUtils.setSdkOperations({ delete: deleteAgent });

		await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", ctx);

		const store: unknown = expect.any(Object);
		expect(deleteAgent).toHaveBeenCalledWith("agent-old", {
			cwd: DEFAULT_CLEANUP_SCOPE.cwd,
			store,
		});
		expect(
			readCursorSessionAgentCleanupPlan(entries, entries.slice(0, 2), DEFAULT_CLEANUP_SCOPE).candidateAgentIds,
		).toEqual([]);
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
		const appendEntry = makeRecordingAppendEntry(entries);
		cleanupTestUtils.setAppendDurability((data) => data.phase === "intent");
		cleanupTestUtils.setSdkOperations({
			delete: vi.fn<CleanupDeleteAgent>().mockRejectedValue(new Error("still busy")),
		});
		const ctx = makeCleanupContext(entries);

		await runCursorSessionAgentCleanupCommand({ appendEntry }, "--yes", ctx);

		expect(entries.some((entry) => entry.type === "custom" && parseCleanupPhase(entry.data) === "result")).toBe(true);
		expect(
			readCursorSessionAgentCleanupPlan(entries, entries.slice(0, 2), DEFAULT_CLEANUP_SCOPE).candidateAgentIds,
		).toEqual([]);
		expect(ctx.ui.notify).toHaveBeenCalledWith(
			expect.stringContaining("durable intent blocks automatic retries"),
			"error",
		);
	});
});
