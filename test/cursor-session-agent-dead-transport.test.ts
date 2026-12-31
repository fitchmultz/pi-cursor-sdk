import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimCursorLocalAgent } from "../src/cursor-local-agent-ownership.js";
import { acquireSessionCursorAgent, __testUtils as sessionAgentTestUtils } from "../src/cursor-session-agent.js";
import {
	createSequentialAgentFactory,
	makeAcquireParams,
	resetSessionAgentTestState,
	teardownSessionAgentTestState,
} from "./helpers/cursor-session-agent-fixture.js";

describe("cursor-session-agent dead transport", () => {
	beforeEach(() => {
		resetSessionAgentTestState();
	});

	afterEach(async () => {
		await teardownSessionAgentTestState();
	});

	it("bounds disposal of a dead-transport agent so the next acquire recreates instead of hanging", async () => {
		const hangingDispose = vi.fn<() => Promise<void>>().mockReturnValue(new Promise<never>(() => {}));
		const createAgent = createSequentialAgentFactory((index) =>
			index === 1 ? { [Symbol.asyncDispose]: hangingDispose } : {},
		);
		const params = makeAcquireParams({ createAgent });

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
