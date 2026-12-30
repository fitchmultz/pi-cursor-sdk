#!/usr/bin/env node
/** @import { CloudSmokeOwnedRepository } from "./lib/cloud-smoke-github.mjs" */
import { randomUUID } from "node:crypto";
import {
	closeSync,
	constants,
	fsyncSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { terminateChild } from "./lib/cursor-child-process.mjs";
import { ensureBuilt } from "./lib/ensure-built.mjs";
import { buildCursorSmokeEnv } from "./lib/cursor-smoke-env.mjs";
import {
	checkpointCloudSmokeShutdown,
	createCloudSmokeShutdownController,
	installCloudSmokeSignalHandlers,
} from "./lib/cloud-smoke-shutdown.mjs";
import {
	assertCloudSmokeEvidenceSafe,
	projectCloudSmokeMatrixEvidence,
	validateCloudSmokeMatrixEvidence,
} from "./lib/cloud-smoke-cleanup-evidence.mjs";
import { buildCloudSmokeEvidenceProvenance } from "./lib/cloud-smoke-provenance.mjs";
import { cleanupCloudAgent, coordinateCloudSmokeReleaseGate } from "./lib/cloud-smoke-release-gate.mjs";
import {
	accountConditionalLane,
	fail,
	getErrorDetails,
	getErrorMessage,
	runBranchAndLifecycleLane,
	runCancelLane,
	runContextMatrix,
	runDirectPushLane,
	runMissingBranchLane,
	toError,
} from "./lib/cloud-smoke-lanes.mjs";
import { createThrowawayRepository, deleteThrowawayRepository } from "./lib/cloud-smoke-github.mjs";
import { CLOUD_AGENT_ID_PATTERN } from "../shared/cursor-cloud-lifecycle-constants.mjs";
import { cloudAgentIdsFromLifecycleArtifacts, cloudAgentIdsFromMetadata } from "./lib/cloud-smoke-artifacts.mjs";
import { createCloudSmokePiRunner } from "./lib/cloud-smoke-pi-runner.mjs";
import { scrubSensitiveText } from "../shared/cursor-sensitive-text.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EVIDENCE_PATH = join(root, "docs", "evidence", "cursor-cloud-smoke-matrix-latest.json");
const MODEL = "cursor/grok-4.6";
const cloudSmokeShutdown = createCloudSmokeShutdownController((child) => terminateChild(child, { graceMs: 15_000 }));
const argv = process.argv.slice(2);
const args = new Set(argv);
const CLOUD_ENV_NAMES = [
	"PI_CURSOR_RUNTIME",
	"PI_CURSOR_CLOUD_ACK",
	"PI_CURSOR_CLOUD_ALLOW_LOCAL_STATE",
	"PI_CURSOR_CLOUD_CONTEXT",
	"PI_CURSOR_CLOUD_REPO",
	"PI_CURSOR_CLOUD_BRANCH",
	"PI_CURSOR_CLOUD_DIRECT_PUSH",
	"PI_CURSOR_CLOUD_AUTO_CREATE_PR",
	"PI_CURSOR_CLOUD_SKIP_REVIEWER_REQUEST",
	"PI_CURSOR_CLOUD_ENV",
	"PI_CURSOR_CLOUD_ENV_FROM_FILES",
	"PI_CURSOR_CLOUD_ENV_TYPE",
	"PI_CURSOR_CLOUD_ENV_NAME",
];

/**
 * @typedef {{
 *   contextHandoff?: "fresh" | "bootstrap" | "never" | undefined;
 *   repoUrl?: string | undefined;
 *   startingRef?: string | undefined;
 *   directPush?: boolean | undefined;
 * }} CloudSmokeEnvOptions
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function scrubSmokeText(value) {
	return scrubSensitiveText(String(value), process.env["CURSOR_API_KEY"]);
}

function printHelp() {
	console.log(`Explicit Cursor Cloud-focused live smoke for pi-cursor-sdk.

No paid Cloud testing for generic PRs/releases. Only PRs/issues explicitly focused on Cursor Cloud may select necessary focused Cloud proof after offline checks and retained-evidence reuse. Automated Cursor PR reviews continue unchanged. The multi-lane matrix is optional, not an unconditional ship gate; no automatic paid retries.

Usage:
  npm run smoke:cloud
  npm run smoke:cloud:context
  node scripts/cloud-runtime-smoke.mjs [--context-matrix]

The optional no-flag matrix creates and deletes one private throwaway GitHub repository and runs named lanes for cancel, explicit repo/startingRef branch reporting, direct push, missing branch failure, lifecycle delete, and account-conditional artifacts/raw usage. It requires current gh auth with private-repo create/push/delete access and Cursor Cloud access to that repository.

Environment:
  CURSOR_API_KEY                    Required for cloud runs and verified agent cleanup.
  CURSOR_CLOUD_SMOKE_TIMEOUT_MS     Timeout in ms per lane (default: 300000).
  CURSOR_CLOUD_SMOKE_GH_CLI         GitHub CLI executable (default: gh).
  CURSOR_CLOUD_SMOKE_ENV_TYPE       Optional context-matrix Cursor env type: cloud, pool, or machine.
  CURSOR_CLOUD_SMOKE_ENV_NAME       Optional context-matrix env name, used only with type.
  CURSOR_CLOUD_SMOKE_KEEP_ARTIFACTS Keep temp artifacts after success when set to 1.

Options:
  --context-matrix                  Optional sessionful fresh-vs-bootstrap context handoff proof.

Exit codes:
  0  every selected lane and destructive throwaway cleanup proof passed
  1  missing prerequisite, run/assertion failure, or cleanup verification failure
  2  invalid command-line usage`);
}

if (args.has("-h") || args.has("--help")) {
	printHelp();
	process.exit(0);
}

const unknownArgs = argv.filter((arg) => arg !== "--context-matrix");
const laneArgs = argv.filter((arg) => arg === "--context-matrix");
if (unknownArgs.length > 0 || laneArgs.length > 1) {
	const message =
		unknownArgs.length > 0 ? `unknown argument(s): ${unknownArgs.join(", ")}` : "only one smoke lane may be selected";
	console.error(scrubSmokeText(`[cloud-smoke] usage error: ${message}\nRun with --help for usage.`));
	process.exit(2);
}

/**
 * @param {unknown} error
 * @returns {void}
 */
function reportFailure(error) {
	console.error(scrubSmokeText(`[cloud-smoke] FAIL: ${getErrorMessage(error)}`));
	const details = getErrorDetails(error);
	if (details !== "") {
		console.error(scrubSmokeText(details));
	}
}

/**
 * @param {string} name
 * @returns {string | undefined}
 */
function optionalSmokeValue(name) {
	const value = process.env[name]?.trim();
	return value !== undefined && value !== "" ? value : undefined;
}

/**
 * @param {Record<string, unknown> | undefined} raw
 * @returns {CloudSmokeEnvOptions}
 */
function toCloudSmokeEnvOptions(raw) {
	if (raw === undefined) {
		return {};
	}
	/** @type {CloudSmokeEnvOptions} */
	const options = {};
	const contextHandoff = raw["contextHandoff"];
	if (contextHandoff === "fresh" || contextHandoff === "bootstrap" || contextHandoff === "never") {
		options.contextHandoff = contextHandoff;
	}
	if (typeof raw["repoUrl"] === "string") {
		options.repoUrl = raw["repoUrl"];
	}
	if (typeof raw["startingRef"] === "string") {
		options.startingRef = raw["startingRef"];
	}
	if (typeof raw["directPush"] === "boolean") {
		options.directPush = raw["directPush"];
	}
	return options;
}

/**
 * @param {string} artifactDir
 * @param {CloudSmokeEnvOptions} [options]
 * @returns {NodeJS.ProcessEnv}
 */
export function buildCloudSmokeEnv(artifactDir, options = {}) {
	const agentDir = join(artifactDir, "agent");
	mkdirSync(agentDir, { recursive: true });
	const env = buildCursorSmokeEnv({ settingSources: "none", eventDebugDir: artifactDir });
	for (const name of CLOUD_ENV_NAMES) {
		delete env[name];
	}
	const hasRepoUrl = options.repoUrl !== undefined && options.repoUrl !== "";
	const smokeEnvType = hasRepoUrl ? undefined : optionalSmokeValue("CURSOR_CLOUD_SMOKE_ENV_TYPE");
	const smokeEnvName = hasRepoUrl ? undefined : optionalSmokeValue("CURSOR_CLOUD_SMOKE_ENV_NAME");
	Object.assign(env, {
		PI_CURSOR_RUNTIME: "cloud",
		PI_CURSOR_CLOUD_ACK: "1",
		PI_CURSOR_CLOUD_ALLOW_LOCAL_STATE: "1",
		PI_CODING_AGENT_DIR: agentDir,
		PI_CURSOR_CLOUD_CONTEXT: options.contextHandoff ?? "fresh",
		...(hasRepoUrl ? { PI_CURSOR_CLOUD_REPO: options.repoUrl } : {}),
		...(options.startingRef !== undefined && options.startingRef !== ""
			? { PI_CURSOR_CLOUD_BRANCH: options.startingRef }
			: {}),
		...(options.directPush === true ? { PI_CURSOR_CLOUD_DIRECT_PUSH: "1" } : {}),
		...(smokeEnvType !== undefined ? { PI_CURSOR_CLOUD_ENV_TYPE: smokeEnvType } : {}),
		...(smokeEnvType !== undefined && smokeEnvName !== undefined ? { PI_CURSOR_CLOUD_ENV_NAME: smokeEnvName } : {}),
	});
	delete env["PI_CURSOR_PI_TOOL_BRIDGE_DEBUG"];
	return env;
}

/**
 * @param {string} artifactDir
 * @returns {string}
 */
export function buildCloudSmokeWorkspace(artifactDir) {
	const workspaceDir = join(artifactDir, "workspace");
	mkdirSync(workspaceDir, { recursive: true });
	return workspaceDir;
}

const piRunner = createCloudSmokePiRunner({
	root,
	model: MODEL,
	shutdown: cloudSmokeShutdown,
	buildEnv: (artifactDir, options) => buildCloudSmokeEnv(artifactDir, toCloudSmokeEnvOptions(options)),
	buildWorkspace: buildCloudSmokeWorkspace,
});

/**
 * Best-effort fsync of a directory descriptor after an atomic rename.
 * Ignores EINVAL/EPERM/EBADF on filesystems or platforms where directory fsync is unsupported.
 *
 * @param {string} directoryPath
 * @returns {void}
 */
function fsyncDirectoryBestEffort(directoryPath) {
	/** @type {number | undefined} */
	let dirFd;
	try {
		dirFd = openSync(directoryPath, constants.O_RDONLY);
		fsyncSync(dirFd);
	} catch (error) {
		const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
		if (code !== "EINVAL" && code !== "EPERM" && code !== "EBADF" && code !== "EACCES") {
			throw error;
		}
	} finally {
		if (dirFd !== undefined) {
			closeSync(dirFd);
		}
	}
}

/**
 * @param {unknown} summary
 * @returns {string}
 */
function stageEvidenceSummary(summary) {
	const text = assertCloudSmokeEvidenceSafe(validateCloudSmokeMatrixEvidence(summary));
	mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
	const temporary = `${EVIDENCE_PATH}.tmp-${process.pid}-${randomUUID()}`;
	try {
		const fd = openSync(temporary, "wx", 0o644);
		try {
			writeFileSync(fd, text, "utf8");
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		return temporary;
	} catch (error) {
		rmSync(temporary, { force: true });
		throw error;
	}
}

/**
 * @param {string} temporary
 * @returns {void}
 */
function commitEvidenceSummary(temporary) {
	try {
		renameSync(temporary, EVIDENCE_PATH);
		fsyncDirectoryBestEffort(dirname(EVIDENCE_PATH));
	} catch (error) {
		rmSync(temporary, { force: true });
		throw error;
	}
}

/**
 * @param {string} artifactRoot
 * @param {readonly unknown[]} lanes
 * @returns {Set<string>}
 */
function harvestLaneAgentIds(artifactRoot, lanes) {
	const allAgentIds = new Set([
		...cloudAgentIdsFromMetadata(artifactRoot),
		...cloudAgentIdsFromLifecycleArtifacts(artifactRoot),
	]);
	for (const lane of lanes) {
		if (!isRecord(lane)) {
			continue;
		}
		if (typeof lane["agentId"] === "string" && CLOUD_AGENT_ID_PATTERN.test(lane["agentId"])) {
			allAgentIds.add(lane["agentId"]);
		}
		for (const turn of [lane["first"], lane["second"]]) {
			if (isRecord(turn) && typeof turn["agentId"] === "string" && CLOUD_AGENT_ID_PATTERN.test(turn["agentId"])) {
				allAgentIds.add(turn["agentId"]);
			}
		}
	}
	return allAgentIds;
}

/**
 * @returns {Promise<void>}
 */
async function main() {
	if (process.env["CURSOR_API_KEY"] === undefined || process.env["CURSOR_API_KEY"] === "") {
		fail("CURSOR_API_KEY is required for cloud smoke and verified cleanup");
	}
	const configuredTimeout = process.env["CURSOR_CLOUD_SMOKE_TIMEOUT_MS"];
	const timeoutMs = Number(configuredTimeout !== undefined && configuredTimeout !== "" ? configuredTimeout : 300000);
	if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
		fail("CURSOR_CLOUD_SMOKE_TIMEOUT_MS must be a positive number");
	}
	const artifactRoot = mkdtempSync(join(tmpdir(), "pi-cursor-cloud-smoke-"));
	installCloudSmokeSignalHandlers(cloudSmokeShutdown, process, () => {
		process.exitCode = 1;
	});
	/** @type {Error | undefined} */
	let failure;
	console.error(scrubSmokeText(`[cloud-smoke] artifacts: ${artifactRoot}`));
	const { Agent } = await import("@cursor/sdk");
	const contextMatrix = args.has("--context-matrix");
	try {
		await coordinateCloudSmokeReleaseGate({
			throwIfInterrupted: () => {
				cloudSmokeShutdown.throwIfRequested();
			},
			run: async (state) => {
				cloudSmokeShutdown.throwIfRequested();
				if (contextMatrix) {
					state.lanes = await runContextMatrix({ piRunner, shutdown: cloudSmokeShutdown, artifactRoot, timeoutMs });
					console.error("[cloud-smoke] context matrix passed");
					return;
				}
				/** @type {CloudSmokeOwnedRepository} */
				let repo;
				try {
					repo = createThrowawayRepository(
						artifactRoot,
						(created) => {
							state.repository = created;
						},
						{ cwd: root },
					);
				} catch (error) {
					fail(getErrorMessage(error), getErrorDetails(error));
				}
				state.repository = repo;
				state.lanes.push(
					await runCancelLane({ piRunner, shutdown: cloudSmokeShutdown, artifactRoot, repo, timeoutMs, Agent }),
				);
				state.lanes.push(...(await runBranchAndLifecycleLane({ piRunner, artifactRoot, repo, timeoutMs, Agent })));
				state.lanes.push(await runDirectPushLane({ piRunner, artifactRoot, repo, timeoutMs }));
				state.lanes.push(await runMissingBranchLane({ piRunner, artifactRoot, repo, timeoutMs }));
				state.lanes.push(accountConditionalLane(state.lanes));
			},
			harvestAgentIds: (state) => harvestLaneAgentIds(artifactRoot, state.lanes),
			cleanupAgent: (agentId) => cleanupCloudAgent(Agent, agentId),
			onAgentCleanupError: (error, agentId) => {
				console.error(scrubSmokeText(`[cloud-smoke] cleanup failed for ${agentId}: ${getErrorMessage(error)}`));
			},
			cleanupRepository: (repo) => deleteThrowawayRepository(repo, { cwd: root }),
			onRepositoryCleanupError: (error, repo) => {
				console.error(
					scrubSmokeText(`[cloud-smoke] repository cleanup failed for ${repo.fullName}: ${getErrorMessage(error)}`),
				);
			},
			writeEvidence: async ({ lanes, cleanup, throwawayRepository }) => {
				if (contextMatrix) {
					return;
				}
				const summary = projectCloudSmokeMatrixEvidence({
					model: MODEL,
					lanes,
					cleanup,
					throwawayRepository,
					provenance: buildCloudSmokeEvidenceProvenance({ root }),
				});
				const temporary = stageEvidenceSummary(summary);
				try {
					await checkpointCloudSmokeShutdown(cloudSmokeShutdown);
					commitEvidenceSummary(temporary);
				} catch (error) {
					rmSync(temporary, { force: true });
					throw error;
				}
			},
		});
		await checkpointCloudSmokeShutdown(cloudSmokeShutdown);
	} catch (error) {
		failure = toError(error);
	}
	if (process.env["CURSOR_CLOUD_SMOKE_KEEP_ARTIFACTS"] !== "1" && failure === undefined) {
		rmSync(artifactRoot, { recursive: true, force: true });
	} else {
		console.error(scrubSmokeText(`[cloud-smoke] retained artifacts: ${artifactRoot}`));
	}
	if (failure === undefined) {
		try {
			await checkpointCloudSmokeShutdown(cloudSmokeShutdown);
		} catch (error) {
			failure = toError(error);
		}
	}
	if (failure) {
		throw failure;
	}
	console.log(contextMatrix ? "cloud-context-smoke-ok" : "cloud-smoke-ok");
}

if (import.meta.main) {
	ensureBuilt();
	main().catch((/** @type {unknown} */ error) => {
		reportFailure(error);
		process.exit(1);
	});
}
