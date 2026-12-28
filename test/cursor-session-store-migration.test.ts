import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs, {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import http from "node:http";
import https from "node:https";
import http2 from "node:http2";
import net from "node:net";
import tls from "node:tls";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep, toNamespacedPath } from "node:path";
import { Agent, getDefaultSdkStateRoot, type LocalAgentStore } from "@cursor/sdk";
import { SqliteLocalAgentStore } from "@cursor/sdk/sqlite";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	buildCursorSessionStateRoot,
	openCursorSessionStoreForScope,
	__testUtils as storeTests,
} from "../src/cursor-session-store.js";
import {
	runCursorSessionAgentCleanupCommand,
	__testUtils as cleanupTests,
} from "../src/cursor-session-agent-cleanup.js";
import {
	CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE,
	__testUtils as resumeTests,
} from "../src/cursor-session-agent-resume.js";
import { cursorSessionScopeKeyForManager } from "../src/cursor-session-scope.js";
import { acquireSessionCursorAgent, disposeSessionCursorAgent } from "../src/cursor-session-agent.js";
import { installedCursorModules } from "./helpers/cursor-sdk-installed-modules.js";
import { required } from "./helpers/required.js";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function parseJson(raw: string): unknown {
	const parsed: unknown = JSON.parse(raw);
	return parsed;
}

let home: string;
let cwd: string;
let currentRoot: string;
let legacyRoot: string;
const agentId = "agent-before-upgrade";

// Legacy fixture identity is the verified 1.0.32 public getter's MD5(cwd),
// under the prefix obtained from the current public getter, not a guessed HOME layout.
function identity(root: string) {
	return { version: 1 as const, stateRoot: root };
}
async function seed(root: string, id = agentId, workspace = cwd) {
	const opened = await SqliteLocalAgentStore.open({ workspaceRef: cwd, stateRoot: toNamespacedPath(root) });
	try {
		// Inspected installed public create path: omitting model skips catalog
		// validation. Seed SDK-owned metadata, not an invented agent record.
		const agent = await Agent.create({
			agentId: id,
			local: { cwd: workspace, store: opened, settingSources: [] },
			tools: [],
		});
		await agent[Symbol.asyncDispose]();
		// create() reserves a queued first run. Complete the offline fixture via
		// the public datastore; deletion must not bypass the SDK's active-run guard.
		for (const run of (await opened.runs.list({ filter: { agentIds: [id] } })).items) {
			await opened.runs.update({ run: { ...run, status: "finished" } });
		}
		await opened.runs.create({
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
		await opened.runEvents.append({ runId: `run-${id}`, eventType: "proof", payload: { retained: true } });
		await opened.checkpoints.create({
			agentId: id,
			blobId: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
			data: new Uint8Array([1, 2, 3]),
		});
	} finally {
		await opened.dispose();
	}
}
async function select(root: string, scopeKey = "session-a", id = agentId) {
	return openCursorSessionStoreForScope({
		cwd,
		scopeKey,
		persistent: true,
		resume: { identity: identity(root), agentId: id },
	});
}
async function assertHistory(root: string, id = agentId) {
	const opened = await SqliteLocalAgentStore.open({ workspaceRef: cwd, stateRoot: toNamespacedPath(root) });
	try {
		expect(await opened.runs.get({ agentId: id, runId: `run-${id}` })).toMatchObject({ result: "retained answer" });
		expect((await opened.runEvents.list({ runId: `run-${id}` })).items).toHaveLength(1);
		expect(
			await opened.checkpoints.get({
				agentId: id,
				blobId: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
			}),
		).toEqual(new Uint8Array([1, 2, 3]));
		// No model/API key: inspected public resume path skips remote catalog validation.
		const resumed = await Agent.resume(id, { local: { cwd, store: opened, settingSources: [] } });
		expect(resumed.agentId).toBe(id);
		await resumed[Symbol.asyncDispose]();
	} finally {
		await opened.dispose();
	}
}

function recordCleanupCandidate(manager: SessionManager, root: string, withIdentity = true) {
	const scopeKey = cursorSessionScopeKeyForManager(manager);
	const branchHash = resumeTests.hashBranchStep(
		resumeTests.EMPTY_BRANCH_HASH,
		required(manager.getBranch()[0], "Expected first branch entry"),
	);
	manager.appendCustomEntry(CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE, {
		version: 2,
		runtime: "local",
		agentId: "agent-active",
		scopeKey,
		sessionFile: required(manager.getSessionFile(), "Expected session file"),
		sessionId: manager.getSessionId(),
		cwd,
		poolKey: "unchanged-pool",
		branchPathHash: branchHash,
		compactionGeneration: 0,
		sendState: { bootstrapped: true, contextFingerprint: "saved", incrementalSendCount: 2 },
		createdAt: new Date().toISOString(),
		storeIdentity: identity(root),
		cleanupCandidates: [agentId, "agent-active"].map((id) => ({
			agentId: id,
			storeIdentity: withIdentity ? identity(root) : undefined,
		})),
	});
}

function fileHashes(root: string): Record<string, string> {
	const hashes: Record<string, string> = {};
	function visit(path: string) {
		for (const entry of readdirSync(path, { withFileTypes: true })) {
			const file = join(path, entry.name);
			if (entry.isDirectory()) {
				visit(file);
			} else {
				hashes[file.slice(root.length)] = createHash("sha256").update(readFileSync(file)).digest("hex");
			}
		}
	}
	visit(root);
	return hashes;
}

function malformedIdentity(root: string, kind: "double-slash" | "alternate-separators") {
	return kind === "double-slash"
		? root.replace(dirname(legacyRoot), `${dirname(legacyRoot)}${sep}`)
		: root.replaceAll("/", "\\");
}

// A sync path-walk regression must fail in a bounded child, not hang Vitest's
// event loop. Import the current TypeScript owners, never stale built output.
function runIdentityChild(body: string) {
	const hook = `data:text/javascript,${encodeURIComponent(`
		import { existsSync } from "node:fs";
		import { registerHooks } from "node:module";
		import { fileURLToPath } from "node:url";
		registerHooks({ resolve(specifier, context, next) {
			if (specifier.endsWith(".js") && context.parentURL?.startsWith("file:")) {
				const source = new URL(specifier.slice(0, -3) + ".ts", context.parentURL);
				if (existsSync(fileURLToPath(source))) return next(source.href, context);
			}
			return next(specifier, context);
		} });
	`)}`;
	const source = `
		import assert from "node:assert/strict";
		import fs from "node:fs";
		import { syncBuiltinESMExports } from "node:module";
		const prefix = ${JSON.stringify(dirname(currentRoot))};
		const checks = [];
		const lstat = fs.lstatSync;
		fs.lstatSync = (path, ...args) => {
			if (String(path).startsWith(${JSON.stringify(join(home, ".cursor"))})) checks.push(String(path));
			return lstat(path, ...args);
		};
		syncBuiltinESMExports();
		const deny = () => { throw new Error("Network forbidden in identity proof"); };
		for (const [name, methods] of [["node:http", ["request", "get"]], ["node:https", ["request", "get"]], ["node:http2", ["connect"]], ["node:net", ["connect", "createConnection"]], ["node:tls", ["connect"]]]) {
			const module = (await import(name)).default;
			for (const method of methods) module[method] = deny;
		}
		syncBuiltinESMExports();
		globalThis.fetch = deny;
		${body}
		assert(checks.length > 0);
		assert(checks.every(path => path === prefix || path.startsWith(prefix + ${JSON.stringify(sep)})));
		console.log(JSON.stringify({ completed: true, inspectedOnlyOwnedPaths: true }));
	`;
	const child = spawnSync(process.execPath, ["--import", hook, "--input-type=module", "-e", source], {
		cwd: process.cwd(),
		encoding: "utf8",
		timeout: 10_000,
		killSignal: "SIGKILL",
		env: {
			HOME: home,
			CURSOR_CONFIG_DIR: join(home, "config"),
			PATH: dirname(process.execPath),
		},
	});
	expect(child.error?.message).toBeUndefined();
	expect(child.status, child.stderr).toBe(0);
	const lastLine = required(child.stdout.trim().split("\n").at(-1), "Expected child JSON output");
	return parseJson(lastLine);
}

beforeEach(() => {
	home = mkdtempSync(join(realpathSync(tmpdir()), "cursor-sdk-migration-"));
	cwd = join(home, "workspace");
	mkdirSync(cwd);
	vi.stubEnv("HOME", home);
	vi.stubEnv("CURSOR_API_KEY", "");
	vi.stubEnv("CURSOR_CONFIG_DIR", join(home, "config"));
	// Offline proof must fail rather than silently reaching any network transport.
	const deny = (): never => {
		throw new Error("Network forbidden in store migration contract");
	};
	vi.stubGlobal("fetch", vi.fn<typeof fetch>(deny));
	vi.spyOn(http, "request").mockImplementation(deny);
	vi.spyOn(http, "get").mockImplementation(deny);
	vi.spyOn(https, "request").mockImplementation(deny);
	vi.spyOn(https, "get").mockImplementation(deny);
	vi.spyOn(http2, "connect").mockImplementation(deny);
	vi.spyOn(net, "connect").mockImplementation(deny);
	vi.spyOn(net, "createConnection").mockImplementation(deny);
	vi.spyOn(tls, "connect").mockImplementation(deny);
	syncBuiltinESMExports();
	currentRoot = getDefaultSdkStateRoot(cwd);
	legacyRoot = join(dirname(currentRoot), createHash("md5").update(cwd).digest("hex"));
	assert.equal(currentRoot, join(dirname(currentRoot), createHash("sha256").update(cwd).digest("hex")));
});
afterEach(() => {
	storeTests.setSdkOperations(undefined);
	cleanupTests.reset();
	resumeTests.reset();
	vi.restoreAllMocks();
	syncBuiltinESMExports();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true });
});

describe("custom storage admission and durable cleanup with installed SQLite", () => {
	async function customSelection(storeRoot: string, scopeKey: string, recordedRoot?: string) {
		return openCursorSessionStoreForScope({
			cwd,
			scopeKey,
			persistent: true,
			storeRoot,
			...(recordedRoot !== undefined ? { resume: { identity: identity(recordedRoot), agentId } } : {}),
		});
	}

	function resolveRejectedRecordedRoot(
		kind: "other-root" | "default" | "md5" | "workspace" | "wrong-scope" | "malformed",
		current: string,
		old: string,
	): string {
		switch (kind) {
			case "default":
				return currentRoot;
			case "md5":
				return legacyRoot;
			case "workspace":
				return dirname(dirname(current));
			case "wrong-scope":
				return buildCursorSessionStateRoot(dirname(dirname(current)), "other");
			case "malformed":
				return current.replace("pi-sessions", "pi-sessions//");
			case "other-root":
				return old;
		}
	}

	it.each(["other-root", "default", "md5", "workspace", "wrong-scope", "malformed"] as const)(
		"rejects %s resume addresses before opening them, preserving colliding histories",
		async (kind) => {
			const rootA = join(home, "custom-A");
			const rootB = join(home, "custom-B");
			const a = await customSelection(rootA, "session-a");
			const old = a.sessionStore.identity.stateRoot;
			await a.sessionStore.dispose();
			const b = await customSelection(rootB, "session-a");
			const current = b.sessionStore.identity.stateRoot;
			await b.sessionStore.dispose();
			const recorded = resolveRejectedRecordedRoot(kind, current, old);
			await seed(old);
			await seed(current);
			if (kind === "default" || kind === "md5") {
				await seed(recorded);
			}
			const oldHashes = fileHashes(old);
			const getter = vi.fn<typeof getDefaultSdkStateRoot>(getDefaultSdkStateRoot);
			const opened = vi.fn<
				(options: { workspaceRef: string; stateRoot: string }) => ReturnType<typeof SqliteLocalAgentStore.open>
			>((options) => SqliteLocalAgentStore.open(options));
			storeTests.setSdkOperations({ getDefaultStateRoot: getter, openSqliteStore: opened });
			const selected = await openCursorSessionStoreForScope({
				cwd,
				scopeKey: "session-a",
				persistent: true,
				storeRoot: rootB,
				resume: { identity: identity(recorded), agentId },
			});
			try {
				expect(selected.resumeAttemptAllowed).toBe(false);
				expect(selected.resumeFallback).toBe(true);
				expect(selected.sessionStore.identity.stateRoot).toBe(current);
				expect(opened.mock.calls.map(([options]) => options.stateRoot)).toEqual([toNamespacedPath(current)]);
				expect(getter).not.toHaveBeenCalled();
			} finally {
				await selected.sessionStore.dispose();
			}
			expect(fileHashes(old)).toEqual(oldHashes);
			await assertHistory(old);
			await assertHistory(current);
			if (kind === "default" || kind === "md5") {
				await assertHistory(recorded);
			}
			const restarted = await customSelection(rootB, "session-a", current);
			expect(restarted.resumeAttemptAllowed).toBe(true);
			await restarted.sessionStore.dispose();
		},
	);

	async function setupCustomCleanupFixture(
		kind: "current" | "concurrent-current" | "other-root" | "identityless" | "repair-current-link",
	) {
		const manager = SessionManager.create(cwd, join(home, "pi-sessions"));
		manager.appendMessage({ role: "user", content: "saved branch", timestamp: 1 });
		const branchPoint = required(manager.getLeafId(), "Expected branch point");
		const scopeKey = cursorSessionScopeKeyForManager(manager);
		const rootA = join(home, "custom-A");
		const rootB = join(home, "custom-B");
		const a = await customSelection(rootA, scopeKey);
		const old = a.sessionStore.identity.stateRoot;
		await a.sessionStore.dispose();
		const b = await customSelection(rootB, scopeKey);
		const current = b.sessionStore.identity.stateRoot;
		await b.sessionStore.dispose();
		await seed(old);
		for (const id of [agentId, "agent-active", "agent-sibling"]) {
			await seed(current, id);
		}
		recordCleanupCandidate(manager, kind === "other-root" ? old : current, kind !== "identityless");
		const active = required(manager.getEntries().at(-1), "Expected active resume entry");
		assert(active.type === "custom");
		assert(isRecord(active.data));
		const data = active.data;
		manager.branch(branchPoint);
		manager.appendCustomEntry(CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE, { ...data, agentId: "agent-sibling" });
		manager.branch(active.id);
		manager.appendCustomEntry(CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE, {
			...data,
			cleanupCandidates: [agentId, "agent-active", "agent-sibling"].map((id) => ({
				agentId: id,
				storeIdentity: kind === "identityless" ? undefined : identity(kind === "other-root" ? old : current),
			})),
		});
		const retainedA = kind === "concurrent-current" ? await customSelection(rootA, scopeKey, old) : undefined;
		try {
			const oldHashes = fileHashes(old);
			const held = `${current}-held`;
			if (kind === "repair-current-link") {
				renameSync(current, held);
				symlinkSync(old, current);
			}
			const getter = vi.fn<typeof getDefaultSdkStateRoot>(getDefaultSdkStateRoot);
			const remove = vi.spyOn(Agent, "delete");
			storeTests.setSdkOperations({
				getDefaultStateRoot: getter,
				openSqliteStore: (options) => SqliteLocalAgentStore.open(options),
			});
			const sessionFile = required(manager.getSessionFile(), "Expected session file");
			const cleanup = async (args = "--yes", storeRoot = rootB) => {
				const reopened = SessionManager.open(sessionFile);
				await runCursorSessionAgentCleanupCommand(
					{ appendEntry: (type, entry) => reopened.appendCustomEntry(type, entry) },
					args,
					{ cwd, sessionManager: reopened, ui: { notify: vi.fn<() => void>() } },
					storeRoot,
				);
				return SessionManager.open(sessionFile);
			};
			return { scopeKey, rootA, rootB, old, current, held, retainedA, oldHashes, getter, remove, cleanup };
		} catch (error) {
			await retainedA?.sessionStore.dispose();
			throw error;
		}
	}

	async function verifyDeletedInCurrentStore(
		rootB: string,
		scopeKey: string,
		reopened: SessionManager,
		remove: ReturnType<typeof vi.spyOn>,
	) {
		expect(reopened.getEntries().at(-1)).toMatchObject({ data: { deletedAgentIds: [agentId] } });
		expect(remove).toHaveBeenCalledOnce();
		expect(remove).toHaveBeenCalledWith(agentId, expect.objectContaining({ cwd }));
		const selected = await customSelection(rootB, scopeKey);
		try {
			expect(await selected.sessionStore.store.agents.get({ agentId })).toBeNull();
			expect(
				await selected.sessionStore.store.checkpoints.get({
					agentId,
					blobId: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
				}),
			).toBeNull();
			expect((await selected.sessionStore.store.runEvents.list({ runId: `run-${agentId}` })).items).toEqual([]);
		} finally {
			await selected.sessionStore.dispose();
		}
	}

	it.each(["other-root", "identityless"] as const)(
		"durably cleans only the current session identity (%s) while protecting both native branches",
		async (kind) => {
			const fixture = await setupCustomCleanupFixture(kind);
			try {
				let reopened = await fixture.cleanup();
				const result = required(reopened.getEntries().at(-1), "Expected cleanup result entry");
				expect(result).toMatchObject({
					data: { phase: "result", protectedAgentIds: ["agent-active", "agent-sibling"] },
				});
				expect(reopened.getEntries().slice(-2)[0]).toMatchObject({
					data: { phase: "intent", candidateAgentIds: [agentId] },
				});
				expect(result).toMatchObject({
					data: { deletedAgentIds: [], failedAgentIds: [{ agentId, retryable: false }] },
				});
				expect(fixture.remove).not.toHaveBeenCalled();
				reopened = await fixture.cleanup("--dry-run", fixture.rootA);
				expect(reopened.getEntries().at(-1)).toMatchObject({ data: { candidateAgentIds: [] } });
				await assertHistory(fixture.current);
				expect(fixture.getter).not.toHaveBeenCalled();
				expect(fileHashes(fixture.old)).toEqual(fixture.oldHashes);
				await assertHistory(fixture.old);
				await assertHistory(fixture.current, "agent-active");
				await assertHistory(fixture.current, "agent-sibling");
			} finally {
				await fixture.retainedA?.sessionStore.dispose();
			}
		},
	);

	it.each(["current", "concurrent-current"] as const)(
		"durably cleans only the current session identity (%s) while protecting both native branches",
		async (kind) => {
			const fixture = await setupCustomCleanupFixture(kind);
			try {
				const reopened = await fixture.cleanup();
				const result = required(reopened.getEntries().at(-1), "Expected cleanup result entry");
				expect(result).toMatchObject({
					data: { phase: "result", protectedAgentIds: ["agent-active", "agent-sibling"] },
				});
				expect(reopened.getEntries().slice(-2)[0]).toMatchObject({
					data: { phase: "intent", candidateAgentIds: [agentId] },
				});
				await verifyDeletedInCurrentStore(fixture.rootB, fixture.scopeKey, reopened, fixture.remove);
				expect(fixture.getter).not.toHaveBeenCalled();
				expect(fileHashes(fixture.old)).toEqual(fixture.oldHashes);
				await assertHistory(fixture.old);
				await assertHistory(fixture.current, "agent-active");
				await assertHistory(fixture.current, "agent-sibling");
			} finally {
				await fixture.retainedA?.sessionStore.dispose();
			}
		},
	);

	it("durably cleans only the current session identity (repair-current-link) while protecting both native branches", async () => {
		const fixture = await setupCustomCleanupFixture("repair-current-link");
		try {
			let reopened = await fixture.cleanup();
			const result = required(reopened.getEntries().at(-1), "Expected cleanup result entry");
			expect(result).toMatchObject({
				data: { phase: "result", protectedAgentIds: ["agent-active", "agent-sibling"] },
			});
			expect(reopened.getEntries().slice(-2)[0]).toMatchObject({
				data: { phase: "intent", candidateAgentIds: [agentId] },
			});
			expect(result).toMatchObject({ data: { deletedAgentIds: [], failedAgentIds: [{ agentId }] } });
			assert(result.type === "custom");
			expect(cleanupTests.parseCleanupEntryData(result.data)?.failedAgentIds?.[0]).not.toHaveProperty("retryable");
			expect(fixture.remove).not.toHaveBeenCalled();
			rmSync(fixture.current);
			renameSync(fixture.held, fixture.current);
			reopened = await fixture.cleanup();
			await verifyDeletedInCurrentStore(fixture.rootB, fixture.scopeKey, reopened, fixture.remove);
			expect(fixture.getter).not.toHaveBeenCalled();
			expect(fileHashes(fixture.old)).toEqual(fixture.oldHashes);
			await assertHistory(fixture.old);
			await assertHistory(fixture.current, "agent-active");
			await assertHistory(fixture.current, "agent-sibling");
		} finally {
			await fixture.retainedA?.sessionStore.dispose();
		}
	});
});

describe("installed SDK root migration with real SQLite", () => {
	it("opens unique temporary stores without inspecting, migrating or leasing linked workspace history", async () => {
		const outside = join(home, "outside");
		const externalLegacy = join(outside, createHash("md5").update(cwd).digest("hex"));
		const history = buildCursorSessionStateRoot(externalLegacy, "fileless-history");
		await seed(history);
		const before = fileHashes(outside);
		const prefix = dirname(currentRoot);
		mkdirSync(dirname(prefix), { recursive: true });
		symlinkSync(outside, prefix);
		const getter = vi.fn<typeof getDefaultSdkStateRoot>(getDefaultSdkStateRoot);
		storeTests.setSdkOperations({
			getDefaultStateRoot: getter,
			openSqliteStore: (options) => SqliteLocalAgentStore.open(options),
		});
		const inspect = vi.spyOn(fs, "lstatSync");
		const rename = vi.spyOn(fs, "renameSync");
		syncBuiltinESMExports();
		let first: Awaited<ReturnType<typeof openCursorSessionStoreForScope>> | undefined =
			await openCursorSessionStoreForScope({ cwd, scopeKey: "fileless", persistent: false });
		let second: Awaited<ReturnType<typeof openCursorSessionStoreForScope>> | undefined;
		try {
			second = await openCursorSessionStoreForScope({ cwd, scopeKey: "fileless", persistent: false });
			const firstRoot = dirname(dirname(first.sessionStore.identity.stateRoot));
			const secondRoot = dirname(dirname(second.sessionStore.identity.stateRoot));
			expect(firstRoot).not.toBe(secondRoot);
			expect(first.resumeAttemptAllowed).toBe(false);
			expect(second.resumeAttemptAllowed).toBe(false);
			expect(inspect.mock.calls.some(([path]) => String(path).startsWith(prefix))).toBe(false);
			expect(getter).not.toHaveBeenCalled();
			expect(rename).not.toHaveBeenCalled();
			// A temporary open must not retain a pending workspace derivation.
			rmSync(prefix);
			const persistent = await openCursorSessionStoreForScope({ cwd, scopeKey: "persistent", persistent: true });
			await persistent.sessionStore.dispose();
			expect(getter).toHaveBeenCalledOnce();
			await first.sessionStore.dispose();
			first = undefined;
			expect(existsSync(firstRoot)).toBe(false);
			expect(existsSync(secondRoot)).toBe(true);
			await second.sessionStore.dispose();
			second = undefined;
			expect(existsSync(secondRoot)).toBe(false);
			expect(fileHashes(outside)).toEqual(before);
			expect(readdirSync(outside)).toEqual([createHash("md5").update(cwd).digest("hex")]);
			await assertHistory(history);
		} finally {
			await first?.sessionStore.dispose();
			await second?.sessionStore.dispose();
		}
	});
	it.each(["C:\\Work +π\\Repo", "//SERVER/Foo...__-- bar/", "/"])(
		"contract-verifies preflight against the installed layout factory/public getter for %s",
		async (workspace) => {
			const modules = await installedCursorModules();
			const root = getDefaultSdkStateRoot(workspace);
			const prefix = dirname(root);
			const candidates: string[] = [];
			for (const value of Object.values(modules("../utils/dist/workspace-paths.js"))) {
				if (typeof value !== "function") {
					continue;
				}
				const candidate: unknown = Reflect.apply(value, undefined, [home, workspace]);
				assert(typeof candidate === "string");
				if (join(candidate, "sdk-agent-store") === prefix) {
					candidates.push(candidate);
				}
			}
			expect(candidates).toHaveLength(1);
			const outside = join(home, "outside");
			const oldHash = createHash("md5").update(workspace).digest("hex");
			mkdirSync(join(outside, oldHash), { recursive: true });
			writeFileSync(join(outside, oldHash, "keep"), "unchanged");
			const before = fileHashes(outside);
			mkdirSync(dirname(prefix), { recursive: true });
			symlinkSync(outside, prefix);
			await expect(
				openCursorSessionStoreForScope({
					cwd: workspace,
					scopeKey: "layout-contract",
					persistent: true,
				}),
			).rejects.toThrow("link or non-directory");
			expect(fileHashes(outside)).toEqual(before);
		},
	);

	async function setupOwnedPrefixFixture() {
		const manager = SessionManager.create(cwd, join(home, "pi-sessions"));
		manager.appendMessage({ role: "user", content: "saved branch", timestamp: 1 });
		const scopeKey = cursorSessionScopeKeyForManager(manager);
		const outside = join(home, "outside");
		const externalLegacy = join(outside, createHash("md5").update(cwd).digest("hex"));
		const history = buildCursorSessionStateRoot(externalLegacy, scopeKey);
		await seed(history);
		const before = fileHashes(outside);
		const old = buildCursorSessionStateRoot(legacyRoot, scopeKey);
		recordCleanupCandidate(manager, old);
		const prefix = dirname(currentRoot);
		mkdirSync(dirname(prefix), { recursive: true });
		symlinkSync(outside, prefix);
		const rename = vi.spyOn(fs, "renameSync");
		const getter = vi.fn<typeof getDefaultSdkStateRoot>(getDefaultSdkStateRoot);
		const open = vi.spyOn(SqliteLocalAgentStore, "open");
		const remove = vi.spyOn(Agent, "delete");
		storeTests.setSdkOperations({
			getDefaultStateRoot: getter,
			openSqliteStore: (options) => SqliteLocalAgentStore.open(options),
		});
		syncBuiltinESMExports();
		return { manager, scopeKey, outside, history, before, old, prefix, rename, getter, open, remove };
	}

	async function verifyOwnedPrefixUnchangedAndRepairable(fixture: Awaited<ReturnType<typeof setupOwnedPrefixFixture>>) {
		expect(fileHashes(fixture.outside)).toEqual(fixture.before);
		expect(readdirSync(fixture.outside)).toEqual([createHash("md5").update(cwd).digest("hex")]);
		expect(fixture.rename).not.toHaveBeenCalled();
		expect(fixture.getter).not.toHaveBeenCalled();
		expect(fixture.open).not.toHaveBeenCalled();
		expect(fixture.remove).not.toHaveBeenCalled();
		fixture.open.mockRestore();
		rmSync(fixture.prefix);
		const fresh = await openCursorSessionStoreForScope({ cwd, scopeKey: "after-layout-repair", persistent: true });
		await fresh.sessionStore.dispose();
		expect(fixture.getter).toHaveBeenCalledOnce();
		expect(fileHashes(fixture.outside)).toEqual(fixture.before);
		await assertHistory(fixture.history);
	}

	it("rejects an owned prefix BEFORE acquisition can rename matching external SQLite history", async () => {
		const fixture = await setupOwnedPrefixFixture();
		await expect(select(fixture.old, fixture.scopeKey)).rejects.toThrow(`link or non-directory: ${fixture.prefix}`);
		await verifyOwnedPrefixUnchangedAndRepairable(fixture);
	});

	it("rejects an owned prefix BEFORE cleanup can rename matching external SQLite history", async () => {
		const fixture = await setupOwnedPrefixFixture();
		const reopened = SessionManager.open(required(fixture.manager.getSessionFile(), "Expected session file"));
		await runCursorSessionAgentCleanupCommand(
			{
				appendEntry: (type, data) => {
					reopened.appendCustomEntry(type, data);
				},
			},
			"--yes",
			{ cwd, sessionManager: reopened, ui: { notify: vi.fn<() => void>() } },
		);
		expect(reopened.getEntries().at(-1)).toMatchObject({
			data: { deletedAgentIds: [], failedAgentIds: [{ agentId }] },
		});
		await verifyOwnedPrefixUnchangedAndRepairable(fixture);
	});

	function resolveBlockedWorkspaceComponent(
		kind: "legacy-link" | "legacy-link-with-current" | "current-link" | "legacy-file" | "current-file" | "prefix-file",
	): string {
		if (kind.startsWith("legacy")) {
			return legacyRoot;
		}
		if (kind.startsWith("current")) {
			return currentRoot;
		}
		return dirname(currentRoot);
	}

	async function runBlockedWorkspaceComponentCheck(
		kind: "legacy-link" | "legacy-link-with-current" | "current-link" | "legacy-file" | "current-file" | "prefix-file",
	): Promise<{ blocked: string; outside: string; before: Record<string, string> }> {
		const outside = join(home, "outside");
		await seed(outside);
		const before = fileHashes(outside);
		const blocked = resolveBlockedWorkspaceComponent(kind);
		if (kind === "legacy-link-with-current") {
			mkdirSync(currentRoot, { recursive: true });
		}
		mkdirSync(dirname(blocked), { recursive: true });
		if (kind.includes("link")) {
			symlinkSync(outside, blocked);
		} else {
			writeFileSync(blocked, "not a directory");
		}
		const getter = vi.fn<typeof getDefaultSdkStateRoot>(getDefaultSdkStateRoot);
		const open = vi.fn<
			(options: { workspaceRef: string; stateRoot: string }) => ReturnType<typeof SqliteLocalAgentStore.open>
		>((options) => SqliteLocalAgentStore.open(options));
		storeTests.setSdkOperations({ getDefaultStateRoot: getter, openSqliteStore: open });
		await expect(select(legacyRoot)).rejects.toThrow(`link or non-directory: ${blocked}`);
		expect(getter).not.toHaveBeenCalled();
		expect(open).not.toHaveBeenCalled();
		expect(existsSync(blocked)).toBe(true);
		return { blocked, outside, before };
	}

	it.each(["legacy-link", "legacy-link-with-current", "current-link"] as const)(
		"rejects the %s workspace component before invoking the public migration getter",
		async (kind) => {
			const { outside, before } = await runBlockedWorkspaceComponentCheck(kind);
			expect(fileHashes(outside)).toEqual(before);
			await assertHistory(outside);
		},
	);

	it.each(["legacy-file", "current-file", "prefix-file"] as const)(
		"rejects the %s workspace component before invoking the public migration getter",
		async (kind) => {
			const { blocked, outside, before } = await runBlockedWorkspaceComponentCheck(kind);
			expect(readFileSync(blocked, "utf8")).toBe("not a directory");
			expect(fileHashes(outside)).toEqual(before);
			await assertHistory(outside);
		},
	);

	it.each(["workspace", "session"] as const)(
		"resumes %s history after the actual SDK rename and again after restart",
		async (kind) => {
			const old = kind === "workspace" ? legacyRoot : buildCursorSessionStateRoot(legacyRoot, "session-a");
			const migrated = kind === "workspace" ? currentRoot : buildCursorSessionStateRoot(currentRoot, "session-a");
			await seed(old);
			expect(existsSync(currentRoot)).toBe(false);
			for (let restart = 0; restart < 2; restart++) {
				const selection = await select(old);
				try {
					expect(selection.resumeAttemptAllowed).toBe(true);
					expect(selection.resumeFallback).toBe(false);
					expect(selection.sessionStore.identity.stateRoot).toBe(migrated);
				} finally {
					await selection.sessionStore.dispose();
				}
				await assertHistory(migrated);
			}
			expect(existsSync(legacyRoot)).toBe(false);
		},
	);

	it("retains the recorded legacy owner when both roots and colliding agent IDs exist", async () => {
		const old = buildCursorSessionStateRoot(legacyRoot, "session-a");
		const fresh = buildCursorSessionStateRoot(currentRoot, "session-a");
		await seed(old);
		await seed(fresh);
		const selection = await select(old);
		try {
			expect(selection.resumeAttemptAllowed).toBe(true);
			expect(selection.sessionStore.identity.stateRoot).toBe(old);
			await Agent.delete(agentId, { cwd, store: selection.sessionStore.store });
			expect(await selection.sessionStore.store.agents.get({ agentId })).toBeNull();
		} finally {
			await selection.sessionStore.dispose();
		}
		await assertHistory(fresh);
		expect(existsSync(legacyRoot)).toBe(true);
	});

	it("shares the first root selection across concurrent scopes after a one-shot SDK rename failure", async () => {
		const old = buildCursorSessionStateRoot(legacyRoot, "session-a");
		await seed(old);
		const realRename = fs.renameSync;
		const rename = vi
			.spyOn(fs, "renameSync")
			.mockImplementationOnce(() => {
				throw Object.assign(new Error("rename temporarily denied"), { code: "EACCES" });
			})
			.mockImplementation(realRename);
		syncBuiltinESMExports();
		const selections = await Promise.all([
			select(old),
			openCursorSessionStoreForScope({ cwd, scopeKey: "session-b", persistent: true }),
		]);
		try {
			expect(rename).toHaveBeenCalledTimes(1);
			expect(
				selections.map((selection) => {
					assert(selection.persistent);
					assert(selection.identities.domain === "default");
					return selection.identities.defaultStore.stateRoot;
				}),
			).toEqual([legacyRoot, legacyRoot]);
			expect(selections[0].resumeAttemptAllowed).toBe(true);
			expect(await selections[0].sessionStore.store.agents.get({ agentId })).toMatchObject({ agentId, cwd });
			await assertHistory(old);
			expect(existsSync(currentRoot)).toBe(false);
		} finally {
			await Promise.all(selections.map((selection) => selection.sessionStore.dispose()));
		}
		const restarted = await select(old);
		try {
			expect(restarted.sessionStore.identity.stateRoot).toBe(buildCursorSessionStateRoot(currentRoot, "session-a"));
			await assertHistory(restarted.sessionStore.identity.stateRoot);
		} finally {
			await restarted.sessionStore.dispose();
		}
		expect(existsSync(legacyRoot)).toBe(false);
	});

	it.each([".cursor", "projects"] as const)(
		"resumes real SQLite through a user-managed %s link above the SDK layout",
		async (kind) => {
			const linked = kind === ".cursor" ? join(home, ".cursor") : join(home, ".cursor", "projects");
			const outside = join(home, "user-managed");
			mkdirSync(outside);
			mkdirSync(dirname(linked), { recursive: true });
			symlinkSync(outside, linked);
			const old = buildCursorSessionStateRoot(legacyRoot, "session-a");
			await seed(old);
			const selection = await select(old);
			try {
				expect(selection.resumeAttemptAllowed).toBe(true);
				await assertHistory(selection.sessionStore.identity.stateRoot);
			} finally {
				await selection.sessionStore.dispose();
			}
		},
	);

	it("falls back from an unreadable migrated default store without modifying its data", async () => {
		await seed(legacyRoot);
		// Observed installed .35 public SQLite layout: stateRoot/index.db.
		writeFileSync(join(legacyRoot, "index.db"), "unreadable retained SQLite data");
		const selection = await select(legacyRoot);
		try {
			expect(selection.resumeAttemptAllowed).toBe(false);
			expect(selection.resumeFallback).toBe(true);
			expect(selection.sessionStore.identity.stateRoot).toBe(buildCursorSessionStateRoot(currentRoot, "session-a"));
			expect(readFileSync(join(currentRoot, "index.db"), "utf8")).toBe("unreadable retained SQLite data");
		} finally {
			await selection.sessionStore.dispose();
		}
	});

	it("defers SDK rename retries until every owned SQLite store in the workspace is disposed", async () => {
		const old = buildCursorSessionStateRoot(legacyRoot, "session-a");
		await seed(old);
		const rename = vi.spyOn(fs, "renameSync").mockImplementation(() => {
			throw new Error("rename temporarily denied");
		});
		syncBuiltinESMExports();
		const first = await select(old);
		rename.mockRestore();
		syncBuiltinESMExports();
		const sibling = await openCursorSessionStoreForScope({
			cwd,
			scopeKey: "session-b",
			persistent: true,
		});
		let firstDisposed = false;
		try {
			assert(sibling.persistent);
			assert(sibling.identities.domain === "default");
			expect(sibling.identities.defaultStore.stateRoot).toBe(legacyRoot);
			expect(existsSync(currentRoot)).toBe(false);
			await first.sessionStore.dispose();
			firstDisposed = true;
			const third = await select(old);
			try {
				expect(third.sessionStore.identity.stateRoot).toBe(old);
				expect(existsSync(currentRoot)).toBe(false);
			} finally {
				await third.sessionStore.dispose();
			}
		} finally {
			if (!firstDisposed) {
				await first.sessionStore.dispose();
			}
			await sibling.sessionStore.dispose();
		}
		const restarted = await select(old);
		try {
			expect(restarted.resumeAttemptAllowed).toBe(true);
			expect(restarted.sessionStore.identity.stateRoot).toBe(buildCursorSessionStateRoot(currentRoot, "session-a"));
		} finally {
			await restarted.sessionStore.dispose();
		}
	});

	it.each(["wrong-scope", "outside", "missing-agent", "wrong-cwd"] as const)(
		"rejects %s instead of treating a missing old path as migration proof",
		async (kind) => {
			const current = buildCursorSessionStateRoot(currentRoot, "session-a");
			await seed(current, agentId, kind === "wrong-cwd" ? join(home, "other") : cwd);
			const recorded =
				kind === "outside"
					? join(home, "unrelated")
					: buildCursorSessionStateRoot(legacyRoot, kind === "wrong-scope" ? "other-scope" : "session-a");

			const selection = await select(recorded, "session-a", kind === "missing-agent" ? "agent-not-there" : agentId);
			try {
				expect(selection.resumeAttemptAllowed).toBe(false);
				expect(selection.resumeFallback).toBe(true);
			} finally {
				await selection.sessionStore.dispose();
			}
		},
	);

	it("falls back from malformed resume identities without walking above the prefix or changing history", async () => {
		const current = buildCursorSessionStateRoot(currentRoot, "session-a");
		await seed(current);
		const requests = (["double-slash", "alternate-separators"] as const).map((kind) => ({
			cwd,
			scopeKey: "session-a",
			persistent: true,
			resume: {
				identity: identity(malformedIdentity(buildCursorSessionStateRoot(legacyRoot, "session-a"), kind)),
				agentId,
			},
		}));
		const childOutput = runIdentityChild(`
			const { openCursorSessionStoreForScope } = await import(${JSON.stringify(new URL("../src/cursor-session-store.ts", import.meta.url).href)});
			for (const request of ${JSON.stringify(requests)}) {
				const before = checks.length;
				const selection = await openCursorSessionStoreForScope(request);
				assert.equal(selection.resumeAttemptAllowed, false);
				assert.equal(selection.resumeFallback, true);
				await selection.sessionStore.dispose();
				assert(checks.length > before);
			}
		`);
		expect(childOutput).toEqual({ completed: true, inspectedOnlyOwnedPaths: true });
		await assertHistory(current);
	});

	it("durably rejects malformed cleanup identities without walking above the prefix or deleting history", async () => {
		const managers: SessionManager[] = [];
		for (const kind of ["double-slash", "alternate-separators"] as const) {
			const manager = SessionManager.create(cwd, join(home, "pi-sessions"));
			manager.appendMessage({ role: "user", content: "saved branch", timestamp: 1 });
			const old = buildCursorSessionStateRoot(legacyRoot, cursorSessionScopeKeyForManager(manager));
			await seed(old);
			recordCleanupCandidate(manager, malformedIdentity(old, kind));
			managers.push(manager);
		}
		const childOutput = runIdentityChild(`
			const { SessionManager } = await import("@earendil-works/pi-coding-agent");
			const { runCursorSessionAgentCleanupCommand } = await import(${JSON.stringify(new URL("../src/cursor-session-agent-cleanup.ts", import.meta.url).href)});
			for (const file of ${JSON.stringify(managers.map((manager) => manager.getSessionFile()))}) {
				const before = checks.length;
				const manager = SessionManager.open(file);
				await runCursorSessionAgentCleanupCommand({
					appendEntry: (type, data) => manager.appendCustomEntry(type, data),
				}, "--yes", { cwd: ${JSON.stringify(cwd)}, sessionManager: manager, ui: { notify() {} } });
				const result = manager.getEntries().at(-1).data;
				assert.deepEqual(result.deletedAgentIds, []);
				assert.equal(result.failedAgentIds[0].agentId, ${JSON.stringify(agentId)});
				assert.equal(result.failedAgentIds[0].retryable, false);
				assert(checks.length > before);
			}
		`);
		expect(childOutput).toEqual({ completed: true, inspectedOnlyOwnedPaths: true });
		for (const manager of managers) {
			const persisted = SessionManager.open(required(manager.getSessionFile(), "Expected session file"));
			expect(persisted.getEntries().at(-1)).toMatchObject({
				data: {
					deletedAgentIds: [],
					failedAgentIds: [{ agentId, retryable: false }],
				},
			});
			await assertHistory(buildCursorSessionStateRoot(currentRoot, cursorSessionScopeKeyForManager(manager)));
		}
	});

	async function setupSymlinkedSessionFixture(
		kind: "session" | "parent",
		operation: "resume" | "cleanup" | "migrated-cleanup" | "dangling-migrated-cleanup",
	) {
		const manager = SessionManager.create(cwd, join(home, "pi-sessions"));
		manager.appendMessage({ role: "user", content: "saved branch", timestamp: 1 });
		const scopeKey = cursorSessionScopeKeyForManager(manager);
		const sessionRoot = buildCursorSessionStateRoot(currentRoot, scopeKey);
		await seed(sessionRoot);
		await seed(sessionRoot, "agent-active");
		const outside = join(home, "outside");
		const outsideHistory = kind === "parent" ? join(outside, basename(sessionRoot)) : outside;
		await seed(outsideHistory);
		const before = fileHashes(outside);
		const recorded = operation === "cleanup" ? sessionRoot : buildCursorSessionStateRoot(legacyRoot, scopeKey);
		recordCleanupCandidate(manager, recorded);
		const linked = kind === "parent" ? dirname(sessionRoot) : sessionRoot;
		const held = join(home, "held-owned-history");
		renameSync(linked, held);
		symlinkSync(operation.startsWith("dangling") ? join(home, "missing-target") : outside, linked);
		const getter = vi.fn<typeof getDefaultSdkStateRoot>(getDefaultSdkStateRoot);
		const open = vi.spyOn(SqliteLocalAgentStore, "open");
		const remove = vi.spyOn(Agent, "delete");
		storeTests.setSdkOperations({
			getDefaultStateRoot: getter,
			openSqliteStore: (options) => SqliteLocalAgentStore.open(options),
		});
		const sessionFile = required(manager.getSessionFile(), "Expected session file");
		const reopened = SessionManager.open(sessionFile);
		return {
			sessionFile,
			reopened,
			scopeKey,
			sessionRoot,
			outside,
			outsideHistory,
			before,
			linked,
			held,
			getter,
			open,
			remove,
		};
	}

	it.each(["session", "parent"] as const)(
		"guards a symlinked %s during resume without changing outside history",
		async (kind) => {
			const fixture = await setupSymlinkedSessionFixture(kind, "resume");
			await expect(select(fixture.sessionRoot, fixture.scopeKey)).rejects.toThrow(
				`link or non-directory: ${fixture.linked}`,
			);
			// This is a post-getter boundary, unlike the prefix preflight table.
			expect(fixture.getter).toHaveBeenCalledOnce();
			expect(fixture.open).not.toHaveBeenCalled();
			expect(fixture.remove).not.toHaveBeenCalled();
			expect(fileHashes(fixture.outside)).toEqual(fixture.before);
			rmSync(fixture.linked);
			renameSync(fixture.held, fixture.linked);
			expect(fileHashes(fixture.outside)).toEqual(fixture.before);
			await assertHistory(fixture.outsideHistory);
		},
	);

	it.each([
		["session", "cleanup"],
		["parent", "cleanup"],
		["session", "migrated-cleanup"],
		["parent", "migrated-cleanup"],
		["session", "dangling-migrated-cleanup"],
		["parent", "dangling-migrated-cleanup"],
	] as const)("guards a symlinked %s during %s without changing outside history", async (kind, operation) => {
		const fixture = await setupSymlinkedSessionFixture(kind, operation);
		const reopened = fixture.reopened;
		const pi = {
			appendEntry: (type: string, data: unknown) => {
				reopened.appendCustomEntry(type, data);
			},
		};
		const ctx = { cwd, sessionManager: reopened, ui: { notify: vi.fn<() => void>() } };
		await runCursorSessionAgentCleanupCommand(pi, "--yes", ctx);
		const failed = SessionManager.open(fixture.sessionFile).getEntries().at(-1);
		const result = failed?.type === "custom" ? cleanupTests.parseCleanupEntryData(failed.data) : undefined;
		expect(failed).toMatchObject({ data: { action: "delete", phase: "result", deletedAgentIds: [] } });
		expect(result?.failedAgentIds).toEqual([
			{ agentId, error: `Cursor local store path contains a link or non-directory: ${fixture.linked}` },
		]);
		// This is a post-getter boundary, unlike the prefix preflight table.
		expect(fixture.getter).toHaveBeenCalledOnce();
		expect(fixture.open).not.toHaveBeenCalled();
		expect(fixture.remove).not.toHaveBeenCalled();
		expect(fileHashes(fixture.outside)).toEqual(fixture.before);
		rmSync(fixture.linked);
		renameSync(fixture.held, fixture.linked);
		// Reopen the actual durable ledger; the SAME candidate must remain eligible.
		const repaired = SessionManager.open(fixture.sessionFile);
		const retryPi = {
			appendEntry: (type: string, data: unknown) => {
				repaired.appendCustomEntry(type, data);
			},
		};
		const retryCtx = { cwd, sessionManager: repaired, ui: { notify: vi.fn<() => void>() } };
		await runCursorSessionAgentCleanupCommand(retryPi, "--dry-run", retryCtx);
		expect(repaired.getEntries().at(-1)).toMatchObject({
			data: { candidateAgentIds: [agentId], protectedAgentIds: ["agent-active"] },
		});
		await runCursorSessionAgentCleanupCommand(retryPi, "--yes", retryCtx);
		expect(fixture.remove).toHaveBeenCalledOnce();
		expect(fixture.remove).toHaveBeenCalledWith(agentId, expect.objectContaining({ cwd }));
		expect(SessionManager.open(fixture.sessionFile).getEntries().at(-1)).toMatchObject({
			data: {
				phase: "result",
				deletedAgentIds: [agentId],
				protectedAgentIds: ["agent-active"],
			},
		});
		fixture.open.mockRestore();
		const owned = await SqliteLocalAgentStore.open({
			workspaceRef: cwd,
			stateRoot: toNamespacedPath(fixture.sessionRoot),
		});
		try {
			expect(await owned.agents.get({ agentId })).toBeNull();
			expect(await owned.agents.get({ agentId: "agent-active" })).toMatchObject({ cwd });
		} finally {
			await owned.dispose();
		}
		await assertHistory(fixture.sessionRoot, "agent-active");
		expect(fileHashes(fixture.outside)).toEqual(fixture.before);
		await assertHistory(fixture.outsideHistory);
	});

	async function runActiveRuntimeDisposalPhase(disposal: "complete" | "reject") {
		const manager = SessionManager.create(cwd, join(home, "pi-sessions"));
		manager.appendMessage({ role: "user", content: "saved branch", timestamp: 1 });
		const scopeKey = cursorSessionScopeKeyForManager(manager);
		const sessionRoot = buildCursorSessionStateRoot(currentRoot, scopeKey);
		await seed(sessionRoot);
		await seed(sessionRoot, "agent-active");
		recordCleanupCandidate(manager, sessionRoot);
		const lease = await acquireSessionCursorAgent({
			apiKey: "offline-fixture-only",
			agentMode: "agent",
			cwd,
			modelSelection: { id: "fixture" },
			scope: {
				cwd,
				scopeKey,
				persistentScopeKey: scopeKey,
				sessionFile: manager.getSessionFile(),
				sessionId: manager.getSessionId(),
				sessionName: undefined,
				projectTrusted: false,
				generation: 0,
			},
			// The installed SDK's public resume without model/API key is offline.
			createAgent: (options) => Agent.resume(agentId, { ...(options?.local && { local: options.local }), tools: [] }),
		});
		const sessionFile = required(manager.getSessionFile(), "Expected session file");
		const reopened = SessionManager.open(sessionFile);
		const pi = {
			appendEntry: (type: string, data: unknown) => {
				reopened.appendCustomEntry(type, data);
			},
		};
		const ctx = { cwd, sessionManager: reopened, ui: { notify: vi.fn<() => void>() } };
		const remove = vi.fn<(id: string, options?: { cwd?: string; store?: LocalAgentStore }) => Promise<void>>(
			(id, options) => Agent.delete(id, options),
		);
		cleanupTests.setSdkOperations({ delete: remove });
		const failedDisposal =
			disposal === "reject"
				? vi.spyOn(lease.agent, Symbol.asyncDispose).mockRejectedValueOnce(new Error("disposal failed"))
				: undefined;
		try {
			await runCursorSessionAgentCleanupCommand(pi, "--yes", ctx);
			expect(remove).not.toHaveBeenCalled();
			expect(reopened.getEntries().at(-1)).toMatchObject({
				data: {
					deletedAgentIds: [],
					failedAgentIds: [{ agentId, error: "Cursor local agent is still owned by an active runtime" }],
				},
			});
			expect(await lease.store.agents.get({ agentId })).toMatchObject({ agentId, cwd });
			expect(await lease.store.runs.get({ agentId, runId: `run-${agentId}` })).toMatchObject({
				result: "retained answer",
			});
		} finally {
			await disposeSessionCursorAgent(lease.scopeKey);
		}
		await runCursorSessionAgentCleanupCommand(pi, "--yes", ctx);
		return { sessionFile, sessionRoot, lease, remove, failedDisposal };
	}

	it("a reopened cleanup ledger requires successful runtime disposal before deleting its handle (complete)", async () => {
		const { sessionFile, sessionRoot, remove } = await runActiveRuntimeDisposalPhase("complete");
		expect(remove).toHaveBeenCalledOnce();
		expect(SessionManager.open(sessionFile).getEntries().at(-1)).toMatchObject({
			data: { deletedAgentIds: [agentId] },
		});
		await assertHistory(sessionRoot, "agent-active");
	});

	it("a reopened cleanup ledger requires successful runtime disposal before deleting its handle (reject)", async () => {
		const { sessionRoot, lease, remove, failedDisposal } = await runActiveRuntimeDisposalPhase("reject");
		expect(remove).not.toHaveBeenCalled();
		required(failedDisposal, "Expected failed disposal spy").mockRestore();
		await lease.agent[Symbol.asyncDispose]();
		await assertHistory(sessionRoot, "agent-active");
	});

	async function setupCleanupOwnershipFixture(kind: "ordinary" | "concurrent-first" | "delete-failure") {
		const manager = SessionManager.create(cwd, join(home, "pi-sessions"));
		manager.appendMessage({ role: "user", content: "saved branch", timestamp: 1 });
		const scopeKey = cursorSessionScopeKeyForManager(manager);
		const old = buildCursorSessionStateRoot(legacyRoot, scopeKey);
		await seed(old);
		await seed(old, "agent-active");
		recordCleanupCandidate(manager, old);
		// Reopen the real native ledger; the retained old identity must not strand cleanup.
		const reopened = SessionManager.open(required(manager.getSessionFile(), "Expected session file"));
		if (kind !== "ordinary") {
			const realRename = fs.renameSync;
			vi.spyOn(fs, "renameSync")
				.mockImplementationOnce(() => {
					throw Object.assign(new Error("rename temporarily denied"), { code: "EACCES" });
				})
				.mockImplementation(realRename);
			syncBuiltinESMExports();
		}
		if (kind === "delete-failure") {
			cleanupTests.setSdkOperations({
				delete: async () => {
					throw new Error("delete temporarily denied");
				},
			});
		}
		const startCleanup = () =>
			runCursorSessionAgentCleanupCommand(
				{
					appendEntry: (type, data) => {
						reopened.appendCustomEntry(type, data);
					},
				},
				"--yes",
				{ cwd, sessionManager: reopened, ui: { notify: vi.fn<() => void>() } },
			);
		return { scopeKey, old, reopened, startCleanup };
	}

	async function verifyDeletedAfterCleanupOwnershipRelease(scopeKey: string, old: string, reopened: SessionManager) {
		// Both cleanup success and failure must release derivation/store ownership:
		// this acquisition retries the real rename and can publicly resume history.
		const selection = await select(old, scopeKey, "agent-active");
		await selection.sessionStore.dispose();
		const migrated = buildCursorSessionStateRoot(currentRoot, scopeKey);
		const opened = await SqliteLocalAgentStore.open({ workspaceRef: cwd, stateRoot: toNamespacedPath(migrated) });
		try {
			expect(await opened.agents.get({ agentId })).toBeNull();
			expect(
				await opened.checkpoints.get({
					agentId,
					blobId: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
				}),
			).toBeNull();
			expect((await opened.runEvents.list({ runId: `run-${agentId}` })).items).toEqual([]);
			expect(await opened.agents.get({ agentId: "agent-active" })).toMatchObject({ agentId: "agent-active" });
		} finally {
			await opened.dispose();
		}
		await assertHistory(migrated, "agent-active");
		return reopened.getEntries().at(-1);
	}

	it("retains exact persisted cleanup ownership and releases it after ordinary", async () => {
		const { scopeKey, old, reopened, startCleanup } = await setupCleanupOwnershipFixture("ordinary");
		await startCleanup();
		const lastEntry = await verifyDeletedAfterCleanupOwnershipRelease(scopeKey, old, reopened);
		expect(lastEntry).toMatchObject({
			data: { deletedAgentIds: [agentId], protectedAgentIds: ["agent-active"] },
		});
	});

	it("retains exact persisted cleanup ownership and releases it after concurrent-first", async () => {
		const { scopeKey, old, reopened, startCleanup } = await setupCleanupOwnershipFixture("concurrent-first");
		const cleanup = startCleanup();
		const selection = await select(old, scopeKey, "agent-active");
		try {
			await cleanup;
			assert(selection.persistent);
			assert(selection.identities.domain === "default");
			expect(selection.identities.defaultStore.stateRoot).toBe(legacyRoot);
			expect(selection.resumeAttemptAllowed).toBe(true);
			expect(await selection.sessionStore.store.agents.get({ agentId: "agent-active" })).toMatchObject({ cwd });
			expect(existsSync(currentRoot)).toBe(false);
		} finally {
			await selection.sessionStore.dispose();
		}
		const lastEntry = await verifyDeletedAfterCleanupOwnershipRelease(scopeKey, old, reopened);
		expect(lastEntry).toMatchObject({
			data: { deletedAgentIds: [agentId], protectedAgentIds: ["agent-active"] },
		});
	});

	it("retains exact persisted cleanup ownership and releases it after delete-failure", async () => {
		const { scopeKey, old, reopened, startCleanup } = await setupCleanupOwnershipFixture("delete-failure");
		await startCleanup();
		const selection = await select(old, scopeKey, "agent-active");
		await selection.sessionStore.dispose();
		const migrated = buildCursorSessionStateRoot(currentRoot, scopeKey);
		const opened = await SqliteLocalAgentStore.open({ workspaceRef: cwd, stateRoot: toNamespacedPath(migrated) });
		try {
			expect(await opened.agents.get({ agentId })).toMatchObject({ agentId });
			expect(reopened.getEntries().at(-1)).toMatchObject({
				data: {
					deletedAgentIds: [],
					failedAgentIds: [{ agentId, error: "delete temporarily denied" }],
				},
			});
			expect(await opened.agents.get({ agentId: "agent-active" })).toMatchObject({ agentId: "agent-active" });
		} finally {
			await opened.dispose();
		}
		await assertHistory(migrated, "agent-active");
	});
});
