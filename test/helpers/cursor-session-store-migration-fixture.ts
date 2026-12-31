import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, sep, toNamespacedPath } from "node:path";
import tls from "node:tls";
import { Agent, getDefaultSdkStateRoot, type LocalAgentStore } from "@cursor/sdk";
import { SqliteLocalAgentStore } from "@cursor/sdk/sqlite";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import {
	runCursorSessionAgentCleanupCommand,
	__testUtils as cleanupTests,
} from "../../src/cursor-session-agent-cleanup.js";
import {
	CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE,
	__testUtils as resumeTests,
	type CursorSessionAgentResumeEntryData,
} from "../../src/cursor-session-agent-resume.js";
import { cursorSessionScopeKeyForManager } from "../../src/cursor-session-scope.js";
import {
	openCursorSessionStoreForScope,
	__testUtils as storeTests,
	type CursorSessionStoreIdentity,
} from "../../src/cursor-session-store.js";
import { required } from "./required.js";

export const agentId = "agent-before-upgrade";
const blobId = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

export function identity(stateRoot: string): CursorSessionStoreIdentity {
	return { version: 1, stateRoot };
}

export function fileHashes(root: string): Record<string, string> {
	return Object.fromEntries(
		readdirSync(root, { recursive: true, withFileTypes: true })
			.filter((file) => file.isFile())
			.map(({ parentPath, name }) => {
				const path = join(parentPath, name);
				return [path.slice(root.length), createHash("sha256").update(readFileSync(path)).digest("hex")];
			}),
	);
}

export function denyFirstMigrationRename(): void {
	vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
		throw Object.assign(new Error("rename temporarily denied"), { code: "EACCES" });
	});
	syncBuiltinESMExports();
}

export const migrationTest = it.extend("migration", ({ onTestFinished }) => {
	const home = mkdtempSync(join(realpathSync(tmpdir()), "cursor-sdk-migration-"));
	const cwd = join(home, "Work +π workspace");
	onTestFinished(() => {
		storeTests.setSdkOperations(undefined);
		cleanupTests.reset();
		resumeTests.reset();
		vi.restoreAllMocks();
		syncBuiltinESMExports();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		rmSync(home, { recursive: true, force: true });
	});
	mkdirSync(cwd);
	vi.stubEnv("HOME", home);
	vi.stubEnv("CURSOR_API_KEY", "");
	vi.stubEnv("CURSOR_CONFIG_DIR", join(home, "config"));
	const deny = (): never => {
		throw new Error("Network forbidden in store migration contract");
	};
	vi.stubGlobal("fetch", deny);
	vi.spyOn(http, "request").mockImplementation(deny);
	vi.spyOn(http, "get").mockImplementation(deny);
	vi.spyOn(https, "request").mockImplementation(deny);
	vi.spyOn(https, "get").mockImplementation(deny);
	vi.spyOn(http2, "connect").mockImplementation(deny);
	vi.spyOn(net, "connect").mockImplementation(deny);
	vi.spyOn(net, "createConnection").mockImplementation(deny);
	vi.spyOn(tls, "connect").mockImplementation(deny);
	syncBuiltinESMExports();
	const currentRoot = getDefaultSdkStateRoot(cwd);
	// The 1.0.32 public getter used MD5(cwd) under the same SDK layout prefix.
	const legacyRoot = join(dirname(currentRoot), createHash("md5").update(cwd).digest("hex"));
	const open = (root: string) => SqliteLocalAgentStore.open({ workspaceRef: cwd, stateRoot: toNamespacedPath(root) });

	async function seed(root: string, id = agentId, workspace = cwd) {
		const store = await open(root);
		try {
			const agent = await Agent.create({
				agentId: id,
				local: { cwd: workspace, store, settingSources: [] },
				tools: [],
			});
			await agent[Symbol.asyncDispose]();
			// create() reserves a queued run; make it terminal so public deletion is valid offline.
			for (const run of (await store.runs.list({ filter: { agentIds: [id] } })).items) {
				await store.runs.update({ run: { ...run, status: "finished" } });
			}
			await store.runs.create({
				run: {
					agentId: id,
					runId: `run-${id}`,
					turnNumber: 2,
					status: "finished",
					result: "retained answer",
					createdAt: 1,
					updatedAt: 2,
				},
			});
			await store.runEvents.append({ runId: `run-${id}`, eventType: "proof", payload: { retained: true } });
			await store.checkpoints.create({ agentId: id, blobId, data: new Uint8Array([1, 2, 3]) });
		} finally {
			await store.dispose();
		}
	}

	async function expectHistory(root: string, id = agentId) {
		const store = await open(root);
		try {
			const agent = await Agent.resume(id, { local: { cwd, store, settingSources: [] } });
			try {
				expect(agent.agentId).toBe(id);
				expect(await store.runs.get({ agentId: id, runId: `run-${id}` })).toMatchObject({ result: "retained answer" });
				expect((await store.runEvents.list({ runId: `run-${id}` })).items).toHaveLength(1);
				expect(await store.checkpoints.get({ agentId: id, blobId })).toEqual(new Uint8Array([1, 2, 3]));
			} finally {
				await agent[Symbol.asyncDispose]();
			}
		} finally {
			await store.dispose();
		}
	}

	return {
		home,
		cwd,
		currentRoot,
		legacyRoot,
		open,
		seed,
		expectHistory,
		select: async (scopeKey: string, root?: string, id = agentId, storeRoot?: string) => {
			const selection = await openCursorSessionStoreForScope({
				cwd,
				scopeKey,
				persistent: true,
				storeRoot,
				resume: root === undefined ? undefined : { identity: identity(root), agentId: id },
			});
			onTestFinished(() => selection.sessionStore.dispose());
			return selection;
		},
		session: () => {
			const manager = SessionManager.create(cwd, join(home, "pi-sessions"));
			manager.appendMessage({ role: "user", content: "saved branch", timestamp: 1 });
			return {
				manager,
				scopeKey: cursorSessionScopeKeyForManager(manager),
				file: required(manager.getSessionFile(), "Expected session file"),
			};
		},
		cleanup: async (sessionFile: string, args = "--yes", storeRoot?: string) => {
			const sessionManager = SessionManager.open(sessionFile);
			await runCursorSessionAgentCleanupCommand(
				{ appendEntry: (type, data) => sessionManager.appendCustomEntry(type, data) },
				args,
				{ cwd, sessionManager, ui: { notify: () => {} } },
				storeRoot,
			);
			return SessionManager.open(sessionFile);
		},
	};
});

export function recordCleanupCandidate(
	manager: SessionManager,
	activeRoot: string,
	candidateRoot: string | null = activeRoot,
): CursorSessionAgentResumeEntryData {
	const first = required(manager.getBranch()[0], "Expected first branch entry");
	const data: CursorSessionAgentResumeEntryData = {
		version: 2,
		runtime: "local",
		agentId: "agent-active",
		scopeKey: cursorSessionScopeKeyForManager(manager),
		sessionFile: required(manager.getSessionFile(), "Expected session file"),
		sessionId: manager.getSessionId(),
		cwd: manager.getCwd(),
		poolKey: "unchanged-pool",
		branchPathHash: resumeTests.hashBranchStep(resumeTests.EMPTY_BRANCH_HASH, first),
		compactionGeneration: 0,
		sendState: { bootstrapped: true, contextFingerprint: "saved", incrementalSendCount: 2 },
		createdAt: new Date().toISOString(),
		storeIdentity: identity(activeRoot),
		cleanupCandidates: [agentId, "agent-active"].map((id) => ({
			agentId: id,
			...(candidateRoot === null ? {} : { storeIdentity: identity(candidateRoot) }),
		})),
	};
	manager.appendCustomEntry(CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE, data);
	return data;
}

export async function expectDeletedHistory(store: LocalAgentStore): Promise<void> {
	expect(await store.agents.get({ agentId })).toBeNull();
	expect(await store.checkpoints.get({ agentId, blobId })).toBeNull();
	expect((await store.runEvents.list({ runId: `run-${agentId}` })).items).toEqual([]);
}

// A broken synchronous path walk must time out in the child rather than hang the runner.
export function checkMalformedIdentityInChild(home: string, prefix: string, body: string): void {
	const hook = `data:text/javascript,${encodeURIComponent(`
		import { existsSync } from "node:fs";
		import { registerHooks } from "node:module";
		registerHooks({ resolve(specifier, context, next) {
			if (specifier.endsWith(".js") && context.parentURL?.startsWith("file:")) {
				const source = new URL(specifier.slice(0, -3) + ".ts", context.parentURL);
				if (existsSync(source)) return next(source.href, context);
			}
			return next(specifier, context);
		} });
	`)}`;
	const child = spawnSync(
		process.execPath,
		[
			"--import",
			hook,
			"--input-type=module",
			"-e",
			`
			import assert from "node:assert/strict";
			import fs from "node:fs";
			import { syncBuiltinESMExports } from "node:module";
			const prefix = ${JSON.stringify(prefix)};
			const checks = [];
			const lstat = fs.lstatSync;
			fs.lstatSync = (path, ...args) => {
				const name = String(path);
				if (name.startsWith(${JSON.stringify(join(home, ".cursor"))})) {
					checks.push(name);
				}
				return lstat(path, ...args);
			};
			syncBuiltinESMExports();
			${body}
			assert(checks.every(name => name === prefix || name.startsWith(prefix + ${JSON.stringify(sep)})), checks.join("\\n"));`,
		],
		{
			encoding: "utf8",
			timeout: 10_000,
			killSignal: "SIGKILL",
			env: { HOME: home, CURSOR_CONFIG_DIR: join(home, "config"), PATH: dirname(process.execPath) },
		},
	);
	expect(child.error).toBeUndefined();
	expect(child.status, child.stderr).toBe(0);
}

export function malformedIdentities(root: string, prefix: string): [string, string] {
	return [root.replace(prefix, `${prefix}${sep}`), root.replaceAll("/", "\\")];
}
