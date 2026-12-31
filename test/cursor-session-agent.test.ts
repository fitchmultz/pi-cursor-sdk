import { toNamespacedPath } from "node:path";
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vitest";
import {
	acquireSessionCursorAgent,
	MAX_COMPLETED_INCREMENTAL_SENDS_BEFORE_REBOOTSTRAP,
	planCursorSessionSend,
	__testUtils as sessionAgentTestUtils,
} from "../src/cursor-session-agent.js";
import { __testUtils as cursorSessionScopeTestUtils } from "../src/cursor-session-scope.js";
import { buildCursorSessionStateRoot } from "../src/cursor-session-store.js";
import {
	createBlockingGate,
	createSequentialAgentFactory,
	DEFAULT_AGENT_CWD,
	DEFAULT_AGENT_SCOPE_KEY,
	makeAcquireParams,
	resetSessionAgentTestState,
	teardownSessionAgentTestState,
	type CreateSessionAgentFn,
} from "./helpers/cursor-session-agent-fixture.js";
import { sessionStoreBackedBy } from "./helpers/cursor-session-store.js";
import { makeContext } from "./helpers/pi-harness.js";
import { required } from "./helpers/required.js";
import { asMockSdkAgent } from "./helpers/sdk-fixtures.js";

type Agent = Awaited<ReturnType<CreateSessionAgentFn>>;

describe("cursor-session-agent", () => {
	let storeMock: ReturnType<typeof resetSessionAgentTestState>;

	beforeEach(() => {
		storeMock = resetSessionAgentTestState();
	});

	afterEach(async () => {
		await teardownSessionAgentTestState();
	});

	it("passes one session-scoped store through Agent.create and disposes it with the pooled agent", async () => {
		const scopeKey = "/tmp/sessions/store-session.jsonl";
		cursorSessionScopeTestUtils.set(DEFAULT_AGENT_CWD, scopeKey);
		const createAgent = createSequentialAgentFactory();

		const lease = await acquireSessionCursorAgent(makeAcquireParams({ createAgent }));

		expect(storeMock.openSqliteStore).toHaveBeenCalledWith({
			workspaceRef: DEFAULT_AGENT_CWD,
			stateRoot: toNamespacedPath(buildCursorSessionStateRoot("/tmp/cursor-sdk-state/workspace", scopeKey)),
		});
		assert.isDefined(storeMock.stores[0]);
		assert.isDefined(createAgent.mock.calls[0]);
		expect(lease.store).toEqual(sessionStoreBackedBy(storeMock.stores[0]));
		expect(required(createAgent.mock.calls[0][0]).local?.store).toBe(lease.store);

		await sessionAgentTestUtils.resetSessionCursorAgent(scopeKey);
		expect(storeMock.stores[0].dispose).toHaveBeenCalledTimes(1);
	});

	it("passes the desired Cursor SDK mode to Agent.create while excluding mode from the pool key", async () => {
		const createAgent = createSequentialAgentFactory();
		const params = makeAcquireParams({ agentMode: "plan", createAgent });

		const first = await acquireSessionCursorAgent(params);
		const second = await acquireSessionCursorAgent({ ...params, agentMode: "agent" });

		expect(createAgent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mode: "plan" }));
		expect(first.created).toBe(true);
		expect(second.created).toBe(false);
		expect(second.agent).toBe(first.agent);
		expect(first.agent[Symbol.asyncDispose]).not.toHaveBeenCalled();
	});

	it("awaits lease-tracked background sdk run completion for the same pool instance", async () => {
		const params = makeAcquireParams();
		const completion = Promise.withResolvers<undefined>();

		const first = await acquireSessionCursorAgent(params);
		first.trackRunCompletion(completion.promise);
		expect(sessionAgentTestUtils.getSessionCursorAgentPoolState(DEFAULT_AGENT_SCOPE_KEY).status).toBe("busy");

		let reacquireResolved = false;
		const secondAcquirePromise = acquireSessionCursorAgent(params).then((lease) => {
			reacquireResolved = true;
			return lease;
		});

		await Promise.resolve();
		expect(reacquireResolved).toBe(false);

		completion.resolve(undefined);
		const second = await secondAcquirePromise;
		expect(reacquireResolved).toBe(true);
		expect(second.agent).toBe(first.agent);
		expect(second.created).toBe(false);
		expect(sessionAgentTestUtils.getSessionCursorAgentPoolState(DEFAULT_AGENT_SCOPE_KEY).status).toBe("ready");
	});

	it("wakes a busy waiter on reset without awaiting stale completion and shares a single replacement", async () => {
		const createAgent = createSequentialAgentFactory();
		const params = makeAcquireParams({ createAgent });

		const first = await acquireSessionCursorAgent(params);
		first.trackRunCompletion(new Promise<void>(() => {}));

		const waiterPromise = acquireSessionCursorAgent(params);
		await Promise.resolve();
		await sessionAgentTestUtils.resetSessionCursorAgent(DEFAULT_AGENT_SCOPE_KEY);

		const replacement = await acquireSessionCursorAgent(params);
		const waiter = await waiterPromise;

		expect(replacement.agent.agentId).toBe("agent-2");
		expect(replacement.instanceId).not.toBe(first.instanceId);
		expect(waiter.agent).toBe(replacement.agent);
		expect(waiter.instanceId).toBe(replacement.instanceId);
		expect(createAgent).toHaveBeenCalledTimes(2);
		expect(first.agent[Symbol.asyncDispose]).toHaveBeenCalledTimes(1);
		expect(replacement.agent[Symbol.asyncDispose]).not.toHaveBeenCalled();
	});

	it.each([
		{ label: "API key", before: { apiKey: "key-a" }, after: { apiKey: "key-b" } },
		{ label: "team", before: { apiKey: "key-a", teamId: 1 }, after: { apiKey: "key-a", teamId: 2 } },
	])("does not serialize $label replacement behind an unrelated busy run", async ({ before, after }) => {
		const createAgent = createSequentialAgentFactory();
		const baseParams = makeAcquireParams({ createAgent });

		const first = await acquireSessionCursorAgent({ ...baseParams, ...before });
		first.trackRunCompletion(new Promise<void>(() => {}));
		const replacement = await acquireSessionCursorAgent({ ...baseParams, ...after });

		expect(createAgent).toHaveBeenCalledTimes(2);
		expect(replacement.agent).not.toBe(first.agent);
		expect(replacement.agent.agentId).toBe("agent-2");
		expect(first.agent[Symbol.asyncDispose]).toHaveBeenCalledTimes(1);
		expect(replacement.agent[Symbol.asyncDispose]).not.toHaveBeenCalled();
	});

	it("ignores stale send commits after pool replacement", async () => {
		const params = makeAcquireParams();
		const context = makeContext([{ role: "user", content: "Hello", timestamp: 1 }]);

		const lease = await acquireSessionCursorAgent(params);
		await sessionAgentTestUtils.resetSessionCursorAgent(DEFAULT_AGENT_SCOPE_KEY);
		const replacement = await acquireSessionCursorAgent(params);

		void lease.commitSend(context, true);
		expect(replacement.sendState.bootstrapped).toBe(false);

		void replacement.commitSend(context, true);
		expect(replacement.sendState.bootstrapped).toBe(true);
	});

	it("rejects a blocked busy acquire when terminal disposal happens before sdk completion", async () => {
		const params = makeAcquireParams();

		const first = await acquireSessionCursorAgent(params);
		first.trackRunCompletion(new Promise<void>(() => {}));
		const blockedAcquirePromise = acquireSessionCursorAgent(params);
		await Promise.resolve();
		await sessionAgentTestUtils.disposeSessionCursorAgent(DEFAULT_AGENT_SCOPE_KEY);

		await expect(blockedAcquirePromise).rejects.toBeInstanceOf(
			sessionAgentTestUtils.SessionCursorAgentScopeClosedError,
		);
		expect(first.agent[Symbol.asyncDispose]).toHaveBeenCalledTimes(1);
	});

	it("advances incremental send state to the rebootstrap threshold and resets on bootstrap", async () => {
		const lease = await acquireSessionCursorAgent(makeAcquireParams());
		const context = makeContext([{ role: "user", content: "Hello", timestamp: 1 }]);

		expect(planCursorSessionSend(lease.sendState, context)).toEqual({
			mode: "bootstrap",
			resetAgent: false,
			reason: "initial",
		});
		void lease.commitSend(context, true);
		expect(lease.sendState).toMatchObject({ bootstrapped: true, incrementalSendCount: 0 });

		for (let committed = 0; committed < MAX_COMPLETED_INCREMENTAL_SENDS_BEFORE_REBOOTSTRAP; committed += 1) {
			void lease.commitSend(context, false);
		}
		expect(lease.sendState).toMatchObject({
			bootstrapped: true,
			incrementalSendCount: MAX_COMPLETED_INCREMENTAL_SENDS_BEFORE_REBOOTSTRAP,
		});
		expect(planCursorSessionSend(lease.sendState, context)).toEqual({
			mode: "bootstrap",
			resetAgent: true,
			reason: "incremental_threshold",
		});

		void lease.commitSend(context, true);
		expect(lease.sendState).toMatchObject({ bootstrapped: true, incrementalSendCount: 0 });
	});

	it("disposes in-flight Agent.create results after session disposal without recreating", async () => {
		const gate = createBlockingGate();
		const lateAgent = asMockSdkAgent({ agentId: "agent-late" });
		const createAgent = createSequentialAgentFactory(async () => {
			await gate.wait();
			return lateAgent;
		});
		const params = makeAcquireParams({ createAgent });

		const acquirePromise = acquireSessionCursorAgent(params);
		await gate.entered;
		expect(createAgent).toHaveBeenCalledTimes(1);
		await sessionAgentTestUtils.disposeSessionCursorAgent(DEFAULT_AGENT_SCOPE_KEY);
		gate.release();

		await expect(acquirePromise).rejects.toBeInstanceOf(sessionAgentTestUtils.SessionCursorAgentScopeClosedError);
		expect(lateAgent[Symbol.asyncDispose]).toHaveBeenCalledTimes(1);
		expect(createAgent).toHaveBeenCalledTimes(1);
		expect(sessionAgentTestUtils.getSessionCursorAgentPoolState(DEFAULT_AGENT_SCOPE_KEY).status).toBe("empty");
		await expect(acquireSessionCursorAgent(params)).rejects.toBeInstanceOf(
			sessionAgentTestUtils.SessionCursorAgentScopeClosedError,
		);
	});

	it("does not retry a superseded fileless acquire or remove its replacement store", async () => {
		const firstGate = createBlockingGate();
		const enteredSecond = Promise.withResolvers<undefined>();
		const lateAgent = asMockSdkAgent({ agentId: "agent-late" });
		const replacementAgent = asMockSdkAgent({ agentId: "agent-replacement" });
		const createAgent = createSequentialAgentFactory(async (index) => {
			if (index === 1) {
				await firstGate.wait();
				return lateAgent;
			}
			enteredSecond.resolve(undefined);
			return replacementAgent;
		});

		cursorSessionScopeTestUtils.set(DEFAULT_AGENT_CWD, undefined, "ephemeral");
		const baseParams = makeAcquireParams({ createAgent });

		const firstAcquirePromise = acquireSessionCursorAgent({ ...baseParams, apiKey: "key-a" });
		await firstGate.entered;
		expect(createAgent).toHaveBeenCalledTimes(1);
		const secondAcquirePromise = acquireSessionCursorAgent({ ...baseParams, apiKey: "key-b" });
		await enteredSecond.promise;
		expect(createAgent).toHaveBeenCalledTimes(2);
		firstGate.release();

		await expect(firstAcquirePromise).rejects.toBeInstanceOf(
			sessionAgentTestUtils.SessionCursorAgentCreationSupersededError,
		);
		const secondLease = await secondAcquirePromise;

		expect(lateAgent[Symbol.asyncDispose]).toHaveBeenCalledTimes(1);
		expect(replacementAgent[Symbol.asyncDispose]).not.toHaveBeenCalled();
		expect(secondLease.agent).toBe(replacementAgent);
		expect(createAgent).toHaveBeenCalledTimes(2);
		assert.isDefined(storeMock.openedOptions[0]);
		assert.isDefined(storeMock.openedOptions[1]);
		expect(storeMock.openedOptions[0].stateRoot).not.toBe(storeMock.openedOptions[1].stateRoot);
		expect(storeMock.stores[0]?.dispose).toHaveBeenCalledTimes(1);
		expect(storeMock.stores[1]?.dispose).not.toHaveBeenCalled();
	});

	it("clears invalidation before the first agent is created", async () => {
		const createAgent = createSequentialAgentFactory();
		sessionAgentTestUtils.invalidateSessionAgent(DEFAULT_AGENT_SCOPE_KEY);
		const params = makeAcquireParams({ createAgent });

		const first = await acquireSessionCursorAgent(params);
		const second = await acquireSessionCursorAgent(params);

		expect(first.created).toBe(true);
		expect(second.created).toBe(false);
		expect(first.agent).toBe(second.agent);
		expect(createAgent).toHaveBeenCalledTimes(1);
		expect(first.agent[Symbol.asyncDispose]).not.toHaveBeenCalled();
	});

	it("does not leave ConnectError from orphaned Agent.create as an unhandled rejection", async () => {
		const rejections: unknown[] = [];
		const onUnhandledRejection = (reason: unknown) => {
			rejections.push(reason);
		};
		process.on("unhandledRejection", onUnhandledRejection);
		try {
			const enteredCreate = Promise.withResolvers<undefined>();
			const createResult = Promise.withResolvers<Agent>();
			const createAgent = vi.fn<CreateSessionAgentFn>(() => {
				enteredCreate.resolve(undefined);
				return createResult.promise;
			});

			const acquirePromise = acquireSessionCursorAgent(makeAcquireParams({ createAgent }));
			await enteredCreate.promise;
			expect(createAgent).toHaveBeenCalledTimes(1);
			await sessionAgentTestUtils.disposeSessionCursorAgent(DEFAULT_AGENT_SCOPE_KEY);
			createResult.reject(new Error("ConnectError: [unavailable] read ETIMEDOUT"));

			await expect(acquirePromise).rejects.toThrow("ConnectError: [unavailable] read ETIMEDOUT");
			await Promise.resolve();
			expect(rejections).toEqual([]);
		} finally {
			process.off("unhandledRejection", onUnhandledRejection);
		}
	});

	it("passes only enabled local safety options to Agent.create", async () => {
		const createAgent = createSequentialAgentFactory();

		await acquireSessionCursorAgent(
			makeAcquireParams({
				settingSources: ["all"],
				localSafety: { autoReview: true, sandboxEnabled: true },
				createAgent,
			}),
		);

		const store: unknown = expect.any(Object);
		const local: unknown = expect.objectContaining({
			cwd: DEFAULT_AGENT_CWD,
			settingSources: ["all"],
			autoReview: true,
			sandboxOptions: { enabled: true },
			store,
		});
		expect(createAgent).toHaveBeenCalledWith(expect.objectContaining({ local }));
	});

	it("keeps an explicit sandbox opt-out separate from the SDK default in both directions", async () => {
		const createAgent = createSequentialAgentFactory();
		const params = makeAcquireParams({ createAgent });

		const inherited = await acquireSessionCursorAgent(params);
		const off = await acquireSessionCursorAgent({
			...params,
			localSafety: { autoReview: false, sandboxEnabled: false },
		});
		const restored = await acquireSessionCursorAgent(params);

		expect(off.poolKey).not.toBe(inherited.poolKey);
		expect(restored.poolKey).toBe(inherited.poolKey);
		expect(createAgent).toHaveBeenCalledTimes(3);
		assert.isDefined(createAgent.mock.calls[0]);
		assert.isDefined(createAgent.mock.calls[1]);
		assert.isDefined(createAgent.mock.calls[2]);
		expect(required(createAgent.mock.calls[0][0]).local).not.toHaveProperty("sandboxOptions");
		expect(required(createAgent.mock.calls[1][0]).local).not.toHaveProperty("autoReview");
		expect(required(createAgent.mock.calls[1][0]).local?.sandboxOptions).toEqual({ enabled: false });
		expect(required(createAgent.mock.calls[2][0]).local).not.toHaveProperty("sandboxOptions");
	});

	it("refreshes config only when the pooled agent is ready, reporting no-agent or busy otherwise", async () => {
		await expect(sessionAgentTestUtils.refreshSessionCursorAgentConfig(DEFAULT_AGENT_SCOPE_KEY)).resolves.toBe(
			"no-agent",
		);

		const reload = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const createAgent = createSequentialAgentFactory(() => ({ reload }));
		const lease = await acquireSessionCursorAgent(makeAcquireParams({ createAgent }));

		await expect(sessionAgentTestUtils.refreshSessionCursorAgentConfig(DEFAULT_AGENT_SCOPE_KEY)).resolves.toBe(
			"reloaded",
		);
		expect(reload).toHaveBeenCalledTimes(1);
		expect(createAgent).toHaveBeenCalledTimes(1);

		lease.trackRunCompletion(new Promise<void>(() => {}));
		await expect(sessionAgentTestUtils.refreshSessionCursorAgentConfig(DEFAULT_AGENT_SCOPE_KEY)).resolves.toBe("busy");
		expect(reload).toHaveBeenCalledTimes(1);
		expect(createAgent).toHaveBeenCalledTimes(1);
	});
});
