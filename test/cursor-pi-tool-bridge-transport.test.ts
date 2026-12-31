import { getField } from "../src/cursor-record-utils.js";
import { required } from "./helpers/required.js";
import { assert, describe, it, expect, vi, onTestFinished } from "vitest";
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
import type { Client } from "@modelcontextprotocol/client";
import { __testUtils, type CursorPiToolBridgeRun } from "../src/cursor-pi-tool-bridge.js";
import { createBridgePiHarness, createTestToolInfo, getCursorPiBridgeMcpUrl } from "./helpers/pi-harness.js";
import { connectTestBridgeClient } from "./helpers/cursor-pi-tool-bridge-test-fixtures.js";
import { connectMcpClient } from "./helpers/cursor-provider-harness.js";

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
	assert.lengthOf(clients, 1);
	assert.lengthOf(transports, 1);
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

describe("cursor pi tool bridge URL host and port", () => {
	const createReadRegistry = (env: Record<string, string | undefined>) =>
		__testUtils.createRegistry(createBridgePiHarness({ active: ["read"], tools: [createTestToolInfo("read")] }), {
			PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1",
			...env,
		});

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
		["  LOCALHOST ", "localhost"],
		["0.0.0.0", "127.0.0.1"],
		["::1", "127.0.0.1"],
		["attacker.example", "127.0.0.1"],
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

	it("binds a tokenized per-run MCP endpoint only on 127.0.0.1 and cleans it up", async () => {
		const registry = __testUtils.createRegistry(
			createBridgePiHarness({
				active: ["read"],
				tools: [
					createTestToolInfo(
						"read",
						{
							type: "object",
							properties: { path: { type: "string", description: undefined } },
							required: ["path"],
						},
						"Read files",
						["Use read when exact file contents are required."],
					),
				],
			}),
			{ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1" },
		);
		onTestFinished(() => registry.disposeAll());
		const run = await registry.createRun();

		const url = new URL(getCursorPiBridgeMcpUrl(run));
		expect(url.hostname).toBe("127.0.0.1");
		expect(Number(url.port)).toBeGreaterThan(0);
		expect(url.pathname).toMatch(/^\/cursor-pi-tool-bridge\/[^/]+\/mcp$/);
		expect(url.pathname).not.toContain(run.id);
		expect(await requestStatus(new URL("/cursor-pi-tool-bridge/wrong-token/mcp", url).href, {})).toBe(404);

		const client = await connectTestBridgeClient(run);
		const listed = await client.listTools();
		expect(listed.tools).toEqual([
			expect.objectContaining({
				name: "pi__read",
				inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
			}),
		]);
		const description = required(listed.tools[0]).description;
		expect(description).toContain("Read files");
		expect(description).toContain("Use read when exact file contents are required.");
		expect(description).toContain("Call MCP name pi__read (pi tool: read)");
		await client.close();
		await run.dispose();
		expect(registry.getEndpointCount()).toBe(0);
		expect(registry.getHttpServerAddress()).toBeUndefined();
	});

	it("rejects non-local Host and Origin headers before MCP request parsing", async () => {
		const registry = createReadRegistry({});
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

	it("keeps a replacement registration listening while the last run tears down", async () => {
		const registry = createReadRegistry({});
		onTestFinished(() => registry.disposeAll());
		const first = await registry.createRun();
		const [, second] = await Promise.all([first.dispose(), registry.createRun()]);
		const client = await connectTestBridgeClient(second);
		expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["pi__read"]);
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
		const { Request: OriginalRequest, Response: OriginalResponse } = globalThis;
		const runs = await Promise.all([registry.createRun(), registry.createRun()]);
		const port = Number(new URL(getCursorPiBridgeMcpUrl(required(runs[0]))).port);
		try {
			expect(globalThis.Request).toBe(OriginalRequest);
			expect(globalThis.Response).toBe(OriginalResponse);
			expect(Number(new URL(getCursorPiBridgeMcpUrl(required(runs[1]))).port)).toBe(port);
			for (const [index, hostname] of ["127.0.0.1", "[::1]"].entries()) {
				const endpoint = new URL(getCursorPiBridgeMcpUrl(required(runs[index])));
				endpoint.hostname = hostname;
				const { client } = await connectMcpClient(endpoint.href);
				try {
					expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["pi__read"]);
				} finally {
					await client.close();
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

	it("freezes the advertised host and port until the owned listeners close", async () => {
		const initialHost = "localhost";
		const target = await listenOnFreePort();
		const env: Record<string, string | undefined> = {
			PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1",
			PI_CURSOR_PI_TOOL_BRIDGE_HOST: initialHost,
		};
		const registry = __testUtils.createRegistry(
			createBridgePiHarness({ active: ["read"], tools: [createTestToolInfo("read")] }),
			env,
		);
		let first: CursorPiToolBridgeRun | undefined;
		try {
			first = await registry.createRun();
			const originalPort = new URL(getCursorPiBridgeMcpUrl(first)).port;
			env["PI_CURSOR_PI_TOOL_BRIDGE_HOST"] = "127.0.0.1";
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
		expect(admitted("http://localhost:800*/mcp", "localhost", 8000)).toBe(false);
		// A path wildcard that starts at the port does not cover the bridge's run-specific path.
		expect(admitted("http://localhost:*/mcp", "localhost", 8000)).toBe(false);
		for (const rule of ["http://localhost:*/*/mcp", "http://localhost:*/cursor-pi-tool-bridge/*/mcp"]) {
			for (const port of [8000, 8010]) {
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
			await expect(registry.createRun()).rejects.toThrow(`${first}-${first}`);
			expect(registry.getEndpointCount()).toBe(0);
			const reclaimed = await holdPort(first);
			await closeServer(reclaimed);
		} finally {
			await registry.disposeAll();
			await closeServer(blocker);
		}
	});

	it("rolls back unavailable IPv6 without masking its error when cleanup also fails", async () => {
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
		const close = vi.spyOn(HttpServer.prototype, "close").mockImplementationOnce(function (
			this: HttpServer,
			callback?: (error?: Error) => void,
		) {
			// The one-shot implementation is consumed before the original close runs.
			return this.close(() => callback?.(new Error("secondary rollback failure")));
		});
		try {
			await expect(registry.createRun()).rejects.toBe(bindError);
			expect(registry.getHttpServerAddress()).toBeUndefined();
			const reclaimed = await holdPort(port);
			await closeServer(reclaimed);
		} finally {
			listen.mockRestore();
			close.mockRestore();
			await registry.disposeAll();
		}
	});

	it.each([
		[undefined, undefined],
		[" 8008 ", { first: 8008, last: 8008 }],
		["8000-8009", { first: 8000, last: 8009 }],
		["1", { first: 1, last: 1 }],
		["65535", { first: 65535, last: 65535 }],
		["0", undefined],
		["65536", undefined],
		["8009-8000", undefined],
		["8000-", undefined],
		["8000-8009-8010", undefined],
		["80.5", undefined],
		["8000 - 8009", undefined],
	])("parses port setting %j as %j", (value, expected) => {
		expect(resolveCursorPiToolBridgePortRange({ PI_CURSOR_PI_TOOL_BRIDGE_PORT: value })).toEqual(expected);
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
