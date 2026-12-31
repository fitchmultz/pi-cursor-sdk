import { existsSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { SqliteLocalAgentStore } from "@cursor/sdk/sqlite";
import { describe, vi } from "vitest";
import { CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE } from "../src/cursor-session-agent-resume.js";
import { buildCursorSessionStateRoot, __testUtils as storeTests } from "../src/cursor-session-store.js";
import {
	agentId,
	expectDeletedHistory,
	fileHashes,
	identity,
	migrationTest as it,
	recordCleanupCandidate,
} from "./helpers/cursor-session-store-migration-fixture.js";
import { required } from "./helpers/required.js";

const scope = "session-a";

describe("custom SQLite store ownership", () => {
	it.for(["other-root", "default", "md5", "workspace", "wrong-scope", "malformed"] as const)(
		"rejects recorded %s addresses without opening them",
		async (kind, { expect: check, migration }) => {
			const { home, currentRoot, legacyRoot, seed, select } = migration;
			const custom = join(home, "custom");
			const fresh = await select(scope, undefined, agentId, custom);
			const current = fresh.sessionStore.identity.stateRoot;
			await fresh.sessionStore.dispose();
			const workspace = dirname(dirname(current));
			const other = await select(scope, undefined, agentId, join(home, "other"));
			const recorded = {
				"other-root": other.sessionStore.identity.stateRoot,
				default: currentRoot,
				md5: legacyRoot,
				workspace,
				"wrong-scope": buildCursorSessionStateRoot(workspace, "other"),
				malformed: current.replace("/pi-sessions/", "/pi-sessions//"),
			}[kind];
			await other.sessionStore.dispose();
			if (kind !== "malformed") {
				await seed(recorded);
			}
			await seed(current);
			const open = vi.spyOn(SqliteLocalAgentStore, "open");
			storeTests.setSdkOperations({
				getDefaultStateRoot: () => {
					throw new Error("Custom storage touched the default domain");
				},
				openSqliteStore: (options) => SqliteLocalAgentStore.open(options),
			});
			const selected = await select(scope, recorded, agentId, custom);
			check(selected).toMatchObject({
				resumeAttemptAllowed: false,
				resumeFallback: true,
				sessionStore: { identity: identity(current) },
			});
			check(open).toHaveBeenCalledExactlyOnceWith(check.objectContaining({ stateRoot: current }));
			await selected.sessionStore.dispose();
		},
	);

	it.for(["current", "other-root", "identityless", "repair-link"] as const)(
		"cleans only the current identity and preserves both branches (%s)",
		async (kind, { expect: check, migration }) => {
			const { home, session, seed, select, cleanup, expectHistory } = migration;
			const { manager, scopeKey, file } = session();
			const branchPoint = required(manager.getLeafId(), "Expected branch point");
			const rootA = join(home, "custom-A");
			const rootB = join(home, "custom-B");
			const other = await select(scopeKey, undefined, agentId, rootA);
			const selected = await select(scopeKey, undefined, agentId, rootB);
			const old = other.sessionStore.identity.stateRoot;
			const current = selected.sessionStore.identity.stateRoot;
			await selected.sessionStore.dispose();
			await other.sessionStore.dispose();
			await seed(old);
			for (const id of [agentId, "agent-active", "agent-sibling"]) {
				await seed(current, id);
			}
			const candidateRoot = kind === "other-root" ? old : current;
			const data = recordCleanupCandidate(manager, current, kind === "identityless" ? null : candidateRoot);
			const active = required(manager.getLeafId(), "Expected active branch");
			manager.branch(branchPoint);
			manager.appendCustomEntry(CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE, { ...data, agentId: "agent-sibling" });
			manager.branch(active);
			manager.appendCustomEntry(CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE, {
				...data,
				cleanupCandidates: [agentId, "agent-active", "agent-sibling"].map((id) => ({
					agentId: id,
					storeIdentity: kind === "identityless" ? undefined : identity(candidateRoot),
				})),
			});
			const oldHashes = fileHashes(old);
			const held = `${current}-held`;
			if (kind === "repair-link") {
				renameSync(current, held);
				symlinkSync(old, current);
			}
			let reopened = await cleanup(file, "--yes", rootB);
			check(reopened.getEntries().at(-2)).toMatchObject({ data: { phase: "intent", candidateAgentIds: [agentId] } });
			if (kind === "repair-link") {
				check(reopened.getEntries().at(-1)).toMatchObject({
					data: { deletedAgentIds: [], failedAgentIds: [{ agentId }] },
				});
				rmSync(current);
				renameSync(held, current);
				reopened = await cleanup(file, "--yes", rootB);
			}
			const deleted = kind === "current" || kind === "repair-link";
			check(reopened.getEntries().at(-1)).toMatchObject({
				data: {
					phase: "result",
					protectedAgentIds: ["agent-active", "agent-sibling"],
					deletedAgentIds: deleted ? [agentId] : [],
					...(deleted ? {} : { failedAgentIds: [{ agentId, retryable: false }] }),
				},
			});
			await (deleted ? expectDeletion() : expectHistory(current));
			await expectHistory(current, "agent-active");
			await expectHistory(current, "agent-sibling");
			check(fileHashes(old)).toEqual(oldHashes);
			check(existsSync(join(home, ".cursor"))).toBe(false);

			async function expectDeletion(): Promise<void> {
				const reopenedStore = await select(scopeKey, undefined, agentId, rootB);
				await expectDeletedHistory(reopenedStore.sessionStore.store);
				await reopenedStore.sessionStore.dispose();
			}
		},
	);
});
