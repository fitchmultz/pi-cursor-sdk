#!/usr/bin/env node
/** @import { Agent as CursorAgent } from "@cursor/sdk" */
/** @import { CloudSmokeOwnedRepository } from "./lib/cloud-smoke-github.mjs" */
/** @import { PiRpcRecord, PiRpcResponse } from "./lib/cursor-pi-rpc.mjs" */
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
	assertAgentDeleted,
	assertCloudSmokeEvidenceSafe,
	buildCloudSmokeEvidenceProvenance,
	cleanupCloudAgent,
	coordinateCloudSmokeReleaseGate,
	listCloudSmokePackageSourcePaths,
	projectCloudSmokeMatrixEvidence,
	validateCloudSmokeMatrixEvidence,
} from "./lib/cloud-smoke-cleanup-evidence.mjs";
import {
	assertOwnedThrowawayRepositoryHandle,
	authenticatedGitArgs,
	cloudSmokeRepositoryDescription,
	createThrowawayRepository,
	deleteThrowawayRepository,
	normalizeCloudSmokeGitHubRepo,
	runTimedCommand,
	validatePrUrl,
} from "./lib/cloud-smoke-github.mjs";
import { CLOUD_AGENT_ID_PATTERN } from "../shared/cursor-cloud-lifecycle-constants.mjs";
import {
	cloudAgentIdsFromLifecycleArtifacts,
	cloudAgentIdsFromMetadata,
	cloudLifecycleRecords,
	readCloudRunReport,
	readCloudSmokeMetadata,
	readLatestCloudSmokeMetadata,
} from "./lib/cloud-smoke-artifacts.mjs";
import { createCloudSmokePiRunner } from "./lib/cloud-smoke-pi-runner.mjs";
import { scrubSensitiveText } from "../shared/cursor-sensitive-text.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EVIDENCE_PATH = join(root, "docs", "evidence", "cursor-cloud-smoke-matrix-latest.json");
const MODEL = "cursor/grok-4.6";
const CLOUD_RUN_ID_PATTERN = /^run-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
 * @typedef {{
 *   agentId: string;
 *   runId: string;
 *   branches: Record<string, unknown>[];
 *   artifacts?: unknown;
 *   usage?: Record<string, unknown> | undefined;
 *   [key: string]: unknown;
 * }} CloudSmokeRunReport
 */

/**
 * @typedef {{
 *   send: (type: string, extra?: Record<string, unknown>, timeoutMs?: number) => Promise<PiRpcResponse>;
 *   stop: () => Promise<void>;
 *   throwIfFailed: () => void;
 *   readonly events: readonly PiRpcRecord[];
 *   readonly stderr: string;
 * }} CloudSmokeRpc
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareStrings(a, b) {
	if (a < b) {
		return -1;
	}
	if (a > b) {
		return 1;
	}
	return 0;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function scrubSmokeText(value) {
	return scrubSensitiveText(String(value), process.env.CURSOR_API_KEY);
}

class SmokeFailure extends Error {
	/**
	 * @param {string} message
	 * @param {string} [details]
	 */
	constructor(message, details = "") {
		super(message);
		this.details = details;
	}
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function getErrorDetails(error) {
	if (error instanceof SmokeFailure) {
		return error.details;
	}
	if (typeof error === "object" && error !== null && "details" in error && typeof error.details === "string") {
		return error.details;
	}
	return "";
}

/**
 * @param {unknown} error
 * @returns {Error}
 */
function toError(error) {
	return error instanceof Error ? error : new Error(getErrorMessage(error));
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function getErrorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function formatRpcError(error) {
	if (error === undefined || error === null) {
		return "";
	}
	if (typeof error === "string") {
		return error;
	}
	if (error instanceof Error) {
		return error.message;
	}
	return JSON.stringify(error);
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
 * @param {string} message
 * @param {string} [details]
 * @returns {never}
 */
function fail(message, details = "") {
	throw new SmokeFailure(message, details);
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
	const contextHandoff = raw.contextHandoff;
	if (contextHandoff === "fresh" || contextHandoff === "bootstrap" || contextHandoff === "never") {
		options.contextHandoff = contextHandoff;
	}
	if (typeof raw.repoUrl === "string") {
		options.repoUrl = raw.repoUrl;
	}
	if (typeof raw.startingRef === "string") {
		options.startingRef = raw.startingRef;
	}
	if (typeof raw.directPush === "boolean") {
		options.directPush = raw.directPush;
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
	delete env.PI_CURSOR_PI_TOOL_BRIDGE_DEBUG;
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

export {
	assertCloudSmokeEvidenceSafe,
	assertOwnedThrowawayRepositoryHandle,
	buildCloudSmokeEvidenceProvenance,
	cloudSmokeRepositoryDescription,
	cloudAgentIdsFromLifecycleArtifacts,
	coordinateCloudSmokeReleaseGate,
	listCloudSmokePackageSourcePaths,
	normalizeCloudSmokeGitHubRepo,
	projectCloudSmokeMatrixEvidence,
	validateCloudSmokeMatrixEvidence,
};

const piRunner = createCloudSmokePiRunner({
	root,
	model: MODEL,
	shutdown: cloudSmokeShutdown,
	buildEnv: (artifactDir, options) => buildCloudSmokeEnv(artifactDir, toCloudSmokeEnvOptions(options)),
	buildWorkspace: buildCloudSmokeWorkspace,
});

/**
 * @param {string} commandName
 * @param {readonly string[]} commandArgs
 * @param {{ cwd?: string; label?: string; env?: NodeJS.ProcessEnv; maxBuffer?: number; timeoutMs?: number }} [options]
 * @returns {string}
 */
function command(commandName, commandArgs, options = {}) {
	try {
		return runTimedCommand(commandName, commandArgs, { cwd: options.cwd ?? root, ...options });
	} catch (error) {
		fail(getErrorMessage(error), getErrorDetails(error));
	}
}

/**
 * @param {Record<string, unknown>} metadata
 * @returns {{ agentId: string; runId: string }}
 */
function readRunIds(metadata) {
	const run = isRecord(metadata.run) ? metadata.run : undefined;
	const agentId = typeof run?.agentId === "string" ? run.agentId : "";
	const runId = typeof run?.runId === "string" ? run.runId : "";
	return { agentId, runId };
}

/**
 * @param {{
 *   artifactDir: string;
 *   envOptions: Record<string, unknown>;
 *   message: string;
 *   marker: string;
 *   sessionId: string;
 *   timeoutMs: number;
 * }} input
 * @returns {Promise<{ agentId: string; runId: string; report: CloudSmokeRunReport }>}
 */
async function runSuccessfulPrintLane({ artifactDir, envOptions, message, marker, sessionId, timeoutMs }) {
	const run = await piRunner.runPi({ artifactDir, envOptions, message, sessionId, timeoutMs });
	if (run.code !== 0) {
		fail(
			`pi cloud lane exited ${run.code ?? "null"}${run.signal !== null ? ` (${run.signal})` : ""}`,
			`${run.stderr}\n${run.stdout}`.trim(),
		);
	}
	if (!run.stdout.includes(marker)) {
		fail(`cloud lane output missing ${marker}`, `${run.stderr}\n${run.stdout}`.trim());
	}
	const latest = readLatestCloudSmokeMetadata(artifactDir);
	if (latest === undefined) {
		fail("cloud lane metadata missing", artifactDir);
	}
	const report = assertCloudMetadata(latest.metadata, latest.metadataPath);
	if (report === undefined) {
		fail("cloud report was not retained after the print-mode lane exited", latest.metadataPath);
	}
	const { agentId, runId } = readRunIds(latest.metadata);
	assertLaneEvidence(artifactDir, agentId, runId);
	return { agentId, runId, report };
}

/**
 * @param {unknown} artifacts
 * @param {string} metadataPath
 * @returns {void}
 */
function assertBoundedArtifacts(artifacts, metadataPath) {
	if (!Array.isArray(artifacts) || artifacts.length > 10) {
		fail("cloud report artifacts exceeded the bounded array contract", metadataPath);
	}
	for (const artifact of artifacts) {
		if (
			!isRecord(artifact) ||
			typeof artifact.path !== "string" ||
			artifact.path.length === 0 ||
			artifact.path.length > 240 ||
			typeof artifact.sizeBytes !== "number" ||
			!Number.isFinite(artifact.sizeBytes) ||
			artifact.sizeBytes < 0 ||
			typeof artifact.updatedAt !== "string" ||
			artifact.updatedAt.length > 240 ||
			Number.isNaN(Date.parse(artifact.updatedAt))
		) {
			fail("cloud report artifact did not match the bounded known shape", metadataPath);
		}
	}
}

/**
 * @param {unknown} usageValue
 * @param {string} metadataPath
 * @returns {void}
 */
function assertReportUsage(usageValue, metadataPath) {
	if (!isRecord(usageValue)) {
		fail("cloud report usage was not an object", metadataPath);
	}
	for (const candidate of [usageValue.totalUsage, usageValue.runUsage]) {
		if (candidate === undefined || candidate === null) {
			continue;
		}
		if (!isRecord(candidate)) {
			fail("cloud report usage did not match the known token shape", metadataPath);
		}
		for (const key of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens"]) {
			const count = candidate[key];
			if (typeof count !== "number" || !Number.isFinite(count) || count < 0) {
				fail("cloud report usage did not match the known token shape", metadataPath);
			}
		}
	}
}

/**
 * @param {Record<string, unknown>} metadata
 * @param {string} metadataPath
 * @returns {{ agentId: string; runId: string }}
 */
function assertCloudRunIdentity(metadata, metadataPath) {
	const providerMeta = isRecord(metadata.providerMeta) ? metadata.providerMeta : undefined;
	const send = isRecord(metadata.send) ? metadata.send : undefined;
	if (providerMeta?.runtime !== "cloud") {
		fail("provider metadata did not record cloud runtime", metadataPath);
	}
	if (send?.bridgeEnabled !== false) {
		fail("cloud send unexpectedly enabled pi bridge", metadataPath);
	}
	if (send.useNativeToolReplay !== false) {
		fail("cloud send unexpectedly enabled native replay", metadataPath);
	}
	if (send.agentMode !== "agent") {
		fail("cloud send did not use agent mode", metadataPath);
	}
	const ids = readRunIds(metadata);
	if (!CLOUD_AGENT_ID_PATTERN.test(ids.agentId)) {
		fail("cloud run did not return an exact cloud agent id", metadataPath);
	}
	if (!CLOUD_RUN_ID_PATTERN.test(ids.runId)) {
		fail("cloud run did not return an exact run id", metadataPath);
	}
	return ids;
}

/**
 * @param {Record<string, unknown>} metadata
 * @param {string} metadataPath
 * @param {{ requireReport?: boolean }} [options]
 * @returns {CloudSmokeRunReport | undefined}
 */
function assertCloudMetadata(metadata, metadataPath, options = {}) {
	const { agentId, runId } = assertCloudRunIdentity(metadata, metadataPath);
	const report = readCloudRunReport({ metadataPath, metadata });
	if (report === undefined && options.requireReport === false) {
		return;
	}
	if (report === undefined) {
		fail("cloud report was not retained after the print-mode lane exited", metadataPath);
	}
	if (report.agentId !== agentId || report.runId !== runId) {
		fail("cloud report IDs did not match run metadata", metadataPath);
	}
	if (!Array.isArray(report.branches) || !report.branches.every(isRecord)) {
		fail("cloud report branches were not an array", metadataPath);
	}
	if (report.artifacts !== undefined) {
		assertBoundedArtifacts(report.artifacts, metadataPath);
	}
	if (report.usage !== undefined) {
		assertReportUsage(report.usage, metadataPath);
	}
	return {
		...report,
		agentId,
		runId,
		branches: report.branches,
		...(isRecord(report.usage) ? { usage: report.usage } : {}),
	};
}

/**
 * @param {string} artifactDir
 * @param {string} expectedAgentId
 * @param {string} expectedRunId
 * @returns {void}
 */
function assertLaneEvidence(artifactDir, expectedAgentId, expectedRunId) {
	const metadataIds = cloudAgentIdsFromMetadata(artifactDir);
	const lifecycle = cloudLifecycleRecords(artifactDir);
	if (!metadataIds.includes(expectedAgentId)) {
		fail("lane agent ID missing from metadata", expectedAgentId);
	}
	if (!lifecycle.some(({ data }) => data.agentId === expectedAgentId)) {
		fail("lane agent ID missing from canonical lifecycle JSONL/journal", expectedAgentId);
	}
	if (
		expectedRunId !== "" &&
		!lifecycle.some(({ data }) => data.agentId === expectedAgentId && data.runId === expectedRunId)
	) {
		fail("lane run ID missing from canonical lifecycle JSONL/journal", expectedRunId);
	}
}

/**
 * @template T
 * @param {() => T | Promise<T>} predicate
 * @param {number} timeoutMs
 * @param {string} errorMessage
 * @returns {Promise<NonNullable<T>>}
 */
async function waitFor(predicate, timeoutMs, errorMessage) {
	const started = Date.now();
	while (Date.now() - started < timeoutMs) {
		cloudSmokeShutdown.throwIfRequested();
		const value = await predicate();
		if (value !== undefined && value !== null && value !== false) {
			return value;
		}
		await new Promise((/** @type {(value: undefined) => void} */ resolveWait) => {
			setTimeout(() => {
				resolveWait(undefined);
			}, 250);
		});
	}
	throw new Error(errorMessage);
}

/**
 * @param {CloudSmokeRpc} rpc
 * @param {number} fromIndex
 * @param {number} timeoutMs
 * @returns {Promise<void>}
 */
async function waitForAgentSettled(rpc, fromIndex, timeoutMs) {
	await waitFor(
		() => {
			rpc.throwIfFailed();
			return rpc.events.slice(fromIndex).some((event) => event.type === "agent_settled");
		},
		timeoutMs,
		`timeout waiting for agent_settled. Stderr: ${rpc.stderr}`,
	);
}

/**
 * @param {CloudSmokeRpc} rpc
 * @returns {Promise<string>}
 */
async function readLastAssistantText(rpc) {
	const response = await rpc.send("get_last_assistant_text");
	if (!response.success) {
		fail("failed to read last assistant text", formatRpcError(response.error));
	}
	return isRecord(response.data) && typeof response.data.text === "string" ? response.data.text : "";
}

/**
 * @param {{
 *   rpc: CloudSmokeRpc;
 *   artifactDir: string;
 *   message: string;
 *   timeoutMs: number;
 *   expectedContextHandoff?: string;
 * }} input
 * @returns {Promise<{ text: string; agentId: string; runId: string; report: CloudSmokeRunReport | undefined }>}
 */
async function promptAndRead({ rpc, artifactDir, message, timeoutMs, expectedContextHandoff }) {
	const fromIndex = rpc.events.length;
	const response = await rpc.send("prompt", { message }, timeoutMs);
	if (!response.success) {
		fail("cloud prompt was rejected", formatRpcError(response.error));
	}
	await waitForAgentSettled(rpc, fromIndex, timeoutMs);
	const text = await readLastAssistantText(rpc);
	const latest = readLatestCloudSmokeMetadata(artifactDir);
	if (latest === undefined) {
		fail("cloud smoke metadata missing", artifactDir);
	}
	const report = assertCloudMetadata(latest.metadata, latest.metadataPath, {
		requireReport: expectedContextHandoff === undefined,
	});
	const providerMeta = isRecord(latest.metadata.providerMeta) ? latest.metadata.providerMeta : undefined;
	if (expectedContextHandoff !== undefined && providerMeta?.contextHandoff !== expectedContextHandoff) {
		fail(
			"cloud metadata recorded wrong context handoff",
			JSON.stringify({ expected: expectedContextHandoff, actual: providerMeta?.contextHandoff }),
		);
	}
	const { agentId, runId } = readRunIds(latest.metadata);
	assertLaneEvidence(artifactDir, agentId, runId);
	return { text, agentId, runId, report };
}

/**
 * @param {string} text
 * @returns {string}
 */
function lastNonEmptyLine(text) {
	return (
		text
			.split(/\r?\n/)
			.map((line) => line.trim())
			.findLast((line) => line !== "") ?? ""
	);
}

/**
 * @param {{ artifactRoot: string; contextHandoff: "fresh" | "bootstrap"; timeoutMs: number }} input
 * @returns {Promise<{
 *   contextHandoff: "fresh" | "bootstrap";
 *   marker: string;
 *   first: { text: string; agentId: string; runId: string; report: CloudSmokeRunReport | undefined };
 *   second: { text: string; agentId: string; runId: string; report: CloudSmokeRunReport | undefined };
 * }>}
 */
async function runContextScenario({ artifactRoot, contextHandoff, timeoutMs }) {
	const artifactDir = join(artifactRoot, `context-${contextHandoff}`);
	mkdirSync(artifactDir, { recursive: true });
	const marker = `CLOUD_CONTEXT_${contextHandoff}_${Date.now()}`;
	const rpc = await piRunner.startRpc({
		artifactDir,
		contextHandoff,
		sessionId: `cloud-context-${contextHandoff}-${Date.now()}`,
	});
	try {
		const first = await promptAndRead({
			rpc,
			artifactDir,
			message: `Remember exact marker ${marker}. Reply exactly FIRST_OK.`,
			timeoutMs,
			expectedContextHandoff: contextHandoff,
		});
		if (lastNonEmptyLine(first.text) !== "FIRST_OK") {
			fail(`cloud ${contextHandoff} setup turn did not return FIRST_OK`, first.text);
		}
		const second = await promptAndRead({
			rpc,
			artifactDir,
			message:
				"What exact CLOUD_CONTEXT marker did I ask you to remember earlier in this pi session? Reply exactly MARKER=<marker> if visible, otherwise NO_MARKER.",
			timeoutMs,
			expectedContextHandoff: contextHandoff,
		});
		return { contextHandoff, marker, first, second };
	} finally {
		await rpc.stop();
	}
}

/**
 * @param {{ artifactRoot: string; timeoutMs: number }} input
 * @returns {Promise<Awaited<ReturnType<typeof runContextScenario>>[]>}
 */
async function runContextMatrix({ artifactRoot, timeoutMs }) {
	const fresh = await runContextScenario({ artifactRoot, contextHandoff: "fresh", timeoutMs });
	if (fresh.second.text.includes(fresh.marker) || lastNonEmptyLine(fresh.second.text) !== "NO_MARKER") {
		fail("fresh cloud context leaked prior context", fresh.second.text);
	}
	const bootstrap = await runContextScenario({ artifactRoot, contextHandoff: "bootstrap", timeoutMs });
	if (lastNonEmptyLine(bootstrap.second.text) !== `MARKER=${bootstrap.marker}`) {
		fail("bootstrap cloud context omitted prior context", bootstrap.second.text);
	}
	return [fresh, bootstrap];
}

/**
 * @param {{ artifactRoot: string; repo: CloudSmokeOwnedRepository; timeoutMs: number; Agent: typeof CursorAgent }} input
 * @returns {Promise<Record<string, unknown>[]>}
 */
async function runBranchAndLifecycleLane({ artifactRoot, repo, timeoutMs, Agent }) {
	const artifactDir = join(artifactRoot, "lane-branch-lifecycle");
	const timestamp = Date.now();
	const marker = `BRANCH_PROOF_${timestamp}`;
	const branchName = `cursor/cloud-smoke-${timestamp}`;
	const sessionId = `cloud-branch-${timestamp}`;
	const envOptions = { repoUrl: repo.repoUrl, startingRef: "starting-ref" };
	const result = await runSuccessfulPrintLane({
		artifactDir,
		envOptions,
		message: `In this repository, create branch-proof.txt containing exactly ${marker} followed by a newline, commit it on a new branch named ${branchName}, push that branch, then reply exactly BRANCH_LANE_OK.`,
		marker: "BRANCH_LANE_OK",
		sessionId,
		timeoutMs,
	});
	for (const branch of result.report.branches) {
		if (normalizeCloudSmokeGitHubRepo(branch.repoUrl) !== repo.fullName.toLowerCase()) {
			fail("branch lane reported a different repository", typeof branch.repoUrl === "string" ? branch.repoUrl : "");
		}
		if (branch.prUrl !== undefined && branch.prUrl !== null && branch.prUrl !== "") {
			if (typeof branch.prUrl !== "string") {
				fail("branch lane reported a non-string PR URL", JSON.stringify(branch.prUrl));
			}
			try {
				validatePrUrl(repo, branch.prUrl, { cwd: root });
			} catch (error) {
				fail(getErrorMessage(error), getErrorDetails(error));
			}
		}
	}
	command("git", ["check-ref-format", "--branch", branchName], { label: "validate cloud branch name" });
	const remoteRef = "refs/remotes/origin/cloud-smoke-branch-proof";
	command("git", authenticatedGitArgs(["fetch", "origin", `+refs/heads/${branchName}:${remoteRef}`]), {
		cwd: repo.seedDir,
		label: "fetch cloud branch proof",
	});
	const startingCommit = command("git", ["rev-parse", "refs/remotes/origin/starting-ref"], { cwd: repo.seedDir });
	const branchCommit = command("git", ["rev-parse", remoteRef], { cwd: repo.seedDir });
	if (startingCommit === branchCommit) {
		fail("cloud working branch did not advance from startingRef");
	}
	command("git", ["merge-base", "--is-ancestor", startingCommit, branchCommit], {
		cwd: repo.seedDir,
		label: "verify cloud branch startingRef ancestry",
	});
	const remoteContent = command("git", ["show", `${remoteRef}:branch-proof.txt`], {
		cwd: repo.seedDir,
		label: "read cloud branch proof",
	});
	if (remoteContent !== marker) {
		fail("cloud branch proof content did not match marker", remoteContent);
	}

	const rpc = await piRunner.startRpc({ artifactDir, sessionId, envOptions });
	try {
		const commandResponse = await rpc.send(
			"prompt",
			{ message: `/cursor-cloud delete ${result.agentId} --yes` },
			timeoutMs,
		);
		if (!commandResponse.success) {
			fail("lifecycle delete command failed", formatRpcError(commandResponse.error));
		}
	} finally {
		await rpc.stop();
	}
	try {
		await assertAgentDeleted(Agent, result.agentId);
	} catch (error) {
		fail(getErrorMessage(error), getErrorDetails(error));
	}
	if (
		!cloudLifecycleRecords(artifactDir).some(({ data }) => data.agentId === result.agentId && data.action === "delete")
	) {
		fail("lifecycle delete result missing from canonical journal/JSONL", result.agentId);
	}
	return [
		{
			name: "explicit-https-repo-starting-ref-branch-pr-reporting",
			status: "passed",
			agentId: result.agentId,
			runId: result.runId,
			branchReportObserved: result.report.branches.some(
				(branch) => typeof branch.branch === "string" && branch.branch !== "",
			),
			startingRefAncestryVerified: true,
			remoteContentVerified: true,
			prUrlReturned: result.report.branches.some((branch) => typeof branch.prUrl === "string" && branch.prUrl !== ""),
			report: result.report,
		},
		{
			name: "lifecycle-delete",
			status: "passed",
			agentId: result.agentId,
			runId: result.runId,
			lifecycleDeleteVerified: true,
		},
	];
}

/**
 * @param {{ artifactRoot: string; repo: CloudSmokeOwnedRepository; timeoutMs: number }} input
 * @returns {Promise<Record<string, unknown>>}
 */
async function runDirectPushLane({ artifactRoot, repo, timeoutMs }) {
	const artifactDir = join(artifactRoot, "lane-direct-push");
	const timestamp = Date.now();
	const marker = `DIRECT_PUSH_PROOF_${timestamp}`;
	const before = command("git", authenticatedGitArgs(["ls-remote", repo.repoUrl, "refs/heads/direct-push"]), {
		label: "read direct-push branch before lane",
	}).split(/\s+/)[0];
	const result = await runSuccessfulPrintLane({
		artifactDir,
		envOptions: { repoUrl: repo.repoUrl, startingRef: "direct-push", directPush: true },
		message: `Create direct-push-proof.txt containing exactly ${marker} followed by a newline, commit and push it to the current direct-push branch, then reply exactly DIRECT_PUSH_LANE_OK.`,
		marker: "DIRECT_PUSH_LANE_OK",
		sessionId: `cloud-direct-push-${timestamp}`,
		timeoutMs,
	});
	command("git", authenticatedGitArgs(["fetch", "origin", "+refs/heads/direct-push:refs/remotes/origin/direct-push"]), {
		cwd: repo.seedDir,
		label: "fetch direct-push proof",
	});
	const after = command("git", ["rev-parse", "refs/remotes/origin/direct-push"], { cwd: repo.seedDir });
	if (before === undefined || before === "" || before === after) {
		fail("direct-push remote branch content did not change");
	}
	const content = command("git", ["show", "refs/remotes/origin/direct-push:direct-push-proof.txt"], {
		cwd: repo.seedDir,
		label: "read direct-push proof",
	});
	if (content !== marker) {
		fail("direct-push remote content did not match marker", content);
	}
	return {
		name: "direct-push-opt-in",
		status: "passed",
		agentId: result.agentId,
		runId: result.runId,
		remoteContentChanged: true,
		report: result.report,
	};
}

/**
 * @param {{ artifactDir: string; rpc: CloudSmokeRpc; timeoutMs: number; Agent: typeof CursorAgent }} input
 * @returns {Promise<{ agentId: string; runId: string; runIdSource: "metadata" | "agent-list-runs" }>}
 */
async function captureCancelRunIdentity({ artifactDir, rpc, timeoutMs, Agent }) {
	let nextRunProbeAt = 0;
	return waitFor(
		async () => {
			rpc.throwIfFailed();
			const latest = readLatestCloudSmokeMetadata(artifactDir);
			const { agentId, runId } = latest !== undefined ? readRunIds(latest.metadata) : { agentId: "", runId: "" };
			if (!CLOUD_AGENT_ID_PATTERN.test(agentId)) {
				return;
			}
			if (CLOUD_RUN_ID_PATTERN.test(runId)) {
				return { agentId, runId, runIdSource: /** @type {const} */ ("metadata") };
			}
			if (Date.now() < nextRunProbeAt) {
				return;
			}
			nextRunProbeAt = Date.now() + 2_000;
			try {
				const apiKey = process.env.CURSOR_API_KEY;
				const page = await Agent.listRuns(agentId, {
					runtime: "cloud",
					...(apiKey !== undefined ? { apiKey } : {}),
					limit: 10,
				});
				const run = page.items.find((item) => CLOUD_RUN_ID_PATTERN.test(item.id));
				return run !== undefined
					? { agentId, runId: run.id, runIdSource: /** @type {const} */ ("agent-list-runs") }
					: undefined;
			} catch {
				return;
			}
		},
		timeoutMs,
		"cancel lane did not capture exact agent and run IDs before abort",
	);
}

/**
 * @param {{ artifactRoot: string; repo: CloudSmokeOwnedRepository; timeoutMs: number; Agent: typeof CursorAgent }} input
 * @returns {Promise<Record<string, unknown>>}
 */
async function runCancelLane({ artifactRoot, repo, timeoutMs, Agent }) {
	const artifactDir = join(artifactRoot, "lane-cancel");
	const rpc = await piRunner.startRpc({
		artifactDir,
		sessionId: `cloud-cancel-${Date.now()}`,
		envOptions: { repoUrl: repo.repoUrl, startingRef: "starting-ref" },
	});
	const eventStart = rpc.events.length;
	try {
		const response = await rpc.send(
			"prompt",
			{ message: "Run the shell command `sleep 300`, wait for it, then reply CANCEL_LANE_UNEXPECTED_COMPLETION." },
			timeoutMs,
		);
		if (!response.success) {
			fail("cancel lane prompt was rejected", formatRpcError(response.error));
		}
		const { agentId, runId, runIdSource } = await captureCancelRunIdentity({ artifactDir, rpc, timeoutMs, Agent });
		const abortResponse = await rpc.send("abort", {}, 120000);
		if (!abortResponse.success) {
			fail("cancel lane abort request failed", formatRpcError(abortResponse.error));
		}
		await waitForAgentSettled(rpc, eventStart, timeoutMs);
		await waitFor(
			() => {
				rpc.throwIfFailed();
				try {
					assertLaneEvidence(artifactDir, agentId, runId);
					return true;
				} catch {
					return false;
				}
			},
			timeoutMs,
			"cancel lane did not retain exact agent/run lifecycle evidence after abort",
		);
		const terminal = await waitFor(
			async () => {
				rpc.throwIfFailed();
				const apiKey = process.env.CURSOR_API_KEY;
				const run = await Agent.getRun(runId, {
					runtime: "cloud",
					agentId,
					...(apiKey !== undefined ? { apiKey } : {}),
				});
				if (run.status === "cancelled") {
					return run;
				}
				if (run.status === "finished" || run.status === "error") {
					fail(`cancel lane reached wrong terminal state ${run.status}`);
				}
				return;
			},
			timeoutMs,
			"cancel lane SDK status did not reach cancelled",
		);
		return {
			name: "cancel",
			status: "passed",
			agentId,
			runId,
			runIdSource,
			terminalStatus: terminal.status,
			idsCapturedBeforeAbort: true,
		};
	} finally {
		await rpc.stop();
	}
}

/**
 * @param {{ artifactRoot: string; repo: CloudSmokeOwnedRepository; timeoutMs: number }} input
 * @returns {Promise<Record<string, unknown>>}
 */
async function runMissingBranchLane({ artifactRoot, repo, timeoutMs }) {
	const artifactDir = join(artifactRoot, "lane-missing-branch");
	const timestamp = Date.now();
	const missingRef = `missing-${timestamp}`;
	const run = await piRunner.runPi({
		artifactDir,
		envOptions: { repoUrl: repo.repoUrl, startingRef: missingRef },
		message: "Reply MISSING_BRANCH_UNEXPECTED_SUCCESS.",
		sessionId: `cloud-missing-${timestamp}`,
		timeoutMs,
	});
	const failureOutput = `${run.stdout}\n${run.stderr}`;
	if (
		run.code === 0 ||
		run.stdout.includes("MISSING_BRANCH_UNEXPECTED_SUCCESS") ||
		!/(branch|ref).*(missing|not found|exist|invalid)|(missing|not found|exist|invalid).*(branch|ref)/i.test(
			failureOutput,
		)
	) {
		fail("missing branch did not fail closed with branch/ref evidence", failureOutput);
	}
	/** @type {Set<string>} */
	const agentIds = new Set();
	for (const { metadataPath, metadata } of readCloudSmokeMetadata(artifactDir)) {
		const { agentId: runAgentId, runId } = readRunIds(metadata);
		const providerMeta = isRecord(metadata.providerMeta) ? metadata.providerMeta : undefined;
		let agentId = runAgentId;
		if (agentId === "" && typeof providerMeta?.cloudAgentId === "string") {
			agentId = providerMeta.cloudAgentId;
		}
		if (agentId !== "") {
			if (!CLOUD_AGENT_ID_PATTERN.test(agentId)) {
				fail("missing-branch path recorded malformed agent ID", metadataPath);
			}
			agentIds.add(agentId);
			assertLaneEvidence(artifactDir, agentId, runId);
		}
	}
	return {
		name: "missing-branch-failure",
		status: "passed",
		expectedFailureObserved: true,
		agentIds: [...agentIds].sort(compareStrings),
	};
}

/**
 * @param {readonly unknown[]} lanes
 * @returns {Record<string, unknown>}
 */
function accountConditionalLane(lanes) {
	/** @type {Record<string, unknown>[]} */
	const reports = [];
	for (const lane of lanes) {
		if (isRecord(lane) && isRecord(lane.report)) {
			reports.push(lane.report);
		}
	}
	return {
		name: "passive-artifacts-and-raw-usage",
		status: "passed",
		artifactsObserved: reports.some((report) => Array.isArray(report.artifacts) && report.artifacts.length > 0),
		rawUsageObserved: reports.some((report) => isRecord(report.usage) && Object.keys(report.usage).length > 0),
		observationsValidated: true,
	};
}

/**
 * @param {unknown} summary
 * @returns {string}
 */
function stageEvidenceSummary(summary) {
	const text = assertCloudSmokeEvidenceSafe(validateCloudSmokeMatrixEvidence(summary));
	mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
	const temporary = `${EVIDENCE_PATH}.tmp-${process.pid}`;
	writeFileSync(temporary, text, { mode: 0o644 });
	return temporary;
}

/**
 * @param {string} temporary
 * @returns {void}
 */
function commitEvidenceSummary(temporary) {
	try {
		renameSync(temporary, EVIDENCE_PATH);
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
		if (typeof lane.agentId === "string" && CLOUD_AGENT_ID_PATTERN.test(lane.agentId)) {
			allAgentIds.add(lane.agentId);
		}
		for (const turn of [lane.first, lane.second]) {
			if (isRecord(turn) && typeof turn.agentId === "string" && CLOUD_AGENT_ID_PATTERN.test(turn.agentId)) {
				allAgentIds.add(turn.agentId);
			}
		}
	}
	return allAgentIds;
}

/**
 * @returns {Promise<void>}
 */
async function main() {
	if (process.env.CURSOR_API_KEY === undefined || process.env.CURSOR_API_KEY === "") {
		fail("CURSOR_API_KEY is required for cloud smoke and verified cleanup");
	}
	const configuredTimeout = process.env.CURSOR_CLOUD_SMOKE_TIMEOUT_MS;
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
					state.lanes = await runContextMatrix({ artifactRoot, timeoutMs });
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
				state.lanes.push(await runCancelLane({ artifactRoot, repo, timeoutMs, Agent }));
				state.lanes.push(...(await runBranchAndLifecycleLane({ artifactRoot, repo, timeoutMs, Agent })));
				state.lanes.push(await runDirectPushLane({ artifactRoot, repo, timeoutMs }));
				state.lanes.push(await runMissingBranchLane({ artifactRoot, repo, timeoutMs }));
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
	if (process.env.CURSOR_CLOUD_SMOKE_KEEP_ARTIFACTS !== "1" && failure === undefined) {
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
