import type { AgentOptions, SDKAgent } from "@cursor/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { claimCursorLocalAgent } from "../src/cursor-local-agent-ownership.js";
import { __testUtils as resumeTestUtils } from "../src/cursor-session-agent-resume.js";
import { acquireSessionCursorAgent, __testUtils as sessionAgentTestUtils } from "../src/cursor-session-agent.js";
import { __testUtils as cursorSessionScopeTestUtils } from "../src/cursor-session-scope.js";
import { installCursorSessionStoreMock } from "./helpers/cursor-session-store.js";
import { asMockSdkAgent } from "./helpers/sdk-fixtures.js";

describe("cursor-session-agent dead transport", () => {
	beforeEach(async () => {
		installCursorSessionStoreMock();
		cursorSessionScopeTestUtils.reset();
		resumeTestUtils.reset();
		await sessionAgentTestUtils.disposeAllSessionCursorAgents();
		vi.clearAllMocks();
	});

	it("bounds disposal of a dead-transport agent so the next acquire recreates instead of hanging", async () => {
		const hangingDispose = vi.fn<() => Promise<void>>().mockReturnValue(new Promise<never>(() => {}));
		const secondDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const createAgent = vi
			.fn<(options?: AgentOptions) => Promise<SDKAgent>>()
			.mockResolvedValueOnce(asMockSdkAgent({ agentId: "agent-1", [Symbol.asyncDispose]: hangingDispose }))
			.mockResolvedValueOnce(asMockSdkAgent({ agentId: "agent-2", [Symbol.asyncDispose]: secondDispose }));
		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};

		const first = await acquireSessionCursorAgent(params);
		vi.useFakeTimers();
		try {
			sessionAgentTestUtils.invalidateSessionAgent(first.scopeKey, { deadTransport: true });
			const acquire = acquireSessionCursorAgent(params);
			await vi.advanceTimersByTimeAsync(3000);
			const second = await acquire;
			expect(second.created).toBe(true);
			expect(second.agent).not.toBe(first.agent);
			expect(hangingDispose).toHaveBeenCalledTimes(1);
			// A timed-out disposal is not proof of closure, so the exact agent stays claimed.
			expect(claimCursorLocalAgent(first.storeIdentity, first.agent.agentId)).toBeUndefined();
		} finally {
			vi.useRealTimers();
		}
	});
});
