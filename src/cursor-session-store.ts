import { isErrnoException } from "./cursor-record-utils.js";
import { createHash, hash, randomUUID } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep, toNamespacedPath } from "node:path";
import type { LocalAgentStore } from "@cursor/sdk";
import { loadCursorSdk } from "./cursor-sdk-runtime.js";
import {
	guardCursorCustomStorePath,
	normalizeCursorCustomStoreRoot,
	prepareCursorCustomStoreRoot,
} from "./cursor-custom-store-path.js";
import { observeCursorLocalRunTerminalErrors } from "./cursor-local-run-terminal-error.js";

export interface CursorSessionStoreIdentity {
	readonly version: 1;
	readonly stateRoot: string;
}

export interface OpenCursorSessionStore {
	identity: CursorSessionStoreIdentity;
	store: LocalAgentStore;
	/** Closes once; concurrent and later callers share that outcome. */
	dispose: () => Promise<void>;
}

type CursorPersistentStoreIdentities = {
	workspaceRoot: string;
	sessionStore: CursorSessionStoreIdentity;
} & (
	| {
			domain: "default";
			defaultStore: CursorSessionStoreIdentity;
			storeRoot?: never;
	  }
	| {
			domain: "custom";
			storeRoot: string;
			defaultStore?: never;
	  }
);

export type CursorSessionStoreSelection = {
	sessionStore: OpenCursorSessionStore;
} & (
	| {
			persistent: true;
			identities: CursorPersistentStoreIdentities;
			resumeAttemptAllowed: boolean;
			resumeFallback: boolean;
	  }
	| {
			persistent: false;
			identities: { sessionStore: CursorSessionStoreIdentity };
			resumeAttemptAllowed: false;
			resumeFallback: false;
	  }
);

interface CursorSessionStoreSdkOperations {
	getDefaultStateRoot: (cwd: string) => string | Promise<string>;
	openSqliteStore: (options: {
		workspaceRef: string;
		stateRoot: string;
	}) => Promise<LocalAgentStore & { dispose: () => Promise<void> }>;
}

let sdkOperationsForTests: CursorSessionStoreSdkOperations | undefined;
const activeWorkspaceRoots = new Map<string, { root: Promise<string>; users: number }>();
// ponytail: leases protect only extension-owned stores in this process. Other SDK
// users/processes must stop before upgrade; a cross-process lock belongs in the SDK.

function hashCursorSessionStoreScope(scopeKey: string): string {
	return hash("sha256", `pi-cursor-sdk-session-store\0${scopeKey}`, "hex").slice(0, 32);
}

export function buildCursorSessionStateRoot(defaultStateRoot: string, scopeKey: string): string {
	return join(defaultStateRoot, "pi-sessions", hashCursorSessionStoreScope(scopeKey));
}

async function getSdkOperations(): Promise<CursorSessionStoreSdkOperations> {
	if (sdkOperationsForTests) {
		return sdkOperationsForTests;
	}
	const [{ getDefaultSdkStateRoot }, { SqliteLocalAgentStore }] = await Promise.all([
		loadCursorSdk(),
		import("@cursor/sdk/sqlite"),
	]);
	return {
		getDefaultStateRoot: getDefaultSdkStateRoot,
		openSqliteStore: (options) => SqliteLocalAgentStore.open(options),
	};
}

function leaseWorkspaceRoot(key: string, ownership: { root: Promise<string>; users: number }) {
	ownership.users++;
	let released = false;
	return {
		root: ownership.root,
		release: () => {
			if (released) {
				return;
			}
			released = true;
			if (--ownership.users === 0) {
				activeWorkspaceRoots.delete(key);
			}
		},
	};
}

function workspaceLeaseKey(cwd: string, storeRoot: string | undefined): string {
	return JSON.stringify([cwd, storeRoot ?? null]);
}

function acquireWorkspaceRoot(cwd: string, storeRoot: string | undefined) {
	const key = workspaceLeaseKey(cwd, storeRoot);
	let ownership = activeWorkspaceRoots.get(key);
	if (!ownership) {
		ownership = {
			// Publish ownership synchronously, before SDK loading or the public getter.
			root: Promise.resolve().then(async () => {
				if (storeRoot !== undefined) {
					const root = prepareCursorCustomStoreRoot(storeRoot);
					return join(root, hash("sha256", resolve(cwd), "hex").slice(0, 32));
				}
				const operations = await getSdkOperations();
				assertSafeWorkspaceLayout(cwd);
				const root = await operations.getDefaultStateRoot(cwd);
				assertSafeStorePath(root, dirname(root), "local store");
				return root;
			}),
			users: 0,
		};
		activeWorkspaceRoots.set(key, ownership);
	}
	return leaseWorkspaceRoot(key, ownership);
}

function retainWorkspaceRoot(cwd: string, workspaceRoot: string, storeRoot: string | undefined) {
	const key = workspaceLeaseKey(cwd, storeRoot);
	const ownership = activeWorkspaceRoots.get(key);
	if (!ownership) {
		throw new Error("Cursor local workspace ownership is not active");
	}
	const lease = leaseWorkspaceRoot(key, ownership);
	return {
		...lease,
		root: lease.root.then((root) => {
			if (root !== workspaceRoot) {
				throw new Error("Cursor local workspace ownership root mismatch");
			}
			return root;
		}),
	};
}

export async function withCursorSessionStoreIdentities<T>(
	cwd: string,
	scopeKey: string,
	selectedRoot: string | undefined,
	use: (identities: CursorPersistentStoreIdentities) => Promise<T>,
): Promise<T> {
	const storeRoot = selectedRoot === undefined ? undefined : normalizeCursorCustomStoreRoot(selectedRoot);
	const lease = acquireWorkspaceRoot(cwd, storeRoot);
	try {
		const workspaceRoot = await lease.root;
		return await use({
			workspaceRoot,
			sessionStore: { version: 1, stateRoot: buildCursorSessionStateRoot(workspaceRoot, scopeKey) },
			...(storeRoot === undefined
				? { domain: "default" as const, defaultStore: { version: 1 as const, stateRoot: workspaceRoot } }
				: { domain: "custom" as const, storeRoot }),
		});
	} finally {
		lease.release();
	}
}

export function cursorSessionStoreIdentitiesEqual(
	left: CursorSessionStoreIdentity,
	right: CursorSessionStoreIdentity,
): boolean {
	return left.stateRoot === right.stateRoot;
}

function rejectedStorePath(stateRoot: string, base: string): string | undefined {
	// User-managed ancestors above the SDK prefix (or our temporary removal root)
	// may be links/junctions. Owned components, including the base, may not.
	let path = resolve(base);
	const suffix = relative(path, resolve(stateRoot));
	if (suffix === ".." || suffix.startsWith(`..${sep}`) || isAbsolute(suffix)) {
		return stateRoot;
	}
	for (const component of ["", ...suffix.split(sep).filter(Boolean)]) {
		path = join(path, component);
		try {
			if (!lstatSync(path).isDirectory()) {
				return path;
			}
		} catch (error) {
			if (!isErrnoException(error, "ENOENT")) {
				throw error;
			}
		}
	}
	return undefined;
}

function assertSafeStorePath(stateRoot: string, base: string, label: string): void {
	const rejected = rejectedStorePath(stateRoot, base);
	if (rejected !== undefined && rejected.length > 0) {
		throw new Error(`Cursor ${label} path contains a link or non-directory: ${rejected}`);
	}
}

function workspaceHashes(cwd: string): { current: string; legacy: string | undefined } {
	const current = hash("sha256", cwd, "hex");
	try {
		return { current, legacy: createHash("md5").update(cwd).digest("hex") };
	} catch (error) {
		if (
			isErrnoException(error, "ERR_OSSL_EVP_UNSUPPORTED") ||
			(error instanceof Error && error.message === "Digest method not supported")
		) {
			return { current, legacy: undefined };
		}
		throw error;
	}
}

function assertSafeWorkspaceLayout(cwd: string): void {
	// ponytail: SDK 1.0.37 has no public read-only root resolver; use one when exposed.
	// This pure layout is contract-verified against its factory and public getter;
	// guard it before that getter can rename MD5 history through an owned link.
	const slug = cwd
		.replace(/[^a-zA-Z0-9]/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-+|-+$/g, "");
	const prefix = join(homedir(), ".cursor", "projects", slug, "sdk-agent-store");
	const { current, legacy } = workspaceHashes(cwd);
	for (const entryHash of [current, legacy]) {
		if (entryHash !== undefined && entryHash.length > 0) {
			assertSafeStorePath(join(prefix, entryHash), prefix, "local store");
		}
	}
}

function legacyWorkspaceRoot(cwd: string, defaultStateRoot: string): string | undefined {
	// The public getter owns migration and may return MD5 after a failed rename.
	const { current, legacy } = workspaceHashes(cwd);
	if (legacy === undefined || legacy.length === 0) {
		return undefined;
	}
	const prefix = dirname(defaultStateRoot);
	if (defaultStateRoot !== join(prefix, current) && defaultStateRoot !== join(prefix, legacy)) {
		return undefined;
	}
	return join(prefix, legacy);
}

async function resolveLegacyStoreMigration(
	cwd: string,
	scopeKey: string,
	identities: Extract<CursorPersistentStoreIdentities, { domain: "default" }>,
	recorded: CursorSessionStoreIdentity,
	agentId: string,
	legacyRoot: string,
): Promise<CursorSessionStoreIdentity | undefined> {
	const base = dirname(identities.defaultStore.stateRoot);
	const legacyDefault = { version: 1 as const, stateRoot: legacyRoot };
	const legacySession = { version: 1 as const, stateRoot: buildCursorSessionStateRoot(legacyRoot, scopeKey) };
	const legacy = [legacyDefault, legacySession].find((identity) =>
		cursorSessionStoreIdentitiesEqual(identity, recorded),
	);
	if (!legacy) {
		return undefined;
	}
	assertSafeStorePath(legacy.stateRoot, base, "local store");
	if (existsSync(legacyRoot)) {
		return legacy;
	} // No merge or silent owner switch.
	const migrated = legacy === legacyDefault ? identities.defaultStore : identities.sessionStore;
	assertSafeStorePath(migrated.stateRoot, base, "local store");
	if (!existsSync(migrated.stateRoot)) {
		return undefined;
	}
	// A missing legacy path alone is not migration proof. The exact cwd/scope
	// destination must independently contain this recorded agent with this cwd.
	const opened = await openCursorSessionStore(cwd, migrated, identities.defaultStore.stateRoot);
	try {
		const agent = await opened.store.agents.get({ agentId });
		return agent?.cwd === cwd ? migrated : undefined;
	} finally {
		await opened.dispose();
	}
}

export async function resolveCursorSessionStoreIdentity(options: {
	cwd: string;
	scopeKey: string;
	identities: CursorPersistentStoreIdentities;
	recordedIdentity?: CursorSessionStoreIdentity | undefined;
	agentId: string;
}): Promise<CursorSessionStoreIdentity | undefined> {
	const { cwd, scopeKey, identities, agentId } = options;
	if (identities.domain === "custom") {
		if (
			!options.recordedIdentity ||
			!cursorSessionStoreIdentitiesEqual(options.recordedIdentity, identities.sessionStore)
		) {
			return undefined;
		}
		// Cleanup admits each candidate before cached-store reuse, which skips the open-time guard.
		assertSafeStorePath(identities.sessionStore.stateRoot, dirname(identities.workspaceRoot), "local store");
		guardCursorCustomStorePath(dirname(identities.workspaceRoot), identities.sessionStore.stateRoot).verify();
		return identities.sessionStore;
	}
	const legacyRoot = legacyWorkspaceRoot(cwd, identities.defaultStore.stateRoot);
	const legacyDefault =
		legacyRoot !== undefined && legacyRoot.length > 0 ? { version: 1 as const, stateRoot: legacyRoot } : undefined;
	// A v2 cleanup candidate without an identity still belongs to the original workspace store.
	const recorded = options.recordedIdentity ?? legacyDefault ?? identities.defaultStore;
	const exact = [identities.defaultStore, identities.sessionStore].find((identity) =>
		cursorSessionStoreIdentitiesEqual(identity, recorded),
	);
	if (exact) {
		assertSafeStorePath(exact.stateRoot, dirname(identities.defaultStore.stateRoot), "local store");
		return exact;
	}
	if (legacyRoot === undefined || legacyRoot.length === 0) {
		return undefined;
	}
	return resolveLegacyStoreMigration(cwd, scopeKey, identities, recorded, agentId, legacyRoot);
}

async function openOwnedCursorSessionStore(
	cwd: string,
	identity: CursorSessionStoreIdentity,
	options: { workspaceRoot: string; storeRoot?: string | undefined } | { removalRoot: string },
): Promise<OpenCursorSessionStore> {
	const openedIdentity = Object.freeze({ ...identity });
	const lease =
		"workspaceRoot" in options ? retainWorkspaceRoot(cwd, options.workspaceRoot, options.storeRoot) : undefined;
	const removalRoot = "removalRoot" in options ? options.removalRoot : undefined;
	const removeTemporaryStore = async () => {
		if (removalRoot !== undefined && removalRoot.length > 0) {
			assertSafeStorePath(openedIdentity.stateRoot, removalRoot, "temporary store removal");
			await rm(removalRoot, { recursive: true, force: true });
		}
	};
	let store: (LocalAgentStore & { dispose: () => Promise<void> }) | undefined;
	try {
		await lease?.root;
		const base = "workspaceRoot" in options ? dirname(options.workspaceRoot) : options.removalRoot;
		assertSafeStorePath(openedIdentity.stateRoot, base, "local store");
		const guard =
			"workspaceRoot" in options && options.storeRoot !== undefined
				? guardCursorCustomStorePath(base, openedIdentity.stateRoot)
				: undefined;
		const operations = await getSdkOperations();
		guard?.verify();
		store = await operations.openSqliteStore({
			workspaceRef: cwd,
			stateRoot: toNamespacedPath(openedIdentity.stateRoot),
		});
		guard?.verify();
	} catch (error) {
		await store?.dispose().catch(() => undefined);
		lease?.release();
		await removeTemporaryStore().catch(() => undefined);
		throw error;
	}
	const openedStore = store;
	let disposal: Promise<void> | undefined;
	return {
		identity: openedIdentity,
		store: observeCursorLocalRunTerminalErrors(openedStore),
		// Overlapping SDK disposals close SQLite twice (ERR_INVALID_STATE), and a repeat
		// would report an earlier failed close as success or rerun temporary removal.
		dispose: () => {
			if (!disposal) {
				disposal = (async () => {
					try {
						await openedStore.dispose();
					} finally {
						lease?.release();
						await removeTemporaryStore();
					}
				})();
			}
			return disposal;
		},
	};
}

export function openCursorSessionStore(
	cwd: string,
	identity: CursorSessionStoreIdentity,
	workspaceRoot: string,
	storeRoot?: string,
): Promise<OpenCursorSessionStore> {
	return openOwnedCursorSessionStore(cwd, identity, { workspaceRoot, storeRoot });
}

export async function openCursorSessionStoreForScope(options: {
	cwd: string;
	scopeKey: string;
	persistent: boolean;
	storeRoot?: string | undefined;
	resume?: { identity: CursorSessionStoreIdentity; agentId: string } | undefined;
}): Promise<CursorSessionStoreSelection> {
	if (!options.persistent) {
		const removalRoot = join(tmpdir(), `pi-cursor-sdk-${randomUUID()}`);
		const identity = { version: 1 as const, stateRoot: buildCursorSessionStateRoot(removalRoot, options.scopeKey) };
		const sessionStore = await openOwnedCursorSessionStore(options.cwd, identity, { removalRoot });
		return {
			persistent: false,
			sessionStore,
			identities: { sessionStore: identity },
			resumeAttemptAllowed: false,
			resumeFallback: false,
		};
	}
	return withCursorSessionStoreIdentities(options.cwd, options.scopeKey, options.storeRoot, async (identities) => {
		const resumeIdentity = options.resume
			? await resolveCursorSessionStoreIdentity({
					cwd: options.cwd,
					scopeKey: options.scopeKey,
					identities,
					recordedIdentity: options.resume.identity,
					agentId: options.resume.agentId,
				}).catch(() => undefined)
			: undefined; // Unreadable resume storage falls back; fresh-store failures still propagate.
		let resumeAttemptAllowed = resumeIdentity !== undefined;
		let resumeFallback = options.resume !== undefined && !resumeIdentity;
		const selectedIdentity = resumeIdentity ?? identities.sessionStore;
		let sessionStore: OpenCursorSessionStore;
		try {
			sessionStore = await openCursorSessionStore(
				options.cwd,
				selectedIdentity,
				identities.workspaceRoot,
				identities.storeRoot,
			);
		} catch (error) {
			if (!resumeIdentity || cursorSessionStoreIdentitiesEqual(resumeIdentity, identities.sessionStore)) {
				throw error;
			}
			resumeAttemptAllowed = false;
			resumeFallback = true;
			sessionStore = await openCursorSessionStore(
				options.cwd,
				identities.sessionStore,
				identities.workspaceRoot,
				identities.storeRoot,
			);
		}
		return { persistent: true, sessionStore, identities, resumeAttemptAllowed, resumeFallback };
	});
}

export const __testUtils = {
	setSdkOperations(operations: CursorSessionStoreSdkOperations | undefined): void {
		sdkOperationsForTests = operations;
	},
};
