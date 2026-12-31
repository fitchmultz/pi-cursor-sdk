import { onTestFinished, vi } from "vitest";
import type { Client } from "@modelcontextprotocol/client";
import type { CursorPiBridgeToolRequest, CursorPiToolBridgeRun } from "../../src/cursor-pi-tool-bridge.js";
import { connectMcpClient } from "./cursor-provider-harness.js";
import { getCursorPiBridgeMcpUrl } from "./pi-harness.js";

export async function connectTestBridgeClient(run: CursorPiToolBridgeRun): Promise<Client> {
	const { client } = await connectMcpClient(getCursorPiBridgeMcpUrl(run));
	onTestFinished(() => client.close());
	return client;
}

export function takeTestBridgeRequest(run: CursorPiToolBridgeRun): Promise<CursorPiBridgeToolRequest> {
	return vi.waitUntil(() => run.takeQueuedToolRequests()[0], { interval: 10 });
}
