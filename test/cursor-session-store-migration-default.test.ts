import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Agent } from "@cursor/sdk";
import { describe } from "vitest";
import {
	buildCursorSessionStateRoot as sessionRoot,
	openCursorSessionStoreForScope,
} from "../src/cursor-session-store.js";
import {
	agentId,
	checkMalformedIdentityInChild,
	denyFirstMigrationRename,
	fileHashes,
	identity,
	malformedIdentities,
	migrationTest as it,
} from "./helpers/cursor-session-store-migration-fixture.js";

const scope = "session-a";

describe("installed SDK default store migration", () => {
	it.for(["workspace", "session"] as const)(
		"resumes migrated %s history after reopening",
		async (kind, { expect: check, migration }) => {
			const { legacyRoot, currentRoot, seed, select, expectHistory } = migration;
			const old = kind === "workspace" ? legacyRoot : sessionRoot(legacyRoot, scope);
			const migrated = kind === "workspace" ? currentRoot : sessionRoot(currentRoot, scope);
			await seed(old);
			for (let restart = 0; restart < 2; restart++) {
				const selected = await select(scope, old);
				check(selected).toMatchObject({ resumeAttemptAllowed: true, sessionStore: { identity: identity(migrated) } });
				await selected.sessionStore.dispose();
				await expectHistory(migrated);
			}
			check(existsSync(legacyRoot)).toBe(false);
		},
	);

	it("selects the recorded legacy owner when agent IDs collide", async ({ expect: check, migration }) => {
		const { legacyRoot, currentRoot, cwd, seed, select, expectHistory } = migration;
		const old = sessionRoot(legacyRoot, scope);
		const current = sessionRoot(currentRoot, scope);
		await seed(old);
		await seed(current);
		const selected = await select(scope, old);
		check(selected).toMatchObject({ resumeAttemptAllowed: true, sessionStore: { identity: identity(old) } });
		await Agent.delete(agentId, { cwd, store: selected.sessionStore.store });
		check(await selected.sessionStore.store.agents.get({ agentId })).toBeNull();
		await selected.sessionStore.dispose();
		await expectHistory(current);
	});

	it("shares the legacy fallback across concurrent scopes and retries migration only after the last close", async ({
		expect: check,
		migration,
	}) => {
		const { legacyRoot, currentRoot, cwd, seed, select, expectHistory } = migration;
		const old = sessionRoot(legacyRoot, scope);
		await seed(old);
		denyFirstMigrationRename();
		const [first, sibling] = await Promise.all([select(scope, old), select("session-b")]);
		check(first).toMatchObject({ resumeAttemptAllowed: true, sessionStore: { identity: identity(old) } });
		check(sibling.sessionStore.identity).toEqual(identity(sessionRoot(legacyRoot, "session-b")));
		await first.sessionStore.dispose();
		const third = await select(scope, old);
		check(third.sessionStore.identity).toEqual(identity(old));
		check(await third.sessionStore.store.agents.get({ agentId })).toMatchObject({ agentId, cwd });
		check(existsSync(currentRoot)).toBe(false);
		await third.sessionStore.dispose();
		await sibling.sessionStore.dispose();
		const reopened = await select(scope, old);
		const migrated = sessionRoot(currentRoot, scope);
		check(reopened).toMatchObject({ resumeAttemptAllowed: true, sessionStore: { identity: identity(migrated) } });
		await reopened.sessionStore.dispose();
		await expectHistory(migrated);
	});

	it.for([".cursor", "projects"] as const)(
		"honors a user-managed %s link above the SDK layout",
		async (part, { expect: check, migration }) => {
			const { home, legacyRoot, currentRoot, seed, select, expectHistory } = migration;
			const linked = part === ".cursor" ? join(home, ".cursor") : join(home, ".cursor", "projects");
			const outside = join(home, "user-managed");
			mkdirSync(outside);
			mkdirSync(dirname(linked), { recursive: true });
			symlinkSync(outside, linked);
			const old = sessionRoot(legacyRoot, scope);
			await seed(old);
			const selected = await select(scope, old);
			const migrated = sessionRoot(currentRoot, scope);
			check(selected).toMatchObject({ resumeAttemptAllowed: true, sessionStore: { identity: identity(migrated) } });
			await selected.sessionStore.dispose();
			await expectHistory(migrated);
		},
	);

	it("leaves unreadable migrated SQLite data intact while falling back", async ({ expect: check, migration }) => {
		const { legacyRoot, currentRoot, select } = migration;
		mkdirSync(legacyRoot, { recursive: true });
		writeFileSync(join(legacyRoot, "index.db"), "unreadable retained SQLite data");
		const selected = await select(scope, legacyRoot);
		check(selected).toMatchObject({
			resumeAttemptAllowed: false,
			resumeFallback: true,
			sessionStore: { identity: identity(sessionRoot(currentRoot, scope)) },
		});
		check(readFileSync(join(currentRoot, "index.db"), "utf8")).toBe("unreadable retained SQLite data");
	});

	it.for(["wrong-scope", "outside", "missing-agent", "wrong-cwd"] as const)(
		"rejects %s as proof of migration",
		async (kind, { expect: check, migration }) => {
			const { cwd, home, legacyRoot, currentRoot, seed, select } = migration;
			const current = sessionRoot(currentRoot, scope);
			await seed(current, agentId, kind === "wrong-cwd" ? join(home, "other") : cwd);
			const recorded =
				kind === "outside"
					? join(home, "unrelated")
					: sessionRoot(legacyRoot, kind === "wrong-scope" ? "other-scope" : scope);
			const selected = await select(scope, recorded, kind === "missing-agent" ? "agent-not-there" : agentId);
			check(selected).toMatchObject({
				resumeAttemptAllowed: false,
				resumeFallback: true,
				sessionStore: { identity: identity(current) },
			});
		},
	);

	it.for(["prefix", "legacy", "legacy-with-current", "current", "current-file"] as const)(
		"rejects an unsafe %s before migration can touch outside history",
		async (part, { expect: check, migration }) => {
			const { home, legacyRoot, currentRoot, seed, select } = migration;
			const prefix = dirname(currentRoot);
			const outside = join(home, "outside");
			await seed(join(outside, basename(legacyRoot)));
			const before = fileHashes(outside);
			const blocked = {
				prefix,
				legacy: legacyRoot,
				"legacy-with-current": legacyRoot,
				current: currentRoot,
				"current-file": currentRoot,
			}[part];
			if (part === "legacy-with-current") {
				mkdirSync(currentRoot, { recursive: true });
			}
			mkdirSync(dirname(blocked), { recursive: true });
			if (part === "current-file") {
				writeFileSync(blocked, "not a directory");
			} else {
				symlinkSync(outside, blocked);
			}
			await check(select(scope, legacyRoot)).rejects.toThrow(`link or non-directory: ${blocked}`);
			check(fileHashes(outside)).toEqual(before);
		},
	);

	it.for(["session", "parent"] as const)(
		"rejects a symlinked %s during resume",
		async (part, { expect: check, migration }) => {
			const { home, currentRoot, seed, select } = migration;
			const current = sessionRoot(currentRoot, scope);
			const linked = part === "parent" ? dirname(current) : current;
			const outside = join(home, "outside");
			await seed(part === "parent" ? join(outside, basename(current)) : outside);
			const before = fileHashes(outside);
			mkdirSync(dirname(linked), { recursive: true });
			symlinkSync(outside, linked);
			await check(select(scope, current)).rejects.toThrow(`link or non-directory: ${linked}`);
			check(fileHashes(outside)).toEqual(before);
		},
	);

	it("falls back from malformed recorded paths without walking above the owned prefix", async ({ migration }) => {
		const { cwd, home, legacyRoot, currentRoot, seed, expectHistory } = migration;
		const prefix = dirname(currentRoot);
		const current = sessionRoot(currentRoot, scope);
		await seed(current);
		const requests = malformedIdentities(sessionRoot(legacyRoot, scope), prefix).map((root) => ({
			cwd,
			scopeKey: scope,
			persistent: true,
			resume: { identity: identity(root), agentId },
		}));
		checkMalformedIdentityInChild(
			home,
			prefix,
			`
			const { openCursorSessionStoreForScope } = await import(${JSON.stringify(new URL("../src/cursor-session-store.ts", import.meta.url).href)});
			for (const request of ${JSON.stringify(requests)}) {
				const selection = await openCursorSessionStoreForScope(request);
				try {
					assert.equal(selection.resumeAttemptAllowed, false);
					assert.equal(selection.resumeFallback, true);
				} finally {
					await selection.sessionStore.dispose();
				}
			}
		`,
		);
		await expectHistory(current);
	});

	it("isolates two fileless stores from linked legacy history and from each other's disposal", async ({
		expect: check,
		migration,
		onTestFinished,
	}) => {
		const { cwd, home, currentRoot, legacyRoot, seed, select } = migration;
		const outside = join(home, "outside");
		const prefix = dirname(currentRoot);
		await seed(join(outside, basename(legacyRoot)));
		const before = fileHashes(outside);
		mkdirSync(dirname(prefix), { recursive: true });
		symlinkSync(outside, prefix);
		const first = await openCursorSessionStoreForScope({ cwd, scopeKey: scope, persistent: false });
		onTestFinished(() => first.sessionStore.dispose());
		const second = await openCursorSessionStoreForScope({ cwd, scopeKey: scope, persistent: false });
		onTestFinished(() => second.sessionStore.dispose());
		const firstRoot = dirname(dirname(first.sessionStore.identity.stateRoot));
		const secondRoot = dirname(dirname(second.sessionStore.identity.stateRoot));
		rmSync(prefix);
		const persistent = await select(scope);
		check(persistent.sessionStore.identity).toEqual(identity(sessionRoot(currentRoot, scope)));
		await first.sessionStore.dispose();
		check(existsSync(firstRoot)).toBe(false);
		check(existsSync(secondRoot)).toBe(true);
		await second.sessionStore.dispose();
		check(existsSync(secondRoot)).toBe(false);
		check(fileHashes(outside)).toEqual(before);
	});
});
