import { hash as sha256 } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import {
	CURSOR_SDK_EVENT_DEBUG_RUN_DIR_ENV,
	CURSOR_SDK_EVENT_DEBUG_SESSION_DIR_ENV,
	SESSION_MANIFEST,
	resolveCursorSdkEventDebugBaseDir,
} from "./cursor-sdk-event-debug-constants.js";
import { getCursorSessionScopeSnapshot, type CursorTurnScope } from "./cursor-session-scope.js";

const ANONYMOUS_SESSION_SCOPE_KEY = "__anonymous__";

interface CursorSdkEventDebugSessionState {
	sessionKey: string;
	sessionDir: string;
	turnCounter: number;
}

const SessionManifest = Type.Object({
	sessionKey: Type.String(),
	sessionFile: Type.Optional(Type.String()),
	sessionDir: Type.String(),
	createdAt: Type.String(),
	updatedAt: Type.String(),
	turns: Type.Array(
		Type.Object({
			turn: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
			artifactDir: Type.String(),
			startedAt: Type.String(),
			finalizedAt: Type.Optional(Type.String()),
			summary: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
		}),
	),
});
type CursorSdkEventDebugSessionManifest = Static<typeof SessionManifest>;

export interface CursorSdkEventDebugTurnAllocation {
	artifactDir: string;
	sessionDir?: string;
	turn?: number;
	sessionKey?: string;
	pinnedRun: boolean;
}

const sessionDebugStates = new Map<string, CursorSdkEventDebugSessionState>();

function sanitizePathSegment(value: string): string {
	const cleaned = value.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
	return cleaned.length > 0 ? cleaned : "session";
}

export function slugSessionKey(scopeKey: string): string {
	if (scopeKey === ANONYMOUS_SESSION_SCOPE_KEY) {
		return `anonymous-${process.pid}`;
	}
	const stripped = basename(scopeKey).replace(/\.jsonl?$/i, "");
	const fileBase = sanitizePathSegment(stripped.length > 0 ? stripped : "session");
	const hash = sha256("sha256", scopeKey, "hex").slice(0, 8);
	return `${fileBase}-${hash}`;
}

function resolvePinnedRunArtifactDir(runDirOverride: string | undefined): string | undefined {
	const trimmed = runDirOverride?.trim();
	if (trimmed === undefined || trimmed.length === 0) {
		return undefined;
	}
	const dir = resolve(trimmed);
	mkdirSync(dir, { recursive: true });
	return dir;
}

function readSessionManifest(sessionDir: string): CursorSdkEventDebugSessionManifest | undefined {
	try {
		const manifest: unknown = JSON.parse(readFileSync(join(sessionDir, SESSION_MANIFEST), "utf8"));
		return Value.Check(SessionManifest, manifest) ? manifest : undefined;
	} catch {
		return undefined;
	}
}

function writeSessionManifest(sessionDir: string, manifest: CursorSdkEventDebugSessionManifest): void {
	writeFileSync(join(sessionDir, SESSION_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
}

function maxTurnFromManifest(manifest: CursorSdkEventDebugSessionManifest | undefined): number {
	if (!manifest || manifest.turns.length === 0) {
		return 0;
	}
	return manifest.turns.reduce((max, entry) => Math.max(max, entry.turn), 0);
}

function resolveSessionDebugDir(cwd: string, env: Record<string, string | undefined>, scopeKey: string): string {
	const pinned = env[CURSOR_SDK_EVENT_DEBUG_SESSION_DIR_ENV]?.trim();
	if (pinned !== undefined && pinned.length > 0) {
		return resolve(pinned);
	}
	return join(resolveCursorSdkEventDebugBaseDir(cwd, env), "sessions", slugSessionKey(scopeKey));
}

export function allocateCursorSdkEventDebugTurn(
	cwd: string,
	env: Record<string, string | undefined>,
	scope: CursorTurnScope = getCursorSessionScopeSnapshot(),
): CursorSdkEventDebugTurnAllocation {
	const pinnedRunDir = resolvePinnedRunArtifactDir(env[CURSOR_SDK_EVENT_DEBUG_RUN_DIR_ENV]);
	if (pinnedRunDir !== undefined && pinnedRunDir.length > 0) {
		return { artifactDir: pinnedRunDir, pinnedRun: true };
	}

	const scopeKey = scope.scopeKey;
	const sessionDir = resolveSessionDebugDir(cwd, env, scopeKey);
	mkdirSync(sessionDir, { recursive: true });

	let state = sessionDebugStates.get(scopeKey);
	if (!state || state.sessionDir !== sessionDir) {
		const existing = readSessionManifest(sessionDir);
		state = { sessionKey: scopeKey, sessionDir, turnCounter: maxTurnFromManifest(existing) };
		sessionDebugStates.set(scopeKey, state);
	}

	state.turnCounter += 1;
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const artifactDir = join(sessionDir, `turn-${String(state.turnCounter).padStart(3, "0")}-${stamp}`);
	mkdirSync(artifactDir, { recursive: true });

	const existing = readSessionManifest(sessionDir);
	const manifest: CursorSdkEventDebugSessionManifest = existing ?? {
		sessionKey: scopeKey,
		sessionDir,
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		turns: [],
	};
	if (scope.sessionFile === undefined) {
		delete manifest.sessionFile;
	} else {
		manifest.sessionFile = scope.sessionFile;
	}
	manifest.updatedAt = new Date().toISOString();
	manifest.turns.push({
		turn: state.turnCounter,
		artifactDir,
		startedAt: new Date().toISOString(),
	});
	writeSessionManifest(sessionDir, manifest);

	return {
		artifactDir,
		sessionDir,
		turn: state.turnCounter,
		sessionKey: scopeKey,
		pinnedRun: false,
	};
}

export function updateCursorSdkEventDebugSessionManifest(
	sessionDir: string,
	artifactDir: string,
	summary: Record<string, unknown>,
): void {
	const manifest = readSessionManifest(sessionDir);
	if (!manifest) {
		return;
	}
	const turnEntry = manifest.turns.find((entry) => entry.artifactDir === artifactDir);
	if (!turnEntry) {
		return;
	}
	turnEntry.finalizedAt = new Date().toISOString();
	turnEntry.summary = summary;
	manifest.updatedAt = new Date().toISOString();
	writeSessionManifest(sessionDir, manifest);
}

export function resetCursorSdkEventDebugSessionStateForTests(): void {
	sessionDebugStates.clear();
}
