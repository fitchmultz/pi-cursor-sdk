import { readFileSync } from "node:fs";
/**
 * @param {unknown} value
 * @returns {value is Record<string,unknown>}
 */
export function isRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
/**
 * @param {unknown} value
 * @returns {value is unknown[]}
 */
export function isList(value) {
	return Array.isArray(value);
}
/**
 * @param {string} text
 * @returns {unknown}
 */
export function parseJson(text) {
	return JSON.parse(text);
}
/** @param {unknown} block */
function blockText(block) {
	return isRecord(block) && typeof block["text"] === "string" ? block["text"] : undefined;
}
/** @param {unknown} content */
export function extractContentText(content) {
	if (typeof content === "string") {
		return content;
	}
	if (!isList(content)) {
		return "";
	}
	return content.map((block) => blockText(block) ?? JSON.stringify(block)).join("\n");
}

/** @param {unknown} content */
export function extractFinalTextContent(content) {
	if (typeof content === "string") {
		return content.trim().length > 0 ? content : "";
	}
	if (!isList(content)) {
		return "";
	}
	for (let index = content.length - 1; index >= 0; index--) {
		const block = content[index];
		const text = blockText(block);
		if (text !== undefined && text.trim().length > 0) {
			return text;
		}
	}
	return "";
}

/** @param {unknown} message */
export function getAssistantFinalText(message) {
	return isRecord(message) && message["role"] === "assistant" ? extractFinalTextContent(message["content"]) : "";
}

/**
 * @param {string} jsonlRaw
 * @param {string|null|undefined} finalMarker
 */
export function jsonlHasAssistantFinalTextMarker(jsonlRaw, finalMarker) {
	if (finalMarker === undefined || finalMarker === null || finalMarker === "") {
		return true;
	}
	for (const message of jsonlMessages(jsonlRaw)) {
		if (getAssistantFinalText(message).includes(finalMarker)) {
			return true;
		}
	}
	return false;
}

/** @param {string} path */
export function loadJsonRecord(path) {
	try {
		const value = parseJson(readFileSync(path, "utf8"));
		return isRecord(value) ? value : undefined;
	} catch {
		return;
	}
}

/** @param {string} raw */
export function* jsonlRecords(raw) {
	for (const line of raw.split(/\r?\n/)) {
		if (line.trim() === "") {
			continue;
		}
		try {
			const record = parseJson(line);
			if (isRecord(record)) {
				yield record;
			}
		} catch {
			// A live session can end with a partially written line.
			continue;
		}
	}
}
/** @param {string} raw */
export function* jsonlMessages(raw) {
	for (const event of jsonlRecords(raw)) {
		if (isRecord(event["message"])) {
			yield event["message"];
		}
	}
}

/** @param {string} raw */
export function collectJsonlToolResults(raw) {
	/** @type {Array<{toolName:string,isError:boolean,sourceToolName:unknown,path:unknown,contentText:string}>} */
	const results = [];
	for (const message of jsonlMessages(raw)) {
		if (message["role"] !== "toolResult" || typeof message["toolName"] !== "string") {
			continue;
		}
		const details = isRecord(message["details"]) ? message["details"] : undefined;
		results.push({
			toolName: message["toolName"],
			isError: message["isError"] === true,
			sourceToolName: details?.["sourceToolName"],
			path: details?.["path"],
			contentText: extractContentText(message["content"]),
		});
	}
	return results;
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
export function nonEmpty(value) {
	return typeof value === "string" && value.length > 0;
}

/**
 * @param {ReturnType<typeof collectJsonlToolResults>[number]} result
 * @param {Record<string,unknown>} requirement
 */
export function matchesJsonlResult(result, requirement) {
	if (nonEmpty(requirement["toolName"]) && result.toolName !== requirement["toolName"]) {
		return false;
	}
	if (nonEmpty(requirement["sourceToolName"]) && result.sourceToolName !== requirement["sourceToolName"]) {
		return false;
	}
	if (typeof requirement["isError"] === "boolean" && result.isError !== requirement["isError"]) {
		return false;
	}
	const path = typeof result.path === "string" ? result.path : "";
	const haystack = `${result.contentText}\n${path}`;
	if (nonEmpty(requirement["contains"]) && !haystack.includes(requirement["contains"])) {
		return false;
	}
	const flags = typeof requirement["flags"] === "string" ? requirement["flags"] : "i";
	const { pattern } = requirement;
	if (pattern instanceof RegExp || nonEmpty(pattern)) {
		return new RegExp(pattern, flags).test(haystack);
	}
	return true;
}
