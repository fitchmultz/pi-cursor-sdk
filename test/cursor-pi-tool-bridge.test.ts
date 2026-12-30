import { getField, getString } from "../src/cursor-record-utils.js";
import { required } from "./helpers/required.js";
import { assert, describe, it, expect, vi, afterEach } from "vitest";
import { createServer as createHttpServer, request as httpRequest, Server as HttpServer } from "node:http";
import { getDefaultResultOrder, setDefaultResultOrder } from "node:dns";
import { lookup } from "node:dns/promises";
import {
	createServer as createNetServer,
	getDefaultAutoSelectFamily,
	setDefaultAutoSelectFamily,
	Server as NetServer,
} from "node:net";
import ts from "@typescript/typescript6";
import {
	installedCursorModuleDeclarations,
	installedCursorModules,
	requireFunction,
	requireRecord,
} from "./helpers/cursor-sdk-installed-modules.js";
import { resolveCursorPiToolBridgePortRange } from "../src/cursor-pi-tool-bridge-env.js";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { type Context, type ToolResultMessage, normalizeContext } from "@earendil-works/pi-ai";
import { convertResponsesMessages } from "@earendil-works/pi-ai/api/openai-responses-shared";
import type { ToolInfo } from "@earendil-works/pi-coding-agent";
import { Type, type TSchema } from "typebox";
import {
	createBridgePiHarness,
	createBuiltinToolInfo,
	createTestToolInfo,
	getCursorPiBridgeMcpUrl,
	makeAssistantMessage,
	makeHarnessModel,
} from "./helpers/pi-harness.js";
import {
	registerCursorNativeToolDisplayState,
	__testUtils as nativeToolDisplayTestUtils,
} from "../src/cursor-native-tool-display-state.js";
import {
	CURSOR_PI_BRIDGE_TOOL_CALL_ID_MAX_LENGTH,
	buildCursorPiBridgeToolCallId,
	isCursorPiBridgeToolCallId,
} from "../src/cursor-pi-tool-bridge-constants.js";
import {
	__testUtils,
	buildCursorPiToolBridgeSnapshot,
	buildCursorPiToolBridgeSurfaceSignature,
	registerCursorPiToolBridge,
	resolveCursorPiToolBridgeBuiltinsEnabled,
	resolveCursorPiToolBridgeDebugEnabled,
	resolveCursorPiToolBridgeEnabled,
	type CursorPiToolBridgeRun,
	type CursorPiBridgeToolRequest,
} from "../src/cursor-pi-tool-bridge.js";

function createToolInfo(
	name: string,
	description = `${name} description`,
	parameters: TSchema = Type.Object({}),
): ToolInfo {
	return createTestToolInfo(name, parameters, description);
}

function sleep(ms: number): Promise<void> {
	return new Promise<void>((resolve) => {
		setTimeout(resolve, ms);
	});
}

function requestStatus(url: string, headers: Record<string, string>): Promise<number> {
	return new Promise((resolve, reject) => {
		const request = httpRequest(url, { method: "POST", headers }, (response) => {
			response.resume();
			resolve(response.statusCode ?? 0);
		});
		request.on("error", reject);
		request.end();
	});
}

async function waitForQueuedRequests(
	run: CursorPiToolBridgeRun,
): Promise<[CursorPiBridgeToolRequest, ...CursorPiBridgeToolRequest[]]> {
	for (let attempt = 0; attempt < 100; attempt += 1) {
		const requests = run.takeQueuedToolRequests();
		const [first, ...rest] = requests;
		if (first) {
			return [first, ...rest];
		}
		await sleep(10);
	}
	throw new Error("Timed out waiting for queued bridge request");
}

async function connectClient(url: string) {
	const client = new Client({ name: "pi-cursor-sdk-test", version: "1.0.0" });
	const transport = new StreamableHTTPClientTransport(new URL(url));
	try {
		await client.connect(transport);
	} catch (error) {
		await client.close().catch(() => undefined);
		await transport.close().catch(() => undefined);
		throw error;
	}
	return { client, transport };
}

async function connectInstalledClient(url: string) {
	const modules = await installedCursorModules();
	type InstalledTransport = { close: () => Promise<void> };
	type InstalledClient = Pick<Client, "listTools" | "close"> & {
		connect: (transport: InstalledTransport) => Promise<void>;
	};
	function hasMethods(value: unknown, methods: string[]) {
		if (typeof value !== "function") {
			return false;
		}
		const prototype: unknown = value.prototype;
		return (
			typeof prototype === "object" &&
			prototype !== null &&
			methods.every((key) => typeof requireRecord(prototype)[key] === "function")
		);
	}
	const clients = Object.values(modules("/@modelcontextprotocol/sdk/dist/esm/client/index.js")).filter(
		(value): value is new (info: { name: string; version: string }) => InstalledClient =>
			hasMethods(value, ["callTool", "listTools", "connect", "close"]),
	);
	const transports = Object.values(modules("/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js")).filter(
		(value): value is new (url: URL) => InstalledTransport => hasMethods(value, ["send", "terminateSession", "close"]),
	);
	expect(clients).toHaveLength(1);
	expect(transports).toHaveLength(1);
	const InstalledClient = required(clients[0]);
	const InstalledTransport = required(transports[0]);
	const client = new InstalledClient({ name: "installed-cursor-bridge-contract", version: "1" });
	const transport = new InstalledTransport(new URL(url));
	try {
		await client.connect(transport);
	} catch (error) {
		await client.close().catch(() => undefined);
		await transport.close().catch(() => undefined);
		throw error;
	}
	return { client, transport };
}

function getBridgeEndpointMaterial(run: CursorPiToolBridgeRun) {
	const bridgeUrl = getCursorPiBridgeMcpUrl(run);
	const url = new URL(bridgeUrl);
	const segments = url.pathname.split("/").filter(Boolean);
	expect(segments).toHaveLength(3);
	expect(segments[0]).toBe("cursor-pi-tool-bridge");
	expect(segments[2]).toBe("mcp");
	return {
		url,
		endpointPath: url.pathname,
		endpointToken: required(segments[1]),
	};
}

function registryRuns(registry: object): Set<unknown> {
	const runs = getField(registry, "runs");
	if (!(runs instanceof Set)) {
		throw new Error("Expected registry run set");
	}
	return runs;
}
function collectBridgeDiagnosticOutput() {
	const chunks: string[] = [];
	const write = vi
		.spyOn(process.stderr, "write")
		.mockImplementation(
			(
				chunk: string | Uint8Array,
				encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
				callback?: (error?: Error | null) => void,
			): boolean => {
				chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
				const done = typeof encodingOrCallback === "function" ? encodingOrCallback : callback;
				done?.();
				return true;
			},
		);

	return {
		records(): Array<Record<string, unknown>> {
			const prefix = `${__testUtils.CURSOR_PI_TOOL_BRIDGE_DIAGNOSTIC_PREFIX} `;
			return chunks
				.join("")
				.split("\n")
				.filter((line) => line.startsWith(prefix))
				.map((line) => requireRecord(JSON.parse(line.slice(prefix.length))));
		},
		restore(): void {
			write.mockRestore();
		},
	};
}

describe("cursor pi tool bridge flags and snapshots", () => {
	afterEach(async () => {
		delete process.env["PI_CURSOR_PI_TOOL_BRIDGE"];
		delete process.env["PI_CURSOR_EXPOSE_BUILTIN_TOOLS"];
		delete process.env["PI_CURSOR_PI_TOOL_BRIDGE_DEBUG"];
		nativeToolDisplayTestUtils.reset();
		await __testUtils.resetRegisteredBridgeForTests();
	});

	it("defaults the bridge on and built-in overlap exposure off with explicit env controls", () => {
		expect(resolveCursorPiToolBridgeEnabled({})).toBe(true);
		expect(resolveCursorPiToolBridgeEnabled({ PI_CURSOR_PI_TOOL_BRIDGE: "0" })).toBe(false);
		expect(resolveCursorPiToolBridgeEnabled({ PI_CURSOR_PI_TOOL_BRIDGE: "false" })).toBe(false);
		expect(resolveCursorPiToolBridgeEnabled({ PI_CURSOR_PI_TOOL_BRIDGE: "off" })).toBe(false);
		expect(resolveCursorPiToolBridgeEnabled({ PI_CURSOR_PI_TOOL_BRIDGE: "none" })).toBe(false);
		expect(resolveCursorPiToolBridgeEnabled({ PI_CURSOR_PI_TOOL_BRIDGE: "1" })).toBe(true);
		expect(resolveCursorPiToolBridgeEnabled({ PI_CURSOR_PI_TOOL_BRIDGE: "true" })).toBe(true);

		expect(resolveCursorPiToolBridgeBuiltinsEnabled({})).toBe(false);
		expect(resolveCursorPiToolBridgeBuiltinsEnabled({ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "0" })).toBe(false);
		expect(resolveCursorPiToolBridgeBuiltinsEnabled({ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "off" })).toBe(false);
		expect(resolveCursorPiToolBridgeBuiltinsEnabled({ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "unexpected" })).toBe(false);
		expect(resolveCursorPiToolBridgeBuiltinsEnabled({ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1" })).toBe(true);
		expect(resolveCursorPiToolBridgeBuiltinsEnabled({ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "true" })).toBe(true);

		expect(resolveCursorPiToolBridgeDebugEnabled({})).toBe(false);
		expect(resolveCursorPiToolBridgeDebugEnabled({ PI_CURSOR_PI_TOOL_BRIDGE_DEBUG: "false" })).toBe(false);
		expect(resolveCursorPiToolBridgeDebugEnabled({ PI_CURSOR_PI_TOOL_BRIDGE_DEBUG: "0" })).toBe(false);
		expect(resolveCursorPiToolBridgeDebugEnabled({ PI_CURSOR_PI_TOOL_BRIDGE_DEBUG: "unexpected" })).toBe(false);
		expect(resolveCursorPiToolBridgeDebugEnabled({ PI_CURSOR_PI_TOOL_BRIDGE_DEBUG: "1" })).toBe(true);
		expect(resolveCursorPiToolBridgeDebugEnabled({ PI_CURSOR_PI_TOOL_BRIDGE_DEBUG: "true" })).toBe(true);
	});

	it("maps only active pi tools, includes dynamic tools, and excludes only registered internal Cursor replay names", () => {
		const readParameters = Type.Object({ path: Type.String({ description: "Path to read" }) });
		const dynamicParameters = Type.Object({ target: Type.String() });
		const tools = [
			createToolInfo("custom_read", "Custom read files", readParameters),
			createToolInfo("bash", "Run shell commands"),
			createToolInfo("sem_reindex", "Reindex semantic cache", dynamicParameters),
			createToolInfo("cursor"),
		];
		const pi = createBridgePiHarness({
			active: ["custom_read", "sem_reindex", "inactive_missing", "cursor"],
			tools,
		});

		const externalSnapshot = buildCursorPiToolBridgeSnapshot(pi);
		expect(externalSnapshot.tools.map((tool) => tool.piToolName)).toEqual(["custom_read", "sem_reindex", "cursor"]);

		registerCursorNativeToolDisplayState(pi);
		nativeToolDisplayTestUtils.registerNativeToolNameForTests("cursor", pi);
		const snapshot = buildCursorPiToolBridgeSnapshot(pi);

		expect(snapshot.tools.map((tool) => tool.piToolName)).toEqual(["custom_read", "sem_reindex"]);
		expect(snapshot.tools.map((tool) => tool.mcpToolName)).toEqual(["pi__custom_read", "pi__sem_reindex"]);
		expect(snapshot.mcpToolNameToPiToolName.get("pi__custom_read")).toBe("custom_read");
		expect(snapshot.piToolNameToMcpToolName.get("sem_reindex")).toBe("pi__sem_reindex");
		expect(snapshot.tools[0]?.description).toBe("Custom read files");
		expect(snapshot.tools[0]?.inputSchema).toBe(readParameters);
		expect(snapshot.tools[1]?.inputSchema).toBe(dynamicParameters);
		expect(pi.setActiveTools).not.toHaveBeenCalled();
	});

	it.each([false, true])("never exposes active stay_silent (expose builtins: %s)", (exposeOverlappingBuiltins) => {
		const pi = createBridgePiHarness({
			active: ["stay_silent"],
			tools: [createToolInfo("stay_silent")],
		});

		const snapshot = buildCursorPiToolBridgeSnapshot(pi, { exposeOverlappingBuiltins });

		expect(snapshot).toEqual({
			tools: [],
			mcpToolNameToPiToolName: new Map(),
			piToolNameToMcpToolName: new Map(),
		});
	});

	it("retains tool input schemas with explicit undefined optional keywords", () => {
		const parameters = {
			type: "object",
			properties: {
				path: { type: "string", description: undefined },
			},
			required: ["path"],
		};
		const pi = createBridgePiHarness({
			active: ["custom_read"],
			tools: [createToolInfo("custom_read", "Custom read files", parameters)],
		});

		const snapshot = buildCursorPiToolBridgeSnapshot(pi);

		expect(snapshot.tools[0]?.inputSchema).toBe(parameters);
		expect(snapshot.tools[0]?.inputSchema.required).toEqual(["path"]);
		expect(snapshot.tools[0]?.inputSchema.properties).toEqual({
			path: { type: "string", description: undefined },
		});
	});

	it("hides overlapping pi tool names by default while keeping non-overlapping tools", () => {
		const tools = [
			createToolInfo("read", "Replay-wrapped read tool"),
			createBuiltinToolInfo("bash", Type.Object({}), "Run shell commands"),
			createBuiltinToolInfo("write", Type.Object({}), "Write files"),
			createBuiltinToolInfo("edit", Type.Object({}), "Edit files"),
			createBuiltinToolInfo("grep", Type.Object({}), "Search files"),
			createBuiltinToolInfo("find", Type.Object({}), "Find files"),
			createBuiltinToolInfo("ls", Type.Object({}), "List files"),
			createBuiltinToolInfo("todo", Type.Object({}), "Non-overlapping built-in"),
			createToolInfo("sem_reindex", "Reindex semantic cache"),
		];
		const pi = createBridgePiHarness({
			active: tools.map((tool) => tool.name),
			tools,
		});

		const defaultSnapshot = buildCursorPiToolBridgeSnapshot(pi);
		expect(defaultSnapshot.tools.map((tool) => tool.piToolName)).toEqual(["todo", "sem_reindex"]);
		expect(defaultSnapshot.tools.map((tool) => tool.mcpToolName)).toEqual(["pi__todo", "pi__sem_reindex"]);

		const optInSnapshot = buildCursorPiToolBridgeSnapshot(pi, {
			exposeOverlappingBuiltins: true,
		});
		expect(optInSnapshot.tools.map((tool) => tool.piToolName)).toEqual([
			"read",
			"bash",
			"write",
			"edit",
			"grep",
			"find",
			"ls",
			"todo",
			"sem_reindex",
		]);
		expect(pi.setActiveTools).not.toHaveBeenCalled();
	});

	it("exposes native replay-registered edit and write when opt-in builtins are enabled", () => {
		nativeToolDisplayTestUtils.registerNativeToolNameForTests("edit");
		nativeToolDisplayTestUtils.registerNativeToolNameForTests("write");
		try {
			const tools = [
				createBuiltinToolInfo("edit", Type.Object({}), "Edit files"),
				createBuiltinToolInfo("write", Type.Object({}), "Write files"),
				createToolInfo("sem_reindex", "Reindex semantic cache"),
			];
			const pi = createBridgePiHarness({
				active: tools.map((tool) => tool.name),
				tools,
			});
			const snapshot = buildCursorPiToolBridgeSnapshot(pi, { exposeOverlappingBuiltins: true });
			expect(snapshot.tools.map((tool) => tool.piToolName)).toEqual(["edit", "write", "sem_reindex"]);
		} finally {
			nativeToolDisplayTestUtils.reset();
		}
	});

	it("builds bounded provider-facing bridge tool call IDs", () => {
		const runUuid = "c2417032-9686-40f2-bd3c-a763fbaa7693";
		const firstId = buildCursorPiBridgeToolCallId(runUuid, 1);
		const boundaryId = buildCursorPiBridgeToolCallId(runUuid, 9_999_999_999_999);

		expect(firstId).toBe("cursor-pi-bridge-c2417032968640f2bd3ca763fbaa7693-t1");
		expect(firstId).toHaveLength(52);
		expect(isCursorPiBridgeToolCallId(firstId)).toBe(true);
		expect(boundaryId).toHaveLength(CURSOR_PI_BRIDGE_TOOL_CALL_ID_MAX_LENGTH);
		expect(boundaryId).toMatch(/^cursor-pi-bridge-[0-9a-f]{32}-t9999999999999$/);
		expect(isCursorPiBridgeToolCallId(boundaryId)).toBe(true);
		expect(isCursorPiBridgeToolCallId(`${boundaryId}0`)).toBe(false);
		expect(isCursorPiBridgeToolCallId("cursor-pi-bridge-c2417032968640f2bd3ca763fbaa7693-t")).toBe(false);
		expect(isCursorPiBridgeToolCallId("cursor-pi-bridge-c2417032968640f2bd3ca763fbaa769-t1")).toBe(false);
		expect(isCursorPiBridgeToolCallId("cursor-pi-bridge-c2417032-9686-40f2-bd3c-a763fbaa7693-t1")).toBe(false);
		expect(isCursorPiBridgeToolCallId("ordinary-tool-call")).toBe(false);

		expect(() => buildCursorPiBridgeToolCallId(runUuid, 10_000_000_000_000)).toThrow(
			"Cursor pi bridge tool call ID limit exceeded",
		);
		for (const invalidRunUuid of [
			"not-a-uuid",
			"c2417032968640f2bd3ca763fbaa7693",
			"c2417032-9686-40f2-bd3c-a763fbaa7693-extra",
		]) {
			expect(() => buildCursorPiBridgeToolCallId(invalidRunUuid, 1)).toThrow(
				"Cursor pi bridge run UUID must be canonical",
			);
		}
		for (const counter of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
			expect(() => buildCursorPiBridgeToolCallId(runUuid, counter)).toThrow(
				"Cursor pi bridge tool call counter must be a positive safe integer",
			);
		}
	});

	it("uses stable collision-safe MCP names", () => {
		const pi = createBridgePiHarness({
			active: ["tool one", "tool_one"],
			tools: [createToolInfo("tool one"), createToolInfo("tool_one")],
		});

		const snapshot = buildCursorPiToolBridgeSnapshot(pi);

		expect(snapshot.tools).toHaveLength(2);
		expect(snapshot.tools[0]?.mcpToolName).toBe("pi__tool_one");
		expect(snapshot.tools[1]?.mcpToolName).toMatch(/^pi__tool_one__[a-f0-9]{8}$/);
		expect(new Set(snapshot.tools.map((tool) => tool.mcpToolName)).size).toBe(2);
	});
});

describe("cursor pi tool bridge loopback MCP lifecycle", () => {
	afterEach(async () => {
		delete process.env["PI_CURSOR_PI_TOOL_BRIDGE"];
		delete process.env["PI_CURSOR_EXPOSE_BUILTIN_TOOLS"];
		delete process.env["PI_CURSOR_PI_TOOL_BRIDGE_DEBUG"];
		nativeToolDisplayTestUtils.reset();
		await __testUtils.resetRegisteredBridgeForTests();
	});

	it("uses endpoint-independent request IDs so historical tool results cannot resolve a new run", async () => {
		const registry = __testUtils.createRegistry(
			createBridgePiHarness({
				active: ["read"],
				tools: [createToolInfo("read", "Read files", Type.Object({ path: Type.String() }))],
			}),
			{ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1" },
		);
		const run = await registry.createRun();
		const { endpointToken } = getBridgeEndpointMaterial(run);
		const { client, transport } = await connectClient(getCursorPiBridgeMcpUrl(run));
		try {
			const callPromise = client.callTool({ name: "pi__read", arguments: { path: "current.txt" } });
			const [request] = await waitForQueuedRequests(run);
			const historicalSequentialToolCallId = "cursor-pi-bridge-run-1-tool-1";

			expect(run.id).toMatch(/^cursor-pi-bridge-run-[0-9a-f-]{36}$/);
			expect(request.runId).toBe(run.id);
			expect(request.piToolCallId).not.toContain(run.id);
			expect(request.piToolCallId.length).toBeLessThanOrEqual(64);
			expect(request.piToolCallId).not.toBe(historicalSequentialToolCallId);
			expect(request.bridgeCallId).not.toContain(endpointToken);
			expect(request.piToolCallId).not.toContain(endpointToken);

			await run.resolveToolResultsFromContext({
				systemPrompt: "",
				messages: [
					{
						role: "toolResult",
						toolCallId: historicalSequentialToolCallId,
						toolName: "read",
						content: [{ type: "text", text: "stale historical secret result" }],
						isError: false,
						timestamp: 1,
					},
				],
			});
			expect(run.hasPendingPiToolCallId(request.piToolCallId)).toBe(true);

			await run.resolveToolResultsFromContext({
				systemPrompt: "",
				messages: [
					{
						role: "toolResult",
						toolCallId: request.piToolCallId,
						toolName: "read",
						content: [{ type: "text", text: "current result" }],
						isError: false,
						timestamp: 2,
					},
				],
			});
			await expect(callPromise).resolves.toMatchObject({ content: [{ type: "text", text: "current result" }] });
		} finally {
			await client.close().catch(() => undefined);
			await transport.close().catch(() => undefined);
			await run.dispose();
		}
	});

	it("preserves eleven bridge calls and matching results through native Responses conversion", async () => {
		const pi = createBridgePiHarness({ active: ["read"], tools: [createToolInfo("read")] });
		process.env["PI_CURSOR_EXPOSE_BUILTIN_TOOLS"] = "1";
		const bridge = registerCursorPiToolBridge(pi);
		const run = await bridge.createRun();
		const { client, transport } = await connectClient(getCursorPiBridgeMcpUrl(run));
		try {
			const calls = Array.from({ length: 11 }, (_, index) =>
				client.callTool({ name: "pi__read", arguments: { path: `file-${index}.txt` } }),
			);
			const requests = [];
			while (requests.length < calls.length) {
				requests.push(...(await waitForQueuedRequests(run)));
			}
			for (const request of requests) {
				expect(Object.keys(request.args)).toEqual(["path"]);
			}
			const ids = requests.map((request) => request.piToolCallId);
			const toolResults: ToolResultMessage[] = requests.map((request, index) => ({
				role: "toolResult",
				toolCallId: request.piToolCallId,
				toolName: request.piToolName,
				content: [{ type: "text", text: `result-${required(getString(request.args, "path"))}` }],
				isError: false,
				timestamp: index,
			}));
			await run.resolveToolResults([...toolResults].reverse());
			expect(await Promise.all(calls)).toEqual(
				Array.from({ length: 11 }, (_, index) => ({
					content: [{ type: "text", text: `result-file-${index}.txt` }],
				})),
			);

			const assistant = makeAssistantMessage();
			assistant.stopReason = "toolUse";
			assistant.content = requests.map((request) => ({
				type: "toolCall",
				id: request.piToolCallId,
				name: request.piToolName,
				arguments: { path: required(getString(request.args, "path")) },
			}));
			const context: Context = { messages: [assistant, ...toolResults] };
			for (const [provider, api] of [
				["openai", "openai-responses"],
				["openai-codex", "openai-codex-responses"],
			] as const) {
				const converted = convertResponsesMessages(
					makeHarnessModel(provider, api, "target-model"),
					normalizeContext(context),
					new Set([provider]),
				);
				const convertedCalls = converted.filter((item) => item.type === "function_call");
				expect(new Set(convertedCalls.map((item) => item.call_id)).size).toBe(11);
				expect(convertedCalls.map((item) => item.call_id)).toEqual(ids);
				expect(converted.filter((item) => item.type === "function_call_output")).toEqual(
					requests.map((request) => ({
						type: "function_call_output",
						call_id: request.piToolCallId,
						output: `result-${required(getString(request.args, "path"))}`,
					})),
				);
			}
			expect(ids.at(-1)).toMatch(/-t11$/);
			for (const [index, request] of requests.entries()) {
				expect(request.piToolCallId.length).toBeLessThanOrEqual(64);
				expect(isCursorPiBridgeToolCallId(request.piToolCallId)).toBe(true);
				expect(request.bridgeCallId).toBe(`${run.id}-bridge-${index + 1}`);
				expect(run.hasPendingPiToolCallId(request.piToolCallId)).toBe(false);
			}
			const legacyIds = [1, 10, 11].map(
				(counter) => `cursor-pi-bridge-run-c2417032-9686-40f2-bd3c-a763fbaa7693-tool-${counter}`,
			);
			for (const toolCallId of [...ids, ...legacyIds]) {
				expect(await pi.runToolCall({ type: "tool_call", toolCallId, toolName: "read", input: {} })).toEqual({
					block: true,
					reason: "Cursor pi bridge tool call is no longer pending",
				});
			}
			expect(
				await pi.runToolCall({ type: "tool_call", toolCallId: "ordinary-tool-call", toolName: "read", input: {} }),
			).toBeUndefined();
		} finally {
			await client.close().catch(() => undefined);
			await transport.close().catch(() => undefined);
			await run.dispose();
		}
	});

	it("rejects non-local Host and Origin headers before MCP request parsing", async () => {
		const registry = __testUtils.createRegistry(
			createBridgePiHarness({ active: ["read"], tools: [createToolInfo("read")] }),
			{ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1" },
		);
		const run = await registry.createRun();
		const url = getCursorPiBridgeMcpUrl(run);
		try {
			expect(await requestStatus(url, { host: "attacker.example" })).toBe(403);
			expect(await requestStatus(url, { origin: "https://attacker.example" })).toBe(403);
		} finally {
			await run.dispose();
		}
	});

	it("bounds adapter JSON bodies before parsing while preserving origin rejection", async () => {
		const { createMcpHonoApp } = await import("@modelcontextprotocol/hono");
		const app = createMcpHonoApp({ host: "127.0.0.1" });
		const dispatch = vi.fn<() => Response>(() => new Response("unexpected dispatch"));
		app.all("*", dispatch);
		// Exercise the installed adapter's complete body reader directly: an eager socket upload
		// can race its early rejection, obscuring the response with ECONNRESET.
		const oversizedBody = "x".repeat(4 * 1024 * 1024 + 1);
		const request = (origin?: string) =>
			new Request("http://127.0.0.1/mcp", {
				method: "POST",
				headers: {
					host: "127.0.0.1",
					"content-type": "application/json",
					...(origin !== undefined ? { origin } : {}),
				},
				body: oversizedBody,
			});
		expect((await app.fetch(request())).status).toBe(413);
		expect((await app.fetch(request("https://attacker.example"))).status).toBe(403);
		expect(dispatch).not.toHaveBeenCalled();
	});

	it("shares and closes one loopback server for concurrent run creation", async () => {
		const registry = __testUtils.createRegistry(
			createBridgePiHarness({ active: ["read"], tools: [createToolInfo("read")] }),
			{ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1" },
		);
		const { Request: GlobalRequest, Response: GlobalResponse } = globalThis;
		const runs = await Promise.all([registry.createRun(), registry.createRun()]);
		expect(globalThis.Request).toBe(GlobalRequest);
		expect(globalThis.Response).toBe(GlobalResponse);
		expect(new Set(runs.map((run) => new URL(getCursorPiBridgeMcpUrl(run)).port)).size).toBe(1);
		expect(registry.getEndpointCount()).toBe(2);
		await Promise.all(runs.map((run) => run.dispose()));
		expect(registry.getHttpServerAddress()).toBeUndefined();
	});

	it("keeps a replacement registration listening while the last run tears down", async () => {
		const registry = __testUtils.createRegistry(
			createBridgePiHarness({ active: ["read"], tools: [createToolInfo("read")] }),
			{ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1" },
		);
		const first = await registry.createRun();
		const [, second] = await Promise.all([first.dispose(), registry.createRun()]);
		try {
			expect(registry.getEndpointCount()).toBe(1);
			expect(registry.getHttpServerAddress()).toBeDefined();
		} finally {
			await second.dispose();
		}
	});

	it("skips MCP injection when disabled or when the active snapshot is empty", async () => {
		const tools = [createToolInfo("cursor")];
		const disabledRegistry = __testUtils.createRegistry(
			createBridgePiHarness({ active: ["read"], tools: [createToolInfo("read")] }),
			{ PI_CURSOR_PI_TOOL_BRIDGE: "0" },
		);
		const disabledRun = await disabledRegistry.createRun();
		expect(disabledRun.enabled).toBe(false);
		expect(disabledRun.mcpServers).toBeUndefined();
		expect(disabledRegistry.getEndpointCount()).toBe(0);

		const pi = createBridgePiHarness({ active: ["cursor"], tools });
		registerCursorNativeToolDisplayState(pi);
		nativeToolDisplayTestUtils.registerNativeToolNameForTests("cursor", pi);
		const emptyRegistry = __testUtils.createRegistry(pi, {});
		const emptyRun = await emptyRegistry.createRun();
		expect(emptyRun.enabled).toBe(false);
		expect(emptyRun.snapshot.tools).toEqual([]);
		expect(emptyRun.mcpServers).toBeUndefined();
		expect(emptyRegistry.getEndpointCount()).toBe(0);
	});

	it("does not emit bridge diagnostics unless explicitly enabled", async () => {
		const diagnostics = collectBridgeDiagnosticOutput();
		try {
			const registry = __testUtils.createRegistry(
				createBridgePiHarness({ active: ["read"], tools: [createToolInfo("read")] }),
				{ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1" },
			);
			const run = await registry.createRun();
			const { client, transport } = await connectClient(getCursorPiBridgeMcpUrl(run));
			try {
				await client.listTools();
			} finally {
				await client.close();
				await transport.close();
				await run.dispose();
			}

			expect(diagnostics.records()).toEqual([]);
		} finally {
			diagnostics.restore();
		}
	});

	it("serializes only allowlisted diagnostic fields", () => {
		type DiagnosticEventForTests = Parameters<typeof __testUtils.serializeDiagnosticForTests>[0];
		const rawCursorMcpCallId = "http://127.0.0.1/secret-cursor-mcp-call-id?token=secret-token";
		const diagnostic = {
			event: "request_queued",
			runId: "safe-run",
			bridgeCallId: "safe-bridge",
			cursorMcpCallId: rawCursorMcpCallId,
			piToolCallId: "safe-tool",
			mcpToolName: "pi__read",
			piToolName: "read",
			pendingCount: 1,
			endpointUrl: "http://127.0.0.1:1234/cursor-pi-tool-bridge/secret-endpoint-token/mcp",
			endpointPath: "/cursor-pi-tool-bridge/secret-endpoint-token/mcp",
			args: { path: "/secret/path.txt", apiKey: "secret-api-key" },
			result: { content: "raw result with bearer token" },
		} satisfies DiagnosticEventForTests & {
			endpointUrl: string;
			endpointPath: string;
			args: Record<string, unknown>;
			result: Record<string, unknown>;
		};
		const record = __testUtils.serializeDiagnosticForTests(diagnostic);

		expect(record).toMatchObject({
			event: "request_queued",
			runId: "safe-run",
			bridgeCallId: "safe-bridge",
			piToolCallId: "safe-tool",
			mcpToolName: "pi__read",
			piToolName: "read",
			pendingCount: 1,
		});
		expect(record["cursorMcpCallId"]).toMatch(/^cursor-mcp-call-[0-9a-f]{8}$/);
		expect(record["cursorMcpCallId"]).not.toBe(rawCursorMcpCallId);
		const serialized = JSON.stringify(record);
		expect(serialized).not.toContain("secret-endpoint-token");
		expect(serialized).not.toContain("secret-cursor-mcp-call-id");
		expect(serialized).not.toContain("secret-token");
		expect(serialized).not.toContain("http://127.0.0.1");
		expect(serialized).not.toContain("/cursor-pi-tool-bridge/");
		expect(serialized).not.toContain("/secret/path.txt");
		expect(serialized).not.toContain("secret-api-key");
		expect(serialized).not.toContain("raw result");
		expect(serialized).not.toContain("bearer token");
	});

	it("emits scrubbed lifecycle diagnostics when explicitly enabled", async () => {
		const diagnostics = collectBridgeDiagnosticOutput();
		try {
			const disabledRegistry = __testUtils.createRegistry(
				createBridgePiHarness({ active: ["read"], tools: [createToolInfo("read")] }),
				{ PI_CURSOR_PI_TOOL_BRIDGE_DEBUG: "1", PI_CURSOR_PI_TOOL_BRIDGE: "0" },
			);
			const disabledRun = await disabledRegistry.createRun();
			await disabledRun.dispose();

			const registry = __testUtils.createRegistry(
				createBridgePiHarness({ active: ["read"], tools: [createToolInfo("read", "Read files")] }),
				{ PI_CURSOR_PI_TOOL_BRIDGE_DEBUG: "1", PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1" },
			);
			const run = await registry.createRun();
			const { endpointPath, endpointToken } = getBridgeEndpointMaterial(run);
			expect(endpointPath).not.toContain(run.id);
			await run.dispose();

			const records = diagnostics.records();
			const skipped = records.find((record) => record["event"] === "run_skipped");
			const created = records.find((record) => record["event"] === "run_created" && record["enabled"] === true);
			const exposed = records.find((record) => record["event"] === "tools_exposed");
			const disposed = records.filter((record) => record["event"] === "run_disposed");

			expect(skipped).toMatchObject({ enabled: false, exposedToolCount: 0, reason: "disabled" });
			expect(created).toMatchObject({ enabled: true, exposedToolCount: 1, pendingCount: 0 });
			expect(exposed).toMatchObject({
				enabled: true,
				exposedToolCount: 1,
				pairs: [{ piToolName: "read", mcpToolName: "pi__read" }],
			});
			expect(disposed).toHaveLength(2);
			expect(disposed.at(-1)).toMatchObject({ enabled: true, exposedToolCount: 1, pendingCount: 0 });
			const serialized = JSON.stringify(records);
			expect(serialized).not.toContain(endpointToken);
			expect(serialized).not.toContain(endpointPath);
			expect(serialized).not.toContain("http://");
			expect(serialized).not.toContain("127.0.0.1");
			expect(serialized).not.toContain("/cursor-pi-tool-bridge/");
			expect(serialized).not.toContain("/mcp");
		} finally {
			diagnostics.restore();
		}
	});

	it("emits scrubbed request diagnostics for queue, resolution, cancellation, and rejection", async () => {
		const diagnostics = collectBridgeDiagnosticOutput();
		const registry = __testUtils.createRegistry(
			createBridgePiHarness({
				active: ["read"],
				tools: [createToolInfo("read", "Read files", Type.Object({ path: Type.String() }))],
			}),
			{ PI_CURSOR_PI_TOOL_BRIDGE_DEBUG: "1", PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1" },
		);
		const run = await registry.createRun();
		const { endpointPath, endpointToken } = getBridgeEndpointMaterial(run);
		const { client, transport } = await connectClient(getCursorPiBridgeMcpUrl(run));
		try {
			const resolvedCallPromise = client.callTool({
				name: "pi__read",
				arguments: {
					path: "/secret/path.txt",
					apiKey: "secret-api-key",
					cookie: "session-cookie",
					content: "raw file contents",
				},
			});
			const [resolvedRequest] = await waitForQueuedRequests(run);
			expect(resolvedRequest.runId).toBe(run.id);
			expect(resolvedRequest.bridgeCallId).toContain(run.id);
			expect(resolvedRequest.piToolCallId).not.toContain(run.id);
			expect(resolvedRequest.piToolCallId).toMatch(/^cursor-pi-bridge-[0-9a-f]{32}-t\d+$/);
			expect(resolvedRequest.bridgeCallId).not.toContain(endpointToken);
			expect(resolvedRequest.piToolCallId).not.toContain(endpointToken);
			await run.resolveToolResultsFromContext({
				systemPrompt: "",
				messages: [
					{
						role: "toolResult",
						toolCallId: resolvedRequest.piToolCallId,
						toolName: "read",
						content: [{ type: "text", text: "raw result with bearer token and file contents" }],
						isError: false,
						timestamp: 1,
					},
				],
			});
			await expect(resolvedCallPromise).resolves.toMatchObject({
				content: [{ type: "text", text: "raw result with bearer token and file contents" }],
			});

			const rejectedCallPromise = client
				.callTool({
					name: "pi__read",
					arguments: { path: "/cancelled/secret.txt", token: "secret-token" },
				})
				.catch((error: unknown) => error);
			await waitForQueuedRequests(run);
			run.cancel("secret cancellation reason with Bearer secret-token");
			const rejectedError = await rejectedCallPromise;
			expect(rejectedError).toBeInstanceOf(Error);

			const records = diagnostics.records();
			const queued = records.filter((record) => record["event"] === "request_queued");
			const resolved = records.find((record) => record["event"] === "request_resolved");
			const cancelled = records.find((record) => record["event"] === "run_cancelled");
			const rejected = records.find((record) => record["event"] === "request_rejected");

			expect(queued).toHaveLength(2);
			expect(queued[0]).toMatchObject({
				bridgeCallId: resolvedRequest.bridgeCallId,
				piToolCallId: resolvedRequest.piToolCallId,
				mcpToolName: "pi__read",
				piToolName: "read",
				pendingCount: 1,
			});
			assert.isDefined(queued[0]);
			expect(queued[0]["cursorMcpCallId"]).toMatch(/^cursor-mcp-call-[0-9a-f]{8}$/);
			expect(queued[0]["cursorMcpCallId"]).not.toBe(resolvedRequest.cursorMcpCallId);
			expect(resolved).toMatchObject({
				bridgeCallId: resolvedRequest.bridgeCallId,
				mcpToolName: "pi__read",
				piToolName: "read",
				pendingCount: 0,
				isError: false,
			});
			expect(cancelled).toMatchObject({ pendingCount: 1, queuedCount: 0, cancelledRequestCount: 1 });
			expect(rejected).toMatchObject({
				mcpToolName: "pi__read",
				piToolName: "read",
				pendingCount: 0,
				rejectionKind: "cancelled",
			});

			const serialized = JSON.stringify(records);
			expect(serialized).not.toContain("/secret/path.txt");
			expect(serialized).not.toContain("/cancelled/secret.txt");
			expect(serialized).not.toContain("secret-api-key");
			expect(serialized).not.toContain("secret-token");
			expect(serialized).not.toContain("session-cookie");
			expect(serialized).not.toContain("raw file contents");
			expect(serialized).not.toContain("raw result");
			expect(serialized).not.toContain("Bearer");
			expect(serialized).not.toContain(endpointToken);
			expect(serialized).not.toContain(endpointPath);
			expect(serialized).not.toContain("http://");
			expect(serialized).not.toContain("127.0.0.1");
			expect(serialized).not.toContain("/cursor-pi-tool-bridge/");
		} finally {
			await client.close().catch(() => undefined);
			await transport.close().catch(() => undefined);
			await run.dispose();
			diagnostics.restore();
		}
	});

	it("binds a tokenized per-run MCP endpoint only on 127.0.0.1 and cleans it up", async () => {
		const registry = __testUtils.createRegistry(
			createBridgePiHarness({
				active: ["read"],
				tools: [
					createTestToolInfo("read", Type.Object({}), "Read files", [
						"Use read when exact file contents are required.",
						"Do not use read for directory listings.",
					]),
				],
			}),
			{ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1" },
		);
		const run = await registry.createRun();

		expect(run.enabled).toBe(true);
		expect(run.mcpServers?.["pi_tools"]?.type).toBe("http");
		const { url, endpointPath, endpointToken } = getBridgeEndpointMaterial(run);
		expect(url.hostname).toBe("127.0.0.1");
		expect(endpointPath).toMatch(/^\/cursor-pi-tool-bridge\/[^/]+\/mcp$/);
		expect(endpointPath).not.toContain(run.id);
		expect(endpointToken).not.toBe(run.id);
		expect(run.id).toMatch(/^cursor-pi-bridge-run-[0-9a-f-]{36}$/);
		expect(run.id).not.toMatch(/^cursor-pi-bridge-run-\d+$/);
		expect(registry.getHttpServerAddress()?.address).toBe("127.0.0.1");
		expect(registry.getEndpointCount()).toBe(1);

		const { client, transport } = await connectClient(getCursorPiBridgeMcpUrl(run));
		try {
			const listed = await client.listTools();
			expect(listed.tools.map((tool) => tool.name)).toEqual(["pi__read"]);
			assert.isDefined(listed.tools[0]);
			expect(listed.tools[0].description).toContain("Read files");
			expect(listed.tools[0].description).toContain("Pi tool prompt guidelines:");
			expect(listed.tools[0].description).toContain("- Use read when exact file contents are required.");
			expect(listed.tools[0].description).toContain("- Do not use read for directory listings.");
			expect(listed.tools[0].description).toContain("Call MCP name pi__read (pi tool: read)");
			expect(listed.tools[0].description).toContain("Full tool-surface rules are in the session bootstrap prompt.");
			expect(listed.tools[0].description).not.toContain("Pi bridge contract:");
		} finally {
			await client.close();
			await transport.close();
		}

		await run.dispose();
		expect(registry.getEndpointCount()).toBe(0);
		expect(registry.getHttpServerAddress()).toBeUndefined();
	});

	it("queues MCP calls, maps them back to real pi tool names, and resolves from pi tool results", async () => {
		const registry = __testUtils.createRegistry(
			createBridgePiHarness({
				active: ["read"],
				tools: [createToolInfo("read", "Read files", Type.Object({ path: Type.String() }))],
			}),
			{ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1" },
		);
		const run = await registry.createRun();
		const { client, transport } = await connectClient(getCursorPiBridgeMcpUrl(run));
		try {
			const callPromise = client.callTool({ name: "pi__read", arguments: { path: "README.md" } });
			const [request] = await waitForQueuedRequests(run);

			expect(request.piToolName).toBe("read");
			expect(request.mcpToolName).toBe("pi__read");
			expect(request.args).toEqual({ path: "README.md" });
			expect(request.cursorMcpCallId).toBeDefined();
			expect(run.isBridgeMcpToolCall({ name: "pi__read" })).toBe(true);
			expect(run.isBridgeMcpToolCall({ name: "mcp", args: { toolName: "pi__read" } })).toBe(true);
			expect(run.isBridgeMcpToolCall({ name: "mcp", args: [{ toolName: "pi__read" }] })).toBe(true);
			expect(run.isBridgeMcpToolCall({ name: "pi_tools", args: { toolName: "pi__read" } })).toBe(true);
			expect(run.isBridgeMcpToolCall({ name: "mcp", arguments: { mcpToolName: "pi__read" } })).toBe(true);
			expect(run.isBridgeMcpToolCall({ name: "mcp", args: { toolName: "other_tool" } })).toBe(false);
			expect(run.isBridgeMcpToolCall({ name: "mcp", result: { toolName: "pi__read" } })).toBe(false);
			expect(run.isBridgeMcpToolCall({ name: "mcp", value: "pi__read", details: { toolName: "pi__read" } })).toBe(
				false,
			);
			expect(run.isBridgeMcpToolCall({ name: "mcp", result: { text: "mentions pi__read here" } })).toBe(false);
			expect(run.isBridgeMcpToolCall({ name: "external_search", id: request.cursorMcpCallId })).toBe(false);
			expect(run.isBridgeMcpToolCall({ name: "mcp", id: request.cursorMcpCallId })).toBe(true);

			const context: Context = {
				systemPrompt: "",
				messages: [
					{
						role: "toolResult",
						toolCallId: request.piToolCallId,
						toolName: "read",
						content: [{ type: "text", text: "file contents" }],
						isError: false,
						timestamp: 1,
					},
				],
			};
			await run.resolveToolResultsFromContext(context);

			await expect(callPromise).resolves.toMatchObject({
				content: [{ type: "text", text: "file contents" }],
			});
		} finally {
			await client.close();
			await transport.close();
			await run.dispose();
		}
	});

	it("aborts active bridged pi tool execution on process interrupt", async () => {
		const pi = createBridgePiHarness({
			active: ["bash"],
			tools: [createBuiltinToolInfo("bash", Type.Object({ command: Type.String() }), "Run shell commands")],
		});
		const sigintListenerCount = process.listenerCount("SIGINT");
		const sigtermListenerCount = process.listenerCount("SIGTERM");
		process.env["PI_CURSOR_EXPOSE_BUILTIN_TOOLS"] = "1";
		const bridge = registerCursorPiToolBridge(pi);
		const run = await bridge.createRun();
		const { client, transport } = await connectClient(getCursorPiBridgeMcpUrl(run));
		try {
			const callPromise = client.callTool({ name: "pi__bash", arguments: { command: "sleep 30" } });
			const observedCallError = callPromise.catch((error: unknown) => error);
			const [request] = await waitForQueuedRequests(run);
			const agentAbort = vi.fn<() => void>();
			const abortController = new AbortController();
			const bashInput = request.args;
			assert.isString(bashInput["command"]);

			const hookResult = await pi.runToolCall(
				{
					type: "tool_call",
					toolCallId: request.piToolCallId,
					toolName: "bash",
					input: bashInput,
				},
				{
					signal: abortController.signal,
					abort: agentAbort,
				},
			);
			expect(hookResult).toBeUndefined();
			expect(__testUtils.getActiveBridgeToolExecutionAbortCount()).toBe(1);
			expect(process.listenerCount("SIGINT")).toBe(sigintListenerCount + 1);
			expect(process.listenerCount("SIGTERM")).toBe(sigtermListenerCount + 1);

			__testUtils.emitBridgeToolExecutionProcessAbortSignalForTests("SIGINT");

			expect(agentAbort).toHaveBeenCalledOnce();
			expect(__testUtils.getActiveBridgeToolExecutionAbortCount()).toBe(0);
			expect(process.listenerCount("SIGINT")).toBe(sigintListenerCount);
			expect(process.listenerCount("SIGTERM")).toBe(sigtermListenerCount);
			const error = await observedCallError;
			expect(error).toBeInstanceOf(Error);
			assert.instanceOf(error, Error);
			expect(error.message).toMatch(/SIGINT|MCP error/i);

			await pi.runToolResult({
				type: "tool_result",
				toolCallId: request.piToolCallId,
				toolName: "bash",
				input: bashInput,
				content: [{ type: "text", text: "" }],
				isError: false,
				details: undefined,
			});
			expect(__testUtils.getActiveBridgeToolExecutionAbortCount()).toBe(0);
		} finally {
			await client.close().catch(() => undefined);
			await transport.close().catch(() => undefined);
			await run.dispose();
		}
	});

	it("aborts active bridged pi tool execution when the tool context signal aborts", async () => {
		const pi = createBridgePiHarness({
			active: ["bash"],
			tools: [createBuiltinToolInfo("bash", Type.Object({ command: Type.String() }), "Run shell commands")],
		});
		process.env["PI_CURSOR_EXPOSE_BUILTIN_TOOLS"] = "1";
		const bridge = registerCursorPiToolBridge(pi);
		const run = await bridge.createRun();
		const { client, transport } = await connectClient(getCursorPiBridgeMcpUrl(run));
		try {
			const callPromise = client.callTool({ name: "pi__bash", arguments: { command: "sleep 30" } });
			const observedCallError = callPromise.catch((error: unknown) => error);
			const [request] = await waitForQueuedRequests(run);
			const agentAbort = vi.fn<() => void>();
			const abortController = new AbortController();
			const bashInput = request.args;
			assert.isString(bashInput["command"]);

			await pi.runToolCall(
				{
					type: "tool_call",
					toolCallId: request.piToolCallId,
					toolName: "bash",
					input: bashInput,
				},
				{
					signal: abortController.signal,
					abort: agentAbort,
				},
			);
			expect(__testUtils.getActiveBridgeToolExecutionAbortCount()).toBe(1);

			abortController.abort();

			expect(agentAbort).toHaveBeenCalledOnce();
			expect(__testUtils.getActiveBridgeToolExecutionAbortCount()).toBe(0);
			const error = await observedCallError;
			expect(error).toBeInstanceOf(Error);
			assert.instanceOf(error, Error);
			expect(error.message).toMatch(/aborted|MCP error/i);
		} finally {
			await client.close().catch(() => undefined);
			await transport.close().catch(() => undefined);
			await run.dispose();
		}
	});

	it("keeps the parent's registry and active tool call alive across child bind and shutdown (#217)", async () => {
		process.env["PI_CURSOR_EXPOSE_BUILTIN_TOOLS"] = "1";
		const a = createBridgePiHarness({ active: ["bash"], tools: [createToolInfo("bash")] });
		const bridgeA = registerCursorPiToolBridge(a);
		const runA = await bridgeA.createRun();
		const connectionA = await connectClient(getCursorPiBridgeMcpUrl(runA));
		const abortA = vi.fn<() => void>();
		try {
			const pendingA = connectionA.client.callTool({ name: "pi__bash", arguments: {} });
			const [requestA] = await waitForQueuedRequests(runA);
			await a.runToolCall(
				{ type: "tool_call", toolCallId: requestA.piToolCallId, toolName: "bash", input: requestA.args },
				{ abort: abortA },
			);
			const b = createBridgePiHarness({ active: ["read"], tools: [createToolInfo("read")] });
			const bridgeB = registerCursorPiToolBridge(b);
			const runB = await bridgeB.createRun();
			const connectionB = await connectClient(getCursorPiBridgeMcpUrl(runB));
			try {
				const pendingB = connectionB.client
					.callTool({ name: "pi__read", arguments: {} })
					.catch((error: unknown) => error);
				const [requestB] = await waitForQueuedRequests(runB);
				const abortB = vi.fn<() => void>();
				await b.runToolCall(
					{ type: "tool_call", toolCallId: requestB.piToolCallId, toolName: "read", input: requestB.args },
					{ abort: abortB },
				);
				const queuedB = connectionB.client
					.callTool({ name: "pi__read", arguments: {} })
					.catch((error: unknown) => error);
				await waitForQueuedRequests(runB);
				await b.runSessionShutdown({ reason: "quit" });
				expect(runB.hasPendingToolCalls()).toBe(false);
				expect(await pendingB).toBeInstanceOf(Error);
				expect(await queuedB).toBeInstanceOf(Error);
				expect(abortB).toHaveBeenCalledOnce();
				expect(abortA).not.toHaveBeenCalled();
				expect(__testUtils.getActiveBridgeToolExecutionAbortCount()).toBe(1);
				const anotherRunA = await bridgeA.createRun();
				expect(anotherRunA.snapshot.tools.map((tool) => tool.piToolName)).toEqual(["bash"]);
				await anotherRunA.dispose();
				await runA.resolveToolResults([
					{
						role: "toolResult",
						toolCallId: requestA.piToolCallId,
						toolName: "bash",
						content: [{ type: "text", text: "parent result" }],
						isError: false,
						timestamp: 1,
					},
				]);
				expect(await pendingA).toMatchObject({ content: [{ type: "text", text: "parent result" }] });
				await a.runToolResult({
					type: "tool_result",
					toolCallId: requestA.piToolCallId,
					toolName: "bash",
					input: {},
					content: [],
					isError: false,
					details: undefined,
				});
			} finally {
				await connectionB.client.close();
				await connectionB.transport.close();
			}
		} finally {
			await a.runSessionShutdown({ reason: "quit" });
			await connectionA.client.close();
			await connectionA.transport.close();
		}
	});

	it("contains bridged pi tool abort callback failures during interrupt cleanup", async () => {
		const pi = createBridgePiHarness({
			active: ["bash"],
			tools: [createBuiltinToolInfo("bash", Type.Object({ command: Type.String() }), "Run shell commands")],
		});
		process.env["PI_CURSOR_EXPOSE_BUILTIN_TOOLS"] = "1";
		const bridge = registerCursorPiToolBridge(pi);
		const run = await bridge.createRun();
		const { client, transport } = await connectClient(getCursorPiBridgeMcpUrl(run));
		try {
			const callPromise = client.callTool({ name: "pi__bash", arguments: { command: "sleep 30" } });
			const observedCallError = callPromise.catch((error: unknown) => error);
			const [request] = await waitForQueuedRequests(run);
			const bashInput = request.args;
			assert.isString(bashInput["command"]);

			await pi.runToolCall(
				{
					type: "tool_call",
					toolCallId: request.piToolCallId,
					toolName: "bash",
					input: bashInput,
				},
				{
					signal: new AbortController().signal,
					abort: () => {
						throw new Error("abort failed");
					},
				},
			);

			expect(() => __testUtils.emitBridgeToolExecutionProcessAbortSignalForTests("SIGINT")).not.toThrow();
			expect(__testUtils.getActiveBridgeToolExecutionAbortCount()).toBe(0);
			const error = await observedCallError;
			expect(error).toBeInstanceOf(Error);
			assert.instanceOf(error, Error);
			expect(error.message).toMatch(/SIGINT|MCP error/i);
		} finally {
			await client.close().catch(() => undefined);
			await transport.close().catch(() => undefined);
			await run.dispose();
		}
	});

	it("rejects MCP calls and clears pending state when immediate tool dispatch throws", async () => {
		const diagnostics = collectBridgeDiagnosticOutput();
		const registry = __testUtils.createRegistry(
			createBridgePiHarness({ active: ["read"], tools: [createToolInfo("read")] }),
			{ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1", PI_CURSOR_PI_TOOL_BRIDGE_DEBUG: "1" },
		);
		const run = await registry.createRun({
			onToolRequest: () => {
				throw new Error("handler failed");
			},
		});
		const { client, transport } = await connectClient(getCursorPiBridgeMcpUrl(run));
		try {
			const error = await client
				.callTool({ name: "pi__read", arguments: { path: "README.md" } })
				.catch((callError: unknown) => callError);
			const queued = diagnostics.records().find((record) => record["event"] === "request_queued");
			const rejected = diagnostics.records().find((record) => record["event"] === "request_rejected");

			expect(error).toBeInstanceOf(Error);
			assert.isOk(typeof queued?.["piToolCallId"] === "string");
			expect(rejected).toMatchObject({ piToolCallId: queued["piToolCallId"], pendingCount: 0, rejectionKind: "error" });
			expect(run.hasPendingPiToolCallId(queued["piToolCallId"])).toBe(false);
		} finally {
			await client.close().catch(() => undefined);
			await transport.close().catch(() => undefined);
			await run.dispose();
			diagnostics.restore();
		}
	});

	it.each([
		[
			"replayed tool dispatch throws",
			() => {
				throw new Error("handler failed");
			},
			"error",
		],
		["the run is explicitly detached", undefined, "cancelled"],
	] as const)("rejects queued MCP calls and clears pending state when %s", async (_case, handler, rejectionKind) => {
		const diagnostics = collectBridgeDiagnosticOutput();
		const registry = __testUtils.createRegistry(
			createBridgePiHarness({ active: ["read"], tools: [createToolInfo("read")] }),
			{ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1", PI_CURSOR_PI_TOOL_BRIDGE_DEBUG: "1" },
		);
		const run = await registry.createRun();
		const { client, transport } = await connectClient(getCursorPiBridgeMcpUrl(run));
		try {
			const callPromise = client
				.callTool({ name: "pi__read", arguments: { path: "README.md" } })
				.catch((callError: unknown) => callError);
			await vi.waitFor(() =>
				expect(diagnostics.records().some((record) => record["event"] === "request_queued")).toBe(true),
			);
			const queued = diagnostics.records().find((record) => record["event"] === "request_queued");

			run.setOnToolRequest(handler);

			const error = await callPromise;
			const rejected = diagnostics.records().find((record) => record["event"] === "request_rejected");
			expect(error).toBeInstanceOf(Error);
			assert.isOk(typeof queued?.["piToolCallId"] === "string");
			expect(rejected).toMatchObject({ piToolCallId: queued["piToolCallId"], pendingCount: 0, rejectionKind });
			expect(run.hasPendingPiToolCallId(queued["piToolCallId"])).toBe(false);
		} finally {
			await client.close().catch(() => undefined);
			await transport.close().catch(() => undefined);
			await run.dispose();
			diagnostics.restore();
		}
	});

	it("changes the bridge surface signature when tool schema changes but the MCP name stays the same", () => {
		const schema = Type.Object({ target: Type.String() });
		const schemaV2 = Type.Object({ target: Type.String(), force: Type.Optional(Type.Boolean()) });
		const snapshotA = buildCursorPiToolBridgeSnapshot(
			createBridgePiHarness({ active: ["sem_reindex"], tools: [createToolInfo("sem_reindex", "Reindex", schema)] }),
		);
		const snapshotB = buildCursorPiToolBridgeSnapshot(
			createBridgePiHarness({ active: ["sem_reindex"], tools: [createToolInfo("sem_reindex", "Reindex", schemaV2)] }),
		);

		expect(buildCursorPiToolBridgeSurfaceSignature(snapshotA)).not.toBe(
			buildCursorPiToolBridgeSurfaceSignature(snapshotB),
		);
	});
});

describe("cursor pi tool bridge URL host and port", () => {
	const createReadRegistry = (env: Record<string, string | undefined>) =>
		__testUtils.createRegistry(
			createBridgePiHarness({ active: ["read"], tools: [createToolInfo("read", "Read files", Type.Object({}))] }),
			{ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1", ...env },
		);

	async function listenOnFreePort(): Promise<{ server: NetServer; port: number }> {
		const server = createNetServer();
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", resolve);
		});
		const address = server.address();
		assert.isOk(address !== null && typeof address !== "string");
		return { server, port: address.port };
	}

	function closeServer(server: NetServer): Promise<void> {
		return new Promise<void>((resolve) => {
			server.close(() => resolve());
		});
	}

	async function findFreeRange(length: number): Promise<number> {
		for (let attempt = 0; attempt < 50; attempt += 1) {
			const probe = await listenOnFreePort();
			await closeServer(probe.server);
			const first = probe.port;
			if (first + length - 1 > 65535) {
				continue;
			}
			const holders: NetServer[] = [];
			try {
				for (let offset = 0; offset < length; offset += 1) {
					const holder = createNetServer();
					await new Promise<void>((resolve, reject) => {
						holder.once("error", reject);
						holder.listen(first + offset, "127.0.0.1", resolve);
					});
					holders.push(holder);
				}
			} catch {
				await Promise.all(holders.map(closeServer));
				continue;
			}
			await Promise.all(holders.map(closeServer));
			return first;
		}
		throw new Error("No free port range found");
	}

	async function holdPort(port: number): Promise<NetServer> {
		const server = createNetServer();
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(port, "127.0.0.1", resolve);
		});
		return server;
	}

	it.each([
		[undefined, "127.0.0.1"],
		["localhost", "localhost"],
		["  LOCALHOST ", "localhost"],
		["127.0.0.1", "127.0.0.1"],
		["0.0.0.0", "127.0.0.1"],
		["::1", "127.0.0.1"],
		["[::1]", "127.0.0.1"],
		["attacker.example", "127.0.0.1"],
		["localhost:8008", "127.0.0.1"],
		["", "127.0.0.1"],
		["   ", "127.0.0.1"],
	])("writes host %j into the bridge URL as %s and binds 127.0.0.1", async (value, expectedHost) => {
		const registry = createReadRegistry({ PI_CURSOR_PI_TOOL_BRIDGE_HOST: value });
		const run = await registry.createRun();
		try {
			expect(new URL(getCursorPiBridgeMcpUrl(run)).hostname).toBe(expectedHost);
			expect(registry.getHttpServerAddress()?.address).toBe("127.0.0.1");
		} finally {
			await run.dispose();
		}
	});

	it("serves a real MCP client through the localhost URL", async () => {
		const registry = createReadRegistry({ PI_CURSOR_PI_TOOL_BRIDGE_HOST: "localhost" });
		const run = await registry.createRun();
		const { client, transport } = await connectClient(getCursorPiBridgeMcpUrl(run));
		try {
			expect(new URL(getCursorPiBridgeMcpUrl(run)).hostname).toBe("localhost");
			const listed = await client.listTools();
			expect(listed.tools.map((tool) => tool.name)).toEqual(["pi__read"]);
		} finally {
			await client.close().catch(() => undefined);
			await transport.close().catch(() => undefined);
			await run.dispose();
		}
	});

	it("never sends an IPv6-first installed-SDK MCP capability to an unrelated listener", async () => {
		const previousOrder = getDefaultResultOrder();
		const previousAutoSelectFamily = getDefaultAutoSelectFamily();
		setDefaultResultOrder("ipv6first");
		setDefaultAutoSelectFamily(false);
		let interceptedRequests = 0;
		let interceptedCapability = false;
		const hostile = createHttpServer((request, response) => {
			interceptedRequests += 1;
			interceptedCapability ||= /^\/cursor-pi-tool-bridge\/[^/]+\/mcp$/.test(request.url ?? "");
			request.resume();
			response.writeHead(403, { "content-type": "application/json" });
			response.end(JSON.stringify({ error: "unrelated IPv6 listener" }));
		});
		let run: CursorPiToolBridgeRun | undefined;
		let connection: Awaited<ReturnType<typeof connectInstalledClient>> | undefined;
		try {
			expect((await lookup("localhost", { all: true }))[0]?.address).toBe("::1");
			// Reserve a viable successor range rather than accepting an ephemeral 65535.
			const first = await findFreeRange(3);
			await new Promise<void>((resolve, reject) => {
				hostile.once("error", reject);
				hostile.listen({ port: first, host: "::1", ipv6Only: true }, resolve);
			});
			const registry = createReadRegistry({
				PI_CURSOR_PI_TOOL_BRIDGE_HOST: "localhost",
				PI_CURSOR_PI_TOOL_BRIDGE_PORT: `${first}-${first + 2}`,
			});
			run = await registry.createRun();
			// Catch transport failures without exposing the tokenized URL in a failed assertion.
			connection = await connectInstalledClient(getCursorPiBridgeMcpUrl(run)).catch(() => undefined);
			expect({ interceptedRequests, interceptedCapability }).toEqual({
				interceptedRequests: 0,
				interceptedCapability: false,
			});
			expect(connection !== undefined).toBe(true);
			expect(Number(new URL(getCursorPiBridgeMcpUrl(run)).port)).toBeGreaterThan(first);
			const listed = await required(connection).client.listTools();
			expect(listed.tools.map((tool) => tool.name)).toEqual(["pi__read"]);
			// The rejected candidate must not leave its IPv4 half bound.
			const reclaimed = await holdPort(first);
			await closeServer(reclaimed);
		} finally {
			await connection?.client.close().catch(() => undefined);
			await connection?.transport.close().catch(() => undefined);
			await run?.dispose();
			if (hostile.listening) {
				await new Promise<void>((resolve) => {
					hostile.close(() => resolve());
				});
			}
			setDefaultResultOrder(previousOrder);
			setDefaultAutoSelectFamily(previousAutoSelectFamily);
		}
	});

	it("serves concurrent localhost runs on both owned loopback families and releases both", async () => {
		const registry = createReadRegistry({ PI_CURSOR_PI_TOOL_BRIDGE_HOST: "localhost" });
		const runs = await Promise.all([registry.createRun(), registry.createRun()]);
		const port = Number(new URL(getCursorPiBridgeMcpUrl(required(runs[0]))).port);
		try {
			expect(Number(new URL(getCursorPiBridgeMcpUrl(required(runs[1]))).port)).toBe(port);
			for (const [index, hostname] of ["127.0.0.1", "[::1]"].entries()) {
				const endpoint = new URL(getCursorPiBridgeMcpUrl(required(runs[index])));
				endpoint.hostname = hostname;
				const { client, transport } = await connectClient(endpoint.href);
				try {
					expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["pi__read"]);
				} finally {
					await client.close();
					await transport.close();
				}
			}
			await required(runs[0]).dispose();
			expect(registry.getEndpointCount()).toBe(1);
		} finally {
			await registry.disposeAll();
		}
		for (const host of ["127.0.0.1", "::1"]) {
			const server = createNetServer();
			await new Promise<void>((resolve, reject) => {
				server.once("error", reject);
				server.listen({ port, host, ipv6Only: host === "::1" }, resolve);
			});
			await closeServer(server);
		}
	});

	it("resumes concurrent disposal and registry shutdown callers only after releasing the endpoint and port", async () => {
		const registry = createReadRegistry({});
		const run = await registry.createRun();
		const port = Number(new URL(getCursorPiBridgeMcpUrl(run)).port);
		// Record what each caller observes when it resumes; registry shutdown races the in-flight disposal.
		const observedOnResume = (caller: Promise<void>) =>
			caller.then(() => ({
				endpoints: registry.getEndpointCount(),
				listenerPort: registry.getHttpServerAddress()?.port,
			}));
		const released = { endpoints: 0, listenerPort: undefined };
		expect(await Promise.all([run.dispose(), run.dispose(), registry.disposeAll()].map(observedOnResume))).toEqual([
			released,
			released,
			released,
		]);
		await closeServer(await holdPort(port));
	});

	it.each(["127.0.0.1", "localhost"])(
		"freezes advertised host %s and port until the owned listeners close",
		async (initialHost) => {
			const target = await listenOnFreePort();
			const env: Record<string, string | undefined> = {
				PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1",
				PI_CURSOR_PI_TOOL_BRIDGE_HOST: initialHost,
			};
			const registry = __testUtils.createRegistry(
				createBridgePiHarness({ active: ["read"], tools: [createToolInfo("read")] }),
				env,
			);
			let first: CursorPiToolBridgeRun | undefined;
			try {
				first = await registry.createRun();
				const originalPort = new URL(getCursorPiBridgeMcpUrl(first)).port;
				env["PI_CURSOR_PI_TOOL_BRIDGE_HOST"] = initialHost === "localhost" ? "127.0.0.1" : "localhost";
				env["PI_CURSOR_PI_TOOL_BRIDGE_PORT"] = String(target.port);
				const second = await registry.createRun();
				expect(new URL(getCursorPiBridgeMcpUrl(second)).hostname).toBe(initialHost);
				expect(new URL(getCursorPiBridgeMcpUrl(second)).port).toBe(originalPort);
				await second.dispose();
				await first.dispose();
				await closeServer(target.server);
				const restarted = await registry.createRun();
				expect(new URL(getCursorPiBridgeMcpUrl(restarted)).hostname).toBe(env["PI_CURSOR_PI_TOOL_BRIDGE_HOST"]);
				expect(new URL(getCursorPiBridgeMcpUrl(restarted)).port).toBe(String(target.port));
			} finally {
				await registry.disposeAll();
				if (target.server.listening) {
					await closeServer(target.server);
				}
			}
		},
	);

	it("disposes and removes every failed-start run before rejection and recovers", async () => {
		const blocker = await listenOnFreePort();
		const registry = createReadRegistry({ PI_CURSOR_PI_TOOL_BRIDGE_PORT: String(blocker.port) });
		// Inspect the existing registry state, without adding a production test seam.
		const retainedRuns = registryRuns(registry);
		const added = vi.spyOn(retainedRuns, "add");
		try {
			for (let attempt = 0; attempt < 3; attempt += 1) {
				await expect(registry.createRun()).rejects.toThrow(`${blocker.port}-${blocker.port}`);
				expect(getField(required(added.mock.calls.at(-1))[0], "disposed")).toBe(true);
				expect(retainedRuns.size).toBe(0);
				expect(registry.getEndpointCount()).toBe(0);
				expect(registry.getHttpServerAddress()).toBeUndefined();
			}
			await closeServer(blocker.server);
			const run = await registry.createRun();
			expect(retainedRuns.size).toBe(1);
			await run.dispose();
			expect(retainedRuns.size).toBe(0);
		} finally {
			await registry.disposeAll();
			added.mockRestore();
			if (blocker.server.listening) {
				await closeServer(blocker.server);
			}
		}
	});

	it("preserves the original startup exception when failed-run cleanup also rejects", async () => {
		const registry = createReadRegistry({});
		const startupError = new Error("original bridge startup failure");
		const register = vi.spyOn(registry, "registerRun").mockRejectedValueOnce(startupError);
		const unregister = vi
			.spyOn(registry, "unregisterRun")
			.mockRejectedValueOnce(new Error("secondary cleanup failure"));
		try {
			await expect(registry.createRun()).rejects.toBe(startupError);
			expect(registryRuns(registry).size).toBe(0);
			expect(unregister).toHaveBeenCalledOnce();
		} finally {
			register.mockRestore();
			unregister.mockRestore();
			await registry.disposeAll();
		}
	});

	it("pins the installed SDK team MCP policy decision for bridge URLs without minifier IDs", async () => {
		const modules = await installedCursorModules();
		// The SDK's local executor owns the team-policy decision. Select its one top-level function by the
		// policy fields it reads, and call it as the executor's getMcpServerBlockInfo does.
		const { declarations } = installedCursorModuleDeclarations(modules.factorySource("./src/agent/local-executor.ts"));
		const decisions = [...declarations.values()].filter(
			(node) =>
				ts.isFunctionDeclaration(node) &&
				["allowedMcpServers", "allowUserOverrideMcpServers", "deniedMcpServers", "offMcpServerRules"].every((field) =>
					node.getText().includes(field),
				),
		);
		expect(decisions).toHaveLength(1);
		const allowed = requireFunction(
			modules.observeFactoryBinding("./src/agent/local-executor.ts", required(required(decisions[0]).name).text),
		);
		const admitted = (serverUrl: string, host: string, port: number) =>
			allowed(
				{ url: `http://${host}:${port}/cursor-pi-tool-bridge/non-secret-fixture/mcp` },
				{ allowedMcpServers: [{ serverUrl }], allowUserOverrideMcpServers: false },
			);
		// A wildcard inside the port number is not a URL the SDK can parse, so the rule admits no bridge URL.
		for (const port of [8000, 8009, 8010]) {
			expect(admitted("http://localhost:800*/mcp", "localhost", port)).toBe(false);
		}
		// A path wildcard that starts at the port does not cover the bridge's run-specific path.
		expect(admitted("http://localhost:*/mcp", "localhost", 8000)).toBe(false);
		for (const rule of ["http://localhost:*/*/mcp", "http://localhost:*/cursor-pi-tool-bridge/*/mcp"]) {
			for (const port of [8000, 8009, 8010]) {
				expect(admitted(rule, "localhost", port)).toBe(true);
			}
			expect(admitted(rule, "127.0.0.1", 8000)).toBe(false);
		}
		// An exact port in the rule limits the bridge to that port.
		expect(admitted("http://localhost:8000/*/mcp", "localhost", 8000)).toBe(true);
		expect(admitted("http://localhost:8000/*/mcp", "localhost", 8009)).toBe(false);
	});

	it("fails closed on IPv6-only fixed-port exhaustion and releases the IPv4 half", async () => {
		const first = await findFreeRange(1);
		const blocker = createNetServer();
		await new Promise<void>((resolve, reject) => {
			blocker.once("error", reject);
			blocker.listen({ port: first, host: "::1", ipv6Only: true }, resolve);
		});
		const registry = createReadRegistry({
			PI_CURSOR_PI_TOOL_BRIDGE_HOST: "localhost",
			PI_CURSOR_PI_TOOL_BRIDGE_PORT: String(first),
		});
		try {
			for (let attempt = 0; attempt < 2; attempt += 1) {
				await expect(registry.createRun()).rejects.toThrow(`${first}-${first}`);
				expect(registryRuns(registry).size).toBe(0);
				expect(registry.getEndpointCount()).toBe(0);
				const reclaimed = await holdPort(first);
				await closeServer(reclaimed);
			}
		} finally {
			await registry.disposeAll();
			await closeServer(blocker);
		}
	});

	it.each([false, true])(
		"rolls back unavailable IPv6 without masking its error (cleanup rejects: %s)",
		async (cleanupRejects) => {
			const port = await findFreeRange(1);
			const bindError = Object.assign(new Error("IPv6 unavailable contract"), { code: "EAFNOSUPPORT" });
			const registry = createReadRegistry({
				PI_CURSOR_PI_TOOL_BRIDGE_HOST: "localhost",
				PI_CURSOR_PI_TOOL_BRIDGE_PORT: String(port),
			});
			const listen = vi.spyOn(NetServer.prototype, "listen");
			// One-shot spies delegate to the real listener on re-entry.
			function listenWithoutIPv6(this: NetServer, ...args: Parameters<NetServer["listen"]>): NetServer {
				if (getField(args[0], "host") === "::1") {
					queueMicrotask(() => this.emit("error", bindError));
					return this;
				}
				const server = this.listen(...args);
				listen.mockImplementationOnce(listenWithoutIPv6);
				return server;
			}
			listen.mockImplementationOnce(listenWithoutIPv6);
			const close = cleanupRejects
				? vi.spyOn(HttpServer.prototype, "close").mockImplementationOnce(function (
						this: HttpServer,
						callback?: (error?: Error) => void,
					) {
						// The one-shot implementation is consumed before the original close runs.
						return this.close(() => callback?.(new Error("secondary rollback failure")));
					})
				: undefined;
			try {
				await expect(registry.createRun()).rejects.toBe(bindError);
				expect(registryRuns(registry).size).toBe(0);
				expect(registry.getHttpServerAddress()).toBeUndefined();
				const reclaimed = await holdPort(port);
				await closeServer(reclaimed);
			} finally {
				listen.mockRestore();
				close?.mockRestore();
				await registry.disposeAll();
			}
		},
	);

	it("keeps a live sibling endpoint usable when a new run fails during registration", async () => {
		const registry = createReadRegistry({ PI_CURSOR_PI_TOOL_BRIDGE_HOST: "localhost" });
		const survivor = await registry.createRun();
		const { client, transport } = await connectClient(getCursorPiBridgeMcpUrl(survivor));
		const originalError = new Error("new sibling registration failed");
		const register = vi.spyOn(registry, "registerRun").mockRejectedValueOnce(originalError);
		try {
			await expect(registry.createRun()).rejects.toBe(originalError);
			expect(registry.getEndpointCount()).toBe(1);
			expect(registryRuns(registry).size).toBe(1);
			expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["pi__read"]);
		} finally {
			register.mockRestore();
			await client.close();
			await transport.close();
			await registry.disposeAll();
		}
	});

	it.each([
		[undefined, undefined],
		["", undefined],
		["8008", { first: 8008, last: 8008 }],
		[" 8008 ", { first: 8008, last: 8008 }],
		["8000-8009", { first: 8000, last: 8009 }],
		["1", { first: 1, last: 1 }],
		["65535", { first: 65535, last: 65535 }],
		["0", undefined],
		["65536", undefined],
		["-1", undefined],
		["8009-8000", undefined],
		["8000-", undefined],
		["-8000", undefined],
		["8000-8009-8010", undefined],
		["80.5", undefined],
		["abc", undefined],
		["8000 - 8009", undefined],
	])("parses port setting %j as %j", (value, expected) => {
		expect(resolveCursorPiToolBridgePortRange({ PI_CURSOR_PI_TOOL_BRIDGE_PORT: value })).toEqual(expected);
	});

	it("uses a random non-zero port when no port is configured", async () => {
		const registry = createReadRegistry({});
		const run = await registry.createRun();
		try {
			expect(Number(new URL(getCursorPiBridgeMcpUrl(run)).port)).toBeGreaterThan(0);
		} finally {
			await run.dispose();
		}
	});

	it("listens on a single configured free port", async () => {
		const port = await findFreeRange(1);
		const registry = createReadRegistry({ PI_CURSOR_PI_TOOL_BRIDGE_PORT: String(port) });
		const run = await registry.createRun();
		try {
			expect(Number(new URL(getCursorPiBridgeMcpUrl(run)).port)).toBe(port);
		} finally {
			await run.dispose();
		}
	});

	it("moves to the next port of the range when the first is in use", async () => {
		const first = await findFreeRange(3);
		const blocker = await holdPort(first);
		const registry = createReadRegistry({ PI_CURSOR_PI_TOOL_BRIDGE_PORT: `${first}-${first + 2}` });
		let run: CursorPiToolBridgeRun | undefined;
		try {
			run = await registry.createRun();
			expect(Number(new URL(getCursorPiBridgeMcpUrl(run)).port)).toBe(first + 1);
		} finally {
			await run?.dispose();
			await closeServer(blocker);
		}
	});

	it("fails naming the range when every port is in use and recovers once one frees", async () => {
		const first = await findFreeRange(2);
		const blockers = [await holdPort(first), await holdPort(first + 1)];
		const range = `${first}-${first + 1}`;
		const registry = createReadRegistry({ PI_CURSOR_PI_TOOL_BRIDGE_PORT: range });
		let run: CursorPiToolBridgeRun | undefined;
		try {
			await expect(registry.createRun()).rejects.toThrow(range);
			await Promise.all(blockers.map(closeServer));
			run = await registry.createRun();
			const port = Number(new URL(getCursorPiBridgeMcpUrl(run)).port);
			expect(port).toBeGreaterThanOrEqual(first);
			expect(port).toBeLessThanOrEqual(first + 1);
		} finally {
			await run?.dispose();
			await Promise.all(blockers.filter((blocker) => blocker.listening).map(closeServer));
		}
	});
});
