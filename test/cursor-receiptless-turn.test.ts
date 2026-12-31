import type { SDKAgent } from "@cursor/sdk";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { expect, it, vi } from "vitest";
import { resolveCursorSdkConfig } from "../src/cursor-config.js";
import type * as LiveRunDrainModule from "../src/cursor-provider-live-run-drain.js";
import { prepareCursorProviderTurn } from "../src/cursor-provider-turn-prepare.js";
import type { CursorProviderTurnRunnerParams } from "../src/cursor-provider-turn-types.js";
import { streamCursor } from "../src/cursor-provider.js";
import {
	asMockCursorRun,
	collectEvents,
	getDoneEvent,
	makeAssistantMessage,
	makeContext,
	makeModel,
	mockCreatedAgent,
	mockedCreate,
	resetCursorProviderTestState,
} from "./helpers/cursor-provider-harness.js";
import { captureProviderTestOwnership } from "./helpers/cursor-provider-ownership.js";

vi.mock("../src/cursor-provider-live-run-drain.js", async (importOriginal) => ({
	...(await importOriginal<typeof LiveRunDrainModule>()),
	async drainExistingCursorLiveRunBeforeSend() {
		throw new Error("A side call must not drain a conversation run");
	},
}));

function turnParams(request: CursorProviderTurnRunnerParams["request"]): CursorProviderTurnRunnerParams {
	const model = makeModel();
	const context = makeContext();
	return {
		...captureProviderTestOwnership(model, context),
		model,
		context,
		stream: createAssistantMessageEventStream(),
		partial: makeAssistantMessage(""),
		options: { apiKey: "test-key" },
		sdkEventDebugRef: {},
		request,
	};
}

it.each([
	{ request: { purpose: "normal", receiptless: true }, reason: /only served on the local runtime/ },
	{ request: { purpose: "compaction" }, reason: /requires first-use acknowledgement/ },
] as const)("applies the Cloud receipt boundary to $request.purpose calls", async ({ request, reason }) => {
	const params = turnParams(request);
	await expect(
		prepareCursorProviderTurn({
			nativeToolsEnabled: true,
			params,
			cwd: params.scope.cwd,
			resolvedApiKey: "test-key",
			sdkEventDebug: undefined,
			throwIfAborted() {},
			resolvedConfig: resolveCursorSdkConfig({
				env: {},
				user: {},
				builtIn: { runtime: "cloud", cloud: { allowLocalState: true, acknowledged: false } },
			}),
		}),
	).rejects.toThrow(reason);
});

it("finishes a local side call without draining, tools, or MCP servers", async () => {
	await resetCursorProviderTestState();
	vi.stubEnv("PI_CURSOR_RUNTIME", "local");
	mockCreatedAgent({
		send: vi.fn<SDKAgent["send"]>().mockResolvedValue(
			asMockCursorRun({
				id: "run-1",
				agentId: "agent-1",
				status: "finished",
				wait: async () => ({ id: "run-1", status: "finished", result: "Side call completed" }),
			}),
		),
	});
	try {
		const params = turnParams({ purpose: "normal", receiptless: true });
		const result = await collectEvents(streamCursor(params.model, params.context, params.options, params));
		expect(getDoneEvent(result).message.content).toEqual([{ type: "text", text: "Side call completed" }]);
		expect(mockedCreate.mock.calls[0]?.[0]).toMatchObject({ tools: [] });
		expect(mockedCreate.mock.calls[0]?.[0]?.mcpServers).toBeUndefined();
	} finally {
		vi.unstubAllEnvs();
	}
});
