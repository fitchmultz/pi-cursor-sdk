import { resolve } from "node:path";
import { parseArgs } from "@earendil-works/pi-coding-agent";
import type { ExtensionContext, ExtensionHandler, ProjectTrustHandler, SessionInfoChangedEvent, SessionStartEvent, SessionShutdownEvent } from "@earendil-works/pi-coding-agent";
import { processState } from "../shared/cursor-process-state.mjs";
import { truncateCursorDisplayLine } from "./cursor-display-text.js";

interface CursorSessionScopeExtensionApi {
	getSessionName(): string | undefined;
	on(event: "project_trust", handler: ProjectTrustHandler): void;
	on(event: "session_start", handler: ExtensionHandler<SessionStartEvent>): void;
	on(event: "session_info_changed", handler: ExtensionHandler<SessionInfoChangedEvent>): void;
	on(event: "session_shutdown", handler: ExtensionHandler<SessionShutdownEvent>): void;
}

const ANONYMOUS_SESSION_SCOPE_KEY = "__anonymous__";
const EPHEMERAL_SESSION_SCOPE_PREFIX = "__ephemeral__:";
const MAX_CURSOR_SESSION_NAME_LENGTH = 100;

type CursorSessionScopeChangeHandler = (previousScopeKey: string) => Promise<void> | void;

export interface CursorTurnScope {
	readonly cwd: string;
	readonly scopeKey: string;
	/**
	 * Key whose session settings and config this turn reads. Set only when `scopeKey`
	 * is a per-call resource key, as for a receipt-less side call: its own key would
	 * otherwise resolve a fresh default settings record.
	 */
	readonly settingsScopeKey?: string;
	/** Durable identity only; never use it to own live runtime resources. */
	readonly persistentScopeKey?: string;
	readonly sessionFile: string | undefined;
	readonly sessionId: string | undefined;
	readonly sessionName: string | undefined;
	readonly projectTrusted: boolean;
	readonly generation: number;
}

const state = {
	sessionCwd: process.cwd(),
	sessionFile: undefined as string | undefined,
	sessionId: undefined as string | undefined,
	sessionName: undefined as string | undefined,
	projectTrusted: false,
	sessionGeneration: 0,
	runtimeOwner: undefined as number | undefined,
};
type ScopeRecord = typeof state;
const scopes = new Map<object, ScopeRecord>();
const liveScopes = processState("pi-cursor-sdk.live-session-scopes.v1", () => new Set<WeakRef<CursorSessionScopeExtensionApi>>());
const scopeChangeHandlers = new Map<object, CursorSessionScopeChangeHandler>();
const scopeGenerations = new Map<string, number>([[ANONYMOUS_SESSION_SCOPE_KEY, 0]]);
const projectTrustResolutionCwds = new Set<string>();
let nextSessionGeneration = 1;
let nextRuntimeOwner = 1;
let runtimeOwners = new WeakMap<object, number>();

function persistentScopeKeyFor(record: Pick<ScopeRecord, "sessionFile" | "sessionId">): string {
	return record.sessionFile ?? (record.sessionId ? `${EPHEMERAL_SESSION_SCOPE_PREFIX}${record.sessionId}` : ANONYMOUS_SESSION_SCOPE_KEY);
}

function scopeKeyFor(record: ScopeRecord): string {
	const persistent = persistentScopeKeyFor(record);
	return record.runtimeOwner === undefined ? persistent : `${persistent}\0runtime:${record.runtimeOwner}`;
}

export function cursorSessionScopeKeyForManager(manager: Pick<ExtensionContext["sessionManager"], "getSessionFile" | "getSessionId">): string {
	return persistentScopeKeyFor({
		sessionFile: manager.getSessionFile(), sessionId: manager.getSessionId(),
	});
}

export function cursorRuntimeSessionScopeKeyForManager(manager: Pick<ExtensionContext["sessionManager"], "getSessionFile" | "getSessionId">): string {
	const persistent = cursorSessionScopeKeyForManager(manager);
	const owner = runtimeOwners.get(manager);
	return owner === undefined ? persistent : `${persistent}\0runtime:${owner}`;
}

export function getCursorSessionScopeSnapshot(pi?: object): CursorTurnScope {
	if (!pi && scopes.size > 1) throw new Error("Cursor provider ownership requires a session-bound provider closure when multiple extensions are loaded.");
	const record = pi ? scopes.get(pi) : state;
	if (!record) throw new Error("Cursor session binding is no longer active.");
	const scopeKey = scopeKeyFor(record);
	return Object.freeze({
		cwd: record.sessionCwd,
		scopeKey,
		persistentScopeKey: persistentScopeKeyFor(record),
		sessionFile: record.sessionFile,
		sessionId: record.sessionId,
		sessionName: record.sessionName,
		projectTrusted: record.projectTrusted,
		generation: getCursorSessionScopeGeneration(scopeKey),
	});
}

// Pi 1.5.0 AgentSession.dispose() invalidates ExtensionAPI calls; getSessionName then throws the stale-context error below.
export function isCursorExtensionDisposed(pi: Pick<CursorSessionScopeExtensionApi, "getSessionName">): boolean {
	try {
		pi.getSessionName();
		return false;
	} catch (error) {
		return error instanceof Error && error.message.includes("stale after session replacement or reload");
	}
}

/** Drops dead scopes and reports the live ones. Both callers below must agree, so both
 * read this instead of walking `liveScopes` themselves. */
function liveCursorSessions(): object[] {
	const live: object[] = [];
	for (const reference of liveScopes) {
		const pi = reference.deref();
		if (pi && !isCursorExtensionDisposed(pi)) live.push(pi);
		else liveScopes.delete(reference);
	}
	return live;
}

export function countLiveCursorSessions(): number {
	return liveCursorSessions().length;
}

/**
 * True when `pi` is the only live Cursor session scope in this process.
 *
 * Counting live scopes proves a session exists; it does not prove that session is the
 * caller's. A receipt-less side call may only be served when both are true, or it could
 * be served from another session's scope and context.
 */
export function isOnlyLiveCursorSession(pi: object): boolean {
	const live = liveCursorSessions();
	return live.length === 1 && live[0] === pi;
}

export function hasLiveCursorSessions(): boolean {
	return countLiveCursorSessions() > 0;
}

/** Runtime ownership key; persisted identities are captured separately. */
export function getCursorSessionScopeKey(): string {
	return scopeKeyFor(state);
}

export function getCursorSessionScopeGeneration(scopeKey: string = getCursorSessionScopeKey()): number {
	return scopeGenerations.get(scopeKey) ?? 0;
}

export function getCursorSessionProjectTrusted(pi?: object): boolean {
	return pi ? scopes.get(pi)?.projectTrusted === true : state.projectTrusted;
}

function normalizeCursorSessionName(name: string | undefined): string | undefined {
	if (name === undefined) return undefined;
	return truncateCursorDisplayLine(name, MAX_CURSOR_SESSION_NAME_LENGTH) || undefined;
}

function setCursorSessionScope(
	cwd: string,
	sessionFile: string | undefined,
	sessionId?: string,
	projectTrusted = false,
	sessionName?: string,
	runtimeOwner?: number,
): void {
	state.sessionCwd = cwd;
	state.sessionFile = sessionFile;
	state.sessionId = sessionId;
	state.sessionName = normalizeCursorSessionName(sessionName);
	state.projectTrusted = projectTrusted;
	state.sessionGeneration = nextSessionGeneration++;
	state.runtimeOwner = runtimeOwner;
	scopeGenerations.set(scopeKeyFor(state), state.sessionGeneration);
}

function recordProjectTrustResolution(cwd: string): void {
	projectTrustResolutionCwds.add(resolve(cwd));
}

function isCliProjectTrustApproved(args = process.argv.slice(2)): boolean {
	return parseArgs(args).projectTrustOverride === true;
}

function resetCursorSessionScope(): void {
	for (const reference of liveScopes) {
		const pi = reference.deref();
		if (!pi || scopes.has(pi)) liveScopes.delete(reference);
	}
	Object.assign(state, {
		sessionCwd: process.cwd(), sessionFile: undefined, sessionId: undefined,
		sessionName: undefined, projectTrusted: false, sessionGeneration: 0,
		runtimeOwner: undefined,
	});
	nextSessionGeneration = 1;
	scopeGenerations.clear();
	scopeGenerations.set(ANONYMOUS_SESSION_SCOPE_KEY, 0);
	projectTrustResolutionCwds.clear();
	scopes.clear();
	scopeChangeHandlers.clear();
	runtimeOwners = new WeakMap();
	nextRuntimeOwner = 1;
}

export function onCursorSessionScopeKeyChange(pi: object, handler: CursorSessionScopeChangeHandler): void {
	scopeChangeHandlers.set(pi, handler);
}

export function registerCursorSessionScope(pi: CursorSessionScopeExtensionApi): void {
	// A fresh binding has no previous pooled scope to steal from the last-bound mirror.
	const record: ScopeRecord = {
		sessionCwd: process.cwd(), sessionFile: undefined, sessionId: undefined,
		sessionName: undefined, projectTrusted: false, sessionGeneration: 0,
		runtimeOwner: undefined,
	};
	scopes.set(pi, record);
	const liveScope = new WeakRef(pi);
	const trustedCwds = new Set<string>();
	pi.on("project_trust", (event) => {
		trustedCwds.add(resolve(event.cwd));
		return { trusted: "undecided" };
	});
	pi.on("session_start", async (_event, ctx) => {
		const previousScopeKey = scopeKeyFor(record);
		const wasBound = record.sessionGeneration > 0;
		if (!runtimeOwners.has(ctx.sessionManager)) runtimeOwners.set(ctx.sessionManager, nextRuntimeOwner++);
		setCursorSessionScope(
			ctx.cwd,
			ctx.sessionManager.getSessionFile(),
			ctx.sessionManager.getSessionId(),
			ctx.isProjectTrusted()
				&& (trustedCwds.has(resolve(ctx.cwd)) || projectTrustResolutionCwds.has(resolve(ctx.cwd)) || isCliProjectTrustApproved()),
			ctx.sessionManager.getSessionName(),
			runtimeOwners.get(ctx.sessionManager),
		);
		Object.assign(record, state);
		scopes.set(pi, record);
		liveScopes.add(liveScope);
		if (wasBound && previousScopeKey !== scopeKeyFor(record)) {
			await scopeChangeHandlers.get(pi)?.(previousScopeKey);
		}
	});
	pi.on("session_info_changed", (event) => {
		record.sessionName = normalizeCursorSessionName(event.name);
		Object.assign(state, record);
	});
	pi.on("session_shutdown", () => {
		liveScopes.delete(liveScope);
		scopes.delete(pi);
		scopeChangeHandlers.delete(pi);
	});
}

export const __testUtils = {
	ANONYMOUS_SESSION_SCOPE_KEY,
	EPHEMERAL_SESSION_SCOPE_PREFIX,
	set: setCursorSessionScope,
	recordProjectTrustResolution,
	isCliProjectTrustApproved,
	reset: resetCursorSessionScope,
};
