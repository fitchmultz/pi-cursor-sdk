import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	isNativeCursorToolName,
	NATIVE_CURSOR_TOOL_NAMES,
	type NativeCursorToolName,
} from "./cursor-native-tool-names.js";
import { isCursorModel } from "./cursor-model.js";
import { registerCursorModelLifecycle, type CursorModelLifecycleExtensionApi } from "./cursor-model-lifecycle.js";
import {
	isCursorNativeToolDisplayRequested,
	isCursorNativeToolRegistrationRequested,
	NATIVE_CURSOR_TOOL_DISPLAY_ENV,
	readBooleanEnv,
	getCursorNativeToolDisplayState,
	registerCursorNativeToolDisplayState,
	setCursorNativeToolDisplayRuntimeRequested,
} from "./cursor-native-tool-display-state.js";
import { registerNativeCursorTool } from "./cursor-native-tool-display-tools.js";

type CursorNativeToolRegistryApi = Pick<
	ExtensionAPI,
	"getActiveTools" | "getAllTools" | "getSettings" | "registerTool" | "setActiveTools"
>;

export type CursorNativeToolDisplayExtensionApi = CursorNativeToolRegistryApi &
	CursorModelLifecycleExtensionApi &
	Parameters<typeof registerCursorNativeToolDisplayState>[0];

// Pi filters getAllTools even after registration; new/reloaded extensions receive a new API.
const filteredRegistrations = new WeakMap<CursorNativeToolRegistryApi, Set<NativeCursorToolName>>();

function hasNonBuiltinTool(pi: Pick<ExtensionAPI, "getAllTools">, toolName: NativeCursorToolName): boolean {
	const existingTool = pi.getAllTools().find((tool) => tool.name === toolName);
	return existingTool !== undefined && existingTool.sourceInfo.source !== "builtin";
}

type NativeRegistrationContext = Pick<ExtensionContext, "mode" | "model"> & {
	ui: Pick<ExtensionContext["ui"], "notify">;
};

function registerNativeCursorToolsFromSet(
	pi: CursorNativeToolRegistryApi,
	toolNames: readonly NativeCursorToolName[],
	getCwd: () => string,
): NativeCursorToolName[] {
	const state = getCursorNativeToolDisplayState(pi);
	const { registeredNativeToolSources, skippedNativeToolNames } = state;
	let filteredToolNames = filteredRegistrations.get(pi);
	if (!filteredToolNames) {
		filteredToolNames = new Set();
		filteredRegistrations.set(pi, filteredToolNames);
	}
	const newlySkippedToolNames: NativeCursorToolName[] = [];
	const activeToolNames = new Set(pi.getActiveTools());
	for (const toolName of toolNames) {
		if (registeredNativeToolSources.has(toolName) || filteredToolNames.has(toolName)) {
			continue;
		}
		if (hasNonBuiltinTool(pi, toolName)) {
			if (!skippedNativeToolNames.has(toolName)) {
				skippedNativeToolNames.add(toolName);
				newlySkippedToolNames.push(toolName);
			}
			continue;
		}
		registerNativeCursorTool(pi, toolName, getCwd, state);
		const registeredTool = pi.getAllTools().find((tool) => tool.name === toolName);
		if (registeredTool) {
			registeredNativeToolSources.set(toolName, registeredTool.sourceInfo);
		} else {
			filteredToolNames.add(toolName);
		}
	}
	// Older hosts and Pi's allowlist refresh can activate definitions on registration.
	// Preserve the existing loadout even if the host overrides defaultActive.
	if (pi.getActiveTools().some((toolName) => !activeToolNames.has(toolName))) {
		pi.setActiveTools([...activeToolNames]);
	}
	return newlySkippedToolNames;
}

function notifySkippedNativeCursorToolsIfNeeded(
	ctx: NativeRegistrationContext,
	skippedToolNames: readonly NativeCursorToolName[],
): void {
	if (skippedToolNames.length === 0 || readBooleanEnv(NATIVE_CURSOR_TOOL_DISPLAY_ENV) !== true || ctx.mode !== "tui") {
		return;
	}
	ctx.ui.notify(
		`Cursor native tool replay skipped for ${skippedToolNames.join(", ")} because another extension already provides ${skippedToolNames.length === 1 ? "that tool" : "those tools"}. Cursor will use scrubbed activity transcripts for skipped tools.`,
		"warning",
	);
}

function ensureNativeCursorToolsForModel(
	pi: CursorNativeToolRegistryApi,
	ctx: NativeRegistrationContext,
	getCwd: () => string,
): void {
	const { registeredNativeToolSources } = getCursorNativeToolDisplayState(pi);
	const currentTools = pi.getAllTools();
	for (const [toolName, sourceInfo] of registeredNativeToolSources) {
		if (!currentTools.some((tool) => tool.name === toolName && tool.sourceInfo === sourceInfo)) {
			registeredNativeToolSources.delete(toolName);
		}
	}
	const requested = isCursorNativeToolRegistrationRequested(ctx.mode);
	setCursorNativeToolDisplayRuntimeRequested(requested, pi);
	if (requested && isCursorModel(ctx.model)) {
		const skippedToolNames = registerNativeCursorToolsFromSet(pi, NATIVE_CURSOR_TOOL_NAMES, getCwd);
		notifySkippedNativeCursorToolsIfNeeded(ctx, skippedToolNames);
	}
}

export function registerCursorNativeToolDisplay(pi: CursorNativeToolDisplayExtensionApi): void {
	registerCursorNativeToolDisplayState(pi);
	let cwd = process.cwd();
	registerCursorModelLifecycle(pi, (ctx) => {
		cwd = ctx.cwd;
		ensureNativeCursorToolsForModel(pi, ctx, () => cwd);
	});
}

export { isNativeCursorToolName, isCursorNativeToolDisplayRequested };
