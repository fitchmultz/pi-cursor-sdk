import { assert, describe, it, expect, vi } from "vitest";
import type { Run, RunResult, SDKAgent } from "@cursor/sdk";
import { Type } from "typebox";
import {
	mockedCreate,
	makeModel,
	makeContext,
	collectEvents,
	collectTextDeltas,
	collectThinkingDeltas,
	getDoneEvent,
	getTextEndEvent,
	isToolCallBlock,
	getCreatedAgentOptions,
	registerBridgeForProviderTest,
	connectMcpClient,
	createBuiltinToolInfo,
	type CursorDeltaHandler,
	mockCreatedAgent,
	asMockCursorRun,
	getPiToolsMcpUrlFromAgentCreateOptions,
	emitCompletedSdkToolCall,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import {
	installReplayTestState,
	mockReplayRun,
	registerReplayTools,
	replayToolTurn,
} from "./helpers/cursor-provider-replay-fixtures.js";
import { estimateCursorPromptMessageTokens } from "../src/context.js";
import type { AssistantMessageEvent } from "@earendil-works/pi-ai";

describe("streamCursor native replay post-tool text", () => {
	installReplayTestState();

	const read = { callId: "read-1", name: "read", args: { path: "README.md" }, value: { content: "README" } };

	it.each([
		{
			phase: "before Pi drains the tool turn",
			queued: true,
			progress: "Final ",
			final: "Final answer.",
			expected: "Final answer.",
		},
		{
			phase: "after Pi drains the tool turn, with a word prefix",
			queued: false,
			progress: "Disconnect",
			final: "Disconnecting safely.",
			expected: "Disconnecting safely.",
		},
		{
			phase: "after Pi drains the tool turn, with distinct text",
			queued: false,
			progress: "Compiling after replay.\n",
			final: "Final answer.",
			expected: "Compiling after replay.\nFinal answer.",
		},
	])("streams thinking and reconciles final text $phase", async ({ queued, progress, final, expected }) => {
		const tools = await registerReplayTools();
		const emitProgress = (emit: (update: unknown) => void) => {
			emit({ type: "thinking-delta", text: "Post-tool thought." });
			emit({ type: "thinking-completed" });
			emit({ type: "text-delta", text: progress });
		};
		const run = mockReplayRun((emit) => {
			emitCompletedSdkToolCall(emit, read);
			if (queued) {
				emitProgress((update) => emit({ update }));
			}
		});
		const context = makeContext();
		const first = getDoneEvent(await collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" })));
		expect(first.message.content.map(({ type }) => type)).toEqual(["toolCall"]);
		await replayToolTurn(context, first.message, tools);

		const stream = streamCursor(makeModel(), context, { apiKey: "test-key" });
		if (!queued) {
			emitProgress(run.emit);
		}
		const events: AssistantMessageEvent[] = [];
		for await (const event of stream) {
			events.push(event);
			if (event.type === "text_delta" && event.delta === progress) {
				run.finish(final);
			}
		}
		const done = getDoneEvent(events);
		expect(done.reason).toBe("stop");
		expect(collectThinkingDeltas(events)).toBe("Post-tool thought.");
		expect(collectTextDeltas(events)).toBe(expected);
		expect(getTextEndEvent(events).contentIndex).toBe(1);
		expect(done.message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")).toBe(expected);
	});

	it.each(["already displayed", "new"] as const)(
		"preserves only %s result text after multiple tool turns",
		async (kind) => {
			const tools = await registerReplayTools();
			const run = mockReplayRun((emit) => emitCompletedSdkToolCall(emit, read));
			const context = makeContext();
			const first = getDoneEvent(await collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" })));
			const firstTool = await replayToolTurn(context, first.message, tools);
			const progress = "Gathering context.\n";
			const second = collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" }));
			run.emit({ type: "text-delta", text: progress });
			emitCompletedSdkToolCall((event) => run.emit(event.update), {
				callId: "read-2",
				name: "read",
				args: { path: "src/index.ts" },
				value: { content: "index" },
			});
			const secondEvents = await second;
			const secondDone = getDoneEvent(secondEvents);
			expect(secondDone.reason).toBe("toolUse");
			expect(collectTextDeltas(secondEvents)).toBe(progress);
			const secondTool = await replayToolTurn(context, secondDone.message, tools);

			const last = collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" }));
			const expected = kind === "new" ? "Final answer." : "";
			if (expected !== "") {
				run.emit({ type: "text-delta", text: expected });
			}
			run.finish(expected === "" ? progress : expected);
			const events = await last;
			const done = getDoneEvent(events);
			expect(collectTextDeltas(events)).toBe(expected);
			expect(done.message.content).toEqual(expected !== "" ? [{ type: "text", text: expected }] : []);
			expect(secondDone.message.usage.input).toBeGreaterThanOrEqual(
				estimateCursorPromptMessageTokens(firstTool.message),
			);
			expect(done.message.usage.input).toBeGreaterThanOrEqual(estimateCursorPromptMessageTokens(secondTool.message));
			expect(done.message.usage.input).not.toBe(
				estimateCursorPromptMessageTokens(firstTool.message) + estimateCursorPromptMessageTokens(secondTool.message),
			);
		},
	);

	it("does not trim final text when pre-tool text is only a word prefix", async () => {
		// The real loopback MCP client owns transport timers; only replay-only cases use the clock.
		vi.useRealTimers();
		vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "1");
		registerBridgeForProviderTest({
			active: ["read"],
			tools: [createBuiltinToolInfo("read", Type.Object({ path: Type.String() }), "Read files")],
		});

		let onDelta: CursorDeltaHandler | undefined;
		let resolveRun: (result: { id: string; status: "finished"; result: string }) => void = () => {};
		const runWait = vi.fn<() => Promise<RunResult>>(
			() =>
				new Promise<RunResult>((resolve) => {
					resolveRun = resolve;
				}),
		);
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => {
				onDelta = opts.onDelta;
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "running",
					wait: runWait,
					cancel: vi.fn<Run["cancel"]>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<SDKAgent[typeof Symbol.asyncDispose]>().mockResolvedValue(undefined),
		});

		const firstEventsPromise = collectEvents(
			streamCursor(makeModel("composer-2"), makeContext(), { apiKey: "test-key" }),
		);
		await vi.waitFor(() => expect(mockSend).toHaveBeenCalled());
		const createOptions = getCreatedAgentOptions();
		const { client, transport } = await connectMcpClient(getPiToolsMcpUrlFromAgentCreateOptions(createOptions));
		try {
			onDelta?.({ update: { type: "text-delta", text: "Disconnect" } });
			const readCallPromise = client.callTool({ name: "pi__read", arguments: { path: "README.md" } });
			const firstEvents = await firstEventsPromise;
			const firstText = collectTextDeltas(firstEvents);
			const firstDone = getDoneEvent(firstEvents);
			const toolCall = firstDone.message.content.find(isToolCallBlock);

			expect(firstText).toBe("Disconnect");
			assert.isDefined(toolCall);
			expect(toolCall.name).toBe("read");

			const replayContext = makeContext();
			replayContext.messages = [
				...replayContext.messages,
				firstDone.message,
				{
					role: "toolResult",
					toolCallId: toolCall.id,
					toolName: "read",
					content: [{ type: "text", text: "file contents" }],
					isError: false,
					timestamp: 2,
				},
			];

			const finalEventsPromise = collectEvents(
				streamCursor(makeModel("composer-2"), replayContext, { apiKey: "test-key" }),
			);
			await expect(readCallPromise).resolves.toMatchObject({ content: [{ type: "text", text: "file contents" }] });
			resolveRun({ id: "run-1", status: "finished", result: "Disconnecting the CDP session per your choice." });
			const finalEvents = await finalEventsPromise;
			const finalText = collectTextDeltas(finalEvents);
			const finalDone = getDoneEvent(finalEvents);

			expect(mockedCreate).toHaveBeenCalledTimes(1);
			expect(runWait).toHaveBeenCalledTimes(1);
			expect(finalText).toBe("Disconnecting the CDP session per your choice.");
			expect(finalDone.message.content).toEqual([
				{ type: "text", text: "Disconnecting the CDP session per your choice." },
			]);
		} finally {
			await client.close().catch(() => undefined);
			await transport.close().catch(() => undefined);
		}
	});
});
