/**
 * Secret redaction and scanning shared by artifact scanning, bundle building, and extraction.
 */

import { isUtf8 } from "node:buffer";
import { TextDecoder } from "node:util";
import { hasCredentialUrlMarkers, scrubSensitiveText } from "../../shared/cursor-sensitive-text.mjs";

/** @type {Array<[RegExp,string,string]>} */
export const SECRET_PATTERNS = [
	[
		/Authorization:\s*Bearer\s+[A-Za-z0-9\-._~+/]{20,}=*/gi,
		"Authorization header",
		"Authorization: Bearer [REDACTED_BEARER_TOKEN]",
	],
	[/(bearer\s+)[A-Za-z0-9\-._~+/]{20,}=*/gi, "bearer token", "$1[REDACTED_BEARER_TOKEN]"],
	[/connect\.sid=[A-Za-z0-9%]+/gi, "session cookie", "connect.sid=[REDACTED_SESSION_COOKIE]"],
	[
		/https?:\/\/[^/\s]*\/cursor-pi-tool-bridge\/[A-Za-z0-9_.:-]+\/mcp/gi,
		"bridge endpoint URL",
		"[REDACTED_BRIDGE_ENDPOINT_URL]",
	],
	[
		/"(apiKey|accessToken|refreshToken|session|cookie)"\s*:\s*"[^"\s]{12,}"/gi,
		"auth/token JSON field",
		'"$1":"[REDACTED_SECRET]"',
	],
	[
		/\b[a-z][a-z0-9+.-]*:\/\/(?!\[redacted\]@)[^\s/?#]*@[^\s/?#]+/gi,
		"credential-bearing URL",
		"[REDACTED_CREDENTIAL_URL]",
	],
	[/\b[^\s/:@]+:[^\s/]+@(?=[A-Za-z0-9.-]+(?::|\/|\s|$))/g, "credential-bearing SCP URL", "[REDACTED_CREDENTIAL_URL]"],
];

/** @param {string} label */
function isCredentialUrlPattern(label) {
	return label === "credential-bearing URL" || label === "credential-bearing SCP URL";
}

const AUTH_ASSIGNMENT_PATTERN =
	/(?:^|[^A-Za-z0-9_$])(?:authorization|api[_-]?key|apiKey|access[_-]?token|refresh[_-]?token|token)["']?\s*[:=]\s*/gim;
const UNQUOTED_SECRET_CHARACTER = /^[A-Za-z0-9._~+/=-]$/;

/**
 * @param {string} text
 * @param {number} start
 * @param {string} quote
 */
function quotedEnd(text, start, quote) {
	let end = start + 1;
	while (end < text.length && text[end] !== quote) {
		end += text[end] === "\\" && end + 1 < text.length ? 2 : 1;
	}
	return end;
}
/** @param {string} text */
function authAssignmentSecretRanges(text) {
	/** @type {Array<{start:number,end:number}>} */
	const ranges = [];
	AUTH_ASSIGNMENT_PATTERN.lastIndex = 0;
	while (AUTH_ASSIGNMENT_PATTERN.test(text)) {
		const start = AUTH_ASSIGNMENT_PATTERN.lastIndex;
		const quote = text[start];
		if (quote === '"' || quote === "'" || quote === "`") {
			const end = quotedEnd(text, start, quote);
			const sourceBearerTemplate =
				quote === "`" && /^Bearer\s+\$\{[A-Za-z_$][A-Za-z0-9_$.[\]]*\}$/.test(text.slice(start + 1, end));
			if (!sourceBearerTemplate && end - start - 1 >= 12) {
				ranges.push({ start: start + 1, end });
			}
			if (end >= text.length) {
				break;
			}
			AUTH_ASSIGNMENT_PATTERN.lastIndex = end + 1;
			continue;
		}
		let hasDigit = false;
		let end = start;
		while (end < text.length && UNQUOTED_SECRET_CHARACTER.test(text.charAt(end))) {
			hasDigit ||= /[0-9]/.test(text.charAt(end));
			end++;
		}
		if (hasDigit && end - start >= 12) {
			ranges.push({ start, end });
		}
		AUTH_ASSIGNMENT_PATTERN.lastIndex = Math.max(end, start + 1);
	}
	return ranges;
}

/** @param {string} text */
function redactAuthAssignments(text) {
	let redacted = text;
	for (const range of authAssignmentSecretRanges(text).reverse()) {
		redacted = `${redacted.slice(0, range.start)}[REDACTED_SECRET]${redacted.slice(range.end)}`;
	}
	return redacted;
}

/** @param {unknown} value */
function asText(value) {
	const text = String(value);
	return value === null || value === undefined ? "" : text;
}
/** Redact known secret material before writing logs/artifacts. */
/** @param {unknown} text */
export function redactSecrets(text) {
	const cursorKey = process.env["CURSOR_API_KEY"];
	let redacted = redactAuthAssignments(asText(text));
	redacted = scrubSensitiveText(redacted, cursorKey);
	if (cursorKey !== undefined && cursorKey.length > 10) {
		redacted = redacted.split(cursorKey).join("[REDACTED_CURSOR_API_KEY]");
	}
	const credentialUrlPossible = hasCredentialUrlMarkers(redacted);
	for (const [pattern, label, replacement] of SECRET_PATTERNS) {
		// Global String.replace reset this state even on an impossible match.
		pattern.lastIndex = 0;
		if (!credentialUrlPossible && isCredentialUrlPattern(label)) {
			continue;
		}
		redacted = redacted.replace(pattern, replacement);
	}
	return redacted;
}

/** JSON syntax is not secret material. Scan decoded scalar values with the same
 * canonical rules, retaining key/value context for auth fields. Never regex-scrub
 * a serialized document: escaped quotes, numeric tokens and scoped names break. */
/**
 * @param {string} path
 * @param {string|Buffer} content
 */
export function scanArtifactSecrets(path, content) {
	if (!/\.jsonl?$/i.test(path) || isBinaryArtifactContent(content)) {
		return scanForSecrets(content);
	}
	const text = String(content);
	const documents = /\.jsonl$/i.test(path) ? text.split(/\r?\n/).filter((line) => line.trim().length > 0) : [text];
	try {
		for (const document of documents) {
			JSON.parse(document);
		}
	} catch {
		// Malformed evidence is never repaired. Scan its bytes and let the
		// structural gate report it independently (without echoing input).
		return scanForSecrets(content);
	}
	/** @type {Set<string>} */
	const violations = new Set();
	const scan = (/** @type {string} */ value) => {
		for (const violation of scanForSecrets(value)) {
			violations.add(violation);
		}
	};
	for (const document of documents) {
		// Native JSON validation above owns grammar. Scan the original tokens, not
		// the parsed object: duplicate members (including entire subtrees) survive
		// in transported bytes even though JSON.parse overwrites them.
		/** @type {string|undefined} */
		let key;
		for (const match of document.matchAll(
			/("(?:[^"\\]|\\.)*")(\s*:)?|[{}[\],]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g,
		)) {
			const token = match[1] ?? match[0];
			if ("{}[],".includes(token)) {
				key = undefined;
				continue;
			}
			// Decode string escapes, but retain number spelling (no rounding/overflow).
			/** @type {unknown} */
			const value = match[1] !== undefined ? JSON.parse(token) : token;
			if (typeof value !== "string") {
				continue;
			}
			scan(value);
			if (match[2] !== undefined) {
				key = value;
			} else {
				// A space after ':' keeps syntax from looking like SCP credentials.
				if (key !== undefined) {
					scan(`${JSON.stringify(key)}: ${match[1] !== undefined ? JSON.stringify(value) : token}`);
				}
				key = undefined;
			}
		}
	}
	return [...violations];
}

const INVALID_JSON_VIOLATION = "invalid JSON";
const INVALID_JSONL_VIOLATION_PREFIX = "invalid JSONL at line ";

/** @param {string} violation */
export function isStructuredArtifactViolation(violation) {
	return violation === INVALID_JSON_VIOLATION || violation.startsWith(INVALID_JSONL_VIOLATION_PREFIX);
}

/**
 * @param {string} path
 * @param {string|Buffer} content
 */
export function structuredArtifactViolations(path, content) {
	if (!/\.jsonl?$/i.test(path)) {
		return [];
	}
	const lines = /\.jsonl$/i.test(path) ? String(content).split(/\r?\n/) : [String(content)];
	/** @type {string[]} */
	const violations = [];
	for (const [index, line] of lines.entries()) {
		if (/\.jsonl$/i.test(path) && line.trim().length === 0) {
			continue;
		}
		try {
			JSON.parse(line);
		} catch {
			violations.push(
				/\.jsonl$/i.test(path) ? `${INVALID_JSONL_VIOLATION_PREFIX}${index + 1}` : INVALID_JSON_VIOLATION,
			);
		}
	}
	return violations;
}

/** @param {unknown} value */
export function isBinaryArtifactContent(value) {
	return Buffer.isBuffer(value) && (!isUtf8(value) || value.includes(0));
}

/** @param {Buffer} value */
function swapUtf16Bytes(value) {
	const result = Buffer.from(value);
	result.subarray(0, result.length - (result.length % 2)).swap16();
	return result;
}

/**
 * @param {string} value
 * @param {boolean} littleEndian
 */
function encodeUtf32(value, littleEndian) {
	const codePoints = Array.from(value, (character) => character.codePointAt(0) ?? 0xfffd);
	const result = Buffer.alloc(codePoints.length * 4);
	for (const [index, point] of codePoints.entries()) {
		if (littleEndian) {
			result.writeUInt32LE(point, index * 4);
		} else {
			result.writeUInt32BE(point, index * 4);
		}
	}
	return result;
}

/**
 * @param {Buffer} value
 * @param {boolean} littleEndian
 */
function decodeUtf32(value, littleEndian) {
	let result = "";
	/** @type {string[]} */
	const chunk = [];
	for (let offset = 0; offset + 3 < value.length; offset += 4) {
		const codePoint = littleEndian ? value.readUInt32LE(offset) : value.readUInt32BE(offset);
		chunk.push(
			codePoint <= 0x10ffff && (codePoint < 0xd800 || codePoint > 0xdfff) ? String.fromCodePoint(codePoint) : "\ufffd",
		);
		if (chunk.length === 4096) {
			result += chunk.join("");
			chunk.length = 0;
		}
	}
	return result + chunk.join("");
}

/** @param {Buffer} value */
function* binaryTextCandidates(value) {
	yield value.toString("latin1");
	for (let offset = 0; offset < Math.min(2, value.length); offset++) {
		const aligned = value.subarray(offset);
		yield new TextDecoder("utf-16le").decode(aligned);
		yield new TextDecoder("utf-16be").decode(aligned);
	}
	for (let offset = 0; offset < Math.min(4, value.length); offset++) {
		const aligned = value.subarray(offset);
		yield decodeUtf32(aligned, true);
		yield decodeUtf32(aligned, false);
	}
}

/**
 * @param {Buffer} value
 * @param {string} secret
 */
function bufferContainsEncodedSecret(value, secret) {
	const utf16Le = Buffer.from(secret, "utf16le");
	return [
		Buffer.from(secret, "utf8"),
		utf16Le,
		swapUtf16Bytes(utf16Le),
		encodeUtf32(secret, true),
		encodeUtf32(secret, false),
	].some((encoded) => encoded.length > 0 && value.indexOf(encoded) !== -1);
}

/**
 * @param {Buffer | undefined} buffer
 * @param {string} plainText
 * @param {string} key
 */
function containsKey(buffer, plainText, key) {
	return buffer ? bufferContainsEncodedSecret(buffer, key) : plainText.includes(key);
}
/**
 * @param {Buffer|undefined} buffer
 * @param {boolean} binary
 * @param {string} text
 */
function secretCandidates(buffer, binary, text) {
	return buffer && binary ? binaryTextCandidates(buffer) : [buffer?.toString("utf8") ?? text];
}
/** Scan text or binary content for secrets. Returns array of violation descriptions. */
/** @param {unknown} value */
export function scanForSecrets(value) {
	const buffer = Buffer.isBuffer(value) ? value : undefined;
	const binary = isBinaryArtifactContent(value);
	const plainText = buffer ? "" : asText(value);
	/** @type {Set<string>} */
	const violations = new Set();
	const cursorKey = process.env["CURSOR_API_KEY"] ?? "";
	if (cursorKey.length > 10 && containsKey(buffer, plainText, cursorKey)) {
		violations.add("CURSOR_API_KEY literal found");
	}
	const patterns = SECRET_PATTERNS.filter(([, label]) => !binary || !isCredentialUrlPattern(label));
	const texts = secretCandidates(buffer, binary, plainText);
	for (const text of texts) {
		if (authAssignmentSecretRanges(text).length > 0) {
			violations.add("potential auth/token assignment");
		}
		const credentialUrlPossible = hasCredentialUrlMarkers(text);
		for (const [pattern, label] of patterns) {
			pattern.lastIndex = 0;
			if (!credentialUrlPossible && isCredentialUrlPattern(label)) {
				continue;
			}
			if (pattern.test(text)) {
				violations.add(`potential ${label}`);
			}
		}
	}
	return [...violations];
}
