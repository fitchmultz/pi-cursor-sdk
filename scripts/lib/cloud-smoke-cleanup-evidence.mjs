import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { CLOUD_AGENT_ID_PATTERN } from "../../shared/cursor-cloud-lifecycle-constants.mjs";
import { scrubSensitiveText } from "../../shared/cursor-sensitive-text.mjs";

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CLOUD_RUN_ID_PATTERN = /^run-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PACKAGE_SOURCE_SHA256_PATTERN = /^[a-f0-9]{64}$/;

const LANE_NAMES = Object.freeze([
	"cancel",
	"explicit-https-repo-starting-ref-branch-pr-reporting",
	"lifecycle-delete",
	"direct-push-opt-in",
	"missing-branch-failure",
	"passive-artifacts-and-raw-usage",
]);

/**
 * @typedef {import("./cloud-smoke-github.mjs").CloudSmokeOwnedRepository} CloudSmokeOwnedRepository
 * @typedef {import("./cloud-smoke-github.mjs").CloudSmokeSpawnSync} CloudSmokeSpawnSync
 */

/**
 * @typedef {"cancel"
 *   | "explicit-https-repo-starting-ref-branch-pr-reporting"
 *   | "lifecycle-delete"
 *   | "direct-push-opt-in"
 *   | "missing-branch-failure"
 *   | "passive-artifacts-and-raw-usage"} CloudSmokeLaneName
 */

/**
 * @typedef {{ branch: string | null, prUrl: string | null }} CloudSmokeEvidenceBranch
 */

/**
 * @typedef {{
 *   name: "cancel",
 *   status: "passed",
 *   agentId: string,
 *   runId: string,
 *   runIdSource: "metadata" | "agent-list-runs",
 *   terminalStatus: "cancelled",
 *   idsCapturedBeforeAbort: true,
 * }} CloudSmokeCancelLaneEvidence
 */

/**
 * @typedef {{
 *   name: "explicit-https-repo-starting-ref-branch-pr-reporting",
 *   status: "passed",
 *   agentId: string,
 *   runId: string,
 *   branchReportObserved: boolean,
 *   startingRefAncestryVerified: true,
 *   remoteContentVerified: true,
 *   prUrlReturned: boolean,
 *   branches: CloudSmokeEvidenceBranch[],
 *   artifactsObserved: boolean,
 *   rawUsageObserved: boolean,
 * }} CloudSmokeBranchLaneEvidence
 */

/**
 * @typedef {{
 *   name: "lifecycle-delete",
 *   status: "passed",
 *   agentId: string,
 *   runId: string,
 *   lifecycleDeleteVerified: true,
 * }} CloudSmokeLifecycleDeleteLaneEvidence
 */

/**
 * @typedef {{
 *   name: "direct-push-opt-in",
 *   status: "passed",
 *   agentId: string,
 *   runId: string,
 *   remoteContentChanged: true,
 *   branches: CloudSmokeEvidenceBranch[],
 *   artifactsObserved: boolean,
 *   rawUsageObserved: boolean,
 * }} CloudSmokeDirectPushLaneEvidence
 */

/**
 * @typedef {{
 *   name: "missing-branch-failure",
 *   status: "passed",
 *   expectedFailureObserved: true,
 *   agentIds: string[],
 * }} CloudSmokeMissingBranchLaneEvidence
 */

/**
 * @typedef {{
 *   name: "passive-artifacts-and-raw-usage",
 *   status: "passed",
 *   artifactsObserved: boolean,
 *   rawUsageObserved: boolean,
 *   observationsValidated: true,
 * }} CloudSmokePassiveArtifactsLaneEvidence
 */

/**
 * @typedef {CloudSmokeCancelLaneEvidence
 *   | CloudSmokeBranchLaneEvidence
 *   | CloudSmokeLifecycleDeleteLaneEvidence
 *   | CloudSmokeDirectPushLaneEvidence
 *   | CloudSmokeMissingBranchLaneEvidence
 *   | CloudSmokePassiveArtifactsLaneEvidence} CloudSmokeLaneEvidence
 */

/**
 * @typedef {{ agentId: string, alreadyDeleted: true, archiveRequired: false, deleted: true, listExcluded: true }
 *   | { agentId: string, archived: true, deleted: true, listExcluded: true }} CloudSmokeCleanupEvidence
 */

/**
 * @typedef {{ name: string, deleted: true, httpStatus: 404 }} CloudSmokeThrowawayRepositoryEvidence
 */

/**
 * @typedef {{
 *   extensionVersion: string,
 *   cursorSdkVersion: string,
 *   gitRevision: string,
 *   packageSourceSha256: string,
 * }} CloudSmokeEvidenceProvenance
 */

/**
 * @typedef {{
 *   schemaVersion: 1,
 *   timestamp: string,
 *   model: string,
 *   provenance: CloudSmokeEvidenceProvenance,
 *   lanes: CloudSmokeLaneEvidence[],
 *   cleanup: CloudSmokeCleanupEvidence[],
 *   throwawayRepository: CloudSmokeThrowawayRepositoryEvidence,
 * }} CloudSmokeMatrixEvidence
 */

/**
 * @typedef {{
 *   lanes: unknown[],
 *   repository?: CloudSmokeOwnedRepository | undefined,
 * }} CloudSmokeReleaseGateState
 */

/**
 * @typedef {{
 *   list: (options: Record<string, unknown>) => Promise<{ items: Array<{ agentId: string }>, nextCursor?: string | undefined }>,
 * }} CloudAgentListClient
 */

/**
 * @typedef {CloudAgentListClient & {
 *   get: (agentId: string, options: Record<string, unknown>) => Promise<unknown>,
 * }} CloudAgentGetClient
 */

/**
 * @typedef {CloudAgentListClient & {
 *   get: (agentId: string, options: Record<string, unknown>) => Promise<{ archived?: boolean | undefined }>,
 *   archive: (agentId: string, options: Record<string, unknown>) => Promise<unknown>,
 *   delete: (agentId: string, options: Record<string, unknown>) => Promise<unknown>,
 * }} CloudAgentCleanupClient
 */

/**
 * @typedef {{
 *   throwIfInterrupted?: (() => void) | undefined,
 *   run: (state: CloudSmokeReleaseGateState) => void | Promise<void>,
 *   harvestAgentIds: (state: CloudSmokeReleaseGateState) => Iterable<string> | Promise<Iterable<string>>,
 *   cleanupAgent: (agentId: string) => CloudSmokeCleanupEvidence | Promise<CloudSmokeCleanupEvidence>,
 *   cleanupRepository?: ((
 *     repository: CloudSmokeOwnedRepository,
 *   ) => { deleted?: unknown, httpStatus?: unknown } | Promise<{ deleted?: unknown, httpStatus?: unknown }>) | undefined,
 *   writeEvidence: (input: {
 *     lanes: unknown[],
 *     cleanup: CloudSmokeCleanupEvidence[],
 *     throwawayRepository?: CloudSmokeThrowawayRepositoryEvidence | undefined,
 *   }) => void | Promise<void>,
 *   onAgentCleanupError?: ((error: unknown, agentId: string) => void) | undefined,
 *   onRepositoryCleanupError?: ((error: unknown, repository: CloudSmokeOwnedRepository) => void) | undefined,
 * }} CloudSmokeReleaseGateCallbacks
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} error
 * @param {string} fallbackMessage
 * @returns {Error}
 */
function toError(error, fallbackMessage) {
	return error instanceof Error ? error : new Error(fallbackMessage, { cause: error });
}

/**
 * @param {string} message
 * @param {string} [details]
 * @returns {never}
 */
function fail(message, details = "") {
	const error = Object.assign(new Error(message), { details, isCloudSmokeFailure: true });
	throw error;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {Record<string, unknown>}
 */
function requireObject(value, label) {
	if (!isRecord(value)) {
		fail(`cloud smoke evidence ${label} must be an object`);
	}
	return value;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string}
 */
function requireString(value, label) {
	if (typeof value !== "string" || value.length === 0) {
		fail(`cloud smoke evidence ${label} must be a non-empty string`);
	}
	return value;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {boolean}
 */
function requireBoolean(value, label) {
	if (typeof value !== "boolean") {
		fail(`cloud smoke evidence ${label} must be a boolean`);
	}
	return value;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {true}
 */
function requireTrue(value, label) {
	if (value !== true) {
		fail(`cloud smoke evidence ${label} must be true`);
	}
	return true;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {"passed"}
 */
function requireStatus(value, label) {
	if (value !== "passed") {
		fail(`cloud smoke evidence ${label} must be "passed"`);
	}
	return value;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string}
 */
function requireAgentId(value, label) {
	const agentId = requireString(value, label);
	if (!CLOUD_AGENT_ID_PATTERN.test(agentId)) {
		fail(`cloud smoke evidence ${label} must be an exact cloud agent id`);
	}
	return agentId;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string}
 */
function requireRunId(value, label) {
	const runId = requireString(value, label);
	if (!CLOUD_RUN_ID_PATTERN.test(runId)) {
		fail(`cloud smoke evidence ${label} must be an exact cloud run id`);
	}
	return runId;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string[]}
 */
function requireAgentIds(value, label) {
	if (!Array.isArray(value) || value.length > 5) {
		fail(`cloud smoke evidence ${label} must be an array of at most 5 agent IDs`);
	}
	const agentIds = value.map((agentId, index) => requireAgentId(agentId, `${label}[${index}]`));
	if (new Set(agentIds).size !== agentIds.length) {
		fail(`cloud smoke evidence ${label} must contain unique agent IDs`);
	}
	return agentIds;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string}
 */
function requireIsoTimestamp(value, label) {
	const timestamp = requireString(value, label);
	if (Number.isNaN(Date.parse(timestamp)) || new Date(timestamp).toISOString() !== timestamp) {
		fail(`cloud smoke evidence ${label} must be a canonical ISO timestamp`);
	}
	return timestamp;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string}
 */
function requirePackageSourceSha256(value, label) {
	const hash = requireString(value, label);
	if (!PACKAGE_SOURCE_SHA256_PATTERN.test(hash)) {
		fail(`cloud smoke evidence ${label} must be a sha256 hex digest`);
	}
	return hash;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeRelativePath(value) {
	const raw = String(value);
	const normalized = raw
		.replaceAll("\\", "/")
		.replace(/^\.\/+/, "")
		.replace(/\/+$/, "");
	if (
		normalized.length === 0 ||
		normalized.startsWith("/") ||
		normalized.split("/").some((part) => part === ".." || part === "")
	) {
		fail(`published package path is unsafe: ${raw}`);
	}
	return normalized;
}

/**
 * @param {unknown} report
 * @returns {CloudSmokeEvidenceBranch[]}
 */
function projectBranches(report) {
	if (report === null || report === undefined) {
		return [];
	}
	const record = requireObject(report, "report");
	if (!Array.isArray(record.branches) || record.branches.length > 5) {
		fail("cloud smoke evidence report.branches must be an array of at most 5 entries when present");
	}
	return record.branches.map((branch, index) => {
		const branchRecord = requireObject(branch, `report.branches[${index}]`);
		const branchName =
			branchRecord.branch === null || branchRecord.branch === undefined
				? null
				: requireString(branchRecord.branch, `report.branches[${index}].branch`);
		const prUrl =
			branchRecord.prUrl === null || branchRecord.prUrl === undefined
				? null
				: requireString(branchRecord.prUrl, `report.branches[${index}].prUrl`);
		if (branchName !== null && branchName.length > 240) {
			fail(`cloud smoke evidence report.branches[${index}].branch is too long`);
		}
		if (prUrl !== null && (prUrl.length > 500 || !prUrl.startsWith("https://github.com/"))) {
			fail(`cloud smoke evidence report.branches[${index}].prUrl must be a bounded GitHub URL`);
		}
		return { branch: branchName, prUrl };
	});
}

/**
 * @param {unknown} report
 * @returns {boolean}
 */
function artifactsObservedFromReport(report) {
	return isRecord(report) && Array.isArray(report.artifacts) && report.artifacts.length > 0;
}

/**
 * @param {unknown} report
 * @returns {boolean}
 */
function rawUsageObservedFromReport(report) {
	return isRecord(report) && isRecord(report.usage) && Object.keys(report.usage).length > 0;
}

/**
 * @param {unknown} lane
 * @param {number} index
 * @returns {CloudSmokeLaneEvidence}
 */
function projectRawLane(lane, index) {
	const input = requireObject(lane, `lanes[${index}]`);
	const name = requireString(input.name, `lanes[${index}].name`);
	if (!LANE_NAMES.includes(name)) {
		fail(`cloud smoke evidence unknown lane: ${name}`);
	}
	const status = requireStatus(input.status, `lanes[${index}].status`);
	switch (name) {
		case "cancel":
			if (input.terminalStatus !== "cancelled") {
				fail(`cloud smoke evidence lanes[${index}].terminalStatus must be "cancelled"`);
			}
			if (input.runIdSource !== "metadata" && input.runIdSource !== "agent-list-runs") {
				fail(`cloud smoke evidence lanes[${index}].runIdSource must be metadata or agent-list-runs`);
			}
			return {
				name,
				status,
				agentId: requireAgentId(input.agentId, `lanes[${index}].agentId`),
				runId: requireRunId(input.runId, `lanes[${index}].runId`),
				runIdSource: input.runIdSource,
				terminalStatus: "cancelled",
				idsCapturedBeforeAbort: requireTrue(input.idsCapturedBeforeAbort, `lanes[${index}].idsCapturedBeforeAbort`),
			};
		case "explicit-https-repo-starting-ref-branch-pr-reporting":
			return {
				name,
				status,
				agentId: requireAgentId(input.agentId, `lanes[${index}].agentId`),
				runId: requireRunId(input.runId, `lanes[${index}].runId`),
				branchReportObserved: requireBoolean(input.branchReportObserved, `lanes[${index}].branchReportObserved`),
				startingRefAncestryVerified: requireTrue(
					input.startingRefAncestryVerified,
					`lanes[${index}].startingRefAncestryVerified`,
				),
				remoteContentVerified: requireTrue(input.remoteContentVerified, `lanes[${index}].remoteContentVerified`),
				prUrlReturned: requireBoolean(input.prUrlReturned, `lanes[${index}].prUrlReturned`),
				branches: projectBranches(input.report),
				artifactsObserved: artifactsObservedFromReport(input.report),
				rawUsageObserved: rawUsageObservedFromReport(input.report),
			};
		case "lifecycle-delete":
			return {
				name,
				status,
				agentId: requireAgentId(input.agentId, `lanes[${index}].agentId`),
				runId: requireRunId(input.runId, `lanes[${index}].runId`),
				lifecycleDeleteVerified: requireTrue(input.lifecycleDeleteVerified, `lanes[${index}].lifecycleDeleteVerified`),
			};
		case "direct-push-opt-in":
			return {
				name,
				status,
				agentId: requireAgentId(input.agentId, `lanes[${index}].agentId`),
				runId: requireRunId(input.runId, `lanes[${index}].runId`),
				remoteContentChanged: requireTrue(input.remoteContentChanged, `lanes[${index}].remoteContentChanged`),
				branches: projectBranches(input.report),
				artifactsObserved: artifactsObservedFromReport(input.report),
				rawUsageObserved: rawUsageObservedFromReport(input.report),
			};
		case "missing-branch-failure":
			return {
				name,
				status,
				expectedFailureObserved: requireTrue(input.expectedFailureObserved, `lanes[${index}].expectedFailureObserved`),
				agentIds: requireAgentIds(input.agentIds, `lanes[${index}].agentIds`),
			};
		case "passive-artifacts-and-raw-usage":
			return {
				name,
				status,
				artifactsObserved: requireBoolean(input.artifactsObserved, `lanes[${index}].artifactsObserved`),
				rawUsageObserved: requireBoolean(input.rawUsageObserved, `lanes[${index}].rawUsageObserved`),
				observationsValidated: requireTrue(input.observationsValidated, `lanes[${index}].observationsValidated`),
			};
		default:
			fail(`cloud smoke evidence unknown lane: ${name}`);
	}
}

/**
 * @param {unknown} entry
 * @param {number} index
 * @returns {CloudSmokeCleanupEvidence}
 */
function projectCleanupEntry(entry, index) {
	const input = requireObject(entry, `cleanup[${index}]`);
	const agentId = requireAgentId(input.agentId, `cleanup[${index}].agentId`);
	if (input.alreadyDeleted === true) {
		if (input.archiveRequired !== false || input.deleted !== true || input.listExcluded !== true) {
			fail(`cloud smoke evidence cleanup[${index}] already-deleted proof is malformed`);
		}
		return {
			agentId,
			alreadyDeleted: true,
			archiveRequired: false,
			deleted: true,
			listExcluded: true,
		};
	}
	if (input.archived !== true || input.deleted !== true || input.listExcluded !== true) {
		fail(`cloud smoke evidence cleanup[${index}] archive-delete proof is malformed`);
	}
	return {
		agentId,
		archived: true,
		deleted: true,
		listExcluded: true,
	};
}

/**
 * @param {unknown} value
 * @returns {CloudSmokeThrowawayRepositoryEvidence}
 */
function projectThrowawayRepository(value) {
	const input = requireObject(value, "throwawayRepository");
	if (input.deleted !== true || input.httpStatus !== 404) {
		fail("cloud smoke evidence throwawayRepository must prove deleted:true with httpStatus 404");
	}
	const name = requireString(input.name, "throwawayRepository.name");
	if (!/^[^/]+\/pi-cursor-cloud-smoke-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(name)) {
		fail("cloud smoke evidence throwawayRepository.name must match the owned smoke repository shape");
	}
	return { name, deleted: true, httpStatus: 404 };
}

/**
 * @param {unknown} value
 * @returns {CloudSmokeEvidenceProvenance}
 */
function projectProvenance(value) {
	const input = requireObject(value, "provenance");
	const extensionVersion = requireString(input.extensionVersion, "provenance.extensionVersion");
	const cursorSdkVersion = requireString(input.cursorSdkVersion, "provenance.cursorSdkVersion");
	const gitRevision = requireString(input.gitRevision, "provenance.gitRevision");
	if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(extensionVersion)) {
		fail("cloud smoke evidence provenance.extensionVersion must be a version");
	}
	if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(cursorSdkVersion)) {
		fail("cloud smoke evidence provenance.cursorSdkVersion must be a version");
	}
	if (!/^[a-f0-9]{40}$/.test(gitRevision)) {
		fail("cloud smoke evidence provenance.gitRevision must be a full git revision");
	}
	return {
		extensionVersion,
		cursorSdkVersion,
		gitRevision,
		packageSourceSha256: requirePackageSourceSha256(input.packageSourceSha256, "provenance.packageSourceSha256"),
	};
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function scalarFieldText(value) {
	if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
		return String(value);
	}
	return "";
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
export function isAgentNotFound(error) {
	if (isRecord(error)) {
		const name = scalarFieldText(error.name);
		const code = scalarFieldText(error.code);
		const status = scalarFieldText(error.status ?? error.statusCode);
		let message = scalarFieldText(error.message);
		if (message.length === 0 && error instanceof Error) {
			message = error.message;
		}
		return /AgentNotFound|agent_not_found|\b404\b/i.test(`${name} ${code} ${status} ${message}`);
	}
	return /AgentNotFound|agent_not_found|\b404\b/i.test(scalarFieldText(error));
}

/**
 * @param {CloudAgentListClient} Agent
 * @param {{ apiKey?: string | undefined }} [options]
 * @returns {Promise<Set<string>>}
 */
export async function listCloudAgentIds(Agent, options = {}) {
	const apiKey = options.apiKey ?? process.env.CURSOR_API_KEY;
	/** @type {Set<string>} */
	const ids = new Set();
	/** @type {Set<string>} */
	const seenCursors = new Set();
	/** @type {string | undefined} */
	let cursor;
	do {
		if (cursor !== undefined && cursor.length > 0 && seenCursors.has(cursor)) {
			fail("Agent.list returned a repeated pagination cursor during cleanup verification");
		}
		if (cursor !== undefined && cursor.length > 0) {
			seenCursors.add(cursor);
		}
		const page = await Agent.list({
			runtime: "cloud",
			includeArchived: true,
			apiKey,
			limit: 100,
			...(cursor !== undefined && cursor.length > 0 ? { cursor } : {}),
		});
		for (const item of page.items) {
			if (CLOUD_AGENT_ID_PATTERN.test(item.agentId)) {
				ids.add(item.agentId);
			}
		}
		cursor = page.nextCursor;
	} while (cursor !== undefined && cursor.length > 0);
	return ids;
}

/**
 * @param {CloudAgentListClient} Agent
 * @param {string} agentId
 * @param {{ apiKey?: string | undefined }} [options]
 * @returns {Promise<void>}
 */
export async function assertAgentListExcludes(Agent, agentId, options = {}) {
	if ((await listCloudAgentIds(Agent, options)).has(agentId)) {
		fail(`deleted cloud agent ${agentId} remained in Agent.list`);
	}
}

/**
 * @param {CloudAgentGetClient} Agent
 * @param {string} agentId
 * @param {{ apiKey?: string | undefined }} [options]
 * @returns {Promise<void>}
 */
export async function assertAgentDeleted(Agent, agentId, options = {}) {
	const apiKey = options.apiKey ?? process.env.CURSOR_API_KEY;
	try {
		await Agent.get(agentId, { apiKey });
		fail(`Agent.get still returned deleted cloud agent ${agentId}`);
	} catch (error) {
		const isCloudSmokeFailure =
			typeof error === "object" &&
			error !== null &&
			"isCloudSmokeFailure" in error &&
			error.isCloudSmokeFailure === true;
		if (isCloudSmokeFailure || !isAgentNotFound(error)) {
			throw error;
		}
	}
	await assertAgentListExcludes(Agent, agentId, options);
}

/**
 * @param {CloudAgentCleanupClient} Agent
 * @param {string} agentId
 * @param {{ apiKey?: string | undefined }} [options]
 * @returns {Promise<CloudSmokeCleanupEvidence>}
 */
export async function cleanupCloudAgent(Agent, agentId, options = {}) {
	const apiKey = options.apiKey ?? process.env.CURSOR_API_KEY;
	/** @type {{ archived?: boolean | undefined }} */
	let existing;
	try {
		existing = await Agent.get(agentId, { apiKey });
	} catch (error) {
		if (!isAgentNotFound(error)) {
			throw error;
		}
		await assertAgentListExcludes(Agent, agentId, options);
		return { agentId, alreadyDeleted: true, archiveRequired: false, deleted: true, listExcluded: true };
	}
	if (existing.archived !== true) {
		await Agent.archive(agentId, { apiKey });
	}
	const archived = await Agent.get(agentId, { apiKey });
	if (archived.archived !== true) {
		fail(`cloud agent ${agentId} did not report archived:true`);
	}
	await Agent.delete(agentId, { apiKey });
	await assertAgentDeleted(Agent, agentId, options);
	return { agentId, archived: true, deleted: true, listExcluded: true };
}

/**
 * @param {unknown} summary
 * @param {string} [apiKey]
 * @returns {string}
 */
export function assertCloudSmokeEvidenceSafe(summary, apiKey = process.env.CURSOR_API_KEY) {
	const text = `${JSON.stringify(summary, null, 2)}\n`;
	if (scrubSensitiveText(text, apiKey) !== text) {
		throw new Error("cloud smoke evidence failed canonical secret scan");
	}
	if (/\b(?:authorization|cookie|api[_-]?key|prompt|rawOutput|stderr|stdout)\b/i.test(text)) {
		throw new Error("cloud smoke evidence contains a forbidden raw/credential field");
	}
	return text;
}

/**
 * @param {unknown} lane
 * @param {number} index
 * @returns {CloudSmokeLaneEvidence}
 */
function validatePersistedLane(lane, index) {
	const input = requireObject(lane, `lanes[${index}]`);
	if (input.name === "explicit-https-repo-starting-ref-branch-pr-reporting") {
		return projectRawLane(
			{
				name: input.name,
				status: input.status,
				agentId: input.agentId,
				runId: input.runId,
				branchReportObserved: input.branchReportObserved,
				startingRefAncestryVerified: input.startingRefAncestryVerified,
				remoteContentVerified: input.remoteContentVerified,
				prUrlReturned: input.prUrlReturned,
				report: {
					branches: input.branches,
					artifacts: requireBoolean(input.artifactsObserved, `lanes[${index}].artifactsObserved`) ? [{}] : [],
					usage: requireBoolean(input.rawUsageObserved, `lanes[${index}].rawUsageObserved`) ? { observed: true } : {},
				},
			},
			index,
		);
	}
	if (input.name === "direct-push-opt-in") {
		return projectRawLane(
			{
				name: input.name,
				status: input.status,
				agentId: input.agentId,
				runId: input.runId,
				remoteContentChanged: input.remoteContentChanged,
				report: {
					branches: input.branches,
					artifacts: requireBoolean(input.artifactsObserved, `lanes[${index}].artifactsObserved`) ? [{}] : [],
					usage: requireBoolean(input.rawUsageObserved, `lanes[${index}].rawUsageObserved`) ? { observed: true } : {},
				},
			},
			index,
		);
	}
	return projectRawLane(input, index);
}

/**
 * @param {CloudSmokeLaneEvidence} lane
 * @returns {readonly string[]}
 */
function laneAgentIds(lane) {
	switch (lane.name) {
		case "cancel":
		case "explicit-https-repo-starting-ref-branch-pr-reporting":
		case "lifecycle-delete":
		case "direct-push-opt-in":
			return [lane.agentId];
		case "missing-branch-failure":
			return lane.agentIds;
		case "passive-artifacts-and-raw-usage":
			return [];
	}
}

/**
 * @param {readonly CloudSmokeLaneEvidence[]} projectedLanes
 * @param {readonly CloudSmokeCleanupEvidence[]} projectedCleanup
 * @returns {void}
 */
function assertCleanupCoversLanes(projectedLanes, projectedCleanup) {
	const cleanupAgentIds = new Set(projectedCleanup.map((entry) => entry.agentId));
	if (cleanupAgentIds.size !== projectedCleanup.length) {
		fail("cloud smoke evidence cleanup agent IDs must be unique");
	}
	for (const lane of projectedLanes) {
		for (const agentId of laneAgentIds(lane)) {
			if (!cleanupAgentIds.has(agentId)) {
				fail(`cloud smoke evidence cleanup is missing lane agent ${agentId}`);
			}
		}
	}
}

/**
 * @param {unknown} input
 * @param {(lane: unknown, index: number) => CloudSmokeLaneEvidence} laneProjector
 * @param {boolean} [allowDefaultTimestamp]
 * @returns {CloudSmokeMatrixEvidence}
 */
function buildCloudSmokeMatrixEvidence(input, laneProjector, allowDefaultTimestamp = false) {
	const data = requireObject(input, "root");
	const { model, lanes, cleanup, throwawayRepository, provenance, schemaVersion = 1 } = data;
	const timestamp = data.timestamp ?? (allowDefaultTimestamp ? new Date().toISOString() : undefined);
	if (schemaVersion !== 1) {
		fail("cloud smoke evidence schemaVersion must be 1");
	}
	if (model !== "cursor/grok-4.6") {
		fail("cloud smoke evidence model must be cursor/grok-4.6");
	}
	if (!Array.isArray(lanes) || lanes.length !== LANE_NAMES.length) {
		fail("cloud smoke evidence lanes must contain the complete required matrix");
	}
	if (!Array.isArray(cleanup) || cleanup.length === 0) {
		fail("cloud smoke evidence cleanup must be a non-empty array");
	}
	const projectedLanes = lanes.map((lane, index) => laneProjector(lane, index));
	if (new Set(projectedLanes.map((lane) => lane.name)).size !== LANE_NAMES.length) {
		fail("cloud smoke evidence lanes must contain every required lane exactly once");
	}
	const projectedCleanup = cleanup.map((entry, index) => projectCleanupEntry(entry, index));
	assertCleanupCoversLanes(projectedLanes, projectedCleanup);
	return {
		schemaVersion: 1,
		timestamp: requireIsoTimestamp(timestamp, "timestamp"),
		model,
		provenance: projectProvenance(provenance),
		lanes: projectedLanes,
		cleanup: projectedCleanup,
		throwawayRepository: projectThrowawayRepository(throwawayRepository),
	};
}

/**
 * @param {{
 *   model?: string | undefined,
 *   lanes?: unknown[] | undefined,
 *   cleanup?: unknown[] | undefined,
 *   throwawayRepository?: unknown,
 *   provenance?: unknown,
 *   timestamp?: string | undefined,
 *   schemaVersion?: number | undefined,
 * }} [input]
 * @returns {CloudSmokeMatrixEvidence}
 */
export function projectCloudSmokeMatrixEvidence(input = {}) {
	return buildCloudSmokeMatrixEvidence(input, projectRawLane, true);
}

/**
 * @param {unknown} input
 * @returns {CloudSmokeMatrixEvidence}
 */
export function validateCloudSmokeMatrixEvidence(input) {
	return buildCloudSmokeMatrixEvidence(input, validatePersistedLane);
}

/**
 * @param {typeof import("node:fs").lstatSync} lstat
 * @param {string} absolutePath
 * @param {string} relativePath
 * @returns {import("node:fs").Stats}
 */
function readCheckedLstat(lstat, absolutePath, relativePath) {
	try {
		return lstat(absolutePath);
	} catch (error) {
		fail(
			`published package path is unreadable: ${relativePath}`,
			error instanceof Error ? error.message : String(error),
		);
	}
}

/**
 * @param {string} absolutePath
 * @param {string} relativePath
 * @param {import("node:fs").Dirent} entry
 * @param {typeof import("node:fs").lstatSync} lstat
 * @param {Set<string>} paths
 * @param {(nextPath: string) => void} visit
 * @returns {void}
 */
function visitPackageDirectoryEntry(absolutePath, relativePath, entry, lstat, paths, visit) {
	const childRelative = `${relativePath}/${entry.name}`;
	if (entry.isSymbolicLink()) {
		fail(`published package path must not be a symlink: ${childRelative}`);
	}
	if (entry.isDirectory()) {
		visit(childRelative);
		return;
	}
	if (!entry.isFile()) {
		fail(`published package path must be a regular file or directory: ${childRelative}`);
	}
	const childStats = readCheckedLstat(lstat, join(absolutePath, entry.name), childRelative);
	if (childStats.isSymbolicLink() || !childStats.isFile()) {
		fail(`published package path must be a regular file: ${childRelative}`);
	}
	paths.add(childRelative);
}

/**
 * @param {{
 *   root?: string | undefined,
 *   readFileSync?: typeof import("node:fs").readFileSync | undefined,
 *   lstatSync?: typeof import("node:fs").lstatSync | undefined,
 *   readdirSync?: typeof import("node:fs").readdirSync | undefined,
 * }} [options]
 * @returns {string[]}
 */
export function listCloudSmokePackageSourcePaths(options = {}) {
	const root = resolve(options.root ?? DEFAULT_ROOT);
	const readFile = options.readFileSync ?? readFileSync;
	const lstat = options.lstatSync ?? lstatSync;
	const readdir = options.readdirSync ?? readdirSync;
	/** @type {unknown} */
	const packageJson = JSON.parse(readFile(join(root, "package.json"), "utf8"));
	if (!isRecord(packageJson) || !Array.isArray(packageJson.files)) {
		fail("package.json files must be an array");
	}
	const seeds = ["package.json", ...packageJson.files.map((entry) => normalizeRelativePath(entry))];
	/** @type {Set<string>} */
	const paths = new Set();

	/** @param {string} relativePath */
	const visit = (relativePath) => {
		const absolutePath = join(root, ...relativePath.split("/"));
		const stats = readCheckedLstat(lstat, absolutePath, relativePath);
		if (stats.isSymbolicLink()) {
			fail(`published package path must not be a symlink: ${relativePath}`);
		}
		if (stats.isFile()) {
			paths.add(relativePath);
			return;
		}
		if (!stats.isDirectory()) {
			fail(`published package path must be a regular file or directory: ${relativePath}`);
		}
		/** @type {import("node:fs").Dirent[]} */
		let entries;
		try {
			entries = readdir(absolutePath, { withFileTypes: true });
		} catch (error) {
			fail(
				`published package directory is unreadable: ${relativePath}`,
				error instanceof Error ? error.message : String(error),
			);
		}
		for (const entry of entries) {
			visitPackageDirectoryEntry(absolutePath, relativePath, entry, lstat, paths, visit);
		}
	};

	for (const seed of seeds) {
		visit(seed);
	}
	return [...paths].sort((left, right) => left.localeCompare(right));
}

/**
 * @param {typeof import("node:fs").readFileSync} readFile
 * @param {string} filePath
 * @param {string} label
 * @returns {string}
 */
function readPackageVersion(readFile, filePath, label) {
	/** @type {unknown} */
	const parsed = JSON.parse(readFile(filePath, "utf8"));
	if (!isRecord(parsed) || typeof parsed.version !== "string") {
		fail(`${label} package.json is missing version`);
	}
	return parsed.version;
}

/**
 * @param {{
 *   root?: string | undefined,
 *   packageSourcePaths?: readonly string[] | undefined,
 *   gitRevision?: string | undefined,
 *   readFileSync?: typeof import("node:fs").readFileSync | undefined,
 *   lstatSync?: typeof import("node:fs").lstatSync | undefined,
 *   readdirSync?: typeof import("node:fs").readdirSync | undefined,
 *   spawnSync?: CloudSmokeSpawnSync | undefined,
 *   env?: NodeJS.ProcessEnv | undefined,
 *   timeoutMs?: number | undefined,
 * }} [options]
 * @returns {CloudSmokeEvidenceProvenance}
 */
export function buildCloudSmokeEvidenceProvenance(options = {}) {
	const root = resolve(options.root ?? DEFAULT_ROOT);
	const readFile = options.readFileSync ?? readFileSync;
	const packageSourcePaths = options.packageSourcePaths ?? listCloudSmokePackageSourcePaths(options);
	const hash = createHash("sha256");
	for (const relativePath of packageSourcePaths) {
		const normalized = normalizeRelativePath(relativePath);
		hash.update(normalized);
		hash.update("\0");
		hash.update(readFile(join(root, ...normalized.split("/"))));
		hash.update("\0");
	}
	const extensionVersion = readPackageVersion(readFile, join(root, "package.json"), "extension");
	const cursorSdkVersion = readPackageVersion(
		readFile,
		join(root, "node_modules", "@cursor", "sdk", "package.json"),
		"@cursor/sdk",
	);
	let gitRevision = options.gitRevision;
	if (gitRevision === undefined) {
		const run = options.spawnSync ?? spawnSync;
		const result = run("git", ["rev-parse", "HEAD"], {
			cwd: root,
			encoding: "utf8",
			env: options.env ?? process.env,
			timeout: options.timeoutMs ?? 30_000,
		});
		if (result.error || result.status !== 0) {
			const details = [result.error?.message, result.stderr, result.stdout]
				.filter((part) => typeof part === "string" && part.length > 0)
				.join("\n");
			fail("cloud smoke provenance could not read git revision", details);
		}
		gitRevision = (typeof result.stdout === "string" ? result.stdout : "").trim();
	}
	if (gitRevision.length === 0) {
		fail("cloud smoke provenance git revision was empty");
	}
	return {
		extensionVersion,
		cursorSdkVersion,
		gitRevision,
		packageSourceSha256: hash.digest("hex"),
	};
}

/**
 * @param {Partial<CloudSmokeReleaseGateCallbacks>} callbacks
 * @returns {asserts callbacks is CloudSmokeReleaseGateCallbacks}
 */
function assertReleaseGateCallbacks(callbacks) {
	if (typeof callbacks.run !== "function") {
		fail("coordinateCloudSmokeReleaseGate requires run()");
	}
	if (typeof callbacks.harvestAgentIds !== "function") {
		fail("coordinateCloudSmokeReleaseGate requires harvestAgentIds()");
	}
	if (typeof callbacks.cleanupAgent !== "function") {
		fail("coordinateCloudSmokeReleaseGate requires cleanupAgent()");
	}
	if (typeof callbacks.writeEvidence !== "function") {
		fail("coordinateCloudSmokeReleaseGate requires writeEvidence()");
	}
}

/**
 * @param {CloudSmokeOwnedRepository} repository
 * @param {CloudSmokeReleaseGateCallbacks} callbacks
 * @returns {Promise<{ throwawayRepository?: CloudSmokeThrowawayRepositoryEvidence | undefined, error?: unknown }>}
 */
async function cleanupReleaseGateRepository(repository, callbacks) {
	if (typeof callbacks.cleanupRepository !== "function") {
		return {
			error: new Error("coordinateCloudSmokeReleaseGate requires cleanupRepository() when a repository is established"),
		};
	}
	try {
		const proof = await callbacks.cleanupRepository(repository);
		return {
			throwawayRepository: projectThrowawayRepository({
				name: repository.fullName,
				deleted: proof.deleted,
				httpStatus: proof.httpStatus,
			}),
		};
	} catch (error) {
		callbacks.onRepositoryCleanupError?.(error, repository);
		return { error };
	}
}

/**
 * @param {readonly string[]} agentIds
 * @param {CloudSmokeReleaseGateCallbacks} callbacks
 * @param {(error: unknown) => void} recordFailure
 * @param {() => void} captureInterruption
 * @returns {Promise<CloudSmokeCleanupEvidence[]>}
 */
async function cleanupReleaseGateAgents(agentIds, callbacks, recordFailure, captureInterruption) {
	/** @type {CloudSmokeCleanupEvidence[]} */
	const cleanup = [];
	for (const agentId of agentIds) {
		try {
			cleanup.push(await callbacks.cleanupAgent(agentId));
		} catch (cleanupError) {
			callbacks.onAgentCleanupError?.(cleanupError, agentId);
			recordFailure(cleanupError);
		}
		captureInterruption();
	}
	return cleanup;
}

/**
 * Offline release-gate resource coordinator:
 * run state -> harvest IDs -> cleanup every ID -> repo cleanup -> evidence only on complete success.
 * When repository cleanup runs, only verified deletion proof (deleted:true, HTTP 404) marks it cleaned.
 * Unproven deletion fails the gate and reaches onRepositoryCleanupError, when provided.
 *
 * @param {Partial<CloudSmokeReleaseGateCallbacks>} [callbacks]
 * @returns {Promise<{
 *   lanes: unknown[],
 *   cleanup: CloudSmokeCleanupEvidence[],
 *   throwawayRepository?: CloudSmokeThrowawayRepositoryEvidence | undefined,
 * }>}
 */
export async function coordinateCloudSmokeReleaseGate(callbacks = {}) {
	assertReleaseGateCallbacks(callbacks);
	/** @type {CloudSmokeReleaseGateState} */
	const state = { lanes: [], repository: undefined };
	/** @type {unknown} */
	let failure;
	/** @type {CloudSmokeThrowawayRepositoryEvidence | undefined} */
	let throwawayRepository;

	/** @param {unknown} error */
	const recordFailure = (error) => {
		failure ??= error;
	};
	const captureInterruption = () => {
		try {
			callbacks.throwIfInterrupted?.();
		} catch (error) {
			recordFailure(error);
		}
	};

	try {
		await callbacks.run(state);
	} catch (error) {
		failure = error;
	}
	captureInterruption();

	/** @type {string[]} */
	let agentIds = [];
	try {
		agentIds = [...(await callbacks.harvestAgentIds(state))];
	} catch (error) {
		recordFailure(error);
	}
	captureInterruption();

	const cleanup = await cleanupReleaseGateAgents(agentIds, callbacks, recordFailure, captureInterruption);

	if (state.repository) {
		const repoCleanup = await cleanupReleaseGateRepository(state.repository, callbacks);
		if (repoCleanup.throwawayRepository) {
			throwawayRepository = repoCleanup.throwawayRepository;
		}
		if (repoCleanup.error !== undefined) {
			failure ??= repoCleanup.error;
		}
	}

	captureInterruption();
	if (failure === undefined) {
		try {
			await callbacks.writeEvidence({
				lanes: state.lanes,
				cleanup,
				throwawayRepository,
			});
		} catch (error) {
			failure = error;
		}
		captureInterruption();
	}

	if (failure !== undefined) {
		throw toError(failure, "cloud smoke release gate failed");
	}
	return {
		lanes: state.lanes,
		cleanup,
		throwawayRepository,
	};
}
