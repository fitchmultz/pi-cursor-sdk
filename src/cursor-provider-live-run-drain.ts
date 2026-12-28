import type {
	Api,
	AssistantMessage,
	AssistantMessageEventStream,
	Context,
	JsonObject,
	Model,
	StopReason,
	ToolResultMessage,
} from "@earendil-works/pi-ai";
import { scheduler } from "node:timers/promises";
import {
	CursorLiveRunAbortError,
	createCursorLiveRunCoordinator,
	hasTrailingUserMessagesAfterToolResults,
	matchesCursorLiveRunToolResult,
	type CursorLiveQueuedEvent,
	type CursorLiveNativeTool,
	type CursorLiveRun,
	type CursorLiveRunOutcome,
	type CursorLocalRunPolicy,
} from "./cursor-live-run-coordinator.js";
import {
	deleteCursorNativeToolDisplay,
	recordCursorNativeToolDisplay,
	type CursorNativeToolDisplayItem,
} from "./cursor-native-tool-display-state.js";
import type { CursorPiBridgeToolRequest } from "./cursor-pi-tool-bridge.js";
import { resetSessionCursorAgent } from "./cursor-session-agent.js";
import { applyCursorUsage } from "./cursor-usage-accounting.js";
import { CURSOR_TEXT_MESSAGE_SEPARATOR, CursorPartialContentEmitter } from "./cursor-partial-content-emitter.js";
import { emitDisplayOnlyTraceBlock } from "./cursor-display-only-trace.js";
import { trimCurrentTurnAlreadyEmittedCursorText } from "./cursor-run-final-text.js";
import { formatCursorSdkAbortMessage, resolveCursorSdkAbortCause } from "./cursor-provider-errors.js";
import { formatInactiveCursorReplayTrace } from "./cursor-native-replay-trace.js";
import { partitionNativeToolsByActiveContext } from "./cursor-native-replay-routing.js";
import type { CursorSdkEventDebugRecorder } from "./cursor-sdk-event-debug.js";
import type { CursorRequestProvenance } from "./cursor-request-provenance.js";
import { asRecord } from "./cursor-record-utils.js";
import type { CursorBackgroundFollowUp } from "./cursor-live-run-steering.js";

function isAbortSignaled(signal: AbortSignal | undefined): boolean {
	return signal?.aborted === true;
}

const DEFAULT_CURSOR_NATIVE_REPLAY_IDLE_DISPOSE_MS = 5 * 60 * 1000;
function parseCursorNativeReplayIdleDisposeMs(raw: string | undefined): number {
	if (raw === undefined || raw.length === 0 || /[^0-9]/.test(raw)) {
		return DEFAULT_CURSOR_NATIVE_REPLAY_IDLE_DISPOSE_MS;
	}
	const value = Number(raw);
	return value >= 1 && value <= 2147483647 ? value : DEFAULT_CURSOR_NATIVE_REPLAY_IDLE_DISPOSE_MS;
}
const CURSOR_NATIVE_REPLAY_TOOL_ID_PATTERN = /^(cursor-replay-\d+-\d+)-tool-\d+$/;

interface CursorLiveTurnState {
	emitter: CursorPartialContentEmitter;
	emittedText: string;
}
let cursorNativeReplayIdleDisposeMsOverride: number | undefined;

/** How a pending run continues for the Pi request that reached it. */
type CursorLiveRunContinuation =
	/** Pi is waiting on the run: its queued output becomes this provider turn. */
	| "replay"
	/** Pi added user input after the run's tool results: that input replaces the run's remaining output. */
	| "replaceWithUserInput";

/** How a provider call proceeds after draining a live run. */
type CursorLiveRunDrainResult =
	/** The stream ended on a toolUse turn; the SDK run stays open for the next Pi turn. */
	| "toolUse"
	/** The stream ended on the run's stop, error or abort event, and the run is released. */
	| "terminal"
	/** Clean completion with undelivered background input: continue this same Pi stream. */
	| CursorBackgroundFollowUp
	/** Nothing was emitted: send this request as a fresh SDK turn. */
	| "continueSend";

/** Debug capture of how a replay turn ended, in Pi stop-reason terms. */
type CursorLiveRunTurnStopReason = Extract<StopReason, "toolUse" | "stop" | "error" | "aborted">;

let cursorNativeReplayCounter = 0;

export async function abandonSessionCursorAgent(scopeKey: string | undefined): Promise<void> {
	if (scopeKey === undefined || scopeKey.length === 0) {
		return;
	}
	await resetSessionCursorAgent(scopeKey);
}

export const cursorLiveRuns = createCursorLiveRunCoordinator({
	getIdleDisposeMs: () =>
		cursorNativeReplayIdleDisposeMsOverride ??
		parseCursorNativeReplayIdleDisposeMs(process.env.PI_CURSOR_LIVE_RUN_IDLE_DISPOSE_MS),
	deleteNativeToolDisplay: deleteCursorNativeToolDisplay,
	abandonSessionAgent: (scopeKey) => abandonSessionCursorAgent(scopeKey),
});

export function createCursorNativeReplayId(): string {
	cursorNativeReplayCounter += 1;
	return `cursor-replay-${Date.now()}-${cursorNativeReplayCounter}`;
}

function getCursorNativeReplayIdFromToolCallId(toolCallId: string): string | undefined {
	return CURSOR_NATIVE_REPLAY_TOOL_ID_PATTERN.exec(toolCallId)?.[1];
}

function getPendingCursorLiveRun(context: Context, scopeKey: string): CursorLiveRun | undefined {
	return cursorLiveRuns.getPendingFromContext(context, getCursorNativeReplayIdFromToolCallId, scopeKey);
}

export function getActiveCursorLiveRunForCurrentScope(scopeKey?: string): CursorLiveRun | undefined {
	return cursorLiveRuns.getActiveForScope(scopeKey);
}

/** What a branch change left of the scope's live run: none, kept by the selected branch, or released. */
export type CursorLiveRunBranchDisposition = "none" | "kept" | "released";

/**
 * A run continues only a branch that holds a result of a tool call it issued. Left on another branch, the pre-send
 * scope fallback would replay its output as the answer to the next prompt.
 */
export async function releaseCursorLiveRunOffBranch(
	scopeKey: string,
	branchToolResults: readonly ToolResultMessage[],
): Promise<CursorLiveRunBranchDisposition> {
	const run = cursorLiveRuns.getActiveForScope(scopeKey);
	if (!run) {
		return "none";
	}
	if (
		branchToolResults.some((result) =>
			matchesCursorLiveRunToolResult(run, result, getCursorNativeReplayIdFromToolCallId),
		)
	) {
		return "kept";
	}
	await cursorLiveRuns.release(run);
	return "released";
}

function splitTextIntoReplayDeltas(text: string): string[] {
	const deltas: string[] = [];
	let remaining = text;
	while (remaining.length > 0) {
		if (remaining.length <= 96) {
			deltas.push(remaining);
			break;
		}
		const boundary = Math.max(48, remaining.lastIndexOf(" ", 96));
		deltas.push(remaining.slice(0, boundary));
		remaining = remaining.slice(boundary);
	}
	return deltas;
}

async function emitTextDeltas(
	emitter: CursorPartialContentEmitter,
	deltas: string[],
	onDelta?: (delta: string) => void,
): Promise<string> {
	for (const delta of deltas) {
		onDelta?.(delta);
		emitter.appendTextDelta(delta);
		await Promise.resolve();
	}
	return emitter.closeText();
}

const CURSOR_LIVE_USAGE_WAIT_MS = 125;

export async function settleCursorLiveToolBatch(run: CursorLiveRun): Promise<void> {
	const eventType = cursorLiveRuns.peekEvent(run)?.type;
	if (eventType !== "tool" && eventType !== "bridge-tool") {
		return;
	}
	await scheduler.wait(75);
}

/**
 * Waits for the next live-run state change up to `remainingMs`. Returns `true` when a change
 * arrives before the deadline and `false` when the deadline expires; rethrows caller aborts.
 */
async function waitForCursorLiveChangeBeforeDeadline(
	run: CursorLiveRun,
	version: number,
	remainingMs: number,
	signal?: AbortSignal,
): Promise<boolean> {
	if (signal?.aborted === true) {
		throw new CursorLiveRunAbortError();
	}
	if (run.resources.kind !== "open" || cursorLiveRuns.getChangeVersion(run) !== version) {
		return true;
	}
	if (remainingMs <= 0) {
		return false;
	}
	const deadline = AbortSignal.timeout(remainingMs);
	try {
		await cursorLiveRuns.waitForChange(run, version, signal ? AbortSignal.any([signal, deadline]) : deadline);
		return true;
	} catch (error) {
		if (isAbortSignaled(signal) || !deadline.aborted) {
			throw error;
		}
		return false;
	}
}

async function waitForCursorLiveSdkTurnEnded(run: CursorLiveRun, signal?: AbortSignal): Promise<void> {
	const deadline = Date.now() + CURSOR_LIVE_USAGE_WAIT_MS;
	while (true) {
		if (signal?.aborted === true) {
			throw new CursorLiveRunAbortError();
		}
		const version = cursorLiveRuns.getChangeVersion(run);
		if (
			cursorLiveRuns.hasUntakenSdkTurnObservation(run) ||
			run.outcome.kind !== "running" ||
			run.resources.kind !== "open"
		) {
			return;
		}
		if (!(await waitForCursorLiveChangeBeforeDeadline(run, version, deadline - Date.now(), signal))) {
			return;
		}
	}
}

function consumeContiguousTraceEvents(pendingEvents: readonly CursorLiveQueuedEvent[], startIndex: number): number {
	let index = startIndex;
	while (
		index < pendingEvents.length &&
		(pendingEvents[index]?.type === "thinking-delta" || pendingEvents[index]?.type === "thinking-completed")
	) {
		index += 1;
	}
	return index;
}

function emitBufferedTraceEvents(
	turn: CursorLiveTurnState,
	run: CursorLiveRun,
	pendingEvents: readonly CursorLiveQueuedEvent[],
	start: number,
	end: number,
): void {
	for (let traceIndex = start; traceIndex < end; traceIndex += 1) {
		const traceEvent = pendingEvents[traceIndex];
		if (traceEvent && traceEvent.type !== "tool" && traceEvent.type !== "bridge-tool") {
			emitCursorLiveQueuedEvent(turn, traceEvent, run);
		}
	}
}

function isSiblingNativeToolEvent(event: CursorLiveQueuedEvent | undefined, modelCallId: string | undefined): boolean {
	return (
		modelCallId !== undefined &&
		modelCallId.length > 0 &&
		event?.type === "tool" &&
		event.tool.modelCall?.id === modelCallId
	);
}

/** Flush sibling traces and report whether the last call can still extend this batch. */
function flushEligibleNativeBatchTraces(turn: CursorLiveTurnState, run: CursorLiveRun): boolean {
	const reordered: CursorLiveQueuedEvent[] = [];
	const pendingEvents = run.pendingEvents.toArray();
	let siblingInFlight = false;
	let index = 0;
	while (index < pendingEvents.length) {
		const event = pendingEvents[index];
		if (event?.type !== "tool") {
			break;
		}
		reordered.push(event);
		index += 1;
		const modelCallId = event.tool.modelCall?.id;
		const traceStart = index;
		index = consumeContiguousTraceEvents(pendingEvents, index);
		const next = pendingEvents[index];
		if (!next && modelCallId !== undefined && modelCallId.length > 0) {
			siblingInFlight = cursorLiveRuns.hasPendingSiblingNativeTools(run, modelCallId);
		}
		if (traceStart === index) {
			continue;
		}
		// Contiguous tools can span calls, but only siblings may straddle a trace.
		if (!siblingInFlight && !isSiblingNativeToolEvent(next, modelCallId)) {
			index = traceStart;
			break;
		}
		emitBufferedTraceEvents(turn, run, pendingEvents, traceStart, index);
	}
	if (index > reordered.length) {
		run.pendingEvents.replace([...reordered, ...pendingEvents.slice(index)]);
	}
	return siblingInFlight;
}

async function coalesceAndAwaitNativeToolBatch(
	turn: CursorLiveTurnState,
	run: CursorLiveRun,
	signal?: AbortSignal,
): Promise<void> {
	let usageDeadline: number | undefined;
	while (true) {
		if (signal?.aborted === true) {
			throw new CursorLiveRunAbortError();
		}
		const version = cursorLiveRuns.getChangeVersion(run);
		const siblingInFlight = flushEligibleNativeBatchTraces(turn, run);
		if (run.resources.kind !== "open" || run.outcome.kind !== "running") {
			return;
		}
		if (siblingInFlight) {
			usageDeadline = undefined;
			await cursorLiveRuns.waitForChange(run, version, signal);
			continue;
		}
		if (cursorLiveRuns.hasUntakenSdkTurnObservation(run) || cursorLiveRuns.hasQueuedNativeToolUsage(run)) {
			return;
		}
		usageDeadline ??= Date.now() + CURSOR_LIVE_USAGE_WAIT_MS;
		const remainingMs = usageDeadline - Date.now();
		if (remainingMs <= 0) {
			return;
		}
		if (!(await waitForCursorLiveChangeBeforeDeadline(run, version, remainingMs, signal))) {
			return;
		}
	}
}

export function flushPendingCursorLiveRunTraceEventsToStream(
	run: CursorLiveRun,
	emitter: CursorPartialContentEmitter,
): void {
	if (run.resources.kind !== "open") {
		return;
	}
	const turn: CursorLiveTurnState = { emitter, emittedText: "" };
	const preserved: CursorLiveQueuedEvent[] = [];
	for (const event of run.pendingEvents) {
		if (event.type === "tool" || event.type === "bridge-tool") {
			preserved.push(event);
		} else {
			emitCursorLiveQueuedEvent(turn, event, run);
		}
	}
	run.pendingEvents.replace(preserved);
}

function emitCursorLiveQueuedEvent(
	turn: CursorLiveTurnState,
	event: Exclude<CursorLiveQueuedEvent, { type: "tool" } | { type: "bridge-tool" }>,
	run?: CursorLiveRun,
): void {
	if (event.type === "thinking-delta") {
		turn.emitter.appendThinkingDelta(event.text);
	} else if (event.type === "thinking-completed") {
		turn.emitter.closeThinking();
	} else if (event.type === "text-completed") {
		turn.emitter.completeTextMessage();
		// Logical separators also keep suffix/prefix dedup aware of SDK messages,
		// including boundaries queued across Pi tool-use turns.
		if (turn.emittedText.length > 0) {
			turn.emittedText += CURSOR_TEXT_MESSAGE_SEPARATOR;
		}
		if (run !== undefined && run.emittedText.length > 0) {
			run.emittedText += CURSOR_TEXT_MESSAGE_SEPARATOR;
		}
	} else {
		turn.emittedText += event.text;
		if (run) {
			run.emittedText += event.text;
		}
		turn.emitter.appendTextDelta(event.text);
	}
}

/** A run released before its outcome drained ends this Pi turn as aborted. */
export function emitReleasedCursorLiveRunTurn(stream: AssistantMessageEventStream, partial: AssistantMessage): void {
	partial.stopReason = "aborted";
	partial.errorMessage = formatCursorSdkAbortMessage(resolveCursorSdkAbortCause({ liveRunDisposed: true }));
	stream.push({ type: "error", reason: "aborted", error: partial });
}

/** Replayed tools end Pi's loop once the SDK has settled with no final text left to emit. */
function isSettledWithoutFinalText(outcome: CursorLiveRunOutcome): boolean {
	switch (outcome.kind) {
		case "running":
			return false;
		case "finished":
			return outcome.finalText.trim().length === 0;
		case "cancelled":
		case "error":
			return true;
	}
}

/** A reverted steer can finish two SDK sends in one Pi message. Occupancy
 * comes from the latest send, while both sends contribute to its cost. */
function applyLiveUsage(...args: Parameters<typeof applyCursorUsage>): void {
	const { usage } = args[0];
	const previous = usage.cost.total !== 0 ? { ...usage.cost } : undefined;
	applyCursorUsage(...args);
	if (previous) {
		for (const key of ["input", "output", "cacheRead", "cacheWrite", "total"] as const) {
			usage.cost[key] += previous[key];
		}
	}
}

// Only call on JSON.parse output; ECMAScript guarantees nested values are JSON.
function isParsedJsonObject(value: unknown): value is JsonObject {
	return asRecord(value) !== undefined;
}

function parseSerializedToolArgs(serializedArgs: string): JsonObject {
	const parsed: unknown = JSON.parse(serializedArgs);
	return isParsedJsonObject(parsed) ? parsed : {};
}

function emitCursorNativeToolUseTurn(input: {
	stream: AssistantMessageEventStream;
	partial: AssistantMessage;
	model: Model<Api>;
	context: Context;
	run: CursorLiveRun;
	toolResultInputTokens: number;
	tools: CursorLiveNativeTool[];
	occupancyFloor: number | undefined;
	debugRecorder?: CursorSdkEventDebugRecorder | undefined;
}): void {
	const { stream, partial, model, context, run, toolResultInputTokens, tools, occupancyFloor, debugRecorder } = input;
	const shouldTerminate =
		!run.steering.followUp && isSettledWithoutFinalText(run.outcome) && !cursorLiveRuns.peekEvent(run);
	const modelCallIds: string[] = [];
	for (const { modelCall, ...tool } of tools) {
		if (modelCall?.id !== undefined) {
			modelCallIds.push(modelCall.id);
		}
		const contentIndex = partial.content.length;
		// Pi persists JSON arguments: keep the completed call identical to its wire delta.
		const serializedArgs = JSON.stringify(tool.args);
		partial.content.push({
			type: "toolCall",
			id: tool.id,
			name: tool.toolName,
			arguments: parseSerializedToolArgs(serializedArgs),
		});
		stream.push({ type: "toolcall_start", contentIndex, partial });
		stream.push({ type: "toolcall_delta", contentIndex, delta: serializedArgs, partial });
		const block = partial.content[contentIndex];
		if (block?.type === "toolCall") {
			stream.push({ type: "toolcall_end", contentIndex, toolCall: block, partial });
		}
		if (recordCursorNativeToolDisplay({ ...tool, terminate: shouldTerminate }, run.nativeDisplay)) {
			run.recordedToolDisplayIds.push(tool.id);
			debugRecorder?.recordDrainEvent("native_tool_display_recorded", {
				toolId: tool.id,
				toolName: tool.toolName,
				terminate: shouldTerminate,
			});
		}
	}
	applyLiveUsage(partial, model, context, cursorLiveRuns.takeTurnInputTokens(run, toolResultInputTokens), {
		runtime: "local",
		...cursorLiveRuns.takeSdkTurnUsage(run, {
			modelCallIds,
			estimateMissingSpend: shouldTerminate,
		}),
		occupancyFloor,
	});
	// Terminating replay results end Pi's loop, so this can be the run's last delivery. A replay that fails
	// instead continues to a stop delivery, which publishes again and supersedes this entry.
	if (shouldTerminate) {
		run.resumePublication?.publish();
	}
	partial.stopReason = "toolUse";
	stream.push({ type: "done", reason: "toolUse", message: partial });
	cursorLiveRuns.requestIdleDispose(run);
}

function emitInactiveCursorReplayTrace(
	turn: CursorLiveTurnState,
	tools: CursorNativeToolDisplayItem[],
	debugRecorder?: CursorSdkEventDebugRecorder,
): void {
	if (tools.length === 0) {
		return;
	}
	for (const tool of tools) {
		const traceText = formatInactiveCursorReplayTrace(tool);
		debugRecorder?.recordDrainEvent("inactive_replay_trace", {
			toolId: tool.id,
			toolName: tool.toolName,
			traceText,
		});
		turn.emitter.appendThinkingBlock(traceText);
	}
}

function emitCursorBridgeToolUseTurn(input: {
	stream: AssistantMessageEventStream;
	partial: AssistantMessage;
	model: Model<Api>;
	context: Context;
	run: CursorLiveRun;
	toolResultInputTokens: number;
	requests: CursorPiBridgeToolRequest[];
	occupancyFloor: number | undefined;
}): void {
	const { stream, partial, model, context, run, toolResultInputTokens, requests, occupancyFloor } = input;
	for (const request of requests) {
		const contentIndex = partial.content.length;
		const serializedArgs = JSON.stringify(request.args);
		partial.content.push({
			type: "toolCall",
			id: request.piToolCallId,
			name: request.piToolName,
			arguments: parseSerializedToolArgs(serializedArgs),
		});
		stream.push({ type: "toolcall_start", contentIndex, partial });
		stream.push({ type: "toolcall_delta", contentIndex, delta: serializedArgs, partial });
		const block = partial.content[contentIndex];
		if (block?.type === "toolCall") {
			stream.push({ type: "toolcall_end", contentIndex, toolCall: block, partial });
		}
	}
	applyLiveUsage(partial, model, context, cursorLiveRuns.takeTurnInputTokens(run, toolResultInputTokens), {
		runtime: "local",
		...cursorLiveRuns.takeSdkTurnUsage(run),
		occupancyFloor,
	});
	partial.stopReason = "toolUse";
	stream.push({ type: "done", reason: "toolUse", message: partial });
	cursorLiveRuns.requestIdleDispose(run);
}

async function emitCursorLiveRunPendingToolUseTurn(input: {
	turn: CursorLiveTurnState;
	stream: AssistantMessageEventStream;
	partial: AssistantMessage;
	model: Model<Api>;
	context: Context;
	run: CursorLiveRun;
	toolResultInputTokens: number;
	options: {
		signal?: AbortSignal | undefined;
		debugRecorder?: CursorSdkEventDebugRecorder | undefined;
		occupancyFloor?: number | undefined;
	};
}): Promise<"toolUse" | "handled" | undefined> {
	const { turn, stream, partial, model, context, run, toolResultInputTokens, options } = input;
	const debugRecorder = options.debugRecorder ?? run.debugRecorder;
	const eventType = cursorLiveRuns.peekEvent(run)?.type;
	if (eventType !== "tool" && eventType !== "bridge-tool") {
		return undefined;
	}
	await settleCursorLiveToolBatch(run);
	if (isAbortSignaled(options.signal)) {
		throw new CursorLiveRunAbortError();
	}
	// A native split emitted before its SDK turn ends can use its own model-call-completed usage
	// (falling back to estimated occupancy). A late aggregate is only used to reconcile spend.
	if (eventType === "tool") {
		await coalesceAndAwaitNativeToolBatch(turn, run, options.signal);
		if (isAbortSignaled(options.signal)) {
			throw new CursorLiveRunAbortError();
		}
		const { active, inactive } = partitionNativeToolsByActiveContext(
			context,
			cursorLiveRuns.collectNativeToolBatch(run),
		);
		emitInactiveCursorReplayTrace(turn, inactive, debugRecorder);
		if (active.length === 0) {
			// Inactive-only batch: trace was emitted above; do not emit toolUse.
			return "handled";
		}
		turn.emitter.closeAll();
		emitCursorNativeToolUseTurn({
			stream,
			partial,
			model,
			context,
			run,
			toolResultInputTokens,
			tools: active,
			occupancyFloor: options.occupancyFloor,
			debugRecorder,
		});
	} else {
		await waitForCursorLiveSdkTurnEnded(run, options.signal);
		if (isAbortSignaled(options.signal)) {
			throw new CursorLiveRunAbortError();
		}
		const requests = cursorLiveRuns.collectBridgeToolBatch(run);
		if (requests.length === 0) {
			return "handled";
		}
		turn.emitter.closeAll();
		emitCursorBridgeToolUseTurn({
			stream,
			partial,
			model,
			context,
			run,
			toolResultInputTokens,
			requests,
			occupancyFloor: options.occupancyFloor,
		});
	}
	return "toolUse";
}

async function finishLiveRunDrainTurn(input: {
	stream: AssistantMessageEventStream;
	partial: AssistantMessage;
	model: Model<Api>;
	context: Context;
	run: CursorLiveRun;
	toolResultInputTokens: number;
	turn: CursorLiveTurnState;
	sdkOutcome: Extract<CursorLiveRunOutcome, { kind: "finished" }>;
	options: {
		signal?: AbortSignal | undefined;
		occupancyFloor?: number | undefined;
	};
}): Promise<{ result: "terminal" | CursorBackgroundFollowUp; finalTextLength?: number } | undefined> {
	const { stream, partial, model, context, run, toolResultInputTokens, turn, sdkOutcome, options } = input;
	// A replay turn can enqueue more input after the SDK finalizer's
	// snapshot. Do not publish stop until delivery ownership is known.
	await run.steering.waitForIdle(options.signal);
	if (options.signal?.aborted === true) {
		throw new CursorLiveRunAbortError();
	}
	if (!isRunOpen(run) || cursorLiveRuns.peekEvent(run)) {
		return undefined;
	}
	turn.emitter.closeAll();
	const finalText = trimCurrentTurnAlreadyEmittedCursorText(sdkOutcome.finalText, turn.emittedText, run.emittedText);
	if (finalText.length > 0) {
		await emitTextDeltas(turn.emitter, splitTextIntoReplayDeltas(finalText), (delta) => {
			turn.emittedText += delta;
			run.emittedText += delta;
		});
	}
	if (!isRunOpen(run) || cursorLiveRuns.peekEvent(run)) {
		return undefined;
	}
	applyLiveUsage(partial, model, context, cursorLiveRuns.takeTurnInputTokens(run, toolResultInputTokens), {
		runtime: "local",
		...cursorLiveRuns.takeSdkTurnUsage(run, { terminal: true, estimateMissingSpend: true }),
		occupancyFloor: options.occupancyFloor,
	});
	if (run.resumeNotice !== undefined && run.resumeNotice.length > 0) {
		emitDisplayOnlyTraceBlock(stream, partial, run.resumeNotice);
		run.resumeNotice = undefined;
	}
	if (run.steering.followUp) {
		await cursorLiveRuns.release(run);
		return { result: run.steering.followUp };
	}
	run.resumePublication?.publish();
	partial.stopReason = "stop";
	stream.push({ type: "done", reason: "stop", message: partial });
	await cursorLiveRuns.release(run);
	return { result: "terminal", finalTextLength: finalText.length };
}

function isRunOpen(run: CursorLiveRun): boolean {
	return run.resources.kind === "open";
}

function assertPendingRunPolicyMatches(run: CursorLiveRun, policy: CursorLocalRunPolicy): void {
	const nativeToolsEnabled = policy.nativeToolsEnabled ?? true;
	if (run.teamId !== policy.teamId) {
		throw new Error(
			"Cursor billing team changed while a local run is pending; restore the prior team to finish it or run /cursor-abort before retrying.",
		);
	}
	// A replay can omit credentials; if supplied, they must identify the original account.
	if (policy.billingFingerprint !== undefined && run.billingFingerprint !== policy.billingFingerprint) {
		throw new Error(
			"Cursor API key changed while a local run is pending; restore the prior key to finish it or run /cursor-abort before retrying.",
		);
	}
	if ((run.nativeToolsEnabled !== false) !== nativeToolsEnabled) {
		throw new Error(
			"Cursor native tool policy changed while a local run is pending; restore the prior policy to finish it or run /cursor-abort before retrying. Already-executed work is not undone.",
		);
	}
	if (run.sandboxEnabled !== policy.sandboxEnabled && run.outcome.kind === "running") {
		throw new Error(
			"Cursor sandbox policy changed while a local run is pending; run /cursor-abort before retrying. Already-executed work is not undone.",
		);
	}
}

function isSettledErrorOutcome(
	outcome: CursorLiveRunOutcome,
): outcome is Extract<CursorLiveRunOutcome, { kind: "cancelled" | "error" }> {
	return outcome.kind === "cancelled" || outcome.kind === "error";
}

async function emitSettledErrorOutcome(
	stream: AssistantMessageEventStream,
	partial: AssistantMessage,
	run: CursorLiveRun,
	turn: CursorLiveTurnState,
	sdkOutcome: Extract<CursorLiveRunOutcome, { kind: "cancelled" | "error" }>,
): Promise<CursorLiveRunTurnStopReason> {
	turn.emitter.closeAll();
	const reason = sdkOutcome.kind === "cancelled" ? "aborted" : "error";
	partial.stopReason = reason;
	partial.errorMessage = sdkOutcome.kind === "cancelled" ? sdkOutcome.abortMessage : sdkOutcome.errorMessage;
	stream.push({ type: "error", reason, error: partial });
	await cursorLiveRuns.release(run);
	return reason;
}

function recordDrainCatchOutcome(error: unknown): {
	outcome: CursorLiveRunTurnStopReason;
	details: Record<string, unknown>;
} {
	if (error instanceof CursorLiveRunAbortError) {
		return { outcome: "aborted", details: { reason: "signal_aborted" } };
	}
	return {
		outcome: "error",
		details: {
			reason: "drain_error",
			errorMessage: error instanceof Error ? error.message : String(error),
		},
	};
}

async function drainQueuedEventsForTurn(input: {
	turn: CursorLiveTurnState;
	stream: AssistantMessageEventStream;
	partial: AssistantMessage;
	model: Model<Api>;
	context: Context;
	run: CursorLiveRun;
	toolResultInputTokens: number;
	options: {
		signal?: AbortSignal | undefined;
		debugRecorder?: CursorSdkEventDebugRecorder | undefined;
		emitter?: CursorPartialContentEmitter;
		occupancyFloor?: number | undefined;
	};
}): Promise<boolean> {
	const { run, turn } = input;
	while (cursorLiveRuns.peekEvent(run)) {
		const batch = await emitCursorLiveRunPendingToolUseTurn(input);
		if (batch === "toolUse") {
			return true;
		}
		if (batch === "handled") {
			continue;
		}
		const event = cursorLiveRuns.shiftEvent(run);
		if (event && event.type !== "tool" && event.type !== "bridge-tool") {
			emitCursorLiveQueuedEvent(turn, event, run);
		}
	}
	return false;
}

async function runDrainLoopIteration(input: {
	turn: CursorLiveTurnState;
	stream: AssistantMessageEventStream;
	partial: AssistantMessage;
	model: Model<Api>;
	context: Context;
	run: CursorLiveRun;
	toolResultInputTokens: number;
	options: {
		signal?: AbortSignal | undefined;
		debugRecorder?: CursorSdkEventDebugRecorder | undefined;
		emitter?: CursorPartialContentEmitter;
		occupancyFloor?: number | undefined;
	};
}): Promise<
	| {
			done: true;
			result: Exclude<CursorLiveRunDrainResult, "continueSend">;
			outcome: CursorLiveRunTurnStopReason;
			details: Record<string, unknown>;
	  }
	| { done: false }
> {
	const { turn, stream, partial, model, context, run, toolResultInputTokens, options } = input;
	while (cursorLiveRuns.peekEvent(run)) {
		if (await drainQueuedEventsForTurn(input)) {
			return { done: true, result: "toolUse", outcome: "toolUse", details: {} };
		}
	}
	if (!isRunOpen(run)) {
		turn.emitter.closeAll();
		emitReleasedCursorLiveRunTurn(stream, partial);
		return { done: true, result: "terminal", outcome: "aborted", details: { reason: "disposed" } };
	}
	const sdkOutcome = run.outcome;
	if (sdkOutcome.kind === "running") {
		await cursorLiveRuns.waitForProgress(run, options.signal);
		return { done: false };
	}
	if (isSettledErrorOutcome(sdkOutcome)) {
		const outcome = await emitSettledErrorOutcome(stream, partial, run, turn, sdkOutcome);
		return {
			done: true,
			result: "terminal",
			outcome,
			details: sdkOutcome.kind === "cancelled" ? { reason: "cancelled" } : {},
		};
	}
	const finished = await finishLiveRunDrainTurn({
		stream,
		partial,
		model,
		context,
		run,
		toolResultInputTokens,
		turn,
		sdkOutcome,
		options,
	});
	if (!finished) {
		return { done: false };
	}
	return {
		done: true,
		result: finished.result,
		outcome: "stop",
		details: finished.finalTextLength !== undefined ? { finalTextLength: finished.finalTextLength } : {},
	};
}

/** Replays a run's queued output as this provider turn, ending on its next tool batch or terminal event. */
export async function drainCursorLiveRunTurn(
	stream: AssistantMessageEventStream,
	partial: AssistantMessage,
	model: Model<Api>,
	context: Context,
	run: CursorLiveRun,
	toolResultInputTokens: number,
	options: {
		signal?: AbortSignal | undefined;
		debugRecorder?: CursorSdkEventDebugRecorder | undefined;
		emitter?: CursorPartialContentEmitter;
		occupancyFloor?: number | undefined;
	} = {},
): Promise<Exclude<CursorLiveRunDrainResult, "continueSend">> {
	const debugRecorder = options.debugRecorder ?? run.debugRecorder;
	debugRecorder?.recordDrainEvent("turn_start", {
		runId: run.id,
		pendingEventCount: cursorLiveRuns.pendingEventCount(run),
		sdkOutcome: run.outcome.kind,
	});
	let outcome: CursorLiveRunTurnStopReason | undefined;
	let outcomeDetails: Record<string, unknown> = {};
	const turn: CursorLiveTurnState = {
		emitter: options.emitter ?? new CursorPartialContentEmitter(stream, partial, -1, true),
		emittedText: "",
	};

	try {
		while (true) {
			const step = await runDrainLoopIteration({
				turn,
				stream,
				partial,
				model,
				context,
				run,
				toolResultInputTokens,
				options,
			});
			if (step.done) {
				outcome = step.outcome;
				outcomeDetails = step.details;
				return step.result;
			}
		}
	} catch (error) {
		// A supplied emitter is still owned by the initial turn, which may flush
		// pending trace events into the same open block on abort.
		if (!options.emitter) {
			turn.emitter.closeAll();
		}
		if (outcome === undefined) {
			const recorded = recordDrainCatchOutcome(error);
			outcome = recorded.outcome;
			outcomeDetails = recorded.details;
		}
		throw error;
	} finally {
		debugRecorder?.recordDrainEvent("turn_end", {
			outcome: outcome ?? "error",
			runId: run.id,
			pendingEventCount: cursorLiveRuns.pendingEventCount(run),
			sdkOutcome: run.outcome.kind,
			...outcomeDetails,
		});
	}
}

interface CursorPreSendDrainOptions {
	stream: AssistantMessageEventStream;
	partial: AssistantMessage;
	model: Model<Api>;
	context: Context;
	scopeKey: string;
	signal?: AbortSignal | undefined;
	debugRecorder?: CursorSdkEventDebugRecorder | undefined;
	occupancyFloor?: number | undefined;
	policy?: CursorLocalRunPolicy;
	request?: CursorRequestProvenance;
}

export async function drainExistingCursorLiveRunBeforeSend({
	stream,
	partial,
	model,
	context,
	scopeKey,
	signal,
	debugRecorder: turnDebugRecorder,
	occupancyFloor,
	policy: { teamId, billingFingerprint, nativeToolsEnabled = true, sandboxEnabled } = {},
	request,
}: CursorPreSendDrainOptions): Promise<CursorLiveRunDrainResult> {
	turnDebugRecorder?.recordDrainEvent("pre_send_start", {});
	const run = getPendingCursorLiveRun(context, scopeKey) ?? getActiveCursorLiveRunForCurrentScope(scopeKey);
	if (!run) {
		turnDebugRecorder?.recordDrainEvent("pre_send_end", { outcome: "continueSend", reason: "no_pending_run" });
		return "continueSend";
	}

	try {
		const lease = await cursorLiveRuns.withRunLease(run, signal, async (): Promise<CursorLiveRunDrainResult> => {
			// Check under the drain lease, before consuming/delivering Pi results:
			// resolving a bridge waiter can resume the SDK's old tool surface.
			assertPendingRunPolicyMatches(run, { teamId, billingFingerprint, nativeToolsEnabled, sandboxEnabled });
			const consumed = cursorLiveRuns.consumeToolResults(run, context, getCursorNativeReplayIdFromToolCallId);
			await run.bridgeRun?.resolveToolResults(consumed.toolResults);
			if (!isRunOpen(run)) {
				return "continueSend";
			}
			const background =
				request?.background !== undefined && run.accounting.consumedToolResultIds.has(request.background.toolCallId);
			if (background) {
				if (isAbortSignaled(signal)) {
					throw new CursorLiveRunAbortError();
				}
				run.steering.enqueue(run.sdkRun, context, request);
			}
			while (!cursorLiveRuns.isReady(run)) {
				await cursorLiveRuns.waitForProgress(run, signal);
			}
			if (!isRunOpen(run)) {
				return "continueSend";
			}
			// Pi appends steering and follow-up input after the tool results it delivers.
			const continuation: CursorLiveRunContinuation =
				!background && hasTrailingUserMessagesAfterToolResults(context) ? "replaceWithUserInput" : "replay";
			turnDebugRecorder?.recordDrainEvent("pre_send_continuation", {
				runId: run.id,
				continuation,
				pendingEventCount: cursorLiveRuns.pendingEventCount(run),
				sdkOutcome: run.outcome.kind,
			});
			if (continuation === "replaceWithUserInput") {
				// The new input supersedes the run once it has output or settles: its queued output is
				// dropped, and release cancels the SDK run if it is still running.
				await cursorLiveRuns.release(run);
				return "continueSend";
			}
			return drainCursorLiveRunTurn(stream, partial, model, context, run, consumed.toolResultInputTokens, {
				signal,
				debugRecorder: turnDebugRecorder,
				occupancyFloor,
			});
		});
		// A run released before this turn got the lease has nothing left to drain; send the new input fresh.
		const result = lease.kind === "leased" ? lease.value : "continueSend";
		turnDebugRecorder?.recordDrainEvent("pre_send_end", {
			outcome: typeof result === "object" ? "followUp" : result,
			runId: run.id,
		});
		return result;
	} catch (error) {
		turnDebugRecorder?.recordDrainEvent("pre_send_end", {
			outcome: error instanceof CursorLiveRunAbortError ? "aborted" : "error",
			runId: run.id,
			reason: error instanceof CursorLiveRunAbortError ? "signal_aborted" : "drain_error",
		});
		if (error instanceof CursorLiveRunAbortError) {
			await cursorLiveRuns.release(run);
		}
		throw error;
	}
}

export function setCursorNativeReplayIdleDisposeMs(value: number): void {
	cursorNativeReplayIdleDisposeMsOverride = value;
}

export function resetCursorNativeReplayIdleDisposeMs(): void {
	cursorNativeReplayIdleDisposeMsOverride = undefined;
}

export async function releaseAllPendingCursorLiveRunsForTests(): Promise<void> {
	while (cursorLiveRuns.count() > 0) {
		const run = cursorLiveRuns.getActiveForScope();
		if (!run) {
			break;
		}
		const before = cursorLiveRuns.count();
		await cursorLiveRuns.release(run);
		if (cursorLiveRuns.count() >= before) {
			break;
		}
	}
}

export { hasTrailingUserMessagesAfterToolResults };
