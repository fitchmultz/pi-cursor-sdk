import {
	CURSOR_PI_TOOL_BRIDGE_DIAGNOSTIC_PREFIX,
	type CursorPiToolBridgeDiagnosticEvent,
	serializeCursorPiToolBridgeDiagnostic,
} from "./cursor-pi-tool-bridge-diagnostics.js";
import { bridgeToolExecutionAbortTracker } from "./cursor-pi-tool-bridge-abort.js";
import { isCursorPiBridgeToolCallId } from "./cursor-pi-tool-bridge-constants.js";
import { CursorPiToolBridgeRegistry } from "./cursor-pi-tool-bridge-server.js";
import type {
	CursorPiToolBridge,
	CursorPiToolBridgeExtensionApi,
	CursorPiToolBridgeSnapshotApi,
} from "./cursor-pi-tool-bridge-types.js";

export type {
	CursorPiBridgeToolDefinition,
	CursorPiBridgeToolRequest,
	CursorPiMcpInputSchema,
	CursorPiToolBridge,
	CursorPiToolBridgeExtensionApi,
	CursorPiToolBridgeRun,
	CursorPiToolBridgeRunOptions,
	CursorPiToolBridgeSnapshot,
	CursorPiToolBridgeSnapshotApi,
	CursorPiToolBridgeSnapshotOptions,
	CursorPiToolRequestHandler,
} from "./cursor-pi-tool-bridge-types.js";
export type { CursorPiToolBridgeDiagnosticEvent } from "./cursor-pi-tool-bridge-diagnostics.js";
export { resolveCursorPiToolBridgeDebugEnabled } from "./cursor-pi-tool-bridge-diagnostics.js";
export {
	resolveCursorPiToolBridgeBuiltinsEnabled,
	resolveCursorPiToolBridgeCallTimeoutMs,
	resolveCursorPiToolBridgeEnabled,
} from "./cursor-pi-tool-bridge-env.js";
export {
	buildCursorPiToolBridgeSnapshot,
	buildCursorPiToolBridgeSurfaceSignature,
} from "./cursor-pi-tool-bridge-snapshot.js";

const bridges = new Map<object, CursorPiToolBridgeRegistry>();
const activeCallsByPi = new Map<object, Set<string>>();
let registeredCursorPiToolBridge: CursorPiToolBridgeRegistry | undefined;

export function registerCursorPiToolBridge(pi: CursorPiToolBridgeExtensionApi): CursorPiToolBridge {
	const previous = bridges.get(pi);
	if (previous) {
		const reason = "Cursor pi tool bridge extension reloaded";
		for (const id of activeCallsByPi.get(pi) ?? []) {
			bridgeToolExecutionAbortTracker.abort(id, reason);
		}
		previous.disposeAll(reason).catch(() => {
			// A retired registry cannot prevent the replacement extension from registering.
		});
	}
	const bridge = new CursorPiToolBridgeRegistry(pi);
	registeredCursorPiToolBridge = bridge;
	bridges.set(pi, bridge);
	const activeCalls = new Set<string>();
	activeCallsByPi.set(pi, activeCalls);
	pi.on("tool_call", (event, ctx) => {
		if (bridges.get(pi) !== bridge) {
			return;
		}
		if (!bridge.hasPendingPiToolCallId(event.toolCallId)) {
			return isCursorPiBridgeToolCallId(event.toolCallId)
				? { block: true, reason: "Cursor pi bridge tool call is no longer pending" }
				: undefined;
		}
		activeCalls.add(event.toolCallId);
		const trackingStarted = bridgeToolExecutionAbortTracker.track(event.toolCallId, {
			signal: ctx.signal,
			abort: () => ctx.abort(),
			cancelPending: (reason) => {
				bridge.cancelPendingPiToolCallId(event.toolCallId, reason);
			},
		});
		if (trackingStarted) {
			return;
		}
		return { block: true, reason: "Cursor pi bridge tool execution was aborted before it started" };
	});
	pi.on("tool_result", (event) => {
		if (activeCalls.delete(event.toolCallId)) {
			bridgeToolExecutionAbortTracker.finish(event.toolCallId);
		}
	});
	pi.on("session_shutdown", async (event) => {
		if (bridges.get(pi) !== bridge) {
			return;
		}
		const reason = `Cursor pi tool bridge session shutdown: ${event.reason}`;
		for (const id of activeCalls) {
			bridgeToolExecutionAbortTracker.abort(id, reason);
		}
		activeCalls.clear();
		bridges.delete(pi);
		activeCallsByPi.delete(pi);
		if (registeredCursorPiToolBridge === bridge) {
			registeredCursorPiToolBridge = [...bridges.values()].at(-1);
		}
		await bridge.disposeAll(reason);
	});
	return bridge;
}

export function getRegisteredCursorPiToolBridge(pi?: object): CursorPiToolBridge | undefined {
	return pi ? bridges.get(pi) : registeredCursorPiToolBridge;
}

export const __testUtils = {
	CURSOR_PI_TOOL_BRIDGE_DIAGNOSTIC_PREFIX,
	createRegistry(
		pi: CursorPiToolBridgeSnapshotApi,
		env: Record<string, string | undefined> = process.env,
	): CursorPiToolBridgeRegistry {
		return new CursorPiToolBridgeRegistry(pi, env);
	},
	getRegisteredBridgeForTests(): CursorPiToolBridgeRegistry | undefined {
		return registeredCursorPiToolBridge;
	},
	serializeDiagnosticForTests(event: CursorPiToolBridgeDiagnosticEvent): Record<string, unknown> {
		return serializeCursorPiToolBridgeDiagnostic(event);
	},
	getActiveBridgeToolExecutionAbortCount(): number {
		return bridgeToolExecutionAbortTracker.getActiveCount();
	},
	emitBridgeToolExecutionProcessAbortSignalForTests(signal: NodeJS.Signals): void {
		bridgeToolExecutionAbortTracker.emitProcessAbortSignalForTests(signal);
	},
	resetRegisteredBridgeForTests(): Promise<Array<void>> {
		bridgeToolExecutionAbortTracker.abortAll("Cursor pi tool bridge test reset");
		const registered = [...bridges.values()];
		bridges.clear();
		activeCallsByPi.clear();
		registeredCursorPiToolBridge = undefined;
		return Promise.all(registered.map((bridge) => bridge.disposeAll("Cursor pi tool bridge test reset")));
	},
};
