import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
import { cursorTeamOptions, parseCursorSdkConfig, type CursorSdkConfig } from "./cursor-config.js";
import { replaceDurableFile } from "./cursor-durable-fs.js";
import { asRecord, isErrnoException } from "./cursor-record-utils.js";

const CURSOR_SDK_CONFIG_FILE = "cursor-sdk.json";

interface LoadCursorSdkConfigOptions {
	cwd?: string;
	projectTrusted?: boolean;
	agentDir?: string;
}

export function getCursorSdkUserConfigPath(agentDir = getAgentDir()): string {
	return join(agentDir, CURSOR_SDK_CONFIG_FILE);
}

export function getCursorSdkProjectConfigPath(cwd: string, configDirName = CONFIG_DIR_NAME): string {
	return join(cwd, configDirName, CURSOR_SDK_CONFIG_FILE);
}

function readCursorSdkConfigSource(path: string, optionalLookup = false): string | undefined {
	try {
		return readFileSync(path, "utf-8");
	} catch (error) {
		// An optional config is absent when its parent cannot contain it.
		// Strict billing and update reads still surface a misconfigured path.
		if (isErrnoException(error, "ENOENT") || (optionalLookup && isErrnoException(error, "ENOTDIR"))) {
			return undefined;
		}
		throw new Error(
			`Failed to read Cursor SDK config ${path}: ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}
}

function readCursorSdkConfigFile(path: string): CursorSdkConfig | undefined {
	const source = readCursorSdkConfigSource(path, true);
	if (source === undefined) {
		return undefined;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(source);
	} catch (error) {
		if (error instanceof SyntaxError) {
			return {};
		}
		throw error;
	}
	return parseCursorSdkConfig(parsed) ?? {};
}

function readCursorSdkConfigObject(path: string): Record<string, unknown> {
	const source = readCursorSdkConfigSource(path);
	if (source === undefined) {
		return {};
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(source);
	} catch (error) {
		if (error instanceof SyntaxError) {
			throw new Error(`Invalid JSON in Cursor SDK config ${path}`, { cause: error });
		}
		throw error;
	}
	const record = asRecord(parsed);
	if (!record) {
		throw new Error(`Invalid Cursor SDK config ${path}: expected a JSON object`);
	}
	return record;
}

function validTeamNumber(value: number): boolean {
	return Number.isSafeInteger(value) && value > 0;
}

export function isCursorTeamId(value: unknown): value is number {
	return typeof value === "number" && validTeamNumber(value);
}

/** Billing is personal: never merge trusted project settings into this lookup. */
export function resolveCursorTeamId(env = process.env, path = getCursorSdkUserConfigPath()): number | undefined {
	const raw = env["PI_CURSOR_TEAM_ID"]?.trim();
	if (raw !== undefined && raw !== "") {
		const teamId = Number(raw);
		if (/^\d+$/.test(raw) && validTeamNumber(teamId)) {
			return teamId;
		}
		throw new Error("Invalid PI_CURSOR_TEAM_ID: expected a positive safe integer.");
	}
	// An unreadable or malformed personal file cannot establish that billing was left unset.
	const { teamId } = readCursorSdkConfigObject(path);
	if (teamId === undefined || (typeof teamId === "string" && teamId.trim() === "")) {
		return undefined;
	}
	if (!isCursorTeamId(teamId)) {
		throw new Error(`Invalid teamId in ${path}: expected a positive safe integer.`);
	}
	return teamId;
}

/** Non-turn callers can display the error without issuing a default-team request. */
export function tryResolveCursorTeam(): { teamId?: number; teamError?: string } {
	try {
		return cursorTeamOptions(resolveCursorTeamId());
	} catch (error) {
		return { teamError: error instanceof Error ? error.message : String(error) };
	}
}

export function loadCursorSdkUserConfig(path = getCursorSdkUserConfigPath()): CursorSdkConfig {
	return readCursorSdkConfigFile(path) ?? {};
}

export function loadCursorSdkProjectConfig(cwd: string, projectTrusted: boolean): CursorSdkConfig | undefined {
	if (!projectTrusted) {
		return undefined;
	}
	const path = getCursorSdkProjectConfigPath(cwd);
	return readCursorSdkConfigFile(path);
}

export function loadCursorSdkConfig(options: LoadCursorSdkConfigOptions = {}): {
	user: CursorSdkConfig;
	project?: CursorSdkConfig;
} {
	const user = loadCursorSdkUserConfig(getCursorSdkUserConfigPath(options.agentDir));
	const project =
		options.cwd !== undefined && options.cwd !== ""
			? loadCursorSdkProjectConfig(options.cwd, options.projectTrusted === true)
			: undefined;
	return project ? { user, project } : { user };
}

const CONFIG_LOCK_RETRY_MS = 20;
const CONFIG_LOCK_TIMEOUT_MS = 5_000;
const configLockWaitBuffer = new Int32Array(new SharedArrayBuffer(4));

function sleepForConfigLock(): void {
	Atomics.wait(configLockWaitBuffer, 0, 0, CONFIG_LOCK_RETRY_MS);
}

function acquireCursorSdkConfigLock(path: string): () => void {
	mkdirSync(dirname(path), { recursive: true });
	const lockPath = `${path}.lock`;
	const deadline = Date.now() + CONFIG_LOCK_TIMEOUT_MS;
	while (true) {
		try {
			const descriptor = openSync(lockPath, "wx", 0o600);
			return () => {
				try {
					closeSync(descriptor);
				} finally {
					rmSync(lockPath, { force: true });
				}
			};
		} catch (error) {
			if (!isErrnoException(error, "EEXIST")) {
				throw error;
			}
			if (Date.now() >= deadline) {
				throw new Error(
					`Timed out waiting for Cursor SDK config lock ${lockPath}; remove it only if no pi process is writing this config`,
					{ cause: error },
				);
			}
			sleepForConfigLock();
		}
	}
}

function replaceJsonFile(path: string, config: object, mode?: number): void {
	replaceDurableFile(path, `${JSON.stringify(config, null, 2)}\n`, mode);
}

function getExistingConfigMode(path: string): number | undefined {
	try {
		return statSync(path).mode & 0o777;
	} catch (error) {
		if (isErrnoException(error, "ENOENT")) {
			return undefined;
		}
		throw error;
	}
}

function withCursorSdkConfigLock<T>(path: string, operation: () => T): T {
	const release = acquireCursorSdkConfigLock(path);
	try {
		return operation();
	} finally {
		release();
	}
}

export function updateCursorSdkConfig(
	path: string,
	update: (current: Record<string, unknown>) => Record<string, unknown>,
	options: { newFileMode?: number } = {},
): Record<string, unknown> {
	return withCursorSdkConfigLock(path, () => {
		const updated = update(readCursorSdkConfigObject(path));
		const mode = getExistingConfigMode(path) ?? options.newFileMode;
		replaceJsonFile(path, updated, mode);
		return updated;
	});
}

export function mergeCursorSdkConfigForUpdate(
	base: Record<string, unknown>,
	patch: CursorSdkConfig,
): Record<string, unknown> {
	const baseCloud = asRecord(base["cloud"]);
	const baseLocal = asRecord(base["local"]);
	const baseSandboxOptions = asRecord(baseLocal?.["sandboxOptions"]);
	return {
		...base,
		...patch,
		...(baseCloud || patch.cloud ? { cloud: { ...baseCloud, ...patch.cloud } } : {}),
		...(baseLocal || patch.local
			? {
					local: {
						...baseLocal,
						...patch.local,
						...(baseSandboxOptions || patch.local?.sandboxOptions
							? { sandboxOptions: { ...baseSandboxOptions, ...patch.local?.sandboxOptions } }
							: {}),
					},
				}
			: {}),
	};
}
