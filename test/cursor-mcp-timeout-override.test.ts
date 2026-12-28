import { captureProviderTestOwnership } from "./helpers/cursor-provider-ownership.js";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { makeModel, makeContext, makeAssistantMessage } from "./helpers/pi-harness.js";
import { assert, afterEach, describe, expect, it, vi } from "vitest";
import { installedCursorModules, requireRecord } from "./helpers/cursor-sdk-installed-modules.js";
import {
	installCursorMcpToolTimeoutOverride,
	restoreCursorMcpToolTimeoutOverride,
} from "../src/cursor-mcp-timeout-override.js";

afterEach(() => {
	restoreCursorMcpToolTimeoutOverride();
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

type ClientTransport = {
	start: () => Promise<void>;
	close: () => Promise<void>;
	send: (message: { method: string; id: unknown; params?: { _meta?: { progressToken?: unknown } } }) => Promise<void>;
	onmessage?: (message: unknown) => void;
	onclose?: () => void;
};
type RequestOptions = { timeout: number; resetTimeoutOnProgress?: boolean; onprogress?: () => void };
type InstalledClient = {
	connect: (transport: ClientTransport) => Promise<void>;
	close: () => Promise<void>;
	listTools: (params?: undefined, options?: RequestOptions) => Promise<unknown>;
	listPrompts: () => Promise<unknown>;
	callTool: (
		tool: { name: string; arguments?: object },
		schema?: undefined,
		options?: RequestOptions,
	) => Promise<unknown>;
};
function isInstalledClient(value: unknown): value is new (info: { name: string; version: string }) => InstalledClient {
	if (typeof value !== "function") {
		return false;
	}
	const prototype: unknown = value.prototype;
	if (typeof prototype !== "object" || prototype === null) {
		return false;
	}
	return ["connect", "close", "listTools", "listPrompts", "callTool"].every(
		(key) => typeof requireRecord(prototype)[key] === "function",
	);
}

// The installed SDK MCP client over an offline transport. `timers` records each
// delay that reaches the global timer installed before any override.
async function offlineInstalledMcpClient() {
	const modules = await installedCursorModules();
	const exports = modules("/@modelcontextprotocol/sdk/dist/esm/client/index.js");
	const Client = Object.values(exports).find(isInstalledClient);
	assert.isDefined(Client);
	const timers: number[] = [];
	const original = globalThis.setTimeout;
	vi.stubGlobal(
		"setTimeout",
		new Proxy(original, {
			apply(target, receiver, args: unknown[]): unknown {
				const delay = args[1];
				if (typeof delay === "number") {
					timers.push(delay);
				}
				return Reflect.apply(target, receiver, args);
			},
		}),
	);
	const transport: ClientTransport = {
		start: async () => {},
		close: async () => {
			transport.onclose?.();
		},
		send: async (message) => {
			if (message.method === "initialize") {
				transport.onmessage?.({
					jsonrpc: "2.0",
					id: message.id,
					result: {
						protocolVersion: "2025-11-25",
						capabilities: { tools: {}, prompts: {} },
						serverInfo: { name: "offline", version: "1" },
					},
				});
			}
		},
	};
	return { client: new Client({ name: "offline-contract", version: "1" }), transport, timers };
}

describe("Cursor MCP timeout override", () => {
	it("applies scoped defaults to actual installed SDK MCP requests without minifier coupling", async () => {
		const { client, transport, timers } = await offlineInstalledMcpClient();
		const pending: Promise<unknown>[] = [];
		installCursorMcpToolTimeoutOverride();
		try {
			await client.connect(transport);
			expect(timers).toContain(10_000);
			timers.length = 0;
			pending.push(client.listTools().catch(() => {}));
			expect(timers).toContain(10_000);
			timers.length = 0;
			pending.push(client.listTools(undefined, { timeout: 120_000 }).catch(() => {}));
			expect(timers).toEqual([120_000]);
			timers.length = 0;
			pending.push(client.callTool({ name: "offline", arguments: {} }).catch(() => {}));
			expect(timers).toContain(3_600_000);
			timers.length = 0;
			pending.push(client.listPrompts().catch(() => {}));
			expect(timers).toContain(60_000);
			timers.length = 0;
			pending.push(client.callTool({ name: "offline" }, undefined, { timeout: 1234 }).catch(() => {}));
			expect(timers).toContain(1234);
			timers.length = 0;
			vi.stubEnv("PI_CURSOR_MCP_TOOL_TIMEOUT_SECONDS", "120");
			installCursorMcpToolTimeoutOverride();
			pending.push(client.callTool({ name: "offline", arguments: {} }).catch(() => {}));
			expect(timers).toContain(120_000);
		} finally {
			await client.close();
			await Promise.all(pending);
			restoreCursorMcpToolTimeoutOverride();
			vi.unstubAllGlobals();
		}
	});

	it("keeps the original tool timeout when SDK progress rearms the idle timer", async () => {
		const { client, transport, timers } = await offlineInstalledMcpClient();
		let pending: Promise<unknown> | undefined;
		installCursorMcpToolTimeoutOverride();
		try {
			await client.connect(transport);
			const send = vi.spyOn(transport, "send");
			const onprogress = vi.fn<() => void>();
			timers.length = 0;
			pending = client
				.callTool({ name: "offline" }, undefined, {
					timeout: 120_000,
					resetTimeoutOnProgress: true,
					onprogress,
				})
				.catch(() => {});
			expect(timers).toEqual([3_600_000]);
			assert.isDefined(send.mock.calls[0]);
			const progressToken = send.mock.calls[0][0].params?._meta?.progressToken;
			assert.isDefined(progressToken);

			// Changing the default for future calls must not change this request.
			vi.stubEnv("PI_CURSOR_MCP_TOOL_TIMEOUT_SECONDS", "300");
			installCursorMcpToolTimeoutOverride();
			timers.length = 0;
			transport.onmessage?.({
				jsonrpc: "2.0",
				method: "notifications/progress",
				params: { progressToken, progress: 1 },
			});
			await new Promise<void>((resolve) => {
				setImmediate(resolve);
			});
			expect(onprogress).toHaveBeenCalledOnce();
			expect(timers).toEqual([3_600_000]);
		} finally {
			await client.close();
			await pending;
			restoreCursorMcpToolTimeoutOverride();
			vi.unstubAllGlobals();
		}
	});

	it("restores only its own timer wrapper and forwards SDK defaults through a later owner's wrapper", async () => {
		const { client, transport, timers } = await offlineInstalledMcpClient();
		const pending: Promise<unknown>[] = [];
		const callToolDelays = () => {
			timers.length = 0;
			pending.push(client.callTool({ name: "offline", arguments: {} }).catch(() => {}));
			return [...timers];
		};
		try {
			await client.connect(transport);
			installCursorMcpToolTimeoutOverride();
			const cursorSetTimeout = globalThis.setTimeout;
			const laterSetTimeout = new Proxy(cursorSetTimeout, {});
			globalThis.setTimeout = laterSetTimeout;
			expect(callToolDelays()).toEqual([3_600_000]);

			restoreCursorMcpToolTimeoutOverride();
			expect(globalThis.setTimeout).toBe(laterSetTimeout);
			expect(callToolDelays()).toEqual([60_000]);

			installCursorMcpToolTimeoutOverride();
			expect(callToolDelays()).toEqual([3_600_000]);
			restoreCursorMcpToolTimeoutOverride();
			expect(globalThis.setTimeout).toBe(laterSetTimeout);

			// The later owner releases by reinstalling the wrapper it captured.
			globalThis.setTimeout = cursorSetTimeout;
			expect(callToolDelays()).toEqual([60_000]);
		} finally {
			await client.close();
			await Promise.all(pending);
			vi.unstubAllGlobals();
		}
	});

	it("installs the override before Cursor session agent acquisition", async () => {
		vi.resetModules();
		const calls: string[] = [];
		vi.doMock("../src/cursor-mcp-timeout-override.js", () => ({
			installCursorMcpToolTimeoutOverride: () => calls.push("install"),
		}));
		vi.doMock("../src/cursor-session-agent.js", () => ({
			acquireSessionCursorAgent: async () => {
				calls.push("acquire");
				throw new Error("stop before Cursor agent creation");
			},
			buildCursorSessionSendPrompt: vi.fn<() => void>(),
			planCursorSessionSend: vi.fn<() => void>(),
			resetSessionCursorAgent: vi.fn<() => void>(),
		}));
		const { prepareCursorProviderTurn, resolveCursorProviderTurnConfig } =
			await import("../src/cursor-provider-turn-prepare.js");

		await expect(
			prepareCursorProviderTurn({
				nativeToolsEnabled: true,
				params: {
					...captureProviderTestOwnership(makeModel(), makeContext()),
					model: makeModel("cursor/composer-2.5"),
					context: makeContext(),
					stream: createAssistantMessageEventStream(),
					partial: { ...makeAssistantMessage(), content: [] },
					sdkEventDebugRef: {},
				},
				cwd: process.cwd(),
				resolvedApiKey: "key",
				sdkEventDebug: undefined,
				throwIfAborted: vi.fn<() => void>(),
				resolvedConfig: resolveCursorProviderTurnConfig(process.cwd()),
			}),
		).rejects.toThrow("stop before Cursor agent creation");

		expect(calls).toEqual(["install", "acquire"]);
		vi.doUnmock("../src/cursor-mcp-timeout-override.js");
		vi.doUnmock("../src/cursor-session-agent.js");
		vi.resetModules();
	}, 15_000);

	it("uses a 10s connect default and supports explicit connect overrides", () => {
		for (const [ms, seconds, expected] of [
			[undefined, undefined, 10_000],
			[undefined, "5", 5_000],
			["500", undefined, 1_000],
			["120000", undefined, 60_000],
		] as const) {
			vi.stubEnv("PI_CURSOR_MCP_CONNECT_TIMEOUT_MS", ms);
			vi.stubEnv("PI_CURSOR_MCP_CONNECT_TIMEOUT_SECONDS", seconds);
			expect(installCursorMcpToolTimeoutOverride().connectTimeoutMs).toBe(expected);
		}
	});

	it("does not extend unrelated 60s timers", () => {
		vi.useFakeTimers();
		installCursorMcpToolTimeoutOverride();
		const callback = vi.fn<() => void>();

		setTimeout(callback, 60_000);

		vi.advanceTimersByTime(60_000);
		expect(callback).toHaveBeenCalledTimes(1);
	});

	it("keeps non-default timer calls on the cheap no-stack fast path", () => {
		vi.useFakeTimers();
		installCursorMcpToolTimeoutOverride();
		const OriginalError = globalThis.Error;
		let stackCaptures = 0;
		const CountingError = class extends OriginalError {
			constructor(message?: string) {
				super(message);
				stackCaptures += 1;
			}
		};
		vi.stubGlobal("Error", CountingError);
		try {
			setTimeout(vi.fn<() => void>(), 1);
			expect(stackCaptures).toBe(0);

			setTimeout(vi.fn<() => void>(), 60_000);
			expect(stackCaptures).toBe(1);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("uses a 3600s default and supports explicit second or millisecond overrides", () => {
		for (const [ms, seconds, expected] of [
			[undefined, undefined, 3_600_000],
			[undefined, "120", 120_000],
			["250000", "120", 250_000],
			["500", undefined, 60_000],
			["999999999999", undefined, 2_147_483_647],
		] as const) {
			vi.stubEnv("PI_CURSOR_MCP_TOOL_TIMEOUT_MS", ms);
			vi.stubEnv("PI_CURSOR_MCP_TOOL_TIMEOUT_SECONDS", seconds);
			expect(installCursorMcpToolTimeoutOverride().timeoutMs).toBe(expected);
		}
	});
});
