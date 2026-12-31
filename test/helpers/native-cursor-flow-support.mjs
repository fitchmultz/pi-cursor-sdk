import assert from "node:assert/strict";
import { isUtf8 } from "node:buffer";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { CLOUD_LIFECYCLE_JOURNAL_PREFIX } from "../../shared/cursor-cloud-lifecycle-constants.mjs";
import { state } from "./native-cursor-harness.mjs";

/**
 * @typedef {import("@earendil-works/pi-coding-agent").AgentSession} NativeSession
 * @typedef {import("@earendil-works/pi-coding-agent").SessionEntry} SessionEntry
 * @typedef {import("@earendil-works/pi-agent-core").AgentMessage} AgentMessage
 * @typedef {import("@earendil-works/pi-coding-agent").SessionManager} Manager
 */

/**
 * @template T
 * @param {T | undefined | null} value
 * @returns {T}
 */
export function required(value) {
	assert.ok(value !== undefined && value !== null);
	return value;
}

/** @param {Manager} manager */
export function sessionFile(manager) {
	return required(manager.getSessionFile());
}

export function lastSend() {
	return required(state.sends.at(-1));
}

/** @param {string} agentId */
export function createdAgent(agentId) {
	return required(state.created.find((agent) => agent.agentId === agentId));
}

/** @param {AgentMessage[]} messages */
export function finalAssistant(messages) {
	const message = required(messages.at(-1));
	assert.equal(message.role, "assistant");
	return message;
}

/** @param {NativeSession} session */
export function assertStopped(session) {
	const message = finalAssistant(session.messages);
	assert.equal(message.stopReason, "stop", message.errorMessage);
}

/** @param {SessionEntry[]} entries */
export function lastAssistantEntry(entries) {
	const entry = required(entries.findLast((e) => e.type === "message" && e.message.role === "assistant"));
	assert.equal(entry.type, "message");
	assert.equal(entry.message.role, "assistant");
	return entry.message;
}

/** @param {SessionEntry[]} entries */
export function firstUserId(entries) {
	return required(entries.find((entry) => entry.type === "message" && entry.message.role === "user")).id;
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** @param {unknown} value */
export function record(value) {
	assert.ok(isRecord(value));
	return value;
}

/** @param {unknown} value */
export function records(value) {
	assert.ok(Array.isArray(value));
	return value.map(record);
}

/** @param {string} path */
export async function readJsonLines(path) {
	return (await readFile(path, "utf8"))
		.trim()
		.split("\n")
		.map((line) => record(JSON.parse(line)));
}

/**
 * @param {SessionEntry[]} entries
 * @param {string} customType
 */
export function customData(entries, customType) {
	return entries.flatMap((e) => (e.type === "custom" && e.customType === customType ? [record(e.data)] : []));
}

/** @param {Manager} manager */
export function capabilityNotices(manager) {
	return customData(manager.getEntries(), "pi-cursor-sdk:capability-notice");
}

/** @returns {PromiseWithResolvers<void>} */
export function deferred() {
	return Promise.withResolvers();
}

export async function bootstrapCapture() {
	const proof = process.env["PI_CURSOR_BOOTSTRAP_PROOF_DIR"];
	const capture =
		proof === undefined || proof === ""
			? undefined
			: record(JSON.parse(await readFile(join(proof, "sdk-capture-ansi.json"), "utf8")));
	const plugin =
		capture?.["plugin"] ??
		"[local-plugins-bootstrap] loadUserLocalPlugin outside rejected: symlink target /outside is outside /local-root {}\n";
	const parser =
		capture?.["parserWarning"] ??
		"shell-parser: tree-sitter natives are unavailable in this artifact; shell command analysis degrades to parsingFailed";
	assert.ok(typeof plugin === "string");
	assert.ok(typeof parser === "string");
	return { plugin, parser, capture };
}

/**
 * Keep a writer's exact identity for restoration; call it on its original owner.
 * @template T
 * @template {keyof T} K
 * @param {T} owner
 * @param {K} key
 */
function methodReference(owner, key) {
	return owner[key];
}

// Capture beneath the process-owned sink by installing before extension
// initialization. Keep capture installed until all fixture sessions shut down.
/**
 * @typedef {(error?: Error | null) => void} WriteCallback
 * @typedef {(bytes: string | Uint8Array, encoding?: BufferEncoding | WriteCallback, callback?: WriteCallback) => boolean} Write
 * @param {(retained: string[]) => Promise<void>} run
 */
export async function captureNativeOutput(run) {
	const stdout = methodReference(process.stdout, "write");
	const stderr = methodReference(process.stderr, "write");
	/** @type {string[]} */
	const retained = [];
	/** @type {Write} */
	const collect = (bytes, encoding, callback) => {
		const buffer = typeof bytes === "string" ? Buffer.from(bytes, "utf8") : Buffer.from(bytes);
		retained.push(buffer.toString());
		(typeof encoding === "function" ? encoding : callback)?.();
		return true;
	};
	// Node's test worker also writes binary reporter frames here, including prior failures.
	/** @type {Write} */
	const write = (bytes, encoding, callback) => {
		if (typeof bytes !== "string" && !isUtf8(bytes)) {
			if (typeof encoding === "function") {
				return stdout.call(process.stdout, bytes, undefined, encoding);
			}
			return stdout.call(process.stdout, bytes, encoding, callback);
		}
		return collect(bytes, encoding, callback);
	};
	process.stdout.write = write;
	process.stderr.write = collect;
	try {
		await run(retained);
	} finally {
		process.stdout.write = stdout;
		process.stderr.write = stderr;
	}
}

/** @param {Manager} manager */
export async function cloudJournal(manager) {
	const directory = dirname(sessionFile(manager));
	const paths = (await readdir(directory)).filter(
		(p) => p.startsWith(CLOUD_LIFECYCLE_JOURNAL_PREFIX) && p.endsWith(".journal"),
	);
	const entries = [];
	for (const path of paths) {
		entries.push(...(await readJsonLines(join(directory, path))));
	}
	return entries.filter((entry) => entry["sessionId"] === manager.getSessionId());
}
