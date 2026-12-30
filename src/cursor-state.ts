import type { AgentModeOption } from "@cursor/sdk";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { fuzzyFilter, type AutocompleteItem } from "@earendil-works/pi-tui";
import {
	CURSOR_HOST_TOOL_MANIFEST_SUMMARY,
	CURSOR_TOOL_MANIFEST_ENV,
	resolveCursorToolManifestEnabled,
} from "./cursor-tool-manifest.js";
import {
	getCursorSessionAgentCleanupArgumentCompletions,
	runCursorSessionAgentCleanupCommand,
} from "./cursor-session-agent-cleanup.js";
import {
	CURSOR_HTTP1_ENTRY_TYPE,
	isCursorHttp1EntryData,
	setCursorHttp1GlobalPreferenceAuthoritative,
	setStoredCursorHttp1Enabled,
	type CursorHttp1EntryData,
} from "./cursor-http1.js";
import {
	buildCursorPiToolBridgeSnapshot,
	CURSOR_PI_TOOL_BRIDGE_ENV,
	resolveCursorPiToolBridgeBuiltinsEnabled,
	resolveCursorPiToolBridgeEnabled,
} from "./cursor-pi-tool-bridge-snapshot.js";
import { CURSOR_PI_TOOL_BRIDGE_DEBUG_ENV } from "./cursor-pi-tool-bridge-diagnostics.js";
import {
	CURSOR_SETTING_SOURCES_ENV,
	DEFAULT_CURSOR_SETTING_SOURCES,
	resolveCursorSettingSources,
} from "./cursor-setting-sources.js";
import { parseEnvBoolean } from "./cursor-env-boolean.js";
import { isCursorModel } from "./cursor-model.js";
import { registerCursorModelLifecycle } from "./cursor-model-lifecycle.js";
import { asRecord } from "./cursor-record-utils.js";
import { getCursorSessionScopeSnapshot, getCursorSessionScopeKey } from "./cursor-session-scope.js";
import {
	cursorSettingsScopeForContext,
	getCursorSessionSettings,
	registerCursorSessionSettings,
	resetCursorSessionSettingsForTests,
	saveCursorPreference,
	type CursorPreferenceSaveOutcome,
} from "./cursor-session-settings.js";
import { refreshSessionCursorAgentConfig } from "./cursor-session-agent.js";
import { getCursorModelMetadata } from "./model-discovery.js";
import {
	getCursorSdkUserConfigPath,
	loadCursorSdkUserConfig,
	mergeCursorSdkConfigForUpdate,
	updateCursorSdkConfig,
} from "./cursor-config-file.js";
import {
	cursorFastDefaultsFromConfig,
	resolveCursorFastDefault,
	resolveCursorLocalStoreRoot,
} from "./cursor-config.js";
import {
	formatCursorStatus,
	registerCursorCloudRuntimeControls,
	resetCursorRuntimeStateForTests,
	resolveCursorStatusRuntime,
	restoreCursorCliState,
	restoreSessionCursorRuntimeState,
	type CursorRuntimeStateExtensionApi,
} from "./cursor-runtime-state.js";

export const CURSOR_FOOTER_ENV = "PI_CURSOR_FOOTER";

const FAST_ENTRY_TYPE = "cursor-fast-state";
const MODE_ENTRY_TYPE = "cursor-mode-state";

const DEFAULT_CURSOR_AGENT_MODE: AgentModeOption = "agent";

const CURSOR_HTTP_COMPLETIONS: AutocompleteItem[] = [
	{ value: "on", label: "on", description: "Enable HTTP/1.1/SSE local transport compatibility mode" },
	{ value: "off", label: "off", description: "Disable HTTP/1.1/SSE local transport compatibility mode" },
	{ value: "toggle", label: "toggle", description: "Toggle HTTP/1.1/SSE local transport compatibility mode" },
];

const CURSOR_MODE_COMPLETIONS: AutocompleteItem[] = [
	{ value: "agent", label: "agent", description: "Default Cursor SDK agent mode" },
	{ value: "plan", label: "plan", description: "Cursor SDK plan mode" },
];

interface CursorFastEntryData {
	modelId?: string;
	baseModelId?: string;
	fast: boolean;
}

interface CursorModeEntryData {
	mode: AgentModeOption;
}

type CursorRuntimeControlsExtensionApi = Pick<
	ExtensionAPI,
	"appendEntry" | "getFlag" | "registerFlag" | "registerCommand" | "on" | "getActiveTools" | "getAllTools"
> &
	CursorRuntimeStateExtensionApi;

let globalFastPreferences = new Map<string, boolean>();

function isCursorAgentMode(value: unknown): value is AgentModeOption {
	return value === "agent" || value === "plan";
}

function parseCursorAgentMode(raw: unknown): AgentModeOption | undefined {
	if (typeof raw !== "string") {
		return undefined;
	}
	const mode = raw.trim();
	return isCursorAgentMode(mode) ? mode : undefined;
}

function isCursorFastEntryData(value: unknown): value is CursorFastEntryData {
	const record = asRecord(value);
	if (!record) {
		return false;
	}
	return (
		(typeof record["modelId"] === "string" || typeof record["baseModelId"] === "string") &&
		typeof record["fast"] === "boolean"
	);
}

function getCursorFastEntryModelId(data: CursorFastEntryData): string {
	return data.modelId ?? data.baseModelId ?? "";
}

function isCursorModeEntryData(value: unknown): value is CursorModeEntryData {
	return isCursorAgentMode(asRecord(value)?.["mode"]);
}

function loadGlobalFastPreferences(): Map<string, boolean> {
	return cursorFastDefaultsFromConfig(loadCursorSdkUserConfig());
}

function saveGlobalFastPreference(modelId: string, fast: boolean): void {
	updateCursorSdkConfig(
		getCursorSdkUserConfigPath(),
		(current) => {
			const fastDefaults = { ...asRecord(current["fastDefaults"]), [modelId]: fast };
			return {
				...current,
				fastDefaults: Object.fromEntries(Object.entries(fastDefaults).sort(([a], [b]) => a.localeCompare(b))),
			};
		},
		{ newFileMode: 0o600 },
	);
}

function saveGlobalCursorHttp1Enabled(enabled: boolean): void {
	updateCursorSdkConfig(
		getCursorSdkUserConfigPath(),
		(current) =>
			mergeCursorSdkConfigForUpdate(current, {
				local: { useHttp1ForAgent: enabled },
			}),
		{ newFileMode: 0o600 },
	);
}

function restoreSessionFastPreferences(branch: readonly SessionEntry[], scopeKey?: string): void {
	const sessionFastPreferences = getCursorSessionSettings(scopeKey).fast;
	sessionFastPreferences.clear();
	for (const entry of branch) {
		if (entry.type !== "custom" || entry.customType !== FAST_ENTRY_TYPE) {
			continue;
		}
		if (isCursorFastEntryData(entry.data)) {
			const modelId = getCursorFastEntryModelId(entry.data);
			if (modelId.length > 0) {
				sessionFastPreferences.set(modelId, entry.data.fast);
			}
		}
	}
}

function restoreSessionCursorMode(branch: readonly SessionEntry[], scopeKey?: string): void {
	const state = getCursorSessionSettings(scopeKey);
	state.mode = undefined;
	for (const entry of branch) {
		if (entry.type !== "custom" || entry.customType !== MODE_ENTRY_TYPE) {
			continue;
		}
		if (isCursorModeEntryData(entry.data)) {
			state.mode = entry.data.mode;
		}
	}
}

function restoreSessionCursorPreferences(ctx: Pick<ExtensionContext, "sessionManager">): void {
	const branch = ctx.sessionManager.getBranch();
	const scopeKey = cursorSettingsScopeForContext(ctx);
	restoreSessionCursorRuntimeState(branch, scopeKey);
	restoreSessionFastPreferences(branch, scopeKey);
	restoreSessionCursorMode(branch, scopeKey);
	restoreSessionCursorHttp1(branch, scopeKey);
}

function restoreSessionCursorHttp1(branch: readonly SessionEntry[], scopeKey?: string): void {
	setStoredCursorHttp1Enabled(undefined, scopeKey);
	for (const entry of branch) {
		if (entry.type !== "custom" || entry.customType !== CURSOR_HTTP1_ENTRY_TYPE) {
			continue;
		}
		if (isCursorHttp1EntryData(entry.data)) {
			setStoredCursorHttp1Enabled(entry.data.enabled, scopeKey);
		}
	}
}

function getFastPreferenceModelId(metadata: NonNullable<ReturnType<typeof getCursorModelMetadata>>): string {
	return metadata.selectionModelId.length > 0 ? metadata.selectionModelId : metadata.baseModelId;
}

function getVirtualFastBaseModelId(modelId: string): string {
	return modelId.replace(/:(?:fast|slow)$/, "");
}

function getMapFastPreference(
	map: Map<string, boolean>,
	metadata: NonNullable<ReturnType<typeof getCursorModelMetadata>>,
): boolean | undefined {
	const preferenceModelId = getFastPreferenceModelId(metadata);
	return (
		map.get(preferenceModelId) ??
		(preferenceModelId !== metadata.baseModelId ? map.get(metadata.baseModelId) : undefined)
	);
}

function getEffectiveFast(modelId: string, scopeKey?: string): boolean | undefined {
	const settings = getCursorSessionSettings(scopeKey);
	const { forceNoFast: cliForceNoFast, forceFast: cliForceFast } = settings.cli;
	const metadata = getCursorModelMetadata(modelId);
	if (metadata?.supportsFast !== true) {
		return undefined;
	}
	return resolveCursorFastDefault({
		cliForceNoFast,
		cliForceFast,
		aliasOverride: metadata.fastOverride,
		sessionValue: settings.fastGlobalOnly.has(getFastPreferenceModelId(metadata))
			? undefined
			: getMapFastPreference(settings.fast, metadata),
		userValue: getMapFastPreference(globalFastPreferences, metadata),
		modelDefault: metadata.defaultFast,
	}).value;
}

function formatInvalidCursorMode(raw: string): string {
	return `Invalid --cursor-mode "${raw}". Use "agent" or "plan".`;
}

type CursorAgentModeResolution =
	| { kind: "valid"; mode: AgentModeOption }
	| { kind: "invalid"; raw: string; message: string };

function getStoredCursorAgentMode(scopeKey?: string): AgentModeOption {
	return getCursorSessionSettings(scopeKey).mode ?? DEFAULT_CURSOR_AGENT_MODE;
}

function resolveCursorAgentMode(scopeKey?: string): CursorAgentModeResolution {
	const cliCursorModeState = getCursorSessionSettings(scopeKey).cli.mode;
	switch (cliCursorModeState.kind) {
		case "valid":
			return { kind: "valid", mode: cliCursorModeState.mode };
		case "invalid":
			return { kind: "invalid", raw: cliCursorModeState.raw, message: cliCursorModeState.message };
		case "unset":
			return { kind: "valid", mode: getStoredCursorAgentMode(scopeKey) };
	}
}

export function getCursorProviderAgentModeOrThrow(scopeKey?: string): AgentModeOption {
	const resolution = resolveCursorAgentMode(scopeKey);
	if (resolution.kind === "invalid") {
		throw new Error(resolution.message);
	}
	return resolution.mode;
}

type CursorStatusContext = Pick<ExtensionContext, "cwd"> &
	Partial<Pick<ExtensionContext, "isProjectTrusted" | "sessionManager">>;

function updateCursorStatus(
	ctx: CursorStatusContext & Pick<ExtensionContext, "model" | "ui">,
	model = ctx.model,
): void {
	if (!model || !isCursorModel(model) || !parseEnvBoolean(process.env[CURSOR_FOOTER_ENV], true)) {
		ctx.ui.setStatus("cursor", undefined);
		return;
	}
	const metadata = getCursorModelMetadata(model.id);
	const resolution = resolveCursorStatusRuntime(ctx);
	const modeResolution = resolveCursorAgentMode(cursorSettingsScopeForContext(ctx));
	const mode = modeResolution.kind === "invalid" ? "invalid" : modeResolution.mode;
	if (resolution.kind === "invalid") {
		ctx.ui.setStatus("cursor", formatCursorStatus("invalid", undefined, mode));
		return;
	}
	const runtime = resolution.runtime.value;
	let fast: boolean | undefined;
	if (runtime !== "cloud" && metadata?.supportsFast === true) {
		fast = getEffectiveFast(model.id, cursorSettingsScopeForContext(ctx));
	}
	ctx.ui.setStatus("cursor", formatCursorStatus(runtime, fast, mode, resolution.useHttp1ForAgent.value));
}

function getCurrentCursorMetadata(ctx: Pick<ExtensionContext, "model">) {
	const model = ctx.model;
	if (!model || !isCursorModel(model)) {
		return;
	}
	return getCursorModelMetadata(model.id);
}

function persistFastPreference(
	pi: Pick<ExtensionAPI, "appendEntry">,
	modelId: string,
	fast: boolean,
	scopeKey: string | undefined,
): CursorPreferenceSaveOutcome {
	const outcome = saveCursorPreference({
		config: () => saveGlobalFastPreference(modelId, fast),
		branch: () => pi.appendEntry<CursorFastEntryData>(FAST_ENTRY_TYPE, { modelId, fast }),
	});
	if (outcome.kind === "failed") {
		return outcome;
	}
	const settings = getCursorSessionSettings(scopeKey);
	// Base-model writes remain an alias session fallback; globalOnly only masks the saved model ID.
	settings.fast.set(modelId, fast);
	globalFastPreferences.set(modelId, fast);
	if (outcome.kind === "globalOnly") {
		settings.fastGlobalOnly.add(modelId);
	} else {
		settings.fastGlobalOnly.delete(modelId);
	}
	return outcome;
}

function persistCursorModePreference(
	pi: Pick<ExtensionAPI, "appendEntry">,
	mode: AgentModeOption,
	scopeKey: string | undefined,
): void {
	const state = getCursorSessionSettings(scopeKey);
	const previousMode = state.mode;
	state.mode = mode;
	try {
		pi.appendEntry<CursorModeEntryData>(MODE_ENTRY_TYPE, { mode });
	} catch (error) {
		state.mode = previousMode;
		throw error;
	}
}

function persistCursorHttp1Preference(
	pi: Pick<ExtensionAPI, "appendEntry">,
	enabled: boolean,
	scopeKey: string | undefined,
): CursorPreferenceSaveOutcome {
	const outcome = saveCursorPreference({
		config: () => saveGlobalCursorHttp1Enabled(enabled),
		branch: () => pi.appendEntry<CursorHttp1EntryData>(CURSOR_HTTP1_ENTRY_TYPE, { enabled }),
	});
	if (outcome.kind === "failed") {
		return outcome;
	}
	if (outcome.kind === "saved") {
		setStoredCursorHttp1Enabled(enabled, scopeKey);
	}
	setCursorHttp1GlobalPreferenceAuthoritative(outcome.kind === "globalOnly", scopeKey);
	return outcome;
}

function restoreCliCursorMode(raw: boolean | string | undefined, scopeKey?: string): void {
	const cli = getCursorSessionSettings(scopeKey).cli;
	cli.mode = { kind: "unset" };
	if (raw === undefined || raw === "" || raw === false) {
		return;
	}
	const parsed = parseCursorAgentMode(raw);
	if (parsed !== undefined) {
		cli.mode = { kind: "valid", mode: parsed };
		return;
	}
	const rawText = String(raw);
	const message = formatInvalidCursorMode(rawText);
	cli.mode = { kind: "invalid", raw: rawText, message };
}

function notifyInvalidCursorModeIfCursorActive(
	ctx: Pick<ExtensionContext, "hasUI" | "mode" | "ui" | "sessionManager">,
): void {
	const settingsScopeKey = cursorSettingsScopeForContext(ctx);
	const modeResolution = resolveCursorAgentMode(settingsScopeKey);
	if (modeResolution.kind !== "invalid" || !ctx.hasUI || ctx.mode !== "tui") {
		return;
	}
	const scopeKey = settingsScopeKey ?? getCursorSessionScopeKey();
	const notifiedScopeKeys = getCursorSessionSettings(settingsScopeKey).cli.invalidModeNoticeScopes;
	if (notifiedScopeKeys.has(scopeKey)) {
		return;
	}
	notifiedScopeKeys.add(scopeKey);
	ctx.ui.notify(modeResolution.message, "error");
}

function formatEffectiveCursorSettingSourcesLabel(
	raw: string | undefined = process.env[CURSOR_SETTING_SOURCES_ENV],
): string {
	const effective = resolveCursorSettingSources(raw);
	const effectiveLabel = effective === undefined ? "none" : effective.join(",");
	const trimmedRaw = raw?.trim();
	const rawLabel =
		trimmedRaw !== undefined && trimmedRaw.length > 0
			? trimmedRaw
			: `(unset → ${DEFAULT_CURSOR_SETTING_SOURCES.join(",")})`;
	return `${rawLabel} (effective: ${effectiveLabel})`;
}

function formatCursorToolsDebugReport(pi: Pick<ExtensionAPI, "getActiveTools" | "getAllTools">): string {
	const env = process.env;
	const bridgeEnabled = resolveCursorPiToolBridgeEnabled(env);
	const manifestEnabled = resolveCursorToolManifestEnabled(env);
	const lines = [
		"Cursor tool surfaces (current registry snapshot; not a live run):",
		`${CURSOR_PI_TOOL_BRIDGE_ENV}: ${bridgeEnabled ? "enabled" : "disabled"}`,
		`${CURSOR_TOOL_MANIFEST_ENV}: ${manifestEnabled ? "enabled" : "disabled"}`,
		`${CURSOR_SETTING_SOURCES_ENV}: ${formatEffectiveCursorSettingSourcesLabel(env[CURSOR_SETTING_SOURCES_ENV])}`,
	];

	let bridgeSnapshot;
	if (bridgeEnabled) {
		try {
			bridgeSnapshot = buildCursorPiToolBridgeSnapshot(pi, {
				exposeOverlappingBuiltins: resolveCursorPiToolBridgeBuiltinsEnabled(env),
			});
		} catch {
			lines.push("Pi bridge snapshot: unavailable (extension tool APIs required).");
		}
	}

	lines.push(
		`Cursor host/MCP: ${CURSOR_HOST_TOOL_MANIFEST_SUMMARY}; configured MCP depends on Cursor settings.`,
		"Pi tool toggles affect pi tools/bridge exposure only; they do not disable Cursor host/configured MCP tools.",
	);
	if (!bridgeEnabled) {
		lines.push("Pi bridge: disabled (PI_CURSOR_PI_TOOL_BRIDGE=0).");
	} else if (bridgeSnapshot) {
		const names = bridgeSnapshot.tools.map((tool) => tool.mcpToolName).sort();
		lines.push(`Pi bridge exposure eligibility: ${names.length > 0 ? names.join(", ") : "no eligible pi__* tools"}.`);
	}
	lines.push(
		"This snapshot does not prove a run's endpoint attachment, MCP initialization, catalog fetch, or tool calls.",
		`For per-run observations, enable ${CURSOR_PI_TOOL_BRIDGE_DEBUG_ENV}=1 before the turn.`,
		"run_created/tools_exposed record exposure only; mcp_initialized records a validated notifications/initialized receipt; mcp_tools_list records catalog-handler output (toolCount), not client/model consumption or ongoing connection health.",
		"request_queued/resolved/rejected record actual bridge call handling; absent receipts do not diagnose why a client/model made no request.",
		"Not callable: cursor-replay-* IDs, pi history names, transcript labels.",
	);
	return lines.join("\n");
}

function emitCursorToolsDebugReport(
	pi: Pick<ExtensionAPI, "getActiveTools" | "getAllTools">,
	ctx: Pick<ExtensionContext, "hasUI" | "ui">,
): void {
	const report = formatCursorToolsDebugReport(pi);
	if (ctx.hasUI) {
		ctx.ui.notify(report, "info");
		return;
	}
	process.stderr.write(`${report}\n`);
}

export function getEffectiveFastForModelId(modelId: string, scopeKey?: string): boolean | undefined {
	return getEffectiveFast(modelId, scopeKey);
}

export function registerCursorRuntimeControls(pi: CursorRuntimeControlsExtensionApi): void {
	registerCursorSessionSettings(pi);
	registerCursorCloudRuntimeControls(pi, { refreshStatus: updateCursorStatus });

	pi.registerFlag("cursor-fast", {
		description: "Force Cursor fast mode for this run when the selected Cursor model supports it",
		type: "boolean",
		default: false,
	});

	pi.registerFlag("cursor-no-fast", {
		description: "Force Cursor fast mode off for this run when the selected Cursor model supports it",
		type: "boolean",
		default: false,
	});

	pi.registerFlag("cursor-mode", {
		description: "Set Cursor SDK conversation mode for this run: agent or plan",
		type: "string",
		default: "",
	});

	function notifyFastToggleOutcome(
		ctx: ExtensionContext,
		next: boolean,
		outcome: ReturnType<typeof persistFastPreference>,
	): void {
		switch (outcome.kind) {
			case "saved":
				ctx.ui.notify(`Cursor fast ${next ? "enabled" : "disabled"}`, "info");
				return;
			case "globalOnly":
				ctx.ui.notify(
					`Cursor fast ${next ? "enabled" : "disabled"} was saved globally, but persisting the session entry failed: ${outcome.error instanceof Error ? outcome.error.message : String(outcome.error)}`,
					"error",
				);
				return;
			case "failed":
				ctx.ui.notify(
					`Failed to save Cursor fast preference: ${outcome.error instanceof Error ? outcome.error.message : String(outcome.error)}`,
					"error",
				);
				return;
			default: {
				const _exhaustive: never = outcome;
				return _exhaustive;
			}
		}
	}

	function handleCursorFastCommand(api: CursorRuntimeControlsExtensionApi, ctx: ExtensionContext): void {
		const metadata = getCurrentCursorMetadata(ctx);
		if (metadata?.supportsFast !== true || !ctx.model) {
			ctx.ui.notify(`Fast mode not supported by ${ctx.model?.id ?? "current model"}`, "info");
			return;
		}
		const scopeKey = cursorSettingsScopeForContext(ctx);
		const { forceNoFast: cliForceNoFast, forceFast: cliForceFast } = getCursorSessionSettings(scopeKey).cli;
		if (cliForceNoFast) {
			ctx.ui.notify("Cursor fast is forced off by --cursor-no-fast", "info");
			return;
		}
		if (cliForceFast) {
			ctx.ui.notify("Cursor fast is forced by --cursor-fast", "info");
			return;
		}
		if (metadata.fastOverride !== undefined) {
			const state = metadata.fastOverride ? "enabled" : "disabled";
			ctx.ui.notify(
				`Cursor fast is fixed ${state} by selected model ${metadata.piModelId}; choose ${getVirtualFastBaseModelId(metadata.piModelId)} to use /cursor-fast preferences`,
				"info",
			);
			return;
		}
		const next = !(getEffectiveFast(metadata.piModelId, scopeKey) ?? false);
		const outcome = persistFastPreference(api, getFastPreferenceModelId(metadata), next, scopeKey);
		updateCursorStatus(ctx);
		notifyFastToggleOutcome(ctx, next, outcome);
	}

	pi.registerCommand("cursor-fast", {
		description: "Toggle Cursor fast mode for the selected Cursor model",
		handler: async (_args, ctx) => {
			handleCursorFastCommand(pi, ctx);
		},
	});

	pi.registerCommand("cursor-tools", {
		description: "Show current-registry Cursor tool exposure eligibility (maintainer debug)",
		handler: async (_args, ctx) => {
			emitCursorToolsDebugReport(pi, ctx);
		},
	});

	pi.registerCommand("cursor-http", {
		description: "Toggle Cursor SDK HTTP/1.1/SSE transport compatibility mode",
		getArgumentCompletions: (prefix) => {
			const query = prefix.trimStart();
			if (/\s/.test(query)) {
				return null;
			}
			const matches = fuzzyFilter(CURSOR_HTTP_COMPLETIONS, query, (item) => item.label);
			return matches.length > 0 ? matches : null;
		},
		handler: async (args, ctx) => {
			const usage = "Usage: /cursor-http [on|off|toggle]";
			const normalized = args.trim().toLowerCase();
			const resolution = resolveCursorStatusRuntime(ctx);
			if (resolution.kind === "invalid") {
				ctx.ui.notify(resolution.message, "error");
				return;
			}
			const setting = resolution.useHttp1ForAgent;
			if (normalized.length === 0) {
				ctx.ui.notify(
					`Cursor HTTP/1.1/SSE transport is ${setting.value ? "enabled" : "disabled"} (source: ${setting.source}). ${usage}`,
					"info",
				);
				return;
			}
			let next: boolean | undefined;
			if (normalized === "on") {
				next = true;
			} else if (normalized === "off") {
				next = false;
			} else if (normalized === "toggle") {
				next = !setting.value;
			}
			if (next === undefined) {
				ctx.ui.notify(`Invalid Cursor HTTP transport mode "${args.trim()}". ${usage}`, "error");
				return;
			}
			const outcome = persistCursorHttp1Preference(pi, next, cursorSettingsScopeForContext(ctx));
			updateCursorStatus(ctx);
			switch (outcome.kind) {
				case "saved":
					ctx.ui.notify(`Cursor HTTP/1.1/SSE transport ${next ? "enabled" : "disabled"}`, "info");
					return;
				case "globalOnly":
					ctx.ui.notify(
						`Cursor HTTP/1.1 preference was saved globally, but persisting the session entry failed: ${outcome.error instanceof Error ? outcome.error.message : String(outcome.error)}`,
						"error",
					);
					return;
				case "failed":
					ctx.ui.notify(
						`Failed to save Cursor HTTP/1.1 preference: ${outcome.error instanceof Error ? outcome.error.message : String(outcome.error)}`,
						"error",
					);
					return;
				default: {
					const _exhaustive: never = outcome;
					return _exhaustive;
				}
			}
		},
	});

	pi.registerCommand("cursor-local-resume-cleanup", {
		description: "Dry-run or delete recorded superseded local Cursor SDK agents",
		getArgumentCompletions: getCursorSessionAgentCleanupArgumentCompletions,
		handler: async (args, ctx) => {
			const storeRoot = resolveCursorLocalStoreRoot({ user: loadCursorSdkUserConfig() }).value;
			await runCursorSessionAgentCleanupCommand(pi, args, ctx, storeRoot);
		},
	});

	pi.registerCommand("cursor-refresh-config", {
		description: "Refresh filesystem Cursor config in the current pooled SDK agent",
		handler: async (_args, ctx) => {
			if (!isCursorModel(ctx.model)) {
				ctx.ui.notify("Cursor config refresh is available only for Cursor models.", "info");
				return;
			}
			try {
				const result = await refreshSessionCursorAgentConfig(getCursorSessionScopeSnapshot(pi).scopeKey);
				const messages: Record<typeof result, string> = {
					reloaded: "Cursor SDK agent config refreshed.",
					"no-agent": "No Cursor SDK agent exists yet; config will load on the next Cursor run.",
					busy: "Cursor SDK agent is still finalizing a run; retry /cursor-refresh-config after it finishes.",
				};
				ctx.ui.notify(messages[result], result === "reloaded" ? "info" : "warning");
			} catch (error) {
				ctx.ui.notify(
					`Failed to refresh Cursor config: ${error instanceof Error ? error.message : String(error)}`,
					"error",
				);
			}
		},
	});

	pi.registerCommand("cursor-mode", {
		description: "Set Cursor SDK conversation mode: agent or plan",
		getArgumentCompletions: (prefix) => {
			const query = prefix.trimStart();
			if (/\s/.test(query)) {
				return null;
			}
			const matches = fuzzyFilter(CURSOR_MODE_COMPLETIONS, query, (item) => item.label);
			return matches.length > 0 ? matches : null;
		},
		handler: async (args, ctx) => {
			const usage = "Usage: /cursor-mode agent|plan";
			const mode = parseCursorAgentMode(args);
			if (args.trim().length === 0) {
				const modeResolution = resolveCursorAgentMode(cursorSettingsScopeForContext(ctx));
				if (modeResolution.kind === "invalid") {
					ctx.ui.notify(`${modeResolution.message} ${usage}`, "error");
				} else {
					ctx.ui.notify(`Cursor mode is ${modeResolution.mode}. ${usage}`, "info");
				}
				return;
			}
			if (mode === undefined) {
				ctx.ui.notify(`Invalid Cursor mode "${args.trim()}". ${usage}`, "error");
				return;
			}
			const { cli, resetFlag } = getCursorSessionSettings(cursorSettingsScopeForContext(ctx));
			const cliCursorModeState = cli.mode;
			if (cliCursorModeState.kind === "valid") {
				ctx.ui.notify(`Cursor mode is forced to ${cliCursorModeState.mode} by --cursor-mode`, "info");
				return;
			}
			const clearedInvalidCliMode = cliCursorModeState.kind === "invalid";
			try {
				persistCursorModePreference(pi, mode, cursorSettingsScopeForContext(ctx));
				if (clearedInvalidCliMode) {
					resetFlag?.("cursor-mode");
					cli.mode = { kind: "unset" };
				}
			} catch (error) {
				updateCursorStatus(ctx);
				ctx.ui.notify(
					`Failed to save Cursor mode preference: ${error instanceof Error ? error.message : String(error)}`,
					"error",
				);
				return;
			}
			updateCursorStatus(ctx);
			ctx.ui.notify(
				clearedInvalidCliMode
					? `Cursor mode set to ${mode}; cleared invalid --cursor-mode override`
					: `Cursor mode set to ${mode}`,
				"info",
			);
		},
	});

	pi.on("session_tree", (_event, ctx) => {
		restoreSessionCursorPreferences(ctx);
		updateCursorStatus(ctx);
	});

	registerCursorModelLifecycle(pi, {
		sessionStart: (_event, ctx) => {
			globalFastPreferences = loadGlobalFastPreferences();
			const scopeKey = cursorSettingsScopeForContext(ctx);
			const cli = getCursorSessionSettings(scopeKey).cli;
			cli.forceFast = pi.getFlag("cursor-fast") === true;
			cli.forceNoFast = pi.getFlag("cursor-no-fast") === true;
			restoreCursorCliState(pi, scopeKey);
			restoreSessionCursorPreferences(ctx);
			restoreCliCursorMode(pi.getFlag("cursor-mode"), scopeKey);
		},
		sync: (ctx) => {
			if (isCursorModel(ctx.model)) {
				notifyInvalidCursorModeIfCursorActive(ctx);
			}
			updateCursorStatus(ctx);
		},
	});
}

function resetCursorModeStateForTests(): void {
	resetCursorSessionSettingsForTests();
	setStoredCursorHttp1Enabled(undefined);
	getCursorSessionSettings().cli.mode = { kind: "unset" };
	resetCursorRuntimeStateForTests();
}

export const __testUtils = {
	resetCursorModeStateForTests,
};
