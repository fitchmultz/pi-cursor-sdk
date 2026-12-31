import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Agent } from "@cursor/sdk";
import { describe, vi } from "vitest";
import { __testUtils as cleanupTests } from "../src/cursor-session-agent-cleanup.js";
import { acquireSessionCursorAgent, disposeSessionCursorAgent } from "../src/cursor-session-agent.js";
import { buildCursorSessionStateRoot as sessionRoot } from "../src/cursor-session-store.js";
import {
	agentId,
	checkMalformedIdentityInChild,
	denyFirstMigrationRename,
	expectDeletedHistory,
	fileHashes,
	identity,
	malformedIdentities,
	migrationTest as it,
	recordCleanupCandidate,
} from "./helpers/cursor-session-store-migration-fixture.js";

describe("persisted cleanup ownership during default migration", () => {
	it("cannot rename or delete SQLite history through a linked layout prefix", async ({ expect: check, migration }) => {
		const { home, legacyRoot, currentRoot, session, seed, cleanup } = migration;
		const { manager, file, scopeKey } = session();
		const outside = join(home, "outside");
		const prefix = dirname(currentRoot);
		await seed(sessionRoot(join(outside, basename(legacyRoot)), scopeKey));
		const before = fileHashes(outside);
		recordCleanupCandidate(manager, sessionRoot(legacyRoot, scopeKey));
		mkdirSync(dirname(prefix), { recursive: true });
		symlinkSync(outside, prefix);
		const reopened = await cleanup(file);
		check(reopened.getEntries().at(-1)).toMatchObject({
			data: { deletedAgentIds: [], failedAgentIds: [{ agentId }] },
		});
		check(fileHashes(outside)).toEqual(before);
	});

	it.for(["recorded-session", "migrated-parent", "dangling-migrated-session"] as const)(
		"rejects a linked %s and retries the same candidate after repair",
		async (kind, { expect: check, migration }) => {
			const { home, legacyRoot, currentRoot, session, seed, cleanup, expectHistory, open } = migration;
			const { manager, file, scopeKey } = session();
			const current = sessionRoot(currentRoot, scopeKey);
			const parent = kind === "migrated-parent";
			const linked = parent ? dirname(current) : current;
			const outside = join(home, "outside");
			await seed(parent ? join(outside, basename(current)) : outside);
			await seed(current);
			await seed(current, "agent-active");
			const before = fileHashes(outside);
			recordCleanupCandidate(manager, kind === "recorded-session" ? current : sessionRoot(legacyRoot, scopeKey));
			const held = join(home, "held-owned-history");
			renameSync(linked, held);
			symlinkSync(kind.startsWith("dangling") ? join(home, "missing") : outside, linked);
			const failed = await cleanup(file);
			check(failed.getEntries().at(-1)).toMatchObject({
				data: {
					deletedAgentIds: [],
					failedAgentIds: [{ agentId, error: `Cursor local store path contains a link or non-directory: ${linked}` }],
				},
			});
			rmSync(linked);
			renameSync(held, linked);
			const repaired = await cleanup(file);
			check(repaired.getEntries().at(-1)).toMatchObject({
				data: { deletedAgentIds: [agentId], protectedAgentIds: ["agent-active"] },
			});
			const store = await open(current);
			try {
				await expectDeletedHistory(store);
			} finally {
				await store.dispose();
			}
			await expectHistory(current, "agent-active");
			check(fileHashes(outside)).toEqual(before);
		},
	);

	it("durably rejects malformed recorded paths without walking above the prefix", async ({ migration }) => {
		const { cwd, home, legacyRoot, currentRoot, session, seed, expectHistory } = migration;
		const prefix = dirname(currentRoot);
		const variants = [0, 1].map(() => session());
		for (const [index, { manager, scopeKey }] of variants.entries()) {
			const old = sessionRoot(legacyRoot, scopeKey);
			await seed(old);
			const [doubleSlash, alternateSeparators] = malformedIdentities(old, prefix);
			recordCleanupCandidate(manager, index === 0 ? doubleSlash : alternateSeparators);
		}
		checkMalformedIdentityInChild(
			home,
			prefix,
			`
			const { SessionManager } = await import("@earendil-works/pi-coding-agent");
			const { runCursorSessionAgentCleanupCommand } = await import(${JSON.stringify(new URL("../src/cursor-session-agent-cleanup.ts", import.meta.url).href)});
			for (const file of ${JSON.stringify(variants.map(({ file }) => file))}) {
				const manager = SessionManager.open(file);
				await runCursorSessionAgentCleanupCommand({
					appendEntry: (type, data) => manager.appendCustomEntry(type, data),
				}, "--yes", { cwd: ${JSON.stringify(cwd)}, sessionManager: manager, ui: { notify() {} } });
				const result = SessionManager.open(file).getEntries().at(-1).data;
				assert.deepEqual(result.deletedAgentIds, []);
				assert.equal(result.failedAgentIds[0].agentId, ${JSON.stringify(agentId)});
				assert.equal(result.failedAgentIds[0].retryable, false);
			}
		`,
		);
		for (const { scopeKey } of variants) {
			await expectHistory(sessionRoot(currentRoot, scopeKey));
		}
	});

	it.for(["complete", "reject"] as const)(
		"protects a live handle unless runtime disposal succeeds (%s)",
		async (disposal, { expect: check, migration }) => {
			const { cwd, currentRoot, session, seed, cleanup, expectHistory, open } = migration;
			const { manager, file, scopeKey } = session();
			const current = sessionRoot(currentRoot, scopeKey);
			await seed(current);
			await seed(current, "agent-active");
			recordCleanupCandidate(manager, current);
			const lease = await acquireSessionCursorAgent({
				apiKey: "offline-fixture-only",
				agentMode: "agent",
				cwd,
				modelSelection: { id: "fixture" },
				scope: {
					cwd,
					scopeKey,
					persistentScopeKey: scopeKey,
					sessionFile: file,
					sessionId: manager.getSessionId(),
					sessionName: undefined,
					projectTrusted: false,
					generation: 0,
				},
				createAgent: (options) => Agent.resume(agentId, { ...(options?.local && { local: options.local }), tools: [] }),
			});
			const failedDisposal =
				disposal === "reject"
					? vi.spyOn(lease.agent, Symbol.asyncDispose).mockRejectedValueOnce(new Error("disposal failed"))
					: undefined;
			try {
				try {
					const active = await cleanup(file);
					check(active.getEntries().at(-1)).toMatchObject({
						data: {
							deletedAgentIds: [],
							failedAgentIds: [{ agentId, error: "Cursor local agent is still owned by an active runtime" }],
						},
					});
					check(await lease.store.agents.get({ agentId })).toMatchObject({ agentId, cwd });
				} finally {
					await disposeSessionCursorAgent(lease.scopeKey);
				}
				const reopened = await cleanup(file);
				check(reopened.getEntries().at(-1)).toMatchObject({
					data: { deletedAgentIds: disposal === "complete" ? [agentId] : [] },
				});
			} finally {
				if (failedDisposal) {
					failedDisposal.mockRestore();
					await lease.agent[Symbol.asyncDispose]();
				}
			}
			const store = await open(current);
			try {
				check(await store.agents.get({ agentId })).toEqual(
					disposal === "complete" ? null : check.objectContaining({ agentId }),
				);
			} finally {
				await store.dispose();
			}
			await expectHistory(current, "agent-active");
		},
	);

	it.for(["ordinary", "concurrent-first", "delete-failure"] as const)(
		"releases migration ownership after %s cleanup",
		async (kind, { expect: check, migration }) => {
			const { cwd, legacyRoot, currentRoot, session, seed, select, cleanup, open, expectHistory } = migration;
			const { manager, file, scopeKey } = session();
			const old = sessionRoot(legacyRoot, scopeKey);
			const migrated = sessionRoot(currentRoot, scopeKey);
			await seed(old);
			await seed(old, "agent-active");
			recordCleanupCandidate(manager, old);
			if (kind !== "ordinary") {
				denyFirstMigrationRename();
			}
			if (kind === "delete-failure") {
				cleanupTests.setSdkOperations({
					delete: async () => {
						throw new Error("delete temporarily denied");
					},
				});
			}
			const pending = cleanup(file);
			const [reopened, selection] = await Promise.all([
				pending,
				kind === "concurrent-first" ? select(scopeKey, old, "agent-active") : undefined,
			]);
			if (selection) {
				check(selection).toMatchObject({ resumeAttemptAllowed: true, sessionStore: { identity: identity(old) } });
				check(await selection.sessionStore.store.agents.get({ agentId: "agent-active" })).toMatchObject({ cwd });
				check(existsSync(currentRoot)).toBe(false);
				await selection.sessionStore.dispose();
			}
			const next = await select(scopeKey, old, "agent-active");
			check(next).toMatchObject({ resumeAttemptAllowed: true, sessionStore: { identity: identity(migrated) } });
			await next.sessionStore.dispose();
			const failed = kind === "delete-failure";
			check(reopened.getEntries().at(-1)).toMatchObject({
				data: {
					deletedAgentIds: failed ? [] : [agentId],
					protectedAgentIds: ["agent-active"],
					...(failed ? { failedAgentIds: [{ agentId, error: "delete temporarily denied" }] } : {}),
				},
			});
			await expectHistory(migrated, "agent-active");
			if (failed) {
				await expectHistory(migrated);
				return;
			}
			const store = await open(migrated);
			try {
				await expectDeletedHistory(store);
			} finally {
				await store.dispose();
			}
		},
	);
});
