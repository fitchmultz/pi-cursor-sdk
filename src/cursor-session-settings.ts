import type { AgentModeOption } from "@cursor/sdk";
import type {
	ExtensionAPI,
	ExtensionContext,
	SessionShutdownEvent,
	SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { processState } from "../shared/cursor-process-state.mjs";
import type { CursorExplicitSdkConfig, CursorRuntime } from "./cursor-config.js";
import { cursorRuntimeSessionScopeKeyForManager, getCursorSessionProjectTrusted } from "./cursor-session-scope.js";

export type CursorCliModeState =
	| { kind: "unset" }
	| { kind: "valid"; mode: AgentModeOption }
	| { kind: "invalid"; raw: string; message: string };

/** One-shot `--cursor-local-force` of a CLI owner; send initiation consumes it even if the send rejects. */
export type CursorCliLocalForce = "notRequested" | "armed" | "consumed";

/** Fitch Pi can also clear an owned flag in its working-session snapshot. */
type ResetCursorFlag = (name: "cursor-local-force" | "cursor-mode") => void;

/** `globalOnly`: the config write succeeded, then the session branch append failed. */
export type CursorPreferenceSaveOutcome =
	| { kind: "saved" }
	| { kind: "globalOnly"; error: unknown }
	| { kind: "failed"; error: unknown };

/** Writes the command's config preference, if any, before its session branch entry. */
export function saveCursorPreference(writes: {
	config?: (() => void) | undefined;
	branch: () => void;
}): CursorPreferenceSaveOutcome {
	if (writes.config) {
		try {
			writes.config();
		} catch (error) {
			return { kind: "failed", error };
		}
	}
	try {
		writes.branch();
	} catch (error) {
		return writes.config ? { kind: "globalOnly", error } : { kind: "failed", error };
	}
	return { kind: "saved" };
}

interface CursorCliSettings {
	forceFast: boolean;
	forceNoFast: boolean;
	mode: CursorCliModeState;
	invalidModeNoticeScopes: Set<string>;
	config: CursorExplicitSdkConfig;
	cloudEnvNames: string | undefined;
	localForce: CursorCliLocalForce;
}

function createCliSettings(): CursorCliSettings {
	return {
		forceFast: false,
		forceNoFast: false,
		mode: { kind: "unset" },
		invalidModeNoticeScopes: new Set<string>(),
		config: {},
		cloudEnvNames: undefined,
		localForce: "notRequested",
	};
}

function createSettings() {
	return {
		fast: new Map<string, boolean>(),
		// A globalOnly save keeps the user default above this branch's value until a later saved outcome
		// or session start (fresh settings). Tree navigation keeps it; sibling sessions never see it.
		fastGlobalOnly: new Set<string>(),
		mode: undefined as AgentModeOption | undefined,
		runtime: undefined as CursorRuntime | undefined,
		cloudAcknowledged: false,
		http1: undefined as boolean | undefined,
		http1GlobalOnly: false,
		projectTrusted: false,
		manager: undefined as object | undefined,
		resetFlag: undefined as ResetCursorFlag | undefined,
		cli: createCliSettings(),
	};
}
const settings = new Map<string, ReturnType<typeof createSettings>>();
let cliOwners = new WeakMap<object, ReturnType<typeof createCliSettings>>();
// Share one-shot force consumption across module copies, keeping other CLI flags isolated per binding.
type ConsumedCliForceState = { managers: WeakSet<object>; pendingReplacements?: Set<string> };
const consumedCliForce = processState<ConsumedCliForceState>(
	"pi-cursor-sdk.cli-local-force-consumed.v1",
	() => ({ managers: new WeakSet() }),
	(value): value is ConsumedCliForceState =>
		typeof value === "object" &&
		value !== null &&
		"managers" in value &&
		value.managers instanceof WeakSet &&
		(!("pendingReplacements" in value) ||
			value.pendingReplacements === undefined ||
			value.pendingReplacements instanceof Set),
);
const pendingForceReplacements = consumedCliForce.pendingReplacements ?? new Set<string>();
consumedCliForce.pendingReplacements = pendingForceReplacements;
let legacySettings = createSettings();

function forceReplacementKey(
	event: SessionStartEvent | SessionShutdownEvent,
	ctx: ExtensionContext,
): string | undefined {
	if (event.reason !== "new" && event.reason !== "resume" && event.reason !== "fork") {
		return;
	}
	const file = ctx.sessionManager.getSessionFile();
	const [previous, target] =
		event.type === "session_start" ? [event.previousSessionFile, file] : [file, event.targetSessionFile];
	// Require a persisted target session file so pure in-memory replacements cannot collide across runtimes.
	if (target === undefined || target.length === 0) {
		return;
	}
	return JSON.stringify([event.reason, previous ?? null, target]);
}

export function getCursorSessionSettings(scopeKey?: string): ReturnType<typeof createSettings> {
	if (scopeKey === undefined) {
		return legacySettings;
	}
	let value = settings.get(scopeKey);
	if (!value) {
		value = createSettings();
		settings.set(scopeKey, value);
	}
	return value;
}

export function cursorSettingsScopeForContext(
	ctx: Partial<Pick<ExtensionContext, "sessionManager">>,
): string | undefined {
	const manager = ctx.sessionManager;
	return manager ? cursorRuntimeSessionScopeKeyForManager(manager) : undefined;
}

export function registerCursorSessionSettings(
	pi: Pick<ExtensionAPI, "on" | "getFlag"> & { resetFlag?: ResetCursorFlag },
): void {
	let scopeKey: string | undefined;
	let cli = createCliSettings();
	pi.on("session_start", (event, ctx) => {
		if (scopeKey !== undefined && scopeKey.length > 0) {
			settings.delete(scopeKey);
		}
		scopeKey = cursorRuntimeSessionScopeKeyForManager(ctx.sessionManager);
		legacySettings = getCursorSessionSettings(scopeKey);
		// Reload creates a new ExtensionAPI and may re-evaluate this module while retaining the same
		// public manager. A replacement takes over the outgoing manager's consumption instead.
		const replacement = forceReplacementKey(event, ctx);
		if (replacement !== undefined && pendingForceReplacements.delete(replacement)) {
			consumedCliForce.managers.add(ctx.sessionManager);
		}
		cli = cliOwners.get(ctx.sessionManager) ?? cli;
		if (consumedCliForce.managers.has(ctx.sessionManager)) {
			cli.localForce = "consumed";
		}
		cliOwners.set(ctx.sessionManager, cli);
		legacySettings.cli = cli;
		legacySettings.manager = ctx.sessionManager;
		legacySettings.resetFlag = pi.resetFlag?.bind(pi);
		// Embedded hosts may replay their original flags when constructing a replacement binding.
		if (cli.localForce === "consumed" && pi.getFlag("cursor-local-force") === true) {
			legacySettings.resetFlag?.("cursor-local-force");
		}
		legacySettings.projectTrusted = getCursorSessionProjectTrusted(pi);
	});
	pi.on("session_shutdown", (event, ctx) => {
		const replacement = forceReplacementKey(event, ctx);
		if (replacement !== undefined) {
			if (consumedCliForce.managers.has(ctx.sessionManager)) {
				pendingForceReplacements.add(replacement);
			} else {
				// Clear any orphaned handoff from a previous failed replacement on the same transition.
				pendingForceReplacements.delete(replacement);
			}
		}
		if (scopeKey !== undefined && scopeKey.length > 0) {
			settings.delete(scopeKey);
		}
	});
}

export function markCursorCliLocalForceConsumed(scopeKey?: string): void {
	const state = getCursorSessionSettings(scopeKey);
	state.resetFlag?.("cursor-local-force");
	state.cli.localForce = "consumed";
	if (state.manager) {
		consumedCliForce.managers.add(state.manager);
	}
}

export function isCursorCliLocalForceConsumed(scopeKey?: string): boolean {
	const state = getCursorSessionSettings(scopeKey);
	if (state.manager && consumedCliForce.managers.has(state.manager)) {
		state.cli.localForce = "consumed";
		return true;
	}
	return state.cli.localForce === "consumed";
}

export function resetCursorSessionSettingsForTests(): void {
	settings.clear();
	cliOwners = new WeakMap();
	consumedCliForce.managers = new WeakSet();
	pendingForceReplacements.clear();
	legacySettings = createSettings();
}
