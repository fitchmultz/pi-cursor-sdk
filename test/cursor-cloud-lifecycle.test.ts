import { asRecord, getArray } from "../src/cursor-record-utils.js";
import { required } from "./helpers/required.js";
import { beforeEach, describe, expect, it } from "vitest";
import { CLOUD_LIFECYCLE_ENTRY_TYPE } from "../shared/cursor-cloud-lifecycle-constants.mjs";
import { __testUtils as cloudLifecycleJournalTestUtils } from "../src/cursor-cloud-lifecycle-journal.js";
import { formatCursorCloudLifecycleList, recordCursorCloudLifecycleRun } from "../src/cursor-cloud-lifecycle.js";
import { MAX_CLOUD_REPORT_BRANCHES } from "../src/cursor-cloud-reporting.js";
import {
	cloudAgentId,
	createCloudLifecycleHarness,
	lifecycleEntry,
	recordEntry,
	useCloudLifecycleTestState,
} from "./helpers/cursor-cloud-lifecycle-fixture.js";

describe("Cursor cloud lifecycle ledger records and list", () => {
	useCloudLifecycleTestState();
	beforeEach(() => cloudLifecycleJournalTestUtils.setDurableWriter(() => true));

	it("fsyncs a Pi anchor before the durable journal and fails closed when fsync fails", () => {
		const order: string[] = [];
		const pi = createCloudLifecycleHarness();
		pi.appendEntry.mockImplementation(() => {
			order.push("pi-entry");
		});
		cloudLifecycleJournalTestUtils.setSessionFsync(() => {
			order.push("session-fsync");
			return true;
		});
		cloudLifecycleJournalTestUtils.setDurableWriter(() => {
			order.push("journal-fsync");
			return true;
		});

		expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(), branches: [] })).toBe(true);
		expect(order).toEqual(["pi-entry", "session-fsync", "journal-fsync"]);

		order.length = 0;
		cloudLifecycleJournalTestUtils.setSessionFsync(() => {
			order.push("session-fsync");
			return false;
		});
		expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(2), branches: [] })).toBe(false);
		expect(order).toEqual(["pi-entry", "session-fsync"]);
	});

	it("rejects lifecycle recording without a durable session", () => {
		cloudLifecycleJournalTestUtils.setDurableWriter(undefined);
		const pi = createCloudLifecycleHarness();

		expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(), branches: [] })).toBe(false);
		expect(pi.appendEntry).not.toHaveBeenCalled();
	});

	it("bounds recorded cloud lifecycle branches and ignores artifacts", () => {
		const pi = createCloudLifecycleHarness();

		const branches = Array.from({ length: MAX_CLOUD_REPORT_BRANCHES + 2 }, (_, index) => ({
			repoUrl: "github.com/acme/repo",
			branch: `cursor/work-${index}`,
		}));
		const artifacts = Array.from({ length: 12 }, (_, index) => ({
			path: `artifacts/report-${index}.txt`,
			sizeBytes: index,
			updatedAt: "2026-07-07T00:00:00Z",
		}));

		expect(recordCursorCloudLifecycleRun({ agentId: cloudAgentId(), runId: "run-1", branches, artifacts })).toBe(true);

		expect(pi.appendEntry).toHaveBeenCalledWith(
			CLOUD_LIFECYCLE_ENTRY_TYPE,
			expect.objectContaining({
				action: "record",
				runtime: "cloud",
				agentId: cloudAgentId(),
				runId: "run-1",
				branches: branches.slice(0, MAX_CLOUD_REPORT_BRANCHES).map((branch) => ({ branch: branch.branch })),
			}),
		);
		const entry = pi.appendEntry.mock.calls[0]?.[1];
		for (const field of ["artifacts", "cwd", "sessionFile", "sessionName"]) {
			expect(entry).not.toHaveProperty(field);
		}
	});

	it("sanitizes and caps remote run, branch, and PR strings in ledger and list output", () => {
		const pi = createCloudLifecycleHarness();

		const apiKey = "secret-cursor-key";
		const hugeRun = `run\u0085\u2028Bearer abc123 ${apiKey} ${"r".repeat(1000)}`;
		const hugeBranch = `cursor\0\u0085/${apiKey}/${"b".repeat(1000)}`;
		const hugePrUrl = `https://github.com/acme/repo/pull/${apiKey}/\u2029${"7".repeat(1000)}`;

		recordCursorCloudLifecycleRun(
			{
				agentId: cloudAgentId(),
				runId: hugeRun,
				branches: [{ repoUrl: "github.com/acme/repo", branch: hugeBranch, prUrl: hugePrUrl }],
			},
			{ apiKey },
		);

		const data = required(asRecord(pi.appendEntry.mock.calls[0]?.[1]));
		const branch = required(asRecord(getArray(data, "branches")?.[0]));
		expect(JSON.stringify(data).length).toBeLessThan(900);
		expect(JSON.stringify(data)).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u);
		expect(data["runId"]).toContain("…");
		expect(data["runId"]).not.toContain("abc123");
		expect(JSON.stringify(data)).not.toContain(apiKey);
		expect(branch["branch"]).not.toBe(hugeBranch);
		expect(branch["prUrl"]).not.toBe(hugePrUrl);
		expect(branch["branch"]).toContain("…");
		expect(branch["prUrl"]).toContain("…");

		const report = formatCursorCloudLifecycleList([lifecycleEntry("oversized", data)]);
		expect(report).not.toContain(hugeBranch);
		expect(report).not.toContain(hugePrUrl);
		expect(report.split("\n").every((line) => !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(line))).toBe(true);
		expect(report.length).toBeLessThan(1100);
	});

	it("caps list output for many recorded agents", () => {
		const entries = Array.from({ length: 30 }, (_, index) => recordEntry(cloudAgentId(index)));
		const report = formatCursorCloudLifecycleList(entries);

		expect(report).toContain(cloudAgentId(0));
		expect(report).toContain("+5 more recorded agents");
		expect(report).not.toContain(cloudAgentId(29));
		expect(report.length).toBeLessThan(3000);
	});

	it("lists recorded non-deleted agents, ignores malformed entries, and hides deleted tombstones", () => {
		const report = formatCursorCloudLifecycleList([
			lifecycleEntry("malformed", {
				action: "record",
				runtime: "cloud",
				agentId: "bc-bad",
				runId: 7,
				timestamp: "2026-07-07T00:00:00.000Z",
				branches: [null],
			}),
			lifecycleEntry("mixed-arrays", {
				action: "record",
				runtime: "cloud",
				agentId: cloudAgentId(3),
				runId: "run-3",
				timestamp: "2026-07-07T00:00:00.000Z",
				branches: [null, { repoUrl: 7 }, { repoUrl: "github.com/acme/repo", branch: "cursor/valid" }, "bad"],
				artifacts: [null, { path: 7 }, { path: "artifacts/valid.txt", updatedAt: "2026-07-07T00:00:00Z" }],
			}),
			recordEntry(cloudAgentId(1)),
			lifecycleEntry("archive-1", {
				action: "archive",
				runtime: "cloud",
				agentId: cloudAgentId(1),
				timestamp: "2026-07-07T00:01:00.000Z",
			}),
			recordEntry(cloudAgentId(2)),
			lifecycleEntry("delete-2", {
				action: "delete",
				runtime: "cloud",
				agentId: cloudAgentId(2),
				timestamp: "2026-07-07T00:02:00.000Z",
			}),
		]);

		expect(report).toContain(`${cloudAgentId(1)} (archived)`);
		expect(report).toContain("run run-1");
		expect(report).toContain("branch cursor/work");
		expect(report).toContain(cloudAgentId(3));
		expect(report).toContain("branch cursor/valid");
		expect(report).not.toContain(cloudAgentId(2));
		expect(report).not.toContain("bc-bad");
	});

	it("keeps a newer terminal mutation result ahead of a stale mirrored intent", () => {
		const report = formatCursorCloudLifecycleList([
			recordEntry(),
			lifecycleEntry("archive-result", {
				action: "archive",
				runtime: "cloud",
				agentId: cloudAgentId(),
				timestamp: "2026-07-07T00:03:00.000Z",
			}),
			lifecycleEntry("stale-intent", {
				action: "archive_intent",
				runtime: "cloud",
				agentId: cloudAgentId(),
				timestamp: "2026-07-07T00:02:00.000Z",
			}),
		]);

		expect(report).toContain("(archived)");
		expect(report).not.toContain("pending");
	});
});
