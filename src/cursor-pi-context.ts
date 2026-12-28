import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
	getCurrentSystemPrompt,
	getCurrentTools,
	normalizeContext,
	type Context,
	type SystemMessage,
	type Tool,
} from "@earendil-works/pi-ai";

export function isCursorSystemMessage(message: { role: string }): boolean {
	return message.role === "system";
}

export function isNonImageMediaType(type: unknown): boolean {
	return type === "audio" || type === "video" || type === "document";
}

/** Conversation-only view for Cursor text/history and trailing tool-result scans. */
export function getCursorConversationMessages<T extends AgentMessage>(context: { messages: readonly T[] }): T[] {
	return context.messages.filter((message) => !isCursorSystemMessage(message));
}

export function resolveCursorPiContext(context: Omit<Context, "messages"> & { messages: readonly AgentMessage[] }): {
	systemPrompt: string;
	tools?: Tool[];
} {
	const systemMessages = context.messages.filter((message): message is SystemMessage => message.role === "system");
	const messages = normalizeContext({ ...context, messages: systemMessages }).messages;
	const shorthandWithoutTools =
		("systemPrompt" in context || "tools" in context) && context.tools === undefined && systemMessages.length === 0;
	return {
		systemPrompt: getCurrentSystemPrompt(messages),
		...(shorthandWithoutTools ? {} : { tools: getCurrentTools(messages) }),
	};
}
