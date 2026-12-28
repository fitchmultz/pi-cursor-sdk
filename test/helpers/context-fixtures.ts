import { vi } from "vitest";
import {
	InMemoryCredentialStore,
	type AssistantMessage,
	type AssistantMessageEvent,
	type Context,
} from "@earendil-works/pi-ai";
import {
	DEFAULT_COMPACTION_SETTINGS,
	ModelRegistry,
	ModelRuntime,
	SessionManager,
	type NormalizedBuildSystemPromptOptions,
	type ExtensionCommandContext,
	type ExtensionContext,
	type ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import { makeModel } from "./model-fixtures.js";
import type { ExtensionCommandContextOverrides, ExtensionContextOverrides } from "./pi-harness-types.js";
import { createRenderTheme } from "./render-fixtures.js";

const sharedTestModelRegistry = new ModelRegistry(
	await ModelRuntime.create({
		allowModelNetwork: false,
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
	}),
);

function getSharedTestModelRegistry(): ModelRegistry {
	return sharedTestModelRegistry;
}

export function createDefaultSystemPromptOptions(cwd: string): NormalizedBuildSystemPromptOptions {
	// Return-type checking supports the official and fork fixture superset.
	const options = {
		cwd,
		selectedTools: ["read", "bash", "edit", "write"],
		hiddenTools: [],
		toolSnippets: {},
		toolGuidelines: {},
		promptGuidelines: [],
		appendSystemPrompt: "",
		sections: {},
		sectionTools: {},
		contextFiles: [],
		skills: [],
	};
	return options;
}

function createMinimalSessionManager(
	cwd: string,
	overrides: Partial<ExtensionContext["sessionManager"]> = {},
): ExtensionContext["sessionManager"] {
	const canonical = SessionManager.inMemory(cwd);
	// Return-type checking supports the official and fork fixture superset.
	const defaultSessionManager = {
		getCwd: vi.fn(() => cwd),
		getSessionDir: vi.fn(() => ""),
		getSessionId: vi.fn(() => "test-session"),
		getSessionFile: vi.fn(() => undefined),
		getLeafId: vi.fn(() => null),
		getLeafEntry: vi.fn(() => undefined),
		getEntry: vi.fn(() => undefined),
		getEntryMetadata: vi.fn(() => undefined),
		iterateEntryMetadata: vi.fn(() => []),
		getLabel: vi.fn(() => undefined),
		getBranch: vi.fn(() => []),
		buildContextEntries: vi.fn(() => []),
		buildSessionProjection: vi.fn(() => canonical.buildSessionProjection()),
		getHeader: vi.fn(() => null),
		getEntries: vi.fn(() => []),
		getEntriesRevision: vi.fn(() => 0),
		getTree: vi.fn(() => []),
		getSessionName: vi.fn(() => undefined),
	};
	const sessionManager: ExtensionContext["sessionManager"] = defaultSessionManager;
	// Native contexts retain the manager object across events and commands.
	if (isCompleteSessionManager(overrides, sessionManager)) {
		return overrides;
	}
	return {
		...sessionManager,
		...overrides,
	};
}

function isCompleteSessionManager(
	candidate: Partial<ExtensionContext["sessionManager"]>,
	template: ExtensionContext["sessionManager"],
): candidate is ExtensionContext["sessionManager"] {
	return candidate instanceof SessionManager || Object.keys(template).every((key) => Object.hasOwn(candidate, key));
}

function createMinimalExtensionUi(): ExtensionContext["ui"] {
	return {
		select: vi.fn(async () => undefined),
		confirm: vi.fn(async () => false),
		input: vi.fn(async () => undefined),
		notify: vi.fn(),
		onTerminalInput: vi.fn(() => () => {}),
		setStatus: vi.fn(),
		setWorkingMessage: vi.fn(),
		setWorkingVisible: vi.fn(),
		setWorkingIndicator: vi.fn(),
		setHiddenThinkingLabel: vi.fn(),
		setWidget: vi.fn(),
		setFooter: vi.fn(),
		setHeader: vi.fn(),
		setTitle: vi.fn(),
		custom: async () => {
			throw new Error("Custom UI requires a native session in this test harness.");
		},
		pasteToEditor: vi.fn(),
		setEditorText: vi.fn(),
		getEditorText: vi.fn(() => ""),
		editor: vi.fn(async () => undefined),
		addAutocompleteProvider: vi.fn(),
		setEditorComponent: vi.fn(),
		getEditorComponent: vi.fn(() => undefined),
		theme: createRenderTheme(),
		getAllThemes: vi.fn(() => []),
		getTheme: vi.fn(() => undefined),
		setTheme: vi.fn(() => ({ success: true })),
		getToolsExpanded: vi.fn(() => false),
		setToolsExpanded: vi.fn(),
	} satisfies ExtensionContext["ui"];
}

function createMinimalExtensionContextInternal(overrides: ExtensionContextOverrides = {}): ExtensionToolContext {
	const cwd = overrides.cwd ?? process.cwd();
	const agentDir = overrides.agentDir ?? `${cwd}/.pi-agent`;
	const base = {
		ui: createMinimalExtensionUi(),
		mode: "tui" as const,
		hasUI: true,
		cwd,
		agentDir,
		sessionManager: createMinimalSessionManager(cwd, overrides.sessionManager),
		modelRegistry: getSharedTestModelRegistry(),
		model: makeModel("composer-2.5"),
		scopedModels: [],
		isIdle: vi.fn(() => true),
		isBashRunning: vi.fn(() => false),
		isProjectTrusted: vi.fn(() => true),
		signal: undefined,
		abort: vi.fn(),
		hasPendingMessages: vi.fn(() => false),
		hasPendingSteeringMessages: vi.fn(() => false),
		getPendingNextTurnCount: vi.fn(() => 0),
		getPendingInputCount: vi.fn(() => 0),
		shutdown: vi.fn(),
		getContextUsage: vi.fn(() => undefined),
		getCompactionSettings: vi.fn(() => ({ ...DEFAULT_COMPACTION_SETTINGS })),
		compact: vi.fn(),
		getSystemPrompt: vi.fn(() => ""),
		tools: [],
		executeTool: vi.fn(async () => {
			throw new Error("Nested tool execution requires a native session in this test harness.");
		}),
		// The fork exposes this on tool contexts; keep the fixture a superset of official Pi.
		runInBackground: vi.fn(() => {
			throw new Error("Background tool runs require a native session in this test harness.");
		}),
	};
	// Return-type checking supports the official and fork fixture superset.
	const context = {
		...base,
		...overrides,
		agentDir,
		ui: {
			...base.ui,
			...overrides.ui,
		},
		sessionManager: base.sessionManager,
	};
	return context;
}

function createMinimalExtensionCommandContextInternal(
	overrides: ExtensionCommandContextOverrides = {},
): ExtensionCommandContext {
	const base = createMinimalExtensionContextInternal(overrides);
	const agentDir = overrides.agentDir ?? `${base.cwd}/.pi-agent`;
	// Return-type checking supports the official and fork fixture superset.
	const context = {
		...base,
		...overrides,
		agentDir,
		getSystemPromptOptions: overrides.getSystemPromptOptions ?? vi.fn(() => createDefaultSystemPromptOptions(base.cwd)),
		waitForIdle: overrides.waitForIdle ?? vi.fn(async () => undefined),
		newSession: overrides.newSession ?? vi.fn(async () => ({ cancelled: false })),
		fork: overrides.fork ?? vi.fn(async () => ({ cancelled: false })),
		navigateTree: overrides.navigateTree ?? vi.fn(async () => ({ cancelled: false })),
		switchSession: overrides.switchSession ?? vi.fn(async () => ({ cancelled: false })),
		reload: overrides.reload ?? vi.fn(async () => undefined),
		ui: {
			...base.ui,
			...overrides.ui,
		},
		sessionManager: base.sessionManager,
	};
	return context;
}

export function createExtensionTestContext(ctxOverrides: ExtensionContextOverrides = {}): ExtensionToolContext {
	return createMinimalExtensionContextInternal(ctxOverrides);
}

export function createExtensionCommandContext(
	ctxOverrides: ExtensionCommandContextOverrides = {},
): ExtensionCommandContext {
	return createMinimalExtensionCommandContextInternal(ctxOverrides);
}

export function makeContext(
	messages: Context["messages"] = [{ role: "user", content: "Hello", timestamp: 1 }],
): Context {
	return {
		systemPrompt: "Be helpful.",
		messages,
	};
}

export function makeAssistantMessage(text = "Done", timestamp = 2): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "cursor-sdk",
		provider: "cursor",
		model: "test-model",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp,
	};
}

export async function collectEvents<TEvent>(stream: AsyncIterable<TEvent>): Promise<TEvent[]> {
	const events: TEvent[] = [];
	for await (const event of stream) {
		events.push(event);
	}
	return events;
}

export async function collectAssistantEvents(
	stream: AsyncIterable<AssistantMessageEvent>,
): Promise<AssistantMessageEvent[]> {
	return collectEvents(stream);
}
