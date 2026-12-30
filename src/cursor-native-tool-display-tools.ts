import { homedir } from "node:os";
import { join } from "node:path";
import {
	createBashToolDefinition,
	defineTool,
	createEditToolDefinition,
	createFindToolDefinition,
	createGrepToolDefinition,
	createLsToolDefinition,
	createReadToolDefinition,
	createWriteToolDefinition,
	type ExtensionAPI,
	type ToolDefinition,
	type ToolsOptions,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import type { TSchema } from "typebox";
import { asRecord } from "./cursor-record-utils.js";
import {
	BUILTIN_NATIVE_CURSOR_TOOL_NAMES,
	type BuiltinNativeCursorToolName,
	type NativeCursorToolName,
} from "./cursor-native-tool-names.js";
import { isCursorReplayToolName } from "./cursor-tool-presentation-registry.js";
import {
	createCursorReplayOnlyToolDefinition,
	type CursorReplayToolDetails,
	isCursorReplayNativeEditDetails,
	isCursorReplayNativeWriteDetails,
	parseCursorReplayToolDetails,
	renderCursorReplayResult,
	renderNativeLookingCursorFileMutationCall,
	renderNativeLookingCursorReadReplayResult,
} from "./cursor-native-tool-display-replay.js";
import {
	consumeCursorNativeToolDisplay,
	isCursorReplayToolCallId,
	type CursorNativeToolDisplayState,
} from "./cursor-native-tool-display-state.js";

type AnyToolDefinition = ToolDefinition<TSchema, unknown, unknown>;
type RenderCall = NonNullable<AnyToolDefinition["renderCall"]>;
type RenderResult = NonNullable<AnyToolDefinition["renderResult"]>;
type NativeReplayStrategy = {
	createDefinition: (cwd: string, options?: ToolsOptions) => AnyToolDefinition;
	renderReplayCall?: (
		args: Parameters<RenderCall>[0],
		theme: Parameters<RenderCall>[1],
		context: Parameters<RenderCall>[2],
		renderBase: () => ReturnType<RenderCall>,
	) => ReturnType<RenderCall>;
	renderReplayResult?: (
		result: Parameters<RenderResult>[0],
		options: Parameters<RenderResult>[1],
		theme: Parameters<RenderResult>[2],
		context: Parameters<RenderResult>[3],
		renderBase: () => ReturnType<RenderResult>,
	) => ReturnType<RenderResult>;
};

function emptyText(): Text {
	return new Text("", 0, 0);
}

function renderReadReplayCall(
	args: Parameters<RenderCall>[0],
	theme: Parameters<RenderCall>[1],
	context: Parameters<RenderCall>[2],
	renderBase: () => ReturnType<RenderCall>,
): ReturnType<RenderCall> {
	const rendered = renderBase();
	if (asRecord(args)?.["localReadPreview"] !== true || context.expanded) {
		return rendered;
	}
	const baseText = rendered.render(120).join("\n").trimEnd();
	const labeled = `${baseText}${theme.fg("muted", " · local file preview")}`;
	if (rendered instanceof Text) {
		rendered.setText(labeled);
		return rendered;
	}
	return new Text(labeled, 0, 0);
}

function renderReadReplayResult(
	result: Parameters<RenderResult>[0],
	options: Parameters<RenderResult>[1],
	theme: Parameters<RenderResult>[2],
	context: Parameters<RenderResult>[3],
	renderBase: () => ReturnType<RenderResult>,
): ReturnType<RenderResult> {
	return renderNativeLookingCursorReadReplayResult(result, options, theme, context, renderBase);
}

function renderEditReplayResult(
	result: Parameters<RenderResult>[0],
	options: Parameters<RenderResult>[1],
	theme: Parameters<RenderResult>[2],
	context: Parameters<RenderResult>[3],
	renderBase: () => ReturnType<RenderResult>,
): ReturnType<RenderResult> {
	const details = parseCursorReplayToolDetails(result.details);
	return details && isCursorReplayNativeEditDetails(details)
		? renderCursorReplayResult(result, options, theme, context, context.isError)
		: renderBase();
}

function renderWriteReplayResult(
	result: Parameters<RenderResult>[0],
	options: Parameters<RenderResult>[1],
	theme: Parameters<RenderResult>[2],
	context: Parameters<RenderResult>[3],
	renderBase: () => ReturnType<RenderResult>,
): ReturnType<RenderResult> {
	const details = parseCursorReplayToolDetails(result.details);
	return details && isCursorReplayNativeWriteDetails(details)
		? renderCursorReplayResult(result, options, theme, context, context.isError)
		: renderBase();
}

const NATIVE_CURSOR_TOOL_STRATEGIES: Record<BuiltinNativeCursorToolName, NativeReplayStrategy> = {
	read: {
		createDefinition: (cwd, options) => defineTool(createReadToolDefinition(cwd, options?.read)),
		renderReplayCall: renderReadReplayCall,
		renderReplayResult: renderReadReplayResult,
	},
	bash: { createDefinition: (cwd, options) => defineTool(createBashToolDefinition(cwd, options?.bash)) },
	edit: {
		createDefinition: (cwd) => defineTool(createEditToolDefinition(cwd)),
		renderReplayCall: (args, theme, context) =>
			renderNativeLookingCursorFileMutationCall("edit", asRecord(args), theme, context.isPartial),
		renderReplayResult: renderEditReplayResult,
	},
	write: {
		createDefinition: (cwd) => defineTool(createWriteToolDefinition(cwd)),
		renderReplayCall: (args, theme, context) =>
			renderNativeLookingCursorFileMutationCall("write", asRecord(args), theme, context.isPartial),
		renderReplayResult: renderWriteReplayResult,
	},
	grep: { createDefinition: (cwd) => defineTool(createGrepToolDefinition(cwd)) },
	find: { createDefinition: (cwd) => defineTool(createFindToolDefinition(cwd)) },
	ls: { createDefinition: (cwd) => defineTool(createLsToolDefinition(cwd)) },
};

function getNativeReplayStrategy(toolName: string): NativeReplayStrategy | undefined {
	const builtin = BUILTIN_NATIVE_CURSOR_TOOL_NAMES.find((name) => name === toolName);
	return builtin === undefined ? undefined : NATIVE_CURSOR_TOOL_STRATEGIES[builtin];
}

type CursorNativeReplayDetails =
	| CursorReplayToolDetails
	| (Record<string, unknown> & { localReadPreview: true })
	| undefined;

function replayDetails(value: unknown): CursorNativeReplayDetails {
	const record = asRecord(value);
	if (record?.["localReadPreview"] === true) {
		return { ...record, localReadPreview: true };
	}
	return parseCursorReplayToolDetails(value);
}

export function wrapNativeCursorTool<TParams extends TSchema, TDetails, TState>(
	definition: ToolDefinition<TParams, TDetails, TState>,
	getCurrentDefinition: () => ToolDefinition<TParams, TDetails, TState>,
	state: CursorNativeToolDisplayState,
): ToolDefinition<TParams, TDetails | CursorNativeReplayDetails, TState> {
	const strategy = getNativeReplayStrategy(definition.name);
	// Pi registers one definition for native results and independent recorded replay details.
	return {
		...definition,
		defaultActive: false,
		async execute(toolCallId, params, signal, onUpdate, ctx) {
			const cursorDisplay = consumeCursorNativeToolDisplay(toolCallId, state, definition.name);
			if (cursorDisplay) {
				if (cursorDisplay.isError) {
					const text = cursorDisplay.result.content
						.map((entry) => entry.text)
						.filter((entry) => entry !== "")
						.join("\n");
					throw new Error(text !== "" ? text : "Cursor tool replay failed");
				}
				return {
					content: cursorDisplay.result.content,
					details: replayDetails(cursorDisplay.result.details),
					terminate: cursorDisplay.terminate ?? true,
				};
			}
			if (isCursorReplayToolCallId(toolCallId)) {
				throw new Error(
					`No recorded Cursor ${definition.name} result was available. This replay-only call does not execute work.`,
				);
			}
			return getCurrentDefinition().execute(toolCallId, params, signal, onUpdate, ctx);
		},
		renderCall(args, theme, context) {
			const currentRenderCall = getCurrentDefinition().renderCall;
			const renderBase = () => currentRenderCall?.(args, theme, context) ?? emptyText();
			const isReplayCall = typeof context.toolCallId === "string" && isCursorReplayToolCallId(context.toolCallId);
			if (isReplayCall && strategy?.renderReplayCall) {
				return strategy.renderReplayCall(args, theme, context, renderBase);
			}
			return renderBase();
		},
		renderResult(result, options, theme, context) {
			const currentDefinition: ToolDefinition<TParams, TDetails | CursorNativeReplayDetails, TState> =
				defineTool(getCurrentDefinition());
			const currentRenderResult = currentDefinition.renderResult;
			const renderBase = () => currentRenderResult?.(result, options, theme, context) ?? emptyText();
			const isReplayCall = typeof context.toolCallId === "string" && isCursorReplayToolCallId(context.toolCallId);
			if (isReplayCall && strategy?.renderReplayResult) {
				return strategy.renderReplayResult(result, options, theme, context, renderBase);
			}
			return renderBase();
		},
	};
}

export function createNativeCursorToolDefinition(
	toolName: NativeCursorToolName,
	cwd: string,
	options?: ToolsOptions,
): AnyToolDefinition {
	const strategy = getNativeReplayStrategy(toolName);
	if (strategy) {
		return strategy.createDefinition(cwd, options);
	}
	if (isCursorReplayToolName(toolName)) {
		return defineTool(createCursorReplayOnlyToolDefinition(toolName));
	}
	throw new Error(`Unsupported Cursor native replay tool: ${toolName}`);
}

function expandShellPath(path: string | undefined): string | undefined {
	if (path === "~") {
		return homedir();
	}
	if (path?.startsWith("~/") === true || (process.platform === "win32" && path?.startsWith("~\\") === true)) {
		return join(homedir(), path.slice(2));
	}
	return path;
}

export function registerNativeCursorTool(
	pi: Pick<ExtensionAPI, "registerTool" | "getSettings">,
	toolName: NativeCursorToolName,
	getCwd: () => string,
	state: CursorNativeToolDisplayState,
): void {
	const getDefinition = () => {
		const cwd = getCwd();
		if (toolName !== "bash" && toolName !== "read") {
			return createNativeCursorToolDefinition(toolName, cwd);
		}
		const settings = pi.getSettings();
		const shellPath = expandShellPath(settings.shellPath);
		const options: ToolsOptions = {
			read: { autoResizeImages: settings.images?.autoResize ?? true },
			bash: {
				...(shellPath !== undefined ? { shellPath } : {}),
				...(settings.shellCommandPrefix !== undefined ? { commandPrefix: settings.shellCommandPrefix } : {}),
			},
		};
		return createNativeCursorToolDefinition(toolName, cwd, options);
	};
	pi.registerTool(wrapNativeCursorTool(getDefinition(), getDefinition, state));
}
