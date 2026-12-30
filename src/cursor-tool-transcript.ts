import { asRecord, getString } from "./cursor-record-utils.js";
import { normalizeCursorToolName } from "./cursor-tool-presentation-registry.js";
import {
	buildCursorPiToolDisplayFromSpec,
	formatCursorToolTranscriptFromSpec,
	getCursorDisplayToolName,
	type ToolDisplayContext,
} from "./cursor-transcript-tool-specs.js";
import {
	getToolArgs,
	getToolName,
	getToolResult,
	normalizeResult,
	readFilePreview,
	type CursorPiToolDisplay,
	type TranscriptOptions,
} from "./cursor-transcript-utils.js";
import { resolveTranscriptToolName } from "./cursor-web-tool-activity.js";

export type { CursorPiToolDisplay } from "./cursor-transcript-utils.js";
export type { ToolDisplayContext } from "./cursor-transcript-tool-specs.js";

function getToolDisplayInput(toolCall: unknown) {
	const rawName = getToolName(toolCall);
	const args = getToolArgs(toolCall);
	return { rawName, name: resolveTranscriptToolName(rawName, args), args };
}

export function getCursorPiToolDisplayName(toolCall: unknown): string {
	return getCursorDisplayToolName(getToolDisplayInput(toolCall));
}

function buildToolDisplayContext(toolCall: unknown, options: TranscriptOptions): ToolDisplayContext {
	const input = getToolDisplayInput(toolCall);
	const result = normalizeResult(getToolResult(toolCall));
	const path = input.args["path"];
	// Snapshot once, before the native display and transcript apply their separate limits.
	const localReadPreview =
		input.name === "read" &&
		result.status !== "error" &&
		typeof path === "string" &&
		path.length > 0 &&
		(getString(asRecord(result.value), "content") ?? "").length === 0
			? readFilePreview(path, options)
			: undefined;
	return { ...input, result, options, localReadPreview };
}

export interface PreparedCursorToolDisplay {
	toolCall: unknown;
	display: ReturnType<typeof buildCursorPiToolDisplayFromSpec>;
	formatTranscript: () => string;
}

export function prepareCursorToolDisplay(
	toolCall: unknown,
	options: TranscriptOptions = {},
): PreparedCursorToolDisplay {
	const context = buildToolDisplayContext(toolCall, options);
	return {
		toolCall,
		display: buildCursorPiToolDisplayFromSpec(context),
		formatTranscript: () => formatCursorToolTranscriptFromSpec(context),
	};
}

export function formatCursorToolTranscript(toolCall: unknown, options: TranscriptOptions = {}): string {
	return formatCursorToolTranscriptFromSpec(buildToolDisplayContext(toolCall, options));
}

export function buildCursorPiToolDisplay(toolCall: unknown, options: TranscriptOptions = {}): CursorPiToolDisplay {
	return buildCursorPiToolDisplayFromSpec(buildToolDisplayContext(toolCall, options));
}

export function getCursorCreatePlanText(toolCall: unknown): string | undefined {
	const name = normalizeCursorToolName(getToolName(toolCall));
	if (name !== "createPlan") {
		return undefined;
	}
	const args = getToolArgs(toolCall);
	const result = normalizeResult(getToolResult(toolCall));
	const plan = getString(args, "plan") ?? getString(asRecord(result.value), "plan");
	const trimmed = plan?.trim();
	return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}
