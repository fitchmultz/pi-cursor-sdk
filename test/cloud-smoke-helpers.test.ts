import { required } from "./helpers/required.js";
import { spawn, ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	assertCloudSmokeEvidenceSafe,
	projectCloudSmokeMatrixEvidence,
	validateCloudSmokeMatrixEvidence,
} from "../scripts/lib/cloud-smoke-cleanup-evidence.mjs";
import {
	buildCloudSmokeEvidenceProvenance,
	listCloudSmokePackageSourcePaths,
} from "../scripts/lib/cloud-smoke-provenance.mjs";
import { cleanupCloudAgent, coordinateCloudSmokeReleaseGate } from "../scripts/lib/cloud-smoke-release-gate.mjs";
import {
	awaitCloudSmokeShutdown,
	checkpointCloudSmokeShutdown,
	createCloudSmokeShutdownController,
	createCloudSmokeTerminalFailureState,
	installCloudSmokeChildErrorHandlers,
	installCloudSmokeSignalHandlers,
	routeCloudSmokeChildClose,
	routeCloudSmokeChildError,
	stopCloudSmokeTrackedChild,
} from "../scripts/lib/cloud-smoke-shutdown.mjs";
import { createCloudSmokePiRunner } from "../scripts/lib/cloud-smoke-pi-runner.mjs";
import { terminateChild } from "../scripts/lib/cursor-child-process.mjs";
import {
	assertOwnedThrowawayRepositoryHandle,
	cloudSmokeRepositoryDescription,
	createThrowawayRepository,
	deleteThrowawayRepository,
	normalizeCloudSmokeGitHubRepo,
	validatePrUrl,
} from "../scripts/lib/cloud-smoke-github.mjs";

const agentId = "bc-00000000-0000-0000-0000-000000000099";
const ownershipToken = "11111111-2222-4333-8444-555555555555";
const ownedFullName = `owner/pi-cursor-cloud-smoke-${ownershipToken}`;
const ownedDescription = cloudSmokeRepositoryDescription(ownershipToken);
const ownedRepo = {
	fullName: ownedFullName,
	repoUrl: `https://github.com/${ownedFullName}.git`,
	seedDir: "/tmp/seed",
	ownershipToken,
	description: ownedDescription,
};

describe("cloud smoke helper contracts", () => {
	it("fail-closes cloud agent cleanup", async () => {
		const Agent = {
			get: async () => ({ archived: false }),
			archive: async () => undefined,
			delete: async () => undefined,
			list: async () => ({ items: [{ agentId }] }),
		};
		let getCalls = 0;
		Agent.get = async () => {
			getCalls += 1;
			if (getCalls === 1) {
				return { archived: false };
			}
			if (getCalls === 2) {
				return { archived: true };
			}
			const error = new Error("agent_not_found");
			(error as Error & { code?: string }).code = "AgentNotFound";
			throw error;
		};
		await expect(cleanupCloudAgent(Agent, agentId, { apiKey: "test-key" })).rejects.toThrow(/remained in Agent\.list/);

		getCalls = 0;
		Agent.list = async () => ({ items: [] });
		await expect(cleanupCloudAgent(Agent, agentId, { apiKey: "test-key" })).resolves.toEqual({
			agentId,
			archived: true,
			deleted: true,
			listExcluded: true,
		});

		const alreadyGone = {
			get: async () => {
				const error = new Error("404");
				(error as Error & { status?: number }).status = 404;
				throw error;
			},
			archive: async () => undefined,
			delete: async () => undefined,
			list: async () => ({ items: [] }),
		};
		await expect(cleanupCloudAgent(alreadyGone, agentId, { apiKey: "test-key" })).resolves.toMatchObject({
			alreadyDeleted: true,
			deleted: true,
			listExcluded: true,
		});
	});

	it("requires exact ownership and explicit HTTP 404 for repository cleanup", () => {
		expect(() => assertOwnedThrowawayRepositoryHandle({ fullName: "owner/repo" })).toThrow(/ownership token/);
		expect(() =>
			deleteThrowawayRepository(
				{ fullName: "owner/repo", ownershipToken: "not-a-uuid", description: "nope" },
				{ runCommand: () => "", spawnSync: () => ({ status: 0, stdout: "", stderr: "" }) },
			),
		).toThrow(/ownership token|pi-cursor-cloud-smoke/);
		expect(() =>
			deleteThrowawayRepository(
				{ fullName: "owner/pre-existing-repo", ownershipToken, description: ownedDescription },
				{ runCommand: () => "", spawnSync: () => ({ status: 0, stdout: "", stderr: "" }) },
			),
		).toThrow(/pi-cursor-cloud-smoke/);

		const deletedCommands: string[] = [];
		expect(
			deleteThrowawayRepository(ownedRepo, {
				runCommand: (name, args) => {
					deletedCommands.push([name, ...args].join(" "));
					if (name === "gh" && args[0] === "repo" && args[1] === "view") {
						return JSON.stringify({ isPrivate: true, description: ownedDescription });
					}
					return "";
				},
				spawnSync: () => ({ status: 1, stdout: "HTTP/2 404", stderr: "" }),
			}),
		).toEqual({ deleted: true, httpStatus: 404 });
		expect(deletedCommands.some((line) => line.includes("repo delete"))).toBe(true);

		const transientProbes = [
			{ status: 1, stdout: "HTTP/2 503", stderr: "service unavailable" },
			{ status: 1, stdout: "HTTP/2 404", stderr: "not found" },
		];
		const retrySleep = vi.fn<(ms: number) => void>();
		expect(
			deleteThrowawayRepository(ownedRepo, {
				runCommand: (name, args) => {
					if (name === "gh" && args[0] === "repo" && args[1] === "view") {
						return JSON.stringify({ isPrivate: true, description: ownedDescription });
					}
					return "";
				},
				spawnSync: () => required(transientProbes.shift()),
				sleep: retrySleep,
			}),
		).toEqual({ deleted: true, httpStatus: 404 });
		expect(retrySleep).toHaveBeenCalledTimes(1);
		expect(() =>
			deleteThrowawayRepository(ownedRepo, {
				runCommand: (name, args) => {
					if (name === "gh" && args[0] === "repo" && args[1] === "view") {
						return JSON.stringify({ isPrivate: true, description: ownedDescription });
					}
					throw Object.assign(new Error("delete transport failure"), {
						details: "Could not resolve host: api.github.com",
					});
				},
				spawnSync: () => ({ status: 1, stdout: "", stderr: "Could not resolve host: api.github.com" }),
				verificationAttempts: 2,
				verificationDelayMs: 0,
				sleep: () => undefined,
			}),
		).toThrow(/explicit HTTP 200\/404|transport failed/);
		for (const probe of [
			{
				status: 1,
				stdout: 'HTTP/2.0 503 Service Unavailable\n\n{"message":"upstream mentioned HTTP 404"}',
				stderr: "",
			},
			{ status: null, stdout: "HTTP/2.0 404 Not Found", stderr: "socket closed", error: new Error("transport closed") },
		]) {
			expect(() =>
				deleteThrowawayRepository(ownedRepo, {
					runCommand: (name, args) =>
						name === "gh" && args[1] === "view"
							? JSON.stringify({ isPrivate: true, description: ownedDescription })
							: "",
					spawnSync: () => probe,
					verificationAttempts: 1,
					sleep: () => undefined,
				}),
			).toThrow(/HTTP 404|explicit HTTP|independently verified/);
		}

		// Create collision without ownership marker: no cleanup handle, no delete.
		let exposed: unknown;
		const collisionCommands: string[] = [];
		expect(() =>
			createThrowawayRepository(
				"/tmp/artifacts",
				(repo) => {
					exposed = repo;
				},
				{
					randomUUID: () => ownershipToken,
					runCommand: (name, args) => {
						collisionCommands.push([name, ...args].join(" "));
						if (name === "gh" && args.includes("auth")) {
							return "";
						}
						if (name === "gh" && args.includes("user")) {
							return "owner";
						}
						if (name === "gh" && args[1] === "create") {
							throw Object.assign(new Error("create failed"), { details: "HTTP 422" });
						}
						throw new Error(`unexpected command ${name} ${args.join(" ")}`);
					},
					spawnSync: () => ({
						status: 0,
						stdout: `HTTP/2.0 200 OK\n\n${JSON.stringify({ private: true, description: "someone else's repo" })}`,
						stderr: "",
					}),
				},
			),
		).toThrow(/without ownership marker|refusing cleanup/);
		expect(exposed).toBeUndefined();
		expect(collisionCommands.some((line) => line.includes("repo delete"))).toBe(false);

		// Ambiguous create retries transient ownership probes and exposes cleanup only for the exact marker.
		exposed = undefined;
		const ambiguousProbes = [
			{ status: 1, stdout: "HTTP/2.0 503 Service Unavailable", stderr: "service unavailable" },
			{
				status: 0,
				stdout: `HTTP/2.0 200 OK\n\n${JSON.stringify({ private: true, description: ownedDescription })}`,
				stderr: "",
			},
		];
		const ambiguousSleep = vi.fn<(ms: number) => void>();
		expect(() =>
			createThrowawayRepository(
				"/tmp/artifacts",
				(repo) => {
					exposed = repo;
				},
				{
					randomUUID: () => ownershipToken,
					runCommand: (name, args) => {
						if (name === "gh" && args.includes("auth")) {
							return "";
						}
						if (name === "gh" && args.includes("user")) {
							return "owner";
						}
						if (name === "gh" && args[1] === "create") {
							throw Object.assign(new Error("create ambiguous"), { details: "timeout" });
						}
						throw new Error(`unexpected command ${name} ${args.join(" ")}`);
					},
					spawnSync: () => required(ambiguousProbes.shift()),
					sleep: ambiguousSleep,
				},
			),
		).toThrow(/ownership marker was observed/);
		expect(ambiguousSleep).toHaveBeenCalledTimes(1);
		expect(exposed).toMatchObject({ fullName: ownedFullName, ownershipToken, description: ownedDescription });

		// Successful create exposes the cleanup handle only after the create command establishes ownership.
		const ordered: string[] = [];
		const handlesAtCreate: unknown[] = [];
		exposed = undefined;
		const successRepo = createThrowawayRepository(
			"/tmp/artifacts",
			(repo) => {
				ordered.push("owned");
				exposed = repo;
			},
			{
				randomUUID: () => ownershipToken,
				writeFileSync: () => undefined,
				runCommand: (name, args) => {
					const line = [name, ...args].join(" ");
					ordered.push(line);
					if (name === "gh" && args.includes("auth")) {
						return "";
					}
					if (name === "gh" && args.includes("user")) {
						return "owner";
					}
					if (name === "gh" && args[1] === "create") {
						handlesAtCreate.push(exposed);
						return "";
					}
					if (name === "gh" && args[1] === "view") {
						return JSON.stringify({ isPrivate: true, description: ownedDescription });
					}
					if (name === "gh" && args[1] === "clone") {
						return "";
					}
					if (name === "gh" && args[1] === "edit") {
						return "";
					}
					if (name === "git" && args.includes("status")) {
						return "";
					}
					if (name === "git" && args.includes("ls-remote")) {
						return "refs/heads/main\nrefs/heads/starting-ref\nrefs/heads/direct-push\n";
					}
					if (name === "git") {
						return "ok";
					}
					return "";
				},
			},
		);
		expect(handlesAtCreate).toEqual([undefined]);
		expect(successRepo).toMatchObject({ fullName: ownedFullName, ownershipToken });
		expect(exposed).toEqual(successRepo);
		expect(ordered.indexOf("owned")).toBeGreaterThan(ordered.findIndex((line) => line.includes("repo create")));

		expect(normalizeCloudSmokeGitHubRepo("https://github.com/Acme/Widget.git")).toBe("acme/widget");
		expect(() =>
			validatePrUrl({ fullName: "acme/widget" }, "https://evil.example/acme/widget/pull/1", { runCommand: () => "{}" }),
		).toThrow(/outside the throwaway repository/);
		expect(
			validatePrUrl({ fullName: "acme/widget" }, "https://github.com/acme/widget/pull/7", {
				runCommand: () => JSON.stringify({ url: "https://github.com/acme/widget/pull/7", state: "OPEN" }),
			}),
		).toEqual({ url: "https://github.com/acme/widget/pull/7", state: "OPEN" });
	});

	it("hashes the published source surface and validates round-trippable evidence", ({ onTestFinished }) => {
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
			["cloud-roadmap-change-scout.md", "protected\n"],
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
		expect(packageSourcePaths).not.toContain("cloud-roadmap-change-scout.md");

		const realPackagePaths = listCloudSmokePackageSourcePaths();
		expect(realPackagePaths).toContain("package.json");
		expect(realPackagePaths).toContain("dist/index.js");
		expect(realPackagePaths).not.toContain("dist/index.d.ts");
		expect(realPackagePaths).toContain("src/index.ts");
		expect(realPackagePaths).toContain("shared/cursor-sensitive-text.mjs");
		expect(realPackagePaths).toContain("scripts/build.mjs");
		expect(realPackagePaths).not.toContain("scripts/cloud-runtime-smoke.mjs");
		expect(realPackagePaths).not.toContain("docs/evidence/cursor-cloud-smoke-matrix-latest.json");
		expect(realPackagePaths).not.toContain("cloud-roadmap-change-scout.md");
		expect(realPackagePaths).not.toContain("cloud-roadmap-reconciliation.md");
		expect(realPackagePaths).not.toContain("progress.md");

		const gitRevision = "d".repeat(40);
		const provenance = buildCloudSmokeEvidenceProvenance({
			root: fixtureRoot,
			gitRevision,
		});
		const again = buildCloudSmokeEvidenceProvenance({
			root: fixtureRoot,
			gitRevision,
		});
		expect(provenance).toEqual({
			extensionVersion: "9.9.9",
			cursorSdkVersion: "1.2.3",
			gitRevision,
			packageSourceSha256: again.packageSourceSha256,
		});
		expect(provenance.packageSourceSha256).toMatch(/^[a-f0-9]{64}$/);

		writeFileSync(join(fixtureRoot, "src/index.ts"), "export const src = 2;\n");
		const changed = buildCloudSmokeEvidenceProvenance({
			root: fixtureRoot,
			gitRevision,
		});
		expect(changed.packageSourceSha256).not.toBe(provenance.packageSourceSha256);

		const runId = "run-00000000-0000-0000-0000-000000000099";
		const missingAgentId = "bc-00000000-0000-0000-0000-000000000097";
		const rawLanes = [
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
		];
		const summary = projectCloudSmokeMatrixEvidence({
			model: "cursor/grok-4.6",
			timestamp: "2026-07-19T00:00:00.000Z",
			provenance,
			cleanup: [
				{ agentId, archived: true, deleted: true, listExcluded: true },
				{ agentId: missingAgentId, alreadyDeleted: true, archiveRequired: false, deleted: true, listExcluded: true },
			],
			throwawayRepository: { name: ownedFullName, deleted: true, httpStatus: 404 },
			lanes: rawLanes,
		});
		expect(summary.provenance).toEqual(provenance);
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
		expect(summary.lanes[3]).not.toHaveProperty("report");
		expect(summary.lanes[3]).not.toHaveProperty("missingRef");
		expect(summary.lanes[3]).not.toHaveProperty("extraLaneField");
		expect(JSON.stringify(summary)).not.toContain("must-not-leak");
		expect(JSON.stringify(summary)).not.toContain("drop-me");
		expect(validateCloudSmokeMatrixEvidence(summary)).toEqual(summary);
		expect(validateCloudSmokeMatrixEvidence(validateCloudSmokeMatrixEvidence(summary))).toEqual(summary);
		expect(assertCloudSmokeEvidenceSafe(summary, "secret-key")).toContain('"packageSourceSha256"');
		expect(() => assertCloudSmokeEvidenceSafe({ ...summary, prompt: "nope" }, "secret-key")).toThrow("forbidden");

		expect(() =>
			validateCloudSmokeMatrixEvidence({
				...summary,
				lanes: summary.lanes.map((lane, index) => (index === 0 ? { ...lane, name: "unknown-lane" } : lane)),
			}),
		).toThrow(/unknown lane/);
		expect(() =>
			validateCloudSmokeMatrixEvidence({
				...summary,
				cleanup: [{ agentId, archived: false, deleted: true, listExcluded: true }],
			}),
		).toThrow(/cleanup/);
		expect(() =>
			validateCloudSmokeMatrixEvidence({
				...summary,
				cleanup: summary.cleanup.filter((entry) => entry.agentId !== missingAgentId),
			}),
		).toThrow(/cleanup is missing lane agent/);
		const uncoveredAgentId = "bc-00000000-0000-0000-0000-000000000098";
		expect(() =>
			validateCloudSmokeMatrixEvidence({
				...summary,
				lanes: summary.lanes.map((lane) =>
					lane.name === "direct-push-opt-in" ? { ...lane, agentId: uncoveredAgentId } : lane,
				),
			}),
		).toThrow(/cleanup is missing lane agent/);
		expect(() =>
			validateCloudSmokeMatrixEvidence({
				...summary,
				provenance: { ...summary.provenance, packageSourceSha256: "nope" },
			}),
		).toThrow(/packageSourceSha256|sha256/);
		expect(() =>
			validateCloudSmokeMatrixEvidence({
				...summary,
				throwawayRepository: { name: ownedFullName, deleted: false, httpStatus: 404 },
			}),
		).toThrow(/throwawayRepository/);
	});

	it("coordinates cleanup after failures and writes evidence only after complete success", async () => {
		const writes: unknown[] = [];
		const cleanedAgents: string[] = [];
		const cleanedRepos: string[] = [];

		await expect(
			coordinateCloudSmokeReleaseGate({
				run: async (state) => {
					state.repository = ownedRepo;
					state.lanes.push({
						name: "cancel",
						status: "passed",
						agentId,
						runId: "run-00000000-0000-0000-0000-000000000099",
						terminalStatus: "cancelled",
						idsCapturedBeforeAbort: true,
					});
					throw new Error("lane failed after repo established");
				},
				harvestAgentIds: () => [agentId],
				cleanupAgent: async (id) => {
					cleanedAgents.push(id);
					return { agentId: id, archived: true, deleted: true, listExcluded: true };
				},
				cleanupRepository: async (repo) => {
					cleanedRepos.push(repo.fullName);
					return { deleted: true as const, httpStatus: 404 as const };
				},
				writeEvidence: async (input) => {
					writes.push(input);
				},
			}),
		).rejects.toThrow(/lane failed after repo established/);
		expect(cleanedAgents).toEqual([agentId]);
		expect(cleanedRepos).toEqual([ownedFullName]);
		expect(writes).toEqual([]);

		cleanedAgents.length = 0;
		cleanedRepos.length = 0;
		await expect(
			coordinateCloudSmokeReleaseGate({
				run: async (state) => {
					state.repository = ownedRepo;
					state.lanes.push({
						name: "missing-branch-failure",
						status: "passed",
						expectedFailureObserved: true,
					});
				},
				harvestAgentIds: () => [agentId],
				cleanupAgent: async () => {
					throw new Error("agent cleanup failed");
				},
				cleanupRepository: async (repo) => {
					cleanedRepos.push(repo.fullName);
					return { deleted: true as const, httpStatus: 404 as const };
				},
				writeEvidence: async (input) => {
					writes.push(input);
				},
			}),
		).rejects.toThrow(/agent cleanup failed/);
		expect(cleanedRepos).toEqual([ownedFullName]);
		expect(writes).toEqual([]);

		cleanedRepos.length = 0;
		await expect(
			coordinateCloudSmokeReleaseGate({
				run: async (state) => {
					state.repository = ownedRepo;
					state.lanes.push({
						name: "missing-branch-failure",
						status: "passed",
						expectedFailureObserved: true,
					});
				},
				harvestAgentIds: () => [],
				cleanupAgent: async (id) => ({ agentId: id, archived: true, deleted: true, listExcluded: true }),
				cleanupRepository: async () => {
					throw new Error("repo cleanup failed");
				},
				writeEvidence: async (input) => {
					writes.push(input);
				},
			}),
		).rejects.toThrow(/repo cleanup failed/);
		expect(writes).toEqual([]);

		// A deletion receipt without independent HTTP 404 proof leaves the exact repository residual.
		const residualRepositories: string[] = [];
		await expect(
			coordinateCloudSmokeReleaseGate({
				run: async (state) => {
					state.repository = ownedRepo;
				},
				harvestAgentIds: () => [],
				cleanupAgent: async (id) => ({ agentId: id, archived: true, deleted: true, listExcluded: true }),
				cleanupRepository: async () => ({ deleted: true }),
				onRepositoryCleanupError: (_error, repository) => {
					residualRepositories.push(repository.fullName);
				},
				writeEvidence: async (input) => {
					writes.push(input);
				},
			}),
		).rejects.toThrow(/must prove deleted:true with httpStatus 404/);
		expect(residualRepositories).toEqual([ownedFullName]);
		expect(writes).toEqual([]);

		await expect(
			coordinateCloudSmokeReleaseGate({
				run: async (state) => {
					state.repository = ownedRepo;
				},
				harvestAgentIds: async () => {
					throw new Error("agent harvest failed");
				},
				cleanupAgent: async (id) => ({ agentId: id, archived: true, deleted: true, listExcluded: true }),
				cleanupRepository: async () => ({ deleted: true as const, httpStatus: 404 as const }),
				writeEvidence: async (input) => {
					writes.push(input);
				},
			}),
		).rejects.toThrow(/agent harvest failed/);
		expect(writes).toEqual([]);

		await expect(
			coordinateCloudSmokeReleaseGate({
				run: async (state) => {
					state.repository = ownedRepo;
				},
				harvestAgentIds: () => [],
				cleanupAgent: async (id) => ({ agentId: id, archived: true, deleted: true, listExcluded: true }),
				cleanupRepository: async () => ({ deleted: true as const, httpStatus: 404 as const }),
				writeEvidence: async () => {
					throw new Error("evidence write failed");
				},
			}),
		).rejects.toThrow(/evidence write failed/);
		expect(writes).toEqual([]);

		const verifiedResult = {
			lanes: [{ name: "missing-branch-failure", status: "passed", expectedFailureObserved: true }],
			cleanup: [{ agentId, archived: true, deleted: true, listExcluded: true }],
			throwawayRepository: { name: ownedFullName, deleted: true, httpStatus: 404 },
		};

		await expect(
			coordinateCloudSmokeReleaseGate({
				run: async (state) => {
					state.repository = ownedRepo;
					state.lanes.push({
						name: "missing-branch-failure",
						status: "passed",
						expectedFailureObserved: true,
					});
				},
				harvestAgentIds: () => [agentId],
				cleanupAgent: async (id) => ({ agentId: id, archived: true, deleted: true, listExcluded: true }),
				cleanupRepository: async () => ({ deleted: true as const, httpStatus: 404 as const }),
				writeEvidence: async (input) => {
					writes.push(input);
				},
			}),
		).resolves.toEqual(verifiedResult);
		expect(writes).toEqual([verifiedResult]);
	});

	it("deletes only an exact owned repository when provisioning fails after create", async () => {
		const provisionThroughGate = async (remoteDescription: string) => {
			const commands: string[] = [];
			const residualRepositories: string[] = [];
			const writes: unknown[] = [];
			const githubOptions = {
				randomUUID: () => ownershipToken,
				writeFileSync: () => undefined,
				runCommand: (name: string, args: readonly string[]) => {
					commands.push([name, ...args].join(" "));
					if (name === "gh" && args[0] === "api") {
						return "owner";
					}
					if (name === "gh" && args[1] === "view") {
						return JSON.stringify({ isPrivate: true, description: remoteDescription });
					}
					if (name === "git" && args.includes("push")) {
						throw new Error("seed push rejected");
					}
					return "";
				},
				spawnSync: () => ({ status: 1, stdout: "HTTP/2 404", stderr: "" }),
			};
			const outcome = await coordinateCloudSmokeReleaseGate({
				run: (state) => {
					createThrowawayRepository(
						"/tmp/artifacts",
						(owned) => {
							state.repository = owned;
						},
						githubOptions,
					);
				},
				harvestAgentIds: () => [],
				cleanupAgent: async (id) => ({ agentId: id, archived: true, deleted: true, listExcluded: true }),
				cleanupRepository: (repository) => deleteThrowawayRepository(repository, githubOptions),
				onRepositoryCleanupError: (_error, repository) => {
					residualRepositories.push(repository.fullName);
				},
				writeEvidence: (input) => {
					writes.push(input);
				},
			}).then(
				() => "passed",
				(error: unknown) => {
					if (!(error instanceof Error)) {
						throw error;
					}
					return error.message;
				},
			);
			return { outcome, commands, residualRepositories, writes };
		};

		// Seeding fails after create: the handle published at create is marker-checked and deleted.
		const seedFailure = await provisionThroughGate(ownedDescription);
		expect(seedFailure.outcome).toBe("seed push rejected");
		expect(seedFailure.commands.slice(-2)).toEqual([
			`gh repo view ${ownedFullName} --json isPrivate,description`,
			`gh repo delete ${ownedFullName} --yes`,
		]);
		expect(seedFailure.residualRepositories).toEqual([]);
		expect(seedFailure.writes).toEqual([]);

		// The exact marker no longer verifies after create: refuse deletion and report the exact residual.
		const markerChanged = await provisionThroughGate("changed after create");
		expect(markerChanged.outcome).toBe("throwaway repository description does not match ownership marker");
		expect(markerChanged.commands.filter((line) => line.includes("repo delete"))).toEqual([]);
		expect(markerChanged.residualRepositories).toEqual([ownedFullName]);
		expect(markerChanged.writes).toEqual([]);
	});

	it("handles real OS signals on both sides of the evidence commit point", async () => {
		for (const mode of ["precommit", "postcommit"] as const) {
			const fixtureRoot = mkdtempSync(join(tmpdir(), "cloud-smoke-signal-test-"));
			const evidencePath = join(fixtureRoot, "evidence.json");
			const releasePath = join(fixtureRoot, "release");
			const child = spawn(
				process.execPath,
				[resolve("test/fixtures/cloud-smoke-signal-finalization.mjs"), evidencePath, releasePath, mode],
				{ cwd: resolve("."), stdio: ["ignore", "pipe", "pipe"] },
			);
			let stdout = "";
			let stderr = "";
			child.stdout.setEncoding("utf8");
			child.stderr.setEncoding("utf8");
			child.stdout.on("data", (chunk: string) => {
				stdout += chunk;
			});
			child.stderr.on("data", (chunk: string) => {
				stderr += chunk;
			});
			try {
				const marker = mode === "postcommit" ? "COMMITTED" : "FINALIZING";
				await new Promise<void>((resolveReady, rejectReady) => {
					const timer = setTimeout(() => rejectReady(new Error(`fixture did not reach ${marker}: ${stderr}`)), 5_000);
					child.stdout.on("data", () => {
						if (!stdout.includes(marker)) {
							return;
						}
						clearTimeout(timer);
						resolveReady();
					});
				});
				const closed = new Promise<number | null>((resolveClose, rejectClose) => {
					const timer = setTimeout(() => rejectClose(new Error(`fixture did not exit: ${stderr}`)), 5_000);
					child.once("close", (code) => {
						clearTimeout(timer);
						resolveClose(code);
					});
				});
				expect(child.kill("SIGTERM")).toBe(true);
				writeFileSync(releasePath, "continue\n");
				const exitCode = await closed;
				expect(exitCode, stderr).toBe(1);
				expect(stdout).toContain("INTERRUPTED cloud smoke interrupted by SIGTERM");
				expect(stdout).not.toContain("UNEXPECTED_SUCCESS");
				expect(existsSync(evidencePath)).toBe(mode === "postcommit");
			} finally {
				if (child.exitCode === null && child.signalCode === null) {
					child.kill("SIGKILL");
				}
				rmSync(fixtureRoot, { recursive: true, force: true });
			}
		}
	}, 15_000);

	it("routes an actual RPC stdin EPIPE into terminal state", async () => {
		const child = spawn(
			process.execPath,
			["-e", "require('node:fs').closeSync(0); console.log('READY'); setTimeout(() => {}, 2000)"],
			{ stdio: ["pipe", "pipe", "ignore"] },
		);
		const closed = new Promise<void>((resolveClose) => {
			child.once("close", () => resolveClose());
		});
		const shutdown = createCloudSmokeShutdownController(async () => {});
		await shutdown.track(child);
		let shutdownRoutes = 0;
		const terminalError = Promise.withResolvers<Error>();
		const terminalState = createCloudSmokeTerminalFailureState(terminalError.resolve);
		installCloudSmokeChildErrorHandlers(
			child,
			shutdown,
			() => {
				shutdownRoutes++;
			},
			terminalState.record.bind(terminalState),
		);
		try {
			await new Promise<void>((resolveReady, rejectReady) => {
				const timer = setTimeout(() => rejectReady(new Error("EPIPE fixture did not become ready")), 5_000);
				child.stdout.once("data", () => {
					clearTimeout(timer);
					resolveReady();
				});
			});
			child.stdin.write(Buffer.alloc(1024 * 1024));
			const timeout = Promise.withResolvers<never>();
			const timer = setTimeout(() => timeout.reject(new Error("stdin EPIPE was not routed")), 5000);
			const error = await Promise.race([terminalError.promise, timeout.promise]).finally(() => clearTimeout(timer));
			expect(error).toMatchObject({ code: "EPIPE" });
			expect(child.exitCode).toBeNull();
			expect(child.signalCode).toBeNull();
			expect(shutdownRoutes).toBe(0);
			expect(() => terminalState.throwIfFailed()).toThrow(error);
		} finally {
			if (child.exitCode === null && child.signalCode === null) {
				child.kill("SIGKILL");
			}
			await closed;
		}
	}, 10_000);

	it("settles Cloud smoke RPC requests on stop, child exit and shutdown without resolving late responses", async () => {
		const root = mkdtempSync(join(tmpdir(), "cloud-smoke-rpc-test-"));
		const bin = join(root, "node_modules", ".bin");
		mkdirSync(bin, { recursive: true });
		// Answers immediately, except "hold" (answered only after stdin ends) and "exit" (never answered).
		const fakePi = join(root, "fake-pi.cjs");
		writeFileSync(
			fakePi,
			`let buffer = "";
const held = [];
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let index = buffer.indexOf("\\n"); index >= 0; index = buffer.indexOf("\\n")) {
    const command = JSON.parse(buffer.slice(0, index));
    buffer = buffer.slice(index + 1);
    if (command.type === "exit") process.exit(0);
    const response = JSON.stringify({ id: command.id, type: "response", command: command.type, success: true, data: { pid: process.pid } }) + "\\n";
    if (command.type === "hold") held.push(response);
    else process.stdout.write(response);
  }
});
process.stdin.on("end", () => process.stdout.write(held.join("")));
`,
		);
		const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
		writeFileSync(join(bin, "pi"), `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(fakePi)}\n`, {
			mode: 0o755,
		});
		const isRunning = (pid: number) => {
			try {
				process.kill(pid, 0);
				return true;
			} catch {
				return false;
			}
		};
		const outcome = (request: Promise<unknown>) =>
			request.then(
				() => "resolved",
				(error: unknown) => {
					if (!(error instanceof Error)) {
						throw error;
					}
					return error.message;
				},
			);
		const shutdown = createCloudSmokeShutdownController((child) => terminateChild(child, { graceMs: 2_000 }));
		const runner = createCloudSmokePiRunner({
			root,
			model: "cursor/test",
			shutdown,
			buildEnv: () => ({ PATH: process.env["PATH"] }),
			buildWorkspace: (artifactDir) => artifactDir,
		});
		try {
			const stopped = await runner.startRpc({ artifactDir: join(root, "stop"), sessionId: "stop" });
			expect(await stopped.send("get_state")).toMatchObject({ type: "response", success: true });
			const stoppedHold = outcome(stopped.send("hold"));
			await stopped.stop();
			expect(await stoppedHold).toBe("cloud smoke RPC stopped");
			expect(await outcome(stopped.send("get_state"))).toBe("cloud smoke RPC stopped");
			expect(() => stopped.throwIfFailed()).toThrow("cloud smoke RPC stopped");

			const exiting = await runner.startRpc({ artifactDir: join(root, "exit"), sessionId: "exit" });
			const exitingRequests = Promise.all([outcome(exiting.send("hold")), outcome(exiting.send("exit"))]);
			expect(await exitingRequests).toEqual([
				expect.stringMatching(/^cloud smoke RPC exited/),
				expect.stringMatching(/^cloud smoke RPC exited/),
			]);
			expect(() => exiting.throwIfFailed()).toThrow("cloud smoke RPC exited");
			await exiting.stop();

			const interrupted = await runner.startRpc({ artifactDir: join(root, "shutdown"), sessionId: "shutdown" });
			const pid = Number((await interrupted.send("get_state")).data?.["pid"]);
			// Termination closes stdin, so the held response arrives during shutdown and must not resolve.
			const interruptedHold = interrupted.send("hold").then(
				() => "resolved",
				(error: unknown) => {
					if (!(error instanceof Error)) {
						throw error;
					}
					return { message: error.message, childRunning: isRunning(pid) };
				},
			);
			const request = shutdown.request("SIGTERM");
			expect(await interruptedHold).toEqual({ message: "cloud smoke interrupted by SIGTERM", childRunning: false });
			await expect(request).resolves.toMatchObject({ signal: "SIGTERM" });
			expect(await outcome(interrupted.send("get_state"))).toBe("cloud smoke interrupted by SIGTERM");
			await interrupted.stop();
		} finally {
			await shutdown.request("SIGTERM");
			rmSync(root, { recursive: true, force: true });
		}
	}, 15_000);

	it("waits for detached child termination before signal-triggered resource cleanup", async () => {
		const processLike = new EventEmitter();
		const child = new ChildProcess();
		const termination = Promise.withResolvers<undefined>();
		const terminate = vi.fn<() => Promise<void>>(async () => {
			await termination.promise;
			child.emit("close");
		});
		const shutdown = createCloudSmokeShutdownController(terminate);
		await shutdown.track(child);
		const observedSignals: string[] = [];
		const removeSignalHandlers = installCloudSmokeSignalHandlers(shutdown, processLike, (signalName) =>
			observedSignals.push(signalName),
		);
		const cleanedAgents: string[] = [];
		const cleanedRepos: string[] = [];
		const writes: unknown[] = [];

		const run = coordinateCloudSmokeReleaseGate({
			throwIfInterrupted: () => shutdown.throwIfRequested(),
			run: async (state) => {
				state.repository = ownedRepo;
				await new Promise<void>((resolveAbort) => {
					shutdown.signal.addEventListener(
						"abort",
						() => {
							resolveAbort();
						},
						{ once: true },
					);
				});
				await shutdown.wait();
				throw required(shutdown.reason);
			},
			harvestAgentIds: () => [agentId],
			cleanupAgent: async (id) => {
				cleanedAgents.push(id);
				return { agentId: id, archived: true, deleted: true, listExcluded: true };
			},
			cleanupRepository: async (repo) => {
				cleanedRepos.push(repo.fullName);
				return { deleted: true as const, httpStatus: 404 as const };
			},
			writeEvidence: async (input) => {
				writes.push(input);
			},
		});
		processLike.emit("SIGTERM");
		await Promise.resolve();

		expect(cleanedAgents).toEqual([]);
		expect(cleanedRepos).toEqual([]);
		termination.resolve(undefined);
		await expect(run).rejects.toThrow(/interrupted by SIGTERM/);
		expect(terminate).toHaveBeenCalledWith(child);
		expect(observedSignals).toEqual(["SIGTERM"]);
		expect(cleanedAgents).toEqual([agentId]);
		expect(cleanedRepos).toEqual([ownedFullName]);
		expect(writes).toEqual([]);
		removeSignalHandlers();
		expect(processLike.listenerCount("SIGTERM")).toBe(0);

		const failedChild = new ChildProcess();
		const deferredChild = new ChildProcess();
		const deferred = Promise.withResolvers<undefined>();
		const failedShutdown = createCloudSmokeShutdownController((trackedChild) => {
			if (trackedChild === failedChild) {
				throw new Error("terminate failed");
			}
			return deferred.promise;
		});
		await failedShutdown.track(failedChild);
		await failedShutdown.track(deferredChild);
		const failedRequest = failedShutdown.request("SIGINT");
		let failedRequestSettled = false;
		void failedRequest.catch(() => {
			failedRequestSettled = true;
		});
		await new Promise<void>((resolveImmediate) => {
			setImmediate(resolveImmediate);
		});
		expect(failedRequestSettled).toBe(false);
		deferred.resolve(undefined);
		await expect(failedRequest).rejects.toThrow(/child termination failed/);

		const activeChild = new ChildProcess();
		const lateChild = new ChildProcess();
		const active = Promise.withResolvers<undefined>();
		const late = Promise.withResolvers<undefined>();
		const lateShutdown = createCloudSmokeShutdownController((trackedChild) =>
			trackedChild === activeChild ? active.promise : late.promise,
		);
		await lateShutdown.track(activeChild);
		const originalRequest = lateShutdown.request("SIGTERM");
		const originalWait = lateShutdown.wait();
		const rejectedLateTrack = lateShutdown.track(lateChild);
		let combinedSettled = false;

		const combinedShutdown = awaitCloudSmokeShutdown(lateShutdown, rejectedLateTrack).finally(() => {
			combinedSettled = true;
		});
		await Promise.resolve();
		active.resolve(undefined);
		await expect(originalRequest).resolves.toMatchObject({ signal: "SIGTERM" });
		await expect(originalWait).resolves.toBeUndefined();
		await new Promise<void>((resolveImmediate) => {
			setImmediate(resolveImmediate);
		});
		expect(combinedSettled).toBe(false);
		late.resolve(undefined);
		await expect(rejectedLateTrack).rejects.toThrow(/interrupted by SIGTERM/);
		await expect(combinedShutdown).resolves.toMatchObject({ message: "cloud smoke interrupted by SIGTERM" });
	});

	it("routes child errors through the shutdown barrier after abort", async () => {
		const idleShutdown = createCloudSmokeShutdownController(async () => {});
		await expect(checkpointCloudSmokeShutdown(idleShutdown)).resolves.toBeUndefined();
		await expect(awaitCloudSmokeShutdown(idleShutdown)).resolves.toMatchObject({
			message: "cloud smoke shutdown failed",
		});
		await expect(
			awaitCloudSmokeShutdown(
				idleShutdown,
				Promise.try(() => AbortSignal.abort("tracking failed").throwIfAborted()),
			),
		).resolves.toMatchObject({
			message: "cloud smoke shutdown failed",
			cause: "tracking failed",
		});
		const closeResults: string[] = [];
		routeCloudSmokeChildClose(
			idleShutdown,
			true,
			() => closeResults.push("shutdown"),
			(result) => closeResults.push(result),
			"closed",
		);
		expect(closeResults).toEqual([]);
		routeCloudSmokeChildClose(
			idleShutdown,
			false,
			() => closeResults.push("shutdown"),
			(result) => closeResults.push(result),
			"closed",
		);
		expect(closeResults).toEqual(["closed"]);
		await idleShutdown.request("SIGTERM");
		routeCloudSmokeChildClose(
			idleShutdown,
			true,
			() => closeResults.push("shutdown"),
			(result) => closeResults.push(result),
			"closed",
		);
		expect(closeResults).toEqual(["closed", "shutdown"]);

		const exitedChild = new ChildProcess();
		const timeoutShutdown = createCloudSmokeShutdownController(async () => {});
		const exitedTracking = timeoutShutdown.track(exitedChild);
		await exitedTracking;
		exitedChild.emit("close");
		const timeoutTermination = Promise.withResolvers<undefined>();
		await timeoutShutdown.request("SIGINT");

		let timeoutOutcomeSettled = false;
		const timeoutOutcome = awaitCloudSmokeShutdown(timeoutShutdown, timeoutTermination.promise).finally(() => {
			timeoutOutcomeSettled = true;
		});
		await new Promise<void>((resolveImmediate) => {
			setImmediate(resolveImmediate);
		});
		expect(timeoutOutcomeSettled).toBe(false);
		timeoutTermination.resolve(undefined);
		await expect(timeoutOutcome).resolves.toMatchObject({ message: "cloud smoke interrupted by SIGINT" });

		const exitedRpcChild = new ChildProcess();
		const rpcShutdown = createCloudSmokeShutdownController(async () => {});
		const rpcTracking = rpcShutdown.track(exitedRpcChild);
		await rpcTracking;
		exitedRpcChild.emit("close");
		await rpcShutdown.request("SIGTERM");
		const rpcTermination = Promise.withResolvers<undefined>();
		const terminateExitedRpc = vi.fn<() => Promise<void>>(() => rpcTermination.promise);

		let stoppedRpcSettled = false;
		const stoppedRpc = stopCloudSmokeTrackedChild(rpcShutdown, rpcTracking, terminateExitedRpc).finally(() => {
			stoppedRpcSettled = true;
		});
		await new Promise<void>((resolveImmediate) => {
			setImmediate(resolveImmediate);
		});
		expect(terminateExitedRpc).toHaveBeenCalledOnce();
		expect(stoppedRpcSettled).toBe(false);
		rpcTermination.resolve(undefined);
		await expect(stoppedRpc).resolves.toMatchObject({ message: "cloud smoke interrupted by SIGTERM" });

		const rejectedTerminalFailures: Error[] = [];
		const terminalState = createCloudSmokeTerminalFailureState((error) => rejectedTerminalFailures.push(error));
		const firstTerminalFailure = new Error("RPC closed");
		terminalState.record(firstTerminalFailure);
		terminalState.record(new Error("later error"));
		expect(rejectedTerminalFailures).toEqual([firstTerminalFailure, firstTerminalFailure]);
		expect(() => terminalState.throwIfFailed()).toThrow(firstTerminalFailure);

		const child = new ChildProcess();
		const termination = Promise.withResolvers<undefined>();
		const shutdown = createCloudSmokeShutdownController(() => termination.promise);
		const tracking = shutdown.track(child);
		await tracking;
		let normalError: Error | undefined;
		let shutdownSettled = false;
		const route = Promise.withResolvers<Error | undefined>();
		child.once("error", (error: Error) =>
			routeCloudSmokeChildError(
				shutdown,
				() => {
					route.resolve(undefined);
				},
				(failure) => {
					normalError = failure;
					route.resolve(failure);
				},
				error,
			),
		);
		const childFailure = route.promise
			.then((failure) => failure ?? awaitCloudSmokeShutdown(shutdown, tracking))
			.finally(() => {
				shutdownSettled = true;
			});
		const request = shutdown.request("SIGINT");
		await Promise.resolve();
		child.emit("error", new Error("kill failed before close"));
		await new Promise<void>((resolveImmediate) => {
			setImmediate(resolveImmediate);
		});
		expect(normalError).toBeUndefined();
		expect(shutdownSettled).toBe(false);
		termination.resolve(undefined);
		await expect(request).resolves.toMatchObject({ signal: "SIGINT" });
		await expect(childFailure).resolves.toMatchObject({ message: "cloud smoke interrupted by SIGINT" });
	});

	it("fails without writing evidence when SIGTERM arrives during cleanup", async () => {
		const processLike = new EventEmitter();
		const shutdown = createCloudSmokeShutdownController(async () => {});
		const removeSignalHandlers = installCloudSmokeSignalHandlers(shutdown, processLike);
		const cleanedRepos: string[] = [];
		const writes: unknown[] = [];

		await expect(
			coordinateCloudSmokeReleaseGate({
				throwIfInterrupted: () => shutdown.throwIfRequested(),
				run: async (state) => {
					state.repository = ownedRepo;
				},
				harvestAgentIds: () => [agentId],
				cleanupAgent: async (id) => {
					processLike.emit("SIGTERM");
					return { agentId: id, archived: true, deleted: true, listExcluded: true };
				},
				cleanupRepository: async (repo) => {
					cleanedRepos.push(repo.fullName);
					return { deleted: true as const, httpStatus: 404 as const };
				},
				writeEvidence: async (input) => {
					writes.push(input);
				},
			}),
		).rejects.toThrow(/interrupted by SIGTERM/);
		expect(cleanedRepos).toEqual([ownedFullName]);
		expect(writes).toEqual([]);
		removeSignalHandlers();
	});
});
