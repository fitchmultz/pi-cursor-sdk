import { homedir } from "node:os";
import { join } from "node:path";
import {
	createBashToolDefinition,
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
import type { BuiltinNativeCursorToolName, NativeCursorToolName } from "./cursor-native-tool-names.js";
import { isCursorReplayToolName } from "./cursor-tool-presentation-registry.js";
import {
	createCursorReplayOnlyToolDefinition,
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
	if ((args as Record<string, unknown>).localReadPreview !== true || context.expanded) {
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
	return renderNativeLookingCursorReadReplayResult(
		result,
		options,
		theme,
		context as Parameters<typeof renderNativeLookingCursorReadReplayResult>[3],
		renderBase,
	);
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
		? renderCursorReplayResult(
				result,
				options,
				theme,
				context as Parameters<typeof renderCursorReplayResult>[3],
				context.isError,
			)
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
		? renderCursorReplayResult(
				result,
				options,
				theme,
				context as Parameters<typeof renderCursorReplayResult>[3],
				context.isError,
			)
		: renderBase();
}

const NATIVE_CURSOR_TOOL_STRATEGIES: Record<BuiltinNativeCursorToolName, NativeReplayStrategy> = {
	read: {
		createDefinition: (cwd, options) => createReadToolDefinition(cwd, options?.read) as AnyToolDefinition,
		renderReplayCall: renderReadReplayCall,
		renderReplayResult: renderReadReplayResult,
	},
	bash: { createDefinition: (cwd, options) => createBashToolDefinition(cwd, options?.bash) as AnyToolDefinition },
	edit: {
		createDefinition: (cwd) => createEditToolDefinition(cwd) as AnyToolDefinition,
		renderReplayCall: (args, theme, context) =>
			renderNativeLookingCursorFileMutationCall("edit", args as Record<string, unknown>, theme, context.isPartial),
		renderReplayResult: renderEditReplayResult,
	},
	write: {
		createDefinition: (cwd) => createWriteToolDefinition(cwd) as AnyToolDefinition,
		renderReplayCall: (args, theme, context) =>
			renderNativeLookingCursorFileMutationCall("write", args as Record<string, unknown>, theme, context.isPartial),
		renderReplayResult: renderWriteReplayResult,
	},
	grep: { createDefinition: (cwd) => createGrepToolDefinition(cwd) as AnyToolDefinition },
	find: { createDefinition: (cwd) => createFindToolDefinition(cwd) as AnyToolDefinition },
	ls: { createDefinition: (cwd) => createLsToolDefinition(cwd) as AnyToolDefinition },
};

function getNativeReplayStrategy(toolName: string): NativeReplayStrategy | undefined {
	return Object.hasOwn(NATIVE_CURSOR_TOOL_STRATEGIES, toolName)
		? NATIVE_CURSOR_TOOL_STRATEGIES[toolName as BuiltinNativeCursorToolName]
		: undefined;
}

export function wrapNativeCursorTool<TParams extends TSchema, TDetails, TState>(
	definition: ToolDefinition<TParams, TDetails, TState>,
	getCurrentDefinition: () => ToolDefinition<TParams, TDetails, TState>,
	state: CursorNativeToolDisplayState,
): ToolDefinition<TParams, TDetails, TState> {
	const strategy = getNativeReplayStrategy(definition.name);
	return {
		...definition,
		defaultActive: false,
		async execute(toolCallId, params, signal, onUpdate, ctx) {
			const cursorDisplay = consumeCursorNativeToolDisplay(toolCallId, state, definition.name);
			if (cursorDisplay) {
				if (cursorDisplay.isError) {
					const text = cursorDisplay.result.content
						.map((entry) => (entry.type === "text" ? entry.text : undefined))
						.filter((entry): entry is string => Boolean(entry))
						.join("\n");
					throw new Error(text || "Cursor tool replay failed");
				}
				return {
					content: cursorDisplay.result.content,
					details: cursorDisplay.result.details as TDetails,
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
				return strategy.renderReplayCall(args, theme, context, renderBase) as ReturnType<
					NonNullable<ToolDefinition<TParams, TDetails, TState>["renderCall"]>
				>;
			}
			return renderBase();
		},
		renderResult(result, options, theme, context) {
			const currentRenderResult = getCurrentDefinition().renderResult;
			const renderBase = () => currentRenderResult?.(result, options, theme, context) ?? emptyText();
			const isReplayCall = typeof context.toolCallId === "string" && isCursorReplayToolCallId(context.toolCallId);
			if (isReplayCall && strategy?.renderReplayResult) {
				return strategy.renderReplayResult(result, options, theme, context, renderBase) as ReturnType<
					NonNullable<ToolDefinition<TParams, TDetails, TState>["renderResult"]>
				>;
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
		return createCursorReplayOnlyToolDefinition(toolName) as ToolDefinition<TSchema, unknown, unknown>;
	}
	throw new Error(`Unsupported Cursor native replay tool: ${toolName}`);
}

function expandShellPath(path: string | undefined): string | undefined {
	if (path === "~") {
		return homedir();
	}
	if (path?.startsWith("~/") || (process.platform === "win32" && path?.startsWith("~\\"))) {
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
