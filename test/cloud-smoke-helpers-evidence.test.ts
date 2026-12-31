import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	assertCloudSmokeEvidenceSafe,
	projectCloudSmokeMatrixEvidence,
	validateCloudSmokeMatrixEvidence,
	type CloudSmokeMatrixEvidence,
} from "../scripts/lib/cloud-smoke-cleanup-evidence.mjs";
import {
	buildCloudSmokeEvidenceProvenance,
	listCloudSmokePackageSourcePaths,
} from "../scripts/lib/cloud-smoke-provenance.mjs";

const agentId = "bc-00000000-0000-0000-0000-000000000099";
const missingAgentId = "bc-00000000-0000-0000-0000-000000000097";
const uncoveredAgentId = "bc-00000000-0000-0000-0000-000000000098";
const runId = "run-00000000-0000-0000-0000-000000000099";
const ownedFullName = "owner/pi-cursor-cloud-smoke-11111111-2222-4333-8444-555555555555";
const gitRevision = "d".repeat(40);
const sampleProvenance = {
	extensionVersion: "9.9.9",
	cursorSdkVersion: "1.2.3",
	gitRevision,
	packageSourceSha256: "a".repeat(64),
};

function createProjectedSummary(): CloudSmokeMatrixEvidence {
	return projectCloudSmokeMatrixEvidence({
		model: "cursor/grok-4.6",
		timestamp: "2026-07-19T00:00:00.000Z",
		provenance: sampleProvenance,
		cleanup: [
			{ agentId, archived: true, deleted: true, listExcluded: true },
			{ agentId: missingAgentId, alreadyDeleted: true, archiveRequired: false, deleted: true, listExcluded: true },
		],
		throwawayRepository: { name: ownedFullName, deleted: true, httpStatus: 404 },
		lanes: [
			{
				name: "cancel",
				status: "passed",
				agentId,
				runId,
				runIdSource: "metadata",
				terminalStatus: "cancelled",
				idsCapturedBeforeAbort: true,
			},
			{
				name: "explicit-https-repo-starting-ref-branch-pr-reporting",
				status: "passed",
				agentId,
				runId,
				branchReportObserved: false,
				startingRefAncestryVerified: true,
				remoteContentVerified: true,
				prUrlReturned: false,
				report: { branches: [], artifacts: [], usage: { total: 1 } },
			},
			{ name: "lifecycle-delete", status: "passed", agentId, runId, lifecycleDeleteVerified: true },
			{
				name: "direct-push-opt-in",
				status: "passed",
				agentId,
				runId,
				remoteContentChanged: true,
				report: {
					branches: [{ branch: "direct-push", prUrl: null, extra: "drop" }],
					artifacts: [{ path: "a.txt", sizeBytes: 1, updatedAt: "2026-07-19T00:00:00.000Z" }],
					usage: {
						totalUsage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 2 },
					},
					resultText: "must-not-leak",
				},
				missingRef: "drop-me",
				extraLaneField: "drop-me-too",
			},
			{ name: "missing-branch-failure", status: "passed", expectedFailureObserved: true, agentIds: [missingAgentId] },
			{
				name: "passive-artifacts-and-raw-usage",
				status: "passed",
				artifactsObserved: true,
				rawUsageObserved: true,
				observationsValidated: true,
			},
		],
	});
}

describe("cloud smoke provenance and evidence contracts", () => {
	it("hashes only the published package source surface and detects source changes", ({ onTestFinished }) => {
		const packageFiles = [
			"package.json",
			"src/index.ts",
			"shared/constants.mjs",
			"scripts/cloud-runtime-smoke.mjs",
			"scripts/lib/cloud-smoke-cleanup-evidence.mjs",
			"scripts/lib/cloud-smoke-github.mjs",
			"README.md",
		];
		const fileContents = new Map<string, string>([
			[
				"package.json",
				JSON.stringify({
					version: "9.9.9",
					files: [
						"src",
						"shared",
						"scripts/cloud-runtime-smoke.mjs",
						"scripts/lib/cloud-smoke-cleanup-evidence.mjs",
						"scripts/lib/cloud-smoke-github.mjs",
						"README.md",
					],
				}),
			],
			["src/index.ts", "export const src = 1;\n"],
			["shared/constants.mjs", "export const shared = 1;\n"],
			["scripts/cloud-runtime-smoke.mjs", "smoke-entry\n"],
			["scripts/lib/cloud-smoke-cleanup-evidence.mjs", "cleanup\n"],
			["scripts/lib/cloud-smoke-github.mjs", "github\n"],
			["README.md", "readme\n"],
			["node_modules/@cursor/sdk/package.json", JSON.stringify({ version: "1.2.3" })],
			["docs/evidence/cursor-cloud-smoke-matrix-latest.json", '{"should":"not-hash"}\n'],
		]);
		const fixtureRoot = mkdtempSync(join(tmpdir(), "cloud-smoke-provenance-test-"));
		onTestFinished(() => rmSync(fixtureRoot, { recursive: true, force: true }));
		for (const [path, content] of fileContents) {
			const target = join(fixtureRoot, path);
			mkdirSync(dirname(target), { recursive: true });
			writeFileSync(target, content);
		}

		const packageSourcePaths = listCloudSmokePackageSourcePaths({ root: fixtureRoot });
		expect(packageSourcePaths).toEqual([...packageFiles].sort((left, right) => left.localeCompare(right)));
		expect(packageSourcePaths).not.toContain("docs/evidence/cursor-cloud-smoke-matrix-latest.json");

		const realPackagePaths = listCloudSmokePackageSourcePaths();
		expect(realPackagePaths).toContain("package.json");
		expect(realPackagePaths).toContain("dist/index.js");
		expect(realPackagePaths).not.toContain("dist/index.d.ts");
		expect(realPackagePaths).toContain("src/index.ts");
		expect(realPackagePaths).toContain("shared/cursor-sensitive-text.mjs");
		expect(realPackagePaths).toContain("scripts/build.mjs");
		expect(realPackagePaths).not.toContain("scripts/cloud-runtime-smoke.mjs");
		expect(realPackagePaths).not.toContain("docs/evidence/cursor-cloud-smoke-matrix-latest.json");

		const provenance = buildCloudSmokeEvidenceProvenance({ root: fixtureRoot, gitRevision });
		const again = buildCloudSmokeEvidenceProvenance({ root: fixtureRoot, gitRevision });
		expect(provenance).toEqual({
			extensionVersion: "9.9.9",
			cursorSdkVersion: "1.2.3",
			gitRevision,
			packageSourceSha256: again.packageSourceSha256,
		});
		expect(provenance.packageSourceSha256).toMatch(/^[a-f0-9]{64}$/);

		writeFileSync(join(fixtureRoot, "src/index.ts"), "export const src = 2;\n");
		const changed = buildCloudSmokeEvidenceProvenance({ root: fixtureRoot, gitRevision });
		expect(changed.packageSourceSha256).not.toBe(provenance.packageSourceSha256);
	});

	it("projects bounded evidence without raw fields, round-trips validation, and enforces secret safety", () => {
		const summary = createProjectedSummary();

		expect(summary.provenance).toEqual(sampleProvenance);
		expect(summary.lanes[0]).toMatchObject({ runIdSource: "metadata" });
		expect(summary.lanes[4]).toMatchObject({ agentIds: [missingAgentId] });
		expect(summary.lanes[3]).toEqual({
			name: "direct-push-opt-in",
			status: "passed",
			agentId,
			runId,
			remoteContentChanged: true,
			branches: [{ branch: "direct-push", prUrl: null }],
			artifactsObserved: true,
			rawUsageObserved: true,
		});
		expect(JSON.stringify(summary)).not.toContain("must-not-leak");
		expect(JSON.stringify(summary)).not.toContain("drop-me");
		expect(validateCloudSmokeMatrixEvidence(summary)).toEqual(summary);

		expect(assertCloudSmokeEvidenceSafe(summary, "secret-key")).toContain('"packageSourceSha256"');
		expect(() => assertCloudSmokeEvidenceSafe({ value: "secret-key" }, "secret-key")).toThrow("secret scan");
		expect(() => assertCloudSmokeEvidenceSafe({ ...summary, prompt: "nope" }, "secret-key")).toThrow("forbidden");
		expect(() => assertCloudSmokeEvidenceSafe({ stdout: "safe" })).toThrow("forbidden");
	});

	it.each([
		{
			label: "unknown lane name",
			mutate: (summary: CloudSmokeMatrixEvidence) => ({
				...summary,
				lanes: summary.lanes.map((lane, index) => (index === 0 ? { ...lane, name: "unknown-lane" } : lane)),
			}),
			expected: /unknown lane/,
		},
		{
			label: "incomplete cleanup proof",
			mutate: (summary: CloudSmokeMatrixEvidence) => ({
				...summary,
				cleanup: [{ agentId, archived: false, deleted: true, listExcluded: true }],
			}),
			expected: /cleanup/,
		},
		{
			label: "missing multi-agent lane cleanup",
			mutate: (summary: CloudSmokeMatrixEvidence) => ({
				...summary,
				cleanup: summary.cleanup.filter((entry) => entry.agentId !== missingAgentId),
			}),
			expected: /cleanup is missing lane agent/,
		},
		{
			label: "missing single-agent lane cleanup",
			mutate: (summary: CloudSmokeMatrixEvidence) => ({
				...summary,
				lanes: summary.lanes.map((lane) =>
					lane.name === "direct-push-opt-in" ? { ...lane, agentId: uncoveredAgentId } : lane,
				),
			}),
			expected: /cleanup is missing lane agent/,
		},
		{
			label: "invalid packageSourceSha256",
			mutate: (summary: CloudSmokeMatrixEvidence) => ({
				...summary,
				provenance: { ...summary.provenance, packageSourceSha256: "nope" },
			}),
			expected: /packageSourceSha256|sha256/,
		},
		{
			label: "unverified throwawayRepository",
			mutate: (summary: CloudSmokeMatrixEvidence) => ({
				...summary,
				throwawayRepository: { name: ownedFullName, deleted: false, httpStatus: 404 },
			}),
			expected: /throwawayRepository/,
		},
	])("rejects invalid matrix evidence: $label", ({ mutate, expected }) => {
		const summary = createProjectedSummary();
		expect(() => validateCloudSmokeMatrixEvidence(mutate(summary))).toThrow(expected);
	});
});
