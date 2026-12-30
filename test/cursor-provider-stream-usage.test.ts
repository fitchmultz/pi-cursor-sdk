import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Run, RunResult } from "@cursor/sdk";
import {
	resetCursorProviderTestState,
	makeModel,
	makeContext,
	collectEvents,
	getDoneEvent,
	getErrorEvent,
	type CursorDeltaHandler,
	mockCreatedAgent,
	asMockCursorRun,
	createPiHarness,
} from "./helpers/cursor-provider-harness.js";
import { captureProviderTestOwnership, streamCursor } from "./helpers/cursor-provider-ownership.js";
import { registerCursorNativeToolDisplayState } from "../src/cursor-native-tool-display-state.js";
import { streamCursor as streamOwnedCursor } from "../src/cursor-provider.js";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createExtensionTestContext } from "./helpers/pi-harness.js";
import { captureCursorUsageRecorder, readCursorUsageView } from "../src/cursor-usage-ledger.js";
import { __testUtils as scopeTestUtils } from "../src/cursor-session-scope.js";
import { writeRawTestEvidence } from "./helpers/raw-test-evidence.mjs";

function readRecordField(value: unknown, key: string): unknown {
	return typeof value === "object" && value !== null && key in value ? Reflect.get(value, key) : undefined;
}

/** Durable public SessionManager origin with the real usage ledger and its warning surface. */
function createDurableUsageSession(root: string) {
	const manager = SessionManager.create(root, join(root, "sessions"));
	manager.appendMessage({ role: "user", content: "Hello", timestamp: 1 });
	scopeTestUtils.set(root, manager.getSessionFile());
	const model = makeModel(),
		context = makeContext(),
		pi = createPiHarness(),
		notify = vi.fn<(message: string, level?: "info" | "warning" | "error") => void>();
	registerCursorNativeToolDisplayState(pi);
	const ownership = captureProviderTestOwnership(model, context, undefined, pi);
	pi.appendEntry.mockImplementation((type, data) => {
		manager.appendCustomEntry(type, data);
	});
	const base = createExtensionTestContext({ cwd: root });
	const ctx = { ...base, sessionManager: manager, ui: { ...base.ui, notify } };
	ownership.usageRecorder = captureCursorUsageRecorder(pi, ctx);
	return {
		manager,
		model,
		pi,
		ctx,
		notify,
		journal: () => {
			const file = readdirSync(join(root, "sessions")).find((name) => name.endsWith(".journal"));
			if (file === undefined) {
				throw new Error("Expected usage journal file");
			}
			return join(root, "sessions", file);
		},
		stream: () => streamOwnedCursor(model, context, { apiKey: "test-key" }, ownership),
	};
}

describe("streamCursor usage accounting", () => {
	beforeEach(resetCursorProviderTestState);

	it("blocks SDK send when the captured usage claim cannot be appended", async () => {
		const send = vi.fn<() => Promise<Run>>();
		const dispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		mockCreatedAgent({ send, [Symbol.asyncDispose]: dispose });
		const model = makeModel();
		const context = makeContext();
		const pi = createPiHarness();
		registerCursorNativeToolDisplayState(pi);
		const ownership = captureProviderTestOwnership(model, context, undefined, pi);
		pi.appendEntry.mockImplementation(() => {
			throw new Error("claim write failed");
		});
		const events = await collectEvents(streamOwnedCursor(model, context, { apiKey: "test-key" }, ownership));
		expect(getErrorEvent(events).error.errorMessage).toContain("claim write failed");
		expect(send).not.toHaveBeenCalled();
		expect(dispose).toHaveBeenCalledOnce();
	});

	it.each(["finished", "error", "cancelled"] as const)(
		"records the actual %s terminal on the captured origin",
		async (status) => {
			const model = makeModel();
			const context = makeContext();
			const pi = createPiHarness();
			registerCursorNativeToolDisplayState(pi);
			const ownership = captureProviderTestOwnership(model, context, undefined, pi);
			mockCreatedAgent({
				send: vi.fn<() => Promise<Run>>(async () => {
					expect(pi.appendEntry).toHaveBeenCalledWith("pi-cursor-sdk:usage-origin-v1", expect.any(Object));
					return asMockCursorRun({
						id: "run-accounted",
						agentId: "agent-1",
						status,
						wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({ id: "run-accounted", status, result: "done" }),
					});
				}),
			});
			await collectEvents(streamOwnedCursor(model, context, { apiKey: "test-key" }, ownership));
			let expectedStatus: "success" | "abort" | "error" = "error";
			if (status === "finished") {
				expectedStatus = "success";
			} else if (status === "cancelled") {
				expectedStatus = "abort";
			}
			const terminalCalls = pi.appendEntry.mock.calls.filter(
				([type, data]) => type === "pi-cursor-sdk:usage-v1" && readRecordField(data, "kind") === "terminal",
			);
			expect(terminalCalls).toHaveLength(1);
			const terminalData = terminalCalls[0]?.[1];
			expect(readRecordField(terminalData, "status")).toBe(expectedStatus);
			const origin = readRecordField(terminalData, "origin");
			expect(typeof origin === "object" && origin !== null && "sessionFile" in origin).toBe(true);
			expect(readRecordField(origin, "sessionFile")).toBeUndefined();
		},
	);

	it.each([
		{ boundary: "abort during the origin claim", sends: 0, cancelled: false, terminal: "abort", reason: "aborted" },
		{ boundary: "Agent.send rejection", sends: 1, cancelled: false, terminal: "error", reason: "error" },
		{
			boundary: "abort while recording the returned run",
			sends: 1,
			cancelled: true,
			terminal: "abort",
			reason: "aborted",
		},
	] as const)(
		"records one $terminal terminal and abandons the agent after $boundary",
		async ({ boundary, sends, cancelled, terminal, reason }) => {
			const controller = new AbortController();
			const model = makeModel();
			const context = makeContext();
			const pi = createPiHarness();
			registerCursorNativeToolDisplayState(pi);
			// Installed before capture so the harness still mirrors every entry into its SessionManager.
			pi.appendEntry.mockImplementation((type, data) => {
				const kind = readRecordField(data, "kind");
				if (boundary === "abort during the origin claim" && type === "pi-cursor-sdk:usage-origin-v1") {
					controller.abort();
				}
				if (
					boundary === "abort while recording the returned run" &&
					type === "pi-cursor-sdk:usage-v1" &&
					kind === "run"
				) {
					controller.abort();
				}
			});
			const ownership = captureProviderTestOwnership(model, context, undefined, pi);
			// SDK send() takes no signal; a local run's wait() settles cancelled after cancel().
			const completion = Promise.withResolvers<RunResult>();
			const cancel = vi.fn<() => Promise<void>>(async () => {
				completion.resolve({ id: "run-accounted", status: "cancelled" });
			});
			const send =
				boundary === "Agent.send rejection"
					? vi.fn<() => Promise<Run>>().mockRejectedValue(new Error("send failed"))
					: vi.fn<() => Promise<Run>>().mockResolvedValue(
							asMockCursorRun({
								id: "run-accounted",
								agentId: "agent-1",
								status: "running",
								wait: () => completion.promise,
								cancel,
							}),
						);
			const dispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
			mockCreatedAgent({ send, [Symbol.asyncDispose]: dispose });

			const events = await collectEvents(
				streamOwnedCursor(model, context, { apiKey: "test-key", signal: controller.signal }, ownership),
			);

			expect(getErrorEvent(events).reason).toBe(reason);
			expect(send).toHaveBeenCalledTimes(sends);
			expect(cancel.mock.calls.length > 0).toBe(cancelled);
			const terminals = pi.appendEntry.mock.calls.flatMap(([type, data]) => {
				return type === "pi-cursor-sdk:usage-v1" && readRecordField(data, "kind") === "terminal"
					? [readRecordField(data, "status")]
					: [];
			});
			expect(terminals).toEqual([terminal]);
			expect(dispose).toHaveBeenCalledOnce();
		},
	);

	it("ignores returned RunResult usage for occupancy but persists its terminal-only facts", async () => {
		const root = mkdtempSync(join(tmpdir(), "cursor-terminal-usage-"));
		try {
			const { manager, model, pi, ctx, journal, stream } = createDurableUsageSession(root);
			const usage = {
				inputTokens: 1_405_237,
				outputTokens: 9_680,
				cacheReadTokens: 1_297_860,
				cacheWriteTokens: 107_320,
				totalTokens: 2_820_097,
				reasoningTokens: 3_641,
			};
			const handleUsage = {
				inputTokens: 40,
				outputTokens: 2,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				totalTokens: 42,
			};
			mockCreatedAgent({
				send: vi.fn<() => Promise<Run>>().mockResolvedValue(
					asMockCursorRun({
						id: "run-1",
						agentId: "agent-1",
						status: "finished",
						usage: handleUsage,
						wait: vi
							.fn<() => Promise<RunResult>>()
							.mockResolvedValue({ id: "run-1", status: "finished", result: "done", usage }),
					}),
				),
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			});
			const done = getDoneEvent(await collectEvents(stream()));
			expect(done.message.usage.cacheRead).toBe(0);
			expect(done.message.usage.cacheWrite).toBe(0);
			expect(done.message.usage.input).toBeLessThan(model.contextWindow);
			expect(done.message.usage.totalTokens).toBeLessThan(model.contextWindow);
			const sessionFile = manager.getSessionFile();
			if (sessionFile === undefined) {
				throw new Error("Expected persisted session file");
			}
			const reopened = SessionManager.open(sessionFile);
			const view = readCursorUsageView(pi, { ...ctx, sessionManager: reopened });
			const start = view.records.find((record) => record.kind === "start");
			if (!start) {
				throw new Error("Expected start usage record");
			}
			const terminals = view.records.filter((record) => record.kind === "terminal");
			expect(terminals).toHaveLength(1);
			expect(terminals[0]).toMatchObject({
				turnId: start.turnId,
				origin: start.origin,
				status: "success",
				waitUsage: usage,
				handleUsage,
			});
			expect(start.origin).toMatchObject({
				sessionId: reopened.getSessionId(),
				sessionFile: reopened.getSessionFile(),
			});
			expect(view.records.filter((record) => record.kind === "run")).toMatchObject([
				{ turnId: start.turnId, origin: start.origin, runId: "run-1" },
			]);
			expect(start).toMatchObject({ data: { agentId: "agent-1" } });
			expect(view.records.filter((record) => record.kind === "raw")).toEqual([]);
			expect(view.agents[0]?.wholeAgent).toBeUndefined();
			const evidence = process.env["PI_CURSOR_TEST_EVIDENCE_DIR"];
			if (evidence !== undefined && evidence.length > 0) {
				const reopenedFile = reopened.getSessionFile();
				if (reopenedFile === undefined) {
					throw new Error("Expected reopened session file");
				}
				writeRawTestEvidence(evidence, "terminal-only.jsonl", readFileSync(reopenedFile));
				writeRawTestEvidence(
					evidence,
					"terminal-only.json",
					JSON.stringify({ records: view.records, nativeUsage: done.message.usage }),
				);
				writeRawTestEvidence(evidence, "terminal-only.journal", readFileSync(journal()));
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("keeps a successful result when its terminal fact cannot persist and reports incomplete accounting once", async () => {
		const root = mkdtempSync(join(tmpdir(), "cursor-terminal-persistence-"));
		try {
			const { manager, pi, ctx, notify, journal, stream } = createDurableUsageSession(root);
			mockCreatedAgent({
				send: vi.fn<() => Promise<Run>>().mockResolvedValue(
					asMockCursorRun({
						id: "run-1",
						agentId: "agent-1",
						status: "finished",
						wait: vi.fn<() => Promise<RunResult>>(async () => {
							// An interrupted append leaves an unrecognized tail, so the terminal fact cannot persist.
							appendFileSync(journal(), '{"version":1');
							return { id: "run-1", status: "finished" as const, result: "done" };
						}),
					}),
				),
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			});
			const events = await collectEvents(stream());
			expect(events.filter((event) => event.type === "error")).toEqual([]);
			expect(getDoneEvent(events).message.content).toMatchObject([{ type: "text", text: "done" }]);
			expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("accounting is incomplete"), "warning");
			const sessionFile = manager.getSessionFile();
			if (sessionFile === undefined) {
				throw new Error("Expected persisted session file");
			}
			const view = readCursorUsageView(pi, { ...ctx, sessionManager: SessionManager.open(sessionFile) });
			expect(view.records.map((record) => record.kind)).toEqual(["start", "run"]);
			expect(view.persistenceStatus).toBe("incomplete");
			expect(view.incompleteJournals).toContain(manager.getSessionId());
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("uses real per-turn SDK usage instead of prompt estimates or RunResult usage", async () => {
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({ update: { type: "text-delta", text: "done" } });
				opts.onDelta({
					update: {
						type: "turn-ended",
						usage: {
							inputTokens: 25_432,
							outputTokens: 612,
							cacheReadTokens: 24_000,
							cacheWriteTokens: 123,
						},
					},
				});
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({
						id: "run-1",
						status: "finished",
						usage: {
							inputTokens: 6_746_960,
							outputTokens: 17_701,
							cacheReadTokens: 6_559_232,
							cacheWriteTokens: 0,
							totalTokens: 6_764_661,
						},
					}),
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const stream = streamCursor(makeModel(), makeContext(), { apiKey: "test-key" });
		const events = await collectEvents(stream);
		const done = getDoneEvent(events);

		expect(done.message.usage.input).toBe(25_432 - 24_000 - 123);
		expect(done.message.usage.output).toBe(612);
		expect(done.message.usage.cacheRead).toBe(24_000);
		expect(done.message.usage.cacheWrite).toBe(123);
		expect(done.message.usage.totalTokens).toBe(25_432 + 612);
	});

	it("falls back to bounded estimates when SDK turn usage exceeds the model window", async () => {
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				opts.onDelta({ update: { type: "text-delta", text: "done" } });
				opts.onDelta({
					update: {
						type: "turn-ended",
						usage: {
							inputTokens: 1_125_429,
							outputTokens: 7_049,
							cacheReadTokens: 1_015_493,
							cacheWriteTokens: 0,
						},
					},
				});
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "finished",
					wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({ id: "run-1", status: "finished" }),
				});
			});
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const model = makeModel();
		const events = await collectEvents(streamCursor(model, makeContext(), { apiKey: "test-key" }));
		const done = getDoneEvent(events);

		expect(done.message.usage.cacheRead).toBe(0);
		expect(done.message.usage.cacheWrite).toBe(0);
		expect(done.message.usage.input).toBeLessThan(model.contextWindow);
		expect(done.message.usage.totalTokens).toBeLessThan(model.contextWindow);
	});

	it("keeps failed runs with no SDK usage on the current zero-usage error path", async () => {
		const mockSend = vi.fn<() => Promise<Run>>().mockResolvedValue(
			asMockCursorRun({
				id: "run-1",
				agentId: "agent-1",
				status: "error",
				wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({
					id: "run-1",
					status: "error",
					error: { message: "boom" },
				}),
			}),
		);
		mockCreatedAgent({
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const stream = streamCursor(makeModel(), makeContext(), { apiKey: "test-key" });
		const events = await collectEvents(stream);
		const error = getErrorEvent(events);

		expect(error.error.usage).toMatchObject({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 });
	});
});
