import type { Run, SDKAgent } from "@cursor/sdk";
import { required } from "./helpers/required.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	asMockSdkAgent,
	asMockCursorRun,
	collectEvents,
	createPiHarness,
	getErrorEvent,
	makeContext,
	makeModel,
	mockCreatedAgent,
	getCreatedAgentOptions,
	mockedCreate,
	resetCursorProviderTestState,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { registerCursorRuntimeControls } from "../src/cursor-state.js";
import { registerCursorSessionScope } from "../src/cursor-session-scope.js";

function finishedRun() {
	return asMockCursorRun({
		id: "run-1",
		agentId: "agent-1",
		status: "finished" as const,
		wait: vi.fn<Run["wait"]>().mockResolvedValue({ id: "run-1", status: "finished" }),
		cancel: vi.fn<() => Promise<void>>(),
		supports: () => true,
		unsupportedReason: () => undefined,
	});
}

describe("Cursor local force consumption", () => {
	beforeEach(resetCursorProviderTestState);

	it("does not force local sends by default", async () => {
		const mockSend = vi.fn<SDKAgent["send"]>().mockResolvedValue(finishedRun());
		mockCreatedAgent({ send: mockSend });

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(mockSend.mock.calls[0]?.[1]).not.toHaveProperty("local");
	});

	it("consumes environment local force on one actual Agent.send", async () => {
		process.env["PI_CURSOR_LOCAL_FORCE"] = "1";
		const mockSend = vi.fn<SDKAgent["send"]>().mockResolvedValue(finishedRun());
		mockCreatedAgent({ send: mockSend });

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));
		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getCreatedAgentOptions().local).not.toHaveProperty("force");
		expect(mockSend.mock.calls[0]?.[1]).toMatchObject({ local: { force: true } });
		expect(mockSend.mock.calls[0]?.[1]).not.toHaveProperty("idempotencyKey");
		expect(mockSend.mock.calls[1]?.[1]).not.toHaveProperty("local");
	});

	it("resets the owning CLI flag only at send initiation, even if send rejects", async () => {
		const pi = createPiHarness({ flagValues: { "cursor-local-force": true } });
		const resetFlag = vi.fn<(flag: string) => void>();
		registerCursorSessionScope(pi);
		registerCursorRuntimeControls(Object.assign(pi, { resetFlag }));
		await pi.runSessionStart({ model: makeModel("gpt-5.5@1m") });
		mockedCreate.mockRejectedValueOnce(new Error("pre-send create failed"));
		const send = () => collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));
		expect(getErrorEvent(await send()).error.errorMessage).toContain("pre-send create failed");
		expect(resetFlag).not.toHaveBeenCalled();
		const mockSend = vi
			.fn<SDKAgent["send"]>()
			.mockRejectedValueOnce(new Error("send rejected"))
			.mockResolvedValue(finishedRun());
		mockCreatedAgent({ send: mockSend });
		expect(getErrorEvent(await send()).error.errorMessage).toContain("send rejected");
		await send();
		expect(resetFlag).toHaveBeenCalledExactlyOnceWith("cursor-local-force");
		expect(resetFlag.mock.invocationCallOrder[0]).toBeLessThan(required(mockSend.mock.invocationCallOrder[0]));
		expect(mockSend.mock.calls.map((call) => required(call[1]).local)).toEqual([{ force: true }, undefined]);
	});

	it("preserves environment local force after pre-send failure", async () => {
		process.env["PI_CURSOR_LOCAL_FORCE"] = "1";
		mockedCreate.mockRejectedValueOnce(new Error("pre-send create failed"));
		const mockSend = vi.fn<SDKAgent["send"]>().mockResolvedValue(finishedRun());

		const failed = await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));
		mockCreatedAgent({ send: mockSend });
		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));
		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getErrorEvent(failed).error.errorMessage).toContain("pre-send create failed");
		expect(mockSend.mock.calls[0]?.[1]).toMatchObject({ local: { force: true } });
		expect(mockSend.mock.calls[1]?.[1]).not.toHaveProperty("local");
	});

	it("preserves environment local force when aborted after Agent.create but before send", async () => {
		process.env["PI_CURSOR_LOCAL_FORCE"] = "1";
		const abortController = new AbortController();
		const mockSend = vi.fn<SDKAgent["send"]>().mockResolvedValue(finishedRun());
		mockedCreate.mockImplementationOnce(async () => {
			abortController.abort();
			return asMockSdkAgent({ send: mockSend });
		});

		await collectEvents(
			streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key", signal: abortController.signal }),
		);
		mockCreatedAgent({ send: mockSend });
		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(mockSend).toHaveBeenCalledTimes(1);
		expect(mockSend.mock.calls[0]?.[1]).toMatchObject({ local: { force: true } });
	});

	it.each(["environment", "cli"] as const)("keeps %s local force consumed when Agent.send rejects", async (source) => {
		if (source === "environment") {
			process.env["PI_CURSOR_LOCAL_FORCE"] = "1";
		} else {
			const pi = createPiHarness({ flagValues: { "cursor-local-force": true } });
			registerCursorSessionScope(pi);
			registerCursorRuntimeControls(pi);
			await pi.runSessionStart({ model: makeModel("gpt-5.5@1m") });
		}
		const mockSend = vi
			.fn<SDKAgent["send"]>()
			.mockRejectedValueOnce(new Error("forced send rejected"))
			.mockResolvedValue(finishedRun());
		mockCreatedAgent({ send: mockSend });

		const rejected = await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));
		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(getErrorEvent(rejected).error.errorMessage).toContain("forced send rejected");
		expect(mockSend.mock.calls[0]?.[1]).toMatchObject({ local: { force: true } });
		expect(mockSend.mock.calls[1]?.[1]).not.toHaveProperty("local");
	});

	it("consumes CLI and environment local force as independent one-shots", async () => {
		process.env["PI_CURSOR_LOCAL_FORCE"] = "1";
		const pi = createPiHarness({ flagValues: { "cursor-local-force": true } });
		registerCursorSessionScope(pi);
		registerCursorRuntimeControls(pi);
		await pi.runSessionStart({ model: makeModel("gpt-5.5@1m") });
		const mockSend = vi.fn<SDKAgent["send"]>().mockResolvedValue(finishedRun());
		mockCreatedAgent({ send: mockSend });

		for (let turn = 0; turn < 3; turn++) {
			await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));
		}

		expect(mockSend.mock.calls.map((call) => required(call[1]).local)).toEqual([
			{ force: true },
			{ force: true },
			undefined,
		]);
	});

	it("does not rearm consumed CLI force on session_start reload", async () => {
		const pi = createPiHarness({ flagValues: { "cursor-local-force": true } });
		registerCursorSessionScope(pi);
		registerCursorRuntimeControls(pi);
		await pi.runSessionStart({ model: makeModel("gpt-5.5@1m") });
		const mockSend = vi.fn<SDKAgent["send"]>().mockResolvedValue(finishedRun());
		mockCreatedAgent({ send: mockSend });

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));
		await pi.runSessionStart({ model: makeModel("gpt-5.5@1m") }, { reason: "reload" });
		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(mockSend.mock.calls[0]?.[1]).toMatchObject({ local: { force: true } });
		expect(mockSend.mock.calls[1]?.[1]).not.toHaveProperty("local");
	});
});
