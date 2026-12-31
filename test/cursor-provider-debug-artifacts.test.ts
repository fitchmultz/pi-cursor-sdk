import { describe, it, expect, vi, beforeEach, afterEach, type TestContext } from "vitest";
import { installCursorProviderVirtualTime } from "./helpers/cursor-provider-virtual-time.js";
import {
	resetCursorProviderTestState,
	makeModel,
	makeContext,
	collectEvents,
	getDoneEvent,
	type CursorDeltaHandler,
	mockCreatedAgent,
	asMockCursorRun,
	registerNativeToolDisplayForTest,
	createPiHarness,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { registerCursorRuntimeControls } from "../src/cursor-state.js";
import { registerCursorSessionScope, __testUtils as scopeTestUtils } from "../src/cursor-session-scope.js";
import { cursorLiveRuns, releaseAllPendingCursorLiveRunsForTests } from "../src/cursor-provider-live-run-drain.js";
import { CursorSdkEventDebugSink, __testUtils as sdkEventDebugTestUtils } from "../src/cursor-sdk-event-debug.js";
import type { Run, RunResult } from "@cursor/sdk";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function createProviderEventDebugDir(onTestFinished: TestContext["onTestFinished"]): string {
	const directory = mkdtempSync(join(tmpdir(), "pi-cursor-provider-debug-"));
	onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
	vi.stubEnv("PI_CURSOR_SDK_EVENT_DEBUG", "1");
	vi.stubEnv("PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR", directory);
	return directory;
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
		vi.unstubAllEnvs();
	});

	it("captures provider debug artifacts through streamCursor when enabled", async ({ onTestFinished }) => {
		const artifactDir = createProviderEventDebugDir(onTestFinished);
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

	it("keeps the provider result when the wait-result artifact cannot be written", async ({ onTestFinished }) => {
		const artifactDir = createProviderEventDebugDir(onTestFinished);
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
	});

	it("records Cursor agent mode in provider debug metadata", async ({ onTestFinished }) => {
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

		const artifactDir = createProviderEventDebugDir(onTestFinished);
		await setCursorModeForProviderDebugTest("plan", pi);
		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		const metadata = readJsonObject(join(artifactDir, "metadata.json"));
		expect(metadata["providerMeta"]).toMatchObject({ agentMode: "plan" });
		expect(metadata["send"]).toMatchObject({ agentMode: "plan" });
	});

	it.each([false, true])("records continuation drain artifacts on the next turn (abort=%s)", async (abort) => {
		vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
		await registerNativeToolDisplayForTest([]);

		const baseDir = mkdtempSync(join(tmpdir(), "pi-cursor-provider-debug-drain-"));
		const sessionFile = join(baseDir, "session.jsonl");
		const eventsDir = join(baseDir, "events");
		const controller = new AbortController();
		const completed = Promise.withResolvers<RunResult>();
		let onDelta: CursorDeltaHandler | undefined;
		try {
			sdkEventDebugTestUtils.resetSessionDebugState();
			scopeTestUtils.set(baseDir, sessionFile);
			vi.stubEnv("PI_CURSOR_SDK_EVENT_DEBUG", "1");
			vi.stubEnv("PI_CURSOR_SDK_EVENT_DEBUG_DIR", eventsDir);
			vi.stubEnv("PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR", undefined);
			mockCreatedAgent({
				send: vi.fn<(_message: unknown, options: { onDelta: CursorDeltaHandler }) => Promise<Run>>(
					async (_message, options) => {
						onDelta = options.onDelta;
						onDelta({
							update: {
								type: "tool-call-started",
								toolCall: { name: "bash", args: { command: "git status" } },
								callId: "c1",
							},
						});
						onDelta({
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
							wait: () => completed.promise,
						});
					},
				),
			});

			const firstEvents = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
			expect(getDoneEvent(firstEvents).reason).toBe("toolUse");
			const sessionSlug = sdkEventDebugTestUtils.slugSessionKey(sessionFile);
			const earlierTurnDirs = new Set(readManifestTurnDirs(eventsDir, sessionSlug));
			onDelta?.({ update: { type: "text-delta", text: "Late scoped text." } });

			const waitingForProgress = Promise.withResolvers<undefined>();
			if (abort) {
				const waitForProgress = cursorLiveRuns.waitForProgress.bind(cursorLiveRuns);
				vi.spyOn(cursorLiveRuns, "waitForProgress").mockImplementation((...args) => {
					waitingForProgress.resolve(undefined);
					return waitForProgress(...args);
				});
			}
			const second = collectEvents(
				streamCursor(makeModel(), makeContext(), { apiKey: "test-key", signal: controller.signal }),
			);
			if (abort) {
				await waitingForProgress.promise;
				controller.abort();
			} else {
				await Promise.resolve();
				completed.resolve({ id: "run-1", status: "finished", result: "Late scoped final." });
			}
			const terminal = (await second).at(-1);
			if (terminal?.type !== "error" && terminal?.type !== "done") {
				throw new Error("Expected a terminal event after draining the run");
			}
			expect(terminal.type).toBe(abort ? "error" : "done");
			expect(terminal.reason).toBe(abort ? "aborted" : "stop");

			// The Pi stream can finish before the debug sink flushes its JSONL.
			const drainEvents = await vi.waitFor(() => {
				const directory = readManifestTurnDirs(eventsDir, sessionSlug).find((dir) => !earlierTurnDirs.has(dir));
				if (directory === undefined) {
					throw new Error("Expected a new artifact directory for the continuation turn");
				}
				return readFileSync(join(directory, sdkEventDebugTestUtils.ARTIFACTS.drainEvents), "utf8")
					.trim()
					.split("\n")
					.map((line) => {
						const parsed: unknown = JSON.parse(line);
						if (!isRecord(parsed)) {
							throw new Error(`Expected drain event record in ${line}`);
						}
						return parsed;
					});
			});
			expect(drainEvents.map((event) => event["phase"])).toEqual(
				expect.arrayContaining(["pre_send_start", "turn_start"]),
			);
			for (const [phase, successOutcome] of [
				["turn_end", "stop"],
				["pre_send_end", "terminal"],
			] as const) {
				const payloads = drainEvents.filter((event) => event["phase"] === phase).map((event) => event["payload"]);
				const expected = abort ? { outcome: "aborted", reason: "signal_aborted" } : { outcome: successOutcome };
				expect(payloads, phase).toContainEqual(expect.objectContaining(expected));
			}
		} finally {
			completed.resolve({ id: "run-1", status: "cancelled" });
			await releaseAllPendingCursorLiveRunsForTests();
			sdkEventDebugTestUtils.resetSessionDebugState();
			scopeTestUtils.reset();
			rmSync(baseDir, { recursive: true, force: true });
		}
	});

	it("keeps a returned cloud run owned when post-send debug writes throw", async ({ onTestFinished }) => {
		createProviderEventDebugDir(onTestFinished);
		vi.stubEnv("PI_CURSOR_RUNTIME", "cloud");
		vi.stubEnv("PI_CURSOR_CLOUD_ACK", "1");
		vi.stubEnv("PI_CURSOR_CLOUD_ALLOW_LOCAL_STATE", "1");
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
		}
	});
});
