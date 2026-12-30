import { resolve } from "node:path";
import { CURSOR_SETTING_SOURCES_ENV, resolveCursorSettingSources } from "../../shared/cursor-setting-sources.mjs";

/**
 * @template [TValue=string]
 * @typedef {{
 *   [key: string]: unknown,
 *   names: readonly string[],
 *   takesValue?: true | undefined,
 *   repeat?: boolean | undefined,
 *   allowDashValue?: boolean | undefined,
 *   assign?: ((value: string, flagName: string) => TValue) | undefined,
 * }} CursorCliValueFlagSpec
 */

/**
 * @template [TValue=boolean]
 * @typedef {{
 *   [key: string]: unknown,
 *   names: readonly string[],
 *   takesValue: false,
 *   repeat?: boolean | undefined,
 *   assign?: ((value: true, flagName: string) => TValue) | undefined,
 * }} CursorCliBooleanFlagSpec
 */

/**
 * @template [TValue=string]
 * @typedef {CursorCliValueFlagSpec<TValue> | CursorCliBooleanFlagSpec<TValue>} CursorCliFlagSpec
 */

/**
 * @template TField
 * @typedef {(string extends TField
 *   ? {
 *       [key: string]: unknown,
 *       names: readonly string[],
 *       takesValue?: true | undefined,
 *       repeat?: false | undefined,
 *       allowDashValue?: boolean | undefined,
 *       assign?: ((value: string, flagName: string) => TField) | undefined,
 *     }
 *   : {
 *       [key: string]: unknown,
 *       names: readonly string[],
 *       takesValue?: true | undefined,
 *       repeat?: false | undefined,
 *       allowDashValue?: boolean | undefined,
 *       assign: (value: string, flagName: string) => TField,
 *     })
 *   | (boolean extends TField
 *       ? {
 *           [key: string]: unknown,
 *           names: readonly string[],
 *           takesValue: false,
 *           repeat?: false | undefined,
 *           assign?: ((value: true, flagName: string) => TField) | undefined,
 *         }
 *       : {
 *           [key: string]: unknown,
 *           names: readonly string[],
 *           takesValue: false,
 *           repeat?: false | undefined,
 *           assign: (value: true, flagName: string) => TField,
 *         })} CursorCliSingleFlagSpecForField
 */

/**
 * @template TItem
 * @typedef {(string extends TItem
 *   ? {
 *       [key: string]: unknown,
 *       names: readonly string[],
 *       takesValue?: true | undefined,
 *       repeat: true,
 *       allowDashValue?: boolean | undefined,
 *       assign?: ((value: string, flagName: string) => TItem) | undefined,
 *     }
 *   : {
 *       [key: string]: unknown,
 *       names: readonly string[],
 *       takesValue?: true | undefined,
 *       repeat: true,
 *       allowDashValue?: boolean | undefined,
 *       assign: (value: string, flagName: string) => TItem,
 *     })
 *   | (boolean extends TItem
 *       ? {
 *           [key: string]: unknown,
 *           names: readonly string[],
 *           takesValue: false,
 *           repeat: true,
 *           assign?: ((value: true, flagName: string) => TItem) | undefined,
 *         }
 *       : {
 *           [key: string]: unknown,
 *           names: readonly string[],
 *           takesValue: false,
 *           repeat: true,
 *           assign: (value: true, flagName: string) => TItem,
 *         })} CursorCliRepeatFlagSpecForItem
 */

/**
 * @template TField
 * @typedef {NonNullable<TField> extends readonly (infer TItem)[]
 *   ? CursorCliRepeatFlagSpecForItem<TItem> | CursorCliSingleFlagSpecForField<TField>
 *   : CursorCliSingleFlagSpecForField<TField>} CursorCliFlagSpecForField
 */

/**
 * @template {Record<string, unknown>} TArgs
 * @typedef {{ [K in keyof TArgs]?: CursorCliFlagSpecForField<TArgs[K]> | undefined }} CursorCliFlagSpecMap
 */

/**
 * @template {Record<string, unknown>} TDefaults
 * @typedef {TDefaults & { help: boolean }} ParsedCursorCliArgs
 */

/**
 * @param {readonly string[]} argv
 * @param {number} index
 * @param {string} flagName
 * @param {(message: string) => never} fail
 * @param {{ allowDashValue?: boolean | undefined }} [options]
 * @returns {string}
 */
export function readArgvValue(argv, index, flagName, fail, options = {}) {
	const current = argv[index];
	if (current === undefined || current.length === 0 || (options.allowDashValue !== true && current.startsWith("--"))) {
		fail(`${flagName} requires a value`);
	}
	return current;
}

/**
 * @param {unknown} value
 * @returns {value is readonly unknown[]}
 */
function isUnknownArray(value) {
	return Array.isArray(value);
}

/**
 * @param {Record<string, unknown>} args
 * @param {string} key
 * @param {boolean | undefined} repeat
 * @param {unknown} value
 * @returns {void}
 */
function storeParsedValue(args, key, repeat, value) {
	if (repeat === true) {
		const existing = args[key];
		args[key] = [...(isUnknownArray(existing) ? existing : []), value];
		return;
	}
	args[key] = value;
}

/**
 * @param {readonly string[]} argv
 * @param {number} index
 * @param {string} arg
 * @param {string} key
 * @param {CursorCliFlagSpec<unknown>} spec
 * @param {Record<string, unknown>} args
 * @param {(message: string) => never} fail
 * @returns {number | undefined}
 */
function tryMatchFlagSpec(argv, index, arg, key, spec, args, fail) {
	for (const flagName of spec.names) {
		if (arg === flagName) {
			if (spec.takesValue === false) {
				const value = spec.assign ? spec.assign(true, flagName) : true;
				storeParsedValue(args, key, spec.repeat, value);
				return index;
			}
			const nextIndex = index + 1;
			const raw = readArgvValue(argv, nextIndex, flagName, fail, { allowDashValue: spec.allowDashValue === true });
			const value = spec.assign ? spec.assign(raw, flagName) : raw;
			storeParsedValue(args, key, spec.repeat, value);
			return nextIndex;
		}
		if (arg.startsWith(`${flagName}=`)) {
			if (spec.takesValue === false) {
				fail(`${flagName} does not accept a value`);
			}
			const raw = arg.slice(flagName.length + 1);
			const value = spec.assign ? spec.assign(raw, flagName) : raw;
			storeParsedValue(args, key, spec.repeat, value);
			return index;
		}
	}
	return;
}

/**
 * @param {unknown} value
 * @returns {value is CursorCliFlagSpec<unknown>}
 */
function isFlagSpec(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return false;
	}
	if (!("names" in value) || !Array.isArray(value.names) || !value.names.every((name) => typeof name === "string")) {
		return false;
	}
	return !("assign" in value) || value.assign === undefined || typeof value.assign === "function";
}

/**
 * @template {Record<string, unknown>} TDefaults
 * @param {readonly string[]} argv
 * @param {{
 *   defaults: TDefaults,
 *   flags: CursorCliFlagSpecMap<TDefaults>,
 *   fail: (message: string) => never,
 * }} options
 * @returns {ParsedCursorCliArgs<TDefaults>}
 */
export function parseArgv(argv, { defaults, flags, fail }) {
	/** @type {ParsedCursorCliArgs<TDefaults>} */
	const args = { ...defaults, help: false };
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === undefined) {
			continue;
		}
		if (arg === "-h" || arg === "--help") {
			args.help = true;
			continue;
		}

		let matched = false;
		for (const [key, spec] of Object.entries(flags)) {
			if (!isFlagSpec(spec)) {
				continue;
			}
			const nextIndex = tryMatchFlagSpec(argv, index, arg, key, spec, args, fail);
			if (nextIndex !== undefined) {
				index = nextIndex;
				matched = true;
				break;
			}
		}
		if (!matched) {
			fail(`unknown argument: ${arg}`);
		}
	}
	return args;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[] | undefined}
 */
export function defaultSettingSourcesFromEnv(env = process.env) {
	return resolveCursorSettingSources(env[CURSOR_SETTING_SOURCES_ENV]);
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | undefined}
 */
export function defaultApiKeyFromEnv(env = process.env) {
	const trimmed = env["CURSOR_API_KEY"]?.trim();
	return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

/**
 * @param {readonly string[]} argv
 * @returns {string | undefined}
 */
export function readArgvApiKey(argv) {
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === undefined) {
			continue;
		}
		if (arg === "--api-key") {
			const value = argv[index + 1];
			return typeof value === "string" ? value.trim() : undefined;
		}
		if (arg.startsWith("--api-key=")) {
			return arg.slice("--api-key=".length).trim();
		}
	}
	return;
}

/**
 * @param {readonly string[]} [argv]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Array<string | undefined>}
 */
export function apiKeySecretsFromProcess(argv = process.argv.slice(2), env = process.env) {
	return [defaultApiKeyFromEnv(env), readArgvApiKey(argv)];
}

/**
 * @param {{ apiKey?: string | undefined }} args
 * @param {NodeJS.ProcessEnv} env
 * @param {(message: string) => never} fail
 * @returns {string}
 */
export function requireApiKey(args, env, fail) {
	const apiKey = args.apiKey ?? defaultApiKeyFromEnv(env);
	if (apiKey === undefined || apiKey.length === 0) {
		fail("Cursor API key is required. Set CURSOR_API_KEY or pass --api-key.");
	}
	return apiKey;
}

/**
 * @param {string} prefix
 * @param {string} [baseDir]
 * @returns {string}
 */
export function defaultTimestampedDir(prefix, baseDir = "/tmp") {
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	return resolve(baseDir, `${prefix}-${stamp}`);
}

/**
 * @param {string} key
 * @returns {{ names: readonly string[], assign: (value: string) => string }}
 */
export const commonProbePathFlag = (key) => ({
	names: [`--${key}`],
	assign: (value) => resolve(value),
});

/**
 * @param {string} key
 * @returns {{ names: readonly string[] }}
 */
export const commonProbeStringFlag = (key) => ({
	names: [`--${key}`],
});

/**
 * @param {...string} names
 * @returns {{ names: readonly string[], takesValue: false }}
 */
export const commonBooleanFlag = (...names) => ({
	names,
	takesValue: false,
});

/**
 * @param {...string} names
 * @returns {{ names: readonly string[], repeat: true }}
 */
export const commonRepeatStringFlag = (...names) => ({
	names,
	repeat: true,
});

/**
 * @type {{
 *   readonly cwd: { names: readonly string[], assign: (value: string) => string },
 *   readonly model: { names: readonly string[] },
 *   readonly prompt: { names: readonly string[] },
 *   readonly out: { names: readonly string[], assign: (value: string) => string },
 *   readonly sessionDir: { names: readonly string[], assign: (value: string) => string },
 *   readonly promptFile: { names: readonly string[], assign: (value: string) => string },
 *   readonly apiKey: { names: readonly string[], assign: (value: string) => string },
 *   readonly settingSources: { names: readonly string[], assign: (value: string) => string[] | undefined },
 * }}
 */
export const commonProbeFlags = {
	cwd: commonProbePathFlag("cwd"),
	model: commonProbeStringFlag("model"),
	prompt: commonProbeStringFlag("prompt"),
	out: commonProbePathFlag("out"),
	sessionDir: { names: ["--session-dir"], assign: (value) => resolve(value) },
	promptFile: { names: ["--prompt-file"], assign: (value) => resolve(value) },
	apiKey: {
		names: ["--api-key"],
		assign: (value) => value.trim(),
	},
	settingSources: {
		names: ["--setting-sources"],
		assign: (value) => resolveCursorSettingSources(value),
	},
};
