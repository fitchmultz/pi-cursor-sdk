import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { Type } from "typebox";
import { __testUtils } from "../src/cursor-pi-tool-bridge.js";
import { MAX_OPEN_MCP_SESSIONS } from "../src/cursor-pi-tool-bridge-sessions.js";
import { createBridgePiHarness, createTestToolInfo, getCursorPiBridgeMcpUrl } from "./helpers/pi-harness.js";

const PROTOCOL_VERSION = "2025-11-25";
const JSON_HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };
const alpha = createTestToolInfo("alpha", Type.Object({ q: Type.String() }), "Alpha tool");
const beta = createTestToolInfo("beta", Type.Object({ id: Type.String() }), "Beta tool");

type NotificationReader = ReadableStreamDefaultReader<string>;

function sessionIdentityHeaders(sessionId: string): Record<string, string> {
	return { "mcp-session-id": sessionId, "mcp-protocol-version": PROTOCOL_VERSION };
}

function sessionHeaders(sessionId: string): Record<string, string> {
	return { ...JSON_HEADERS, ...sessionIdentityHeaders(sessionId) };
}

async function post(url: string, headers: Record<string, string>, body: object): Promise<Response> {
	const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
	await response.text();
	return response;
}

async function initializeSession(url: string): Promise<string> {
	const response = await post(url, JSON_HEADERS, {
		jsonrpc: "2.0", id: 1, method: "initialize",
		params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "cursor-like", version: "1" } },
	});
	const sessionId = response.headers.get("mcp-session-id");
	if (response.status !== 200 || !sessionId) throw new Error(`initialize failed with HTTP ${response.status}`);
	await post(url, sessionHeaders(sessionId), { jsonrpc: "2.0", method: "notifications/initialized" });
	return sessionId;
}

async function listToolsStatus(url: string, sessionId: string): Promise<number> {
	return (await post(url, sessionHeaders(sessionId), { jsonrpc: "2.0", id: 2, method: "tools/list" })).status;
}

async function terminateSession(url: string, sessionId: string): Promise<void> {
	const response = await fetch(url, { method: "DELETE", headers: sessionIdentityHeaders(sessionId) });
	await response.text();
	if (response.status !== 200) throw new Error(`session termination failed with HTTP ${response.status}`);
}

async function openNotificationStream(url: string, sessionId: string): Promise<NotificationReader> {
	const response = await fetch(url, { headers: { accept: "text/event-stream", ...sessionIdentityHeaders(sessionId) } });
	if (response.status !== 200 || !response.body) throw new Error(`notification stream failed with HTTP ${response.status}`);
	return response.body.pipeThrough(new TextDecoderStream()).getReader();
}

async function readUntil(reader: NotificationReader, text: string): Promise<void> {
	let seen = "";
	while (!seen.includes(text)) {
		const chunk = await reader.read();
		if (chunk.done) throw new Error(`notification stream ended before ${text}`);
		seen += chunk.value;
	}
}

async function readUntilClosed(reader: NotificationReader): Promise<void> {
	let chunk = await reader.read();
	while (!chunk.done) chunk = await reader.read();
}

async function connectCursorLikeClient(url: string) {
	const client = new Client({ name: "cursor-like", version: "1" }, { versionNegotiation: { mode: "legacy" } });
	const transport = new StreamableHTTPClientTransport(new URL(url));
	await client.connect(transport);
	return { client, transport };
}

async function listToolNames(client: Client): Promise<string[]> {
	return (await client.listTools()).tools.map((tool) => tool.name);
}

describe("Cursor pi tool bridge MCP sessions", () => {
	const registries: ReturnType<typeof __testUtils.createRegistry>[] = [];
	const clients: Client[] = [];
	const createRun = async (active: string[]) => {
		const registry = __testUtils.createRegistry(createBridgePiHarness({ active, tools: [alpha, beta] }), {});
		registries.push(registry);
		const run = await registry.createRun();
		return { registry, run, url: getCursorPiBridgeMcpUrl(run) };
	};
	const connect = async (url: string) => {
		const session = await connectCursorLikeClient(url);
		clients.push(session.client);
		return session;
	};

	afterEach(async () => {
		await Promise.allSettled(clients.splice(0).map((client) => client.close()));
		await Promise.allSettled(registries.splice(0).map((registry) => registry.disposeAll()));
	});

	it("lets every MCP client that connects to one run endpoint discover its tools", async () => {
		const { url } = await createRun([alpha.name]);
		const agentLevel = await connect(url);
		const firstSend = await connect(url);
		expect(await listToolNames(firstSend.client)).toEqual(["pi__alpha"]);
		await firstSend.client.close();
		const secondSend = await connect(url);

		expect(await listToolNames(secondSend.client)).toEqual(["pi__alpha"]);
		expect(await listToolNames(agentLevel.client)).toEqual(["pi__alpha"]);
	});

	it("keeps other sessions serving when one client terminates its session", async () => {
		const { url } = await createRun([alpha.name]);
		const terminated = await connect(url);
		const survivor = await connect(url);
		const terminatedSessionId = terminated.transport.sessionId;
		if (!terminatedSessionId) throw new Error("Expected an MCP session id");

		await terminated.transport.terminateSession();

		expect(await listToolsStatus(url, terminatedSessionId)).toBe(404);
		expect(await listToolNames(survivor.client)).toEqual(["pi__alpha"]);
	});

	it("notifies every open session when the tool list changes and serves the new list", async () => {
		const active = [alpha.name];
		const { run, url } = await createRun(active);
		const readers = await Promise.all([initializeSession(url), initializeSession(url)]
			.map(async (sessionId) => openNotificationStream(url, await sessionId)));

		active.push(beta.name);
		expect(run.refreshSnapshot?.()).toBe(true);

		await Promise.all(readers.map((reader) => readUntil(reader, "notifications/tools/list_changed")));
		const nextSend = await connect(url);
		expect(await listToolNames(nextSend.client)).toEqual(["pi__alpha", "pi__beta"]);
	});

	it("evicts the least recently used session once the open-session cap is exceeded", async () => {
		const { url } = await createRun([alpha.name]);
		const recentlyUsed = await initializeSession(url);
		const leastRecentlyUsed = await initializeSession(url);
		for (let opened = 2; opened < MAX_OPEN_MCP_SESSIONS; opened += 1) await initializeSession(url);
		expect(await listToolsStatus(url, recentlyUsed)).toBe(200);

		const newest = await initializeSession(url);

		expect(await listToolsStatus(url, leastRecentlyUsed)).toBe(404);
		expect(await listToolsStatus(url, recentlyUsed)).toBe(200);
		expect(await listToolsStatus(url, newest)).toBe(200);
	});

	it("frees a session slot when a client terminates its session", async () => {
		const { url } = await createRun([alpha.name]);
		const oldest = await initializeSession(url);
		const terminated = await initializeSession(url);
		for (let opened = 2; opened < MAX_OPEN_MCP_SESSIONS; opened += 1) await initializeSession(url);

		await terminateSession(url, terminated);
		await initializeSession(url);

		expect(await listToolsStatus(url, oldest)).toBe(200);
	});

	it("closes every open session of a disposed run while other runs keep serving", async () => {
		const { registry, run, url } = await createRun([alpha.name]);
		const otherUrl = getCursorPiBridgeMcpUrl(await registry.createRun());
		const reader = await openNotificationStream(url, await initializeSession(url));

		await run.dispose();

		await expect(readUntilClosed(reader)).resolves.toBeUndefined();
		const otherRunClient = await connect(otherUrl);
		expect(await listToolNames(otherRunClient.client)).toEqual(["pi__alpha"]);
	});
});
