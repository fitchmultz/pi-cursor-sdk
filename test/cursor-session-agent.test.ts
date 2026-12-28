import { toNamespacedPath } from "node:path";
import { assert, describe, it, expect, vi, beforeEach } from "vitest";
import { createEventHarness, makeContext } from "./helpers/pi-harness.js";
import { __testUtils as cursorSessionScopeTestUtils, registerCursorSessionScope } from "../src/cursor-session-scope.js";
import { __testUtils as resumeTestUtils } from "../src/cursor-session-agent-resume.js";
import {
	acquireSessionCursorAgent,
	MAX_COMPLETED_INCREMENTAL_SENDS_BEFORE_REBOOTSTRAP,
	planCursorSessionSend,
	__testUtils as sessionAgentTestUtils,
} from "../src/cursor-session-agent.js";
import { registerCursorSessionAgentLifecycle } from "../src/cursor-session-agent-lifecycle.js";
import { installCursorSessionStoreMock, sessionStoreBackedBy } from "./helpers/cursor-session-store.js";
import { buildCursorSessionStateRoot } from "../src/cursor-session-store.js";

import { required } from "./helpers/required.js";
import { asMockSdkAgent } from "./helpers/sdk-fixtures.js";

type CreateAgent = NonNullable<Parameters<typeof acquireSessionCursorAgent>[0]["createAgent"]>;
type Agent = Awaited<ReturnType<CreateAgent>>;

describe("cursor-session-agent", () => {
	beforeEach(async () => {
		installCursorSessionStoreMock();
		cursorSessionScopeTestUtils.reset();
		resumeTestUtils.reset();
		await sessionAgentTestUtils.disposeAllSessionCursorAgents();
		vi.clearAllMocks();
	});

	it("passes one session-scoped store through Agent.create and disposes it with the pooled agent", async () => {
		const storeMock = installCursorSessionStoreMock();
		const scopeKey = "/tmp/sessions/store-session.jsonl";
		const createAgent = vi.fn<CreateAgent>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-store",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		cursorSessionScopeTestUtils.set("/tmp/project", scopeKey);

		const lease = await acquireSessionCursorAgent({
			apiKey: "test-key",
			agentMode: "agent",
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		});

		expect(storeMock.openSqliteStore).toHaveBeenCalledWith({
			workspaceRef: "/tmp/project",
			stateRoot: toNamespacedPath(buildCursorSessionStateRoot("/tmp/cursor-sdk-state/workspace", scopeKey)),
		});
		assert.isDefined(storeMock.stores[0]);
		assert.isDefined(createAgent.mock.calls[0]);
		expect(lease.store).toEqual(sessionStoreBackedBy(storeMock.stores[0]));
		expect(required(createAgent.mock.calls[0][0]).local?.store).toBe(lease.store);

		await sessionAgentTestUtils.resetSessionCursorAgent(scopeKey);
		expect(storeMock.stores[0].dispose).toHaveBeenCalledTimes(1);
	});

	it("passes the desired Cursor SDK mode to Agent.create", async () => {
		const createAgent = vi.fn<CreateAgent>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-plan",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");

		await acquireSessionCursorAgent({
			apiKey: "test-key",
			agentMode: "plan",
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		});

		expect(createAgent).toHaveBeenCalledWith(expect.objectContaining({ mode: "plan" }));
	});

	it("keeps Cursor SDK mode out of the session agent pool key", async () => {
		const mockDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const createAgent = vi.fn<CreateAgent>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-1",
				[Symbol.asyncDispose]: mockDispose,
			}),
		);
		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};

		const first = await acquireSessionCursorAgent(params);
		const second = await acquireSessionCursorAgent({ ...params, agentMode: "plan" });

		expect(first.created).toBe(true);
		expect(second.created).toBe(false);
		expect(second.agent).toBe(first.agent);
		expect(createAgent).toHaveBeenCalledTimes(1);
		expect(mockDispose).not.toHaveBeenCalled();
	});

	it("awaits lease-tracked background sdk run completion for the same pool instance", async () => {
		const createAgent = vi.fn<CreateAgent>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-1",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		const scopeKey = "/tmp/sessions/test.jsonl";
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};
		let resolveCompletion: (() => void) | undefined;
		const completion = new Promise<void>((resolve) => {
			resolveCompletion = resolve;
		});

		const first = await acquireSessionCursorAgent(params);
		first.trackRunCompletion(completion);
		expect(sessionAgentTestUtils.getSessionCursorAgentPoolState(scopeKey).status).toBe("busy");

		let reacquireResolved = false;
		const secondAcquirePromise = acquireSessionCursorAgent(params).then((lease) => {
			reacquireResolved = true;
			return lease;
		});

		await Promise.resolve();
		expect(reacquireResolved).toBe(false);

		resolveCompletion?.();
		const second = await secondAcquirePromise;
		expect(reacquireResolved).toBe(true);
		expect(second.agent).toBe(first.agent);
		expect(second.created).toBe(false);
		expect(sessionAgentTestUtils.getSessionCursorAgentPoolState(scopeKey).status).toBe("ready");
	});

	it("does not await stale sdk run completion after pool replacement", async () => {
		const createAgent = vi.fn<CreateAgent>().mockImplementation(async () =>
			asMockSdkAgent({
				agentId: `agent-${createAgent.mock.calls.length + 1}`,
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		const scopeKey = "/tmp/sessions/test.jsonl";
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};
		const completion = new Promise<void>(() => {
			// never resolves
		});

		const first = await acquireSessionCursorAgent(params);
		first.trackRunCompletion(completion);
		await sessionAgentTestUtils.resetSessionCursorAgent(scopeKey);
		const replacement = await acquireSessionCursorAgent(params);

		expect(replacement.agent).not.toBe(first.agent);
		expect(createAgent).toHaveBeenCalledTimes(2);
	});

	it.each([
		{ label: "API key", before: { apiKey: "key-a" }, after: { apiKey: "key-b" } },
		{ label: "team", before: { apiKey: "key-a", teamId: 1 }, after: { apiKey: "key-a", teamId: 2 } },
	])("does not serialize $label replacement behind an unrelated busy run", async ({ before, after }) => {
		const mockDispose1 = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const mockDispose2 = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const createAgent = vi.fn<CreateAgent>().mockImplementation(async () => {
			if (createAgent.mock.calls.length === 1) {
				return asMockSdkAgent({ agentId: "agent-1", [Symbol.asyncDispose]: mockDispose1 });
			}
			return asMockSdkAgent({ agentId: "agent-2", [Symbol.asyncDispose]: mockDispose2 });
		});
		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		const baseParams = {
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};
		const completion = new Promise<void>(() => {
			// never resolves
		});

		const first = await acquireSessionCursorAgent({ ...baseParams, ...before });
		first.trackRunCompletion(completion);
		const replacementPromise = acquireSessionCursorAgent({ ...baseParams, ...after });

		const replacement = await replacementPromise;
		expect(createAgent).toHaveBeenCalledTimes(2);

		expect(replacement.agent).not.toBe(first.agent);
		expect(replacement.agent.agentId).toBe("agent-2");
		expect(mockDispose1).toHaveBeenCalledTimes(1);
		expect(mockDispose2).not.toHaveBeenCalled();
	});

	it("ignores stale send commits after pool replacement", async () => {
		const createAgent = vi.fn<CreateAgent>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-1",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);

		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		const scopeKey = "/tmp/sessions/test.jsonl";
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};
		const context = makeContext([{ role: "user", content: "Hello", timestamp: 1 }]);

		const lease = await acquireSessionCursorAgent(params);
		await sessionAgentTestUtils.resetSessionCursorAgent(scopeKey);
		const replacement = await acquireSessionCursorAgent(params);

		void lease.commitSend(context, true);
		expect(replacement.sendState.bootstrapped).toBe(false);

		void replacement.commitSend(context, true);
		expect(replacement.sendState.bootstrapped).toBe(true);
	});

	it("reacquires instead of returning stale lease after scope reset during idle wait", async () => {
		const mockDispose1 = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const mockDispose2 = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const createAgent = vi.fn<CreateAgent>().mockImplementation(async () => {
			if (createAgent.mock.calls.length === 1) {
				return asMockSdkAgent({ agentId: "agent-1", [Symbol.asyncDispose]: mockDispose1 });
			}
			return asMockSdkAgent({ agentId: "agent-2", [Symbol.asyncDispose]: mockDispose2 });
		});

		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		const scopeKey = "/tmp/sessions/test.jsonl";
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};

		const first = await acquireSessionCursorAgent(params);
		expect(first.agent.agentId).toBe("agent-1");

		const completion = new Promise<void>(() => {
			// never resolves
		});
		first.trackRunCompletion(completion);

		const secondAcquirePromise = acquireSessionCursorAgent(params);
		await Promise.resolve();
		await sessionAgentTestUtils.resetSessionCursorAgent(scopeKey);

		const second = await secondAcquirePromise;
		expect(second.agent.agentId).toBe("agent-2");
		expect(second.instanceId).not.toBe(first.instanceId);
		expect(createAgent).toHaveBeenCalledTimes(2);
	});

	it("rejects a blocked busy acquire when terminal disposal happens before sdk completion", async () => {
		const mockDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const createAgent = vi.fn<CreateAgent>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-1",
				[Symbol.asyncDispose]: mockDispose,
			}),
		);
		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		const scopeKey = "/tmp/sessions/test.jsonl";
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};
		const completion = new Promise<void>(() => {
			// never resolves
		});

		const first = await acquireSessionCursorAgent(params);
		first.trackRunCompletion(completion);
		const blockedAcquirePromise = acquireSessionCursorAgent(params);
		await Promise.resolve();
		await sessionAgentTestUtils.disposeSessionCursorAgent(scopeKey);

		await expect(blockedAcquirePromise).rejects.toBeInstanceOf(
			sessionAgentTestUtils.SessionCursorAgentScopeClosedError,
		);
		expect(mockDispose).toHaveBeenCalledTimes(1);
	});

	it("reuses replacement agent when idle wait stale after concurrent acquire", async () => {
		const mockDispose1 = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const mockDispose2 = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		let resolveCompletion: (() => void) | undefined;
		const createAgent = vi.fn<CreateAgent>().mockImplementation(async () => {
			if (createAgent.mock.calls.length === 1) {
				return asMockSdkAgent({ agentId: "agent-1", [Symbol.asyncDispose]: mockDispose1 });
			}
			return asMockSdkAgent({ agentId: "agent-2", [Symbol.asyncDispose]: mockDispose2 });
		});

		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		const scopeKey = "/tmp/sessions/test.jsonl";
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};

		const first = await acquireSessionCursorAgent(params);
		expect(first.agent.agentId).toBe("agent-1");

		const completion = new Promise<void>((resolve) => {
			resolveCompletion = resolve;
		});
		first.trackRunCompletion(completion);

		const blockedAcquirePromise = acquireSessionCursorAgent(params);
		await Promise.resolve();
		await sessionAgentTestUtils.resetSessionCursorAgent(scopeKey);
		const replacement = await acquireSessionCursorAgent(params);
		expect(replacement.agent.agentId).toBe("agent-2");
		expect(createAgent).toHaveBeenCalledTimes(2);

		resolveCompletion?.();
		const blocked = await blockedAcquirePromise;
		expect(blocked.agent.agentId).toBe("agent-2");
		expect(blocked.instanceId).toBe(replacement.instanceId);
		expect(createAgent).toHaveBeenCalledTimes(2);
		expect(mockDispose2).not.toHaveBeenCalled();
	});

	it("tracks incremental send count, rebootstraps at the unchanged threshold, and resets it after bootstrap commits", async () => {
		const createAgent = vi.fn<CreateAgent>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-1",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);

		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};

		const lease = await acquireSessionCursorAgent(params);
		const context = makeContext([{ role: "user", content: "Hello", timestamp: 1 }]);

		expect(planCursorSessionSend(lease.sendState, context)).toEqual({
			mode: "bootstrap",
			resetAgent: false,
			reason: "initial",
		});
		void lease.commitSend(context, true);
		expect(lease.sendState).toMatchObject({ bootstrapped: true, incrementalSendCount: 0 });

		void lease.commitSend(context, false);
		void lease.commitSend(context, false);
		expect(lease.sendState).toMatchObject({ bootstrapped: true, incrementalSendCount: 2 });

		for (let committed = 2; committed < MAX_COMPLETED_INCREMENTAL_SENDS_BEFORE_REBOOTSTRAP; committed += 1) {
			expect(planCursorSessionSend(lease.sendState, context)).toEqual({
				mode: "incremental",
				resetAgent: false,
				reason: "incremental",
			});
			void lease.commitSend(context, false);
		}
		expect(lease.sendState).toMatchObject({ bootstrapped: true, incrementalSendCount: 20 });
		expect(planCursorSessionSend(lease.sendState, context)).toEqual({
			mode: "bootstrap",
			resetAgent: true,
			reason: "incremental_threshold",
		});

		void lease.commitSend(context, true);
		expect(lease.sendState).toMatchObject({ bootstrapped: true, incrementalSendCount: 0 });
	});

	it("invalidates and recreates the session agent after compaction", async () => {
		const mockDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const createAgent = vi.fn<CreateAgent>().mockImplementation(async () =>
			asMockSdkAgent({
				agentId: `agent-${createAgent.mock.calls.length + 1}`,
				[Symbol.asyncDispose]: mockDispose,
			}),
		);
		const pi = createEventHarness();
		registerCursorSessionAgentLifecycle(pi);

		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: { getSessionFile: () => "/tmp/sessions/test.jsonl" },
		});
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};

		const first = await acquireSessionCursorAgent(params);
		await pi.runSessionCompact();
		const second = await acquireSessionCursorAgent(params);

		expect(first.agent).not.toBe(second.agent);
		expect(createAgent).toHaveBeenCalledTimes(2);
		expect(mockDispose).toHaveBeenCalledTimes(1);
	});

	it("disposes in-flight Agent.create results after session disposal without recreating", async () => {
		const mockDisposeLate = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const enteredCreate = Promise.withResolvers<undefined>();
		let resolveLateCreate: (agent: Agent) => void = () => {};
		const createAgent = vi.fn<CreateAgent>().mockImplementation(
			() =>
				new Promise<Agent>((resolve) => {
					resolveLateCreate = resolve;
					enteredCreate.resolve(undefined);
				}),
		);

		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};

		const acquirePromise = acquireSessionCursorAgent(params);
		await enteredCreate.promise;
		expect(createAgent).toHaveBeenCalledTimes(1);
		await sessionAgentTestUtils.disposeSessionCursorAgent("/tmp/sessions/test.jsonl");
		resolveLateCreate(
			asMockSdkAgent({
				agentId: "agent-late",
				[Symbol.asyncDispose]: mockDisposeLate,
			}),
		);

		await expect(acquirePromise).rejects.toBeInstanceOf(sessionAgentTestUtils.SessionCursorAgentScopeClosedError);
		expect(mockDisposeLate).toHaveBeenCalledTimes(1);
		expect(createAgent).toHaveBeenCalledTimes(1);
		expect(sessionAgentTestUtils.getSessionCursorAgentPoolState("/tmp/sessions/test.jsonl").status).toBe("empty");
		await expect(acquireSessionCursorAgent(params)).rejects.toBeInstanceOf(
			sessionAgentTestUtils.SessionCursorAgentScopeClosedError,
		);
	});

	it("does not retry a superseded fileless acquire or remove its replacement store", async () => {
		const storeMock = installCursorSessionStoreMock();
		const mockDisposeLate = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const mockDisposeReplacement = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		let resolveLateCreate: (agent: Agent) => void = () => {};
		const enteredFirst = Promise.withResolvers<undefined>();
		const enteredSecond = Promise.withResolvers<undefined>();
		let createCount = 0;
		const createAgent = vi.fn<CreateAgent>().mockImplementation(async () => {
			createCount += 1;
			if (createCount === 1) {
				return new Promise<Agent>((resolve) => {
					resolveLateCreate = resolve;
					enteredFirst.resolve(undefined);
				});
			}
			enteredSecond.resolve(undefined);
			return asMockSdkAgent({
				agentId: "agent-replacement",
				[Symbol.asyncDispose]: mockDisposeReplacement,
			});
		});

		cursorSessionScopeTestUtils.set("/tmp/project", undefined, "ephemeral");
		const baseParams = {
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};

		const firstAcquirePromise = acquireSessionCursorAgent({ ...baseParams, apiKey: "key-a" });
		await enteredFirst.promise;
		expect(createAgent).toHaveBeenCalledTimes(1);
		const secondAcquirePromise = acquireSessionCursorAgent({ ...baseParams, apiKey: "key-b" });
		await enteredSecond.promise;
		expect(createAgent).toHaveBeenCalledTimes(2);
		resolveLateCreate(
			asMockSdkAgent({
				agentId: "agent-late",
				[Symbol.asyncDispose]: mockDisposeLate,
			}),
		);

		await expect(firstAcquirePromise).rejects.toBeInstanceOf(
			sessionAgentTestUtils.SessionCursorAgentCreationSupersededError,
		);
		const secondLease = await secondAcquirePromise;

		expect(mockDisposeLate).toHaveBeenCalledTimes(1);
		expect(mockDisposeReplacement).not.toHaveBeenCalled();
		expect(secondLease.agent).toMatchObject({ agentId: "agent-replacement" });
		expect(createAgent).toHaveBeenCalledTimes(2);
		assert.isDefined(storeMock.openedOptions[0]);
		assert.isDefined(storeMock.openedOptions[1]);
		expect(storeMock.openedOptions[0].stateRoot).not.toBe(storeMock.openedOptions[1].stateRoot);
		expect(storeMock.stores[0]?.dispose).toHaveBeenCalledTimes(1);
		expect(storeMock.stores[1]?.dispose).not.toHaveBeenCalled();
	});

	it("clears invalidation before the first agent is created", async () => {
		const mockDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const createAgent = vi.fn<CreateAgent>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-1",
				[Symbol.asyncDispose]: mockDispose,
			}),
		);

		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		sessionAgentTestUtils.invalidateSessionAgent("/tmp/sessions/test.jsonl");
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};

		const first = await acquireSessionCursorAgent(params);
		const second = await acquireSessionCursorAgent(params);

		expect(first.created).toBe(true);
		expect(second.created).toBe(false);
		expect(first.agent).toBe(second.agent);
		expect(createAgent).toHaveBeenCalledTimes(1);
		expect(mockDispose).not.toHaveBeenCalled();
	});

	it("does not leave ConnectError from orphaned Agent.create as an unhandled rejection", async () => {
		const rejections: unknown[] = [];
		const onUnhandledRejection = (reason: unknown) => {
			rejections.push(reason);
		};
		process.on("unhandledRejection", onUnhandledRejection);

		const enteredCreate = Promise.withResolvers<undefined>();
		let rejectCreate: (error: Error) => void = () => {};
		const createAgent = vi.fn<CreateAgent>().mockImplementation(
			() =>
				new Promise<Agent>((_resolve, reject) => {
					rejectCreate = reject;
					enteredCreate.resolve(undefined);
				}),
		);

		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};

		const acquirePromise = acquireSessionCursorAgent(params);
		await enteredCreate.promise;
		expect(createAgent).toHaveBeenCalledTimes(1);
		await sessionAgentTestUtils.disposeSessionCursorAgent("/tmp/sessions/test.jsonl");
		rejectCreate(new Error("ConnectError: [unavailable] read ETIMEDOUT"));

		await expect(acquirePromise).rejects.toThrow("ConnectError: [unavailable] read ETIMEDOUT");
		await Promise.resolve();
		expect(rejections).toEqual([]);
		process.off("unhandledRejection", onUnhandledRejection);
	});

	it("allows reacquiring a session agent after reload session_shutdown", async () => {
		const mockDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const createAgent = vi.fn<CreateAgent>().mockImplementation(async () =>
			asMockSdkAgent({
				agentId: `agent-${createAgent.mock.calls.length + 1}`,
				[Symbol.asyncDispose]: mockDispose,
			}),
		);
		const pi = createEventHarness();

		registerCursorSessionAgentLifecycle(pi);
		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: { getSessionFile: () => "/tmp/sessions/test.jsonl" },
		});
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};
		const first = await acquireSessionCursorAgent(params);

		await pi.runSessionShutdown({ reason: "reload" });
		const second = await acquireSessionCursorAgent(params);

		expect(first.agent).not.toBe(second.agent);
		expect(createAgent).toHaveBeenCalledTimes(2);
		expect(mockDispose).toHaveBeenCalledTimes(1);
	});

	it("allows reacquiring after terminal shutdown when fileless session id changes", async () => {
		const mockDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const createAgent = vi.fn<CreateAgent>().mockImplementation(async () =>
			asMockSdkAgent({
				agentId: `agent-${createAgent.mock.calls.length + 1}`,
				[Symbol.asyncDispose]: mockDispose,
			}),
		);
		const pi = createEventHarness();

		registerCursorSessionScope(pi);
		registerCursorSessionAgentLifecycle(pi);
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};

		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: () => undefined,
				getSessionId: () => "ephemeral-a",
			},
		});
		const first = await acquireSessionCursorAgent(params);
		expect(first.poolKey.split("\0")[0]).toBe(
			`${cursorSessionScopeTestUtils.EPHEMERAL_SESSION_SCOPE_PREFIX}ephemeral-a`,
		);

		await pi.runSessionShutdown({ reason: "new" });
		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: () => undefined,
				getSessionId: () => "ephemeral-b",
			},
		});
		const second = await acquireSessionCursorAgent(params);

		expect(second.poolKey.split("\0")[0]).toBe(
			`${cursorSessionScopeTestUtils.EPHEMERAL_SESSION_SCOPE_PREFIX}ephemeral-b`,
		);
		expect(first.agent).not.toBe(second.agent);
		expect(createAgent).toHaveBeenCalledTimes(2);
		expect(mockDispose).toHaveBeenCalledTimes(1);
	});

	it("allows reacquiring after terminal shutdown when a session file is resumed", async () => {
		const mockDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const createAgent = vi.fn<CreateAgent>().mockImplementation(async () =>
			asMockSdkAgent({
				agentId: `agent-${createAgent.mock.calls.length + 1}`,
				[Symbol.asyncDispose]: mockDispose,
			}),
		);
		const pi = createEventHarness();

		registerCursorSessionScope(pi);
		registerCursorSessionAgentLifecycle(pi);
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};

		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: () => "/tmp/sessions/session-a.jsonl",
			},
		});
		const first = await acquireSessionCursorAgent(params);

		await pi.runSessionShutdown({ reason: "resume" });
		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: () => "/tmp/sessions/session-b.jsonl",
			},
		});
		const second = await acquireSessionCursorAgent(params);

		await pi.runSessionShutdown({ reason: "resume" });
		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: {
				getSessionFile: () => "/tmp/sessions/session-a.jsonl",
			},
		});
		const resumed = await acquireSessionCursorAgent(params);

		expect(first.poolKey.split("\0")[0]).toBe("/tmp/sessions/session-a.jsonl");
		expect(second.poolKey.split("\0")[0]).toBe("/tmp/sessions/session-b.jsonl");
		expect(resumed.poolKey.split("\0")[0]).toBe("/tmp/sessions/session-a.jsonl");
		expect(resumed.agent).not.toBe(first.agent);
		expect(createAgent).toHaveBeenCalledTimes(3);
		expect(mockDispose).toHaveBeenCalledTimes(2);
	});

	it("resets the scoped session agent when session_tree fires", async () => {
		const mockDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const createAgent = vi.fn<CreateAgent>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-1",
				[Symbol.asyncDispose]: mockDispose,
			}),
		);
		const pi = createEventHarness();

		registerCursorSessionAgentLifecycle(pi);
		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: { getSessionFile: () => "/tmp/sessions/test.jsonl" },
		});
		await acquireSessionCursorAgent({
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		});

		expect(sessionAgentTestUtils.getSessionCursorAgentPoolState("/tmp/sessions/test.jsonl").status).toBe("ready");
		await pi.runSessionTree();
		expect(sessionAgentTestUtils.getSessionCursorAgentPoolState("/tmp/sessions/test.jsonl").status).toBe("empty");
		expect(mockDispose).toHaveBeenCalledTimes(1);
	});

	it("invalidates before branch summary when session_before_tree fires", async () => {
		const mockDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const createAgent = vi.fn<CreateAgent>().mockImplementation(async () =>
			asMockSdkAgent({
				agentId: `agent-${createAgent.mock.calls.length + 1}`,
				[Symbol.asyncDispose]: mockDispose,
			}),
		);
		const pi = createEventHarness();

		registerCursorSessionAgentLifecycle(pi);
		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		await pi.runSessionStart({
			cwd: "/tmp/project",
			sessionManager: { getSessionFile: () => "/tmp/sessions/test.jsonl" },
		});
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};

		const first = await acquireSessionCursorAgent(params);
		await pi.runSessionBeforeTree();
		const second = await acquireSessionCursorAgent(params);

		expect(first.agent).not.toBe(second.agent);
		expect(createAgent).toHaveBeenCalledTimes(2);
		expect(mockDispose).toHaveBeenCalledTimes(1);
	});

	it("passes only enabled local safety options to Agent.create", async () => {
		const createAgent = vi.fn<CreateAgent>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-safe",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");

		await acquireSessionCursorAgent({
			apiKey: "test-key",
			agentMode: "agent",
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			settingSources: ["all"],
			localSafety: { autoReview: true, sandboxEnabled: true },
			createAgent,
		});

		const store: unknown = expect.any(Object);
		const local: unknown = expect.objectContaining({
			cwd: "/tmp/project",
			settingSources: ["all"],
			autoReview: true,
			sandboxOptions: { enabled: true },
			store,
		});
		expect(createAgent).toHaveBeenCalledWith(expect.objectContaining({ local }));
	});

	it("keeps an explicit sandbox opt-out separate from the SDK default in both directions", async () => {
		const createAgent = vi.fn<CreateAgent>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-default-safe",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");

		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};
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

	it("reloads the current ready SDK agent without recreating it", async () => {
		const reload = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
		const createAgent = vi.fn<CreateAgent>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-reload",
				reload,
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");

		await acquireSessionCursorAgent({
			apiKey: "test-key",
			agentMode: "agent",
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		});

		await expect(sessionAgentTestUtils.refreshSessionCursorAgentConfig("/tmp/sessions/test.jsonl")).resolves.toBe(
			"reloaded",
		);
		expect(reload).toHaveBeenCalledTimes(1);
		expect(createAgent).toHaveBeenCalledTimes(1);
	});

	it("reports no agent or busy instead of creating during config refresh", async () => {
		cursorSessionScopeTestUtils.set("/tmp/project", "/tmp/sessions/test.jsonl");
		await expect(sessionAgentTestUtils.refreshSessionCursorAgentConfig("/tmp/sessions/test.jsonl")).resolves.toBe(
			"no-agent",
		);

		const createAgent = vi.fn<CreateAgent>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-busy-refresh",
				reload: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		const lease = await acquireSessionCursorAgent({
			apiKey: "test-key",
			agentMode: "agent",
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		});
		lease.trackRunCompletion(new Promise(() => {}));

		await expect(sessionAgentTestUtils.refreshSessionCursorAgentConfig("/tmp/sessions/test.jsonl")).resolves.toBe(
			"busy",
		);
		expect(createAgent).toHaveBeenCalledTimes(1);
	});
});
