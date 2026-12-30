import { delimiter, dirname } from "node:path";
import {
	CURSOR_SDK_EVENT_DEBUG_DIR_ENV,
	CURSOR_SDK_EVENT_DEBUG_ENV,
	CURSOR_SDK_EVENT_DEBUG_ENV_NAMES,
	CURSOR_SDK_EVENT_DEBUG_RUN_DIR_ENV,
	CURSOR_SDK_EVENT_DEBUG_SESSION_DIR_ENV,
	CURSOR_SDK_EVENT_DEBUG_STDERR_ENV,
} from "../../shared/cursor-sdk-event-debug-env.mjs";

export {
	CURSOR_SDK_EVENT_DEBUG_DIR_ENV,
	CURSOR_SDK_EVENT_DEBUG_ENV,
	CURSOR_SDK_EVENT_DEBUG_ENV_NAMES,
	CURSOR_SDK_EVENT_DEBUG_RUN_DIR_ENV,
	CURSOR_SDK_EVENT_DEBUG_SESSION_DIR_ENV,
	CURSOR_SDK_EVENT_DEBUG_STDERR_ENV,
};

/**
 * @typedef {{
 *   baseEnv?: Record<string, string | undefined> | undefined,
 *   nodePath?: string | undefined,
 *   settingSources?: string | null | undefined,
 *   nativeToolDisplay?: boolean | undefined,
 *   registerNativeTools?: boolean | undefined,
 *   bridge?: boolean | undefined,
 *   exposeBuiltinTools?: boolean | undefined,
 *   term?: string | undefined,
 *   eventDebugDir?: string | undefined,
 * }} CursorSmokeEnvOptions
 */

/**
 * @typedef {{
 *   env: Record<string, string | undefined>,
 *   sealedPath: string,
 *   clearEnvNames: string[],
 *   envEntries: Array<[string, string]>,
 * }} CursorSmokeEnvPlan
 */

/**
 * @param {string} [nodePath]
 * @param {string} [envPath]
 * @returns {string}
 */
export function sealedNodePath(nodePath = process.execPath, envPath = process.env["PATH"] ?? "") {
	return [dirname(nodePath), envPath].filter((part) => part.length > 0).join(delimiter);
}

/**
 * @template {Record<string, string | undefined>} TEnv
 * @param {TEnv} env
 * @returns {TEnv}
 */
export function clearCursorSdkEventDebugEnv(env) {
	for (const name of CURSOR_SDK_EVENT_DEBUG_ENV_NAMES) {
		delete env[name];
	}
	return env;
}

/**
 * @param {boolean} value
 * @returns {"1" | "0"}
 */
function boolEnv(value) {
	return value ? "1" : "0";
}

/**
 * @param {Array<[string, string]>} entries
 * @param {string} name
 * @param {string | undefined} value
 * @returns {void}
 */
function pushIfDefined(entries, name, value) {
	if (value !== undefined) {
		entries.push([name, value]);
	}
}

/**
 * @param {CursorSmokeEnvOptions} [options]
 * @returns {Record<string, string | undefined>}
 */
export function buildCursorSmokeEnv({
	baseEnv = process.env,
	nodePath = process.execPath,
	settingSources,
	nativeToolDisplay,
	registerNativeTools,
	bridge,
	exposeBuiltinTools,
	term,
	eventDebugDir,
} = {}) {
	/** @type {Record<string, string | undefined>} */
	const env = clearCursorSdkEventDebugEnv({ ...baseEnv });
	env["PATH"] = sealedNodePath(nodePath, baseEnv["PATH"] ?? "");
	if (settingSources === null) {
		delete env["PI_CURSOR_SETTING_SOURCES"];
	} else if (settingSources !== undefined) {
		env["PI_CURSOR_SETTING_SOURCES"] = settingSources;
	}
	if (nativeToolDisplay !== undefined) {
		env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = boolEnv(nativeToolDisplay);
	}
	if (registerNativeTools !== undefined) {
		env["PI_CURSOR_REGISTER_NATIVE_TOOLS"] = boolEnv(registerNativeTools);
	}
	if (bridge !== undefined) {
		env["PI_CURSOR_PI_TOOL_BRIDGE"] = boolEnv(bridge);
	}
	if (exposeBuiltinTools !== undefined) {
		env["PI_CURSOR_EXPOSE_BUILTIN_TOOLS"] = boolEnv(exposeBuiltinTools);
	}
	if (term !== undefined) {
		env["TERM"] = term;
	}
	if (eventDebugDir !== undefined) {
		env[CURSOR_SDK_EVENT_DEBUG_ENV] = "1";
		env[CURSOR_SDK_EVENT_DEBUG_DIR_ENV] = eventDebugDir;
	}
	return env;
}

/**
 * @param {CursorSmokeEnvOptions} [options]
 * @returns {CursorSmokeEnvPlan}
 */
export function buildCursorSmokeEnvPlan(options = {}) {
	const env = buildCursorSmokeEnv(options);
	/** @type {Array<[string, string]>} */
	const envEntries = [];
	pushIfDefined(
		envEntries,
		"PI_CURSOR_SETTING_SOURCES",
		options.settingSources === null ? undefined : options.settingSources,
	);
	pushIfDefined(
		envEntries,
		"PI_CURSOR_NATIVE_TOOL_DISPLAY",
		options.nativeToolDisplay === undefined ? undefined : boolEnv(options.nativeToolDisplay),
	);
	pushIfDefined(
		envEntries,
		"PI_CURSOR_REGISTER_NATIVE_TOOLS",
		options.registerNativeTools === undefined ? undefined : boolEnv(options.registerNativeTools),
	);
	pushIfDefined(
		envEntries,
		"PI_CURSOR_PI_TOOL_BRIDGE",
		options.bridge === undefined ? undefined : boolEnv(options.bridge),
	);
	pushIfDefined(
		envEntries,
		"PI_CURSOR_EXPOSE_BUILTIN_TOOLS",
		options.exposeBuiltinTools === undefined ? undefined : boolEnv(options.exposeBuiltinTools),
	);
	pushIfDefined(envEntries, "TERM", options.term);
	pushIfDefined(envEntries, CURSOR_SDK_EVENT_DEBUG_ENV, options.eventDebugDir === undefined ? undefined : "1");
	pushIfDefined(envEntries, CURSOR_SDK_EVENT_DEBUG_DIR_ENV, options.eventDebugDir);
	return {
		env,
		sealedPath: env["PATH"] ?? "",
		clearEnvNames: [...CURSOR_SDK_EVENT_DEBUG_ENV_NAMES],
		envEntries,
	};
}
