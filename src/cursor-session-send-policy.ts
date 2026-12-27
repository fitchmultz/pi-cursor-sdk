import type { Context } from "@earendil-works/pi-ai";
import type { CursorBackgroundFollowUp } from "./cursor-live-run-steering.js";
import { getCursorConversationMessages, resolveCursorPiContext } from "./cursor-pi-context.js";
import {
	buildCursorBackgroundPrompt,
	buildCursorIncrementalPrompt,
	buildCursorPrompt,
	shouldBootstrapCursorContext,
	type CursorPrompt,
	type CursorHistoryContext,
	type CursorPromptOptions,
} from "./context.js";
import type { SessionCursorAgentSendState } from "./cursor-session-agent.js";

// Long-lived SDK session agents can drift tool-call behavior; recreate the agent after this many successful incremental sends.
export const MAX_COMPLETED_INCREMENTAL_SENDS_BEFORE_REBOOTSTRAP = 20;

/** Each reason fixes its mode and agent reset; only threshold and context divergence replace the agent before bootstrapping. */
export type CursorSessionSendPlan =
	| { mode: "bootstrap"; resetAgent: false; reason: "initial" | "process_resume" }
	| { mode: "bootstrap"; resetAgent: true; reason: "incremental_threshold" | "context_divergence" }
	| { mode: "incremental"; resetAgent: false; reason: "incremental" };

export function planCursorSessionSend(
	sendState: SessionCursorAgentSendState,
	context: CursorHistoryContext,
	nativeSourceRoles?: readonly string[],
	pendingBackground?: ReadonlySet<number>,
): CursorSessionSendPlan {
	if (!sendState.bootstrapped) {
		return { mode: "bootstrap", resetAgent: false, reason: "initial" };
	}
	if (sendState.incrementalSendCount >= MAX_COMPLETED_INCREMENTAL_SENDS_BEFORE_REBOOTSTRAP) {
		return { mode: "bootstrap", resetAgent: true, reason: "incremental_threshold" };
	}
	if (shouldBootstrapCursorContext(sendState, context, nativeSourceRoles, pendingBackground)) {
		return { mode: "bootstrap", resetAgent: true, reason: "context_divergence" };
	}
	return { mode: "incremental", resetAgent: false, reason: "incremental" };
}

export function buildCursorSessionSendPrompt(
	context: Context,
	options: CursorPromptOptions,
	plan: CursorSessionSendPlan,
	followUp?: CursorBackgroundFollowUp,
): CursorPrompt {
	const build = plan.mode === "bootstrap" ? buildCursorPrompt : buildCursorIncrementalPrompt;
	const first = followUp?.messages[0];
	if (!followUp || !first) {
		return build(context, options);
	}
	// Only the notices are new. A replacement agent also needs the history,
	// without the same notices appearing twice in its bootstrap.
	const background = buildCursorBackgroundPrompt(followUp.messages);
	const messages = plan.mode === "bootstrap" ? getCursorConversationMessages(context) : [];
	const roles = messages.map((message, index) => options.nativeSourceRoles?.[index] ?? message.role);
	const keep = (_: unknown, index: number) => !followUp.persistedIndexes.has(index);
	const imageTokenReserve = background.images.length * (options.imageTokenEstimate ?? 0);
	const maxInputTokens =
		options.maxInputTokens === undefined ? undefined : Math.max(1, options.maxInputTokens - imageTokenReserve);
	const prompt = build(
		{
			...resolveCursorPiContext(context),
			messages: [...messages.filter(keep), { role: "user", content: background.text, timestamp: first.timestamp }],
		},
		{
			...options,
			...(maxInputTokens === undefined ? {} : { maxInputTokens }),
			nativeSourceRoles: [...roles.filter(keep), "custom"],
		},
	);
	return { text: prompt.text, images: background.images };
}
