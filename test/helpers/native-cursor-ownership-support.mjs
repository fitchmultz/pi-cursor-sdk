import { state } from "./native-cursor-harness.mjs";

/**
 * @typedef {import("./native-cursor-harness.mjs").NativeAgentSession} NativeAgentSession
 * @typedef {import("./native-cursor-harness.mjs").NativeSessionManager} NativeSessionManager
 * @typedef {import("./native-cursor-harness.mjs").NativeConcurrentFixtureContext} NativeConcurrentFixtureContext
 * @typedef {import("@earendil-works/pi-coding-agent").SessionEntry} SessionEntry
 * @typedef {{ role: "assistant"; stopReason: string; errorMessage?: string | undefined }} AssistantMessageView
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isRecord(value) {
	return value !== null && typeof value === "object";
}

/**
 * @template T
 * @param {T | undefined} value
 * @param {string} label
 * @returns {T}
 */
export function requireDefined(value, label) {
	if (value === undefined) {
		throw new Error(`Expected ${label}`);
	}
	return value;
}

/**
 * @param {string | undefined} value
 * @param {string} label
 * @returns {string}
 */
export function requireString(value, label) {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error(`Expected non-empty ${label}`);
	}
	return value;
}

/**
 * @param {NativeSessionManager} manager
 * @returns {string}
 */
export function requireSessionFile(manager) {
	return requireString(manager.getSessionFile(), "session file");
}

export function lastRecordedSend() {
	return requireDefined(state.sends.at(-1), "recorded send");
}

/**
 * @param {unknown} message
 * @returns {message is AssistantMessageView}
 */
export function isAssistantMessage(message) {
	return (
		isRecord(message) &&
		message["role"] === "assistant" &&
		typeof message["stopReason"] === "string" &&
		(message["errorMessage"] === undefined || typeof message["errorMessage"] === "string")
	);
}

/**
 * @param {NativeAgentSession} session
 * @returns {AssistantMessageView}
 */
export function lastAssistantMessage(session) {
	const last = session.messages.at(-1);
	if (!isAssistantMessage(last)) {
		throw new Error("Expected trailing assistant message");
	}
	return last;
}

/**
 * @param {SessionEntry} entry
 * @returns {boolean}
 */
export function isUserMessageEntry(entry) {
	if (entry.type !== "message") {
		return false;
	}
	/** @type {unknown} */
	const message = entry.message;
	return isRecord(message) && message["role"] === "user";
}

/**
 * @param {SessionEntry} entry
 * @returns {boolean}
 */
export function isAssistantMessageEntry(entry) {
	if (entry.type !== "message") {
		return false;
	}
	/** @type {unknown} */
	const message = entry.message;
	return isRecord(message) && message["role"] === "assistant";
}

/**
 * @param {SessionEntry} entry
 * @returns {boolean}
 */
export function isToolResultEntry(entry) {
	if (entry.type !== "message") {
		return false;
	}
	/** @type {unknown} */
	const message = entry.message;
	return isRecord(message) && message["role"] === "toolResult";
}

/**
 * @param {SessionEntry} entry
 * @returns {boolean}
 */
export function isBridgeToolResultEntry(entry) {
	if (!isToolResultEntry(entry) || entry.type !== "message") {
		return false;
	}
	/** @type {unknown} */
	const message = entry.message;
	return isRecord(message) && message["toolName"] === "fixture_bridge";
}

/**
 * @param {SessionEntry} entry
 * @returns {boolean}
 */
export function isResumeHandleTag(entry) {
	return entry.type === "custom" && entry.customType === "cursor-sdk-agent-resume";
}

/**
 * @param {SessionEntry} entry
 * @returns {AssistantMessageView}
 */
export function readAssistantMessage(entry) {
	if (entry.type !== "message" || !isAssistantMessage(entry.message)) {
		throw new Error(`Expected assistant message entry, got ${entry.type}`);
	}
	return entry.message;
}

/**
 * @param {SessionEntry} entry
 */
export function readToolResultMessage(entry) {
	if (entry.type !== "message") {
		throw new Error(`Expected toolResult message entry, got ${entry.type}`);
	}
	/** @type {unknown} */
	const message = entry.message;
	if (!isRecord(message) || message["role"] !== "toolResult") {
		throw new Error("Expected toolResult message role");
	}
	return message;
}

/**
 * @param {SessionEntry} entry
 */
export function readResumeHandle(entry) {
	if (entry.type !== "custom" || entry.customType !== "cursor-sdk-agent-resume") {
		throw new Error(`Expected cursor-sdk-agent-resume entry, got ${entry.type}`);
	}
	const data = entry.data;
	if (
		!isRecord(data) ||
		typeof data["agentId"] !== "string" ||
		typeof data["scopeKey"] !== "string" ||
		typeof data["poolKey"] !== "string" ||
		!isRecord(data["storeIdentity"]) ||
		typeof data["storeIdentity"]["stateRoot"] !== "string"
	) {
		throw new Error("Malformed cursor-sdk-agent-resume entry data");
	}
	return {
		agentId: data["agentId"],
		scopeKey: data["scopeKey"],
		poolKey: data["poolKey"],
		compactionGeneration: data["compactionGeneration"],
		storeIdentity: { ...data["storeIdentity"], stateRoot: data["storeIdentity"]["stateRoot"] },
	};
}

/**
 * @param {NativeSessionManager} manager
 */
export function lastResumeHandle(manager) {
	const entry = requireDefined(manager.getEntries().findLast(isResumeHandleTag), "resume handle entry");
	return readResumeHandle(entry);
}

/**
 * @param {readonly SessionEntry[]} entries
 * @param {string} agentId
 * @returns {boolean}
 */
export function hasResumeHandleForAgent(entries, agentId) {
	return entries.some(
		(entry) =>
			entry.type === "custom" &&
			entry.customType === "cursor-sdk-agent-resume" &&
			isRecord(entry.data) &&
			entry.data["agentId"] === agentId,
	);
}

/**
 * @param {NativeConcurrentFixtureContext["create"]} create
 * @param {NativeConcurrentFixtureContext["copyExtension"]} copyExtension
 */
export async function sessionlessHost(create, copyExtension) {
	const bootstrap = await create("bootstrap", { bind: false, extensionPath: await copyExtension("bootstrap") });
	const runtime = bootstrap.session.modelRuntime;
	const registerNativeProvider = runtime.registerNativeProvider.bind(runtime);
	// A session-less host freezes this registration and ignores session registrations.
	runtime.registerNativeProvider = (next) => {
		if (next.id !== "cursor") {
			registerNativeProvider(next);
		}
	};
	return {
		runtime,
		model: requireDefined(bootstrap.session.model, "bootstrap model"),
		provider: runtime.getRegisteredNativeProvider("cursor"),
	};
}
