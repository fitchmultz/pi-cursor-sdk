import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	classifyCursorConnectError,
	hasCursorSdkStackFrame,
	isCursorSdkConnectionStalledError,
} from "./cursor-provider-errors.js";

interface CursorSdkProcessErrorGuardToken {
	suppressAbortErrors: boolean;
}

interface CursorSdkSessionProcessErrorGuardToken {
	readonly kind: "session";
}

export interface CursorSdkProcessErrorGuard {
	suppressAbortErrors: () => void;
	dispose: () => void;
}

export interface CursorSdkSessionProcessErrorGuard {
	dispose: () => void;
}

type GenericProcessEmit = (this: NodeJS.Process, event: string | symbol, ...args: unknown[]) => boolean;

// Cursor SDK controlled-exec tasks can reject after their originating provider turn
// has ended. The exact closed-writable failure is therefore session-scoped; existing
// ConnectRPC suppression remains scoped to active provider turns.
const activeProviderTurns = new Set<CursorSdkProcessErrorGuardToken>();
const activeSessions = new Set<CursorSdkSessionProcessErrorGuardToken>();
const lifecycleSessionGuards = new Map<object, CursorSdkSessionProcessErrorGuard>();
let originalProcessEmit: typeof process.emit | undefined;
let cursorProcessEmit: GenericProcessEmit | undefined;
let bunUnhandledRejectionListenerInstalled = false;

function hasActiveGuard(): boolean {
	return activeProviderTurns.size > 0 || activeSessions.size > 0;
}

function hasActiveAbortSuppression(): boolean {
	for (const turn of activeProviderTurns) {
		if (turn.suppressAbortErrors) {
			return true;
		}
	}
	return false;
}

function isCursorProvenance(source: string): boolean {
	return source === "cursor-sdk-stack" || source === "cursor-backend-details";
}

function isCursorSdkWriteIterableClosedError(error: unknown): boolean {
	return (
		error instanceof Error &&
		error.name === "WriteIterableClosedError" &&
		error.message === "WritableIterable is closed" &&
		hasCursorSdkStackFrame(error.stack ?? "", "installed-dist")
	);
}

// The Cursor SDK aborts an in-flight controlled-exec turn via its internal
// `AbortController.abort()` (user interrupt or stall-detector cancellation),
// which surfaces as a raw `DOMException [AbortError]` rather than a
// `ConnectError`. `classifyCursorConnectError` returns undefined for it, so it
// otherwise falls through the emit patch and terminates the process. A
// DOMException is not `instanceof Error`, so match structurally on the
// `AbortError` name plus the same `@cursor/sdk/dist` stack provenance the
// WriteIterableClosedError recognizer uses, keeping unrelated AbortErrors fatal.
function isCursorSdkAbortError(error: unknown): boolean {
	if (typeof error !== "object" || error === null || !("name" in error) || !("stack" in error)) {
		return false;
	}
	const { name, stack } = error;
	return name === "AbortError" && typeof stack === "string" && hasCursorSdkStackFrame(stack, "installed-dist");
}

function shouldSuppressProcessError(event: string | symbol, args: readonly unknown[]): boolean {
	if (event !== "uncaughtException" && event !== "unhandledRejection") {
		return false;
	}
	const error = args[0];
	if (isCursorSdkWriteIterableClosedError(error)) {
		return activeSessions.size > 0;
	}
	// SDK stall timers and inter-turn teardown aborts never call suppressAbortErrors();
	// any active provider turn or session is enough — stack provenance already gates SDK-only AbortErrors.
	if (isCursorSdkAbortError(error)) {
		return hasActiveGuard();
	}
	// RetriableError "Connection stalled" / "Connection stalled repeatedly" is not a ConnectError; suppress during active turns only.
	if (isCursorSdkConnectionStalledError(error)) {
		return activeProviderTurns.size > 0;
	}
	const classification = classifyCursorConnectError(error);
	if (!classification) {
		return false;
	}
	if (classification.kind === "abort") {
		return hasActiveAbortSuppression();
	}
	if (activeProviderTurns.size === 0) {
		return false;
	}
	return isCursorProvenance(classification.source);
}

function readProcessEmit(): unknown {
	return Reflect.get(process, "emit");
}

function isProcessEmit(value: unknown): value is typeof process.emit {
	return typeof value === "function";
}

function installProcessEmitPatch(): void {
	const currentEmitUnknown: unknown = readProcessEmit();
	if (cursorProcessEmit) {
		if (currentEmitUnknown === cursorProcessEmit) {
			return;
		}
		if (currentEmitUnknown !== originalProcessEmit) {
			return;
		}
		cursorProcessEmit = undefined;
		originalProcessEmit = undefined;
	}
	if (!isProcessEmit(currentEmitUnknown)) {
		return;
	}
	const forwardEmit: typeof process.emit = currentEmitUnknown;
	originalProcessEmit = forwardEmit;
	cursorProcessEmit = function patchedCursorSdkProcessErrorEmit(
		this: NodeJS.Process,
		event: string | symbol,
		...args: unknown[]
	): boolean {
		if (shouldSuppressProcessError(event, args)) {
			return true;
		}
		const emitted: unknown = Reflect.apply(forwardEmit, this, [event, ...args]);
		return emitted === true;
	};
	Object.defineProperty(process, "emit", {
		value: cursorProcessEmit,
		configurable: true,
		writable: true,
	});
}

function isBunRuntime(): boolean {
	return typeof Object.getOwnPropertyDescriptor(process.versions, "bun")?.value === "string";
}

function handleBunUnhandledRejection(error: unknown): void {
	if (shouldSuppressProcessError("unhandledRejection", [error])) {
		return;
	}
	// Without another rejection listener, retain Bun's default fatal behavior.
	if (process.listenerCount("unhandledRejection") === 1) {
		throw error instanceof Error ? error : new Error(String(error));
	}
}

function installBunUnhandledRejectionListener(): void {
	if (!isBunRuntime() || bunUnhandledRejectionListenerInstalled) {
		return;
	}
	process.prependListener("unhandledRejection", handleBunUnhandledRejection);
	bunUnhandledRejectionListenerInstalled = true;
}

function uninstallBunUnhandledRejectionListenerIfIdle(): void {
	if (hasActiveGuard() || !bunUnhandledRejectionListenerInstalled) {
		return;
	}
	process.off("unhandledRejection", handleBunUnhandledRejection);
	bunUnhandledRejectionListenerInstalled = false;
}

function uninstallProcessHooksIfIdle(): void {
	if (hasActiveGuard()) {
		return;
	}
	uninstallBunUnhandledRejectionListenerIfIdle();
	const currentEmit: unknown = readProcessEmit();
	if (originalProcessEmit === undefined || !cursorProcessEmit || currentEmit !== cursorProcessEmit) {
		return;
	}
	process.emit = originalProcessEmit;
	originalProcessEmit = undefined;
	cursorProcessEmit = undefined;
}

function installProcessHooks(): void {
	installProcessEmitPatch();
	installBunUnhandledRejectionListener();
}

export const __testUtils = {
	activeProviderTurnCount: (): number => activeProviderTurns.size,
	activeSessionCount: (): number => activeSessions.size,
	resetLifecycleSessionGuard(): void {
		for (const guard of lifecycleSessionGuards.values()) {
			guard.dispose();
		}
		lifecycleSessionGuards.clear();
	},
};

export function installCursorSdkProcessErrorGuard(): CursorSdkProcessErrorGuard {
	const token: CursorSdkProcessErrorGuardToken = { suppressAbortErrors: false };
	activeProviderTurns.add(token);
	installProcessHooks();
	let disposed = false;
	return {
		suppressAbortErrors(): void {
			if (disposed) {
				return;
			}
			token.suppressAbortErrors = true;
		},
		dispose(): void {
			if (disposed) {
				return;
			}
			disposed = true;
			activeProviderTurns.delete(token);
			uninstallProcessHooksIfIdle();
		},
	};
}

export function installCursorSdkSessionProcessErrorGuard(): CursorSdkSessionProcessErrorGuard {
	const token: CursorSdkSessionProcessErrorGuardToken = { kind: "session" };
	activeSessions.add(token);
	installProcessHooks();
	let disposed = false;
	return {
		dispose(): void {
			if (disposed) {
				return;
			}
			disposed = true;
			activeSessions.delete(token);
			uninstallProcessHooksIfIdle();
		},
	};
}

export function registerCursorSdkSessionProcessErrorGuard(pi: Pick<ExtensionAPI, "on">): void {
	pi.on("session_start", () => {
		lifecycleSessionGuards.get(pi)?.dispose();
		lifecycleSessionGuards.set(pi, installCursorSdkSessionProcessErrorGuard());
	});
	pi.on("session_shutdown", () => {
		lifecycleSessionGuards.get(pi)?.dispose();
		lifecycleSessionGuards.delete(pi);
	});
}
