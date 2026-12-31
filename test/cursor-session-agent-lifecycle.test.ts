import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerCursorSessionAgentLifecycle } from "../src/cursor-session-agent-lifecycle.js";
import { acquireSessionCursorAgent, __testUtils as sessionAgentTestUtils } from "../src/cursor-session-agent.js";
import { __testUtils as cursorSessionScopeTestUtils, registerCursorSessionScope } from "../src/cursor-session-scope.js";
import {
	createSequentialAgentFactory,
	DEFAULT_AGENT_CWD,
	DEFAULT_AGENT_SCOPE_KEY,
	makeAcquireParams,
	resetSessionAgentTestState,
	teardownSessionAgentTestState,
} from "./helpers/cursor-session-agent-fixture.js";
import { createEventHarness } from "./helpers/pi-harness.js";

describe("cursor-session-agent lifecycle", () => {
	beforeEach(() => {
		resetSessionAgentTestState();
	});

	afterEach(async () => {
		await teardownSessionAgentTestState();
	});

	it.each(["session_compact", "session_before_tree"] as const)(
		"invalidates and recreates the session agent on %s",
		async (event) => {
			const createAgent = createSequentialAgentFactory();
			const pi = createEventHarness();
			registerCursorSessionAgentLifecycle(pi);
			await pi.runSessionStart({
				cwd: DEFAULT_AGENT_CWD,
				sessionManager: { getSessionFile: () => DEFAULT_AGENT_SCOPE_KEY },
			});
			const params = makeAcquireParams({ createAgent });

			const first = await acquireSessionCursorAgent(params);
			if (event === "session_compact") {
				await pi.runSessionCompact();
			} else {
				await pi.runSessionBeforeTree();
			}
			const second = await acquireSessionCursorAgent(params);

			expect(first.agent).not.toBe(second.agent);
			expect(createAgent).toHaveBeenCalledTimes(2);
			expect(first.agent[Symbol.asyncDispose]).toHaveBeenCalledTimes(1);
		},
	);

	it("resets the scoped session agent immediately when session_tree fires", async () => {
		const createAgent = createSequentialAgentFactory();
		const pi = createEventHarness();
		registerCursorSessionAgentLifecycle(pi);
		await pi.runSessionStart({
			cwd: DEFAULT_AGENT_CWD,
			sessionManager: { getSessionFile: () => DEFAULT_AGENT_SCOPE_KEY },
		});
		const first = await acquireSessionCursorAgent(makeAcquireParams({ createAgent }));

		expect(sessionAgentTestUtils.getSessionCursorAgentPoolState(DEFAULT_AGENT_SCOPE_KEY).status).toBe("ready");
		await pi.runSessionTree();
		expect(sessionAgentTestUtils.getSessionCursorAgentPoolState(DEFAULT_AGENT_SCOPE_KEY).status).toBe("empty");
		expect(first.agent[Symbol.asyncDispose]).toHaveBeenCalledTimes(1);
	});

	it("allows reacquiring a session agent after reload session_shutdown", async () => {
		const createAgent = createSequentialAgentFactory();
		const pi = createEventHarness();
		registerCursorSessionAgentLifecycle(pi);
		await pi.runSessionStart({
			cwd: DEFAULT_AGENT_CWD,
			sessionManager: { getSessionFile: () => DEFAULT_AGENT_SCOPE_KEY },
		});
		const params = makeAcquireParams({ createAgent });
		const first = await acquireSessionCursorAgent(params);

		await pi.runSessionShutdown({ reason: "reload" });
		const second = await acquireSessionCursorAgent(params);

		expect(first.agent).not.toBe(second.agent);
		expect(createAgent).toHaveBeenCalledTimes(2);
		expect(first.agent[Symbol.asyncDispose]).toHaveBeenCalledTimes(1);
	});

	it("allows reacquiring after terminal shutdown when fileless session id changes", async () => {
		const createAgent = createSequentialAgentFactory();
		const pi = createEventHarness();
		registerCursorSessionScope(pi);
		registerCursorSessionAgentLifecycle(pi);
		const params = makeAcquireParams({ createAgent });

		await pi.runSessionStart({
			cwd: DEFAULT_AGENT_CWD,
			sessionManager: { getSessionFile: () => undefined, getSessionId: () => "ephemeral-a" },
		});
		const first = await acquireSessionCursorAgent(params);
		expect(first.poolKey.split("\0")[0]).toBe(
			`${cursorSessionScopeTestUtils.EPHEMERAL_SESSION_SCOPE_PREFIX}ephemeral-a`,
		);

		await pi.runSessionShutdown({ reason: "new" });
		await pi.runSessionStart({
			cwd: DEFAULT_AGENT_CWD,
			sessionManager: { getSessionFile: () => undefined, getSessionId: () => "ephemeral-b" },
		});
		const second = await acquireSessionCursorAgent(params);

		expect(second.poolKey.split("\0")[0]).toBe(
			`${cursorSessionScopeTestUtils.EPHEMERAL_SESSION_SCOPE_PREFIX}ephemeral-b`,
		);
		expect(first.agent).not.toBe(second.agent);
		expect(createAgent).toHaveBeenCalledTimes(2);
		expect(first.agent[Symbol.asyncDispose]).toHaveBeenCalledTimes(1);
	});

	it("allows reacquiring after terminal shutdown when a session file is resumed", async () => {
		const createAgent = createSequentialAgentFactory();
		const pi = createEventHarness();
		registerCursorSessionScope(pi);
		registerCursorSessionAgentLifecycle(pi);
		const params = makeAcquireParams({ createAgent });

		await pi.runSessionStart({
			cwd: DEFAULT_AGENT_CWD,
			sessionManager: { getSessionFile: () => "/tmp/sessions/session-a.jsonl" },
		});
		const first = await acquireSessionCursorAgent(params);

		await pi.runSessionShutdown({ reason: "resume" });
		await pi.runSessionStart({
			cwd: DEFAULT_AGENT_CWD,
			sessionManager: { getSessionFile: () => "/tmp/sessions/session-b.jsonl" },
		});
		const second = await acquireSessionCursorAgent(params);

		await pi.runSessionShutdown({ reason: "resume" });
		await pi.runSessionStart({
			cwd: DEFAULT_AGENT_CWD,
			sessionManager: { getSessionFile: () => "/tmp/sessions/session-a.jsonl" },
		});
		const resumed = await acquireSessionCursorAgent(params);

		expect(first.poolKey.split("\0")[0]).toBe("/tmp/sessions/session-a.jsonl");
		expect(second.poolKey.split("\0")[0]).toBe("/tmp/sessions/session-b.jsonl");
		expect(resumed.poolKey.split("\0")[0]).toBe("/tmp/sessions/session-a.jsonl");
		expect(resumed.agent).not.toBe(first.agent);
		expect(createAgent).toHaveBeenCalledTimes(3);
		expect(first.agent[Symbol.asyncDispose]).toHaveBeenCalledTimes(1);
		expect(second.agent[Symbol.asyncDispose]).toHaveBeenCalledTimes(1);
	});
});
