import type { Run, SDKAgent } from "@cursor/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerCursorSessionScope } from "../src/cursor-session-scope.js";
import { registerCursorRuntimeControls } from "../src/cursor-state.js";
import {
	asMockCursorRun,
	asMockSdkAgent,
	collectEvents,
	createPiHarness,
	getCreatedAgentOptions,
	getErrorEvent,
	makeContext,
	makeModel,
	mockCreatedAgent,
	mockedCreate,
	resetCursorProviderTestState,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { required } from "./helpers/required.js";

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

function sendOnce(signal?: AbortSignal) {
	return collectEvents(
		streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key", ...(signal ? { signal } : {}) }),
	);
}

async function startWithCliForce(extra?: Record<string, unknown>) {
	const pi = createPiHarness({ flagValues: { "cursor-local-force": true } });
	registerCursorSessionScope(pi);
	registerCursorRuntimeControls(extra ? Object.assign(pi, extra) : pi);
	await pi.runSessionStart({ model: makeModel("gpt-5.5@1m") });
	return pi;
}

describe("Cursor local force consumption", () => {
	beforeEach(resetCursorProviderTestState);

	it("does not force local sends by default", async () => {
		const mockSend = vi.fn<SDKAgent["send"]>().mockResolvedValue(finishedRun());
		mockCreatedAgent({ send: mockSend });

		await sendOnce();

		expect(mockSend.mock.calls[0]?.[1]).not.toHaveProperty("local");
	});

	it("consumes environment local force on one actual Agent.send", async () => {
		process.env["PI_CURSOR_LOCAL_FORCE"] = "1";
		const mockSend = vi.fn<SDKAgent["send"]>().mockResolvedValue(finishedRun());
		mockCreatedAgent({ send: mockSend });

		await sendOnce();
		await sendOnce();

		expect(getCreatedAgentOptions().local).not.toHaveProperty("force");
		expect(mockSend.mock.calls[0]?.[1]).toMatchObject({ local: { force: true } });
		expect(mockSend.mock.calls[0]?.[1]).not.toHaveProperty("idempotencyKey");
		expect(mockSend.mock.calls[1]?.[1]).not.toHaveProperty("local");
	});

	it("resets the owning CLI flag only at send initiation, even if send rejects", async () => {
		const resetFlag = vi.fn<(flag: string) => void>();
		await startWithCliForce({ resetFlag });
		mockedCreate.mockRejectedValueOnce(new Error("pre-send create failed"));

		expect(getErrorEvent(await sendOnce()).error.errorMessage).toContain("pre-send create failed");
		expect(resetFlag).not.toHaveBeenCalled();

		const mockSend = vi
			.fn<SDKAgent["send"]>()
			.mockRejectedValueOnce(new Error("send rejected"))
			.mockResolvedValue(finishedRun());
		mockCreatedAgent({ send: mockSend });

		expect(getErrorEvent(await sendOnce()).error.errorMessage).toContain("send rejected");
		await sendOnce();

		expect(resetFlag).toHaveBeenCalledExactlyOnceWith("cursor-local-force");
		expect(resetFlag.mock.invocationCallOrder[0]).toBeLessThan(required(mockSend.mock.invocationCallOrder[0]));
		expect(mockSend.mock.calls.map((call) => required(call[1]).local)).toEqual([{ force: true }, undefined]);
	});

	it("preserves environment local force across pre-send failures and consumes it even when send rejects", async () => {
		process.env["PI_CURSOR_LOCAL_FORCE"] = "1";
		mockedCreate.mockRejectedValueOnce(new Error("pre-send create failed"));
		const mockSend = vi
			.fn<SDKAgent["send"]>()
			.mockRejectedValueOnce(new Error("forced send rejected"))
			.mockResolvedValue(finishedRun());

		expect(getErrorEvent(await sendOnce()).error.errorMessage).toContain("pre-send create failed");

		mockCreatedAgent({ send: mockSend });
		expect(getErrorEvent(await sendOnce()).error.errorMessage).toContain("forced send rejected");
		await sendOnce();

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

		await sendOnce(abortController.signal);
		mockCreatedAgent({ send: mockSend });
		await sendOnce();

		expect(mockSend).toHaveBeenCalledTimes(1);
		expect(mockSend.mock.calls[0]?.[1]).toMatchObject({ local: { force: true } });
	});

	it("consumes CLI and environment local force as independent one-shots", async () => {
		process.env["PI_CURSOR_LOCAL_FORCE"] = "1";
		await startWithCliForce();
		const mockSend = vi.fn<SDKAgent["send"]>().mockResolvedValue(finishedRun());
		mockCreatedAgent({ send: mockSend });

		for (let turn = 0; turn < 3; turn++) {
			await sendOnce();
		}

		expect(mockSend.mock.calls.map((call) => required(call[1]).local)).toEqual([
			{ force: true },
			{ force: true },
			undefined,
		]);
	});

	it("does not rearm consumed CLI force on session_start reload", async () => {
		const pi = await startWithCliForce();
		const mockSend = vi.fn<SDKAgent["send"]>().mockResolvedValue(finishedRun());
		mockCreatedAgent({ send: mockSend });

		await sendOnce();
		await pi.runSessionStart({ model: makeModel("gpt-5.5@1m") }, { reason: "reload" });
		await sendOnce();

		expect(mockSend.mock.calls[0]?.[1]).toMatchObject({ local: { force: true } });
		expect(mockSend.mock.calls[1]?.[1]).not.toHaveProperty("local");
	});
});
