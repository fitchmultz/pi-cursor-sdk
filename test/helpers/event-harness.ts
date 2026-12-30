import { vi, type MockInstance } from "vitest";
import type {
	BeforeAgentStartEvent,
	BeforeAgentStartEventResult,
	ExtensionContext,
	SessionBeforeTreeEvent,
	SessionBeforeCompactEvent,
	SessionCompactEvent,
	ToolCallEvent,
	ToolCallEventResult,
	ToolResultEvent,
	TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import {
	createDefaultSystemPromptOptions,
	createExtensionTestContext,
	makeAssistantMessage,
} from "./context-fixtures.js";
import type {
	EventHarness,
	ExtensionContextOverrides,
	HarnessBeforeAgentStartCombinedResult,
	HarnessEventInvokeResult,
	HarnessEventMap,
	HarnessEventName,
	HarnessOn,
	HarnessSessionBeforeTreeCombinedResult,
	HarnessToolResultCombinedResult,
	MockFn,
} from "./pi-harness-types.js";

export function isMockInstance<T extends (...args: never[]) => unknown>(
	value: T,
	spy: MockInstance<T>,
): value is MockFn<T> {
	return Object.is(value, spy);
}

function createHarnessOnMock(impl: HarnessOn): MockFn<HarnessOn> {
	const box: { fn: HarnessOn } = { fn: impl };
	const spy = vi.spyOn(box, "fn");
	if (!isMockInstance(box.fn, spy)) {
		throw new Error("Expected vi.spyOn to install mock instance in place");
	}
	return box.fn;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object";
}

type BeforeAgentStartMessage = NonNullable<BeforeAgentStartEventResult["message"]>;

function isContentBlock(value: unknown): value is ToolResultEvent["content"][number] {
	if (!isRecord(value)) {
		return false;
	}
	if (value["type"] === "text") {
		return typeof value["text"] === "string";
	}
	return value["type"] === "image" && typeof value["data"] === "string" && typeof value["mimeType"] === "string";
}

function isToolResultContent(value: unknown): value is ToolResultEvent["content"] {
	return Array.isArray(value) && value.every(isContentBlock);
}

function isBeforeAgentStartMessage(value: unknown): value is BeforeAgentStartMessage {
	if (!isRecord(value)) {
		return false;
	}
	return (
		typeof value["customType"] === "string" &&
		typeof value["display"] === "boolean" &&
		(typeof value["content"] === "string" || isToolResultContent(value["content"]))
	);
}

function callStoredHandler(handler: object, event: unknown, ctx: ExtensionContext): unknown {
	if (typeof handler !== "function") {
		throw new Error("Expected stored extension handler to be a function");
	}
	const result: unknown = Reflect.apply(handler, undefined, [event, ctx]);
	return result;
}

function createBeforeAgentStartContext(baseCtx: ExtensionContext, getSystemPrompt: () => string): ExtensionContext {
	return {
		...baseCtx,
		getSystemPrompt,
	};
}

async function invokeBeforeAgentStartHandlers(
	payload: BeforeAgentStartEvent,
	ctx: ExtensionContext,
	handlers: readonly object[],
): Promise<HarnessBeforeAgentStartCombinedResult | undefined> {
	let currentSystemPrompt = payload.systemPrompt;
	const messages: NonNullable<BeforeAgentStartEventResult["message"]>[] = [];
	let systemPromptModified = false;
	for (const handler of handlers) {
		const event: BeforeAgentStartEvent = {
			...payload,
			systemPrompt: currentSystemPrompt,
		};
		const chainedCtx = createBeforeAgentStartContext(ctx, () => currentSystemPrompt);
		const result = await callStoredHandler(handler, event, chainedCtx);
		if (!isRecord(result)) {
			continue;
		}
		if (isBeforeAgentStartMessage(result["message"])) {
			messages.push(result["message"]);
		}
		if (typeof result["systemPrompt"] === "string") {
			currentSystemPrompt = result["systemPrompt"];
			systemPromptModified = true;
		}
	}
	if (messages.length === 0 && !systemPromptModified) {
		return undefined;
	}
	return {
		...(messages.length > 0 && { messages }),
		...(systemPromptModified && { systemPrompt: currentSystemPrompt }),
	};
}

async function invokeToolResultHandlers(
	payload: ToolResultEvent,
	ctx: ExtensionContext,
	handlers: readonly object[],
): Promise<HarnessToolResultCombinedResult | undefined> {
	const currentEvent: ToolResultEvent = { ...payload };
	let modified = false;
	for (const handler of handlers) {
		const result = await callStoredHandler(handler, currentEvent, ctx);
		if (!isRecord(result)) {
			continue;
		}
		if (isToolResultContent(result["content"])) {
			currentEvent.content = result["content"];
			modified = true;
		}
		if (result["details"] !== undefined) {
			currentEvent.details = result["details"];
			modified = true;
		}
		if (typeof result["isError"] === "boolean") {
			currentEvent.isError = result["isError"];
			modified = true;
		}
	}
	if (!modified) {
		return undefined;
	}
	return {
		content: currentEvent.content,
		details: currentEvent.details,
		isError: currentEvent.isError,
	};
}

async function invokeSessionBeforeTreeHandlers(
	payload: SessionBeforeTreeEvent,
	ctx: ExtensionContext,
	handlers: readonly object[],
): Promise<HarnessSessionBeforeTreeCombinedResult | undefined> {
	let result: HarnessSessionBeforeTreeCombinedResult | undefined;
	for (const handler of handlers) {
		const handlerResult = await callStoredHandler(handler, payload, ctx);
		if (isRecord(handlerResult)) {
			const next: HarnessSessionBeforeTreeCombinedResult = {
				...(typeof handlerResult["cancel"] === "boolean" && { cancel: handlerResult["cancel"] }),
				...(isRecord(handlerResult["summary"]) &&
					typeof handlerResult["summary"]["summary"] === "string" && {
						summary: {
							summary: handlerResult["summary"]["summary"],
							...(handlerResult["summary"]["details"] !== undefined && {
								details: handlerResult["summary"]["details"],
							}),
						},
					}),
				...(typeof handlerResult["customInstructions"] === "string" && {
					customInstructions: handlerResult["customInstructions"],
				}),
				...(typeof handlerResult["replaceInstructions"] === "boolean" && {
					replaceInstructions: handlerResult["replaceInstructions"],
				}),
				...(typeof handlerResult["label"] === "string" && { label: handlerResult["label"] }),
			};
			result = next;
			if (next.cancel === true) {
				return next;
			}
		}
	}
	return result;
}

async function invokeToolCallHandlers(
	payload: ToolCallEvent,
	ctx: ExtensionContext,
	handlers: readonly object[],
): Promise<ToolCallEventResult | undefined> {
	let toolCallResult: ToolCallEventResult | undefined;
	for (const handler of handlers) {
		const raw = await callStoredHandler(handler, payload, ctx);
		if (isRecord(raw)) {
			const next: ToolCallEventResult = {
				...(typeof raw["block"] === "boolean" && { block: raw["block"] }),
				...(typeof raw["reason"] === "string" && { reason: raw["reason"] }),
			};
			toolCallResult = next;
			if (next.block === true) {
				return next;
			}
		}
	}
	return toolCallResult;
}

async function runVoidHandlers(
	payload: unknown,
	ctx: ExtensionContext,
	eventHandlers: readonly object[],
): Promise<void> {
	for (const handler of eventHandlers) {
		await callStoredHandler(handler, payload, ctx);
	}
}

function createHarnessEventApi(): EventHarness {
	const handlers = new Map<string, object[]>();
	let sessionManager = createExtensionTestContext().sessionManager;
	const createContext = (overrides: ExtensionContextOverrides) => {
		const ctx = createExtensionTestContext({
			...overrides,
			sessionManager: overrides.sessionManager ?? sessionManager,
		});
		sessionManager = ctx.sessionManager;
		return ctx;
	};

	const on = createHarnessOnMock((event: string, handler: object) => {
		const existing = handlers.get(event) ?? [];
		handlers.set(event, [...existing, handler]);
		return () => {
			const current = handlers.get(event);
			if (current) {
				handlers.set(
					event,
					current.filter((entry) => entry !== handler),
				);
			}
		};
	});

	const invokeEventWithContext = async <E extends HarnessEventName>(
		event: E,
		payload: HarnessEventMap[E],
		ctx: ExtensionContext,
	): Promise<HarnessEventInvokeResult<E>> => {
		const eventHandlers = handlers.get(event) ?? [];
		const invokeVoid = (eventPayload: unknown, eventCtx: ExtensionContext): Promise<undefined> =>
			runVoidHandlers(eventPayload, eventCtx, eventHandlers).then(() => undefined);
		const dispatch: {
			[K in HarnessEventName]: (
				eventPayload: HarnessEventMap[K],
				eventCtx: ExtensionContext,
			) => Promise<HarnessEventInvokeResult<K>>;
		} = {
			before_agent_start: (p, c) => invokeBeforeAgentStartHandlers(p, c, eventHandlers),
			tool_result: (p, c) => invokeToolResultHandlers(p, c, eventHandlers),
			session_before_tree: (p, c) => invokeSessionBeforeTreeHandlers(p, c, eventHandlers),
			tool_call: (p, c) => invokeToolCallHandlers(p, c, eventHandlers),
			session_start: invokeVoid,
			session_info_changed: invokeVoid,
			model_select: invokeVoid,
			before_provider_headers: invokeVoid,
			agent_start: invokeVoid,
			agent_end: invokeVoid,
			turn_start: invokeVoid,
			turn_end: invokeVoid,
			session_shutdown: invokeVoid,
			session_before_compact: invokeVoid,
			session_compact: invokeVoid,
			session_tree: invokeVoid,
		};
		return await dispatch[event](payload, ctx);
	};

	const invokeEvent = async <E extends HarnessEventName>(
		event: E,
		payload: HarnessEventMap[E],
		ctxOverrides: ExtensionContextOverrides = {},
	): Promise<HarnessEventInvokeResult<E>> => {
		return invokeEventWithContext(event, payload, createContext(ctxOverrides));
	};

	const runSessionStart = async (
		ctxOverrides: ExtensionContextOverrides = {},
		eventOverrides: Partial<HarnessEventMap["session_start"]> = {},
	): Promise<void> => {
		await invokeEvent("session_start", { type: "session_start", reason: "startup", ...eventOverrides }, ctxOverrides);
	};

	const runModelSelect = async (
		model: NonNullable<ExtensionContext["model"]>,
		ctxOverrides: ExtensionContextOverrides = {},
	): Promise<void> => {
		await invokeEvent(
			"model_select",
			{ type: "model_select", model, previousModel: undefined, source: "set" },
			{ ...ctxOverrides, model },
		);
	};

	const runBeforeAgentStart = async (
		ctxOverrides: ExtensionContextOverrides = {},
	): Promise<HarnessEventInvokeResult<"before_agent_start">> => {
		const ctx = createContext(ctxOverrides);
		const event = {
			type: "before_agent_start",
			messageType: "user",
			prompt: "start",
			systemPrompt: "",
			systemPromptOptions: createDefaultSystemPromptOptions(ctx.cwd),
		} satisfies BeforeAgentStartEvent & { messageType: "user" };
		return invokeEventWithContext("before_agent_start", event, ctx);
	};

	const runTurnStart = async (ctxOverrides: ExtensionContextOverrides = {}): Promise<void> => {
		await invokeEvent("turn_start", { type: "turn_start", turnIndex: 1, timestamp: Date.now() }, ctxOverrides);
	};

	const runTurnEnd = async (
		eventOverrides: Partial<TurnEndEvent> = {},
		ctxOverrides: ExtensionContextOverrides = {},
	): Promise<void> => {
		await invokeEvent(
			"turn_end",
			{
				type: "turn_end",
				turnIndex: 1,
				message: makeAssistantMessage(""),
				toolResults: [],
				messageEntryId: "assistant-1",
				toolResultEntryIds: [],
				entries: [],
				continue: false,
				context: {
					contextEntries: [],
					contextMessages: [],
					llmMessages: [],
					pendingMessages: [],
					canContinue: true,
				},
				outcome: "completed" as const,
				...eventOverrides,
			},
			ctxOverrides,
		);
	};

	const runSessionShutdown = async (
		eventOverrides: Partial<HarnessEventMap["session_shutdown"]> = {},
		ctxOverrides: ExtensionContextOverrides = {},
	): Promise<void> => {
		await invokeEvent(
			"session_shutdown",
			{ type: "session_shutdown", reason: "quit", ...eventOverrides },
			ctxOverrides,
		);
	};

	const runSessionBeforeCompact = async (
		eventOverrides: Partial<SessionBeforeCompactEvent> = {},
		ctxOverrides: ExtensionContextOverrides = {},
	): Promise<void> => {
		await invokeEvent(
			"session_before_compact",
			{
				type: "session_before_compact",
				reason: "manual",
				willRetry: false,
				preparation: {
					firstKeptEntryId: "entry-1",
					messagesToSummarize: [],
					turnPrefixMessages: [],
					isSplitTurn: false,
					tokensBefore: 0,
					fileOps: { read: new Set(), written: new Set(), edited: new Set() },
					settings: { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 },
				},
				branchEntries: [],
				signal: new AbortController().signal,
				...eventOverrides,
			},
			ctxOverrides,
		);
	};

	const runSessionCompact = async (
		eventOverrides: Partial<SessionCompactEvent> = {},
		ctxOverrides: ExtensionContextOverrides = {},
	): Promise<void> => {
		await invokeEvent(
			"session_compact",
			{
				type: "session_compact",
				reason: "manual",
				willRetry: false,
				compactionEntry: {
					type: "compaction",
					id: "compaction-1",
					parentId: null,
					timestamp: new Date().toISOString(),
					summary: "summary",
					firstKeptEntryId: "entry-1",
					tokensBefore: 0,
				},
				fromExtension: false,
				...eventOverrides,
			},
			ctxOverrides,
		);
	};

	const runToolCallWithContext = async (
		event: ToolCallEvent,
		ctx: ExtensionContext,
	): Promise<ToolCallEventResult | undefined> => {
		return invokeEventWithContext("tool_call", event, ctx);
	};

	const runToolCall = async (
		event: ToolCallEvent,
		ctxOverrides: ExtensionContextOverrides = {},
	): Promise<ToolCallEventResult | undefined> => {
		return runToolCallWithContext(event, createContext(ctxOverrides));
	};

	const runToolResult = async (
		event: ToolResultEvent,
		ctxOverrides: ExtensionContextOverrides = {},
	): Promise<HarnessEventInvokeResult<"tool_result">> => {
		return invokeEvent("tool_result", event, ctxOverrides);
	};

	const runSessionTree = async (
		eventOverrides: Partial<HarnessEventMap["session_tree"]> = {},
		ctxOverrides: ExtensionContextOverrides = {},
	): Promise<void> => {
		await invokeEvent(
			"session_tree",
			{ type: "session_tree", newLeafId: null, oldLeafId: null, ...eventOverrides },
			ctxOverrides,
		);
	};

	const runSessionBeforeTree = async (
		eventOverrides: Partial<HarnessEventMap["session_before_tree"]> = {},
		ctxOverrides: ExtensionContextOverrides = {},
	): Promise<HarnessEventInvokeResult<"session_before_tree">> => {
		return invokeEvent(
			"session_before_tree",
			{
				type: "session_before_tree",
				preparation: {
					targetId: "entry-1",
					oldLeafId: null,
					commonAncestorId: null,
					entriesToSummarize: [],
					userWantsSummary: false,
				},
				signal: AbortSignal.timeout(60_000),
				...eventOverrides,
			},
			ctxOverrides,
		);
	};

	return {
		getSessionName: vi.fn(() => undefined),
		on,
		invokeEvent,
		invokeEventWithContext,
		runSessionStart,
		runModelSelect,
		runBeforeAgentStart,
		runTurnStart,
		runTurnEnd,
		runSessionShutdown,
		runSessionBeforeCompact,
		runSessionCompact,
		runSessionTree,
		runSessionBeforeTree,
		runToolCall,
		runToolCallWithContext,
		runToolResult,
	};
}

/** Event-hook-only fake pi surface (session cwd, scoped listeners, etc.). */
export function createEventHarness(): EventHarness {
	return createHarnessEventApi();
}

export { createHarnessEventApi };
