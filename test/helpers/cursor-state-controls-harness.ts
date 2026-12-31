import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, vi, type Mock } from "vitest";
import type { ModelListItem } from "@cursor/sdk";
import type { Api } from "@earendil-works/pi-ai";
import type {
	ExtensionCommandContext,
	ExtensionContext,
	ExtensionToolContext,
	SessionEntry,
	ToolInfo,
} from "@earendil-works/pi-coding-agent";
import { CURSOR_HTTP1_ENV } from "../../src/cursor-config.js";
import { registerCursorSessionScope } from "../../src/cursor-session-scope.js";
import { __testUtils, registerCursorRuntimeControls } from "../../src/cursor-state.js";
import { __testUtils as modelDiscoveryTestUtils } from "../../src/model-discovery.js";
import {
	createExtensionCommandContext,
	createExtensionTestContext,
	createPiHarness,
	makeHarnessModel,
	type PiHarness,
} from "./pi-harness.js";
import { required } from "./required.js";

export const CURSOR_STATE_MODEL_ITEMS: ModelListItem[] = [
	{
		id: "composer-2",
		displayName: "Cursor Composer 2",
		parameters: [{ id: "fast", displayName: "Fast", values: [{ value: "false" }, { value: "true" }] }],
		variants: [
			{
				params: [{ id: "fast", value: "true" }],
				displayName: "Cursor Composer 2",
				isDefault: true,
			},
		],
	},
	{
		id: "composer-2.5",
		displayName: "Cursor Composer 2.5",
		aliases: ["composer-2-5"],
		parameters: [{ id: "fast", displayName: "Fast", values: [{ value: "false" }, { value: "true" }] }],
		variants: [
			{
				params: [{ id: "fast", value: "true" }],
				displayName: "Cursor Composer 2.5",
				isDefault: true,
			},
		],
	},
	{
		id: "gpt-5.5",
		displayName: "GPT-5.5",
		parameters: [
			{ id: "context", displayName: "Context", values: [{ value: "1m" }, { value: "272k" }] },
			{ id: "reasoning", displayName: "Reasoning", values: [{ value: "none" }, { value: "medium" }] },
			{ id: "fast", displayName: "Fast", values: [{ value: "false" }, { value: "true" }] },
		],
		variants: [
			{
				params: [
					{ id: "context", value: "1m" },
					{ id: "reasoning", value: "medium" },
					{ id: "fast", value: "false" },
				],
				displayName: "GPT-5.5",
				isDefault: true,
			},
		],
	},
	{
		id: "gemini-3.1-pro",
		displayName: "Gemini 3.1 Pro",
		variants: [{ params: [], displayName: "Gemini 3.1 Pro", isDefault: true }],
	},
];

export function makeCustomSessionEntry(id: string, customType: string, data: Record<string, unknown>): SessionEntry {
	return {
		type: "custom",
		id,
		parentId: null,
		timestamp: new Date(0).toISOString(),
		customType,
		data,
	};
}

export function makeRuntimeSessionEntry(runtime: "local" | "cloud", cloudAcknowledged = false): SessionEntry {
	return makeCustomSessionEntry(`runtime-${runtime}`, "cursor-runtime-state", {
		runtime,
		...(cloudAcknowledged ? { cloudAcknowledged } : {}),
	});
}

export function setupCursorStateTestEnv(
	prefix: string,
	envNames: readonly string[] = [],
): { getAgentDir: () => string } {
	let agentDir = "";
	const trackedEnvNames = [...new Set(["PI_CODING_AGENT_DIR", CURSOR_HTTP1_ENV, ...envNames])];
	const originalEnv = new Map<string, string | undefined>();

	beforeEach(() => {
		agentDir = mkdtempSync(join(tmpdir(), prefix));
		for (const name of trackedEnvNames) {
			originalEnv.set(name, process.env[name]);
			delete process.env[name];
		}
		process.env["PI_CODING_AGENT_DIR"] = agentDir;
		__testUtils.resetCursorModeStateForTests();
		modelDiscoveryTestUtils.registerModelItems(CURSOR_STATE_MODEL_ITEMS);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		for (const name of trackedEnvNames) {
			const value = originalEnv.get(name);
			if (value === undefined) {
				delete process.env[name];
			} else {
				process.env[name] = value;
			}
		}
		originalEnv.clear();
		rmSync(agentDir, { recursive: true, force: true });
		vi.clearAllMocks();
	});

	return {
		getAgentDir: () => agentDir,
	};
}

export interface CursorStateControlsHarnessOptions {
	modelId?: string;
	provider?: string;
	api?: Api;
	branch?: SessionEntry[];
	flagValues?: Record<string, boolean | string | undefined>;
	activeTools?: string[];
	initialTools?: ToolInfo[];
	mode?: ExtensionContext["mode"];
	hasUI?: boolean;
	confirm?: boolean;
	cwd?: string;
	projectTrusted?: boolean;
	sessionManager?: ExtensionContext["sessionManager"];
	registerSessionScope?: boolean;
}

export interface CursorStateControlsHarness {
	pi: PiHarness;
	ctx: ExtensionToolContext;
	commandCtx: ExtensionCommandContext;
	commands: PiHarness["_commands"];
	confirm: Mock<ExtensionContext["ui"]["confirm"]>;
	notify: Mock<ExtensionContext["ui"]["notify"]>;
	setStatus: Mock<ExtensionContext["ui"]["setStatus"]>;
	getBranch: Mock<() => SessionEntry[]>;
	startSession: (reason?: "startup" | "reload" | "fork") => Promise<void>;
	triggerTree: () => Promise<void>;
	runCommand: (name: string, args?: string) => Promise<void>;
}

export function createCursorStateControlsHarness(
	options: CursorStateControlsHarnessOptions = {},
): CursorStateControlsHarness {
	const pi = createPiHarness({
		...(options.flagValues !== undefined && { flagValues: options.flagValues }),
		...(options.activeTools !== undefined && { activeTools: options.activeTools }),
		...(options.initialTools !== undefined && { initialTools: options.initialTools }),
	});
	const confirm = vi.fn<ExtensionContext["ui"]["confirm"]>(async () => options.confirm ?? false);
	const notify = vi.fn<ExtensionContext["ui"]["notify"]>();
	const setStatus = vi.fn<ExtensionContext["ui"]["setStatus"]>();
	const isProjectTrusted = vi.fn<() => boolean>(() => options.projectTrusted ?? true);
	const getBranch = vi.fn<() => SessionEntry[]>(() => options.branch ?? []);
	const ctx = createExtensionTestContext({
		cwd: options.cwd ?? process.cwd(),
		mode: options.mode ?? "tui",
		hasUI: options.hasUI ?? true,
		isProjectTrusted,
		model:
			options.modelId !== undefined
				? makeHarnessModel(options.provider ?? "cursor", options.api ?? "cursor-sdk", options.modelId)
				: undefined,
		ui: { confirm, notify, setStatus },
		sessionManager: options.sessionManager ?? { getBranch },
	});
	if (options.registerSessionScope !== false) {
		registerCursorSessionScope(pi);
	}
	registerCursorRuntimeControls(pi);
	const commandCtx = createExtensionCommandContext({
		cwd: ctx.cwd,
		mode: ctx.mode,
		hasUI: ctx.hasUI,
		isProjectTrusted,
		model: ctx.model,
		ui: ctx.ui,
		sessionManager: ctx.sessionManager,
	});
	const startSession = (reason: "startup" | "reload" | "fork" = "startup") =>
		pi.invokeEventWithContext("session_start", { type: "session_start", reason }, ctx);
	const triggerTree = () =>
		pi.invokeEventWithContext("session_tree", { type: "session_tree", oldLeafId: null, newLeafId: null }, ctx);
	const runCommand = (name: string, args = "") =>
		required(pi._commands.get(name), `Expected ${name} command`).handler(args, commandCtx);

	return {
		pi,
		ctx,
		commandCtx,
		commands: pi._commands,
		confirm,
		notify,
		setStatus,
		getBranch,
		startSession,
		triggerTree,
		runCommand,
	};
}
