import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	asMockCursorRun,
	asMockSdkAgent,
	collectEvents,
	createPiHarness,
	makeContext,
	makeModel,
	mockedCreate,
	resetCursorProviderTestState,
} from "./helpers/cursor-provider-harness.js";
import {
	CURSOR_SESSION_AGENT_LINEAGE_ENTRY_TYPE,
	registerCursorSessionAgentLineage,
	__testUtils as lineageTestUtils,
} from "../src/cursor-session-agent-lineage.js";
import { __testUtils as sessionAgentTestUtils } from "../src/cursor-session-agent.js";
import { registerCursorSessionScope } from "../src/cursor-session-scope.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";

import type { Run, RunResult, SDKAgent } from "@cursor/sdk";

function successfulAgent(agentId: string) {
	return asMockSdkAgent({
		agentId,
		send: vi.fn<SDKAgent["send"]>().mockResolvedValue(
			asMockCursorRun({
				id: `run-${agentId}`,
				agentId,
				status: "finished",
				wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({
					id: `run-${agentId}`,
					status: "finished",
					result: "done",
				}),
			}),
		),
	});
}

describe("cursor provider lineage", () => {
	beforeEach(async () => {
		await resetCursorProviderTestState();
		lineageTestUtils.reset();
	});

	it("appends two distinct successfully sent local agent IDs for one native pi session", async () => {
		const pi = createPiHarness();
		registerCursorSessionScope(pi);
		registerCursorSessionAgentLineage(pi);
		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionId: vi.fn<() => string>(() => "session-1"),
				getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
				getEntries: vi.fn<() => []>(() => []),
			},
		});
		mockedCreate.mockResolvedValueOnce(successfulAgent("agent-1")).mockResolvedValueOnce(successfulAgent("agent-2"));

		await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		await sessionAgentTestUtils.resetSessionCursorAgent();
		await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));
		expect(pi.appendEntry.mock.calls).toEqual([
			[
				CURSOR_SESSION_AGENT_LINEAGE_ENTRY_TYPE,
				expect.objectContaining({ agentId: "agent-1", sessionId: "session-1" }),
			],
			[
				CURSOR_SESSION_AGENT_LINEAGE_ENTRY_TYPE,
				expect.objectContaining({ agentId: "agent-2", sessionId: "session-1" }),
			],
		]);
	});

	it("does not record an acquired local agent when abort prevents Agent.send", async () => {
		const pi = createPiHarness();
		registerCursorSessionScope(pi);
		registerCursorSessionAgentLineage(pi);
		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionId: vi.fn<() => string>(() => "session-1"),
				getSessionFile: vi.fn<() => string>(() => "/tmp/session.jsonl"),
				getEntries: vi.fn<() => []>(() => []),
			},
		});
		const controller = new AbortController();
		const send = vi.fn<() => Promise<Run>>();
		mockedCreate.mockImplementationOnce(async () => {
			controller.abort();
			return asMockSdkAgent({ agentId: "agent-unused", send });
		});

		await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key", signal: controller.signal }));

		expect(send).not.toHaveBeenCalled();
		expect(pi.appendEntry).not.toHaveBeenCalled();
	});
});
