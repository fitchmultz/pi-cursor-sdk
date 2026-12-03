import type { Context } from "@earendil-works/pi-ai";
import {
	buildCursorIncrementalPrompt,
	buildCursorPrompt,
	buildCursorSystemInstructionDelta,
	hasCursorSystemPromptChanged,
	shouldBootstrapCursorContext,
	type CursorPrompt,
	type CursorPromptOptions,
} from "./context.js";
import type { SessionCursorAgentSendState } from "./cursor-session-agent.js";

// Legacy incremental send threshold value; disabled by default unless PI_CURSOR_SDK_MAX_INCREMENTAL_SENDS is set.
export const MAX_COMPLETED_INCREMENTAL_SENDS_BEFORE_REBOOTSTRAP = 20;
export const CURSOR_MAX_INCREMENTAL_SENDS_ENV = "PI_CURSOR_SDK_MAX_INCREMENTAL_SENDS";

export function resolveMaxCompletedIncrementalSends(
	env: Record<string, string | undefined> = process.env,
): number | undefined {
	const raw = env[CURSOR_MAX_INCREMENTAL_SENDS_ENV]?.trim();
	if (!raw || !/^[1-9]\d*$/.test(raw)) return undefined;
	const parsed = Number(raw);
	return Number.isSafeInteger(parsed) ? parsed : undefined;
}

/** Each reason fixes its mode and agent reset; only threshold and context divergence replace the agent before bootstrapping. */
export type CursorSessionSendPlan =
	| { mode: "bootstrap"; resetAgent: false; reason: "initial" }
	| { mode: "bootstrap"; resetAgent: true; reason: "incremental_threshold" | "context_divergence" }
	| { mode: "incremental"; resetAgent: false; reason: "incremental"; systemPromptChanged?: boolean };

export function planCursorSessionSend(
	sendState: SessionCursorAgentSendState,
	context: Context,
	nativeSourceRoles?: readonly string[],
	maxIncrementalSends: number | undefined = resolveMaxCompletedIncrementalSends(),
): CursorSessionSendPlan {
	if (!sendState.bootstrapped) {
		return { mode: "bootstrap", resetAgent: false, reason: "initial" };
	}
	if (maxIncrementalSends !== undefined && sendState.incrementalSendCount >= maxIncrementalSends) {
		return { mode: "bootstrap", resetAgent: true, reason: "incremental_threshold" };
	}
	if (shouldBootstrapCursorContext(sendState, context, nativeSourceRoles)) {
		return { mode: "bootstrap", resetAgent: true, reason: "context_divergence" };
	}
	const systemPromptChanged = hasCursorSystemPromptChanged(sendState.contextFingerprint, context);
	return systemPromptChanged
		? { mode: "incremental", resetAgent: false, reason: "incremental", systemPromptChanged: true }
		: { mode: "incremental", resetAgent: false, reason: "incremental" };
}

export function buildCursorSessionSendPrompt(
	context: Context,
	options: CursorPromptOptions,
	plan: CursorSessionSendPlan,
): CursorPrompt {
	if (plan.mode === "bootstrap") {
		return buildCursorPrompt(context, options);
	}
	if (plan.systemPromptChanged && !options.systemInstructionDelta) {
		const systemInstructionDelta = buildCursorSystemInstructionDelta(
			context,
			options.previousContextFingerprint ?? "",
			options.previousSystemPrompt,
		);
		return buildCursorIncrementalPrompt(context, { ...options, systemInstructionDelta });
	}
	return buildCursorIncrementalPrompt(context, options);
}
