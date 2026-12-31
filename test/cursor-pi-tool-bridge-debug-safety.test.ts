import { describe, expect, it, onTestFinished, vi } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Type } from "typebox";
import type { CursorSdkEventDebugRecorder } from "../src/cursor-sdk-event-debug.js";
import { __testUtils } from "../src/cursor-pi-tool-bridge.js";
import { createBridgePiHarness, createTestToolInfo, getCursorPiBridgeMcpUrl } from "./helpers/pi-harness.js";

import { requireRecord } from "./helpers/cursor-sdk-installed-modules.js";
import { connectTestBridgeClient, takeTestBridgeRequest } from "./helpers/cursor-pi-tool-bridge-test-fixtures.js";
import { required } from "./helpers/required.js";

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

	onTestFinished(() => write.mockRestore());
	return {
		records(): Array<Record<string, unknown>> {
			const prefix = `${__testUtils.CURSOR_PI_TOOL_BRIDGE_DIAGNOSTIC_PREFIX} `;
			return chunks
				.join("")
				.split("\n")
				.filter((line) => line.startsWith(prefix))
				.map((line) => requireRecord(JSON.parse(line.slice(prefix.length))));
		},
	};
}

describe("cursor pi tool bridge debug safety", () => {
	it("completes initialization, catalog fetch, and bridge calls when diagnostic and raw recording throw", async () => {
		const registry = __testUtils.createRegistry(
			createBridgePiHarness({ active: ["read"], tools: [createTestToolInfo("read", Type.Object({}))] }),
			{ PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1" },
		);
		const recordBridgeRaw = vi.fn<CursorSdkEventDebugRecorder["recordBridgeRaw"]>(() => {
			throw new Error("debug failed");
		});
		const debugRecorder: CursorSdkEventDebugRecorder = {
			recordLiveRunEvent: vi.fn<CursorSdkEventDebugRecorder["recordLiveRunEvent"]>(),
			recordBridgeDiagnostic: vi.fn<CursorSdkEventDebugRecorder["recordBridgeDiagnostic"]>(() => {
				throw new Error("diagnostic failed");
			}),
			recordBridgeRaw,
			recordDisplayDecision: vi.fn<CursorSdkEventDebugRecorder["recordDisplayDecision"]>(),
			recordCoordinatorEvent: vi.fn<CursorSdkEventDebugRecorder["recordCoordinatorEvent"]>(),
			recordDrainEvent: vi.fn<CursorSdkEventDebugRecorder["recordDrainEvent"]>(),
			recordFinalPartial: vi.fn<CursorSdkEventDebugRecorder["recordFinalPartial"]>(),
			finalize: vi.fn<CursorSdkEventDebugRecorder["finalize"]>(),
		};
		const run = await registry.createRun({ debugRecorder });
		const client = new Client(
			{ name: "pi-cursor-sdk-test", version: "1.0.0" },
			{ versionNegotiation: { mode: "legacy" } },
		);
		const transport = new StreamableHTTPClientTransport(new URL(getCursorPiBridgeMcpUrl(run)));
		try {
			await client.connect(transport);
			expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["pi__read"]);
			const callPromise = client.callTool({ name: "pi__read", arguments: { path: "README.md" } });
			const request = await takeTestBridgeRequest(run);
			await run.resolveToolResultsFromContext({
				systemPrompt: "",
				messages: [
					{
						role: "toolResult",
						toolCallId: request.piToolCallId,
						toolName: "read",
						content: [{ type: "text", text: "current result" }],
						isError: false,
						timestamp: 1,
					},
				],
			});

			await expect(callPromise).resolves.toMatchObject({ content: [{ type: "text", text: "current result" }] });
			expect(recordBridgeRaw).toHaveBeenCalledWith(expect.objectContaining({ kind: "queued" }));
			expect(recordBridgeRaw).toHaveBeenCalledWith(expect.objectContaining({ kind: "resolved" }));
		} finally {
			await client.close().catch(() => undefined);
			await transport.close().catch(() => undefined);
			await run.dispose();
		}
	});
	it("does not emit stderr receipts when debugging is unset", async () => {
		const diagnostics = collectBridgeDiagnosticOutput();
		const registry = __testUtils.createRegistry(
			createBridgePiHarness({ active: ["external_tool"], tools: [createTestToolInfo("external_tool")] }),
			{},
		);
		onTestFinished(() => registry.disposeAll());
		const client = await connectTestBridgeClient(await registry.createRun());
		await client.listTools();
		expect(diagnostics.records()).toEqual([]);
	});

	it("emits scrubbed lifecycle and call receipts when debugging is enabled", async () => {
		const diagnostics = collectBridgeDiagnosticOutput();
		const registry = __testUtils.createRegistry(
			createBridgePiHarness({ active: ["read"], tools: [createTestToolInfo("read")] }),
			{ PI_CURSOR_PI_TOOL_BRIDGE_DEBUG: "1", PI_CURSOR_EXPOSE_BUILTIN_TOOLS: "1" },
		);
		onTestFinished(() => registry.disposeAll());
		const run = await registry.createRun();
		const client = await connectTestBridgeClient(run);
		const endpointPath = new URL(getCursorPiBridgeMcpUrl(run)).pathname;
		const token = required(endpointPath.split("/")[2]);
		const resolved = client.callTool({ name: "pi__read", arguments: { path: "/secret/path.txt" } });
		const request = await takeTestBridgeRequest(run);
		await run.resolveToolResults([
			{
				role: "toolResult",
				toolCallId: request.piToolCallId,
				toolName: "read",
				content: [{ type: "text", text: "private file contents" }],
				isError: false,
				timestamp: 1,
			},
		]);
		await expect(resolved).resolves.toMatchObject({ content: [{ type: "text", text: "private file contents" }] });

		const cancelled = client
			.callTool({ name: "pi__read", arguments: { path: "/secret/cancelled.txt" } })
			.catch((error: unknown) => error);
		await takeTestBridgeRequest(run);
		run.cancel("private cancellation reason");
		expect(await cancelled).toBeInstanceOf(Error);
		await client.close();
		await run.dispose();

		const records = diagnostics.records();
		expect(records).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ event: "run_created", enabled: true }),
				expect.objectContaining({
					event: "tools_exposed",
					pairs: [{ piToolName: "read", mcpToolName: "pi__read" }],
				}),
				expect.objectContaining({
					event: "request_queued",
					piToolCallId: request.piToolCallId,
					pendingCount: 1,
				}),
				expect.objectContaining({ event: "request_resolved", piToolCallId: request.piToolCallId, pendingCount: 0 }),
				expect.objectContaining({ event: "run_cancelled", cancelledRequestCount: 1 }),
				expect.objectContaining({ event: "request_rejected", rejectionKind: "cancelled", pendingCount: 0 }),
				expect.objectContaining({ event: "run_disposed", pendingCount: 0 }),
			]),
		);
		const queued = records.find((record) => record["event"] === "request_queued");
		expect(queued?.["cursorMcpCallId"]).toMatch(/^cursor-mcp-call-[0-9a-f]{8}$/);
		const wire = JSON.stringify(records);
		for (const privateValue of [
			token,
			endpointPath,
			"127.0.0.1",
			"/secret/path.txt",
			"/secret/cancelled.txt",
			"private file contents",
			"private cancellation reason",
		]) {
			expect(wire).not.toContain(privateValue);
		}
	});

	it("records why a disabled bridge skipped MCP exposure", async () => {
		const diagnostics = collectBridgeDiagnosticOutput();
		const registry = __testUtils.createRegistry(createBridgePiHarness({ active: [], tools: [] }), {
			PI_CURSOR_PI_TOOL_BRIDGE_DEBUG: "1",
			PI_CURSOR_PI_TOOL_BRIDGE: "0",
		});
		onTestFinished(() => registry.disposeAll());
		await registry.createRun();
		expect(diagnostics.records()).toContainEqual(
			expect.objectContaining({
				event: "run_skipped",
				reason: "disabled",
				enabled: false,
			}),
		);
	});
});
