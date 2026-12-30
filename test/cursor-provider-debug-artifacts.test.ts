import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { installCursorProviderVirtualTime } from "./helpers/cursor-provider-virtual-time.js";
import {
	resetCursorProviderTestState,
	makeModel,
	makeContext,
	collectEvents,
	getDoneEvent,
	getErrorEvent,
	type CursorDeltaHandler,
	type RegisteredTool,
	mockCreatedAgent,
	asMockCursorRun,
	registerNativeToolDisplayForTest,
	createPiHarness,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { registerCursorRuntimeControls } from "../src/cursor-state.js";
import { registerCursorSessionScope } from "../src/cursor-session-scope.js";
import { cursorLiveRuns } from "../src/cursor-provider-live-run-drain.js";
import { CursorSdkEventDebugSink, __testUtils as sdkEventDebugTestUtils } from "../src/cursor-sdk-event-debug.js";
import type { Run, RunResult } from "@cursor/sdk";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function withProviderEventDebugEnv(prefix: string, run: (artifactDir: string) => Promise<void>): Promise<void> {
	const artifactDir = mkdtempSync(join(tmpdir(), prefix));
	const previousDebug = process.env["PI_CURSOR_SDK_EVENT_DEBUG"];
	const previousRunDir = process.env["PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR"];
	process.env["PI_CURSOR_SDK_EVENT_DEBUG"] = "1";
	process.env["PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR"] = artifactDir;
	try {
		await run(artifactDir);
	} finally {
		if (previousDebug === undefined) {
			delete process.env["PI_CURSOR_SDK_EVENT_DEBUG"];
		} else {
			process.env["PI_CURSOR_SDK_EVENT_DEBUG"] = previousDebug;
		}
		if (previousRunDir === undefined) {
			delete process.env["PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR"];
		} else {
			process.env["PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR"] = previousRunDir;
		}
		rmSync(artifactDir, { recursive: true, force: true });
	}
}

async function setCursorModeForProviderDebugTest(
	mode: "agent" | "plan",
	existing?: ReturnType<typeof createPiHarness>,
) {
	const pi = existing ?? createPiHarness();
	if (!existing) {
		registerCursorSessionScope(pi);
		registerCursorRuntimeControls(pi);
	}
	pi.getFlag.mockImplementation((name) => (name === "cursor-mode" ? mode : undefined));
	await pi.runSessionStart({ model: makeModel("gpt-5.5@1m") });
	return pi;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function readJsonObject(filePath: string): Record<string, unknown> {
	const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
	if (!isRecord(parsed)) {
		throw new Error(`Expected JSON object in ${filePath}`);
	}
	return parsed;
}

function readManifestTurnDirs(eventsDir: string, sessionSlug: string): string[] {
	const manifest = readJsonObject(join(eventsDir, "sessions", sessionSlug, sdkEventDebugTestUtils.SESSION_MANIFEST));
	if (!Array.isArray(manifest["turns"])) {
		throw new Error("Expected turns array in session manifest");
	}
	return manifest["turns"].map((turn) => {
		if (!isRecord(turn) || typeof turn["artifactDir"] !== "string") {
			throw new Error("Expected turn artifactDir string");
		}
		return turn["artifactDir"];
	});
}

describe("streamCursor debug artifacts", () => {
	beforeEach(resetCursorProviderTestState);
	installCursorProviderVirtualTime();
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("captures provider debug artifacts through streamCursor when enabled", async () => {
		await withProviderEventDebugEnv("pi-cursor-provider-debug-", async (artifactDir) => {
			const mockSend = vi
				.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
				.mockImplementation(async (_msg, opts) => {
					opts.onDelta({ update: { type: "text-delta", text: "debugged" } });
					return asMockCursorRun({
						id: "run-debug",
						requestId: "request-debug",
						agentId: "agent-debug",
						status: "finished",
						wait: vi
							.fn<() => Promise<RunResult>>()
							.mockResolvedValue({ id: "run-debug", requestId: "request-debug", status: "finished" }),
						cancel: vi.fn<() => Promise<void>>(),
						supports: () => false,
						unsupportedReason: () => "conversation unsupported",
						stream: async function* () {
							yield {
								type: "assistant",
								agent_id: "agent-debug",
								run_id: "run-debug",
								message: { role: "assistant", content: [{ type: "text", text: "debugged" }] },
							};
						},
					});
				});
			mockCreatedAgent({
				send: mockSend,
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			});

			await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));

			expect(readFileSync(join(artifactDir, "on-delta.jsonl"), "utf8")).toContain('"text-delta"');
			expect(readFileSync(join(artifactDir, "pi-stream-events.jsonl"), "utf8")).toContain('"text_delta"');
			expect(readFileSync(join(artifactDir, "stream-events.jsonl"), "utf8")).toContain('"assistant"');
			expect(readJsonObject(join(artifactDir, "metadata.json"))).toMatchObject({
				run: { runId: "run-debug", requestId: "request-debug" },
			});
			expect(readFileSync(join(artifactDir, "provider-events.jsonl"), "utf8")).toContain("request-debug");
			expect(readJsonObject(join(artifactDir, "summary.json"))).toMatchObject({
				artifactDir,
				waitResultRecorded: true,
			});
		});
	});

	it("keeps the provider result when the wait-result artifact cannot be written", async () => {
		await withProviderEventDebugEnv("pi-cursor-provider-debug-wait-result-", async (artifactDir) => {
			const waitResultPath = join(artifactDir, sdkEventDebugTestUtils.ARTIFACTS.waitResult);
			// A directory at the artifact path makes the real wait-result write fail.
			mkdirSync(waitResultPath);

			mockCreatedAgent({
				send: vi.fn<() => Promise<Run>>().mockResolvedValue(
					asMockCursorRun({
						id: "run-debug",
						agentId: "agent-debug",
						status: "finished",
						wait: vi
							.fn<() => Promise<RunResult>>()
							.mockResolvedValue({ id: "run-debug", status: "finished", result: "done" }),
					}),
				),
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			});

			const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));

			expect(getDoneEvent(events).message).toMatchObject({
				stopReason: "stop",
				content: [{ type: "text", text: "done" }],
			});
			expect(readJsonObject(join(artifactDir, sdkEventDebugTestUtils.ARTIFACTS.summary))).toMatchObject({
				waitResultRecorded: false,
			});
			const errorLabels = readFileSync(join(artifactDir, sdkEventDebugTestUtils.ARTIFACTS.errors), "utf8")
				.trim()
				.split("\n")
				.map((line) => {
					const parsed: unknown = JSON.parse(line);
					if (!isRecord(parsed) || !isRecord(parsed["error"]) || typeof parsed["error"]["label"] !== "string") {
						throw new Error(`Expected error label record in ${line}`);
					}
					return parsed["error"]["label"];
				});
			expect(errorLabels).toContain("wait_result");
			expect(statSync(waitResultPath).isDirectory()).toBe(true);
		});
	});

	it("records Cursor agent mode in provider debug metadata", async () => {
		const firstSend = vi.fn<() => Promise<Run>>().mockResolvedValue(
			asMockCursorRun({
				id: "run-1",
				agentId: "agent-1",
				status: "finished",
				wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({ id: "run-1", status: "finished" }),
				cancel: vi.fn<() => Promise<void>>(),
				supports: () => true,
				unsupportedReason: () => undefined,
			}),
		);
		mockCreatedAgent({
			send: firstSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});
		const pi = await setCursorModeForProviderDebugTest("agent");
		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		await withProviderEventDebugEnv("pi-cursor-provider-mode-debug-", async (artifactDir) => {
			await setCursorModeForProviderDebugTest("plan", pi);
			await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

			const metadata = readJsonObject(join(artifactDir, "metadata.json"));
			expect(metadata["providerMeta"]).toMatchObject({ agentMode: "plan" });
			expect(metadata["send"]).toMatchObject({ agentMode: "plan" });
		});
	});

	it("records continuation drain artifacts on the next turn debug sink", async () => {
		const previousNativeDisplay = process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"];
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const baseDir = mkdtempSync(join(tmpdir(), "pi-cursor-provider-debug-continuation-"));
		const sessionFile = join(baseDir, "session.jsonl");
		const eventsDir = join(baseDir, "events");
		const previousDebug = process.env["PI_CURSOR_SDK_EVENT_DEBUG"];
		const previousDebugDir = process.env["PI_CURSOR_SDK_EVENT_DEBUG_DIR"];
		const { __testUtils: scopeTestUtils } = await import("../src/cursor-session-scope.js");

		sdkEventDebugTestUtils.resetSessionDebugState();
		scopeTestUtils.set(baseDir, sessionFile);
		process.env["PI_CURSOR_SDK_EVENT_DEBUG"] = "1";
		process.env["PI_CURSOR_SDK_EVENT_DEBUG_DIR"] = eventsDir;

		let resolveRun: (result: { id: string; status: "finished"; result: string }) => void = () => {};
		const runWait = vi.fn<() => Promise<RunResult>>(
			() =>
				new Promise<RunResult>((resolve) => {
					resolveRun = resolve;
				}),
		);
		let firstOnDelta: CursorDeltaHandler | undefined;
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				firstOnDelta = opts.onDelta;
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { name: "bash", args: { command: "git status" } },
						callId: "c1",
					},
				});
				opts.onDelta({
					update: {
						type: "tool-call-completed",
						toolCall: {
							name: "bash",
							result: { status: "success", value: { stdout: "clean", stderr: "", exitCode: 0 } },
						},
						callId: "c1",
					},
				});
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "running",
					wait: runWait,
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		try {
			const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			expect(getDoneEvent(firstEvents).reason).toBe("toolUse");

			firstOnDelta?.({ update: { type: "text-delta", text: "Late scoped text." } });
			const secondEventsPromise = collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			await Promise.resolve();
			resolveRun({ id: "run-1", status: "finished", result: "Late scoped final." });
			await secondEventsPromise;

			const sessionSlug = sdkEventDebugTestUtils.slugSessionKey(sessionFile);
			const turnDirs = readManifestTurnDirs(eventsDir, sessionSlug);
			expect(turnDirs).toHaveLength(2);

			const parseDrainPhases = (artifactDir: string): string[] =>
				readFileSync(join(artifactDir, sdkEventDebugTestUtils.ARTIFACTS.drainEvents), "utf8")
					.trim()
					.split("\n")
					.filter(Boolean)
					.map((line) => {
						const parsed: unknown = JSON.parse(line);
						if (!isRecord(parsed) || typeof parsed["phase"] !== "string") {
							throw new Error(`Expected drain event phase in ${line}`);
						}
						return parsed["phase"];
					});

			expect(parseDrainPhases(turnDirs[0] ?? "")).toContain("turn_end");
			expect(parseDrainPhases(turnDirs[1] ?? "")).toEqual(
				expect.arrayContaining(["pre_send_start", "turn_start", "turn_end", "pre_send_end"]),
			);
		} finally {
			sdkEventDebugTestUtils.resetSessionDebugState();
			scopeTestUtils.reset();
			if (previousDebug === undefined) {
				delete process.env["PI_CURSOR_SDK_EVENT_DEBUG"];
			} else {
				process.env["PI_CURSOR_SDK_EVENT_DEBUG"] = previousDebug;
			}
			if (previousDebugDir === undefined) {
				delete process.env["PI_CURSOR_SDK_EVENT_DEBUG_DIR"];
			} else {
				process.env["PI_CURSOR_SDK_EVENT_DEBUG_DIR"] = previousDebugDir;
			}
			if (previousNativeDisplay === undefined) {
				delete process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"];
			} else {
				process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = previousNativeDisplay;
			}
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	it("records turn_end and pre_send_end when aborting during live-run progress wait", async () => {
		const previousNativeDisplay = process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"];
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		const registeredTools: RegisteredTool[] = [];
		await registerNativeToolDisplayForTest(registeredTools);

		const baseDir = mkdtempSync(join(tmpdir(), "pi-cursor-provider-debug-abort-"));
		const sessionFile = join(baseDir, "session.jsonl");
		const eventsDir = join(baseDir, "events");
		const previousDebug = process.env["PI_CURSOR_SDK_EVENT_DEBUG"];
		const previousDebugDir = process.env["PI_CURSOR_SDK_EVENT_DEBUG_DIR"];
		const { __testUtils: scopeTestUtils } = await import("../src/cursor-session-scope.js");

		sdkEventDebugTestUtils.resetSessionDebugState();
		scopeTestUtils.set(baseDir, sessionFile);
		process.env["PI_CURSOR_SDK_EVENT_DEBUG"] = "1";
		process.env["PI_CURSOR_SDK_EVENT_DEBUG_DIR"] = eventsDir;

		const controller = new AbortController();
		let firstOnDelta: CursorDeltaHandler | undefined;
		const runWait = vi.fn<() => Promise<RunResult>>(() => new Promise<RunResult>(() => {}));
		const mockSend = vi
			.fn<(_msg: unknown, opts: { onDelta: CursorDeltaHandler }) => Promise<Run>>()
			.mockImplementation(async (_msg, opts) => {
				firstOnDelta = opts.onDelta;
				opts.onDelta({
					update: {
						type: "tool-call-started",
						toolCall: { name: "bash", args: { command: "git status" } },
						callId: "c1",
					},
				});
				opts.onDelta({
					update: {
						type: "tool-call-completed",
						toolCall: {
							name: "bash",
							result: { status: "success", value: { stdout: "clean", stderr: "", exitCode: 0 } },
						},
						callId: "c1",
					},
				});
				return asMockCursorRun({
					id: "run-1",
					agentId: "agent-1",
					status: "running",
					wait: runWait,
					cancel: vi.fn<() => Promise<void>>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				});
			});
		mockCreatedAgent({
			agentId: "agent-1",
			send: mockSend,
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});

		const parseDrainEvents = (artifactDir: string): Array<{ phase: string; payload?: Record<string, unknown> }> =>
			readFileSync(join(artifactDir, sdkEventDebugTestUtils.ARTIFACTS.drainEvents), "utf8")
				.trim()
				.split("\n")
				.filter(Boolean)
				.map((line) => {
					const parsed: unknown = JSON.parse(line);
					if (!isRecord(parsed) || typeof parsed["phase"] !== "string") {
						throw new Error(`Expected drain event record in ${line}`);
					}
					const entry: { phase: string; payload?: Record<string, unknown> } = { phase: parsed["phase"] };
					if (isRecord(parsed["payload"])) {
						entry.payload = parsed["payload"];
					}
					return entry;
				});

		try {
			const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			expect(getDoneEvent(firstEvents).reason).toBe("toolUse");

			firstOnDelta?.({ update: { type: "text-delta", text: "Late scoped text." } });
			const waitingForProgress = Promise.withResolvers<undefined>();
			const originalWaitForProgress = cursorLiveRuns.waitForProgress.bind(cursorLiveRuns);
			const waitForProgressSpy = vi.spyOn(cursorLiveRuns, "waitForProgress").mockImplementation((...args) => {
				waitingForProgress.resolve(undefined);
				return originalWaitForProgress(...args);
			});
			const secondEventsPromise = collectEvents(
				streamCursor(makeModel(), makeContext(), { apiKey: "test-key", signal: controller.signal }),
			);
			await waitingForProgress.promise;
			waitForProgressSpy.mockRestore();
			controller.abort();
			const secondEvents = await secondEventsPromise;
			expect(getErrorEvent(secondEvents).reason).toBe("aborted");

			const sessionSlug = sdkEventDebugTestUtils.slugSessionKey(sessionFile);
			const turnDirs = readManifestTurnDirs(eventsDir, sessionSlug);
			expect(turnDirs).toHaveLength(2);

			const drainEvents = parseDrainEvents(turnDirs[1] ?? "");
			expect(drainEvents.map((event) => event.phase)).toEqual(
				expect.arrayContaining(["pre_send_start", "turn_start", "turn_end", "pre_send_end"]),
			);
			expect(drainEvents.find((event) => event.phase === "turn_end")?.payload).toMatchObject({
				outcome: "aborted",
				reason: "signal_aborted",
			});
			expect(drainEvents.find((event) => event.phase === "pre_send_end")?.payload).toMatchObject({
				outcome: "aborted",
				reason: "signal_aborted",
			});
		} finally {
			sdkEventDebugTestUtils.resetSessionDebugState();
			scopeTestUtils.reset();
			if (previousDebug === undefined) {
				delete process.env["PI_CURSOR_SDK_EVENT_DEBUG"];
			} else {
				process.env["PI_CURSOR_SDK_EVENT_DEBUG"] = previousDebug;
			}
			if (previousDebugDir === undefined) {
				delete process.env["PI_CURSOR_SDK_EVENT_DEBUG_DIR"];
			} else {
				process.env["PI_CURSOR_SDK_EVENT_DEBUG_DIR"] = previousDebugDir;
			}
			if (previousNativeDisplay === undefined) {
				delete process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"];
			} else {
				process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = previousNativeDisplay;
			}
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	it("keeps a returned cloud run owned when post-send debug writes throw", async () => {
		await withProviderEventDebugEnv("pi-cursor-provider-debug-throw-", async () => {
			process.env["PI_CURSOR_RUNTIME"] = "cloud";
			process.env["PI_CURSOR_CLOUD_ACK"] = "1";
			process.env["PI_CURSOR_CLOUD_ALLOW_LOCAL_STATE"] = "1";
			const wait = vi.fn<() => Promise<RunResult>>().mockResolvedValue({
				id: "run-cloud-debug",
				status: "finished",
				result: "done",
			});
			const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 404 }));
			const recordRunMetaSpy = vi.spyOn(CursorSdkEventDebugSink.prototype, "recordRunMeta").mockImplementation(() => {
				throw new Error("debug disk full");
			});
			try {
				mockCreatedAgent({
					agentId: "bc-00000000-0000-0000-0000-000000000001",
					send: vi.fn<() => Promise<Run>>().mockResolvedValue(
						asMockCursorRun({
							id: "run-cloud-debug",
							agentId: "bc-00000000-0000-0000-0000-000000000001",
							status: "finished",
							wait,
						}),
					),
				});

				const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));

				expect(getDoneEvent(events).message.stopReason).toBe("stop");
				expect(wait).toHaveBeenCalledTimes(1);
			} finally {
				recordRunMetaSpy.mockRestore();
				fetchSpy.mockRestore();
				delete process.env["PI_CURSOR_RUNTIME"];
				delete process.env["PI_CURSOR_CLOUD_ACK"];
				delete process.env["PI_CURSOR_CLOUD_ALLOW_LOCAL_STATE"];
			}
		});
	});
});
