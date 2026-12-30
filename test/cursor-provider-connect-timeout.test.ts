import { assert, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isRetryableAssistantError } from "@earendil-works/pi-ai";
import {
	collectEvents,
	collectTextDeltas,
	asMockCursorRun,
	getErrorEvent,
	getEventsOfType,
	makeContext,
	makeModel,
	mockedCreate,
	registerNativeToolDisplayForTest,
	resetCursorProviderTestState,
	mockCreatedAgent,
	type CursorDeltaHandler,
} from "./helpers/cursor-provider-harness.js";
import type { Run, RunResult } from "@cursor/sdk";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { __testUtils as cursorSdkProcessGuardTestUtils } from "../src/cursor-sdk-process-error-guard.js";
import { makeCursorSdkStallCutConnectError } from "./helpers/cursor-sdk-stall-error.js";

function trackUnhandledRejections(): { rejections: unknown[]; restore: () => void } {
	const rejections: unknown[] = [];
	const onUnhandledRejection = (reason: unknown) => {
		rejections.push(reason);
	};
	process.on("unhandledRejection", onUnhandledRejection);
	return {
		rejections,
		restore: () => {
			process.off("unhandledRejection", onUnhandledRejection);
		},
	};
}

function makeConnectTimeoutError(): Error {
	const error = new Error("ConnectError: [unavailable] read ETIMEDOUT");
	error.name = "ConnectError";
	return error;
}

function makeCursorBackendUnavailableConnectError(): Error & {
	rawMessage: string;
	code: number;
	details: Array<{ type: string }>;
} {
	const error = Object.assign(new Error("[unavailable] Error"), {
		name: "ConnectError",
		rawMessage: "Error",
		code: 14,
		details: [{ type: "aiserver.v1.ErrorDetails" }],
	});
	error.stack =
		"ConnectError: [unavailable] Error\n" +
		"    at file:///repo/node_modules/@connectrpc/connect/dist/esm/protocol-connect/error-json.js:53:19";
	return error;
}

function makeGenericConnectNodeNetworkConnectError(): Error & {
	rawMessage: string;
	code: number;
	cause: NodeJS.ErrnoException;
} {
	const cause: NodeJS.ErrnoException = Object.assign(new Error("read ECONNRESET"), {
		code: "ECONNRESET",
		syscall: "read",
	});
	const error = Object.assign(new Error("[aborted] read ECONNRESET"), {
		name: "ConnectError",
		rawMessage: "read ECONNRESET",
		code: 10,
		cause,
	});
	error.stack =
		"ConnectError: [aborted] read ECONNRESET\n" +
		"    at file:///repo/node_modules/@connectrpc/connect/dist/esm/connect-error.js:71:20\n" +
		"    at file:///repo/node_modules/@connectrpc/connect-node/dist/esm/node-error.js:52:29\n" +
		"    at file:///repo/node_modules/@connectrpc/connect-node/dist/esm/node-universal-client.js:293:63";
	return error;
}

describe("streamCursor connect timeout boundary", () => {
	beforeEach(resetCursorProviderTestState);
	afterEach(() => {
		delete process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"];
	});

	it("keeps a transport failure retryable when creating the agent fails before dispatch", async () => {
		mockedCreate.mockRejectedValueOnce(makeConnectTimeoutError());
		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(isRetryableAssistantError(getErrorEvent(events).error)).toBe(true);
	});

	it.each(["direct", "live"] as const)("does not retry a marked SDK stall after partial output (%s)", async (path) => {
		if (path === "live") {
			process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
			await registerNativeToolDisplayForTest([]);
		}
		const send = vi
			.fn<(_message: unknown, options: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_message, { onDelta }) =>
				asMockCursorRun({
					id: "run-partial-stall",
					agentId: "agent-1",
					status: "running",
					wait: async () => {
						onDelta({ update: { type: "thinking-delta", text: "Working." } });
						onDelta({ update: { type: "text-delta", text: "Partial answer." } });
						throw makeCursorSdkStallCutConnectError();
					},
					cancel: vi.fn<() => Promise<void>>(),
				}),
			);
		mockCreatedAgent({ send });

		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const { error } = getErrorEvent(events);
		expect(collectTextDeltas(events)).toBe("Partial answer.");
		expect(getEventsOfType(events, "thinking_end")).toMatchObject([{ contentIndex: 0, content: "Working." }]);
		expect(getEventsOfType(events, "text_end")).toMatchObject([{ contentIndex: 1, content: "Partial answer." }]);
		expect(events.slice(-2).map((event) => event.type)).toEqual(["text_end", "error"]);
		expect(error.errorMessage).toContain("Cursor SDK run interrupted");
		expect(isRetryableAssistantError(error)).toBe(false);
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("does not retry a rejected send with no run handle or output", async () => {
		const send = vi.fn<() => Promise<Run>>().mockRejectedValue(makeConnectTimeoutError());
		mockCreatedAgent({ send });
		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		const { error } = getErrorEvent(events);
		expect(error.errorMessage).toContain("Cursor may already have received the prompt");
		expect(isRetryableAssistantError(error)).toBe(false);
	});

	it("surfaces ConnectError from run.wait on the text-only path without unhandled rejections", async () => {
		const { rejections, restore } = trackUnhandledRejections();
		const connectError = makeConnectTimeoutError();
		const mockSend = vi.fn<() => Promise<Run>>().mockResolvedValue(
			asMockCursorRun({
				id: "run-timeout",
				agentId: "agent-1",
				status: "running",
				wait: vi.fn<() => Promise<RunResult>>().mockRejectedValue(connectError),
				cancel: vi.fn<() => Promise<void>>(),
				supports: () => true,
				unsupportedReason: () => undefined,
			}),
		);
		mockCreatedAgent({ send: mockSend });

		try {
			const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			const error = getErrorEvent(events);
			expect(error.reason).toBe("error");
			expect(error.error.errorMessage).toContain("Cursor SDK run interrupted");
			expect(error.error.errorMessage).toContain("Cursor may already have received the prompt");
			expect(rejections).toEqual([]);
		} finally {
			restore();
		}
	});

	it("surfaces ConnectError from background run.wait on the live-run path without unhandled rejections", async () => {
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		await registerNativeToolDisplayForTest([]);
		const { rejections, restore } = trackUnhandledRejections();
		const connectError = makeConnectTimeoutError();
		const mockSend = vi.fn<() => Promise<Run>>().mockResolvedValue(
			asMockCursorRun({
				id: "run-live-timeout",
				agentId: "agent-1",
				status: "running",
				wait: vi.fn<() => Promise<RunResult>>().mockRejectedValue(connectError),
				cancel: vi.fn<() => Promise<void>>(),
				supports: () => true,
				unsupportedReason: () => undefined,
			}),
		);
		mockCreatedAgent({ send: mockSend });

		try {
			const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			const error = getErrorEvent(events);
			expect(error.reason).toBe("error");
			expect(error.error.errorMessage).toContain("Cursor SDK run interrupted");
			expect(error.error.errorMessage).toContain("Cursor may already have received the prompt");
			expect(rejections).toEqual([]);
			await vi.waitFor(() => {
				expect(cursorSdkProcessGuardTestUtils.activeProviderTurnCount()).toBe(0);
			});
		} finally {
			restore();
		}
	});

	it("propagates an unrelated connect-node ECONNRESET during an actual active Cursor provider turn", async () => {
		const connectError = makeGenericConnectNodeNetworkConnectError();
		let processListenerCalled = false;
		const processListener = () => {
			processListenerCalled = true;
		};
		process.once("uncaughtException", processListener);
		const mockSend = vi.fn<() => Promise<Run>>().mockResolvedValue(
			asMockCursorRun({
				id: "run-network-reset",
				agentId: "agent-1",
				status: "running",
				wait: vi.fn<() => Promise<RunResult>>().mockImplementation(async () => {
					expect(cursorSdkProcessGuardTestUtils.activeProviderTurnCount()).toBeGreaterThan(0);
					const processEvents: NodeJS.EventEmitter = process;
					processEvents.emit("uncaughtException", connectError, "uncaughtException");
					throw connectError;
				}),
				cancel: vi.fn<() => Promise<void>>(),
				supports: () => true,
				unsupportedReason: () => undefined,
			}),
		);
		mockCreatedAgent({ send: mockSend });

		try {
			const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			const errors = getEventsOfType(events, "error");

			expect(errors).toHaveLength(1);
			assert.isDefined(errors[0]);
			expect(errors[0].reason).toBe("error");
			expect(errors[0].error.errorMessage).toContain("Cursor SDK run interrupted");
			expect(errors[0].error.errorMessage).toContain("Cursor may already have received the prompt");
			expect(processListenerCalled).toBe(true);
			expect(cursorSdkProcessGuardTestUtils.activeProviderTurnCount()).toBe(0);
		} finally {
			process.removeListener("uncaughtException", processListener);
		}
	});

	it("suppresses duplicate process-level Cursor backend unavailable ConnectError during an active provider turn", async () => {
		const connectError = makeCursorBackendUnavailableConnectError();
		let processListenerCalled = false;
		const processListener = () => {
			processListenerCalled = true;
		};
		process.once("uncaughtException", processListener);
		const mockSend = vi.fn<() => Promise<Run>>().mockResolvedValue(
			asMockCursorRun({
				id: "run-backend-unavailable",
				agentId: "agent-1",
				status: "running",
				wait: vi.fn<() => Promise<RunResult>>().mockImplementation(async () => {
					const processEvents: NodeJS.EventEmitter = process;
					processEvents.emit("uncaughtException", connectError, "uncaughtException");
					throw connectError;
				}),
				cancel: vi.fn<() => Promise<void>>(),
				supports: () => true,
				unsupportedReason: () => undefined,
			}),
		);
		mockCreatedAgent({ send: mockSend });

		try {
			const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			const errors = getEventsOfType(events, "error");

			expect(errors).toHaveLength(1);
			assert.isDefined(errors[0]);
			expect(errors[0].reason).toBe("error");
			expect(errors[0].error.errorMessage).toContain("Cursor SDK run interrupted");
			expect(errors[0].error.errorMessage).toContain("Cursor may already have received the prompt");
			expect(processListenerCalled).toBe(false);
			expect(cursorSdkProcessGuardTestUtils.activeProviderTurnCount()).toBe(0);
		} finally {
			process.removeListener("uncaughtException", processListener);
		}
	});
});
