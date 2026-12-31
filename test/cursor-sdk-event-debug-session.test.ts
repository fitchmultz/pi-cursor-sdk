import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { getField } from "../src/cursor-record-utils.js";
import { CursorSdkEventDebugSink, __testUtils as sdkEventDebugTestUtils } from "../src/cursor-sdk-event-debug.js";
import { __testUtils as scopeTestUtils } from "../src/cursor-session-scope.js";
import { required } from "./helpers/required.js";

function createTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function makeSendMeta(promptText: string, turn: number) {
	return {
		mode: turn === 1 ? "bootstrap" : "incremental",
		reason: turn === 1 ? "initial" : "follow-up",
		resetAgent: false,
		bootstrap: turn === 1,
		promptText,
		imageCount: 0,
		useNativeToolReplay: true,
		bridgeEnabled: false,
		nativeReplayId: `replay-${turn}`,
		promptInputTokens: 10,
		agentMode: "agent" as const,
	};
}

describe("cursor sdk event debug session grouping", () => {
	beforeEach(() => {
		sdkEventDebugTestUtils.resetSessionDebugState();
		scopeTestUtils.reset();
	});

	afterEach(() => {
		sdkEventDebugTestUtils.resetSessionDebugState();
		scopeTestUtils.reset();
	});

	it("treats a missing pi session snapshot as optional debug data", async () => {
		const baseDir = createTempDir("pi-cursor-sdk-event-debug-missing-session-");
		const missingSessionFile = join(baseDir, "missing-session.jsonl");
		scopeTestUtils.set(baseDir, missingSessionFile);

		const sink = required(
			CursorSdkEventDebugSink.maybeCreate({
				cwd: baseDir,
				modelId: "composer-2.5",
				provider: "cursor",
				env: {
					PI_CURSOR_SDK_EVENT_DEBUG: "1",
					PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR: join(baseDir, "run"),
				},
			}),
		);
		await sink.finalize();

		const summary: unknown = JSON.parse(
			readFileSync(join(sink.artifactDir, sdkEventDebugTestUtils.ARTIFACTS.summary), "utf8"),
		);
		expect(getField(summary, "piSessionSnapshot")).toMatchObject({
			copied: false,
			sessionFile: missingSessionFile,
			reason: "session file not found at debug finalization",
		});
		expect(summary).toHaveProperty("counts.errors", 0);
	});

	it("groups multi-turn sessions and continues turn numbering across process restart", async () => {
		const baseDir = createTempDir("pi-cursor-sdk-event-debug-session-");
		const sessionFile = join(baseDir, "my-session.jsonl");
		scopeTestUtils.set(baseDir, sessionFile);
		const env = {
			PI_CURSOR_SDK_EVENT_DEBUG: "1",
			PI_CURSOR_SDK_EVENT_DEBUG_DIR: join(baseDir, "events"),
		};

		const sink1 = required(
			CursorSdkEventDebugSink.maybeCreate({ cwd: baseDir, modelId: "composer-2.5", provider: "cursor", env }),
		);
		sink1.recordSendMeta(makeSendMeta("turn-one", 1));
		await sink1.finalize();

		const sink2 = required(
			CursorSdkEventDebugSink.maybeCreate({ cwd: baseDir, modelId: "composer-2.5", provider: "cursor", env }),
		);
		sink2.recordSendMeta(makeSendMeta("turn-two", 2));
		await sink2.finalize();

		// Simulate a process restart reading the persisted session manifest.
		sdkEventDebugTestUtils.resetSessionDebugState();

		const sink3 = required(
			CursorSdkEventDebugSink.maybeCreate({ cwd: baseDir, modelId: "composer-2.5", provider: "cursor", env }),
		);
		sink3.recordSendMeta(makeSendMeta("turn-three", 3));
		await sink3.finalize();

		expect([sink1.turn, sink2.turn, sink3.turn]).toEqual([1, 2, 3]);
		expect(sink1.sessionDir).toBe(sink2.sessionDir);
		expect(sink1.sessionDir).toBe(sink3.sessionDir);
		expect(new Set([sink1.artifactDir, sink2.artifactDir, sink3.artifactDir]).size).toBe(3);

		const manifest: unknown = JSON.parse(
			readFileSync(join(required(sink1.sessionDir), sdkEventDebugTestUtils.SESSION_MANIFEST), "utf8"),
		);
		expect(manifest).toHaveProperty("sessionFile", sessionFile);
		const turns = getField(manifest, "turns");
		if (!Array.isArray(turns)) {
			throw new Error("Expected manifest turns");
		}
		expect(turns).toHaveLength(3);
		for (const [index, sink] of [sink1, sink2, sink3].entries()) {
			expect(turns[index]).toMatchObject({
				turn: index + 1,
				artifactDir: sink.artifactDir,
				summary: { turn: index + 1, artifactDir: sink.artifactDir },
			});
		}
		const readPrompt = (sink: CursorSdkEventDebugSink): unknown =>
			JSON.parse(readFileSync(join(sink.artifactDir, sdkEventDebugTestUtils.ARTIFACTS.metadata), "utf8"));
		expect(readPrompt(sink1)).toHaveProperty("send.promptText", "turn-one");
		expect(readPrompt(sink2)).toHaveProperty("send.promptText", "turn-two");
		expect(readPrompt(sink3)).toHaveProperty("send.promptText", "turn-three");
	});

	it("finalizes the captured session file even if another session binds before finalization", async () => {
		const root = createTempDir("pi-cursor-debug-binding-");
		const sessionA = join(root, "parent.jsonl");
		const sessionB = join(root, "child.jsonl");
		writeFileSync(sessionA, "parent journal\n");
		writeFileSync(sessionB, "child journal\n");
		scopeTestUtils.set(root, sessionA);

		const sink = required(
			CursorSdkEventDebugSink.maybeCreate({
				cwd: root,
				modelId: "gpt-5.5",
				provider: "cursor",
				env: { PI_CURSOR_SDK_EVENT_DEBUG: "1", PI_CURSOR_SDK_EVENT_DEBUG_DIR: join(root, "events") },
			}),
		);
		scopeTestUtils.set(root, sessionB);
		await sink.finalize();

		expect(readFileSync(join(sink.artifactDir, sdkEventDebugTestUtils.ARTIFACTS.piSessionSnapshot), "utf8")).toBe(
			"parent journal\n",
		);
		const manifest: unknown = JSON.parse(
			readFileSync(join(required(sink.sessionDir), sdkEventDebugTestUtils.SESSION_MANIFEST), "utf8"),
		);
		expect(manifest).toHaveProperty("sessionFile", sessionA);
		expect(manifest).toHaveProperty("turns[0].summary.sessionFile", sessionA);
	});

	it("keeps pinned run dirs isolated from session grouping and clears stale artifacts on reuse", async () => {
		const artifactDir = createTempDir("pi-cursor-sdk-event-debug-pinned-");
		const env = {
			PI_CURSOR_SDK_EVENT_DEBUG: "1",
			PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR: artifactDir,
		};

		const sink1 = required(
			CursorSdkEventDebugSink.maybeCreate({ cwd: "/repo", modelId: "composer-2.5", provider: "cursor", env }),
		);
		expect(sink1.pinnedRun).toBe(true);
		expect(sink1.sessionDir).toBeUndefined();
		expect(sink1.turn).toBeUndefined();
		sink1.recordPiStreamEvent({ type: "text_delta", delta: "first-run" });
		await sink1.finalize();
		expect(readFileSync(join(artifactDir, sdkEventDebugTestUtils.ARTIFACTS.piStreamEvents), "utf8")).toContain(
			"first-run",
		);

		const sink2 = required(
			CursorSdkEventDebugSink.maybeCreate({ cwd: "/repo", modelId: "composer-2.5", provider: "cursor", env }),
		);
		sink2.recordPiStreamEvent({ type: "text_delta", delta: "second-run" });
		await sink2.finalize();

		const piStreamEvents = readFileSync(join(artifactDir, sdkEventDebugTestUtils.ARTIFACTS.piStreamEvents), "utf8");
		expect(piStreamEvents).toContain("second-run");
		expect(piStreamEvents).not.toContain("first-run");
		expect(JSON.parse(readFileSync(join(artifactDir, sdkEventDebugTestUtils.ARTIFACTS.summary), "utf8"))).toMatchObject(
			{
				counts: { piStream: { text_delta: 1 } },
			},
		);
	});
});
