import type {
	Api,
	AssistantMessage,
	AssistantMessageEventStream,
	Context,
	JsonObject,
	Model,
} from "@earendil-works/pi-ai";
import { scheduler } from "node:timers/promises";
import {
	CursorLiveRunAbortError,
	type CursorLiveNativeTool,
	type CursorLiveQueuedEvent,
	type CursorLiveRun,
	type CursorLiveRunCoordinator,
	type CursorLiveRunOutcome,
} from "./cursor-live-run-coordinator.js";
import { recordCursorNativeToolDisplay, type CursorNativeToolDisplayItem } from "./cursor-native-tool-display-state.js";
import type { CursorPiBridgeToolRequest } from "./cursor-pi-tool-bridge.js";
import { applyCursorUsage } from "./cursor-usage-accounting.js";
import { CURSOR_TEXT_MESSAGE_SEPARATOR, type CursorPartialContentEmitter } from "./cursor-partial-content-emitter.js";
import { emitDisplayOnlyTraceBlock } from "./cursor-display-only-trace.js";
import { trimCurrentTurnAlreadyEmittedCursorText } from "./cursor-run-final-text.js";
import { formatCursorSdkAbortMessage, resolveCursorSdkAbortCause } from "./cursor-provider-errors.js";
import { formatInactiveCursorReplayTrace } from "./cursor-native-replay-trace.js";
import { partitionNativeToolsByActiveContext } from "./cursor-native-replay-routing.js";
import type { CursorSdkEventDebugRecorder } from "./cursor-sdk-event-debug.js";
import type { CursorBackgroundFollowUp } from "./cursor-live-run-steering.js";
import { asRecord } from "./cursor-record-utils.js";

function isAbortSignaled(signal: AbortSignal | undefined): boolean {
	return signal?.aborted === true;
}

export interface CursorLiveTurnState {
	emitter: CursorPartialContentEmitter;
	emittedText: string;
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

async function settleCursorLiveToolBatch(cursorLiveRuns: CursorLiveRunCoordinator, run: CursorLiveRun): Promise<void> {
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
	cursorLiveRuns: CursorLiveRunCoordinator,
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

async function waitForCursorLiveSdkTurnEnded(
	cursorLiveRuns: CursorLiveRunCoordinator,
	run: CursorLiveRun,
	signal?: AbortSignal,
): Promise<void> {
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
		if (!(await waitForCursorLiveChangeBeforeDeadline(cursorLiveRuns, run, version, deadline - Date.now(), signal))) {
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
function flushEligibleNativeBatchTraces(
	cursorLiveRuns: CursorLiveRunCoordinator,
	turn: CursorLiveTurnState,
	run: CursorLiveRun,
): boolean {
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
	cursorLiveRuns: CursorLiveRunCoordinator,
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
		const siblingInFlight = flushEligibleNativeBatchTraces(cursorLiveRuns, turn, run);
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
		if (!(await waitForCursorLiveChangeBeforeDeadline(cursorLiveRuns, run, version, remainingMs, signal))) {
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

export function emitCursorLiveQueuedEvent(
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

function emitCursorNativeToolUseTurn(
	cursorLiveRuns: CursorLiveRunCoordinator,
	input: {
		stream: AssistantMessageEventStream;
		partial: AssistantMessage;
		model: Model<Api>;
		context: Context;
		run: CursorLiveRun;
		toolResultInputTokens: number;
		tools: CursorLiveNativeTool[];
		occupancyFloor: number | undefined;
		debugRecorder?: CursorSdkEventDebugRecorder | undefined;
	},
): void {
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

function emitCursorBridgeToolUseTurn(
	cursorLiveRuns: CursorLiveRunCoordinator,
	input: {
		stream: AssistantMessageEventStream;
		partial: AssistantMessage;
		model: Model<Api>;
		context: Context;
		run: CursorLiveRun;
		toolResultInputTokens: number;
		requests: CursorPiBridgeToolRequest[];
		occupancyFloor: number | undefined;
	},
): void {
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

export async function emitCursorLiveRunPendingToolUseTurn(
	cursorLiveRuns: CursorLiveRunCoordinator,
	input: {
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
	},
): Promise<"toolUse" | "handled" | undefined> {
	const { turn, stream, partial, model, context, run, toolResultInputTokens, options } = input;
	const debugRecorder = options.debugRecorder ?? run.debugRecorder;
	const eventType = cursorLiveRuns.peekEvent(run)?.type;
	if (eventType !== "tool" && eventType !== "bridge-tool") {
		return undefined;
	}
	await settleCursorLiveToolBatch(cursorLiveRuns, run);
	if (isAbortSignaled(options.signal)) {
		throw new CursorLiveRunAbortError();
	}
	// A native split emitted before its SDK turn ends can use its own model-call-completed usage
	// (falling back to estimated occupancy). A late aggregate is only used to reconcile spend.
	if (eventType === "tool") {
		await coalesceAndAwaitNativeToolBatch(cursorLiveRuns, turn, run, options.signal);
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
		emitCursorNativeToolUseTurn(cursorLiveRuns, {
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
		await waitForCursorLiveSdkTurnEnded(cursorLiveRuns, run, options.signal);
		if (isAbortSignaled(options.signal)) {
			throw new CursorLiveRunAbortError();
		}
		const requests = cursorLiveRuns.collectBridgeToolBatch(run);
		if (requests.length === 0) {
			return "handled";
		}
		turn.emitter.closeAll();
		emitCursorBridgeToolUseTurn(cursorLiveRuns, {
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

export async function finishLiveRunDrainTurn(
	cursorLiveRuns: CursorLiveRunCoordinator,
	input: {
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
	},
): Promise<{ result: "terminal" | CursorBackgroundFollowUp; finalTextLength?: number } | undefined> {
	const { stream, partial, model, context, run, toolResultInputTokens, turn, sdkOutcome, options } = input;
	const canFinish = (): boolean => run.resources.kind === "open" && !cursorLiveRuns.peekEvent(run);
	// A replay turn can enqueue more input after the SDK finalizer's
	// snapshot. Do not publish stop until delivery ownership is known.
	await run.steering.waitForIdle(options.signal);
	if (options.signal?.aborted === true) {
		throw new CursorLiveRunAbortError();
	}
	if (!canFinish()) {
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
	if (!canFinish()) {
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
