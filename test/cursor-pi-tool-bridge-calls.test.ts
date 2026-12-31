import { expect, it, onTestFinished, vi } from "vitest";
import { type Context, type ToolResultMessage, normalizeContext } from "@earendil-works/pi-ai";
import { convertResponsesMessages } from "@earendil-works/pi-ai/api/openai-responses-shared";
import { Type } from "typebox";
import { getString } from "../src/cursor-record-utils.js";
import { __testUtils, type CursorPiBridgeToolRequest } from "../src/cursor-pi-tool-bridge.js";
import { buildCursorPiBridgeToolCallId } from "../src/cursor-pi-tool-bridge-constants.js";
import { connectTestBridgeClient, takeTestBridgeRequest } from "./helpers/cursor-pi-tool-bridge-test-fixtures.js";
import {
	createBridgePiHarness,
	createTestToolInfo,
	getCursorPiBridgeMcpUrl,
	makeAssistantMessage,
	makeHarnessModel,
} from "./helpers/pi-harness.js";
import { required } from "./helpers/required.js";

function createReadRegistry() {
	const registry = __testUtils.createRegistry(
		createBridgePiHarness({
			active: ["read"],
			tools: [createTestToolInfo("read", Type.Object({ path: Type.String() }))],
		}),
		{ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1" },
	);
	onTestFinished(() => registry.disposeAll());
	return registry;
}

function readResult(request: CursorPiBridgeToolRequest, text: string): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: request.piToolCallId,
		toolName: "read",
		content: [{ type: "text", text }],
		isError: false,
		timestamp: 1,
	};
}

it("routes an MCP call to Pi without letting a result from a prior run resolve it", async () => {
	const registry = createReadRegistry();
	const prior = await registry.createRun();
	const current = await registry.createRun();
	const priorClient = await connectTestBridgeClient(prior);
	const currentClient = await connectTestBridgeClient(current);

	const oldCall = priorClient.callTool({ name: "pi__read", arguments: { path: "old.txt" } });
	const oldRequest = await takeTestBridgeRequest(prior);
	const oldResult = readResult(oldRequest, "prior run's result");
	await prior.resolveToolResults([oldResult]);
	await oldCall;
	await prior.dispose();

	const call = currentClient.callTool({ name: "pi__read", arguments: { path: "current.txt" } });
	const request = await takeTestBridgeRequest(current);
	const token = required(new URL(getCursorPiBridgeMcpUrl(current)).pathname.split("/")[2]);
	expect(request).toMatchObject({ piToolName: "read", mcpToolName: "pi__read", args: { path: "current.txt" } });
	expect(request.piToolCallId).not.toContain(token);
	expect(request.bridgeCallId).not.toContain(token);

	await current.resolveToolResultsFromContext({ messages: [oldResult] });
	expect(current.hasPendingPiToolCallId(request.piToolCallId)).toBe(true);
	await current.resolveToolResultsFromContext({ messages: [oldResult, readResult(request, "current result")] });
	await expect(call).resolves.toMatchObject({ content: [{ type: "text", text: "current result" }] });
});

it("matches supported Cursor event envelopes without treating result data or other tools as bridge calls", async () => {
	const run = await createReadRegistry().createRun();
	const client = await connectTestBridgeClient(run);
	const call = client.callTool({ name: "pi__read", arguments: { path: "current.txt" } });
	const request = await takeTestBridgeRequest(run);
	try {
		expect(
			[
				{ name: "pi__read" },
				{ name: "mcp", args: { toolName: "pi__read" } },
				{ name: "mcp", args: [{ toolName: "pi__read" }] },
				{ name: "pi_tools", args: { toolName: "pi__read" } },
				{ name: "mcp", arguments: { mcpToolName: "pi__read" } },
				{ name: "mcp", id: request.cursorMcpCallId },
			].filter((event) => !run.isBridgeMcpToolCall(event)),
		).toEqual([]);
		expect(
			[
				{ name: "mcp", args: { toolName: "other_tool" } },
				{ name: "mcp", result: { toolName: "pi__read" } },
				{ name: "mcp", value: "pi__read", details: { toolName: "pi__read" } },
				{ name: "external_search", id: request.cursorMcpCallId },
			].filter((event) => run.isBridgeMcpToolCall(event)),
		).toEqual([]);
	} finally {
		await run.resolveToolResults([readResult(request, "ok")]);
		await call;
	}
});

it("preserves concurrent bridge calls and results through both native Responses converters", async () => {
	const run = await createReadRegistry().createRun();
	const client = await connectTestBridgeClient(run);
	const files = Array.from({ length: 11 }, (_, index) => `file-${index}.txt`);
	const allRequests = Promise.withResolvers<CursorPiBridgeToolRequest[]>();
	const requests: CursorPiBridgeToolRequest[] = [];
	run.setOnToolRequest((request) => {
		requests.push(request);
		if (requests.length === files.length) {
			allRequests.resolve(requests);
		}
	});
	const calls = files.map((path) => client.callTool({ name: "pi__read", arguments: { path } }));
	await allRequests.promise;

	const textFor = (request: CursorPiBridgeToolRequest) => `result-${required(getString(request.args, "path"))}`;
	const results = requests.map((request) => readResult(request, textFor(request)));
	await run.resolveToolResults([...results].reverse());
	expect(await Promise.all(calls)).toEqual(
		files.map((path) => ({ content: [{ type: "text", text: `result-${path}` }] })),
	);

	const ids = requests.map((request) => request.piToolCallId);
	expect(new Set(ids).size).toBe(files.length);
	expect(ids.filter((id) => id.length > 64)).toEqual([]);
	const assistant = makeAssistantMessage();
	assistant.stopReason = "toolUse";
	assistant.content = requests.map((request) => ({
		type: "toolCall",
		id: request.piToolCallId,
		name: request.piToolName,
		arguments: { path: required(getString(request.args, "path")) },
	}));
	const context: Context = { messages: [assistant, ...results] };
	for (const [provider, api] of [
		["openai", "openai-responses"],
		["openai-codex", "openai-codex-responses"],
	] as const) {
		const converted = convertResponsesMessages(
			makeHarnessModel(provider, api, "target-model"),
			normalizeContext(context),
			new Set([provider]),
		);
		expect(converted.filter((item) => item.type === "function_call").map((item) => item.call_id)).toEqual(ids);
		expect(converted.filter((item) => item.type === "function_call_output")).toEqual(
			requests.map((request) => ({
				type: "function_call_output",
				call_id: request.piToolCallId,
				output: textFor(request),
			})),
		);
	}
});

it("enforces the 64-character Responses call ID boundary before handing off to Pi", () => {
	const uuid = "c2417032-9686-40f2-bd3c-a763fbaa7693";
	expect(buildCursorPiBridgeToolCallId(uuid, 9_999_999_999_999)).toHaveLength(64);
	expect(() => buildCursorPiBridgeToolCallId(uuid, 10_000_000_000_000)).toThrow(/tool call ID limit/);
});

it.each(["initial dispatch fails", "queued dispatch fails", "a queued call loses its owner"])(
	"rejects the MCP call and clears pending state when %s",
	async (scenario) => {
		const fail = () => {
			throw new Error("dispatch failed");
		};
		const run = await createReadRegistry().createRun(
			scenario === "initial dispatch fails" ? { onToolRequest: fail } : {},
		);
		const client = await connectTestBridgeClient(run);
		const result = client
			.callTool({ name: "pi__read", arguments: { path: "test.txt" } })
			.catch((error: unknown) => error);
		if (scenario !== "initial dispatch fails") {
			await vi.waitUntil(() => run.hasPendingToolCalls());
			run.setOnToolRequest(scenario === "queued dispatch fails" ? fail : undefined);
		}

		expect(await result).toBeInstanceOf(Error);
		expect(run.hasPendingToolCalls()).toBe(false);
	},
);
