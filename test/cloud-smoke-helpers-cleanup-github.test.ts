import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { cloudAgentIdsFromLifecycleArtifacts } from "../scripts/lib/cloud-smoke-artifacts.mjs";
import {
	assertOwnedThrowawayRepositoryHandle,
	cloudSmokeRepositoryDescription,
	createThrowawayRepository,
	deleteThrowawayRepository,
	normalizeCloudSmokeGitHubRepo,
	validatePrUrl,
} from "../scripts/lib/cloud-smoke-github.mjs";
import { cleanupCloudAgent, coordinateCloudSmokeReleaseGate } from "../scripts/lib/cloud-smoke-release-gate.mjs";
import {
	createCloudSmokeShutdownController,
	installCloudSmokeSignalHandlers,
} from "../scripts/lib/cloud-smoke-shutdown.mjs";
import { required } from "./helpers/required.js";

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

const ownedViewCommand = (name: string, args: readonly string[]) =>
	name === "gh" && args[0] === "repo" && args[1] === "view"
		? JSON.stringify({ isPrivate: true, description: ownedDescription })
		: "";

describe("cloud smoke agent cleanup and artifact harvesting", () => {
	it("fail-closes cloud agent cleanup when still listed and handles already-deleted agents", async () => {
		let getCalls = 0;
		const Agent = {
			get: async () => {
				getCalls += 1;
				if (getCalls === 1) {
					return { archived: false };
				}
				if (getCalls === 2) {
					return { archived: true };
				}
				throw Object.assign(new Error("agent_not_found"), { code: "AgentNotFound" });
			},
			archive: async () => undefined,
			delete: async () => undefined,
			list: async () => ({ items: [{ agentId }] }),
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
				throw Object.assign(new Error("404"), { status: 404 });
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

	it("harvests exact Cloud cleanup IDs from session JSONL and framed lifecycle journals", ({ onTestFinished }) => {
		const artifactRoot = mkdtempSync(join(tmpdir(), "cloud-smoke-lifecycle-test-"));
		onTestFinished(() => rmSync(artifactRoot, { recursive: true, force: true }));
		const sessions = join(artifactRoot, "sessions");
		mkdirSync(sessions, { recursive: true });
		const firstId = "bc-00000000-0000-0000-0000-000000000001";
		const secondId = "bc-00000000-0000-0000-0000-000000000002";
		writeFileSync(
			join(sessions, "session.jsonl"),
			[
				JSON.stringify({
					type: "custom",
					customType: "cursor-cloud-lifecycle",
					data: { action: "record", agentId: firstId },
				}),
				JSON.stringify({ type: "custom", customType: "other", data: { agentId: "bc-*" } }),
			].join("\n"),
		);
		writeFileSync(
			join(sessions, ".cursor-cloud-lifecycle-test.journal"),
			['{"partial":', JSON.stringify({ version: 1, action: "record", agentId: secondId })].join("\n"),
		);

		expect(new Set(cloudAgentIdsFromLifecycleArtifacts(artifactRoot))).toEqual(new Set([firstId, secondId]));
	});
});

describe("cloud smoke GitHub throwaway repository ownership and cleanup", () => {
	it("rejects unowned or malformed repository handles before destructive commands", () => {
		expect(() => assertOwnedThrowawayRepositoryHandle({ fullName: "owner/repo" })).toThrow(/ownership token/);
		const invalidHandles = [
			{ fullName: "owner/repo", ownershipToken: "not-a-uuid", description: "nope" },
			{ fullName: "owner/pre-existing-repo", ownershipToken, description: ownedDescription },
		];
		for (const handle of invalidHandles) {
			expect(() =>
				deleteThrowawayRepository(handle, {
					runCommand: () => "",
					spawnSync: () => ({ status: 0, stdout: "", stderr: "" }),
				}),
			).toThrow(/ownership token|pi-cursor-cloud-smoke/);
		}
	});

	it("deletes an owned repository only after explicit HTTP 404 proof and retries transient 503 probes", () => {
		const deletedCommands: string[] = [];
		expect(
			deleteThrowawayRepository(ownedRepo, {
				runCommand: (name, args) => {
					deletedCommands.push([name, ...args].join(" "));
					return ownedViewCommand(name, args);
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
				runCommand: ownedViewCommand,
				spawnSync: () => required(transientProbes.shift()),
				sleep: retrySleep,
			}),
		).toEqual({ deleted: true, httpStatus: 404 });
		expect(retrySleep).toHaveBeenCalledTimes(1);
	});

	it("fails closed when delete verification lacks an explicit HTTP 404 response", () => {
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
					runCommand: ownedViewCommand,
					spawnSync: () => probe,
					verificationAttempts: 1,
					sleep: () => undefined,
				}),
			).toThrow(/HTTP 404|explicit HTTP|independently verified/);
		}
	});

	it("exposes cleanup handles only when creation establishes the exact ownership marker", () => {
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
					ordered.push([name, ...args].join(" "));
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
					if (name === "git" && args.includes("ls-remote")) {
						return "refs/heads/main\nrefs/heads/starting-ref\nrefs/heads/direct-push\n";
					}
					return "";
				},
			},
		);
		expect(handlesAtCreate).toEqual([undefined]);
		expect(successRepo).toMatchObject({ fullName: ownedFullName, ownershipToken });
		expect(exposed).toEqual(successRepo);
		expect(ordered.indexOf("owned")).toBeGreaterThan(ordered.findIndex((line) => line.includes("repo create")));
	});

	it("normalizes GitHub repo URLs and rejects PR URLs outside the throwaway repository", () => {
		expect(normalizeCloudSmokeGitHubRepo("github.com/Example/Repo")).toBe("example/repo");
		expect(normalizeCloudSmokeGitHubRepo("https://github.com/Acme/Widget.git")).toBe("acme/widget");
		expect(normalizeCloudSmokeGitHubRepo("ssh://git@github.com/example/repo")).toBeUndefined();
		expect(normalizeCloudSmokeGitHubRepo("https://github.com/example/repo/more")).toBeUndefined();

		expect(() =>
			validatePrUrl({ fullName: "acme/widget" }, "https://evil.example/acme/widget/pull/1", { runCommand: () => "{}" }),
		).toThrow(/outside the throwaway repository/);
		expect(
			validatePrUrl({ fullName: "acme/widget" }, "https://github.com/acme/widget/pull/7", {
				runCommand: () => JSON.stringify({ url: "https://github.com/acme/widget/pull/7", state: "OPEN" }),
			}),
		).toEqual({ url: "https://github.com/acme/widget/pull/7", state: "OPEN" });
	});
});

describe("cloud smoke release gate coordination", () => {
	it("cleans up resources after failures and writes evidence only after complete verified success", async () => {
		const writes: unknown[] = [];
		const cleanedAgents: string[] = [];
		const cleanedRepos: string[] = [];
		const residualRepositories: string[] = [];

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

		cleanedRepos.length = 0;
		await expect(
			coordinateCloudSmokeReleaseGate({
				run: async (state) => {
					state.repository = ownedRepo;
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

		await expect(
			coordinateCloudSmokeReleaseGate({
				run: async (state) => {
					state.repository = ownedRepo;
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

		const seedFailure = await provisionThroughGate(ownedDescription);
		expect(seedFailure.outcome).toBe("seed push rejected");
		expect(seedFailure.commands.slice(-2)).toEqual([
			`gh repo view ${ownedFullName} --json isPrivate,description`,
			`gh repo delete ${ownedFullName} --yes`,
		]);
		expect(seedFailure.residualRepositories).toEqual([]);
		expect(seedFailure.writes).toEqual([]);

		const markerChanged = await provisionThroughGate("changed after create");
		expect(markerChanged.outcome).toBe("throwaway repository description does not match ownership marker");
		expect(markerChanged.commands.filter((line) => line.includes("repo delete"))).toEqual([]);
		expect(markerChanged.residualRepositories).toEqual([ownedFullName]);
		expect(markerChanged.writes).toEqual([]);
	});

	it("fails without writing evidence when SIGTERM arrives during cleanup", async () => {
		const processLike = new EventEmitter();
		const shutdown = createCloudSmokeShutdownController(async () => {});
		const removeSignalHandlers = installCloudSmokeSignalHandlers(shutdown, processLike);
		const cleanedRepos: string[] = [];
		const writes: unknown[] = [];

		try {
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
		} finally {
			removeSignalHandlers();
		}
	});
});
