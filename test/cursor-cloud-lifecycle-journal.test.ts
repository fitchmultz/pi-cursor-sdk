import { asRecord, getField } from "../src/cursor-record-utils.js";
import { required } from "./helpers/required.js";
import {
	chmodSync,
	existsSync,
	mkdtempDisposableSync,
	readFileSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assert, describe, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { CLOUD_LIFECYCLE_ENTRY_TYPE } from "../shared/cursor-cloud-lifecycle-constants.mjs";
import { __testUtils as cloudLifecycleJournalTestUtils } from "../src/cursor-cloud-lifecycle-journal.js";
import {
	__testUtils as cloudLifecycleTestUtils,
	recordCursorCloudLifecycleRun,
} from "../src/cursor-cloud-lifecycle.js";
import { makeAssistantMessage } from "./helpers/pi-harness.js";
import {
	cloudAgentId,
	createCloudLifecycleHarness,
	resetCloudLifecycleTestState,
	useCloudLifecycleTestState,
	type CloudOperation,
} from "./helpers/cursor-cloud-lifecycle-fixture.js";

describe("Cursor cloud lifecycle durable journal and branch recovery", () => {
	useCloudLifecycleTestState();

	it("rejects a symlinked lifecycle journal without reading or modifying its target", async () => {
		using tempDirWorkspace = mkdtempDisposableSync(join(tmpdir(), "cursor-cloud-journal-nofollow-"));
		const tempDir = tempDirWorkspace.path;
		using outsideDirWorkspace = mkdtempDisposableSync(join(tmpdir(), "cursor-cloud-journal-target-"));
		const outsideDir = outsideDirWorkspace.path;
		const manager = SessionManager.create(tempDir, tempDir, { id: "journal-nofollow" });
		manager.appendMessage({ role: "user", content: "root", timestamp: 1 });
		manager.appendMessage(makeAssistantMessage("persist session"));
		const recordedAgent = cloudAgentId(1);
		const forgedAgent = cloudAgentId(2);
		manager.appendCustomEntry(CLOUD_LIFECYCLE_ENTRY_TYPE, {
			action: "record",
			runtime: "cloud",
			agentId: recordedAgent,
			timestamp: "2026-07-07T00:00:00.000Z",
			branches: [],
		});
		const sessionManager = manager;
		const target = join(outsideDir, "forged.journal");
		const forged = `${JSON.stringify({
			version: 1,
			sessionId: manager.getSessionId(),
			sessionFile: manager.getSessionFile(),
			anchorEntryId: manager.getLeafId(),
			action: "record",
			runtime: "cloud",
			agentId: forgedAgent,
			timestamp: "2026-07-07T00:00:01.000Z",
			branches: [],
		})}\n`;
		writeFileSync(target, forged);
		chmodSync(target, 0o640);
		const journal = cloudLifecycleJournalTestUtils.durableLedgerPath(
			required(manager.getSessionFile()),
			manager.getSessionId(),
		);
		symlinkSync(target, journal);
		const targetMode = statSync(target).mode & 0o777;
		const archive = vi.fn<CloudOperation>().mockResolvedValue(undefined);
		cloudLifecycleTestUtils.setSdkOperations({ archive, delete: vi.fn<CloudOperation>() });
		const pi = createCloudLifecycleHarness(manager);

		await pi.runSessionStart({ cwd: tempDir, sessionManager });

		await expect(pi.runCommand("cursor-cloud", "list", { cwd: tempDir, sessionManager })).rejects.toThrow(
			"path is not a regular file",
		);
		expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(3), branches: [] })).toBe(false);
		await expect(
			pi.runCommand("cursor-cloud", `archive ${recordedAgent}`, { cwd: tempDir, sessionManager }),
		).rejects.toThrow("path is not a regular file");

		expect(archive).not.toHaveBeenCalled();
		expect(readFileSync(target, "utf8")).toBe(forged);
		expect(statSync(target).mode & 0o777).toBe(targetMode);
	});

	it("recovers a legacy fileless ledger across real timestamped SessionManager paths", async () => {
		using tempDirWorkspace = mkdtempDisposableSync(join(tmpdir(), "cursor-cloud-lifecycle-"));
		const tempDir = tempDirWorkspace.path;
		const sessionId = "first-turn-cloud-recovery";
		// Model the legacy crash-before-persistence boundary without undoing the
		// current host's first-user persistence guarantee.
		const firstManager = SessionManager.inMemory(tempDir, { id: sessionId });
		firstManager.appendMessage({ role: "user", content: "start cloud work", timestamp: 1 });
		const firstSessionFile = required(SessionManager.create(tempDir, tempDir, { id: sessionId }).getSessionFile());
		const firstSessionManager = {
			getBranch: () => firstManager.getBranch(),
			getSessionFile: () => firstSessionFile,
			getSessionId: () => firstManager.getSessionId(),
		};
		const pi = createCloudLifecycleHarness(firstManager);

		await pi.runSessionStart({ sessionManager: firstSessionManager });
		const ledgerPath = cloudLifecycleJournalTestUtils.durableLedgerPath(firstSessionFile, sessionId);
		writeFileSync(ledgerPath, '{"partial":');

		expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(), branches: [] })).toBe(true);
		const ledgerLines = readFileSync(ledgerPath, "utf8").trim().split(/\r?\n/);
		expect(existsSync(firstSessionFile)).toBe(false);
		expect(statSync(ledgerPath).mode & 0o777).toBe(0o600);
		expect(ledgerLines[0]).toBe('{"partial":');
		expect(JSON.parse(required(ledgerLines[1]))).toMatchObject({
			version: 1,
			sessionId,
			anchorEntryId: null,
			action: "record",
			agentId: cloudAgentId(),
		});

		await new Promise<void>((resolve) => {
			setTimeout(resolve, 2);
		});
		const recoveryManager = SessionManager.create(tempDir, tempDir, { id: sessionId });
		const recoverySessionFile = required(recoveryManager.getSessionFile());
		const recoverySessionManager = {
			getBranch: () => recoveryManager.getBranch(),
			getSessionFile: () => recoverySessionFile,
			getSessionId: () => recoveryManager.getSessionId(),
		};
		expect(recoverySessionFile).not.toBe(firstSessionFile);
		expect(cloudLifecycleJournalTestUtils.durableLedgerPath(recoverySessionFile, sessionId)).toBe(ledgerPath);
		recoveryManager.appendMessage({ role: "user", content: "recover cloud work", timestamp: 2 });
		recoveryManager.appendMessage(makeAssistantMessage("recovery session persisted"));
		expect(existsSync(recoverySessionFile)).toBe(true);

		resetCloudLifecycleTestState();
		const archive = vi.fn<CloudOperation>().mockResolvedValue(undefined);
		cloudLifecycleTestUtils.setSdkOperations({ archive, delete: vi.fn<CloudOperation>() });
		const recoveryPi = createCloudLifecycleHarness(recoveryManager);
		await recoveryPi.runSessionStart({ sessionManager: recoverySessionManager });
		await recoveryPi.runCommand("cursor-cloud", `archive ${cloudAgentId()}`, {
			sessionManager: recoverySessionManager,
		});

		expect(archive).toHaveBeenCalledTimes(1);
		expect(archive.mock.calls[0]?.[0]).toBe(cloudAgentId());
		expect(readFileSync(ledgerPath, "utf8").trim().split(/\r?\n/)).toHaveLength(5);
	});

	it("anchors a framed first-user ledger to the persisted Pi entry and reads it after resume", async () => {
		using tempDirWorkspace = mkdtempDisposableSync(join(tmpdir(), "cursor-cloud-eager-lifecycle-"));
		const tempDir = tempDirWorkspace.path;
		const sessionId = "first-turn-cloud-eager";
		const manager = SessionManager.create(tempDir, tempDir, { id: sessionId });
		manager.appendMessage({ role: "user", content: "start cloud work", timestamp: 1 });
		const sessionFile = required(manager.getSessionFile());
		const sessionManager = manager;
		const pi = createCloudLifecycleHarness(manager);

		await pi.runSessionStart({ sessionManager });
		const ledgerPath = cloudLifecycleJournalTestUtils.durableLedgerPath(sessionFile, sessionId);
		writeFileSync(ledgerPath, '{"partial":');

		expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(), branches: [] })).toBe(true);
		const ledgerLines = readFileSync(ledgerPath, "utf8").trim().split(/\r?\n/);
		expect(statSync(ledgerPath).mode & 0o777).toBe(0o600);
		expect(ledgerLines[0]).toBe('{"partial":');
		expect(JSON.parse(required(ledgerLines[1]))).toMatchObject({
			version: 1,
			sessionId,
			anchorEntryId: manager.getLeafId(),
			action: "record",
			agentId: cloudAgentId(),
		});

		resetCloudLifecycleTestState();
		const resumed = SessionManager.open(sessionFile, tempDir);
		const resumedSessionManager = {
			getBranch: () => resumed.getBranch(),
			getSessionFile: () => sessionFile,
			getSessionId: () => resumed.getSessionId(),
		};
		const archive = vi.fn<CloudOperation>().mockResolvedValue(undefined);
		cloudLifecycleTestUtils.setSdkOperations({ archive, delete: vi.fn<CloudOperation>() });
		const resumedPi = createCloudLifecycleHarness(resumed);
		await resumedPi.runSessionStart({ sessionManager: resumedSessionManager });
		await resumedPi.runCommand("cursor-cloud", `archive ${cloudAgentId()}`, {
			sessionManager: resumedSessionManager,
		});

		expect(archive).toHaveBeenCalledTimes(1);
		expect(archive.mock.calls[0]?.[0]).toBe(cloudAgentId());
		expect(readFileSync(ledgerPath, "utf8").trim().split(/\r?\n/)).toHaveLength(4);
	});

	it("keeps first-turn records on their original branch and not a sibling", async () => {
		using tempDirWorkspace = mkdtempDisposableSync(join(tmpdir(), "cursor-cloud-first-turn-branch-"));
		const tempDir = tempDirWorkspace.path;
		const manager = SessionManager.create(tempDir, tempDir, { id: "first-turn-branch" });
		const rootUserId = manager.appendMessage({ role: "user", content: "root", timestamp: 1 });
		const sessionManager = manager;
		const pi = createCloudLifecycleHarness(manager);

		await pi.runSessionStart({ cwd: tempDir, sessionManager });
		expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(), branches: [] })).toBe(true);
		expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(), runId: "run-first-turn", branches: [] })).toBe(
			true,
		);
		expect(
			recordCursorCloudLifecycleRun({
				agentId: cloudAgentId(),
				runId: "run-first-turn",
				branches: [
					{ repoUrl: "github.com/acme/repo", branch: "cursor/final", prUrl: "https://github.com/acme/repo/pull/1" },
				],
			}),
		).toBe(true);
		const originalRecordId = required(manager.getLeafId());
		manager.appendMessage(makeAssistantMessage("original branch"));

		manager.branch(rootUserId);
		manager.appendMessage(makeAssistantMessage("sibling branch"));
		const archive = vi.fn<CloudOperation>().mockResolvedValue(undefined);
		cloudLifecycleTestUtils.setSdkOperations({ archive, delete: vi.fn<CloudOperation>() });
		await pi.runCommand("cursor-cloud", `archive ${cloudAgentId()}`, { cwd: tempDir, sessionManager });
		expect(archive).not.toHaveBeenCalled();

		manager.branch(originalRecordId);
		const notify = vi.fn<(message: string, type?: "info" | "warning" | "error") => void>();
		await pi.runCommand("cursor-cloud", "list", { cwd: tempDir, sessionManager, ui: { notify } });
		expect(notify.mock.calls.at(-1)?.[0]).toContain("run-first-turn");
		expect(notify.mock.calls.at(-1)?.[0]).toContain("cursor/final");
		await pi.runCommand("cursor-cloud", `archive ${cloudAgentId()}`, { cwd: tempDir, sessionManager });
		expect(archive).toHaveBeenCalledTimes(1);
	});

	it("rejects wrong-session and non-null reused-session journal records while fileless", async () => {
		using tempDirWorkspace = mkdtempDisposableSync(join(tmpdir(), "cursor-cloud-reused-session-"));
		const tempDir = tempDirWorkspace.path;
		const sessionId = "reused-session";
		const manager = SessionManager.create(tempDir, tempDir, { id: sessionId });
		const sessionFile = required(manager.getSessionFile());
		const journalPath = cloudLifecycleJournalTestUtils.durableLedgerPath(sessionFile, sessionId);
		const base = {
			version: 1,
			action: "record",
			runtime: "cloud",
			timestamp: "2026-07-07T00:00:00.000Z",
			branches: [],
		};
		writeFileSync(
			journalPath,
			[
				JSON.stringify({
					...base,
					sessionId: "wrong-session",
					sessionFile: "/old/wrong.jsonl",
					anchorEntryId: null,
					agentId: cloudAgentId(1),
				}),
				JSON.stringify({
					...base,
					sessionId,
					sessionFile: "/old/reused.jsonl",
					anchorEntryId: "old-entry",
					agentId: cloudAgentId(2),
				}),
			].join("\n") + "\n",
		);
		const sessionManager = manager;
		const archive = vi.fn<CloudOperation>().mockResolvedValue(undefined);
		cloudLifecycleTestUtils.setSdkOperations({ archive, delete: vi.fn<CloudOperation>() });
		const pi = createCloudLifecycleHarness(manager);

		await pi.runSessionStart({ cwd: tempDir, sessionManager });

		await pi.runCommand("cursor-cloud", `archive ${cloudAgentId(1)}`, { cwd: tempDir, sessionManager });
		await pi.runCommand("cursor-cloud", `archive ${cloudAgentId(2)}`, { cwd: tempDir, sessionManager });
		expect(archive).not.toHaveBeenCalled();
	});

	it("does not expose a sibling branch agent that shares the same parent", async () => {
		using tempDirWorkspace = mkdtempDisposableSync(join(tmpdir(), "cursor-cloud-sibling-"));
		const tempDir = tempDirWorkspace.path;
		const manager = SessionManager.create(tempDir, tempDir, { id: "cloud-sibling-session" });
		manager.appendMessage({ role: "user", content: "root", timestamp: 1 });
		const sharedParentId = manager.appendMessage(makeAssistantMessage("root"));
		manager.appendMessage({ role: "user", content: "branch A", timestamp: 3 });
		const sessionManager = manager;
		const pi = createCloudLifecycleHarness(manager);

		await pi.runSessionStart({ cwd: tempDir, sessionManager });

		expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(), branches: [] })).toBe(true);
		const branchARecordId = required(manager.getLeafId());
		manager.branch(sharedParentId);
		manager.appendMessage({ role: "user", content: "branch B", timestamp: 4 });
		const archive = vi.fn<CloudOperation>().mockResolvedValue(undefined);
		cloudLifecycleTestUtils.setSdkOperations({ archive, delete: vi.fn<CloudOperation>() });

		await pi.runCommand("cursor-cloud", `archive ${cloudAgentId()}`, { cwd: tempDir, sessionManager });
		expect(archive).not.toHaveBeenCalled();

		manager.branch(branchARecordId);
		await pi.runCommand("cursor-cloud", `archive ${cloudAgentId()}`, { cwd: tempDir, sessionManager });
		expect(archive).toHaveBeenCalledTimes(1);
	});

	it("keeps completed results authoritative across a backward clock, stale mirror, reopen and fork", async () => {
		using tempDirWorkspace = mkdtempDisposableSync(join(tmpdir(), "cursor-cloud-operation-order-"));
		const tempDir = tempDirWorkspace.path;
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			const staleAgent = cloudAgentId(1);
			const mirroredAgent = cloudAgentId(2);
			const manager = SessionManager.create(tempDir, tempDir, { id: "cloud-operation-order" });
			const rootUserId = manager.appendMessage({ role: "user", content: "root", timestamp: 1 });
			manager.appendMessage(makeAssistantMessage("root"));
			const sessionFile = required(manager.getSessionFile());
			const open = async (owner: SessionManager) => {
				resetCloudLifecycleTestState();
				const pi = createCloudLifecycleHarness(owner);

				await pi.runSessionStart({ cwd: tempDir, sessionManager: owner });
				const run = (args: string, notify = vi.fn<(message: string, type?: "info" | "warning" | "error") => void>()) =>
					pi.runCommand("cursor-cloud", args, { cwd: tempDir, sessionManager: owner, ui: { notify } });
				const list = async () => {
					const notify = vi.fn<(message: string, type?: "info" | "warning" | "error") => void>();
					await run("list", notify);
					return String(notify.mock.calls.at(-1)?.[0]);
				};
				return { run, list };
			};
			const original = await open(manager);
			expect(recordCursorCloudLifecycleRun({ agentId: staleAgent, branches: [] })).toBe(true);
			expect(recordCursorCloudLifecycleRun({ agentId: mirroredAgent, branches: [] })).toBe(true);
			// The wall clock moves backward while each remote request is in flight. Leaving
			// the originating branch omits the stale agent's result mirror.
			let staleIntentLeaf = "";
			const archive = vi.fn<(agentId: string) => Promise<void>>(async (agentId: string) => {
				vi.setSystemTime(Date.now() - 60_000);
				if (agentId !== staleAgent) {
					return;
				}
				staleIntentLeaf = manager.getLeafId() ?? "";
				manager.branch(rootUserId);
			});
			const deleteAgent = vi.fn<(_agentId: string) => Promise<void>>(async (_agentId: string) => {
				vi.setSystemTime(Date.now() - 60_000);
			});
			const sdkOperations = { archive, delete: deleteAgent };
			cloudLifecycleTestUtils.setSdkOperations(sdkOperations);
			await original.run(`archive ${mirroredAgent}`);
			await original.run(`archive ${staleAgent}`);
			expect(archive).toHaveBeenCalledTimes(2);
			manager.branch(staleIntentLeaf);
			const journal = readFileSync(
				cloudLifecycleJournalTestUtils.durableLedgerPath(sessionFile, manager.getSessionId()),
				"utf8",
			)
				.trim()
				.split("\n")
				.map((line) => required(asRecord(JSON.parse(line))));
			for (const agentId of [staleAgent, mirroredAgent]) {
				const [intent, result] = ["archive_intent", "archive"].map((action) =>
					journal.find((entry) => entry["agentId"] === agentId && entry["action"] === action),
				);
				assert.isDefined(intent);
				assert.isDefined(result);
				assert.isOk(typeof result["timestamp"] === "string" && typeof intent["timestamp"] === "string");
				expect(Date.parse(result["timestamp"])).toBeLessThan(Date.parse(intent["timestamp"]));
			}
			expect(
				manager
					.getBranch()
					.flatMap((entry) =>
						entry.type === "custom" && getField(entry.data, "agentId") === staleAgent
							? [getField(entry.data, "action")]
							: [],
					),
			).toEqual(["record", "archive_intent"]);
			const expectArchived = (report: string) => {
				expect(report).toContain(`${staleAgent} (archived)`);
				expect(report).toContain(`${mirroredAgent} (archived)`);
				expect(report).not.toContain("pending");
			};
			expectArchived(await original.list());
			expectArchived(await (await open(SessionManager.open(sessionFile, tempDir))).list());

			// Pi /fork copies only mirrors: the complete operation stays archived, and the
			// stale intent stays unresolved instead of permitting an irreversible retry.
			const forkedManager = SessionManager.open(sessionFile, tempDir);
			forkedManager.createBranchedSession(required(forkedManager.getLeafId()));
			const forked = await open(forkedManager);
			cloudLifecycleTestUtils.setSdkOperations(sdkOperations);
			let report = await forked.list();
			expect(report).toContain(`${mirroredAgent} (archived)`);
			expect(report).toContain(`${staleAgent} (archive pending)`);
			await forked.run(`delete ${staleAgent} --yes`);
			await forked.run(`delete ${mirroredAgent} --yes`);
			expect(deleteAgent).toHaveBeenCalledTimes(1);
			expect(deleteAgent.mock.calls[0]?.[0]).toBe(mirroredAgent);
			report = await forked.list();
			expect(report).not.toContain(mirroredAgent);
			expect(report).toContain(`${staleAgent} (archive pending)`);
		} finally {
			vi.useRealTimers();
		}
	});
});
