import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SDKAgent } from "@cursor/sdk";
import type { Context } from "@earendil-works/pi-ai";
import {
	resetCursorProviderTestState,
	getCreatedAgentOptions,
	makeModel,
	makeContext,
	collectEvents,
	getErrorEvent,
	createPiHarness,
	mockCreatedAgent,
	mockedCreate,
	mockedResume,
	mockedCreateAgentPlatform,
	asMockSdkAgent,
	makeAssistantMessage,
	mockedMessagesList,
	getTextEndEvent,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { createMockProviderSend, getSentProviderUserMessage } from "./helpers/cursor-provider-stream-fixtures.js";
import { registerCursorRuntimeControls } from "../src/cursor-state.js";
import { __testUtils as cursorSessionScopeTestUtils, registerCursorSessionScope } from "../src/cursor-session-scope.js";
import { cursorLiveRuns } from "../src/cursor-provider-live-run-drain.js";
import { CLOUD_LIFECYCLE_ENTRY_TYPE } from "../shared/cursor-cloud-lifecycle-constants.mjs";
import { registerCursorCloudLifecycleLedger } from "../src/cursor-cloud-lifecycle.js";

const cloudAgentId = "bc-00000000-0000-0000-0000-000000000001";

function enableCloud(): void {
	vi.stubEnv("PI_CURSOR_RUNTIME", "cloud");
	vi.stubEnv("PI_CURSOR_CLOUD_ALLOW_LOCAL_STATE", "1");
	vi.stubEnv("PI_CURSOR_CLOUD_ACK", "1");
}

describe("streamCursor Cloud prepare and dispatch", () => {
	beforeEach(resetCursorProviderTestState);
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("rejects native-tools opt-out on Cloud before SDK creation or local acquisition", async () => {
		vi.stubEnv("PI_CURSOR_NATIVE_TOOLS", "0");
		vi.stubEnv("PI_CURSOR_RUNTIME", "cloud");
		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(getErrorEvent(events).error.errorMessage).toContain("PI_CURSOR_NATIVE_TOOLS=0 requires local runtime");
		expect(mockedCreate).not.toHaveBeenCalled();
		expect(mockedResume).not.toHaveBeenCalled();
		expect(mockedCreateAgentPlatform).not.toHaveBeenCalled();
	});

	it.each([
		["cursor-runtime", "remote", 'Invalid --cursor-runtime "remote". Use "local" or "cloud".'],
		["cursor-cloud-context", "reuse", 'Invalid --cursor-cloud-context "reuse". Use "never", "fresh", or "bootstrap".'],
	])("fails before SDK agent calls for invalid --%s", async (flag, value, expectedError) => {
		const mockSend = vi.fn<SDKAgent["send"]>();
		mockCreatedAgent({ send: mockSend });
		const pi = createPiHarness({ flagValues: { [flag]: value } });
		registerCursorSessionScope(pi);
		registerCursorRuntimeControls(pi);
		await pi.runSessionStart({ model: makeModel("gpt-5.5@1m") });

		const events = await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getErrorEvent(events).error.errorMessage).toContain(expectedError);
		expect(mockedCreate).not.toHaveBeenCalled();
		expect(mockedResume).not.toHaveBeenCalled();
		expect(mockSend).not.toHaveBeenCalled();
	});

	it.each([
		["PI_CURSOR_RUNTIME", "remote", 'Invalid PI_CURSOR_RUNTIME "remote". Use "local" or "cloud".'],
		[
			"PI_CURSOR_CLOUD_CONTEXT",
			"reuse",
			'Invalid PI_CURSOR_CLOUD_CONTEXT "reuse". Use "never", "fresh", or "bootstrap".',
		],
	])("fails before SDK agent calls for invalid %s", async (envName, value, expectedError) => {
		const mockSend = vi.fn<SDKAgent["send"]>();
		mockCreatedAgent({ send: mockSend });
		vi.stubEnv(envName, value);

		const events = await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getErrorEvent(events).error.errorMessage).toContain(expectedError);
		expect(mockedCreate).not.toHaveBeenCalled();
		expect(mockedResume).not.toHaveBeenCalled();
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("fails closed with cloud preflight remediation before cloud agent creation", async () => {
		vi.stubEnv("PI_CURSOR_RUNTIME", "cloud");
		vi.stubEnv("PI_CURSOR_LOCAL_FORCE", "1");

		const events = await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getErrorEvent(events).error.errorMessage).toContain("Cursor cloud runtime is not ready to start");
		expect(getErrorEvent(events).error.errorMessage).toContain("--cursor-cloud-ack");
		expect(getErrorEvent(events).error.errorMessage).not.toContain("--cursor-cloud-repo");
		expect(mockedCreate).not.toHaveBeenCalled();
	});

	it("starts explicit cloud runs without local tools or prior context by default", async () => {
		enableCloud();
		vi.stubEnv("PI_CURSOR_LOCAL_FORCE", "1");
		const mockSend = createMockProviderSend({
			agentId: cloudAgentId,
			result: "cloud done",
		});
		mockCreatedAgent({ agentId: cloudAgentId, send: mockSend });
		const context: Context = {
			systemPrompt: "Keep this Pi project instruction.",
			messages: [
				{ role: "user", content: "old local context", timestamp: 1 },
				makeAssistantMessage("old assistant context"),
				{ role: "user", content: "fresh cloud request", timestamp: 3 },
			],
		};

		const events = await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), context, { apiKey: "test-key" }));

		expect(getTextEndEvent(events).content).toBe("cloud done");
		expect(getCreatedAgentOptions()).toMatchObject({
			apiKey: "test-key",
			cloud: {},
			mode: "agent",
		});
		expect(getCreatedAgentOptions()).not.toHaveProperty("local");
		expect(getCreatedAgentOptions()).not.toHaveProperty("mcpServers");
		expect(mockSend.mock.calls[0]?.[1]).toMatchObject({ mode: "agent" });
		expect(mockSend.mock.calls[0]?.[1]).not.toHaveProperty("local");
		expect(mockSend.mock.calls[0]?.[1]).not.toHaveProperty("cloud");
		expect(mockSend.mock.calls[0]?.[1]).not.toHaveProperty("mcpServers");
		expect(mockedMessagesList).not.toHaveBeenCalled();
		const sentMessage = getSentProviderUserMessage(mockSend);
		expect(sentMessage.text).toContain("Keep this Pi project instruction.");
		expect(sentMessage.text).toContain("fresh cloud request");
		expect(sentMessage.text).not.toContain("old local context");
		expect(sentMessage.text).not.toContain("old assistant context");
	});

	it("passes explicit Cursor-managed cloud environment selection into Agent.create", async () => {
		enableCloud();
		vi.stubEnv("PI_CURSOR_CLOUD_ENV_TYPE", "machine");
		vi.stubEnv("PI_CURSOR_CLOUD_ENV_NAME", "large-runner");
		vi.stubEnv("PI_CURSOR_CLOUD_AUTO_CREATE_PR", "1");
		vi.stubEnv("PI_CURSOR_CLOUD_SKIP_REVIEWER_REQUEST", "1");
		mockCreatedAgent({
			agentId: cloudAgentId,
			send: createMockProviderSend({ agentId: cloudAgentId }),
		});

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getCreatedAgentOptions()).toMatchObject({
			cloud: {
				env: { type: "machine", name: "large-runner" },
				autoCreatePR: true,
				skipReviewerRequest: true,
			},
		});
	});

	it("passes CLI cloud environment selection into Agent.create", async () => {
		const pi = createPiHarness({
			flagValues: {
				"cursor-runtime": "cloud",
				"cursor-cloud-allow-local-state": true,
				"cursor-cloud-ack": true,
				"cursor-cloud-env-type": "pool",
				"cursor-cloud-env-name": "gpu-pool",
				"cursor-cloud-auto-create-pr": true,
				"cursor-cloud-skip-reviewer-request": true,
			},
		});
		registerCursorSessionScope(pi);
		registerCursorRuntimeControls(pi);
		await pi.runSessionStart({ model: makeModel("gpt-5.5@1m") });
		mockCreatedAgent({
			agentId: cloudAgentId,
			send: createMockProviderSend({ agentId: cloudAgentId }),
		});

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getCreatedAgentOptions()).toMatchObject({
			cloud: {
				env: { type: "pool", name: "gpu-pool" },
				autoCreatePR: true,
				skipReviewerRequest: true,
			},
		});
	});

	it("names cloud agents from the normalized current pi session", async () => {
		enableCloud();
		cursorSessionScopeTestUtils.set(
			process.cwd(),
			"/tmp/session-cloud-name.jsonl",
			"test-session",
			true,
			"  Cloud\tstatus\u001b slice\0  ",
		);
		mockCreatedAgent({
			agentId: cloudAgentId,
			send: createMockProviderSend({ agentId: cloudAgentId }),
		});

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getCreatedAgentOptions()).toMatchObject({ name: "Cloud status slice" });
	});

	it("does not drain a pending local live run before cloud preflight", async () => {
		enableCloud();
		const liveRun = cursorLiveRuns.start({
			id: "cursor-replay-cloud-boundary",
			agent: asMockSdkAgent({ agentId: "local-agent", send: vi.fn<SDKAgent["send"]>() }),
			promptInputTokens: 0,
		});
		cursorLiveRuns.settle(liveRun, { kind: "finished", finalText: "local live result" });

		try {
			const events = await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

			expect(getErrorEvent(events).error.errorMessage).toContain("local Cursor live run is pending");
			expect(liveRun.resources.kind).toBe("open");
			expect(mockedCreate).not.toHaveBeenCalled();
		} finally {
			await cursorLiveRuns.release(liveRun);
		}
	});

	it("disposes a cloud agent if the turn aborts after Agent.create but before send", async () => {
		enableCloud();
		const abortController = new AbortController();
		const lifecyclePi = createPiHarness();
		registerCursorCloudLifecycleLedger(lifecyclePi);
		const mockDispose = vi.fn<SDKAgent[typeof Symbol.asyncDispose]>().mockResolvedValue(undefined);
		const mockSend = vi.fn<SDKAgent["send"]>();
		mockedCreate.mockImplementation(async () => {
			abortController.abort();
			return asMockSdkAgent({
				agentId: cloudAgentId,
				send: mockSend,
				[Symbol.asyncDispose]: mockDispose,
			});
		});

		await collectEvents(
			streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key", signal: abortController.signal }),
		);

		expect(mockSend).not.toHaveBeenCalled();
		expect(lifecyclePi.appendEntry).toHaveBeenCalledWith(
			CLOUD_LIFECYCLE_ENTRY_TYPE,
			expect.objectContaining({
				action: "record",
				agentId: cloudAgentId,
			}),
		);
		expect(mockDispose).toHaveBeenCalledTimes(1);
	});
});
