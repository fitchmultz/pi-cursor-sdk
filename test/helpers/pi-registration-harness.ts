import { vi } from "vitest";
import type { Provider } from "@earendil-works/pi-ai";
import {
	createEventBus,
	defineTool,
	type ExtensionAPI,
	type ProviderConfig,
	type ToolInfo,
} from "@earendil-works/pi-coding-agent";
import type { CursorNativeToolDisplayExtensionApi } from "../../src/cursor-native-tool-display-registration.js";
import type cursorExtensionFactory from "../../src/index.js";
import { createExtensionCommandContext } from "./context-fixtures.js";
import { createHarnessEventApi, isMockInstance } from "./event-harness.js";
import {
	DEFAULT_ACTIVE_TOOL_NAMES,
	DEFAULT_BUILTIN_TOOL_NAMES,
	createBuiltinToolInfo,
	createTestToolInfo,
} from "./tool-fixtures.js";
import type {
	BridgePiHarness,
	ExtensionCommandContextOverrides,
	PiHarness,
	PiHarnessOptions,
	RegisteredCommandOptions,
	RegisteredTool,
} from "./pi-harness-types.js";

/** Pi harness surface accepted by `src/index.ts` extension factory registration. */
export type CursorExtensionRegistrationPi = Parameters<typeof cursorExtensionFactory>[0];

export function createBridgePiHarness(options: { active: string[]; tools: ToolInfo[] }): BridgePiHarness {
	const eventApi = createHarnessEventApi();
	return {
		...eventApi,
		getActiveTools: vi.fn<ExtensionAPI["getActiveTools"]>(() => [...options.active]),
		getAllTools: vi.fn<ExtensionAPI["getAllTools"]>(() => [...options.tools]),
		setActiveTools: vi.fn<ExtensionAPI["setActiveTools"]>(),
	};
}

/** Canonical configurable fake pi surface for extension, provider, and session tests. */
export function createPiHarness(options: PiHarnessOptions = {}): PiHarness {
	const eventApi = createHarnessEventApi();
	const registered: PiHarness["_registered"] = [];
	const commands = new Map<string, RegisteredCommandOptions>();
	const tools: RegisteredTool[] = [];
	const initialTools =
		options.initialTools ?? [...DEFAULT_BUILTIN_TOOL_NAMES].map((name) => createBuiltinToolInfo(name));
	// Native getAllTools returns the extension's sourceInfo object, not a clone.
	const sourceInfo: ToolInfo["sourceInfo"] = {
		source: "test",
		path: "pi-cursor-sdk-test",
		scope: "temporary",
		origin: "top-level",
	};
	let activeToolNames = [...(options.activeTools ?? DEFAULT_ACTIVE_TOOL_NAMES)];

	const resolveFlagValue = (name: string): boolean | string | undefined => {
		if (Object.hasOwn(options.flagValues ?? {}, name)) {
			return options.flagValues?.[name];
		}
		return options.defaultFlagValue ?? false;
	};

	const runCommand = async (
		name: string,
		args = "",
		ctxOverrides: ExtensionCommandContextOverrides = {},
	): Promise<void> => {
		const command = commands.get(name);
		if (!command) {
			throw new Error(`Command not registered: ${name}`);
		}
		await command.handler(args, createExtensionCommandContext(ctxOverrides));
	};

	const registerProvider = vi.fn((providerOrName: Provider | string, config?: ProviderConfig) => {
		if (typeof providerOrName !== "string") {
			registered.push({
				name: providerOrName.id,
				provider: providerOrName,
				config: {
					name: providerOrName.name,
					...(providerOrName.baseUrl !== undefined && { baseUrl: providerOrName.baseUrl }),
					api: providerOrName.getModels()[0]?.api ?? "cursor-sdk",
					models: [...providerOrName.getModels()],
					streamSimple: (model, context, streamOptions) => providerOrName.streamSimple(model, context, streamOptions),
				},
			});
			return;
		}
		if (!config) {
			throw new Error("Missing legacy provider config");
		}
		registered.push({ name: providerOrName, config });
	});
	const registerToolBox: { fn: ExtensionAPI["registerTool"] } = {
		fn: (tool) => {
			tools.push(defineTool(tool));
		},
	};
	const registerToolSpy = vi.spyOn(registerToolBox, "fn");
	if (!isMockInstance(registerToolBox.fn, registerToolSpy)) {
		throw new Error("Expected vi.spyOn to install registerTool mock instance in place");
	}
	const registerTool = registerToolBox.fn;

	const eventsEmitted: Array<{ channel: string; data: unknown }> = [];
	const eventBus = createEventBus();
	const events: ExtensionAPI["events"] = {
		emit: (channel: string, data: unknown) => {
			eventsEmitted.push({ channel, data });
			eventBus.emit(channel, data);
		},
		on: (channel, handler) => eventBus.on(channel, handler),
	};

	return {
		...eventApi,
		getSettings: vi.fn<ExtensionAPI["getSettings"]>(() => ({ shellPath: "/bin/sh" })),
		registerProvider,
		registerFlag: vi.fn<ExtensionAPI["registerFlag"]>(),
		registerCommand: vi.fn<ExtensionAPI["registerCommand"]>((name: string, command) => {
			commands.set(name, command);
		}),
		registerTool,
		getAllTools: vi.fn<ExtensionAPI["getAllTools"]>(() => {
			const toolsByName = new Map<string, ToolInfo>();
			for (const tool of initialTools) {
				toolsByName.set(tool.name, tool);
			}
			for (const tool of tools) {
				toolsByName.set(tool.name, {
					...createTestToolInfo(tool.name, tool.parameters, tool.description),
					sourceInfo,
				});
			}
			return [...toolsByName.values()];
		}),
		getActiveTools: vi.fn<ExtensionAPI["getActiveTools"]>(() => [...activeToolNames]),
		setActiveTools: vi.fn<ExtensionAPI["setActiveTools"]>((toolNames: string[]) => {
			activeToolNames = [...toolNames];
		}),
		sendMessage: vi.fn<ExtensionAPI["sendMessage"]>(),
		getFlag: vi.fn<ExtensionAPI["getFlag"]>((name: string) => resolveFlagValue(name)),
		appendEntry: vi.fn<ExtensionAPI["appendEntry"]>(),
		events,
		_eventsEmitted: eventsEmitted,
		runCommand,
		_registered: registered,
		_commands: commands,
		_tools: tools,
		_activeToolNames: () => [...activeToolNames],
	};
}

export function createExtensionRegistrationPi(
	options: PiHarnessOptions = {},
): PiHarness & CursorExtensionRegistrationPi {
	const harness = createPiHarness(options);
	return harness;
}

export type { CursorNativeToolDisplayExtensionApi };
