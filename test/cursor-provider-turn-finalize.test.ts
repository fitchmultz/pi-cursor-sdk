import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { assert, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalAgentStore, Run, RunResult, SDKAgent } from "@cursor/sdk";
import { CursorSdkTurnCoordinator } from "../src/cursor-provider-turn-coordinator.js";
import type { StartedCursorProviderTurn } from "../src/cursor-provider-turn-types.js";
import { CursorSdkEventDebugSink } from "../src/cursor-sdk-event-debug.js";
import { CLOUD_LIFECYCLE_ENTRY_TYPE } from "../shared/cursor-cloud-lifecycle-constants.mjs";
import { __testUtils as cloudLifecycleJournalTestUtils } from "../src/cursor-cloud-lifecycle-journal.js";
import {
	__testUtils as cloudLifecycleTestUtils,
	captureCursorCloudLifecycleRecorder,
	recordCursorCloudLifecycleRun,
	registerCursorCloudLifecycleLedger,
} from "../src/cursor-cloud-lifecycle.js";
import { collectCursorCloudRunReport } from "../src/cursor-cloud-reporting.js";
import { createProviderTestTurnUsage } from "./helpers/cursor-provider-ownership.js";
import { createPiHarness, makeAssistantMessage, makeModel } from "./helpers/pi-harness.js";
import { asMockCursorRun, asMockSdkAgent } from "./helpers/sdk-fixtures.js";

const CLOUD_AGENT_ID = "bc-00000000-0000-0000-0000-000000000001";

const { createAgentPlatform, loadLatest, saveCachedContextWindow } = vi.hoisted(() => ({
	createAgentPlatform: vi.fn<
		(options: { workspaceRef: string; localStore?: LocalAgentStore }) => Promise<{
			checkpointStore: { loadLatest: (agentId: string) => Promise<{ tokenDetails?: { maxTokens?: number } } | null> };
		}>
	>(),
	loadLatest: vi.fn<(agentId: string) => Promise<{ tokenDetails?: { maxTokens?: number } } | null>>(),
	saveCachedContextWindow: vi.fn<(modelId: string, maxTokens: number) => void>(),
}));

vi.mock("../src/cursor-sdk-runtime.js", () => ({
	loadCursorSdk: vi.fn<() => Promise<{ createAgentPlatform: typeof createAgentPlatform }>>(async () => ({
		createAgentPlatform,
	})),
}));

vi.mock("../src/context-window-cache.js", () => ({
	getCheckpointContextWindow: (checkpoint: unknown) => {
		if (typeof checkpoint !== "object" || checkpoint === null || !("tokenDetails" in checkpoint)) {
			return;
		}
		const details = checkpoint.tokenDetails;
		return typeof details === "object" &&
			details !== null &&
			"maxTokens" in details &&
			typeof details.maxTokens === "number"
			? details.maxTokens
			: undefined;
	},
	saveCachedContextWindow,
}));

import { awaitFinalizeCursorRunOutcome, cacheSdkContextWindow } from "../src/cursor-provider-turn-finalize.js";

const debugTempDirs: string[] = [];

function createTestDebugSink(): CursorSdkEventDebugSink {
	const dir = mkdtempSync(join(tmpdir(), "cursor-turn-finalize-debug-"));
	debugTempDirs.push(dir);
	const sink = CursorSdkEventDebugSink.maybeCreate({
		cwd: process.cwd(),
		modelId: "composer-2.5",
		provider: "cursor",
		env: { PI_CURSOR_SDK_EVENT_DEBUG: "1", PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR: dir },
	});
	if (!sink) {
		throw new Error("Expected CursorSdkEventDebugSink to initialize");
	}
	return sink;
}

function makeCloudPrepared(pi: ReturnType<typeof createPiHarness>, agent: SDKAgent): StartedCursorProviderTurn {
	const model = makeModel("composer-2.5");
	const turnCoordinator = new CursorSdkTurnCoordinator({
		stream: createAssistantMessageEventStream(),
		partial: makeAssistantMessage(),
		cwd: process.cwd(),
		useNativeToolReplay: false,
		nativeReplayId: "replay-1",
		textDeltas: [],
	});
	return {
		execution: "conversation",
		usage: createProviderTestTurnUsage(),
		recordCloudLifecycle: captureCursorCloudLifecycleRecorder(pi),
		runtimeTarget: "cloud",
		agent,
		cwd: process.cwd(),
		payload: { text: "hello" },
		meta: {
			sendPlan: {
				mode: "bootstrap",
				resetAgent: false,
				reason: "initial",
			},
			prompt: { text: "hello", images: [] },
			bootstrap: true,
			promptInputTokens: 1,
			useNativeToolReplay: false,
			bridgeEnabled: false,
			nativeReplayId: "replay-1",
			agentMode: "agent",
			modelSelection: { id: model.id },
		},
		contextWindowAgentId: CLOUD_AGENT_ID,
		textDeltas: [],
		restoreCursorSdkOutputFilter: () => {},
		lifecycle: {
			trackRunCompletion: () => {},
			commitSend: () => undefined,
			abandon: async () => {},
			dispose: async () => {},
		},
		runtime: {
			kind: "direct",
			turnCoordinator,
		},
	};
}

describe("awaitFinalizeCursorRunOutcome", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		cloudLifecycleTestUtils.reset();
		cloudLifecycleJournalTestUtils.reset();
		cloudLifecycleJournalTestUtils.setDurableWriter(() => true);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		for (const dir of debugTempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("records successful telemetry enrichment before isolated debug formatting work", async () => {
		const apiKey = "secret-cursor-key";
		const pi = createPiHarness();
		registerCursorCloudLifecycleLedger(pi);
		const listArtifacts = vi.fn<SDKAgent["listArtifacts"]>().mockResolvedValue([
			{ path: "artifacts/report.txt", sizeBytes: -1, updatedAt: "now" },
			{ path: "valid.txt", sizeBytes: 1, updatedAt: "now" },
		]);
		const agent = asMockSdkAgent({ agentId: CLOUD_AGENT_ID, listArtifacts });
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
		const sdkEventDebug = createTestDebugSink();
		const recordWaitResultSpy = vi.spyOn(sdkEventDebug, "recordWaitResult").mockImplementation(() => {
			throw new Error(`Bearer ${apiKey}`);
		});
		vi.spyOn(sdkEventDebug, "captureRunArtifacts").mockRejectedValue(new Error(`Bearer ${apiKey}`));
		const recordProviderEventSpy = vi.spyOn(sdkEventDebug, "recordProviderEvent").mockImplementation(() => {
			throw new Error(`Bearer ${apiKey}`);
		});
		const recordErrorSpy = vi.spyOn(sdkEventDebug, "recordError").mockImplementation(() => {});

		try {
			const finalized = await awaitFinalizeCursorRunOutcome({
				run: asMockCursorRun({
					id: "run-1",
					agentId: CLOUD_AGENT_ID,
					status: "finished",
					wait: vi.fn<Run["wait"]>(),
				}),
				prepared: makeCloudPrepared(pi, agent),
				cursorAgentMessageOffset: undefined,
				modelId: "composer-2.5",
				waitResult: { id: "run-1", status: "finished", result: "cloud done" },
				resolvedApiKey: apiKey,
				sdkEventDebug,
			});

			expect(finalized.outcome.kind).toBe("finished");
			expect(finalized.displayOnlyTraceBlock).toContain("valid.txt (1 byte");
			expect(finalized.displayOnlyTraceBlock).not.toContain("artifacts/report.txt");
			const boundaryReport = await collectCursorCloudRunReport({
				agent: {
					...asMockSdkAgent({ agentId: CLOUD_AGENT_ID }),
					listArtifacts: vi.fn<() => Promise<unknown>>().mockResolvedValue([
						{ path: "artifacts/report.txt", sizeBytes: { bad: true }, updatedAt: "now" },
						{ path: "valid.txt", sizeBytes: 1, updatedAt: "now" },
					]),
				},
				run: asMockCursorRun({ id: "run-1", agentId: CLOUD_AGENT_ID, status: "finished", wait: vi.fn<Run["wait"]>() }),
				waitResult: { id: "run-1", status: "finished", result: "cloud done" },
				apiKey,
			});
			expect(boundaryReport.artifacts).toEqual([{ path: "valid.txt", sizeBytes: 1, updatedAt: "now" }]);
			expect(pi.appendEntry).toHaveBeenCalledTimes(1);
			expect(pi.appendEntry).toHaveBeenCalledWith(
				CLOUD_LIFECYCLE_ENTRY_TYPE,
				expect.objectContaining({
					agentId: CLOUD_AGENT_ID,
					runId: "run-1",
				}),
			);
			expect(pi.appendEntry.mock.invocationCallOrder[0]).toBeGreaterThan(
				listArtifacts.mock.invocationCallOrder[0] ?? 0,
			);
			expect(pi.appendEntry.mock.invocationCallOrder[0]).toBeLessThan(
				recordProviderEventSpy.mock.invocationCallOrder[0] ?? Infinity,
			);
			expect(pi.appendEntry.mock.invocationCallOrder[0]).toBeLessThan(
				recordWaitResultSpy.mock.invocationCallOrder[0] ?? Infinity,
			);
			expect(recordErrorSpy).toHaveBeenCalledTimes(1);
			const error = recordErrorSpy.mock.calls[0]?.[1];
			assert.instanceOf(error, Error);
			expect(error.message).toContain("Bearer [redacted]");
			expect(error.message).not.toContain(apiKey);
		} finally {
			fetchSpy.mockRestore();
		}
	});

	it("retains the send-phase lifecycle record when cloud wait throws", async () => {
		const pi = createPiHarness();
		registerCursorCloudLifecycleLedger(pi);
		const listArtifacts = vi.fn<SDKAgent["listArtifacts"]>();
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		const sdkEventDebug = createTestDebugSink();
		const recordProviderEventSpy = vi.spyOn(sdkEventDebug, "recordProviderEvent").mockImplementation(() => {});
		recordCursorCloudLifecycleRun({ agentId: CLOUD_AGENT_ID, runId: "run-throw", branches: [] });
		const wait = vi.fn<() => Promise<RunResult>>(async () => {
			expect(pi.appendEntry).toHaveBeenCalledTimes(1);
			throw new Error("wait failed");
		});

		await expect(
			awaitFinalizeCursorRunOutcome({
				run: asMockCursorRun({ id: "run-throw", agentId: CLOUD_AGENT_ID, status: "running", wait }),
				prepared: makeCloudPrepared(pi, asMockSdkAgent({ agentId: CLOUD_AGENT_ID, listArtifacts })),
				cursorAgentMessageOffset: undefined,
				modelId: "composer-2.5",
				sdkEventDebug,
			}),
		).rejects.toThrow("wait failed");

		expect(pi.appendEntry).toHaveBeenCalledWith(
			CLOUD_LIFECYCLE_ENTRY_TYPE,
			expect.objectContaining({
				agentId: CLOUD_AGENT_ID,
				runId: "run-throw",
			}),
		);
		expect(listArtifacts).not.toHaveBeenCalled();
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(recordProviderEventSpy).not.toHaveBeenCalled();
	});

	it("keeps successful telemetry enrichment best-effort after the send-phase record", async () => {
		const pi = createPiHarness();
		pi.appendEntry.mockImplementationOnce(() => {
			throw new Error("enriched ledger unavailable");
		});
		registerCursorCloudLifecycleLedger(pi);

		const finalized = await awaitFinalizeCursorRunOutcome({
			run: asMockCursorRun({ id: "run-1", agentId: CLOUD_AGENT_ID, status: "finished", wait: vi.fn<Run["wait"]>() }),
			prepared: makeCloudPrepared(pi, asMockSdkAgent({ agentId: CLOUD_AGENT_ID })),
			cursorAgentMessageOffset: undefined,
			modelId: "composer-2.5",
			waitResult: { id: "run-1", status: "finished", result: "done" },
		});

		expect(finalized.outcome.kind).toBe("finished");
		expect(pi.appendEntry).toHaveBeenCalledTimes(1);
	});
});

describe("cacheSdkContextWindow", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		createAgentPlatform.mockResolvedValue({ checkpointStore: { loadLatest } });
		loadLatest.mockResolvedValue({ tokenDetails: { maxTokens: 200_000 } });
	});

	it.each([
		["/repo/session-cwd", { workspaceRef: "/repo/session-cwd", scopedWorkspaceRef: "/repo/session-cwd" }],
		[undefined, undefined],
	] as const)("opens the Cursor SDK platform with cwd %j", async (cwd, platformOptions) => {
		await cacheSdkContextWindow("agent-1", "composer-2.5", cwd);

		expect(createAgentPlatform).toHaveBeenCalledWith(platformOptions);
		expect(loadLatest).toHaveBeenCalledWith("agent-1");
		expect(saveCachedContextWindow).toHaveBeenCalledWith("composer-2.5", 200_000);
	});
});
