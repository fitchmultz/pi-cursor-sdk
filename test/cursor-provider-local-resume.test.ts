import { Type } from "typebox";
import type { Run, RunResult, SDKAgent } from "@cursor/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	asMockCursorRun,
	asMockSdkAgent,
	collectEvents,
	collectThinkingDeltas,
	createTestToolInfo,
	getDoneEvent,
	makeAssistantMessage,
	makeContext,
	makeModel,
	mockCreatedAgent,
	mockedCreate,
	mockedResume,
	registerBridgeForProviderTest,
	registerNativeToolDisplayForTest,
	resetCursorProviderTestState,
	sdkUserMessageText,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { __testUtils as cursorSessionScopeTestUtils } from "../src/cursor-session-scope.js";
import { getRegisteredCursorPiToolBridge } from "../src/cursor-pi-tool-bridge.js";
import { __testUtils as resumeTestUtils } from "../src/cursor-session-agent-resume.js";
import { computeCursorContextFingerprint } from "../src/context.js";

describe("streamCursor local resume", () => {
	beforeEach(async () => {
		await resetCursorProviderTestState();
		vi.stubEnv("PI_CURSOR_LOCAL_RESUME", "1");
	});
	afterEach(() => vi.unstubAllEnvs());

	function mockReplacementAgent() {
		const send = vi.fn<() => Promise<Run>>().mockResolvedValue(
			asMockCursorRun({
				id: "run-new",
				agentId: "agent-new",
				status: "finished",
				wait: vi
					.fn<() => Promise<RunResult>>()
					.mockResolvedValue({ id: "run-new", status: "finished", result: "done" }),
			}),
		);
		mockCreatedAgent({ agentId: "agent-new", send });
		return send;
	}

	function seedResumeHandle(
		scopeKey: string,
		contextFingerprint = "{}",
		agentId = "agent-old",
		incrementalSendCount = 0,
	): void {
		cursorSessionScopeTestUtils.set(process.cwd(), scopeKey);
		// Historical handle bytes for this fixture, independent of the current pool-key builder.
		const poolKey = [
			scopeKey,
			process.cwd(),
			'{"id":"gpt-5.5","params":[{"id":"context","value":"1m"},{"id":"fast","value":"false"},{"id":"reasoning","value":"none"}]}',
			"all",
			'{"autoReview":false,"sandboxEnabled":false}',
			"http1:default",
			"62af8704764faf8e",
			getRegisteredCursorPiToolBridge()?.getToolSurfaceSignature() ?? "bridge:absent",
		].join("\0");
		resumeTestUtils.set({
			scopeKey,
			sessionFile: scopeKey,
			cwd: process.cwd(),
			branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
			compactionGeneration: 0,
			activeHandle: {
				version: 2,
				storeIdentity: { version: 1, stateRoot: "/tmp/cursor-sdk-state/workspace" },
				runtime: "local",
				agentId,
				scopeKey,
				sessionFile: scopeKey,
				cwd: process.cwd(),
				poolKey,
				branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
				compactionGeneration: 0,
				sendState: { bootstrapped: true, contextFingerprint, incrementalSendCount },
				createdAt: "2026-07-07T00:00:00.000Z",
			},
		});
	}

	it("resumes with current bridge MCP and bootstraps the current Pi transcript", async () => {
		registerBridgeForProviderTest({
			active: ["mcp", "subagent"],
			tools: [
				createTestToolInfo("mcp", Type.Object({}), "Call an MCP server"),
				createTestToolInfo("subagent", Type.Object({}), "Delegate to a pi subagent"),
			],
		});
		const priorContext = makeContext();
		const resumedContext = makeContext([
			...priorContext.messages,
			makeAssistantMessage("Prior answer"),
			{ role: "user", content: "Follow up", timestamp: 3 },
		]);
		const mockSend = vi.fn<SDKAgent["send"]>().mockImplementation(async (message) =>
			asMockCursorRun({
				id: "run-resumed",
				agentId: "agent-old",
				status: "finished",
				wait: vi
					.fn<() => Promise<RunResult>>()
					.mockResolvedValue({ id: "run-resumed", status: "finished", result: sdkUserMessageText(message) ?? "" }),
			}),
		);
		mockedResume.mockResolvedValueOnce(asMockSdkAgent({ agentId: "agent-old", send: mockSend }));
		seedResumeHandle("/tmp/resume-bridge-session.jsonl", computeCursorContextFingerprint(priorContext));

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), resumedContext, { apiKey: "test-key" }));

		expect(mockedCreate).not.toHaveBeenCalled();
		expect(mockedResume).toHaveBeenCalledTimes(1);
		expect(mockedResume.mock.calls[0]?.[0]).toBe("agent-old");
		expect(mockedResume.mock.calls[0]?.[1]).toMatchObject({
			mcpServers: { pi_tools: { type: "http" } },
		});
		const prompt = sdkUserMessageText(mockSend.mock.calls[0]?.[0]);
		expect(prompt).toContain("User: Follow up");
		expect(prompt).toContain("User: Hello");
		expect(prompt).toContain(
			"prefer matching exposed pi__* tools using their listed names, schemas, and prompt guidelines",
		);
	});

	it.each([
		{
			reason: "incremental_threshold",
			fingerprint: (context: ReturnType<typeof makeContext>) => computeCursorContextFingerprint(context),
			count: 20,
		},
		{ reason: "context_divergence", fingerprint: () => "stale-context", count: 0 },
	])(
		"replaces a resumed agent with Agent.create for $reason while preserving resume persistence",
		async ({ fingerprint, count }) => {
			const context = makeContext();
			const oldDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
			mockedResume.mockResolvedValueOnce(
				asMockSdkAgent({
					agentId: "agent-old",
					send: vi.fn<SDKAgent["send"]>(),
					[Symbol.asyncDispose]: oldDispose,
				}),
			);
			const newSend = mockReplacementAgent();
			seedResumeHandle(`/tmp/reset-${count}.jsonl`, fingerprint(context), "agent-old", count);

			await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), context, { apiKey: "test-key" }));

			expect(mockedResume).toHaveBeenCalledTimes(1);
			expect(oldDispose).toHaveBeenCalledTimes(1);
			expect(mockedCreate).toHaveBeenCalledTimes(1);
			expect(newSend).toHaveBeenCalledTimes(1);
			expect(resumeTestUtils.stateFor(`/tmp/reset-${count}.jsonl`)?.pendingPublication).toMatchObject({
				agentId: "agent-new",
			});
		},
	);

	it("does not pass a crafted cloud agent ID to local Agent.resume", async () => {
		mockReplacementAgent();
		seedResumeHandle("/tmp/reject-cloud-resume-session.jsonl", "{}", "bc-cloud-agent");

		await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

		expect(mockedResume).not.toHaveBeenCalled();
		expect(mockedCreate).toHaveBeenCalledTimes(1);
	});

	it.each([false, true])(
		"shows the resume fallback note only on the affected turn (native replay=%s)",
		async (live) => {
			if (live) {
				vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
				await registerNativeToolDisplayForTest([]);
			}
			mockedResume.mockRejectedValueOnce(new Error("Agent agent-old not found"));
			mockReplacementAgent();
			seedResumeHandle("/tmp/resume-session.jsonl");

			const options = { apiKey: "test-key" };
			const events = await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), options));
			const followUpEvents = await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), options));

			expect(mockedResume).toHaveBeenCalledOnce();
			expect(mockedCreate).toHaveBeenCalledOnce();
			const note = "Could not resume prior Cursor agent";
			expect(collectThinkingDeltas(events)).toContain(note);
			expect(JSON.stringify(getDoneEvent(events).message.content)).not.toContain(note);
			expect(collectThinkingDeltas(followUpEvents)).not.toContain(note);
		},
	);
});
