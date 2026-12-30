import { CLOUD_AGENT_ID_PATTERN } from "../../shared/cursor-cloud-lifecycle-constants.mjs";
import { projectThrowawayRepository } from "./cloud-smoke-cleanup-evidence.mjs";

/**
 * @typedef {import("./cloud-smoke-cleanup-evidence.mjs").CloudSmokeCleanupEvidence} CloudSmokeCleanupEvidence
 * @typedef {import("./cloud-smoke-cleanup-evidence.mjs").CloudSmokeThrowawayRepositoryEvidence} CloudSmokeThrowawayRepositoryEvidence
 * @typedef {import("./cloud-smoke-github.mjs").CloudSmokeOwnedRepository} CloudSmokeOwnedRepository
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
		const name = scalarFieldText(error["name"]);
		const code = scalarFieldText(error["code"]);
		const status = scalarFieldText(error["status"] ?? error["statusCode"]);
		let message = scalarFieldText(error["message"]);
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
	const apiKey = options.apiKey ?? process.env["CURSOR_API_KEY"];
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
	const apiKey = options.apiKey ?? process.env["CURSOR_API_KEY"];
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
	const apiKey = options.apiKey ?? process.env["CURSOR_API_KEY"];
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
