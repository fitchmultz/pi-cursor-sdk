/** Canonical Cursor settingSources parsing (parity-tested by provider runtime and maintainer scripts). */
export const CURSOR_SETTING_SOURCES_ENV = "PI_CURSOR_SETTING_SOURCES";
export const DEFAULT_CURSOR_SETTING_SOURCES = Object.freeze(["all"]);

/**
 * @param {string | undefined} raw
 * @returns {("project" | "user" | "team" | "mdm" | "plugins" | "all")[] | undefined}
 */
export function resolveCursorSettingSources(raw) {
	const trimmed = raw?.trim();
	if (trimmed === undefined || trimmed.length === 0) {
		return ["all"];
	}
	const normalized = trimmed.toLowerCase();
	if (["0", "false", "off", "none", "omit", "disabled"].includes(normalized)) {
		return;
	}
	if (["1", "true", "on", "all"].includes(normalized)) {
		return ["all"];
	}
	const sources = trimmed
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean);
	if (sources.length === 0) {
		return;
	}
	if (sources.every((source) => source === "all")) {
		return ["all"];
	}
	/** @type {("project" | "user" | "team" | "mdm" | "plugins")[]} */
	const parsed = [];
	for (const source of sources) {
		if (source !== "project" && source !== "user" && source !== "team" && source !== "mdm" && source !== "plugins") {
			throw new Error(`${CURSOR_SETTING_SOURCES_ENV} expects project, user, team, mdm, plugins, or all by itself`);
		}
		parsed.push(source);
	}
	return parsed;
}

/**
 * Serialize parsed settingSources for PI_CURSOR_SETTING_SOURCES (undefined => explicit none).
 * @param {readonly string[] | undefined} settingSources
 * @returns {string}
 */
export function serializeCursorSettingSources(settingSources) {
	if (settingSources === undefined || settingSources.length === 0) {
		return "none";
	}
	return settingSources.join(",");
}
