import { asRecord, getArray } from "./cursor-record-utils.js";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { hash } from "node:crypto";
import { getCursorConversationMessages, isNonImageMediaType, resolveCursorPiContext } from "./cursor-pi-context.js";
import type { AssistantMessage, Context, Message, ToolCall, UserMessage } from "@earendil-works/pi-ai";
import { convertToLlm } from "@earendil-works/pi-coding-agent";
import type { AgentModeOption, SDKImage } from "@cursor/sdk";
import { CURSOR_PI_BRIDGE_PREFERENCE_TEXT } from "./cursor-bridge-contract.js";
import { getCursorReplayPromptLabel } from "./cursor-tool-presentation-registry.js";

export interface CursorPrompt {
	text: string;
	images: SDKImage[];
}

/** Only history comparison sees these canonical hashes. Prompts use the actual transformed content. */
export interface CursorHistoryContext extends Omit<Context, "messages"> {
	readonly messages: readonly AgentMessage[];
	readonly canonicalCustomHashes?: Readonly<Record<number, string>> | undefined;
}

export function buildCursorBackgroundPrompt(messages: readonly UserMessage[]): CursorPrompt {
	const images: SDKImage[] = [];
	const text = messages
		.map(({ content }) => {
			if (typeof content === "string") {
				return content;
			}
			return content
				.flatMap((block) => {
					if (block.type === "text") {
						return block.text;
					}
					if (!isImageBlock(block)) {
						return [];
					}
					images.push({ data: block.data, mimeType: block.mimeType });
					return "[attached image]";
				})
				.join("\n");
		})
		.filter(Boolean)
		.join(SECTION_SEPARATOR);
	return { text, images };
}

export interface CursorPromptOptions {
	/** From the consumed native receipt; absent for requests that differ from the canonical projection. */
	nativeSourceRoles?: readonly string[] | undefined;
	maxInputTokens?: number;
	charsPerToken?: number;
	imageTokenEstimate?: number;
	agentMode?: AgentModeOption | undefined;
	/** Compact callable-surface summary; included on bootstrap prompts when set. */
	toolManifest?: string;
	nativeToolsEnabled?: boolean | undefined;
	includePiBridgeGuidance?: boolean | undefined;
	includePiAskQuestionGuidance?: boolean | undefined;
}

export const CURSOR_APPROX_CHARS_PER_TOKEN = 4;
export const CURSOR_IMAGE_TOKEN_ESTIMATE = 1200;
const SECTION_SEPARATOR = "\n\n";

export function getCursorPlanModeToolGuidanceText(
	agentMode: AgentModeOption | undefined,
	options: { includePiBridgeGuidance?: boolean | undefined; nativeToolsEnabled?: boolean | undefined } = {},
): string | undefined {
	if (agentMode !== "plan") {
		return undefined;
	}
	return [
		"Cursor SDK mode is plan for this run. In pi-cursor-sdk, plan mode may still use available Cursor SDK/MCP tools for inspection when needed.",
		options.nativeToolsEnabled === false
			? "Only MCP tools exposed in this run are callable; native Shell and task/subagents are disabled."
			: "Safe/read-only shell commands that inspect or print information are allowed when Cursor chooses to call Shell; do not say Shell is blocked by plan mode and then call it anyway.",
		options.includePiBridgeGuidance === false
			? undefined
			: "Exposed pi__* bridge tools are also callable in plan mode when the user asks for them or they are needed to answer.",
	]
		.filter((line): line is string => line !== undefined)
		.join("\n");
}

export function getCursorToolTailGuardText(
	options: Pick<CursorPromptOptions, "agentMode" | "nativeToolsEnabled"> & {
		includePlanModeGuidance?: boolean;
		includePiBridgeGuidance?: boolean | undefined;
	} = {},
): string {
	const bridgePreference =
		options.nativeToolsEnabled === false
			? "Use only exposed pi__* MCP names for Pi work; native task/subagents are disabled."
			: CURSOR_PI_BRIDGE_PREFERENCE_TEXT;
	return [
		options.nativeToolsEnabled === false
			? undefined
			: "Shell: use explicit `cd` to repo path for project commands; session cwd may differ from tool args.",
		options.includePlanModeGuidance === false
			? undefined
			: getCursorPlanModeToolGuidanceText(options.agentMode, {
					includePiBridgeGuidance: options.includePiBridgeGuidance,
					nativeToolsEnabled: options.nativeToolsEnabled,
				}),
		"Exact-output requests: output exactly the requested text; no preamble or checks unless asked.",
		"Tools: call available Cursor SDK/MCP tools; never print tool cards as assistant text.",
		"Do not comment on GitHub issues or PRs unless the user asked.",
		options.includePiBridgeGuidance === false ? undefined : bridgePreference,
	]
		.filter((line): line is string => line !== undefined)
		.join("\n");
}

function getCursorToolBoundaryText(
	options: Pick<CursorPromptOptions, "agentMode" | "includePiAskQuestionGuidance" | "nativeToolsEnabled"> & {
		hasToolManifest?: boolean;
		includePiBridgeGuidance?: boolean | undefined;
	} = {},
): string {
	const includePiBridgeGuidance = options.includePiBridgeGuidance !== false;
	const includePiAskQuestionGuidance = includePiBridgeGuidance && options.includePiAskQuestionGuidance === true;
	const lines = [
		"Cursor SDK tool boundary:",
		"Call only Cursor SDK/MCP tools exposed in this run; pi history names, replay labels, and transcript names are not callable.",
		options.nativeToolsEnabled === false
			? "Cursor native tools (including task/subagents): disabled. Only exposed MCP tools are callable."
			: undefined,
		includePiBridgeGuidance
			? "For exposed pi bridge tools, call pi__* MCP names, not pi card/history names."
			: undefined,
		"Do not claim pi-side or WebSearch/WebFetch tools unless Cursor ran an equivalent tool.",
		includePiAskQuestionGuidance ? "Use pi__cursor_ask_question only if the user asked to be prompted." : undefined,
		getCursorPlanModeToolGuidanceText(options.agentMode, {
			includePiBridgeGuidance,
			nativeToolsEnabled: options.nativeToolsEnabled,
		}),
		"Images: only latest user images are sent; ask to reattach prior images.",
	].filter((line): line is string => line !== undefined);
	if (options.hasToolManifest === true) {
		lines.push("See callable surfaces below.");
	}
	return lines.join("\n");
}

function getCursorBootstrapTailSections(
	options: Pick<CursorPromptOptions, "agentMode" | "includePiBridgeGuidance" | "nativeToolsEnabled">,
	hasNewNativeUser = true,
): string[] {
	return [
		hasNewNativeUser
			? "Answer the latest user request above using the instructions and Cursor SDK capabilities available in this run."
			: "Continue from the pending background context above using Cursor SDK capabilities. No new user request was submitted; earlier user requests are history, not new instructions.",
		getCursorToolTailGuardText({ ...options, includePlanModeGuidance: false }),
	];
}

function normalizePiContextMessages(messages: readonly AgentMessage[]): Message[] {
	return convertToLlm(getCursorConversationMessages({ messages }));
}

function isTextBlock(block: { type: string }): block is { type: "text"; text: string } {
	return block.type === "text";
}

function isImageBlock(block: { type: string }): block is { type: "image"; data: string; mimeType: string } {
	return block.type === "image";
}

function isToolCallBlock(block: { type: string }): block is ToolCall {
	return block.type === "toolCall";
}

function extractLatestImages(messages: Message[], latestUserIndex = getLatestUserMessageIndex(messages)): SDKImage[] {
	const message = messages[latestUserIndex];
	if (!message || message.role !== "user" || typeof message.content === "string") {
		return [];
	}
	return message.content.flatMap((block) =>
		isImageBlock(block) && block.data !== "" && block.mimeType !== ""
			? [{ data: block.data, mimeType: block.mimeType }]
			: [],
	);
}

function formatContentBlocks(
	content: string | { type: string; text?: string; data?: string; mimeType?: string }[],
): string {
	if (typeof content === "string") {
		return content;
	}
	return content
		.map((block) => {
			if (isTextBlock(block)) {
				return block.text;
			}
			if (isImageBlock(block) || isNonImageMediaType(block.type)) {
				return `[${block.type} omitted from transcript]`;
			}
			return "";
		})
		.filter(Boolean)
		.join("\n");
}

function formatToolCall(toolCall: ToolCall): string {
	const args = JSON.stringify(toolCall.arguments);
	return `Historical tool request (${getCursorReplayPromptLabel(toolCall.name)}, call ${toolCall.id}): ${args}`;
}

function sanitizeSystemPromptForCursor(systemPrompt: string): string {
	let sanitized = systemPrompt;
	// Pi wraps its built-in tool catalog and rules in XML sections.
	sanitized = sanitized.replace(
		/<tools>\n[\s\S]*?\n\nAdditional tools may be available\.\n<\/tools>/g,
		"Pi tool catalog omitted: Cursor can call only Cursor SDK tools exposed in this run.",
	);
	sanitized = sanitized.replace(
		/<rules>\n[\s\S]*?\n<\/rules>(?=\n\n(?:<model_guidance>\n[\s\S]*?\n<\/model_guidance>\n\n)?<docs>\nPi documentation )/,
		"<rules>\n- Be concise in your responses.\n- Show file paths clearly when working with files.\n</rules>",
	);
	// Keep the Agent Skills catalog. Cursor-specific skill activation wording is normalized
	// by cursor-skill-tool.ts before this prompt reaches the Cursor SDK provider.
	sanitized = sanitized.replace(/\n+Semantic code intelligence priority:[\s\S]*$/g, "");
	return sanitized.trim();
}

type HistoricalAssistant = Omit<AssistantMessage, "content"> & { content?: string | null | undefined };

function normalizeCursorAssistantContent(
	content: AssistantMessage["content"] | HistoricalAssistant["content"],
): AssistantMessage["content"] {
	return Array.isArray(content) ? content : [{ type: "text", text: String(content) }];
}

function isCurrentMessage(message: AgentMessage | HistoricalAssistant): message is AgentMessage {
	return message.role !== "assistant" || Array.isArray(message.content);
}

function normalizeHistoryMessage(message: AgentMessage | HistoricalAssistant): AgentMessage {
	if (isCurrentMessage(message)) {
		return message;
	}
	return { ...message, content: normalizeCursorAssistantContent(message.content) };
}

function formatMessage(msg: Message): string | undefined {
	switch (msg.role) {
		case "system":
			return undefined;
		case "user": {
			const text = formatContentBlocks(msg.content);
			return text !== "" ? `User: ${text}` : undefined;
		}
		case "assistant": {
			const blocks = normalizeCursorAssistantContent(msg.content);
			const textParts: string[] = [];
			for (const block of blocks) {
				if (isTextBlock(block)) {
					textParts.push(block.text);
				} else if (isToolCallBlock(block)) {
					textParts.push(formatToolCall(block));
				}
				// Omit thinking content from transcript
			}
			return textParts.length > 0 ? `Assistant: ${textParts.join("\n")}` : undefined;
		}
		case "toolResult": {
			const text = formatContentBlocks(msg.content);
			const label = msg.isError ? "Historical tool error" : "Historical tool result";
			return `${label} (${getCursorReplayPromptLabel(msg.toolName)}, call ${msg.toolCallId}): ${text}`;
		}
	}
	return undefined;
}

function getLatestUserMessageIndex(messages: Message[]): number {
	return messages.findLastIndex((message) => message.role === "user");
}

export function getCursorPendingInput(
	messages: Message[],
	nativeSourceRoles: readonly string[],
): { start: number; latestUserIndex: number } {
	const start = messages.findLastIndex((message) => message.role === "assistant") + 1;
	const latestUserIndex = nativeSourceRoles.findLastIndex((role, index) => index >= start && role === "user");
	return { start, latestUserIndex };
}

function formatPromptMessage(
	message: Message,
	index: number,
	nativeSourceRoles?: readonly string[],
): string | undefined {
	if (message.role === "user" && nativeSourceRoles && nativeSourceRoles[index] !== "user") {
		const text = formatContentBlocks(message.content);
		return text !== "" ? `Background context: ${text}` : undefined;
	}
	return formatMessage(message);
}

function getSectionCost(section: string): number {
	return section.length + SECTION_SEPARATOR.length;
}

function applyPromptBudget(
	sectionsBeforeMessages: string[],
	messageSections: Array<{ index: number; text: string }>,
	sectionsAfterMessages: string[],
	requiredMessageIndexes: readonly number[],
	options: CursorPromptOptions,
): string[] {
	const maxInputTokens = options.maxInputTokens;
	if (maxInputTokens === undefined || !Number.isFinite(maxInputTokens) || maxInputTokens <= 0) {
		return [...sectionsBeforeMessages, ...messageSections.map((section) => section.text), ...sectionsAfterMessages];
	}

	const charsPerToken = options.charsPerToken ?? CURSOR_APPROX_CHARS_PER_TOKEN;
	const maxChars = Math.max(1, Math.floor(maxInputTokens * charsPerToken));
	const requiredMessageSections = messageSections.filter((section) => requiredMessageIndexes.includes(section.index));
	const requiredCost = [
		...sectionsBeforeMessages,
		...requiredMessageSections.map((section) => section.text),
		...sectionsAfterMessages,
	].reduce((total, section) => total + getSectionCost(section), 0);
	let remainingChars = maxChars - requiredCost;
	const includedMessageIndexes = new Set(requiredMessageSections.map((section) => section.index));
	let omittedMessageCount = 0;

	for (let index = messageSections.length - 1; index >= 0; index -= 1) {
		const section = messageSections[index];
		if (!section || includedMessageIndexes.has(section.index)) {
			continue;
		}
		const cost = getSectionCost(section.text);
		if (cost <= remainingChars) {
			includedMessageIndexes.add(section.index);
			remainingChars -= cost;
			continue;
		}
		omittedMessageCount += messageSections
			.slice(0, index + 1)
			.filter((candidate) => !includedMessageIndexes.has(candidate.index)).length;
		break;
	}

	const budgetNotice =
		omittedMessageCount > 0
			? [
					`[Earlier transcript omitted: ${omittedMessageCount} message${omittedMessageCount === 1 ? "" : "s"} to fit Cursor context budget]`,
				]
			: [];
	const includedMessages = messageSections
		.filter((section) => includedMessageIndexes.has(section.index))
		.map((section) => section.text);
	return [...sectionsBeforeMessages, ...budgetNotice, ...includedMessages, ...sectionsAfterMessages];
}

export function estimateCursorTextTokens(
	text: string,
	options: Pick<CursorPromptOptions, "charsPerToken"> = {},
): number {
	const charsPerToken = options.charsPerToken ?? CURSOR_APPROX_CHARS_PER_TOKEN;
	return Math.ceil(text.length / charsPerToken);
}

export function estimateCursorPromptTokens(
	prompt: CursorPrompt,
	options: Pick<CursorPromptOptions, "charsPerToken" | "imageTokenEstimate"> = {},
): number {
	return (
		estimateCursorTextTokens(prompt.text, options) +
		prompt.images.length * (options.imageTokenEstimate ?? CURSOR_IMAGE_TOKEN_ESTIMATE)
	);
}

export function estimateCursorPromptMessageTokens(
	message: Message,
	options: Pick<CursorPromptOptions, "charsPerToken"> = {},
): number {
	const text = formatMessage(message);
	return text !== undefined ? estimateCursorTextTokens(text, options) : 0;
}

export function estimateCursorContextTokens(context: Context, options: CursorPromptOptions = {}): number {
	return estimateCursorPromptTokens(buildCursorPrompt(context, options), options);
}

interface CursorContextFingerprintPayload {
	systemHash: string;
	messageHashes: string[];
}

function hashCursorContextValue(value: string): string {
	return hash("sha256", value, "hex").slice(0, 16);
}

function fingerprintTimestamp({ timestamp }: { timestamp?: number }, index: number): number {
	return timestamp ?? index;
}

export function serializeMessageForFingerprint(message: Message, index: number): string {
	switch (message.role) {
		case "user": {
			const text = typeof message.content === "string" ? message.content : JSON.stringify(message.content);
			return hashCursorContextValue(`user:${fingerprintTimestamp(message, index)}:${text}`);
		}
		case "assistant":
			return hashCursorContextValue(
				`assistant:${fingerprintTimestamp(message, index)}:${JSON.stringify(message.content)}`,
			);
		case "toolResult":
			return hashCursorContextValue(
				`toolResult:${fingerprintTimestamp(message, index)}:${message.toolCallId}:${message.toolName}:${JSON.stringify(message.content)}:${message.isError}`,
			);
		case "system":
			// System messages are hashed via systemHash before conversation-message fingerprinting.
			throw new Error("Unsupported Pi message role in Cursor context fingerprint.");
	}
}

function serializeAgentMessageForFingerprint(message: AgentMessage, index: number): string {
	const timestamp = fingerprintTimestamp(message, index);
	switch (message.role) {
		case "branchSummary":
			return hashCursorContextValue(`branchSummary:${timestamp}:${message.fromId ?? ""}:${message.summary}`);
		case "compactionSummary":
			return hashCursorContextValue(`compactionSummary:${timestamp}:${message.tokensBefore}:${message.summary}`);
		case "custom":
			return hashCursorContextValue(`custom:${timestamp}:${message.customType}:${JSON.stringify(message.content)}`);
		case "bashExecution":
			if (message.excludeFromContext === true) {
				return hashCursorContextValue(`bashExecution:excluded:${timestamp}`);
			}
			return hashCursorContextValue(
				`bashExecution:${timestamp}:${message.command}:${message.output}:${message.exitCode ?? ""}:${message.cancelled}`,
			);
		case "system":
		case "assistant":
		case "user":
		case "toolResult":
			return serializeMessageForFingerprint(message, index);
	}
}

function parseCursorContextFingerprint(fingerprint: string): CursorContextFingerprintPayload | undefined {
	try {
		const parsed = asRecord(JSON.parse(fingerprint));
		const messageHashes = getArray(parsed, "messageHashes");
		if (typeof parsed?.systemHash !== "string" || messageHashes?.every((entry) => typeof entry === "string") !== true) {
			return undefined;
		}
		return { systemHash: parsed.systemHash, messageHashes };
	} catch {
		return undefined;
	}
}

export function computeCursorContextFingerprint(context: CursorHistoryContext): string {
	const conversationMessages = getCursorConversationMessages(context);
	const payload: CursorContextFingerprintPayload = {
		systemHash: hashCursorContextValue(JSON.stringify(resolveCursorPiContext(context))),
		messageHashes: conversationMessages.map(
			(message, index) => context.canonicalCustomHashes?.[index] ?? serializeAgentMessageForFingerprint(message, index),
		),
	};
	return JSON.stringify(payload);
}

/**
 * Context-only check for standalone boolean/fingerprint snapshots, independent of pooled-agent send state.
 * planCursorSessionSend() owns pooled-agent state narrowing; standalone snapshots may be unbootstrapped.
 */
export function shouldBootstrapCursorContext(
	sendState: { bootstrapped: boolean; contextFingerprint: string },
	context: CursorHistoryContext,
	nativeSourceRoles?: readonly string[],
	pendingBackground?: ReadonlySet<number>,
): boolean {
	if (!sendState.bootstrapped) {
		return true;
	}
	const previous = parseCursorContextFingerprint(sendState.contextFingerprint);
	if (!previous) {
		return true;
	}
	const current = parseCursorContextFingerprint(computeCursorContextFingerprint(context));
	if (!current) {
		return true;
	}
	if (current.systemHash !== previous.systemHash) {
		return true;
	}
	const conversationMessages = getCursorConversationMessages(context);
	if (current.messageHashes.length < previous.messageHashes.length) {
		return true;
	}
	const newMessages = conversationMessages.slice(previous.messageHashes.length);
	if (newMessages.some((message) => message.role === "branchSummary" || message.role === "compactionSummary")) {
		return true;
	}
	if (previous.messageHashes.some((hashValue, index) => hashValue !== current.messageHashes[index])) {
		return true;
	}
	const appended = normalizePiContextMessages(newMessages);
	if (pendingBackground) {
		// A deferred notice can precede further replay batches. Its dedicated follow-up
		// carries those messages even though they are no longer the final user input.
		return appended.some(
			(message, index) => message.role === "user" && !pendingBackground.has(previous.messageHashes.length + index),
		);
	}
	if (nativeSourceRoles) {
		const messages = normalizePiContextMessages(context.messages);
		const offset = messages.length - appended.length;
		// Native summaries invalidate the pool; other pending input travels together.
		if (nativeSourceRoles.slice(offset).some((role) => role === "branchSummary" || role === "compactionSummary")) {
			return true;
		}
		const { start } = getCursorPendingInput(messages, nativeSourceRoles);
		return appended.some((message, index) => message.role === "user" && offset + index < start);
	}
	// Without native origin, an incremental prompt carries only the final user.
	const appendedUsers = appended.filter((message) => message.role === "user");
	return appended.length > 0 && (appendedUsers.length !== 1 || appended.at(-1)?.role !== "user");
}

export function buildCursorIncrementalPrompt(context: Context, options: CursorPromptOptions = {}): CursorPrompt {
	// Incremental sends omit Pi system instructions and the full tool boundary; the session agent retains both from bootstrap.
	const messages = normalizePiContextMessages(context.messages);
	const pending = options.nativeSourceRoles && getCursorPendingInput(messages, options.nativeSourceRoles);
	const latestUserMessageIndex = pending ? pending.latestUserIndex : getLatestUserMessageIndex(messages);
	const sectionsBeforeMessages = [
		"Continue the conversation using Cursor SDK capabilities only. Do not list, promise, or call pi-only tools from earlier context as if they were available.",
	];
	const latestUserMessageSections = messages.flatMap((message, index) => {
		if (pending ? index < pending.start : index !== latestUserMessageIndex) {
			return [];
		}
		const text = formatPromptMessage(message, index, options.nativeSourceRoles);
		return text !== undefined ? [{ index, text }] : [];
	});
	const images = extractLatestImages(messages, latestUserMessageIndex);
	const imageTokenReserve = images.length * (options.imageTokenEstimate ?? 0);
	const budgetOptions =
		options.maxInputTokens === undefined
			? options
			: { ...options, maxInputTokens: Math.max(1, options.maxInputTokens - imageTokenReserve) };
	const parts = applyPromptBudget(
		sectionsBeforeMessages,
		latestUserMessageSections,
		[getCursorToolTailGuardText(options)],
		latestUserMessageSections.map((section) => section.index),
		budgetOptions,
	);
	return { text: parts.join(SECTION_SEPARATOR), images };
}

/**
 * Native compaction/tree instructions are already a complete summarization request, so no
 * images travel with them. A receipt-less side call stands in for a conversation turn
 * instead, and passes `includeImages` so the latest user screenshot still reaches the model.
 */
export function buildCursorSummaryPrompt(context: Context, options: { includeImages?: boolean } = {}): CursorPrompt {
	const { systemPrompt } = resolveCursorPiContext(context);
	const messages = normalizePiContextMessages(context.messages);
	const sections = messages.map(formatMessage).filter((text): text is string => text !== undefined);
	if (systemPrompt !== "") {
		sections.unshift(`System instructions from pi:\n${systemPrompt}`);
	}
	return {
		text: sections.join(SECTION_SEPARATOR),
		images: options.includeImages === true ? extractLatestImages(messages) : [],
	};
}

export function buildCursorPrompt(context: CursorHistoryContext, options: CursorPromptOptions = {}): CursorPrompt {
	return buildCursorPromptFromHistory(context, options);
}

/** Persisted assistant rows can predate Pi's block-array content contract. */
export function buildCursorPromptFromHistory(
	history: Omit<CursorHistoryContext, "messages"> & { messages: readonly (AgentMessage | HistoricalAssistant)[] },
	options: CursorPromptOptions = {},
): CursorPrompt {
	const rawMessages = history.messages;
	const context = {
		...history,
		messages: rawMessages.every(isCurrentMessage) ? rawMessages : rawMessages.map(normalizeHistoryMessage),
	};
	const sectionsBeforeMessages: string[] = [
		getCursorToolBoundaryText({
			agentMode: options.agentMode,
			hasToolManifest: Boolean(options.toolManifest),
			includePiBridgeGuidance: options.includePiBridgeGuidance,
			nativeToolsEnabled: options.nativeToolsEnabled,
			includePiAskQuestionGuidance: options.includePiAskQuestionGuidance,
		}),
	];
	if (options.toolManifest !== undefined && options.toolManifest !== "") {
		sectionsBeforeMessages.push(options.toolManifest);
	}

	const { systemPrompt } = resolveCursorPiContext(context);
	if (systemPrompt !== "") {
		sectionsBeforeMessages.push(`System instructions from pi:\n${sanitizeSystemPromptForCursor(systemPrompt)}`);
	}

	const messages = normalizePiContextMessages(context.messages);
	const messageSections = messages
		.map((msg, index) => {
			const text = formatPromptMessage(msg, index, options.nativeSourceRoles);
			return text !== undefined ? { index, text } : undefined;
		})
		.filter((section): section is { index: number; text: string } => section !== undefined);
	const pending = options.nativeSourceRoles && getCursorPendingInput(messages, options.nativeSourceRoles);
	const sectionsAfterMessages = getCursorBootstrapTailSections(options, !pending || pending.latestUserIndex >= 0);
	const images = extractLatestImages(messages, pending ? pending.latestUserIndex : getLatestUserMessageIndex(messages));
	const imageTokenReserve = images.length * (options.imageTokenEstimate ?? 0);
	const budgetOptions =
		options.maxInputTokens === undefined
			? options
			: { ...options, maxInputTokens: Math.max(1, options.maxInputTokens - imageTokenReserve) };
	const parts = applyPromptBudget(
		sectionsBeforeMessages,
		messageSections,
		sectionsAfterMessages,
		pending
			? messageSections.filter((section) => section.index >= pending.start).map((section) => section.index)
			: [getLatestUserMessageIndex(messages)],
		budgetOptions,
	);
	const text = parts.join(SECTION_SEPARATOR);

	return { text, images };
}
