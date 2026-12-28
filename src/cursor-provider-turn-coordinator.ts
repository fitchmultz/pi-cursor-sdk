import type { AssistantMessage, AssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { InteractionUpdate } from "@cursor/sdk";
import { CURSOR_TEXT_MESSAGE_SEPARATOR } from "./cursor-partial-content-emitter.js";
import type { CursorLiveRun, CursorLiveToolModelCall } from "./cursor-live-run-coordinator.js";
import { cursorLiveRuns } from "./cursor-provider-live-run-drain.js";
import { truncateCursorDisplayLine } from "./cursor-display-text.js";
import {
	recordDiscardedIncompleteStartedToolCall,
	type CursorSdkEventDebugRecorder,
} from "./cursor-sdk-event-debug.js";
import {
	buildIncompleteCursorToolRunOutcome,
	resolveIncompleteCursorToolVisibility,
	type IncompleteCursorToolRunOutcome,
} from "./cursor-incomplete-tool-visibility.js";
import { getToolName } from "./cursor-transcript-utils.js";
import { getNormalizedCursorToolName } from "./cursor-tool-visibility.js";
import { getCursorPiToolDisplayName, prepareCursorToolDisplay } from "./cursor-tool-transcript.js";
import { asRecord, getField } from "./cursor-record-utils.js";
import { CursorTurnDisplayRouter } from "./cursor-provider-turn-display-router.js";
import {
	createTurnCoordinatorContentEmitter,
	CursorToolLifecycleEmitter,
} from "./cursor-provider-turn-lifecycle-emitter.js";
import { resolveCursorToolCompletion } from "./cursor-provider-turn-sdk-normalizer.js";
import {
	CursorShellOutputTracker,
	formatCursorShellOutputProgressText,
	getCursorShellOutputDelta,
	isCursorShellToolCall,
} from "./cursor-provider-turn-shell-output.js";
import {
	CursorToolCompletionLedger,
	getCursorToolCallIdentity,
	getToolFingerprint,
} from "./cursor-provider-turn-tool-ledger.js";
import {
	readCursorSdkModelCallUsageFromUpdate,
	readCursorSdkTurnUsageFromUpdate,
	type CursorSdkTurnUsage,
} from "./cursor-usage-accounting.js";

export interface CursorSdkTurnCoordinatorOptions {
	stream: AssistantMessageEventStream;
	partial: AssistantMessage;
	cwd: string;
	resolvedApiKey?: string;
	liveRun?: CursorLiveRun | undefined;
	useNativeToolReplay: boolean;
	activeToolNames?: ReadonlySet<string> | undefined;
	registeredToolNames?: ReadonlySet<string> | undefined;
	nativeReplayId: string;
	textDeltas: string[];
	debugRecorder?: CursorSdkEventDebugRecorder | undefined;
}

export class CursorSdkTurnCoordinator {
	readonly stream: AssistantMessageEventStream;
	readonly partial: AssistantMessage;
	readonly cwd: string;
	readonly resolvedApiKey?: string | undefined;
	readonly liveRun?: CursorLiveRun | undefined;
	readonly useNativeToolReplay: boolean;
	readonly activeToolNames?: ReadonlySet<string> | undefined;
	readonly nativeReplayId: string;
	readonly textDeltas: string[];

	private readonly debugRecorder?: CursorSdkEventDebugRecorder | undefined;
	private readonly ledger = new CursorToolCompletionLedger();
	private readonly shellOutput = new CursorShellOutputTracker();
	private readonly stepModelCalls = new Map<string, CursorLiveToolModelCall>();
	// Fallback when an SDK ConversationStep arrives without an ID or preceding tool-call-started event.
	private stepToolModelCalls = new WeakMap<object, CursorLiveToolModelCall>();
	private readonly displayRouter: CursorTurnDisplayRouter;
	private readonly lifecycleEmitter: CursorToolLifecycleEmitter;
	private readonly contentEmitter;
	private sdkTurnUsage?: CursorSdkTurnUsage;
	private hasPendingTextMessage = false;

	constructor(options: CursorSdkTurnCoordinatorOptions) {
		this.stream = options.stream;
		this.partial = options.partial;
		this.cwd = options.cwd;
		this.resolvedApiKey = options.resolvedApiKey;
		this.liveRun = options.liveRun;
		this.useNativeToolReplay = options.useNativeToolReplay;
		this.activeToolNames = options.activeToolNames;
		this.nativeReplayId = options.nativeReplayId;
		this.textDeltas = options.textDeltas;
		this.debugRecorder = options.debugRecorder;
		this.contentEmitter = createTurnCoordinatorContentEmitter(options.stream, options.partial);
		this.displayRouter = new CursorTurnDisplayRouter({
			resolvedApiKey: options.resolvedApiKey,
			liveRun: options.liveRun,
			useNativeToolReplay: options.useNativeToolReplay,
			activeToolNames: options.activeToolNames,
			registeredToolNames: options.registeredToolNames,
			nativeReplayId: options.nativeReplayId,
			contentEmitter: this.contentEmitter,
			debugRecorder: options.debugRecorder,
		});
		if (options.liveRun) {
			options.liveRun.hasPendingStartedToolForModelCall = (modelCallId) =>
				this.ledger.hasPendingStartedToolForModelCall(modelCallId);
		}
		this.lifecycleEmitter = new CursorToolLifecycleEmitter({
			liveRun: options.liveRun,
			resolvedApiKey: options.resolvedApiKey,
			contentEmitter: this.contentEmitter,
			debugRecorder: options.debugRecorder,
			hasStartedToolCall: (callId) => this.ledger.hasStartedToolCall(callId),
			isBridgeMcpToolCall: (toolCall) => options.liveRun?.bridgeRun?.isBridgeMcpToolCall(toolCall) ?? false,
		});
	}

	get planTextCandidate(): string | undefined {
		return this.displayRouter.planTextCandidate;
	}

	get replayStarted(): boolean {
		return this.displayRouter.nativeToolReplayStarted;
	}

	get lastSdkTurnUsage(): CursorSdkTurnUsage | undefined {
		return this.sdkTurnUsage;
	}

	discardIncompleteStartedToolCalls(
		outcome: IncompleteCursorToolRunOutcome = buildIncompleteCursorToolRunOutcome(),
	): void {
		for (const [callId, toolCall] of this.ledger.startedToolCallEntries()) {
			const toolName = getNormalizedCursorToolName(toolCall);
			recordDiscardedIncompleteStartedToolCall(this.debugRecorder, process.env, {
				toolName,
				callId,
				reason: outcome.reason,
			});
			const visibilityDecision = resolveIncompleteCursorToolVisibility(toolCall, outcome);
			if (visibilityDecision !== "emit") {
				this.displayRouter.recordIncompleteSkip(
					toolName,
					visibilityDecision === "debugOnly" && outcome.assistantTextProduced
						? "successful-run-text-produced"
						: visibilityDecision,
				);
				continue;
			}
			const action = this.displayRouter.routeIncompleteStartedToolCall(toolCall, outcome.reason);
			if (action) {
				this.displayRouter.emitDisplayAction(action);
			}
		}
		this.ledger.clearStartedToolCalls();
		this.shellOutput.clear();
		this.lifecycleEmitter.clear();
		this.stepModelCalls.clear();
		this.stepToolModelCalls = new WeakMap<object, CursorLiveToolModelCall>();
	}

	closeOutput(): void {
		this.contentEmitter.closeAll();
	}

	closeTraceBlock(): void {
		this.contentEmitter.closeThinking();
	}

	flushText(deltas: string[]): string {
		return this.contentEmitter.flushText(deltas);
	}

	private bindStartedModelCall(callId: unknown, modelCallId: unknown, notify = false): void {
		if (!this.liveRun || typeof callId !== "string" || typeof modelCallId !== "string" || modelCallId.length === 0) {
			return;
		}
		cursorLiveRuns.noteSdkModelCall(this.liveRun, modelCallId, { notify });
		const modelCall = this.stepModelCalls.get(callId) ?? {};
		modelCall.id = modelCallId;
		this.stepModelCalls.set(callId, modelCall);
	}

	private handleToolCallStartedDelta(update: Extract<InteractionUpdate, { type: "tool-call-started" }>): void {
		if (this.liveRun?.bridgeRun?.isBridgeMcpToolCall(update.toolCall) === true) {
			if (typeof update.callId === "string") {
				this.ledger.markBridgeStarted(update.callId);
			}
			return;
		}
		const modelCallId = typeof update.modelCallId === "string" ? update.modelCallId : undefined;
		this.ledger.registerStartedToolCall(update.callId, update.toolCall, modelCallId);
		this.bindStartedModelCall(update.callId, modelCallId, true);
		this.lifecycleEmitter.maybeSchedule(update.callId, update.toolCall);
		if (isCursorShellToolCall(update.toolCall) && typeof update.callId === "string") {
			this.shellOutput.onShellToolStarted(update.callId);
		}
	}

	private handleToolCallCompletedDelta(update: Extract<InteractionUpdate, { type: "tool-call-completed" }>): void {
		const toolCallObj = asRecord(update.toolCall);
		const modelCall =
			this.stepModelCalls.get(update.callId) ??
			(toolCallObj ? this.stepToolModelCalls.get(toolCallObj) : undefined) ??
			{};
		this.stepModelCalls.delete(update.callId);
		if (toolCallObj) {
			this.stepToolModelCalls.delete(toolCallObj);
		}
		const modelCallId = typeof update.modelCallId === "string" ? update.modelCallId : undefined;
		if (this.liveRun && modelCallId !== undefined && modelCallId.length > 0) {
			cursorLiveRuns.noteSdkModelCall(this.liveRun, modelCallId);
		}
		if (modelCallId !== undefined) {
			modelCall.id = modelCallId;
		}
		const resolution = resolveCursorToolCompletion({
			source: "delta",
			callId: update.callId,
			toolCall: update.toolCall,
			startedToolCall: this.ledger.getStartedToolCall(update.callId),
			liveRun: this.liveRun,
			ledger: this.ledger,
			shellOutput: this.shellOutput,
			onClearStartedCallId: (callId) => {
				this.lifecycleEmitter.cancel(callId);
				this.shellOutput.onShellToolCleared(callId);
			},
		});
		if (resolution.action === "ignore-bridge") {
			this.displayRouter.recordIgnoreBridgeDecision(resolution.identity, getToolName(update.toolCall), "delta");
			return;
		}
		this.handleCompletedToolCall(resolution.toolCall, {
			identity: resolution.identity,
			source: resolution.source,
			modelCall,
		});
		if (
			resolution.matchedStartedCallId !== undefined &&
			resolution.matchedStartedCallId.length > 0 &&
			resolution.matchedStartedCallId !== update.callId
		) {
			this.ledger.recordCompletedIdentity(getCursorToolCallIdentity(resolution.matchedStartedCallId));
		}
	}

	private emitThinkingText(text: string): void {
		if (this.liveRun) {
			cursorLiveRuns.queueEvent(this.liveRun, { type: "thinking-delta", text });
		} else {
			this.contentEmitter.appendThinkingDelta(text);
		}
	}

	private handleSimpleDelta(update: InteractionUpdate): boolean {
		if (update.type === "model-call-completed") {
			this.ledger.clearStartedModelCall(update.modelCallId);
			const usage = readCursorSdkModelCallUsageFromUpdate(update);
			if (this.liveRun) {
				cursorLiveRuns.recordSdkModelCallCompleted(this.liveRun, update.modelCallId, usage);
			}
			return true;
		}
		if (update.type === "text-delta") {
			if (typeof update.text !== "string") {
				return true;
			}
			if (update.text.length > 0) {
				this.hasPendingTextMessage = true;
			}
			this.textDeltas.push(update.text);
			if (this.liveRun) {
				cursorLiveRuns.queueEvent(this.liveRun, { type: "text-delta", text: update.text });
			} else {
				this.contentEmitter.appendTextDelta(update.text);
			}
			return true;
		}
		if (update.type === "thinking-delta") {
			this.emitThinkingText(update.text);
			return true;
		}
		if (update.type === "thinking-completed") {
			if (this.liveRun) {
				cursorLiveRuns.queueEvent(this.liveRun, { type: "thinking-completed" });
			} else {
				this.contentEmitter.closeThinking();
			}
			return true;
		}
		if (update.type === "partial-tool-call") {
			this.bindStartedModelCall(update.callId, update.modelCallId);
			this.lifecycleEmitter.maybeSchedule(update.callId, update.toolCall);
			return true;
		}
		return false;
	}

	handleDelta(update: InteractionUpdate): void {
		const sdkTurnUsage = readCursorSdkTurnUsageFromUpdate(update);
		if (sdkTurnUsage) {
			this.sdkTurnUsage = sdkTurnUsage;
		}
		if (this.liveRun && (update.type === "turn-ended" || sdkTurnUsage)) {
			this.ledger.clearStartedModelCall();
			cursorLiveRuns.recordSdkTurnEnded(this.liveRun, sdkTurnUsage);
		}
		if (this.handleSimpleDelta(update)) {
			return;
		}
		if (update.type === "tool-call-started") {
			this.handleToolCallStartedDelta(update);
			return;
		}
		if (update.type === "tool-call-completed") {
			this.handleToolCallCompletedDelta(update);
			return;
		}
		if (update.type === "shell-output-delta") {
			const delta = getCursorShellOutputDelta(update);
			if (delta) {
				const progress = this.shellOutput.appendShellOutputDelta(delta);
				const progressText = progress ? formatCursorShellOutputProgressText(progress, this.resolvedApiKey) : undefined;
				if (progressText !== undefined && progressText.length > 0) {
					this.emitThinkingText(progressText);
				}
			}
			return;
		}
		if (update.type === "summary") {
			this.emitThinkingText(`Cursor summary: ${truncateCursorDisplayLine(update.summary)}\n`);
		}
	}

	private recordStepModelCall(
		stepId: unknown,
		toolCall: unknown,
		matchedStartedCallId: string | undefined,
	): CursorLiveToolModelCall | undefined {
		if (!this.liveRun) {
			return undefined;
		}
		// The SDK's ConversationStep has no ID; prefer stepId / matched start callId, falling back to object identity.
		const callId = typeof stepId === "string" ? stepId : matchedStartedCallId;
		if (callId !== undefined) {
			const modelCall = this.stepModelCalls.get(callId) ?? {};
			this.stepModelCalls.set(callId, modelCall);
			return modelCall;
		}
		const stepTool = asRecord(toolCall);
		if (stepTool) {
			const modelCall = this.stepToolModelCalls.get(stepTool) ?? {};
			this.stepToolModelCalls.set(stepTool, modelCall);
			return modelCall;
		}
		return undefined;
	}

	handleStep(stepEnvelope: unknown): void {
		const stepType = getField(stepEnvelope, "type");
		if (stepType === "assistantMessage") {
			// SDK onStep completes a message; onDelta chunks within it are tokens,
			// not separate messages. Keep the boundary in both output and final-text
			// deduplication, without replaying the completed step's text a second time.
			if (this.hasPendingTextMessage) {
				this.hasPendingTextMessage = false;
				this.textDeltas.push(CURSOR_TEXT_MESSAGE_SEPARATOR);
				if (this.liveRun) {
					cursorLiveRuns.queueEvent(this.liveRun, { type: "text-completed" });
				} else {
					this.contentEmitter.completeTextMessage();
				}
			}
			return;
		}
		if (stepType !== "toolCall") {
			return;
		}
		const rawStepToolCall = getField(stepEnvelope, "message");
		if (rawStepToolCall === undefined || rawStepToolCall === null) {
			return;
		}
		const stepId =
			getField(stepEnvelope, "id") ?? getField(rawStepToolCall, "id") ?? getField(rawStepToolCall, "callId");
		const resolution = resolveCursorToolCompletion({
			source: "step",
			callId: stepId,
			toolCall: rawStepToolCall,
			liveRun: this.liveRun,
			ledger: this.ledger,
			shellOutput: this.shellOutput,
			onClearStartedCallId: (callId) => {
				this.lifecycleEmitter.cancel(callId);
				this.shellOutput.onShellToolCleared(callId);
			},
		});
		if (resolution.action === "ignore-bridge") {
			this.displayRouter.recordIgnoreBridgeDecision(resolution.identity, getToolName(rawStepToolCall), "step");
			return;
		}
		const modelCall = this.recordStepModelCall(stepId, rawStepToolCall, resolution.matchedStartedCallId);
		this.handleCompletedToolCall(resolution.toolCall, {
			identity: resolution.identity,
			source: resolution.source,
			modelCall,
		});
		if (
			resolution.matchedStartedCallId !== undefined &&
			resolution.matchedStartedCallId.length > 0 &&
			resolution.matchedStartedCallId !== stepId
		) {
			this.ledger.recordCompletedIdentity(getCursorToolCallIdentity(resolution.matchedStartedCallId));
		}
	}

	handleTranscriptCompletedToolCalls(toolCalls: readonly { identity: string; toolCall: unknown }[]): void {
		for (const { identity, toolCall } of toolCalls) {
			this.handleCompletedToolCall(toolCall, { identity, source: "transcript" });
		}
	}

	private handleCompletedToolCall(
		toolCall: unknown,
		options: {
			identity?: string | undefined;
			source?: "started" | "fallback" | "transcript" | undefined;
			modelCall?: CursorLiveToolModelCall | undefined;
		} = {},
	): void {
		const { identity, source } = options;
		if (identity !== undefined && identity.length > 0 && this.ledger.hasCompletedIdentity(identity)) {
			if (this.debugRecorder) {
				this.displayRouter.recordDuplicateSkip(getCursorPiToolDisplayName(toolCall), {
					identity,
					source,
					reason: "identity-already-completed",
				});
			}
			return;
		}
		const prepared = prepareCursorToolDisplay(toolCall, { cwd: this.cwd });
		const { display } = prepared;
		const fingerprint = getToolFingerprint({
			toolName: display.toolName,
			args: display.args,
			result: display.result,
		});
		const duplicateReason = this.ledger.duplicateFingerprintReason({ source, fingerprint });
		if (duplicateReason !== undefined && duplicateReason.length > 0) {
			this.displayRouter.recordDuplicateSkip(display.toolName, { identity, source, reason: duplicateReason });
			return;
		}
		this.ledger.recordCompletedTool({ identity, source, fingerprint });

		const action = this.displayRouter.routeCompletedToolCall(prepared, options);
		if (action) {
			this.displayRouter.emitDisplayAction(action, options.modelCall);
		}
	}
}
