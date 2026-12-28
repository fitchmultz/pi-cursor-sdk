import { normalizeCursorToolName } from "./cursor-tool-presentation-registry.js";
import { getToolArgs, getToolName } from "./cursor-transcript-utils.js";

export type CursorToolDisplaySource = "started" | "fallback" | "transcript";

export interface ToolCompletionDedupeInput {
	identity?: string | undefined;
	source?: CursorToolDisplaySource | undefined;
	fingerprint: string;
}

export type ToolCompletionFingerprintReason =
	| "fallback-fingerprint-already-completed"
	| "fingerprint-already-completed";

export class CursorToolCompletionLedger {
	// Per call ID, a pending native start, a pending bridge start and a completed identity are independent facts.
	// Starts are recorded as delivered and classified per payload, so a call ID may hold any combination (a repeated
	// start classified differently, a start after completion); none is rejected. startedToolCalls insertion order
	// drives fingerprint matching and incomplete-tool discard.
	private readonly startedToolCalls = new Map<string, unknown>();
	private readonly startedToolModelCallIds = new Map<string, string>();
	private readonly bridgeStartedToolCallIds = new Set<string>();
	private readonly completedToolIdentities = new Set<string>();
	// Fingerprints of shown completions, kept apart from identities because steps, ID-less deltas and transcript
	// records may share no call identity with the live completion. For a new identity, a "started" completion
	// checks only fallback fingerprints; matching another started completion's fingerprint does not suppress it.
	private readonly completedStartedToolFingerprints = new Set<string>();
	private readonly completedFallbackToolFingerprints = new Set<string>();

	getStartedToolCall(callId: string): unknown {
		return this.startedToolCalls.get(callId);
	}

	hasStartedToolCall(callId: string): boolean {
		return this.startedToolCalls.has(callId);
	}

	registerStartedToolCall(callId: string, toolCall: unknown, modelCallId?: string): void {
		this.startedToolCalls.set(callId, toolCall);
		if (typeof modelCallId === "string" && modelCallId.length > 0) {
			this.startedToolModelCallIds.set(callId, modelCallId);
		}
	}

	hasPendingStartedToolForModelCall(modelCallId: string): boolean {
		for (const [callId, startedModelCallId] of this.startedToolModelCallIds) {
			if (startedModelCallId === modelCallId && !this.completedToolIdentities.has(getCursorToolCallIdentity(callId))) {
				return true;
			}
		}
		return false;
	}

	clearStartedModelCall(modelCallId?: string): void {
		if (modelCallId === undefined) {
			this.startedToolModelCallIds.clear();
			return;
		}
		for (const [callId, startedModelCallId] of this.startedToolModelCallIds) {
			if (startedModelCallId === modelCallId) {
				this.startedToolModelCallIds.delete(callId);
			}
		}
	}

	markBridgeStarted(callId: string): void {
		this.bridgeStartedToolCallIds.add(callId);
	}

	takeBridgeStartedCallId(callId: string): string | undefined {
		if (!this.bridgeStartedToolCallIds.has(callId)) {
			return undefined;
		}
		this.bridgeStartedToolCallIds.delete(callId);
		return callId;
	}

	clearStartedToolCall(callId: string): void {
		this.startedToolCalls.delete(callId);
		this.startedToolModelCallIds.delete(callId);
		this.bridgeStartedToolCallIds.delete(callId);
	}

	removeStartedToolCallForStep(toolCall: unknown, stepId: unknown): string | undefined {
		if (typeof stepId === "string" && this.startedToolCalls.has(stepId)) {
			this.clearStartedToolCall(stepId);
			return stepId;
		}
		const fingerprint = getStartedToolCallFingerprint(toolCall);
		const matches = [...this.startedToolCalls].filter(
			([, started]) => getStartedToolCallFingerprint(started) === fingerprint,
		);
		// Identical concurrent shells cannot be joined safely without a matching ID.
		if (normalizeCursorToolName(getToolName(toolCall)) === "shell" && matches.length !== 1) {
			return undefined;
		}
		const callId = matches[0]?.[0];
		if (callId !== undefined) {
			this.clearStartedToolCall(callId);
		}
		return callId;
	}

	recordCompletedIdentity(identity: string): void {
		this.completedToolIdentities.add(identity);
	}

	hasCompletedIdentity(identity: string): boolean {
		return this.completedToolIdentities.has(identity);
	}

	duplicateFingerprintReason(
		input: Omit<ToolCompletionDedupeInput, "identity">,
	): ToolCompletionFingerprintReason | undefined {
		if (input.source === "started") {
			if (this.completedFallbackToolFingerprints.has(input.fingerprint)) {
				return "fallback-fingerprint-already-completed";
			}
			return undefined;
		}
		if (
			this.completedStartedToolFingerprints.has(input.fingerprint) ||
			this.completedFallbackToolFingerprints.has(input.fingerprint)
		) {
			return "fingerprint-already-completed";
		}
		return undefined;
	}

	recordCompletedTool(input: ToolCompletionDedupeInput): void {
		if (input.identity !== undefined && input.identity.length > 0) {
			this.completedToolIdentities.add(input.identity);
		}
		if (input.source === "started") {
			this.completedStartedToolFingerprints.add(input.fingerprint);
		} else {
			this.completedFallbackToolFingerprints.add(input.fingerprint);
		}
	}

	/** Exposed for incomplete-tool discard iteration. */
	startedToolCallEntries(): IterableIterator<[string, unknown]> {
		return this.startedToolCalls.entries();
	}

	clearStartedToolCalls(): void {
		this.startedToolCalls.clear();
		this.startedToolModelCallIds.clear();
		this.bridgeStartedToolCallIds.clear();
	}
}

export function getCursorToolCallIdentity(callId: string): string {
	return `cursor-tool:${callId}`;
}

export function getToolFingerprint(value: unknown): string {
	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
}

export function getStartedToolCallFingerprint(toolCall: unknown): string {
	return getToolFingerprint({ toolName: getToolName(toolCall), args: getToolArgs(toolCall) });
}
