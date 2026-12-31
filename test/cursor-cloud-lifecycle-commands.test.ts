import { asRecord } from "../src/cursor-record-utils.js";
import { required } from "./helpers/required.js";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { CLOUD_LIFECYCLE_ENTRY_TYPE } from "../shared/cursor-cloud-lifecycle-constants.mjs";
import { __testUtils as cloudLifecycleJournalTestUtils } from "../src/cursor-cloud-lifecycle-journal.js";
import {
	__testUtils as cloudLifecycleTestUtils,
	recordCursorCloudLifecycleRun,
} from "../src/cursor-cloud-lifecycle.js";
import * as sdkRuntime from "../src/cursor-sdk-runtime.js";
import { createExtensionTestContext, makeAssistantMessage } from "./helpers/pi-harness.js";
import {
	cloudAgentId,
	createCloudLifecycleHarness,
	recordEntry,
	useCloudLifecycleTestState,
	type CloudOperation,
} from "./helpers/cursor-cloud-lifecycle-fixture.js";

describe("Cursor cloud lifecycle mutation commands", () => {
	useCloudLifecycleTestState();

	it.each([undefined, 47])("archives and deletes using the original team (%s) after a team switch", async (teamId) => {
		using tempDirWorkspace = mkdtempDisposableSync(join(tmpdir(), "cursor-cloud-team-"));
		const tempDir = tempDirWorkspace.path;
		try {
			const manager = SessionManager.create(tempDir, tempDir);
			manager.appendMessage({ role: "user", content: "request", timestamp: 1 });
			const pi = createCloudLifecycleHarness(manager);

			const sessionManager = manager;
			await pi.runSessionStart({ sessionManager });
			const agentId = cloudAgentId();
			expect(recordCursorCloudLifecycleRun({ agentId, branches: [] }, { teamId })).toBe(true);
			vi.stubEnv("PI_CURSOR_TEAM_ID", "88");
			const operations = {
				archive: vi.fn<CloudOperation>().mockResolvedValue(undefined),
				delete: vi.fn<CloudOperation>().mockResolvedValue(undefined),
			};
			cloudLifecycleTestUtils.setSdkOperations(operations);
			await pi.runCommand("cursor-cloud", `archive ${agentId}`, { sessionManager });
			await pi.runCommand("cursor-cloud", `delete ${agentId} --yes`, { sessionManager });
			const expected = teamId === undefined ? { apiKey: "test-key" } : { apiKey: "test-key", teamId };
			expect(operations.archive.mock.calls).toStrictEqual([[agentId, expected]]);
			expect(operations.delete.mock.calls).toStrictEqual([[agentId, expected]]);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it.each(["archive", "delete"] as const)(
		"keeps %s intent and result in A's durable journal across auth/SDK awaits",
		async (action) => {
			using tempDirWorkspace = mkdtempDisposableSync(join(tmpdir(), "cursor-cloud-command-owners-"));
			const tempDir = tempDirWorkspace.path;
			const makeOwner = (id: string) => {
				const manager = SessionManager.create(tempDir, tempDir, { id });
				manager.appendMessage({ role: "user", content: id, timestamp: 1 });
				const pi = createCloudLifecycleHarness(manager);

				return {
					pi,
					manager,
					sessionManager: {
						getBranch: () => manager.getBranch(),
						getSessionFile: () => manager.getSessionFile(),
						getSessionId: () => manager.getSessionId(),
					},
				};
			};
			const a = makeOwner("command-A");
			await a.pi.runSessionStart({ sessionManager: a.sessionManager });
			expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(), branches: [] })).toBe(true);
			const authEntered = Promise.withResolvers<undefined>();
			const auth = Promise.withResolvers<string>();
			cloudLifecycleTestUtils.setRuntimeApiKeyResolver(() => {
				authEntered.resolve(undefined);
				return auth.promise;
			});
			const sdkEntered = Promise.withResolvers<undefined>();
			const sdk = Promise.withResolvers<undefined>();
			const operation = vi.fn<() => Promise<void>>(() => {
				sdkEntered.resolve(undefined);
				return sdk.promise;
			});
			cloudLifecycleTestUtils.setSdkOperations({ archive: operation, delete: operation });
			const command = a.pi.runCommand(
				"cursor-cloud",
				`${action} ${cloudAgentId()}${action === "delete" ? " --yes" : ""}`,
				{ sessionManager: a.sessionManager },
			);
			await authEntered.promise;
			const b = makeOwner("command-B");
			await b.pi.runSessionStart({ sessionManager: b.sessionManager });
			const beforeB = readFileSync(required(b.manager.getSessionFile()), "utf8");
			auth.resolve("test-key");
			await sdkEntered.promise;
			await b.pi.runSessionStart({ sessionManager: b.sessionManager });
			sdk.resolve(undefined);
			await command;
			const journal = readFileSync(
				cloudLifecycleJournalTestUtils.durableLedgerPath(
					required(a.manager.getSessionFile()),
					a.manager.getSessionId(),
				),
				"utf8",
			)
				.trim()
				.split("\n")
				.map((line) => required(asRecord(JSON.parse(line))));
			expect(journal.map((entry) => entry["action"])).toEqual(["record", `${action}_intent`, action]);
			expect(
				journal.every(
					(entry) =>
						entry["sessionId"] === a.manager.getSessionId() && entry["sessionFile"] === a.manager.getSessionFile(),
				),
			).toBe(true);
			expect(readFileSync(required(b.manager.getSessionFile()), "utf8")).toBe(beforeB);
			expect(() =>
				readFileSync(
					cloudLifecycleJournalTestUtils.durableLedgerPath(
						required(b.manager.getSessionFile()),
						b.manager.getSessionId(),
					),
				),
			).toThrow(/ENOENT/);
		},
	);

	it("rechecks the original public branch after asynchronous SDK preparation before recording an intent", async () => {
		using tempDirWorkspace = mkdtempDisposableSync(join(tmpdir(), "cursor-cloud-prepare-authority-"));
		const tempDir = tempDirWorkspace.path;
		const manager = SessionManager.create(tempDir, tempDir);
		manager.appendMessage(makeAssistantMessage("persist original owner"));
		const unrecordedLeaf = required(manager.getLeafId());
		const sessionManager = manager;
		const pi = createCloudLifecycleHarness(manager);

		await pi.runSessionStart({ sessionManager });
		expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(), branches: [] })).toBe(true);
		const path = cloudLifecycleJournalTestUtils.durableLedgerPath(
			required(manager.getSessionFile()),
			manager.getSessionId(),
		);
		const before = readFileSync(path, "utf8");
		cloudLifecycleTestUtils.setSdkOperations(undefined);
		const sdk = await import("@cursor/sdk");
		const archive = vi.spyOn(sdk.Agent, "archive").mockResolvedValue(undefined);
		const entered = Promise.withResolvers<undefined>();
		const prepared = Promise.withResolvers<sdkRuntime.CursorSdkModule>();
		const load = vi.spyOn(sdkRuntime, "loadCursorSdk").mockImplementation(() => {
			entered.resolve(undefined);
			return prepared.promise;
		});
		try {
			const command = pi.runCommand("cursor-cloud", `archive ${cloudAgentId()}`, { sessionManager });
			await entered.promise;
			manager.branch(unrecordedLeaf);
			prepared.resolve(sdk);
			await command;
			expect(archive).not.toHaveBeenCalled();
			expect(readFileSync(path, "utf8")).toBe(before);
		} finally {
			load.mockRestore();
			archive.mockRestore();
		}
	});

	it("keeps mutation intent pending when durable sidecar result writes fail", async () => {
		using tempDirWorkspace = mkdtempDisposableSync(join(tmpdir(), "cursor-cloud-delete-reconcile-"));
		const tempDir = tempDirWorkspace.path;
		const manager = SessionManager.create(tempDir, tempDir, { id: "cloud-delete-reconcile" });
		manager.appendMessage({ role: "user", content: "root", timestamp: 1 });
		manager.appendMessage(makeAssistantMessage("root"));
		const sessionManager = manager;
		const pi = createCloudLifecycleHarness(manager);

		await pi.runSessionStart({ cwd: tempDir, sessionManager });
		expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(1), branches: [] })).toBe(true);
		expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(2), branches: [] })).toBe(true);

		const archive = vi.fn<CloudOperation>().mockResolvedValue(undefined);
		const deleteAgent = vi.fn<CloudOperation>().mockResolvedValue(undefined);
		cloudLifecycleTestUtils.setSdkOperations({ archive, delete: deleteAgent });
		cloudLifecycleJournalTestUtils.setDurableWriter(() => false);
		expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(3), branches: [] })).toBe(false);
		cloudLifecycleJournalTestUtils.setDurableWriter(undefined);
		await pi.runCommand("cursor-cloud", `archive ${cloudAgentId(3)}`, { cwd: tempDir, sessionManager });
		await pi.runCommand("cursor-cloud", `archive ${cloudAgentId(3)}`, { cwd: tempDir, sessionManager });

		cloudLifecycleJournalTestUtils.setDurableWriter(
			(data) => data.action === "archive_intent" || data.action === "delete_intent",
		);
		await pi.runCommand("cursor-cloud", `archive ${cloudAgentId(1)}`, { cwd: tempDir, sessionManager });
		await pi.runCommand("cursor-cloud", `archive ${cloudAgentId(1)}`, { cwd: tempDir, sessionManager });
		await pi.runCommand("cursor-cloud", `delete ${cloudAgentId(2)} --yes`, { cwd: tempDir, sessionManager });
		await pi.runCommand("cursor-cloud", `archive ${cloudAgentId(2)}`, { cwd: tempDir, sessionManager });
		// Agent 3's archive result is durable; its later delete result is not.
		await pi.runCommand("cursor-cloud", `delete ${cloudAgentId(3)} --yes`, { cwd: tempDir, sessionManager });
		await pi.runCommand("cursor-cloud", `delete ${cloudAgentId(3)} --yes`, { cwd: tempDir, sessionManager });
		const notify = vi.fn<(message: string, type?: "info" | "warning" | "error") => void>();
		await pi.runCommand("cursor-cloud", "list", { cwd: tempDir, sessionManager, ui: { notify } });
		expect(notify.mock.calls.at(-1)?.[0]).toContain(`${cloudAgentId(3)} (archived, delete pending)`);

		expect(archive).toHaveBeenCalledTimes(2);
		expect(deleteAgent).toHaveBeenCalledTimes(2);
	});

	it("records durable mutation intent and result when Pi mirror appends fail", async () => {
		using tempDirWorkspace = mkdtempDisposableSync(join(tmpdir(), "cursor-cloud-mutation-protocol-"));
		const tempDir = tempDirWorkspace.path;
		const manager = SessionManager.create(tempDir, tempDir, { id: "cloud-mutation-protocol" });
		manager.appendMessage({ role: "user", content: "root", timestamp: 1 });
		manager.appendMessage(makeAssistantMessage("root"));
		const sessionManager = manager;
		const pi = createCloudLifecycleHarness(manager);

		await pi.runSessionStart({ cwd: tempDir, sessionManager });
		expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(), branches: [] })).toBe(true);
		pi.appendEntry.mockImplementation(() => {
			throw new Error("Pi mirror unavailable");
		});
		const archive = vi.fn<CloudOperation>().mockResolvedValue(undefined);
		cloudLifecycleTestUtils.setSdkOperations({ archive, delete: vi.fn<CloudOperation>() });

		await pi.runCommand("cursor-cloud", `archive ${cloudAgentId()}`, { cwd: tempDir, sessionManager });
		await pi.runCommand("cursor-cloud", `archive ${cloudAgentId()}`, { cwd: tempDir, sessionManager });

		expect(archive).toHaveBeenCalledTimes(1);
		const journal = readFileSync(
			cloudLifecycleJournalTestUtils.durableLedgerPath(required(manager.getSessionFile()), manager.getSessionId()),
			"utf8",
		);
		expect(journal).toContain('"action":"archive_intent"');
		expect(journal).toContain('"action":"archive"');
	});

	it("rejects non-exact hostile agent IDs from lifecycle persistence and mutation", async () => {
		const archive = vi.fn<CloudOperation>().mockResolvedValue(undefined);
		cloudLifecycleTestUtils.setSdkOperations({ archive, delete: vi.fn<CloudOperation>() });
		cloudLifecycleJournalTestUtils.setDurableWriter(() => true);
		const pi = createCloudLifecycleHarness();

		const hostileAgentId = "bc-00000000-0000-0000-0000-000000000001\u0085";
		const malformedIds = [
			hostileAgentId,
			"bc-000000000000-0000-0000-0000-000000000001",
			"bc-00000000-0000-0000-0000-00000000000g",
			"bc-00000000-0000-0000-0000-000000000001-extra",
			"bc-agent-1",
		];

		for (const agentId of malformedIds) {
			expect(recordCursorCloudLifecycleRun({ agentId, runId: "run-1", branches: [] }), agentId).toBe(false);
		}
		await pi.runCommand("cursor-cloud", `archive ${hostileAgentId}`, {
			sessionManager: { getBranch: vi.fn<() => SessionEntry[]>(() => [recordEntry(hostileAgentId), recordEntry()]) },
		});

		expect(pi.appendEntry).not.toHaveBeenCalled();
		expect(archive).not.toHaveBeenCalled();
	});

	it("does not reconcile a fileless orphan or call the SDK when Cloud auth is missing", async () => {
		using tempDirWorkspace = mkdtempDisposableSync(join(tmpdir(), "cursor-cloud-missing-auth-"));
		const tempDir = tempDirWorkspace.path;
		const original = SessionManager.create(tempDir, tempDir, { id: "missing-auth-orphan" });
		original.appendMessage({ role: "user", content: "first turn", timestamp: 1 });
		const originalSessionManager = {
			getBranch: () => original.getBranch(),
			getSessionFile: () => original.getSessionFile(),
			getSessionId: () => original.getSessionId(),
		};
		const pi = createCloudLifecycleHarness(original);

		await pi.runSessionStart({ cwd: tempDir, sessionManager: originalSessionManager });
		expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(), branches: [] })).toBe(true);
		const journalPath = cloudLifecycleJournalTestUtils.durableLedgerPath(
			required(original.getSessionFile()),
			original.getSessionId(),
		);
		const journalBefore = readFileSync(journalPath, "utf8");

		const restarted = SessionManager.create(tempDir, tempDir, { id: original.getSessionId() });
		pi.appendEntry.mockImplementation((customType, data) => restarted.appendCustomEntry(customType, data));
		pi.appendEntry.mockClear();
		await pi.runSessionStart({ cwd: tempDir, sessionManager: restarted });
		const archive = vi.fn<CloudOperation>().mockResolvedValue(undefined);
		cloudLifecycleTestUtils.setSdkOperations({ archive, delete: vi.fn<CloudOperation>() });
		cloudLifecycleTestUtils.setRuntimeApiKeyResolver(async () => undefined);

		await pi.runCommand("cursor-cloud", `archive ${cloudAgentId()}`, { cwd: tempDir, sessionManager: restarted });

		expect(archive).not.toHaveBeenCalled();
		expect(pi.appendEntry).not.toHaveBeenCalled();
		expect(readFileSync(journalPath, "utf8")).toBe(journalBefore);
	});

	it("resolves mutation auth through the command ModelRegistry and normalizes placeholders", async () => {
		const originalKey = process.env["CURSOR_API_KEY"];
		process.env["CURSOR_API_KEY"] = "env-key";
		cloudLifecycleTestUtils.setRuntimeApiKeyResolver(undefined);
		const archive = vi.fn<CloudOperation>().mockResolvedValue(undefined);
		cloudLifecycleTestUtils.setSdkOperations({ archive, delete: vi.fn<CloudOperation>() });
		const { modelRegistry } = createExtensionTestContext();
		const getApiKeyForProvider = vi.spyOn(modelRegistry, "getApiKeyForProvider").mockResolvedValue("$CURSOR_API_KEY");
		cloudLifecycleJournalTestUtils.setDurableWriter(() => true);
		const pi = createCloudLifecycleHarness();

		try {
			await pi.runCommand("cursor-cloud", `archive ${cloudAgentId()}`, {
				modelRegistry,
				sessionManager: { getBranch: vi.fn<() => SessionEntry[]>(() => [recordEntry()]) },
			});
			expect(getApiKeyForProvider).toHaveBeenCalledWith("cursor");
			expect(archive).toHaveBeenCalledWith(cloudAgentId(), { apiKey: "env-key" });
		} finally {
			getApiKeyForProvider.mockRestore();
			if (originalKey === undefined) {
				delete process.env["CURSOR_API_KEY"];
			} else {
				process.env["CURSOR_API_KEY"] = originalKey;
			}
		}
	});

	it("deletes exactly one recorded bc- cloud agent only with --yes", async () => {
		const archive = vi.fn<CloudOperation>().mockResolvedValue(undefined);
		const deleteAgent = vi.fn<CloudOperation>().mockResolvedValue(undefined);
		cloudLifecycleTestUtils.setSdkOperations({ archive, delete: deleteAgent });
		cloudLifecycleJournalTestUtils.setDurableWriter(() => true);
		const pi = createCloudLifecycleHarness();

		const branch = [recordEntry()];

		await pi.runCommand("cursor-cloud", `delete ${cloudAgentId()}`, {
			sessionManager: { getBranch: vi.fn<() => SessionEntry[]>(() => branch) },
		});
		expect(deleteAgent).not.toHaveBeenCalled();
		await pi.runCommand("cursor-cloud", `delete ${cloudAgentId()} --yes`, {
			sessionManager: { getBranch: vi.fn<() => SessionEntry[]>(() => branch) },
		});

		expect(deleteAgent).toHaveBeenCalledTimes(1);
		expect(deleteAgent.mock.calls[0]?.[0]).toBe(cloudAgentId());
		expect(pi.appendEntry).toHaveBeenCalledWith(
			CLOUD_LIFECYCLE_ENTRY_TYPE,
			expect.objectContaining({
				action: "delete",
				runtime: "cloud",
				agentId: cloudAgentId(),
			}),
		);
	});

	it("rejects empty, non-cloud, wildcard, unrecorded, and bulk IDs before SDK calls", async () => {
		const archive = vi.fn<CloudOperation>().mockResolvedValue(undefined);
		const deleteAgent = vi.fn<CloudOperation>().mockResolvedValue(undefined);
		cloudLifecycleTestUtils.setSdkOperations({ archive, delete: deleteAgent });
		cloudLifecycleJournalTestUtils.setDurableWriter(() => true);
		const pi = createCloudLifecycleHarness();

		const ctx = { sessionManager: { getBranch: vi.fn<() => SessionEntry[]>(() => [recordEntry()]) } };

		await pi.runCommand("cursor-cloud", "archive", ctx);
		await pi.runCommand("cursor-cloud", "archive local-agent-1", ctx);
		await pi.runCommand("cursor-cloud", "delete bc-* --yes", ctx);
		await pi.runCommand("cursor-cloud", `delete ${cloudAgentId(2)} --yes`, ctx);
		await pi.runCommand("cursor-cloud", `delete ${cloudAgentId()} ${cloudAgentId(2)} --yes`, ctx);

		expect(archive).not.toHaveBeenCalled();
		expect(deleteAgent).not.toHaveBeenCalled();
		expect(pi.appendEntry).not.toHaveBeenCalled();
	});
});
