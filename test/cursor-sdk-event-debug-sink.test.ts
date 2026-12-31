import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setImmediate as nextImmediate } from "node:timers/promises";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { getField } from "../src/cursor-record-utils.js";
import {
	CURSOR_SDK_EVENT_DEBUG_ENV,
	CURSOR_SDK_EVENT_DEBUG_LOG_PREFIX,
	CURSOR_SDK_EVENT_DEBUG_STDERR_ENV,
	DISCARDED_INCOMPLETE_TOOL_CALL_REASON,
	CursorSdkEventDebugSink,
	attachCursorSdkEventDebugPiStreamTap,
	recordDiscardedIncompleteStartedToolCall,
	resolveCursorSdkEventDebugBaseDir,
	resolveCursorSdkEventDebugEnabled,
	__testUtils as sdkEventDebugTestUtils,
} from "../src/cursor-sdk-event-debug.js";
import { makeAssistantMessage } from "./helpers/pi-harness.js";
import { required } from "./helpers/required.js";

function createPinnedRunSink(prefix: string, extraEnv: Record<string, string | undefined> = {}) {
	const artifactDir = mkdtempSync(join(tmpdir(), prefix));
	onTestFinished(() => rmSync(artifactDir, { recursive: true, force: true }));
	const sink = required(
		CursorSdkEventDebugSink.maybeCreate({
			cwd: "/repo",
			modelId: "composer-2.5",
			provider: "cursor",
			env: {
				PI_CURSOR_SDK_EVENT_DEBUG: "1",
				PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR: artifactDir,
				...extraEnv,
			},
		}),
	);
	const artifactPath = (name: keyof typeof sdkEventDebugTestUtils.ARTIFACTS) =>
		join(artifactDir, sdkEventDebugTestUtils.ARTIFACTS[name]);
	return { artifactDir, sink, artifactPath };
}

function captureStderr() {
	const lines: string[] = [];
	const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
		lines.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
		return true;
	});
	onTestFinished(() => spy.mockRestore());
	return { lines, spy };
}

describe("cursor sdk event debug sink", () => {
	it("resolves debug enablement and artifact base directory defaults and overrides", () => {
		expect(resolveCursorSdkEventDebugEnabled({})).toBe(false);
		expect(resolveCursorSdkEventDebugEnabled({ PI_CURSOR_SDK_EVENT_DEBUG: "1" })).toBe(true);
		expect(resolveCursorSdkEventDebugBaseDir("/repo", {})).toBe(resolve("/repo", ".debug/cursor-sdk-events"));
		expect(resolveCursorSdkEventDebugBaseDir("/repo", { PI_CURSOR_SDK_EVENT_DEBUG_DIR: "tmp/events" })).toBe(
			resolve("/repo", "tmp/events"),
		);
	});

	it.each([false, true])("records raw payloads to disk with stderr summary enabled=%s", async (stderrEnabled) => {
		const stderr = captureStderr();
		const { artifactDir, sink, artifactPath } = createPinnedRunSink(
			"pi-cursor-sdk-event-debug-",
			stderrEnabled ? { PI_CURSOR_SDK_EVENT_DEBUG_STDERR: "1" } : {},
		);
		expect(sink.artifactDir).toBe(artifactDir);
		sink.recordSendMeta({
			mode: "bootstrap",
			reason: "initial",
			resetAgent: false,
			bootstrap: true,
			promptText: "hello",
			imageCount: 0,
			useNativeToolReplay: true,
			bridgeEnabled: false,
			nativeReplayId: "replay-1",
			promptInputTokens: 12,
			agentMode: "agent",
		});
		sink.recordSendPayload({ text: "hello" });
		sink.recordPiStreamEvent({ type: "text_delta", delta: "Hi" });
		sink.recordOnDelta({ type: "text-delta", text: "Hi" });
		sink.recordOnStep({ type: "toolCall", message: { type: "read" } });
		sink.recordRunMeta({ runId: "run-1", agentId: "agent-1", status: "running" });
		sink.recordBridgeDiagnostic({
			event: "run_created",
			runId: "run-1",
			enabled: true,
			exposedToolCount: 1,
			pendingCount: 0,
		});
		sink.recordDisplayDecision({
			action: "queue_replay",
			disposition: "queue_replay",
			toolName: "grep",
			replayToolId: "cursor-replay-1-tool-1",
		});
		sink.recordCoordinatorEvent("task_progress", { label: "searching" });
		sink.recordDrainEvent("turn_end", { outcome: "toolUse" });
		sink.recordFinalPartial({ role: "assistant", stopReason: "toolUse" });
		sink.recordWaitResult({ status: "finished", result: "Hi" });
		await sink.finalize();

		const metadata: unknown = JSON.parse(readFileSync(artifactPath("metadata"), "utf8"));
		expect(metadata).toHaveProperty("send.promptText", "hello");
		expect(readFileSync(artifactPath("onDelta"), "utf8")).toContain('"text-delta"');
		expect(readFileSync(artifactPath("onStep"), "utf8")).toContain('"toolCall"');
		expect(readFileSync(artifactPath("piStreamEvents"), "utf8")).toContain('"text_delta"');
		expect(JSON.parse(readFileSync(artifactPath("waitResult"), "utf8"))).toMatchObject({ status: "finished" });
		expect(JSON.parse(readFileSync(artifactPath("summary"), "utf8"))).toMatchObject({
			artifactDir,
			counts: {
				bridge: { run_created: 1 },
				displayDecisions: { queue_replay: 1 },
				coordinator: { task_progress: 1 },
				drain: { turn_end: 1 },
			},
		});
		expect(readFileSync(artifactPath("timeline"), "utf8")).toContain('"layer":"display-decisions"');
		expect(readFileSync(artifactPath("finalPartial"), "utf8")).toContain('"toolUse"');
		expect(stderr.lines.some((line) => line.includes(CURSOR_SDK_EVENT_DEBUG_LOG_PREFIX))).toBe(stderrEnabled);
	});

	it("snapshots buffered pi stream and timeline records before later mutations", async () => {
		const { sink, artifactPath } = createPinnedRunSink("pi-cursor-sdk-event-debug-snapshot-");
		const partial = { role: "assistant" as const, content: [{ type: "text" as const, text: "before" }] };
		const event = { type: "text_delta", delta: "before", partial };

		sink.recordPiStreamEvent(event);
		event.delta = "after";
		partial.content[0] = { type: "text", text: "after" };
		await sink.finalize();

		const [piStreamEvent] = readFileSync(artifactPath("piStreamEvents"), "utf8")
			.trim()
			.split("\n")
			.map((line): unknown => JSON.parse(line));
		expect(piStreamEvent).toHaveProperty("event.delta", "before");
		expect(piStreamEvent).toHaveProperty("event.partial.content[0].text", "before");

		const timelineEvents = readFileSync(artifactPath("timeline"), "utf8")
			.trim()
			.split("\n")
			.map((line): unknown => JSON.parse(line));
		const piStreamTimelineEvent = timelineEvents.find((entry) => getField(entry, "layer") === "pi-stream-events");
		expect(piStreamTimelineEvent).toHaveProperty("payload.delta", "before");
		expect(piStreamTimelineEvent).toHaveProperty("payload.partial.content[0].text", "before");
	});

	it("serializes circular and BigInt debug payloads without throwing", async () => {
		const { sink, artifactPath } = createPinnedRunSink("pi-cursor-sdk-event-debug-nonthrowing-");
		const circular: Record<string, unknown> = { value: 123n };
		circular["self"] = circular;

		expect(() => sink.recordPiStreamEvent({ type: "text_delta", payload: circular })).not.toThrow();
		await sink.finalize();

		const artifact = readFileSync(artifactPath("piStreamEvents"), "utf8");
		expect(artifact).toContain('"value":"123"');
		expect(artifact).toContain('"self":"[Circular]"');
	});

	it("never blocks the pi stream when debug recording throws", async () => {
		vi.stubEnv("PI_CURSOR_SDK_EVENT_DEBUG", "1");
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const stream = createAssistantMessageEventStream();
		const originalPush = vi.spyOn(stream, "push");
		const { sink } = createPinnedRunSink("pi-cursor-sdk-event-debug-tap-");
		vi.spyOn(sink, "recordPiStreamEvent").mockImplementation(() => {
			throw new Error("debug failed");
		});
		attachCursorSdkEventDebugPiStreamTap(stream, { current: sink });
		const event = {
			type: "text_delta" as const,
			delta: "still delivered",
			contentIndex: 0,
			partial: makeAssistantMessage(""),
		};
		expect(() => stream.push(event)).not.toThrow();
		expect(originalPush).toHaveBeenCalledWith(event);
		await sink.finalize();
	});

	it("bounds cumulative JSONL debug artifacts", async () => {
		const { sink, artifactPath } = createPinnedRunSink("pi-cursor-sdk-event-debug-bounded-");
		const partial = { role: "assistant", content: [{ type: "text", text: "x".repeat(1024 * 1024) }] };
		for (let index = 0; index < 3; index += 1) {
			sink.recordPiStreamEvent({ type: "text_delta", delta: "x", partial });
		}
		await sink.finalize();

		for (const artifactKey of ["piStreamEvents", "timeline"] as const) {
			const path = artifactPath(artifactKey);
			expect(statSync(path).size).toBeLessThanOrEqual(sdkEventDebugTestUtils.MAX_CURSOR_SDK_EVENT_DEBUG_JSONL_BYTES);
			expect(readFileSync(path, "utf8")).toContain('"type":"artifact_truncated"');
		}
		const summary: unknown = JSON.parse(readFileSync(artifactPath("summary"), "utf8"));
		expect(summary).toHaveProperty("truncatedJsonlFiles", [
			sdkEventDebugTestUtils.ARTIFACTS.piStreamEvents,
			sdkEventDebugTestUtils.ARTIFACTS.timeline,
		]);
	});

	it("reports a failed wait-result write without replacing it with a later fallback result", async () => {
		const { sink, artifactPath } = createPinnedRunSink("pi-cursor-sdk-event-debug-wait-result-");
		// A directory at the artifact path makes the real wait-result write fail.
		mkdirSync(artifactPath("waitResult"));
		sink.recordWaitResult({ status: "finished" });
		rmSync(artifactPath("waitResult"), { recursive: true });
		sink.recordWaitResult({ status: "error", error: "fallback after the finished result" });
		await sink.finalize();

		expect(existsSync(artifactPath("waitResult"))).toBe(false);
		expect(JSON.parse(readFileSync(artifactPath("summary"), "utf8"))).toMatchObject({
			waitResultRecorded: false,
			counts: { errors: 1, timeline: { "errors:wait_result": 1 } },
		});
		const [errorRecord] = readFileSync(artifactPath("errors"), "utf8")
			.trim()
			.split("\n")
			.map((line): unknown => JSON.parse(line));
		expect(errorRecord).toHaveProperty("error.label", "wait_result");
	});

	it("waits for its owned stream capture, then ignores records after finalization", async () => {
		const { sink, artifactPath } = createPinnedRunSink("pi-cursor-sdk-event-debug-cutoff-");
		let releaseLateStreamEvent!: () => void;
		const lateStreamEventReleased = new Promise<void>((release) => {
			releaseLateStreamEvent = release;
		});
		sink.attachRunStream({
			stream: async function* () {
				yield { type: "assistant", text: "early" };
				await lateStreamEventReleased;
				yield { type: "assistant", text: "late" };
			},
		});

		const finalization = sink.finalize();
		sink.recordProviderEvent("while_finalizing", {});
		await nextImmediate();
		expect(existsSync(artifactPath("summary"))).toBe(false);

		releaseLateStreamEvent();
		await finalization;
		const summary = readFileSync(artifactPath("summary"), "utf8");
		const providerEvents = readFileSync(artifactPath("providerEvents"), "utf8");
		expect(JSON.parse(summary)).toMatchObject({
			counts: { stream: { assistant: 2 }, provider: { while_finalizing: 1 } },
		});
		expect(readFileSync(artifactPath("streamEvents"), "utf8")).toContain('"late"');

		sink.recordProviderEvent("after_finalization", {});
		sink.recordWaitResult({ status: "finished" });
		sink.recordFinalPartial({ role: "assistant" });
		await sink.finalize();

		expect(readFileSync(artifactPath("summary"), "utf8")).toBe(summary);
		expect(readFileSync(artifactPath("providerEvents"), "utf8")).toBe(providerEvents);
		expect(existsSync(artifactPath("waitResult"))).toBe(false);
		expect(existsSync(artifactPath("finalPartial"))).toBe(false);
	});

	it("keeps a failed finalization rejected without retrying or writing later records", async () => {
		const { sink, artifactPath } = createPinnedRunSink("pi-cursor-sdk-event-debug-failed-finalize-");
		// A directory at the summary path makes the real summary write fail.
		mkdirSync(artifactPath("summary"));
		sink.recordPiStreamEvent({ type: "text_delta", delta: "before" });

		const failure = await sink.finalize().then(
			() => undefined,
			(error: unknown) => error,
		);
		expect(failure).toBeInstanceOf(Error);
		const flushedPiStreamEvents = readFileSync(artifactPath("piStreamEvents"), "utf8");
		expect(flushedPiStreamEvents).toContain('"before"');

		sink.recordPiStreamEvent({ type: "text_delta", delta: "after" });
		sink.recordWaitResult({ status: "finished" });
		sink.recordFinalPartial({ role: "assistant" });
		rmSync(artifactPath("summary"), { recursive: true });
		await expect(sink.finalize()).rejects.toBe(failure);

		expect(existsSync(artifactPath("summary"))).toBe(false);
		expect(readFileSync(artifactPath("piStreamEvents"), "utf8")).toBe(flushedPiStreamEvents);
		expect(existsSync(artifactPath("waitResult"))).toBe(false);
		expect(existsSync(artifactPath("finalPartial"))).toBe(false);
	});
});

describe("discarded incomplete started tool calls", () => {
	it("records discarded incomplete started tool calls to coordinator-events.jsonl without stderr by default", async () => {
		const stderr = captureStderr();
		const { sink, artifactPath } = createPinnedRunSink("pi-cursor-sdk-discarded-debug-");
		recordDiscardedIncompleteStartedToolCall(
			sink,
			{ [CURSOR_SDK_EVENT_DEBUG_ENV]: "1" },
			{ toolName: "read", callId: "call-abc" },
		);
		await sink.finalize();

		const coordinatorEvents = readFileSync(artifactPath("coordinatorEvents"), "utf8");
		expect(JSON.parse(coordinatorEvents.trim())).toMatchObject({
			phase: "discarded-incomplete-started-tool-call",
			payload: {
				event: "discarded-incomplete-started-tool-call",
				toolName: "read",
				callIdHash: "313d0c18",
				reason: DISCARDED_INCOMPLETE_TOOL_CALL_REASON,
			},
		});
		expect(coordinatorEvents).not.toContain("call-abc");
		expect(stderr.lines.some((line) => line.includes("discarded-incomplete-started-tool-call"))).toBe(false);
	});

	it("can opt in to stderr output for discarded incomplete started tool calls", () => {
		const stderr = captureStderr();
		recordDiscardedIncompleteStartedToolCall(undefined, {}, { toolName: "read", callId: "call-abc" });
		expect(stderr.spy).not.toHaveBeenCalled();

		recordDiscardedIncompleteStartedToolCall(
			undefined,
			{ [CURSOR_SDK_EVENT_DEBUG_ENV]: "1", [CURSOR_SDK_EVENT_DEBUG_STDERR_ENV]: "1" },
			{ toolName: "read", callId: "call-abc" },
		);
		expect(stderr.spy).toHaveBeenCalledOnce();
		const line = stderr.lines.join("");
		expect(line.startsWith(`${CURSOR_SDK_EVENT_DEBUG_LOG_PREFIX} `)).toBe(true);
		expect(line).toContain('"event":"discarded-incomplete-started-tool-call"');
		expect(line).toContain('"toolName":"read"');
		expect(line).toContain('"callIdHash":"313d0c18"');
		expect(line).toContain(`"reason":"${DISCARDED_INCOMPLETE_TOOL_CALL_REASON}"`);
		expect(line).not.toContain("call-abc");
	});
});
