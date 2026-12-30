import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
	CLOUD_AGENT_ID_PATTERN,
	CLOUD_LIFECYCLE_ENTRY_TYPE,
	CLOUD_LIFECYCLE_JOURNAL_PREFIX,
} from "../../shared/cursor-cloud-lifecycle-constants.mjs";

/**
 * @typedef {{
 *   metadataPath: string,
 *   metadata: Record<string, unknown>,
 * }} CloudSmokeMetadataRecord
 */

/**
 * @typedef {{
 *   path: string,
 *   data: Record<string, unknown> & { agentId: string },
 * }} CloudSmokeLifecycleRecord
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {string} dir
 * @param {(name: string) => boolean} predicate
 * @returns {string[]}
 */
function walkFiles(dir, predicate) {
	/** @type {string[]} */
	const files = [];
	const stack = [dir];
	while (stack.length > 0) {
		const current = stack.pop();
		if (current === undefined) {
			continue;
		}
		try {
			for (const entry of readdirSync(current, { withFileTypes: true })) {
				const path = join(current, entry.name);
				if (entry.isDirectory()) {
					stack.push(path);
				} else if (predicate(entry.name)) {
					files.push(path);
				}
			}
		} catch {
			// Ignore unreadable or missing artifact directories.
		}
	}
	return files.sort((left, right) => statSync(left).mtimeMs - statSync(right).mtimeMs);
}

/**
 * @param {string} artifactDir
 * @returns {CloudSmokeMetadataRecord[]}
 */
export function readCloudSmokeMetadata(artifactDir) {
	return walkFiles(artifactDir, (name) => name === "metadata.json").flatMap((metadataPath) => {
		try {
			/** @type {unknown} */
			const parsed = JSON.parse(readFileSync(metadataPath, "utf8"));
			if (!isRecord(parsed)) {
				return [];
			}
			return [{ metadataPath, metadata: parsed }];
		} catch {
			return [];
		}
	});
}

/**
 * @param {string} artifactDir
 * @returns {CloudSmokeMetadataRecord | undefined}
 */
export function readLatestCloudSmokeMetadata(artifactDir) {
	return readCloudSmokeMetadata(artifactDir).at(-1);
}

/**
 * @param {string} artifactDir
 * @returns {string[]}
 */
export function cloudAgentIdsFromMetadata(artifactDir) {
	/** @type {Set<string>} */
	const ids = new Set();
	for (const { metadata } of readCloudSmokeMetadata(artifactDir)) {
		const run = isRecord(metadata["run"]) ? metadata["run"] : undefined;
		const providerMeta = isRecord(metadata["providerMeta"]) ? metadata["providerMeta"] : undefined;
		const value = run?.["agentId"] ?? providerMeta?.["cloudAgentId"];
		if (typeof value === "string" && CLOUD_AGENT_ID_PATTERN.test(value)) {
			ids.add(value);
		}
	}
	return [...ids];
}

/**
 * @param {unknown} entry
 * @param {boolean} journal
 * @returns {(Record<string, unknown> & { agentId: string }) | undefined}
 */
function extractLifecycleData(entry, journal) {
	if (!isRecord(entry)) {
		return;
	}
	let candidate;
	if (journal) {
		candidate = entry;
	} else if (
		entry["type"] === "custom" &&
		entry["customType"] === CLOUD_LIFECYCLE_ENTRY_TYPE &&
		isRecord(entry["data"])
	) {
		candidate = entry["data"];
	}
	if (!candidate || typeof candidate["agentId"] !== "string" || !CLOUD_AGENT_ID_PATTERN.test(candidate["agentId"])) {
		return;
	}
	return { ...candidate, agentId: candidate["agentId"] };
}

/**
 * @param {string} artifactDir
 * @returns {CloudSmokeLifecycleRecord[]}
 */
export function cloudLifecycleRecords(artifactDir) {
	/** @type {CloudSmokeLifecycleRecord[]} */
	const records = [];
	const files = walkFiles(
		artifactDir,
		(name) =>
			name.endsWith(".jsonl") || (name.startsWith(`${CLOUD_LIFECYCLE_JOURNAL_PREFIX}-`) && name.endsWith(".journal")),
	);
	for (const path of files) {
		const journal = path.split(/[\\/]/).at(-1)?.startsWith(`${CLOUD_LIFECYCLE_JOURNAL_PREFIX}-`) === true;
		/** @type {string[]} */
		let lines;
		try {
			lines = readFileSync(path, "utf8").split(/\r?\n/);
		} catch {
			continue;
		}
		for (const line of lines) {
			if (line.length === 0) {
				continue;
			}
			try {
				/** @type {unknown} */
				const entry = JSON.parse(line);
				const data = extractLifecycleData(entry, journal);
				if (data) {
					records.push({ path, data });
				}
			} catch {
				// Ignore malformed JSONL records.
			}
		}
	}
	return records;
}

/**
 * @param {string} artifactDir
 * @returns {string[]}
 */
export function cloudAgentIdsFromLifecycleArtifacts(artifactDir) {
	return [...new Set(cloudLifecycleRecords(artifactDir).map(({ data }) => data.agentId))];
}

/**
 * @param {string} path
 * @returns {unknown[]}
 */
function readJsonlIfPresent(path) {
	if (path.length === 0 || !existsSync(path)) {
		return [];
	}
	return readFileSync(path, "utf8")
		.split(/\n+/)
		.filter((line) => line.length > 0)
		.map((line) => /** @type {unknown} */ (JSON.parse(line)));
}

/**
 * @param {CloudSmokeMetadataRecord} input
 * @returns {Record<string, unknown> | undefined}
 */
export function readCloudRunReport({ metadataPath, metadata }) {
	const artifacts = isRecord(metadata["artifacts"]) ? metadata["artifacts"] : undefined;
	const artifactPath = artifacts?.["providerEvents"];
	if (typeof artifactPath !== "string" || artifactPath.length === 0) {
		return;
	}
	const providerEventsPath =
		resolve(artifactPath) === artifactPath ? artifactPath : join(dirname(metadataPath), artifactPath);
	for (const event of readJsonlIfPresent(providerEventsPath)) {
		if (isRecord(event) && event["phase"] === "cloud_run_report" && isRecord(event["payload"])) {
			return event["payload"];
		}
	}
	return;
}
