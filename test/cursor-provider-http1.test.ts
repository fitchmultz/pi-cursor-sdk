// Install the external SDK transport mock before the static provider dependency graph evaluates.
import {
	asMockCursorRun,
	collectEvents,
	makeContext,
	makeModel,
	mockCreatedAgent,
	mockedConfigureCursor,
	mockedCreate,
	resetCursorProviderTestState,
} from "./helpers/cursor-provider-harness.js";
import type { Run, RunResult } from "@cursor/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CURSOR_HTTP1_ENV } from "../src/cursor-config.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";

function mockSuccessfulAgent(agentId = "agent-1") {
	mockCreatedAgent({
		agentId,
		send: vi.fn<() => Promise<Run>>().mockResolvedValue(
			asMockCursorRun({
				id: "run-1",
				agentId,
				status: "finished",
				wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({ id: "run-1", status: "finished" }),
			}),
		),
	});
}

describe("Cursor provider HTTP/1.1 transport", () => {
	beforeEach(resetCursorProviderTestState);
	afterEach(() => vi.unstubAllEnvs());

	it.each([
		["true", true],
		["false", false],
	] as const)("configures explicit PI_CURSOR_HTTP_1_1=%s before creating a local agent", async (raw, value) => {
		vi.stubEnv(CURSOR_HTTP1_ENV, raw);
		mockSuccessfulAgent();

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(mockedConfigureCursor).toHaveBeenCalledWith({ local: { useHttp1ForAgent: value } });
		expect(mockedConfigureCursor).toHaveBeenCalledBefore(mockedCreate);
	});

	it("leaves the default local SDK path unconfigured", async () => {
		mockSuccessfulAgent();

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(mockedConfigureCursor).not.toHaveBeenCalled();
	});

	it("does not configure the local transport for cloud agents", async () => {
		vi.stubEnv("PI_CURSOR_RUNTIME", "cloud");
		vi.stubEnv("PI_CURSOR_CLOUD_ALLOW_LOCAL_STATE", "1");
		vi.stubEnv("PI_CURSOR_CLOUD_ACK", "1");
		vi.stubEnv(CURSOR_HTTP1_ENV, "true");
		const cloudAgentId = "bc-00000000-0000-0000-0000-000000000001";
		mockSuccessfulAgent(cloudAgentId);

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(mockedConfigureCursor).not.toHaveBeenCalled();
		expect(mockedCreate).toHaveBeenCalledWith(expect.objectContaining({ cloud: {} }));
	});
});
