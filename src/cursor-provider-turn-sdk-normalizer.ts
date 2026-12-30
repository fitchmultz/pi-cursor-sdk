import { asRecord } from "./cursor-record-utils.js";
import type { CursorPiToolBridgeRun } from "./cursor-pi-tool-bridge.js";
import {
	mergeShellOutputDeltasIntoCursorToolCall,
	type CursorShellOutputTracker,
} from "./cursor-provider-turn-shell-output.js";
import { getCursorToolCallIdentity, type CursorToolCompletionLedger } from "./cursor-provider-turn-tool-ledger.js";

export type CursorToolCompletionSource = "delta" | "step";

function mergeCursorToolCalls(startedToolCall: unknown, completedToolCall: unknown): unknown {
	const started = asRecord(startedToolCall);
	const completed = asRecord(completedToolCall);
	if (!started) {
		return completedToolCall;
	}
	if (!completed) {
		return startedToolCall;
	}
	return {
		...started,
		...completed,
		name: completed["name"] ?? started["name"],
		type: completed["type"] ?? started["type"],
		args: completed["args"] ?? started["args"],
		input: completed["input"] ?? started["input"],
		result: completed["result"] ?? started["result"],
	};
}

export type ToolCompletionResolution =
	| { action: "ignore-bridge"; identity?: string | undefined }
	| {
			action: "handle";
			toolCall: unknown;
			identity?: string | undefined;
			source?: "started" | "fallback" | undefined;
			matchedStartedCallId?: string | undefined;
	  };

export interface ResolveCursorToolCompletionOptions {
	source: CursorToolCompletionSource;
	callId: unknown;
	toolCall: unknown;
	startedToolCall?: unknown;
	liveRun?: { readonly bridgeRun?: Pick<CursorPiToolBridgeRun, "isBridgeMcpToolCall"> | undefined } | undefined;
	ledger: CursorToolCompletionLedger;
	shellOutput: CursorShellOutputTracker;
	onClearStartedCallId?: (callId: string) => void;
}

function takeShellDeltasForDeltaCompletion(
	shellOutput: CursorShellOutputTracker,
	matchedStartedCallId: string | undefined,
	callId: unknown,
): ReturnType<CursorShellOutputTracker["takeDeltasForCall"]> {
	if (matchedStartedCallId !== undefined && matchedStartedCallId.length > 0) {
		return shellOutput.takeDeltasForCall(matchedStartedCallId);
	}
	if (typeof callId === "string") {
		return shellOutput.takeDeltasForCall(callId);
	}
	return undefined;
}

function resolveDeltaToolCompletion(options: ResolveCursorToolCompletionOptions): {
	toolCall: unknown;
	identity: string | undefined;
	source: "started" | "fallback";
	matchedStartedCallId: string | undefined;
} {
	const callId = options.callId;
	const identity = typeof callId === "string" ? getCursorToolCallIdentity(callId) : undefined;
	let matchedStartedCallId: string | undefined;
	let resolvedToolCall = mergeCursorToolCalls(options.startedToolCall, options.toolCall);
	if (typeof callId === "string" && options.ledger.hasStartedToolCall(callId)) {
		options.onClearStartedCallId?.(callId);
		options.ledger.clearStartedToolCall(callId);
	} else {
		matchedStartedCallId = options.ledger.removeStartedToolCallForStep(options.toolCall, callId);
		if (matchedStartedCallId !== undefined && matchedStartedCallId.length > 0) {
			options.onClearStartedCallId?.(matchedStartedCallId);
		}
	}
	resolvedToolCall = mergeShellOutputDeltasIntoCursorToolCall(
		resolvedToolCall,
		takeShellDeltasForDeltaCompletion(options.shellOutput, matchedStartedCallId, callId),
	);
	const hasStarted =
		(identity !== undefined && identity.length > 0) ||
		(matchedStartedCallId !== undefined && matchedStartedCallId.length > 0);
	return {
		toolCall: resolvedToolCall,
		identity,
		source: hasStarted ? "started" : "fallback",
		matchedStartedCallId,
	};
}

function resolveStepToolCompletion(options: ResolveCursorToolCompletionOptions): {
	toolCall: unknown;
	identity: string | undefined;
	matchedStartedCallId: string | undefined;
} {
	const matchedStartedCallId = options.ledger.removeStartedToolCallForStep(options.toolCall, options.callId);
	if (matchedStartedCallId !== undefined && matchedStartedCallId.length > 0) {
		options.onClearStartedCallId?.(matchedStartedCallId);
	}
	const resolvedToolCall = mergeShellOutputDeltasIntoCursorToolCall(
		options.toolCall,
		matchedStartedCallId !== undefined && matchedStartedCallId.length > 0
			? options.shellOutput.takeDeltasForCall(matchedStartedCallId)
			: undefined,
	);
	const identityId = typeof options.callId === "string" ? options.callId : matchedStartedCallId;
	const identity =
		identityId !== undefined && identityId.length > 0 ? getCursorToolCallIdentity(identityId) : undefined;
	return { toolCall: resolvedToolCall, identity, matchedStartedCallId };
}

function finalizeBridgeOrHandle(
	options: ResolveCursorToolCompletionOptions,
	resolved: { toolCall: unknown; identity: string | undefined; matchedStartedCallId: string | undefined },
	bridgeIdentity: string | undefined,
): ToolCompletionResolution | undefined {
	if (options.liveRun?.bridgeRun?.isBridgeMcpToolCall(resolved.toolCall) !== true) {
		return undefined;
	}
	if (bridgeIdentity !== undefined && bridgeIdentity.length > 0) {
		options.ledger.recordCompletedIdentity(bridgeIdentity);
	}
	return { action: "ignore-bridge", identity: bridgeIdentity };
}

export function resolveCursorToolCompletion(options: ResolveCursorToolCompletionOptions): ToolCompletionResolution {
	// Missing IDs are looked up as "" and an empty ID is falsy below, so a "" bridge start never short-circuits.
	const bridgeStartedCallId = options.ledger.takeBridgeStartedCallId(
		typeof options.callId === "string" ? options.callId : "",
	);
	if (bridgeStartedCallId !== undefined && bridgeStartedCallId.length > 0) {
		const bridgeIdentity = getCursorToolCallIdentity(bridgeStartedCallId);
		options.ledger.recordCompletedIdentity(bridgeIdentity);
		return { action: "ignore-bridge", identity: bridgeIdentity };
	}

	if (options.source === "delta") {
		const resolved = resolveDeltaToolCompletion(options);
		return (
			finalizeBridgeOrHandle(options, resolved, resolved.identity) ?? {
				action: "handle",
				toolCall: resolved.toolCall,
				identity: resolved.identity,
				source: resolved.source,
				matchedStartedCallId: resolved.matchedStartedCallId,
			}
		);
	}

	const resolved = resolveStepToolCompletion(options);
	const bridgeIdentity =
		resolved.matchedStartedCallId !== undefined && resolved.matchedStartedCallId.length > 0
			? getCursorToolCallIdentity(resolved.matchedStartedCallId)
			: resolved.identity;
	return (
		finalizeBridgeOrHandle(options, resolved, bridgeIdentity) ?? {
			action: "handle",
			toolCall: resolved.toolCall,
			identity: resolved.identity,
			matchedStartedCallId: resolved.matchedStartedCallId,
		}
	);
}
