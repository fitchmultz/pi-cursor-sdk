import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { fuzzyFilter, type AutocompleteItem } from "@earendil-works/pi-tui";
import { processState } from "../shared/cursor-process-state.mjs";
import {
	getCursorCloudLifecycleArgumentCompletions,
	registerCursorCloudLifecycleLedger,
	runCursorCloudLifecycleCommand,
} from "./cursor-cloud-lifecycle.js";
import {
	getCursorSdkProjectConfigPath,
	getCursorSdkUserConfigPath,
	loadCursorSdkConfig,
	mergeCursorSdkConfigForUpdate,
	updateCursorSdkConfig,
} from "./cursor-config-file.js";
import {
	CURSOR_AUTO_REVIEW_ENV,
	CURSOR_CLOUD_ACK_ENV,
	CURSOR_CLOUD_ALLOW_LOCAL_STATE_ENV,
	CURSOR_CLOUD_AUTO_CREATE_PR_ENV,
	CURSOR_CLOUD_BRANCH_ENV,
	CURSOR_CLOUD_CONTEXT_ENV,
	CURSOR_CLOUD_DIRECT_PUSH_ENV,
	CURSOR_CLOUD_ENV_ENV,
	CURSOR_CLOUD_ENV_FROM_FILES_ENV,
	CURSOR_CLOUD_ENV_NAME_ENV,
	CURSOR_CLOUD_ENV_TYPE_ENV,
	CURSOR_CLOUD_REPO_ENV,
	CURSOR_CLOUD_SKIP_REVIEWER_REQUEST_ENV,
	CURSOR_LOCAL_FORCE_ENV,
	CURSOR_LOCAL_RESUME_ENV,
	CURSOR_RUNTIME_ENV,
	CURSOR_SANDBOX_ENV,
	parseExplicitCursorCloudEnvNames,
	resolveCursorSdkConfig,
	type CursorExplicitSdkConfig,
	type CursorResolvedSdkConfig,
	type CursorResolvedSetting,
	type CursorRuntime,
	type CursorSdkConfig,
} from "./cursor-config.js";
import { asRecord } from "./cursor-record-utils.js";
import { getResolvedSessionCursorHttp1Enabled } from "./cursor-http1.js";
import { getCursorSessionScopeSnapshot } from "./cursor-session-scope.js";
import {
	cursorSettingsScopeForContext,
	getCursorSessionSettings,
	isCursorCliLocalForceConsumed,
	markCursorCliLocalForceConsumed,
	saveCursorPreference,
	type CursorPreferenceSaveOutcome,
} from "./cursor-session-settings.js";

const CURSOR_RUNTIME_ENTRY_TYPE = "cursor-runtime-state";

const CURSOR_RUNTIME_COMPLETIONS: AutocompleteItem[] = [
	{ value: "local", label: "local", description: "Run Cursor SDK agents locally on this machine" },
	{ value: "cloud", label: "cloud", description: "Run Cursor SDK agents remotely in Cursor Cloud" },
];

const CURSOR_RUNTIME_SAVE_FLAG_COMPLETIONS: AutocompleteItem[] = [
	{
		value: "--save-user",
		label: "--save-user",
		description: "Also save runtime default to user config (~/.pi/agent/cursor-sdk.json)",
	},
	{
		value: "--save-project",
		label: "--save-project",
		description: "Also save runtime default to trusted project config (.pi/cursor-sdk.json)",
	},
];

function getCursorRuntimeArgumentCompletions(prefix: string): AutocompleteItem[] | null {
	const parts = prefix.trimStart().split(/\s+/);
	if (parts.length === 1) {
		const matches = fuzzyFilter(CURSOR_RUNTIME_COMPLETIONS, parts[0] ?? "", (item) => item.label);
		return matches.length > 0 ? matches : null;
	}
	if (parts.length === 2 && (parts[0] === "local" || parts[0] === "cloud")) {
		const runtime = parts[0];
		const matches = fuzzyFilter(CURSOR_RUNTIME_SAVE_FLAG_COMPLETIONS, parts[1] ?? "", (item) => item.label);
		if (matches.length === 0) {
			return null;
		}
		const expanded: AutocompleteItem[] = [];
		for (const item of matches) {
			expanded.push({
				value: `${runtime} ${item.value}`,
				label: item.label,
				...(item.description !== undefined ? { description: item.description } : {}),
			});
		}
		return expanded;
	}
	return null;
}

const CURSOR_CLOUD_ACK_DISCLOSURE = [
	"Cursor Cloud executes this work remotely.",
	"Fresh context is used by default; prior Pi context is included only with explicit bootstrap opt-in.",
	"Pi-local tools and the Pi bridge are unavailable, and Pi environment variables are not forwarded.",
	"Cursor may create branches, commit, push, and open pull requests.",
	"Cloud agents remain until you archive or delete them.",
	"Cloud Agents run in Max Mode, are billed at Cursor API pricing, and may require spend-limit setup.",
].join("\n\n");

interface CursorRuntimeEntryData {
	runtime: CursorRuntime;
	cloudAcknowledged?: boolean;
}

export type CursorRuntimeStateExtensionApi = Pick<
	ExtensionAPI,
	"appendEntry" | "getFlag" | "registerFlag" | "registerCommand" | "on"
>;

type CursorRuntimeContext = Pick<ExtensionContext, "cwd"> & Partial<Pick<ExtensionContext, "sessionManager">>;

type CursorStatusRefresh = (ctx: ExtensionContext) => void;

// PI_CURSOR_LOCAL_FORCE is one-shot per process across 0.5.50+ extension reloads, independent of each
// CLI owner's --cursor-local-force. The variable stays configured after consumption; only sends stop forcing.
type EnvLocalForceState = { consumed: boolean };
const envLocalForce = processState<EnvLocalForceState>(
	"pi-cursor-sdk.env-local-force.v1",
	() => ({ consumed: false }),
	(value): value is EnvLocalForceState =>
		typeof value === "object" && value !== null && "consumed" in value && typeof value.consumed === "boolean",
);

function isCursorRuntimeEntryData(value: unknown): value is CursorRuntimeEntryData {
	const record = asRecord(value);
	if (!record) {
		return false;
	}
	return (
		(record["runtime"] === "local" || record["runtime"] === "cloud") &&
		(record["cloudAcknowledged"] === undefined || typeof record["cloudAcknowledged"] === "boolean")
	);
}

function stringFlagValue(value: boolean | string | undefined): string | undefined {
	if (typeof value !== "string") {
		return undefined;
	}
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

export function getCursorCliConfig(scopeKey?: string): CursorExplicitSdkConfig {
	const cli = getCursorSessionSettings(scopeKey).cli;
	const config = structuredClone(cli.config);
	const envNames = parseExplicitCursorCloudEnvNames(cli.cloudEnvNames, "--cursor-cloud-env");
	if (envNames) {
		config.cloud = { ...config.cloud, envNames };
	}
	if (cli.localForce === "armed" && !isCursorCliLocalForceConsumed(scopeKey)) {
		config.local = { ...config.local, force: true };
	}
	return config;
}

export function getCursorSessionConfig(scopeKey?: string): CursorSdkConfig {
	const { runtime: sessionCursorRuntime, cloudAcknowledged: sessionCursorCloudAcknowledged } =
		getCursorSessionSettings(scopeKey);
	const useHttp1ForAgent = getResolvedSessionCursorHttp1Enabled(scopeKey);
	return {
		...(sessionCursorRuntime !== undefined
			? {
					runtime: sessionCursorRuntime,
					...(sessionCursorCloudAcknowledged ? { cloud: { acknowledged: true } } : {}),
				}
			: {}),
		...(useHttp1ForAgent === undefined ? {} : { local: { useHttp1ForAgent } }),
	};
}

export function resolveEffectiveCursorConfig(options: {
	cwd: string;
	projectTrusted?: boolean;
	scopeKey?: string | undefined;
}): CursorResolvedSdkConfig {
	const loadedConfig = loadCursorSdkConfig({ cwd: options.cwd, projectTrusted: options.projectTrusted === true });
	return resolveCursorSdkConfig({
		cli: getCursorCliConfig(options.scopeKey),
		session: getCursorSessionConfig(options.scopeKey),
		user: loadedConfig.user,
		project: loadedConfig.project,
	});
}

export function resolveEffectiveCursorConfigForContext(ctx: CursorRuntimeContext): CursorResolvedSdkConfig {
	return resolveEffectiveCursorConfig({
		cwd: ctx.cwd,
		projectTrusted:
			cursorSettingsScopeForContext(ctx) === undefined
				? getCursorSessionScopeSnapshot().cwd === ctx.cwd && getCursorSessionScopeSnapshot().projectTrusted
				: getCursorSessionSettings(cursorSettingsScopeForContext(ctx)).projectTrusted,
		scopeKey: cursorSettingsScopeForContext(ctx),
	});
}

export type CursorRuntimeResolution =
	| {
			kind: "valid";
			runtime: CursorResolvedSetting<CursorRuntime>;
			useHttp1ForAgent: CursorResolvedSetting<boolean>;
	  }
	| { kind: "invalid"; message: string };

export function resolveCursorStatusRuntime(ctx: CursorRuntimeContext): CursorRuntimeResolution {
	try {
		const config = resolveEffectiveCursorConfigForContext(ctx);
		return {
			kind: "valid",
			runtime: config.runtime,
			useHttp1ForAgent: config.local.useHttp1ForAgent,
		};
	} catch (error) {
		return { kind: "invalid", message: error instanceof Error ? error.message : String(error) };
	}
}

function formatResolvedCursorRuntime(runtime: CursorResolvedSetting<CursorRuntime>): string {
	const cap = runtime.cappedBy;
	return cap
		? `${runtime.value} (source: ${runtime.source} safety cap over ${cap.cappedSource} ${cap.cappedValue})`
		: `${runtime.value} (source: ${runtime.source})`;
}

export function formatCursorStatus(
	runtime: CursorRuntime | "invalid",
	fast: boolean | undefined,
	mode: "agent" | "plan" | "invalid",
	useHttp1ForAgent = false,
): string {
	let fastLabel = "fast:n/a";
	if (fast === true) {
		fastLabel = "fast:on";
	} else if (fast === false) {
		fastLabel = "fast:off";
	}
	const parts = [`cursor:${runtime}`, fastLabel];
	if (runtime === "local" && useHttp1ForAgent) {
		parts.push("http1");
	}
	if (mode === "invalid") {
		parts.push("mode invalid");
	} else if (mode === "plan") {
		parts.push("plan");
	}
	return parts.join(" · ");
}

export function consumeCursorLocalForceOverride(
	resolved: { value: boolean; source: string },
	scopeKey?: string,
): boolean {
	if (!resolved.value) {
		return false;
	}
	if (resolved.source === "cli") {
		const cli = getCursorSessionSettings(scopeKey).cli;
		if (cli.localForce !== "armed" || isCursorCliLocalForceConsumed(scopeKey)) {
			return false;
		}
		markCursorCliLocalForceConsumed(scopeKey);
		return true;
	}
	if (resolved.source === "environment" && !envLocalForce.consumed) {
		envLocalForce.consumed = true;
		return true;
	}
	return false;
}

export function restoreSessionCursorRuntimeState(branch: readonly SessionEntry[], scopeKey?: string): void {
	const state = getCursorSessionSettings(scopeKey);
	state.runtime = undefined;
	state.cloudAcknowledged = false;
	for (const entry of branch) {
		if (entry.type !== "custom" || entry.customType !== CURSOR_RUNTIME_ENTRY_TYPE) {
			continue;
		}
		if (isCursorRuntimeEntryData(entry.data)) {
			state.runtime = entry.data.runtime;
			state.cloudAcknowledged ||= entry.data.cloudAcknowledged === true;
		}
	}
}

function buildCliCloudEnvironment(
	environmentType: string | undefined,
	environmentName: string | undefined,
): NonNullable<CursorExplicitSdkConfig["cloud"]>["environment"] | undefined {
	const hasEnvironment =
		(environmentType !== undefined && environmentType.length > 0) ||
		(environmentName !== undefined && environmentName.length > 0);
	if (!hasEnvironment) {
		return undefined;
	}
	return {
		...(environmentType !== undefined ? { type: environmentType } : {}),
		...(environmentName !== undefined ? { name: environmentName } : {}),
	};
}

function resolveCliCloudConfig(pi: Pick<ExtensionAPI, "getFlag">): NonNullable<CursorExplicitSdkConfig["cloud"]> {
	const repo = stringFlagValue(pi.getFlag("cursor-cloud-repo"));
	const branch = stringFlagValue(pi.getFlag("cursor-cloud-branch"));
	const contextHandoff = stringFlagValue(pi.getFlag("cursor-cloud-context"));
	const environment = buildCliCloudEnvironment(
		stringFlagValue(pi.getFlag("cursor-cloud-env-type")),
		stringFlagValue(pi.getFlag("cursor-cloud-env-name")),
	);
	return {
		...(repo !== undefined ? { repo } : {}),
		...(branch !== undefined ? { branch } : {}),
		...(contextHandoff !== undefined ? { contextHandoff } : {}),
		...(pi.getFlag("cursor-cloud-direct-push") === true ? { directPush: true } : {}),
		...(pi.getFlag("cursor-cloud-auto-create-pr") === true ? { autoCreatePR: true } : {}),
		...(pi.getFlag("cursor-cloud-skip-reviewer-request") === true ? { skipReviewerRequest: true } : {}),
		...(pi.getFlag("cursor-cloud-allow-local-state") === true ? { allowLocalState: true } : {}),
		...(pi.getFlag("cursor-cloud-env-from-files") === true ? { envFromFiles: true } : {}),
		...(environment !== undefined ? { environment } : {}),
		...(pi.getFlag("cursor-cloud-ack") === true ? { acknowledged: true } : {}),
	};
}

function resolveCliLocalConfig(pi: Pick<ExtensionAPI, "getFlag">): NonNullable<CursorExplicitSdkConfig["local"]> {
	let resume: boolean | undefined;
	if (pi.getFlag("cursor-no-local-resume") === true) {
		resume = false;
	} else if (pi.getFlag("cursor-local-resume") === true) {
		resume = true;
	}
	return {
		...(pi.getFlag("cursor-auto-review") === true ? { autoReview: true } : {}),
		...(pi.getFlag("cursor-sandbox") === true ? { sandboxOptions: { enabled: true } } : {}),
		...(resume !== undefined ? { resume } : {}),
	};
}

export function restoreCursorCliState(pi: Pick<ExtensionAPI, "getFlag">, scopeKey?: string): void {
	const cli = getCursorSessionSettings(scopeKey).cli;
	const runtime = stringFlagValue(pi.getFlag("cursor-runtime"));
	const cloudEnvNames = stringFlagValue(pi.getFlag("cursor-cloud-env"));
	const cloud = resolveCliCloudConfig(pi);
	const local = resolveCliLocalConfig(pi);
	cli.config = {
		...(runtime !== undefined ? { runtime } : {}),
		...(Object.keys(cloud).length > 0 ? { cloud } : {}),
		...(Object.keys(local).length > 0 ? { local } : {}),
	};
	cli.cloudEnvNames = cloudEnvNames;
	if (cli.localForce !== "consumed") {
		cli.localForce = pi.getFlag("cursor-local-force") === true ? "armed" : "notRequested";
	}
}

function persistCursorRuntimePreference(
	pi: Pick<ExtensionAPI, "appendEntry">,
	runtime: CursorRuntime,
	cloudAcknowledged: boolean,
	scopeKey: string | undefined,
	saveConfig: (() => void) | undefined,
): CursorPreferenceSaveOutcome {
	const state = getCursorSessionSettings(scopeKey);
	const acknowledged = state.cloudAcknowledged || cloudAcknowledged;
	const outcome = saveCursorPreference({
		config: saveConfig,
		branch: () =>
			pi.appendEntry<CursorRuntimeEntryData>(CURSOR_RUNTIME_ENTRY_TYPE, {
				runtime,
				...(acknowledged ? { cloudAcknowledged: true } : {}),
			}),
	});
	// Only the branch entry changes this session's runtime; a saved user/project config applies by precedence.
	if (outcome.kind === "saved") {
		state.runtime = runtime;
		state.cloudAcknowledged = acknowledged;
	}
	return outcome;
}

function registerCursorRuntimeFlags(pi: Pick<ExtensionAPI, "registerFlag">): void {
	pi.registerFlag("cursor-runtime", {
		description: `Select Cursor runtime for this run: local or cloud (or set ${CURSOR_RUNTIME_ENV})`,
		type: "string",
		default: "",
	});
	pi.registerFlag("cursor-cloud-repo", {
		description: `Set Cursor cloud repository URL for this run (or set ${CURSOR_CLOUD_REPO_ENV})`,
		type: "string",
		default: "",
	});
	pi.registerFlag("cursor-cloud-branch", {
		description: `Set Cursor cloud branch/ref for this run (or set ${CURSOR_CLOUD_BRANCH_ENV})`,
		type: "string",
		default: "",
	});
	pi.registerFlag("cursor-cloud-context", {
		description: `Set Cursor cloud context handoff: never, fresh, or bootstrap (or set ${CURSOR_CLOUD_CONTEXT_ENV})`,
		type: "string",
		default: "",
	});
	pi.registerFlag("cursor-cloud-direct-push", {
		description: `Allow Cursor cloud direct push for this run (or set ${CURSOR_CLOUD_DIRECT_PUSH_ENV}=1)`,
		type: "boolean",
		default: false,
	});
	pi.registerFlag("cursor-cloud-auto-create-pr", {
		description: `Ask Cursor cloud to create a pull request for this run (or set ${CURSOR_CLOUD_AUTO_CREATE_PR_ENV}=1)`,
		type: "boolean",
		default: false,
	});
	pi.registerFlag("cursor-cloud-skip-reviewer-request", {
		description: `Ask Cursor cloud not to request you as a reviewer for this run (or set ${CURSOR_CLOUD_SKIP_REVIEWER_REQUEST_ENV}=1)`,
		type: "boolean",
		default: false,
	});
	pi.registerFlag("cursor-cloud-allow-local-state", {
		description: `Allow Cursor cloud to proceed with local-only state for this run (or set ${CURSOR_CLOUD_ALLOW_LOCAL_STATE_ENV}=1)`,
		type: "boolean",
		default: false,
	});
	pi.registerFlag("cursor-cloud-env", {
		description: `Reserved Cursor cloud env var names; env forwarding is not implemented yet (or set ${CURSOR_CLOUD_ENV_ENV})`,
		type: "string",
		default: "",
	});
	pi.registerFlag("cursor-cloud-env-from-files", {
		description: `Reserved Cursor cloud env-file forwarding flag; not implemented yet (or set ${CURSOR_CLOUD_ENV_FROM_FILES_ENV}=1)`,
		type: "boolean",
		default: false,
	});
	pi.registerFlag("cursor-cloud-env-type", {
		description: `Select Cursor-managed cloud environment type: cloud, pool, or machine (or set ${CURSOR_CLOUD_ENV_TYPE_ENV})`,
		type: "string",
		default: "",
	});
	pi.registerFlag("cursor-cloud-env-name", {
		description: `Select Cursor-managed cloud environment name (or set ${CURSOR_CLOUD_ENV_NAME_ENV})`,
		type: "string",
		default: "",
	});
	pi.registerFlag("cursor-cloud-ack", {
		description: `Acknowledge first-use Cursor cloud runtime risks for this run (or set ${CURSOR_CLOUD_ACK_ENV}=1)`,
		type: "boolean",
		default: false,
	});
	pi.registerFlag("cursor-auto-review", {
		description: `Enable Cursor SDK local Auto-review for this run (or set ${CURSOR_AUTO_REVIEW_ENV}=1)`,
		type: "boolean",
		default: false,
	});
	pi.registerFlag("cursor-sandbox", {
		description: `Enable Cursor SDK local sandboxing for this run (or set ${CURSOR_SANDBOX_ENV}=1)`,
		type: "boolean",
		default: false,
	});
	pi.registerFlag("cursor-local-force", {
		description: `Force-expire a stuck local Cursor SDK run before sending this run (or set ${CURSOR_LOCAL_FORCE_ENV}=1)`,
		type: "boolean",
		default: false,
	});
	pi.registerFlag("cursor-local-resume", {
		description: `Resume recorded local Cursor SDK agents for matching pi session branches (default; or set ${CURSOR_LOCAL_RESUME_ENV}=1)`,
		type: "boolean",
		default: false,
	});
	pi.registerFlag("cursor-no-local-resume", {
		description: `Disable local Cursor SDK agent resume for this run (or set ${CURSOR_LOCAL_RESUME_ENV}=0)`,
		type: "boolean",
		default: false,
	});
}

async function confirmCloudAcknowledgement(
	ctx: Pick<ExtensionContext, "hasUI" | "ui">,
	alreadyAcknowledged: boolean,
): Promise<boolean> {
	if (alreadyAcknowledged) {
		return true;
	}
	if (!ctx.hasUI) {
		ctx.ui.notify(
			`Cursor cloud runtime requires first-use acknowledgement. Pass --cursor-cloud-ack or set ${CURSOR_CLOUD_ACK_ENV}=1, then retry.`,
			"error",
		);
		return false;
	}
	const confirmed = await ctx.ui.confirm("Enable Cursor Cloud runtime?", CURSOR_CLOUD_ACK_DISCLOSURE);
	if (!confirmed) {
		ctx.ui.notify("Cursor cloud runtime change cancelled; no settings were written.", "info");
	}
	return confirmed;
}

function buildRuntimeSaveConfigCallback(
	ctx: ExtensionContext,
	raw: CursorRuntime,
	saveUser: boolean,
	saveProject: boolean,
	cloudAcknowledged: boolean,
): (() => void) | undefined {
	if (saveUser) {
		return () =>
			updateCursorSdkConfig(
				getCursorSdkUserConfigPath(),
				(current) =>
					mergeCursorSdkConfigForUpdate(current, {
						runtime: raw,
						...(cloudAcknowledged ? { cloud: { acknowledged: true } } : {}),
					}),
				{ newFileMode: 0o600 },
			);
	}
	if (saveProject) {
		return () =>
			updateCursorSdkConfig(getCursorSdkProjectConfigPath(ctx.cwd), (current) =>
				mergeCursorSdkConfigForUpdate(current, { runtime: raw }),
			);
	}
	return undefined;
}

function notifyRuntimeSaveOutcome(
	ctx: ExtensionContext,
	outcome: CursorPreferenceSaveOutcome,
	effectiveResolution: ReturnType<typeof resolveCursorStatusRuntime>,
	raw: CursorRuntime,
	saveUser: boolean,
	saveProject: boolean,
): void {
	const hasSaveConfig = saveUser || saveProject;
	const effective = (verb: "is" | "remains"): string =>
		effectiveResolution.kind === "valid"
			? ` Effective runtime ${verb} ${formatResolvedCursorRuntime(effectiveResolution.runtime)}.`
			: ` ${effectiveResolution.message}`;
	switch (outcome.kind) {
		case "failed": {
			const reason = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
			ctx.ui.notify(
				hasSaveConfig
					? `Failed to save Cursor runtime preference to ${saveUser ? "user" : "project"} config: ${reason}.${effective("remains")}`
					: `Persisting the session runtime entry failed. ${reason}.${effective("is")}`,
				"error",
			);
			return;
		}
		case "globalOnly":
			ctx.ui.notify(
				`${saveUser ? "User" : "Project"} config was saved, but persisting the session runtime entry failed. ${outcome.error instanceof Error ? outcome.error.message : String(outcome.error)}.${effective("is")}`,
				"error",
			);
			return;
		case "saved": {
			let saved = "";
			if (saveUser) {
				saved = " Saved to user config.";
			} else if (saveProject) {
				saved = " Saved to project config; cloud acknowledgement remains session/user-scoped.";
			}
			ctx.ui.notify(
				raw === "cloud"
					? `Cursor runtime request saved for this session and cloud risk acknowledged.${effective("is")}${saved}`
					: `Cursor runtime request saved for this session.${effective("is")}${saved}`,
				"info",
			);
			return;
		}
		default: {
			const _exhaustive: never = outcome;
			return _exhaustive;
		}
	}
}

function parseRuntimeCommandArgs(
	args: string,
):
	| { kind: "show" }
	| { kind: "invalid" }
	| { kind: "set"; runtime: CursorRuntime; saveUser: boolean; saveProject: boolean } {
	const tokens = args.trim().split(/\s+/).filter(Boolean);
	const raw = tokens[0];
	if (raw === undefined || raw.length === 0) {
		return { kind: "show" };
	}
	const saveUser = tokens.includes("--save-user");
	const saveProject = tokens.includes("--save-project");
	const extra = tokens.slice(1).filter((token) => token !== "--save-user" && token !== "--save-project");
	if ((raw !== "local" && raw !== "cloud") || extra.length > 0 || (saveUser && saveProject)) {
		return { kind: "invalid" };
	}
	return { kind: "set", runtime: raw, saveUser, saveProject };
}

async function handleCursorRuntimeCommand(
	pi: Pick<ExtensionAPI, "appendEntry" | "registerCommand">,
	refreshStatus: CursorStatusRefresh,
	args: string,
	ctx: ExtensionContext,
): Promise<void> {
	const scopeKey = cursorSettingsScopeForContext(ctx);
	const usage = "Usage: /cursor-runtime local|cloud [--save-user|--save-project]";
	const parsed = parseRuntimeCommandArgs(args);
	const currentResolution = resolveCursorStatusRuntime(ctx);
	if (parsed.kind === "show") {
		ctx.ui.notify(
			currentResolution.kind === "invalid"
				? `${currentResolution.message} ${usage}`
				: `Cursor runtime is ${formatResolvedCursorRuntime(currentResolution.runtime)}. ${usage}`,
			currentResolution.kind === "invalid" ? "error" : "info",
		);
		return;
	}
	if (parsed.kind === "invalid") {
		ctx.ui.notify(`Invalid Cursor runtime arguments. ${usage}`, "error");
		return;
	}
	if (currentResolution.kind === "invalid") {
		ctx.ui.notify(
			`${currentResolution.message} Fix the explicit override before changing the session runtime.`,
			"error",
		);
		return;
	}
	const scope = getCursorSessionScopeSnapshot(pi);
	if (parsed.saveProject && (scope.cwd !== ctx.cwd || !scope.projectTrusted)) {
		ctx.ui.notify(
			"Cannot save Cursor project config without explicit project-trust provenance. Ensure .pi/settings.json or another Pi project resource exists, trust the project, then restart pi; or restart with --approve. Project-local package installs must use --approve on every run that reads or writes .pi/cursor-sdk.json.",
			"error",
		);
		return;
	}
	const cloudAcknowledged =
		parsed.runtime === "cloud" &&
		(await confirmCloudAcknowledgement(ctx, resolveEffectiveCursorConfigForContext(ctx).cloud.acknowledged.value));
	if (parsed.runtime === "cloud" && !cloudAcknowledged) {
		return;
	}
	const saveConfig = buildRuntimeSaveConfigCallback(
		ctx,
		parsed.runtime,
		parsed.saveUser,
		parsed.saveProject,
		cloudAcknowledged,
	);
	const outcome = persistCursorRuntimePreference(pi, parsed.runtime, cloudAcknowledged, scopeKey, saveConfig);
	const effectiveResolution = resolveCursorStatusRuntime(ctx);
	refreshStatus(ctx);
	notifyRuntimeSaveOutcome(ctx, outcome, effectiveResolution, parsed.runtime, parsed.saveUser, parsed.saveProject);
}

function registerCursorRuntimeCommand(
	pi: Pick<ExtensionAPI, "appendEntry" | "registerCommand">,
	refreshStatus: CursorStatusRefresh,
): void {
	pi.registerCommand("cursor-runtime", {
		description: "Set Cursor runtime for this session: local or cloud",
		getArgumentCompletions: getCursorRuntimeArgumentCompletions,
		handler: (args, ctx) => handleCursorRuntimeCommand(pi, refreshStatus, args, ctx),
	});
}

export function registerCursorCloudRuntimeControls(
	pi: CursorRuntimeStateExtensionApi,
	options: { refreshStatus: CursorStatusRefresh },
): void {
	registerCursorCloudLifecycleLedger(pi);
	registerCursorRuntimeFlags(pi);
	registerCursorRuntimeCommand(pi, options.refreshStatus);
	pi.registerCommand("cursor-cloud", {
		description: "List, archive, or delete recorded Cursor cloud agents for this session branch",
		getArgumentCompletions: getCursorCloudLifecycleArgumentCompletions,
		handler: async (args, ctx) => {
			await runCursorCloudLifecycleCommand(pi, args, ctx);
		},
	});
}

export function resetCursorRuntimeStateForTests(): void {
	const cli = getCursorSessionSettings().cli;
	cli.config = {};
	cli.cloudEnvNames = undefined;
	cli.localForce = "notRequested";
	envLocalForce.consumed = false;
	getCursorSessionSettings().runtime = undefined;
	getCursorSessionSettings().cloudAcknowledged = false;
}
