import { spawn } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CHILD_PROCESS_TREE_SPAWN_OPTIONS, terminateChild } from "./cursor-child-process.mjs";
import { createPiRpcChannel } from "./cursor-pi-rpc.mjs";
import { buildCursorSmokeEnv } from "./cursor-smoke-env.mjs";
import { scrubSensitiveText } from "../../shared/cursor-sensitive-text.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CLOUD_RUNTIME_ENV_NAMES = [
	"PI_CURSOR_CLOUD_ACK",
	"PI_CURSOR_CLOUD_ALLOW_LOCAL_STATE",
	"PI_CURSOR_CLOUD_CONTEXT",
	"PI_CURSOR_CLOUD_REPO",
	"PI_CURSOR_CLOUD_BRANCH",
	"PI_CURSOR_CLOUD_DIRECT_PUSH",
	"PI_CURSOR_CLOUD_AUTO_CREATE_PR",
	"PI_CURSOR_CLOUD_SKIP_REVIEWER_REQUEST",
	"PI_CURSOR_CLOUD_ENV",
	"PI_CURSOR_CLOUD_ENV_FROM_FILES",
	"PI_CURSOR_CLOUD_ENV_TYPE",
	"PI_CURSOR_CLOUD_ENV_NAME",
];

/**
 * @typedef {import("./cursor-pi-rpc.mjs").PiRpcRecord} PiRpcRecord
 * @typedef {import("./cursor-pi-rpc.mjs").PiRpcResponse} PiRpcResponse
 */

/**
 * @typedef {"on" | "off" | "unset" | boolean} LocalResumeEnvMode
 */

/**
 * @typedef {{
 *   artifactDir: string,
 *   sessionDir: string,
 *   sessionId: string,
 *   bridge?: boolean | undefined,
 *   exposeBuiltinTools?: boolean | undefined,
 *   extraExtensions?: readonly string[] | undefined,
 *   localResumeEnv?: LocalResumeEnvMode | undefined,
 *   baseEnv?: Record<string, string | undefined> | undefined,
 * }} LocalResumeStartRpcOptions
 */

/**
 * @typedef {{
 *   readonly events: PiRpcRecord[],
 *   send: (type: string, extra?: Record<string, unknown>, timeoutMs?: number) => Promise<PiRpcResponse>,
 *   stop: () => Promise<void>,
 *   readonly stderr: string,
 * }} LocalResumeRpcHandle
 */

/**
 * @typedef {{
 *   metadataPath: string,
 *   metadata: Record<string, unknown>,
 * }} LocalResumeMetadataRecord
 */

/**
 * @typedef {LocalResumeMetadataRecord & {
 *   text: string,
 *   events: PiRpcRecord[],
 * }} LocalResumePromptResult
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
	return new Promise((resolveWait) => {
		setTimeout(resolveWait, ms);
	});
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function scrubSmokeText(value) {
	return scrubSensitiveText(String(value), process.env["CURSOR_API_KEY"]);
}

class SmokeFailure extends Error {
	/**
	 * @param {string} message
	 * @param {string} [details]
	 */
	constructor(message, details = "") {
		super(message);
		this.details = details;
	}
}

/**
 * @param {string} message
 * @param {string} [details]
 * @returns {never}
 */
export function fail(message, details = "") {
	throw new SmokeFailure(message, details);
}

/**
 * @param {unknown} error
 * @returns {void}
 */
export function reportFailure(error) {
	console.error(scrubSmokeText(`[local-resume-smoke] FAIL: ${error instanceof Error ? error.message : String(error)}`));
	if (error instanceof SmokeFailure && error.details.length > 0) {
		console.error(scrubSmokeText(error.details));
	}
}

/**
 * @param {string} label
 * @param {readonly string[] | null | undefined} actual
 * @param {readonly string[]} expected
 * @returns {void}
 */
export function assertExactStringArray(label, actual, expected) {
	const normalizedActual = [...(actual ?? [])].sort((a, b) => a.localeCompare(b));
	const normalizedExpected = [...expected].sort((a, b) => a.localeCompare(b));
	if (JSON.stringify(normalizedActual) !== JSON.stringify(normalizedExpected)) {
		fail(`${label} mismatch`, JSON.stringify({ expected: normalizedExpected, actual: normalizedActual }, null, 2));
	}
}

/**
 * @returns {{ command: string, argsPrefix: string[] }}
 */
function findPiCommand() {
	const cli = join(root, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");
	if (existsSync(cli)) {
		return { command: process.execPath, argsPrefix: [cli] };
	}
	const local = join(root, "node_modules", ".bin", "pi");
	return {
		command: existsSync(local) ? local : "pi",
		argsPrefix: [],
	};
}

/**
 * @param {LocalResumeEnvMode} localResumeEnv
 * @returns {string}
 */
function normalizeLocalResumeMode(localResumeEnv) {
	if (localResumeEnv === true) {
		return "on";
	}
	if (localResumeEnv === false) {
		return "unset";
	}
	return localResumeEnv;
}

/**
 * @param {string} artifactDir
 * @param {{
 *   baseEnv?: Record<string, string | undefined> | undefined,
 *   bridge?: boolean | undefined,
 *   exposeBuiltinTools?: boolean | undefined,
 *   localResumeEnv?: LocalResumeEnvMode | undefined,
 * }} [options]
 * @returns {Record<string, string | undefined>}
 */
export function buildLocalResumeSmokeEnv(
	artifactDir,
	{ baseEnv = process.env, bridge = false, exposeBuiltinTools = false, localResumeEnv = "on" } = {},
) {
	const agentDir = join(artifactDir, "agent");
	mkdirSync(agentDir, { recursive: true });
	const env = buildCursorSmokeEnv({
		baseEnv,
		settingSources: "none",
		bridge,
		nativeToolDisplay: false,
		registerNativeTools: false,
		exposeBuiltinTools,
		eventDebugDir: join(artifactDir, "debug"),
	});
	const resumeMode = normalizeLocalResumeMode(localResumeEnv);
	for (const name of CLOUD_RUNTIME_ENV_NAMES) {
		delete env[name];
	}
	delete env["PI_CURSOR_LOCAL_RESUME"];
	if (resumeMode === "on") {
		env["PI_CURSOR_LOCAL_RESUME"] = "1";
	} else if (resumeMode === "off") {
		env["PI_CURSOR_LOCAL_RESUME"] = "0";
	} else if (resumeMode !== "unset") {
		fail(`unknown localResumeEnv mode: ${String(localResumeEnv)}`);
	}
	return {
		...env,
		PI_CODING_AGENT_DIR: agentDir,
		PI_CURSOR_RUNTIME: "local",
	};
}

/**
 * @param {LocalResumeStartRpcOptions} options
 * @returns {LocalResumeRpcHandle}
 */
export function startRpc({
	artifactDir,
	sessionDir,
	sessionId,
	bridge = false,
	exposeBuiltinTools = false,
	extraExtensions = [],
	localResumeEnv = "on",
	baseEnv = process.env,
}) {
	const configuredModel = process.env["CURSOR_LOCAL_RESUME_SMOKE_MODEL"];
	const model = configuredModel !== undefined && configuredModel.length > 0 ? configuredModel : "cursor/grok-4.6:slow";
	const workspaceDir = join(artifactDir, "workspace");
	mkdirSync(workspaceDir, { recursive: true });
	const pi = findPiCommand();
	const configuredExt = process.env["CURSOR_LOCAL_RESUME_SMOKE_EXTENSION_PATH"];
	const extensionPath = resolve(configuredExt !== undefined && configuredExt.length > 0 ? configuredExt : root);
	if (!existsSync(extensionPath)) {
		fail(`local resume extension path does not exist: ${extensionPath}`);
	}
	appendFileSync(
		join(artifactDir, "runtime-launches.jsonl"),
		`${JSON.stringify({
			command: pi.command,
			extensionPath,
			workspaceDir,
			sessionDir,
			sessionId,
		})}\n`,
	);
	const child = spawn(
		pi.command,
		[
			...pi.argsPrefix,
			"--mode",
			"rpc",
			"-e",
			extensionPath,
			...extraExtensions.flatMap((path) => ["-e", path]),
			"--model",
			model,
			"--cursor-runtime",
			"local",
			"--approve",
			"--session-dir",
			sessionDir,
			"--session-id",
			sessionId,
		],
		{
			cwd: workspaceDir,
			env: buildLocalResumeSmokeEnv(artifactDir, {
				baseEnv,
				bridge,
				exposeBuiltinTools,
				localResumeEnv,
			}),
			stdio: ["pipe", "pipe", "pipe"],
			...CHILD_PROCESS_TREE_SPAWN_OPTIONS,
		},
	);
	const rpc = createPiRpcChannel(child, { idPrefix: "local_resume_smoke" });
	child.on("error", (error) => {
		rpc.close(error);
	});
	child.stdin.on("error", (error) => {
		rpc.close(error);
	});
	child.once("close", () => {
		rpc.close(new Error(`local resume smoke RPC exited. Stderr: ${rpc.stderr}`));
	});
	/** @type {Promise<void> | undefined} */
	let stopping;
	// Repeated and concurrent stops share one termination.
	const stop = () => {
		stopping ??= (async () => {
			rpc.close(new Error("local resume smoke RPC stopped"));
			await terminateChild(child, { graceMs: 15_000 });
		})();
		return stopping;
	};
	return {
		events: rpc.events,
		send: (type, extra, timeoutMs) => rpc.send(type, extra, timeoutMs),
		stop,
		get stderr() {
			return rpc.stderr;
		},
	};
}

/**
 * @template T
 * @param {LocalResumeStartRpcOptions} options
 * @param {(rpc: LocalResumeRpcHandle) => Promise<T>} run
 * @returns {Promise<T>}
 */
export async function withRpc(options, run) {
	const rpc = startRpc(options);
	try {
		return await run(rpc);
	} finally {
		await rpc.stop();
	}
}

/**
 * @param {LocalResumeRpcHandle} rpc
 * @param {number} fromIndex
 * @param {number} timeoutMs
 * @returns {Promise<void>}
 */
async function waitForAgentSettled(rpc, fromIndex, timeoutMs) {
	const started = Date.now();
	while (Date.now() - started < timeoutMs) {
		if (rpc.events.slice(fromIndex).some((event) => event.type === "agent_settled")) {
			return;
		}
		await sleep(250);
	}
	throw new Error(`timeout waiting for agent_settled. Stderr: ${rpc.stderr}`);
}

/**
 * @param {string} path
 * @param {number} timeoutMs
 * @param {LocalResumeRpcHandle} [rpc]
 * @returns {Promise<void>}
 */
async function waitForFile(path, timeoutMs, rpc) {
	const started = Date.now();
	while (Date.now() - started < timeoutMs) {
		if (existsSync(path)) {
			return;
		}
		if (rpc?.events.some((event) => event.type === "agent_settled") === true) {
			fail(`agent settled before ${path} existed`, rpc.stderr);
		}
		await sleep(250);
	}
	fail(`timeout waiting for ${path}`, rpc?.stderr ?? "");
}

/**
 * @param {string} artifactDir
 * @returns {string[]}
 */
function metadataFiles(artifactDir) {
	/** @type {string[]} */
	const files = [];
	const stack = [join(artifactDir, "debug")];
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
				} else if (entry.name === "metadata.json") {
					files.push(path);
				}
			}
		} catch {
			// Ignore missing or unreadable debug directories.
		}
	}
	return files.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
}

/**
 * @param {string} artifactDir
 * @param {Set<string>} seenPaths
 * @returns {LocalResumeMetadataRecord[]}
 */
function readMetadataSince(artifactDir, seenPaths) {
	return metadataFiles(artifactDir)
		.filter((metadataPath) => !seenPaths.has(metadataPath))
		.flatMap((metadataPath) => {
			/** @type {unknown} */
			const parsed = JSON.parse(readFileSync(metadataPath, "utf8"));
			if (!isRecord(parsed)) {
				return [];
			}
			return [{ metadataPath, metadata: parsed }];
		});
}

/**
 * @param {LocalResumeRpcHandle} rpc
 * @returns {Promise<string>}
 */
async function readLastAssistantText(rpc) {
	const started = Date.now();
	/** @type {PiRpcResponse | undefined} */
	let lastResponse;
	while (Date.now() - started < 10_000) {
		lastResponse = await rpc.send("get_last_assistant_text", {}, 120_000);
		if (!lastResponse.success) {
			fail(
				"failed to read last assistant text",
				typeof lastResponse.error === "string"
					? lastResponse.error
					: JSON.stringify(lastResponse.error ?? lastResponse),
			);
		}
		const data = isRecord(lastResponse.data) ? lastResponse.data : undefined;
		const text = typeof data?.["text"] === "string" ? data["text"] : "";
		if (text.trim().length > 0) {
			return text;
		}
		await sleep(250);
	}
	const data = isRecord(lastResponse?.data) ? lastResponse.data : undefined;
	return typeof data?.["text"] === "string" ? data["text"] : "";
}

/**
 * @param {LocalResumeRpcHandle} rpc
 * @param {string} type
 * @param {Record<string, unknown>} [extra]
 * @param {number} [timeoutMs]
 * @returns {Promise<unknown>}
 */
export async function rpcData(rpc, type, extra = {}, timeoutMs = 120_000) {
	const response = await rpc.send(type, extra, timeoutMs);
	if (!response.success) {
		const details =
			typeof response.error === "string"
				? response.error
				: JSON.stringify(response.error !== undefined ? response.error : response);
		fail(`${type} RPC failed`, details);
	}
	return response.data ?? {};
}

/**
 * @param {LocalResumeRpcHandle} rpc
 * @returns {Promise<Record<string, unknown>>}
 */
export async function getState(rpc) {
	const data = await rpcData(rpc, "get_state");
	return isRecord(data) ? data : {};
}

/**
 * @param {LocalResumeRpcHandle} rpc
 * @returns {Promise<Record<string, unknown>>}
 */
export async function getEntries(rpc) {
	const data = await rpcData(rpc, "get_entries");
	return isRecord(data) ? data : {};
}

/**
 * @param {Record<string, unknown>} entries
 * @returns {Record<string, unknown>[]}
 */
function entryList(entries) {
	if (!Array.isArray(entries["entries"])) {
		return [];
	}
	return entries["entries"].filter(isRecord);
}

/**
 * @param {Record<string, unknown>} entries
 * @returns {Record<string, unknown>[]}
 */
export function resumeEntries(entries) {
	return entryList(entries).filter(
		(entry) => entry["type"] === "custom" && entry["customType"] === "cursor-sdk-agent-resume",
	);
}

/**
 * @param {Record<string, unknown>} entries
 * @returns {unknown}
 */
export function latestResumeEntry(entries) {
	return resumeEntries(entries).at(-1)?.["data"];
}

/**
 * @param {Record<string, unknown>} entries
 * @returns {Record<string, unknown>[]}
 */
function cleanupEntries(entries) {
	return entryList(entries).filter(
		(entry) => entry["type"] === "custom" && entry["customType"] === "cursor-sdk-agent-cleanup",
	);
}

/**
 * @param {LocalResumeRpcHandle} rpc
 * @param {number} count
 * @param {number} timeoutMs
 * @returns {Promise<Record<string, unknown>[]>}
 */
export async function waitForCleanupEntryCount(rpc, count, timeoutMs) {
	const started = Date.now();
	while (Date.now() - started < timeoutMs) {
		const entries = await getEntries(rpc);
		const cleanups = cleanupEntries(entries);
		if (cleanups.length >= count) {
			return cleanups;
		}
		await sleep(250);
	}
	fail(`timeout waiting for ${count} cleanup entries`, rpc.stderr);
}

/**
 * @param {Record<string, unknown>} entries
 * @returns {number}
 */
export function resumeEntryCount(entries) {
	return resumeEntries(entries).length;
}

/**
 * @param {Record<string, unknown>} entries
 * @returns {number}
 */
export function compactionEntryCount(entries) {
	return entryList(entries).filter((entry) => entry["type"] === "compaction").length;
}

/**
 * @param {Record<string, unknown>} entry
 * @returns {string}
 */
function entryText(entry) {
	const message = isRecord(entry["message"]) ? entry["message"] : undefined;
	const content = message?.["content"];
	if (typeof content === "string") {
		return content;
	}
	if (Array.isArray(content)) {
		return content
			.map((part) => {
				if (typeof part === "string") {
					return part;
				}
				return isRecord(part) && typeof part["text"] === "string" ? part["text"] : "";
			})
			.join("\n");
	}
	return "";
}

/**
 * @param {Record<string, unknown>} entries
 * @param {string} text
 * @returns {Record<string, unknown> | undefined}
 */
export function userEntryContaining(entries, text) {
	return entryList(entries).find(
		(entry) =>
			entry["type"] === "message" &&
			isRecord(entry["message"]) &&
			entry["message"]["role"] === "user" &&
			entryText(entry).includes(text),
	);
}

/**
 * @param {Record<string, unknown>} entries
 * @param {string} text
 * @returns {Record<string, unknown> | undefined}
 */
export function assistantEntryContaining(entries, text) {
	return entryList(entries).find(
		(entry) =>
			entry["type"] === "message" &&
			isRecord(entry["message"]) &&
			entry["message"]["role"] === "assistant" &&
			entryText(entry).includes(text),
	);
}

/**
 * @param {string} artifactRoot
 * @returns {string}
 */
export function writeTreeCommandExtension(artifactRoot) {
	const extensionPath = join(artifactRoot, "local-resume-tree-extension.mjs");
	writeFileSync(
		extensionPath,
		`export default function(pi) {\n  pi.registerCommand("local_resume_tree_go", {\n    description: "local resume tree proof",\n    handler: async (args, ctx) => {\n      const text = String(args || "");\n      const split = text.indexOf(" ");\n      const targetId = split >= 0 ? text.slice(0, split) : text;\n      const message = split >= 0 ? text.slice(split + 1) : "";\n      await ctx.navigateTree(targetId, { summarize: false });\n      if (message) pi.sendUserMessage(message);\n    },\n  });\n}\n`,
	);
	return extensionPath;
}

/**
 * @param {string} artifactDir
 * @param {Set<string>} seenMetadata
 * @returns {LocalResumeMetadataRecord}
 */
function takeLatestMetadata(artifactDir, seenMetadata) {
	const metadata = readMetadataSince(artifactDir, seenMetadata);
	for (const item of metadata) {
		seenMetadata.add(item.metadataPath);
	}
	const latest = metadata.at(-1);
	if (!latest) {
		fail("no new metadata was written", artifactDir);
	}
	return {
		metadataPath: latest.metadataPath,
		metadata: latest.metadata,
	};
}

/**
 * @param {{
 *   rpc: LocalResumeRpcHandle,
 *   artifactDir: string,
 *   message: string,
 *   timeoutMs: number,
 *   seenMetadata: Set<string>,
 * }} options
 * @returns {Promise<LocalResumePromptResult>}
 */
export async function promptAndRead({ rpc, artifactDir, message, timeoutMs, seenMetadata }) {
	const eventStart = rpc.events.length;
	await rpc.send("prompt", { message }, timeoutMs);
	await waitForAgentSettled(rpc, eventStart, timeoutMs);
	const text = await readLastAssistantText(rpc);
	return {
		text,
		events: rpc.events.slice(eventStart),
		...takeLatestMetadata(artifactDir, seenMetadata),
	};
}

/**
 * @param {{
 *   rpc: LocalResumeRpcHandle,
 *   artifactDir: string,
 *   message: string,
 *   markerPath: string,
 *   timeoutMs: number,
 *   seenMetadata: Set<string>,
 * }} options
 * @returns {Promise<LocalResumeMetadataRecord>}
 */
export async function promptAbortAndRead({ rpc, artifactDir, message, markerPath, timeoutMs, seenMetadata }) {
	const eventStart = rpc.events.length;
	await rpc.send("prompt", { message }, timeoutMs);
	await waitForFile(markerPath, timeoutMs, rpc);
	await rpcData(rpc, "abort", {}, 120_000);
	await waitForAgentSettled(rpc, eventStart, timeoutMs);
	return takeLatestMetadata(artifactDir, seenMetadata);
}

/**
 * @param {string} label
 * @param {LocalResumeMetadataRecord} turn
 * @param {{ resumedAgent: boolean }} expected
 * @returns {void}
 */
export function assertTurnMetadata(label, turn, expected) {
	const meta = isRecord(turn.metadata["providerMeta"]) ? turn.metadata["providerMeta"] : {};
	if (meta["runtime"] === "cloud") {
		fail(`${label} unexpectedly recorded cloud runtime`, turn.metadataPath);
	}
	if (meta["localResume"] !== true) {
		fail(`${label} did not record localResume=true`, turn.metadataPath);
	}
	if (meta["resumedAgent"] !== expected.resumedAgent) {
		fail(
			`${label} resumedAgent mismatch`,
			JSON.stringify(
				{
					expected: expected.resumedAgent,
					actual: meta["resumedAgent"],
					metadataPath: turn.metadataPath,
				},
				null,
				2,
			),
		);
	}
	const run = isRecord(turn.metadata["run"]) ? turn.metadata["run"] : undefined;
	const agentId = typeof run?.["agentId"] === "string" ? run["agentId"] : "";
	if (!agentId.startsWith("agent-")) {
		fail(`${label} did not record local agent id`, turn.metadataPath);
	}
}

/**
 * @param {string} label
 * @param {LocalResumeMetadataRecord} turn
 * @param {string} agentId
 * @returns {void}
 */
export function assertNotResumedFrom(label, turn, agentId) {
	assertTurnMetadata(label, turn, { resumedAgent: false });
	const run = isRecord(turn.metadata["run"]) ? turn.metadata["run"] : undefined;
	if (run?.["agentId"] === agentId) {
		fail(
			`${label} reused original local SDK agent`,
			JSON.stringify({ original: agentId, actual: run["agentId"] }, null, 2),
		);
	}
}

/**
 * @param {string} prefix
 * @returns {{
 *   artifactRoot: string,
 *   sessionDir: string,
 *   sessionId: string,
 *   seenMetadata: Set<string>,
 * }}
 */
export function createRunContext(prefix) {
	const configuredRoot = process.env["CURSOR_LOCAL_RESUME_SMOKE_ARTIFACT_DIR"];
	const artifactRoot =
		configuredRoot !== undefined && configuredRoot.length > 0
			? resolve(configuredRoot)
			: mkdtempSync(join(tmpdir(), prefix));
	mkdirSync(artifactRoot, { recursive: true });
	return {
		artifactRoot,
		sessionDir: join(artifactRoot, "sessions"),
		sessionId: `local-resume-${Date.now()}`,
		seenMetadata: new Set(),
	};
}

/**
 * @returns {number}
 */
export function parseTimeout() {
	const configured = process.env["CURSOR_LOCAL_RESUME_SMOKE_TIMEOUT_MS"];
	const timeoutMs = Number(configured !== undefined && configured.length > 0 ? configured : 300_000);
	if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
		fail("CURSOR_LOCAL_RESUME_SMOKE_TIMEOUT_MS must be a positive number");
	}
	return timeoutMs;
}

/**
 * @param {string} artifactRoot
 * @returns {void}
 */
export function cleanupArtifactRoot(artifactRoot) {
	if (process.env["CURSOR_LOCAL_RESUME_SMOKE_KEEP_ARTIFACTS"] === "1") {
		return;
	}
	try {
		rmSync(artifactRoot, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 250,
		});
	} catch (error) {
		console.error(
			scrubSmokeText(
				`[local-resume-smoke] warning: failed to remove temp artifacts: ${error instanceof Error ? error.message : String(error)}`,
			),
		);
	}
}
