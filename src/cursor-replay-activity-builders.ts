import type {
	CursorReplayGenerateImageSummaryArgs,
	CursorReplayMcpSummaryArgs,
	CursorReplayPathSummaryArgs,
	CursorReplayPlanSummaryArgs,
	CursorReplayReadLintsSummaryArgs,
	CursorReplayRecordScreenSummaryArgs,
	CursorReplaySemSearchSummaryArgs,
	CursorReplayTaskSummaryArgs,
	CursorReplayTodoSummaryArgs,
	CursorReplayWebFetchSummaryArgs,
	CursorReplayWebSearchSummaryArgs,
} from "./cursor-replay-summary-args.js";
import type { CursorReplayGenerateImageDetailFields } from "./cursor-replay-tool-details.js";
import { asRecord, getArray, getNumber, getString } from "./cursor-record-utils.js";
import { firstNonEmptyLine, formatDisplayPath, truncateArg } from "./cursor-transcript-utils.js";
import {
	collectTaskText,
	getGenerateImageDisplayPath,
	getGenerateImagePath,
	readMcpDisplayResult,
	getReadLintDiagnostics,
	getReadLintPaths,
	getTodoItems,
	getTodoTotalCount,
	inferImageMimeType,
} from "./cursor-tool-result-display-readers.js";
import { extractWebFetchTarget, extractWebSearchQuery } from "./cursor-web-tool-args.js";
import {
	formatCursorTaskAgentId,
	formatCursorTaskKind,
	getCursorTaskDescription,
	getCursorTaskPresentationMode,
	readCursorTaskMetadata,
} from "./cursor-task-presentation.js";

export interface CursorReplayActivityBuildContext {
	args: Record<string, unknown>;
	result: { status: string | undefined; value: unknown; error: unknown };
	options: { cwd?: string };
}

export function buildDeleteReplaySummaryArgs({
	args,
	options,
}: CursorReplayActivityBuildContext): CursorReplayPathSummaryArgs {
	const displayPath = typeof args["path"] === "string" ? formatDisplayPath(args["path"], options.cwd) : undefined;
	return displayPath !== undefined && displayPath.length > 0 ? { path: displayPath } : {};
}

export function buildDeleteReplayDetailFields({ args, result, options }: CursorReplayActivityBuildContext): {
	path?: string | undefined;
	fileSize?: number | undefined;
} {
	const displayPath = typeof args["path"] === "string" ? formatDisplayPath(args["path"], options.cwd) : undefined;
	const value = asRecord(result.value);
	return {
		path: displayPath,
		fileSize: getNumber(value, "fileSize"),
	};
}

export function buildReadLintsReplaySummaryArgs({
	args,
	result,
	options,
}: CursorReplayActivityBuildContext): CursorReplayReadLintsSummaryArgs {
	const paths = getReadLintPaths(args, result, options);
	const diagnosticCount = getReadLintDiagnostics(result, options).length;
	return {
		...(paths.length > 0 ? { paths } : {}),
		...(paths.length === 1 ? { path: paths[0] } : {}),
		...(paths.length > 0 ? { diagnosticCount } : {}),
	};
}

export function buildTodoReplaySummaryArgs(
	args: Record<string, unknown>,
	result: CursorReplayActivityBuildContext["result"],
): CursorReplayTodoSummaryArgs {
	const todos = getTodoItems(args, result);
	const totalCount = getTodoTotalCount(args, result, todos);
	const completedCount = todos.filter((todo) => todo.status === "completed").length;
	const inProgressCount = todos.filter((todo) => todo.status === "inProgress").length;
	const pendingCount = todos.filter((todo) => todo.status === "pending").length;
	return todos.length > 0 ? { totalCount, completedCount, inProgressCount, pendingCount } : { totalCount };
}

export function buildCreatePlanReplaySummaryArgs({
	args,
	result,
}: CursorReplayActivityBuildContext): CursorReplayPlanSummaryArgs {
	const plan = getString(args, "plan") ?? getString(asRecord(result.value) ?? {}, "plan");
	const planTitle = plan !== undefined && plan.length > 0 ? firstNonEmptyLine(plan) : undefined;
	return {
		...buildTodoReplaySummaryArgs(args, result),
		...(planTitle !== undefined && planTitle.length > 0 ? { planTitle: truncateArg(planTitle) } : {}),
	};
}

function buildTaskReplayMetadataFields(
	metadata: ReturnType<typeof readCursorTaskMetadata>,
	displayAgentId: string | undefined,
): Partial<CursorReplayTaskSummaryArgs> {
	return {
		...(metadata.subagentName !== undefined && metadata.subagentName.length > 0
			? { subagentName: truncateArg(metadata.subagentName) }
			: {}),
		...(metadata.subagentKind !== undefined && metadata.subagentKind.length > 0
			? { subagentKind: truncateArg(formatCursorTaskKind(metadata.subagentKind) ?? metadata.subagentKind) }
			: {}),
		...(metadata.model !== undefined && metadata.model.length > 0 ? { model: truncateArg(metadata.model) } : {}),
		...(displayAgentId !== undefined && displayAgentId.length > 0 ? { agentId: truncateArg(displayAgentId) } : {}),
		...(metadata.isBackground === true ? { isBackground: true } : {}),
	};
}

export function buildTaskReplaySummaryArgs({
	args,
	result,
	options,
}: CursorReplayActivityBuildContext): CursorReplayTaskSummaryArgs {
	const description = getCursorTaskDescription(args, result.value);
	const preview = firstNonEmptyLine(collectTaskText(result, options));
	const metadata = readCursorTaskMetadata(args, result.value);
	const displayAgentId = formatCursorTaskAgentId(metadata.agentId);
	return {
		description: truncateArg(description),
		...(preview !== undefined && preview.length > 0 ? { preview: truncateArg(preview) } : {}),
		...(getCursorTaskPresentationMode() === "subagent-meta"
			? buildTaskReplayMetadataFields(metadata, displayAgentId)
			: {}),
	};
}

export function buildGenerateImageReplaySummaryArgs({
	args,
	result,
	options,
}: CursorReplayActivityBuildContext): CursorReplayGenerateImageSummaryArgs {
	const prompt = getString(args, "prompt") ?? getString(args, "description") ?? "image";
	const imageDisplayPath = getGenerateImageDisplayPath(args, result, options);
	return {
		prompt: truncateArg(prompt),
		...(imageDisplayPath !== undefined && imageDisplayPath.length > 0 ? { path: imageDisplayPath } : {}),
	};
}

export function buildMcpReplaySummaryArgs({
	args,
	result,
}: CursorReplayActivityBuildContext): CursorReplayMcpSummaryArgs {
	const toolName = getString(args, "toolName") ?? "mcp";
	const preview = readMcpDisplayResult(result).preview;
	return {
		toolName: truncateArg(toolName),
		...(preview !== undefined && preview.length > 0 ? { preview } : {}),
	};
}

export function buildSemSearchReplaySummaryArgs({
	args,
}: CursorReplayActivityBuildContext): CursorReplaySemSearchSummaryArgs {
	const query = getString(args, "query") ?? "semantic search";
	const targetDirectories = (getArray(args, "targetDirectories") ?? []).filter(
		(entry): entry is string => typeof entry === "string",
	);
	return {
		query: truncateArg(query),
		...(targetDirectories.length > 0 ? { targetDirectories } : {}),
	};
}

export function buildRecordScreenReplaySummaryArgs({
	args,
	result,
	options,
}: CursorReplayActivityBuildContext): CursorReplayRecordScreenSummaryArgs {
	const mode = getString(args, "mode");
	const value = asRecord(result.value) ?? {};
	const path = getString(value, "path");
	const recordingDurationMs = getNumber(value, "recordingDurationMs");
	return {
		...(mode !== undefined && mode.length > 0 ? { mode } : {}),
		...(path !== undefined && path.length > 0 ? { path: formatDisplayPath(path, options.cwd) } : {}),
		...(recordingDurationMs !== undefined ? { recordingDurationMs } : {}),
	};
}

export function buildWebSearchReplaySummaryArgs({
	args,
}: CursorReplayActivityBuildContext): CursorReplayWebSearchSummaryArgs {
	const query = extractWebSearchQuery(args);
	return query !== undefined && query.length > 0 ? { query: truncateArg(query) } : {};
}

export function buildWebFetchReplaySummaryArgs({
	args,
}: CursorReplayActivityBuildContext): CursorReplayWebFetchSummaryArgs {
	const url = extractWebFetchTarget(args);
	return url !== undefined && url.length > 0 ? { url: truncateArg(url) } : {};
}

export function buildGenerateImageReplayDetailFields(
	context: CursorReplayActivityBuildContext,
	contentText: string,
): CursorReplayGenerateImageDetailFields {
	const { args, result, options } = context;
	const imagePath = getGenerateImagePath(args, result);
	const imageDisplayPath = getGenerateImageDisplayPath(args, result, options);
	return {
		imagePath,
		imageDisplayPath,
		imageMimeType: inferImageMimeType(imagePath),
		expandedText: contentText,
	};
}
