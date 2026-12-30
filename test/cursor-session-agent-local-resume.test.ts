import { join, toNamespacedPath } from "node:path";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { writeRawTestEvidence } from "./helpers/raw-test-evidence.mjs";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { assert, describe, it, expect, vi, beforeEach } from "vitest";
import { computeCursorContextFingerprint } from "../src/context.js";
import { __testUtils as cursorSessionScopeTestUtils, registerCursorSessionScope } from "../src/cursor-session-scope.js";
import {
	__testUtils as resumeTestUtils,
	registerCursorSessionAgentResume,
	CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE,
} from "../src/cursor-session-agent-resume.js";
import {
	acquireSessionCursorAgent,
	MAX_COMPLETED_INCREMENTAL_SENDS_BEFORE_REBOOTSTRAP,
	planCursorSessionSend,
	__testUtils as sessionAgentTestUtils,
} from "../src/cursor-session-agent.js";
import { createPiHarness, makeAssistantMessage, makeContext } from "./helpers/pi-harness.js";
import { installCursorSessionStoreMock, sessionStoreBackedBy } from "./helpers/cursor-session-store.js";
import { required } from "./helpers/required.js";
import { asMockSdkAgent } from "./helpers/sdk-fixtures.js";
import { buildCursorSessionStateRoot } from "../src/cursor-session-store.js";

type CreateAgentFn = NonNullable<Parameters<typeof acquireSessionCursorAgent>[0]["createAgent"]>;
type ResumeAgentFn = NonNullable<Parameters<typeof acquireSessionCursorAgent>[0]["resumeAgent"]>;

// Independent historical persisted bytes, not the current production key builder.
const historicalPoolKey = (scopeKey: string) =>
	[
		scopeKey,
		"/tmp/project",
		'{"id":"composer-2.5"}',
		"",
		'{"autoReview":false,"sandboxEnabled":false}',
		"http1:default",
		"62af8704764faf8e",
		"bridge:absent",
	].join("\0");

const sessionManagerContext = (manager: SessionManager) => ({
	getSessionFile: () => manager.getSessionFile(),
	getSessionId: () => manager.getSessionId(),
	getBranch: () => manager.getBranch(),
	getEntries: () => manager.getEntries(),
});

describe("cursor-session-agent local resume", () => {
	beforeEach(async () => {
		installCursorSessionStoreMock();
		cursorSessionScopeTestUtils.reset();
		resumeTestUtils.reset();
		await sessionAgentTestUtils.disposeAllSessionCursorAgents();
		vi.clearAllMocks();
	});

	it("resumes a recorded local SDK agent from its versioned session store", async () => {
		const storeMock = installCursorSessionStoreMock();
		const scopeKey = "/tmp/sessions/test.jsonl";
		const stateRoot = buildCursorSessionStateRoot("/tmp/cursor-sdk-state/workspace", scopeKey);
		const sendState = {
			bootstrapped: true,
			contextFingerprint: computeCursorContextFingerprint(makeContext()),
			incrementalSendCount: 3,
		};
		const resumedAgent = asMockSdkAgent({
			agentId: "agent-recorded",
			[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
		});
		const createAgent = vi.fn<CreateAgentFn>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-new",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		const resumeAgent = vi.fn<ResumeAgentFn>().mockResolvedValue(resumedAgent);
		cursorSessionScopeTestUtils.set("/tmp/project", scopeKey);
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			localResume: true,
			createAgent,
			resumeAgent,
		};
		// Independent pre-feature bytes: admitting this handle must not depend on the new key builder.
		const poolKey = historicalPoolKey(scopeKey);
		resumeTestUtils.set({
			scopeKey,
			sessionFile: scopeKey,
			cwd: "/tmp/project",
			repoRoot: undefined,
			branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
			compactionGeneration: 0,
			activeHandle: {
				version: 2,
				runtime: "local",
				agentId: "agent-recorded",
				scopeKey,
				sessionFile: scopeKey,
				cwd: "/tmp/project",
				poolKey,
				branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
				compactionGeneration: 0,
				sendState,
				createdAt: "2026-07-07T00:00:00.000Z",
				storeIdentity: { version: 1, stateRoot },
			},
		});

		const lease = await acquireSessionCursorAgent(params);

		expect(lease.created).toBe(true);
		expect(lease.resumed).toBe(true);
		expect(lease.agent).toBe(resumedAgent);
		expect(lease.sendState).toEqual(sendState);
		expect(storeMock.openSqliteStore).toHaveBeenCalledWith({
			workspaceRef: "/tmp/project",
			stateRoot: toNamespacedPath(stateRoot),
		});
		assert.isDefined(storeMock.stores[0]);
		expect(resumeAgent).toHaveBeenCalledWith(
			"agent-recorded",
			expect.objectContaining({
				apiKey: "test-key",
				model: { id: "composer-2.5" },
				mode: "agent",
			}),
		);
		expect(resumeAgent.mock.calls[0]?.[1]?.local).toMatchObject({
			cwd: "/tmp/project",
			store: sessionStoreBackedBy(storeMock.stores[0]),
		});
		expect(createAgent).not.toHaveBeenCalled();
		assert.isDefined(resumeAgent.mock.calls[0]);
		expect(resumeAgent.mock.calls[0][1]).not.toHaveProperty("agents");
	});

	it("persists digest-only definitions and resumes same content, rejecting changed content from reopened JSONL", async () => {
		const root = mkdtempSync(join(tmpdir(), "cursor-custom-resume-"));
		const createAgent = vi.fn<CreateAgentFn>().mockImplementation(async () =>
			asMockSdkAgent({
				agentId: `agent-new-${createAgent.mock.calls.length}`,
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		const resumeAgent = vi.fn<ResumeAgentFn>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-new-1",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		const agents = {
			reviewer: { description: "private description", prompt: "private definition prompt", model: "inherit" as const },
		};
		const params = {
			apiKey: "test-key",
			cwd: root,
			agentMode: "agent" as const,
			modelSelection: { id: "fixture" },
			teamId: 41,
			localResume: true,
			createAgent,
			resumeAgent,
			agents,
		};
		try {
			const manager = SessionManager.create(root, join(root, "sessions"));
			const pi = createPiHarness();
			pi.appendEntry.mockImplementation((type, data) => {
				manager.appendCustomEntry(type, data);
			});
			registerCursorSessionScope(pi);
			registerCursorSessionAgentResume(pi);
			await pi.runSessionStart({ cwd: root, sessionManager: sessionManagerContext(manager) });
			manager.appendMessage({ role: "user", content: "ordinary request", timestamp: 1 });
			await pi.runBeforeAgentStart({ cwd: root, sessionManager: sessionManagerContext(manager) });
			const lease = await acquireSessionCursorAgent(params);
			expect(resumeTestUtils.stateFor(lease.scopeKey)?.pendingPublication).toBeUndefined();
			lease.commitSend(makeContext(), true)?.publish();
			expect(pi.appendEntry).not.toHaveBeenCalled();
			manager.appendMessage(makeAssistantMessage("ordinary answer"));
			await pi.runTurnEnd({}, { cwd: root, sessionManager: sessionManagerContext(manager) });
			const file = required(manager.getSessionFile());
			const persisted = readFileSync(file, "utf8");
			expect(persisted).toContain("subagents:");
			expect(persisted).not.toContain("private definition prompt");
			expect(persisted).not.toContain("private description");
			const record = manager
				.getEntries()
				.find((entry) => entry.type === "custom" && entry.customType === CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE);
			expect(record).toMatchObject({
				data: {
					runtime: "local",
					poolKey: lease.poolKey,
					agentId: lease.agent.agentId,
					sendState: {
						bootstrapped: true,
						contextFingerprint: computeCursorContextFingerprint(makeContext()),
						incrementalSendCount: 0,
					},
				},
			});

			await sessionAgentTestUtils.disposeAllSessionCursorAgents();
			resumeTestUtils.reset();
			const reopened = SessionManager.open(file, join(root, "sessions"), root);
			await pi.runSessionStart({ cwd: root, sessionManager: sessionManagerContext(reopened) });
			const resumed = await acquireSessionCursorAgent(params);
			expect(resumed.resumed).toBe(true);
			assert.isDefined(resumeAgent.mock.calls[0]);
			expect(resumeAgent.mock.calls[0][1]?.agents).toEqual(agents);
			expect(resumeAgent.mock.calls[0][1]?.teamId).toBe(41);
			expect(resumed.sendState.bootstrapped).toBe(true);

			await sessionAgentTestUtils.disposeAllSessionCursorAgents();
			resumeTestUtils.reset();
			await pi.runSessionStart({
				cwd: root,
				sessionManager: sessionManagerContext(SessionManager.open(file, join(root, "sessions"), root)),
			});
			const otherTeam = await acquireSessionCursorAgent({ ...params, teamId: 42 });
			expect(otherTeam.resumed).toBe(false);
			expect(required(createAgent.mock.calls.at(-1))[0]?.teamId).toBe(42);
			expect(otherTeam.poolKey).not.toBe(lease.poolKey);

			await sessionAgentTestUtils.disposeAllSessionCursorAgents();
			resumeTestUtils.reset();
			await pi.runSessionStart({
				cwd: root,
				sessionManager: sessionManagerContext(SessionManager.open(file, join(root, "sessions"), root)),
			});
			const changed = await acquireSessionCursorAgent({
				...params,
				agents: {
					reviewer: { ...agents.reviewer, prompt: "changed private prompt" },
				},
			});
			expect(changed.resumed).toBe(false);
			expect(changed.sendState.bootstrapped).toBe(false);
			expect(resumeAgent).toHaveBeenCalledTimes(1);
			expect(required(createAgent.mock.calls.at(-1))[0]?.agents?.["reviewer"]?.prompt).toBe("changed private prompt");
			if (
				process.env["PI_CURSOR_TEST_EVIDENCE_DIR"] !== undefined &&
				process.env["PI_CURSOR_TEST_EVIDENCE_DIR"].length > 0
			) {
				writeRawTestEvidence(process.env["PI_CURSOR_TEST_EVIDENCE_DIR"], "custom-agent-resume.jsonl", persisted);
				writeRawTestEvidence(
					process.env["PI_CURSOR_TEST_EVIDENCE_DIR"],
					"custom-agent-resume.json",
					JSON.stringify(
						{
							poolKey: lease.poolKey,
							agentId: lease.agent.agentId,
							resumed: resumed.resumed,
							changedResumed: changed.resumed,
							changedBootstrapped: changed.sendState.bootstrapped,
							resumeCalls: resumeAgent.mock.calls.length,
							createCalls: createAgent.mock.calls.length,
						},
						null,
						2,
					),
				);
			}
		} finally {
			await sessionAgentTestUtils.disposeAllSessionCursorAgents();
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("admits a persisted send state that never bootstrapped as fresh, then restarts counting at its first successful bootstrap", async () => {
		const root = mkdtempSync(join(tmpdir(), "cursor-fresh-resume-"));
		const createAgent = vi.fn<CreateAgentFn>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-recorded",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		const resumeAgent = vi.fn<ResumeAgentFn>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-recorded",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		const params = {
			apiKey: "test-key",
			cwd: root,
			agentMode: "agent" as const,
			modelSelection: { id: "fixture" },
			localResume: true,
			createAgent,
			resumeAgent,
		};
		const context = makeContext();
		try {
			const manager = SessionManager.create(root, join(root, "sessions"));
			const pi = createPiHarness();
			pi.appendEntry.mockImplementation((type, data) => {
				manager.appendCustomEntry(type, data);
			});
			registerCursorSessionScope(pi);
			registerCursorSessionAgentResume(pi);
			await pi.runSessionStart({ cwd: root, sessionManager: sessionManagerContext(manager) });
			manager.appendMessage({ role: "user", content: "ordinary request", timestamp: 1 });
			const original = await acquireSessionCursorAgent(params);
			original.commitSend(context, true)?.publish();
			manager.appendMessage(makeAssistantMessage("ordinary answer"));
			await pi.runTurnEnd({}, { cwd: root, sessionManager: sessionManagerContext(manager) });
			const published = manager
				.getEntries()
				.findLast((entry) => entry.type === "custom" && entry.customType === CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE);
			if (published?.type !== "custom" || typeof published.data !== "object" || published.data === null) {
				throw new Error("successful send did not publish a resume handle");
			}
			// Valid persisted JSON a successful send never writes: stale progress on an agent that never bootstrapped.
			manager.appendCustomEntry(CURSOR_SESSION_AGENT_RESUME_ENTRY_TYPE, {
				...published.data,
				sendState: {
					bootstrapped: false,
					contextFingerprint: computeCursorContextFingerprint(context),
					incrementalSendCount: MAX_COMPLETED_INCREMENTAL_SENDS_BEFORE_REBOOTSTRAP,
				},
			});

			await sessionAgentTestUtils.disposeAllSessionCursorAgents();
			resumeTestUtils.reset();
			const reopened = SessionManager.open(required(manager.getSessionFile()), join(root, "sessions"), root);
			await pi.runSessionStart({ cwd: root, sessionManager: sessionManagerContext(reopened) });
			const resumed = await acquireSessionCursorAgent(params);

			expect(resumed.resumed).toBe(true);
			expect(planCursorSessionSend(resumed.sendState, context)).toEqual({
				mode: "bootstrap",
				resetAgent: false,
				reason: "initial",
			});
			resumed.commitSend(context, true)?.publish();
			const bootstrapped = {
				bootstrapped: true,
				contextFingerprint: computeCursorContextFingerprint(context),
				incrementalSendCount: 0,
			};
			expect(resumed.sendState).toEqual(bootstrapped);
			expect(resumeTestUtils.stateFor(resumed.scopeKey)?.pendingPublication).toMatchObject({
				agentId: "agent-recorded",
				sendState: bootstrapped,
			});
		} finally {
			await sessionAgentTestUtils.disposeAllSessionCursorAgents();
			rmSync(root, { recursive: true, force: true });
		}
	});

	it.each([
		{ disposal: "fulfilled", dispose: () => Promise.resolve(), resumedAgain: true },
		{ disposal: "rejected", dispose: () => Promise.reject(new Error("SDK disposal failed")), resumedAgain: false },
	])(
		"releases a resumed agent's exact claim only after $disposal SDK disposal proves closure",
		async ({ disposal, dispose, resumedAgain }) => {
			// The claim outlives a failed disposal for the whole process, so each row owns its identities.
			const scopeKey = `/tmp/sessions/claim-${disposal}.jsonl`;
			const agentId = `agent-claim-${disposal}`;
			const resumeAgent = vi
				.fn<ResumeAgentFn>()
				.mockImplementation(async () =>
					asMockSdkAgent({ agentId, [Symbol.asyncDispose]: vi.fn<() => Promise<void>>(dispose) }),
				);
			const createAgent = vi.fn<CreateAgentFn>().mockResolvedValue(
				asMockSdkAgent({
					agentId: `${agentId}-new`,
					[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
				}),
			);
			cursorSessionScopeTestUtils.set("/tmp/project", scopeKey);
			resumeTestUtils.set({
				scopeKey,
				sessionFile: scopeKey,
				cwd: "/tmp/project",
				branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
				compactionGeneration: 0,
				activeHandle: {
					version: 2,
					runtime: "local",
					agentId,
					scopeKey,
					sessionFile: scopeKey,
					cwd: "/tmp/project",
					poolKey: historicalPoolKey(scopeKey),
					branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
					compactionGeneration: 0,
					sendState: {
						bootstrapped: true,
						contextFingerprint: computeCursorContextFingerprint(makeContext()),
						incrementalSendCount: 0,
					},
					createdAt: "2026-07-07T00:00:00.000Z",
					storeIdentity: {
						version: 1,
						stateRoot: buildCursorSessionStateRoot("/tmp/cursor-sdk-state/workspace", scopeKey),
					},
				},
			});
			const params = {
				apiKey: "test-key",
				agentMode: "agent" as const,
				cwd: "/tmp/project",
				modelSelection: { id: "composer-2.5" },
				localResume: true,
				createAgent,
				resumeAgent,
			};

			expect((await acquireSessionCursorAgent(params)).resumed).toBe(true);
			await sessionAgentTestUtils.resetSessionCursorAgent(scopeKey);
			const next = await acquireSessionCursorAgent(params);

			expect(resumeAgent).toHaveBeenCalledTimes(resumedAgain ? 2 : 1);
			expect(next.resumed).toBe(resumedAgain);
			expect(next.agent.agentId).toBe(resumedAgain ? agentId : `${agentId}-new`);
		},
	);

	it("does not resume recorded agents unless local resume is enabled", async () => {
		const scopeKey = "/tmp/sessions/test.jsonl";
		const createAgent = vi.fn<CreateAgentFn>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-new",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		const resumeAgent = vi.fn<ResumeAgentFn>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-recorded",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		cursorSessionScopeTestUtils.set("/tmp/project", scopeKey);
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
			resumeAgent,
		};
		resumeTestUtils.set({
			scopeKey,
			sessionFile: scopeKey,
			cwd: "/tmp/project",
			branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
			compactionGeneration: 0,
			activeHandle: {
				version: 2,
				storeIdentity: { version: 1, stateRoot: "/tmp/cursor-sdk-state/workspace" },
				runtime: "local",
				agentId: "agent-recorded",
				scopeKey,
				sessionFile: scopeKey,
				cwd: "/tmp/project",
				poolKey: historicalPoolKey(scopeKey),
				branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
				compactionGeneration: 0,
				sendState: {
					bootstrapped: true,
					contextFingerprint: computeCursorContextFingerprint(makeContext()),
					incrementalSendCount: 0,
				},
				createdAt: "2026-07-07T00:00:00.000Z",
			},
		});

		const lease = await acquireSessionCursorAgent(params);

		expect(lease.resumed).toBe(false);
		expect(lease.agent.agentId).toBe("agent-new");
		expect(resumeAgent).not.toHaveBeenCalled();
		expect(createAgent).toHaveBeenCalledTimes(1);
	});

	it.each(["store open", "Agent.resume"] as const)(
		"falls back from a recorded workspace store to the per-session store when %s fails",
		async (failure) => {
			const storeMock = installCursorSessionStoreMock();
			if (failure === "store open") {
				storeMock.openSqliteStore.mockRejectedValueOnce(new Error("workspace index.db is locked"));
			}
			const scopeKey = "/tmp/sessions/test.jsonl";
			const createAgent = vi.fn<CreateAgentFn>().mockResolvedValue(
				asMockSdkAgent({
					agentId: "agent-new",
					[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
				}),
			);
			const resumeAgent = vi.fn<ResumeAgentFn>().mockRejectedValue(new Error("Agent agent-recorded not found"));
			cursorSessionScopeTestUtils.set("/tmp/project", scopeKey);
			const agents = { reviewer: { description: "D", prompt: "P", model: "inherit" as const } };
			const params = {
				apiKey: "test-key",
				agentMode: "agent" as const,
				cwd: "/tmp/project",
				modelSelection: { id: "composer-2.5" },
				localResume: true,
				createAgent,
				resumeAgent,
				agents,
			};
			resumeTestUtils.set({
				scopeKey,
				sessionFile: scopeKey,
				cwd: "/tmp/project",
				branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
				compactionGeneration: 0,
				activeHandle: {
					version: 2,
					storeIdentity: { version: 1, stateRoot: "/tmp/cursor-sdk-state/workspace" },
					runtime: "local",
					agentId: "agent-recorded",
					scopeKey,
					sessionFile: scopeKey,
					cwd: "/tmp/project",
					poolKey: `${historicalPoolKey(scopeKey)}\0subagents:77ec30f9ad60c1b60d34bf999c9d4e68d5d89b86ee31c3d139084d1c2a2f37c0`,
					branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
					compactionGeneration: 0,
					sendState: {
						bootstrapped: true,
						contextFingerprint: computeCursorContextFingerprint(makeContext()),
						incrementalSendCount: 0,
					},
					createdAt: "2026-07-07T00:00:00.000Z",
				},
			});

			const lease = await acquireSessionCursorAgent(params);

			expect(storeMock.openSqliteStore).toHaveBeenNthCalledWith(1, {
				workspaceRef: "/tmp/project",
				stateRoot: toNamespacedPath("/tmp/cursor-sdk-state/workspace"),
			});
			expect(storeMock.openSqliteStore).toHaveBeenNthCalledWith(2, {
				workspaceRef: "/tmp/project",
				stateRoot: toNamespacedPath(buildCursorSessionStateRoot("/tmp/cursor-sdk-state/workspace", scopeKey)),
			});
			expect(resumeAgent).toHaveBeenCalledTimes(failure === "Agent.resume" ? 1 : 0);
			const expectedResumeStore =
				failure === "Agent.resume" ? sessionStoreBackedBy(required(storeMock.stores[0])) : undefined;
			expect(resumeAgent.mock.calls[0]?.[1]?.local?.store).toEqual(expectedResumeStore);
			expect(resumeAgent.mock.calls[0]?.[1]?.agents).toEqual(failure === "Agent.resume" ? agents : undefined);
			const createdStore = storeMock.stores[failure === "Agent.resume" ? 1 : 0];
			assert.isDefined(createdStore);
			assert.isDefined(createAgent.mock.calls[0]);
			expect(lease.store).toEqual(sessionStoreBackedBy(createdStore));
			expect(createAgent.mock.calls[0][0]?.local?.store).toBe(lease.store);
			expect(createAgent.mock.calls[0][0]?.agents).toEqual(agents);
			expect(lease.resumed).toBe(false);
			expect(lease.resumeNotice).toContain("Could not resume prior Cursor agent");
			expect(lease.sendState.bootstrapped).toBe(false);
		},
	);

	it("never opens a shared workspace store with fileless removal ownership", async () => {
		const storeMock = installCursorSessionStoreMock();
		const sessionId = "ephemeral";
		const scopeKey = `${cursorSessionScopeTestUtils.EPHEMERAL_SESSION_SCOPE_PREFIX}${sessionId}`;
		const createAgent = vi.fn<CreateAgentFn>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-new",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		const resumeAgent = vi.fn<ResumeAgentFn>();
		cursorSessionScopeTestUtils.set("/tmp/project", undefined, sessionId);
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			localResume: true,
			createAgent,
			resumeAgent,
		};
		resumeTestUtils.set({
			scopeKey,
			sessionId,
			cwd: "/tmp/project",
			branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
			compactionGeneration: 0,
			activeHandle: {
				version: 2,
				storeIdentity: { version: 1, stateRoot: "/tmp/cursor-sdk-state/workspace" },
				runtime: "local",
				agentId: "agent-recorded",
				scopeKey,
				sessionId,
				cwd: "/tmp/project",
				poolKey: historicalPoolKey(scopeKey),
				branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
				compactionGeneration: 0,
				sendState: { bootstrapped: true, contextFingerprint: "old", incrementalSendCount: 1 },
				createdAt: "2026-07-07T00:00:00.000Z",
			},
		});

		const lease = await acquireSessionCursorAgent(params);

		expect(storeMock.openSqliteStore).toHaveBeenCalledTimes(1);
		assert.isDefined(storeMock.openedOptions[0]);
		expect(storeMock.openedOptions[0].stateRoot).toContain("pi-sessions");
		expect(storeMock.openedOptions[0].stateRoot).not.toBe(toNamespacedPath("/tmp/cursor-sdk-state/workspace"));
		expect(resumeAgent).not.toHaveBeenCalled();
		assert.isDefined(storeMock.stores[0]);
		assert.isDefined(createAgent.mock.calls[0]);
		expect(createAgent.mock.calls[0][0]?.local?.store).toEqual(sessionStoreBackedBy(storeMock.stores[0]));
		expect(lease.resumeNotice).toBeUndefined();
	});

	it("creates in the current session store and reports continuity when a recorded store identity is stale", async () => {
		const scopeKey = "/tmp/sessions/test.jsonl";
		const createAgent = vi.fn<CreateAgentFn>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-new",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		const resumeAgent = vi.fn<ResumeAgentFn>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-recorded",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		cursorSessionScopeTestUtils.set("/tmp/project", scopeKey);
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			localResume: true,
			createAgent,
			resumeAgent,
		};
		resumeTestUtils.set({
			scopeKey,
			sessionFile: scopeKey,
			cwd: "/tmp/project",
			branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
			compactionGeneration: 0,
			activeHandle: {
				version: 2,
				runtime: "local",
				agentId: "agent-recorded",
				scopeKey,
				sessionFile: scopeKey,
				cwd: "/tmp/project",
				poolKey: historicalPoolKey(scopeKey),
				branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
				compactionGeneration: 0,
				sendState: {
					bootstrapped: true,
					contextFingerprint: computeCursorContextFingerprint(makeContext()),
					incrementalSendCount: 0,
				},
				createdAt: "2026-07-07T00:00:00.000Z",
				storeIdentity: { version: 1, stateRoot: "/tmp/stale-sdk-root" },
			},
		});

		const lease = await acquireSessionCursorAgent(params);

		expect(lease.resumed).toBe(false);
		expect(lease.resumeNotice).toContain("Could not resume prior Cursor agent");
		expect(resumeAgent).not.toHaveBeenCalled();
		expect(createAgent).toHaveBeenCalledTimes(1);
	});

	it("refreshes resume persistence on a pooled agent across false, true, and false leases", async () => {
		const createAgent = vi.fn<CreateAgentFn>().mockResolvedValue(
			asMockSdkAgent({
				agentId: "agent-1",
				[Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			}),
		);
		const scopeKey = "/tmp/sessions/test.jsonl";
		cursorSessionScopeTestUtils.set("/tmp/project", scopeKey);
		resumeTestUtils.set({
			scopeKey,
			sessionFile: scopeKey,
			cwd: "/tmp/project",
			branchPathHash: resumeTestUtils.EMPTY_BRANCH_HASH,
			compactionGeneration: 0,
		});
		const context = makeContext([{ role: "user", content: "Hello", timestamp: 1 }]);
		const params = {
			apiKey: "test-key",
			agentMode: "agent" as const,
			cwd: "/tmp/project",
			modelSelection: { id: "composer-2.5" },
			createAgent,
		};

		const disabled = await acquireSessionCursorAgent({ ...params, localResume: false });
		expect(disabled.commitSend(context, true)).toBeUndefined();

		const enabled = await acquireSessionCursorAgent({ ...params, localResume: true });
		enabled.commitSend(context, false)?.publish();
		expect(resumeTestUtils.stateFor(scopeKey)?.pendingPublication).toMatchObject({ agentId: "agent-1" });
		enabled.trackRunCompletion(Promise.resolve());

		const disabledAgain = await acquireSessionCursorAgent({ ...params, localResume: false });
		expect(disabledAgain.commitSend(context, false)).toBeUndefined();
		expect(disabled.agent).toBe(enabled.agent);
		expect(enabled.agent).toBe(disabledAgain.agent);
		expect(createAgent).toHaveBeenCalledTimes(1);
	});
});
