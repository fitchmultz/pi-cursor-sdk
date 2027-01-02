import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { findPackageJSON, registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { after, afterEach, beforeEach } from "node:test";
import { Type } from "typebox";
import { state, Cursor, resetNativeCursorState, storeRootOf } from "../fixtures/native-cursor-sdk.mjs";
import { __testUtils as outputFilterTestUtils } from "../../shared/cursor-sdk-output-filter.mjs";
import { writeRawTestEvidence } from "./raw-test-evidence.mjs";

export { state, storeRootOf };
/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return value !== null && typeof value === "object";
}

/**
 * @typedef {typeof import("@earendil-works/pi-coding-agent")} PiCodingAgentModule
 * @typedef {typeof import("@earendil-works/pi-agent-core")} PiAgentCoreModule
 * @typedef {typeof import("@earendil-works/pi-ai")} PiAiModule
 */

/**
 * @param {unknown} value
 * @returns {value is PiCodingAgentModule}
 */
function isPiCodingAgentModule(value) {
	return (
		isRecord(value) &&
		typeof value["createAgentSession"] === "function" &&
		typeof value["createAgentSessionRuntime"] === "function" &&
		typeof value["DefaultResourceLoader"] === "function" &&
		typeof value["ModelRuntime"] === "function" &&
		typeof value["SessionManager"] === "function" &&
		typeof value["SettingsManager"] === "function"
	);
}

/**
 * @param {unknown} value
 * @returns {value is PiAgentCoreModule}
 */
function isPiAgentCoreModule(value) {
	return isRecord(value) && typeof value["Agent"] === "function";
}

/**
 * @param {unknown} value
 * @returns {value is PiAiModule}
 */
function isPiAiModule(value) {
	return isRecord(value) && typeof value["normalizeContext"] === "function";
}

/**
 * @param {string | undefined} configuredHost
 * @returns {string}
 */
function resolveHostModuleUrl(configuredHost) {
	if (configuredHost === undefined || configuredHost === "") {
		return import.meta.resolve("@earendil-works/pi-coding-agent");
	}
	return configuredHost.startsWith("file:") ? configuredHost : pathToFileURL(configuredHost).href;
}

/**
 * @param {string} packageName
 * @param {string} fromUrl
 * @returns {Promise<string>}
 */
async function resolveHostPeerEntryUrl(packageName, fromUrl) {
	const packagePath = findPackageJSON(packageName, fromUrl);
	if (packagePath === undefined) {
		throw new Error(`Unable to resolve ${packageName} relative to selected Pi host`);
	}
	/** @type {unknown} */
	const manifest = JSON.parse(await readFile(packagePath, "utf8"));
	if (!isRecord(manifest)) {
		throw new Error(`Installed ${packageName} package.json is invalid`);
	}
	const rootExport = isRecord(manifest["exports"]) ? manifest["exports"]["."] : undefined;
	/** @type {unknown} */
	let entry;
	if (typeof rootExport === "string") {
		entry = rootExport;
	} else if (isRecord(rootExport) && typeof rootExport["import"] === "string") {
		entry = rootExport["import"];
	} else {
		entry = manifest["main"];
	}
	if (typeof entry !== "string" || entry === "") {
		throw new Error(`Installed ${packageName} package.json exports/main changed`);
	}
	return pathToFileURL(join(dirname(packagePath), entry)).href;
}

const configuredTestHost = process.env["PI_CURSOR_TEST_HOST"];
const hostModuleUrl = resolveHostModuleUrl(configuredTestHost);
/** @type {unknown} */
const rawHostModule = await import(hostModuleUrl);
if (!isPiCodingAgentModule(rawHostModule)) {
	throw new Error("Installed Pi host module exports changed");
}
export const {
	createAgentSession,
	createAgentSessionRuntime,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} = rawHostModule;
// Resolve the public Agent, pi-ai and pi-tui exports relative to the actual selected host.
const [coreModuleUrl, piAiModuleUrl, piTuiModuleUrl] = await Promise.all([
	resolveHostPeerEntryUrl("@earendil-works/pi-agent-core", hostModuleUrl),
	resolveHostPeerEntryUrl("@earendil-works/pi-ai", hostModuleUrl),
	resolveHostPeerEntryUrl("@earendil-works/pi-tui", hostModuleUrl),
]);
/** @type {unknown} */
const rawCoreModule = await import(coreModuleUrl);
if (!isPiAgentCoreModule(rawCoreModule)) {
	throw new Error("Installed @earendil-works/pi-agent-core exports changed");
}
export const { Agent: PiAgent } = rawCoreModule;

/** @type {unknown} */
const rawPiAiModule = await import(piAiModuleUrl);
if (!isPiAiModule(rawPiAiModule)) {
	throw new Error("Installed @earendil-works/pi-ai exports changed");
}

const hostPeerRedirects =
	configuredTestHost !== undefined && configuredTestHost !== ""
		? new Map([
				["@earendil-works/pi-coding-agent", hostModuleUrl],
				["@earendil-works/pi-agent-core", coreModuleUrl],
				["@earendil-works/pi-ai", piAiModuleUrl],
				["@earendil-works/pi-tui", piTuiModuleUrl],
			])
		: undefined;

const expectsMessageOriginProjection =
	process.env["PI_COMPAT_HOST"] === "fork" || typeof Reflect.get(rawPiAiModule, "projectUserMessage") === "function";

/**
 * Probe the selected host's `normalizeContext` once at load time:
 * fail loudly if a fork host stops framing/stripping `MessageOrigin`, or if an
 * official host without `MessageOrigin` unexpectedly mutates message content.
 */
export const hostProjectsMessageOrigins = (() => {
	/** @type {import("@earendil-works/pi-ai").UserMessage} */
	const probe = { role: "user", content: "probe", timestamp: 0 };
	Reflect.set(probe, "origin", { kind: "extension", name: "probe-ext" });
	const projected = rawPiAiModule.normalizeContext({ messages: [probe] }).messages[0];
	assert.ok(projected?.role === "user" && typeof projected.content === "string", "Expected normalized user message");
	if (expectsMessageOriginProjection) {
		assert.equal(
			projected.content,
			"[extension:probe-ext] probe [/extension]",
			"Selected Pi host with MessageOrigin support must project extension origin frames",
		);
		assert.equal("origin" in projected, false, "normalizeContext must strip MessageOrigin from model-facing copy");
		return true;
	}
	assert.equal(
		projected.content,
		"probe",
		"Official Pi host without MessageOrigin support unexpectedly altered user message content",
	);
	return false;
})();

/**
 * Exact expected model-facing text for a single-text extension-origin message on the selected Pi host.
 *
 * @param {string} extensionName
 * @param {string} text
 * @returns {string}
 */
export function expectedExtensionMessageText(extensionName, text) {
	return hostProjectsMessageOrigins ? `[extension:${extensionName}] ${text} [/extension]` : text;
}

export function setupNativeCursorHarness() {
	beforeEach(resetNativeCursorState);
	afterEach(() => outputFilterTestUtils.resetProcessOutputFilter());
	// Only external Cursor transport/storage is substituted; Pi's loader,
	// registered provider, scheduler, persisted sessions and loopback MCP are real.
	const fixtureUrl = new URL("../fixtures/native-cursor-sdk.mjs", import.meta.url).href;
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "@cursor/sdk" || specifier === "@cursor/sdk/sqlite") {
				return { url: fixtureUrl, shortCircuit: true };
			}
			const redirectedHostPeer = hostPeerRedirects?.get(specifier);
			if (redirectedHostPeer !== undefined) {
				return { url: redirectedHostPeer, shortCircuit: true };
			}
			return nextResolve(specifier, context);
		},
	});
	after(() => hooks.deregister());
}

/**
 * @param {string} agentDir
 */
export async function seedOfflineCatalog(agentDir) {
	await writeFile(
		join(agentDir, "cursor-sdk-model-list.json"),
		JSON.stringify({
			version: 1,
			fetchedAt: Date.now(),
			keyFingerprint: createHash("sha256").update("offline-fixture-only").digest("hex").slice(0, 16),
			models: await Cursor.models.list(),
		}),
	);
}

/**
 * @typedef {Awaited<ReturnType<typeof createAgentSession>>["session"] & {
 *   model: import("@earendil-works/pi-ai").Model<import("@earendil-works/pi-ai").Api> | undefined;
 * }} NativeAgentSession
 * @typedef {import("@earendil-works/pi-coding-agent").SessionManager} NativeSessionManager
 * @typedef {{
 *   cwd?: string;
 *   tool?: (
 *     toolCallId: string,
 *     params: { value: string },
 *     signal: AbortSignal | undefined,
 *     onUpdate: unknown,
 *     ctx: unknown,
 *   ) => Promise<{ content: Array<{ type: "text"; text: string }>; details: Record<string, unknown> }>;
 *   toolDescription?: string;
 *   systemPrompt?: string;
 *   model?: NonNullable<NativeAgentSession["model"]>;
 *   runtime?: import("@earendil-works/pi-coding-agent").ModelRuntime;
 *   manager?: NativeSessionManager;
 *   sessionStartEvent?: import("@earendil-works/pi-coding-agent").SessionStartEvent;
 *   bind?: boolean;
 *   preferences?: Array<[string, unknown]>;
 *   flags?: Record<string, boolean | string>;
 *   compaction?: Record<string, unknown>;
 *   beforeExtensions?: string[];
 *   afterExtensions?: string[];
 *   extensionPath?: string;
 * }} NativeSessionCreateOptions
 * @typedef {{
 *   root: string;
 *   create: (
 *     name: string,
 *     options?: NativeSessionCreateOptions,
 *   ) => Promise<{ session: NativeAgentSession; manager: NativeSessionManager; cwd: string }>;
 *   copyExtension: (name: string) => Promise<string>;
 * }} NativeConcurrentFixtureContext
 */

/**
 * @param {import("node:test").TestContext} t
 * @param {(fixture: NativeConcurrentFixtureContext) => Promise<void>} run
 */
export async function concurrentFixture(t, run) {
	const root = await mkdtemp(join(tmpdir(), "cursor-native-owners-"));
	const evidenceDirectory = process.env["PI_CURSOR_TEST_EVIDENCE_DIR"];
	if (evidenceDirectory !== undefined && evidenceDirectory !== "") {
		writeRawTestEvidence(
			evidenceDirectory,
			`fixture-root-${basename(root)}.json`,
			JSON.stringify(
				{
					root,
					retained: true,
					host: process.env["PI_CURSOR_TEST_HOST"] ?? "@earendil-works/pi-coding-agent",
				},
				null,
				2,
			),
		);
	}
	const previousEnv = { ...process.env };
	/** @type {NativeAgentSession[]} */
	const sessions = [];
	/** @type {unknown[]} */
	const errors = [];
	const originalFetch = globalThis.fetch;
	Object.assign(process.env, {
		HOME: root,
		PI_CODING_AGENT_DIR: join(root, "agent"),
		PI_OFFLINE: "1",
		PI_CURSOR_SETTING_SOURCES: "none",
		CURSOR_API_KEY: "offline-fixture-only",
		PI_CURSOR_NATIVE_TOOL_DISPLAY: "1",
		PI_CURSOR_ASK_QUESTION: "0",
		PI_CURSOR_LOCAL_RESUME: "0",
		PI_CURSOR_SDK_EVENT_DEBUG: "1",
	});
	globalThis.fetch = (input, options) => {
		/** @type {string} */
		let urlText;
		if (typeof input === "string") {
			urlText = input;
		} else if (input instanceof URL) {
			urlText = input.href;
		} else {
			urlText = input.url;
		}
		const url = new URL(urlText);
		assert.equal(url.hostname, "127.0.0.1", "offline native fixture must not access external services");
		return originalFetch(input, options);
	};
	const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
	/**
	 * @param {string} name
	 * @returns {Promise<string>}
	 */
	async function copyExtension(name) {
		// Keep disposable graphs out of retained fixture roots. Node resolves dependencies
		// from the checkout without a node_modules link for the artifact uploader to follow.
		const scratch = join(repositoryRoot, ".artifacts");
		await mkdir(scratch, { recursive: true });
		const extensionPath = await mkdtemp(join(scratch, `native-${name}-`));
		t.after(() => rm(extensionPath, { recursive: true, force: true }));
		for (const path of ["dist", "shared", "package.json"]) {
			await cp(join(repositoryRoot, path), join(extensionPath, path), { recursive: true });
		}
		return extensionPath;
	}
	/**
	 * @param {string} name
	 * @param {string} cwd
	 * @param {string | undefined} systemPrompt
	 * @param {Record<string, unknown>} compaction
	 * @param {string[]} additionalExtensionPaths
	 */
	async function loadNativeSessionDependencies(name, cwd, systemPrompt, compaction, additionalExtensionPaths) {
		const settingsManager = SettingsManager.inMemory({
			defaultTools: ["fixture_bridge", "read", "bash"],
			compaction: { enabled: false, keepRecentTokens: 1, ...compaction },
			retry: { enabled: false },
		});
		const agentDir = process.env["PI_CODING_AGENT_DIR"];
		if (agentDir === undefined || agentDir === "") {
			throw new Error("PI_CODING_AGENT_DIR must be set");
		}
		const loader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager,
			noExtensions: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			noContextFiles: true,
			additionalExtensionPaths,
			systemPromptOverride: () => systemPrompt ?? `OWNER_${name}`,
		});
		await loader.reload();
		assert.deepEqual(loader.getExtensions().errors, []);
		return { settingsManager, loader };
	}
	/**
	 * @param {NativeAgentSession} session
	 * @param {Record<string, boolean | string>} flags
	 * @param {boolean} bind
	 */
	async function configureNativeSession(session, flags, bind) {
		for (const [flagName, value] of Object.entries(flags)) {
			session.extensionRunner.setFlagValue(flagName, value);
		}
		if (bind) {
			await session.bindExtensions({ mode: "rpc", onError: (/** @type {unknown} */ error) => errors.push(error) });
		}
		const model = session.modelRuntime.getModel("cursor", "fixture");
		assert.ok(model);
		if (session.model?.provider !== model.provider || session.model.id !== model.id) {
			await session.setModel(model);
		}
	}
	/**
	 * @param {string} name
	 * @param {NativeSessionCreateOptions} [options]
	 */
	async function create(
		name,
		{
			cwd: inheritedCwd,
			tool,
			toolDescription,
			systemPrompt,
			model: inheritedModel,
			runtime,
			manager: inheritedManager,
			sessionStartEvent,
			bind = true,
			preferences = [],
			flags = {},
			compaction = {},
			beforeExtensions = [],
			afterExtensions = [],
			extensionPath = repositoryRoot,
		} = {},
	) {
		const cwd = inheritedCwd ?? join(root, name);
		await mkdir(cwd, { recursive: true });
		const { settingsManager, loader } = await loadNativeSessionDependencies(name, cwd, systemPrompt, compaction, [
			...beforeExtensions,
			extensionPath,
			...afterExtensions,
		]);
		const manager = inheritedManager ?? SessionManager.create(cwd, join(root, "sessions"));
		for (const [type, data] of preferences) {
			manager.appendCustomEntry(type, data);
		}
		const { session } = await createAgentSession({
			cwd,
			resourceLoader: loader,
			settingsManager,
			sessionManager: manager,
			...(sessionStartEvent !== undefined ? { sessionStartEvent } : {}),
			...(runtime ? { modelRuntime: runtime } : {}),
			...(inheritedModel ? { model: inheritedModel } : {}),
			customTools: [
				{
					name: "fixture_bridge",
					label: "Fixture bridge",
					description: toolDescription ?? `Owned by ${name}`,
					parameters: Type.Object({ value: Type.String() }),
					execute: tool ?? (async () => ({ content: [{ type: "text", text: name }], details: {} })),
				},
			],
		});
		sessions.push(session);
		await configureNativeSession(session, flags, bind);
		return { session, manager, cwd };
	}
	try {
		const agentDir = process.env["PI_CODING_AGENT_DIR"];
		if (agentDir === undefined || agentDir === "") {
			throw new Error("PI_CODING_AGENT_DIR must be set");
		}
		await mkdir(agentDir);
		await seedOfflineCatalog(agentDir);
		await run({ root, create, copyExtension });
		assert.deepEqual(errors, []);
	} finally {
		try {
			state.cloudMutationWait?.release.resolve();
			for (const session of sessions.reverse()) {
				try {
					await session.abort();
					await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				} finally {
					session.dispose();
				}
			}
		} finally {
			globalThis.fetch = originalFetch;
			for (const key of Object.keys(process.env)) {
				if (!(key in previousEnv)) {
					delete process.env[key];
				}
			}
			Object.assign(process.env, previousEnv);
			if (evidenceDirectory === undefined || evidenceDirectory === "") {
				await rm(root, { recursive: true, force: true });
			}
		}
	}
}

/**
 * @param {string} cwd
 * @param {number} beforeAgents
 */
export function assertIsolatedSummarySend(cwd, beforeAgents) {
	assert.equal(state.created.length, beforeAgents + 1);
	const agent = state.created.at(-1);
	assert.ok(agent);
	const lastSend = state.sends.at(-1);
	assert.ok(lastSend);
	assert.equal(lastSend.agentId, agent.agentId);
	assert.ok(agent.options.local);
	assert.equal(agent.options.local.cwd, cwd);
	assert.deepEqual(agent.options.tools, []);
	assert.deepEqual(agent.options.local.settingSources, []);
	assert.equal(agent.options.mcpServers, undefined);
	assert.ok(state.disposed.includes(agent.agentId));
}

/**
 * @param {string} label
 * @param {NativeSessionManager} manager
 * @param {string} cwd
 */
export async function retainNativeEvidence(label, manager, cwd) {
	const directory = process.env["PI_CURSOR_TEST_EVIDENCE_DIR"];
	if (directory === undefined || directory === "") {
		return;
	}
	const sessionFile = manager.getSessionFile();
	assert.ok(sessionFile !== undefined && sessionFile !== "");
	writeRawTestEvidence(directory, `${label}.jsonl`, await readFile(sessionFile));
	const metadata = [];
	for (const path of (await readdir(cwd, { recursive: true })).filter((entry) => entry.endsWith("metadata.json"))) {
		metadata.push({ path, data: /** @type {unknown} */ (JSON.parse(await readFile(join(cwd, path), "utf8"))) });
	}
	writeRawTestEvidence(
		directory,
		`${label}.json`,
		JSON.stringify(
			{
				sessionFile,
				sessionId: manager.getSessionId(),
				host: process.env["PI_CURSOR_TEST_HOST"] ?? "@earendil-works/pi-coding-agent",
				metadata,
				sends: state.sends
					.filter((send) =>
						state.created.some((agent) => agent.agentId === send.agentId && agent.options.local?.cwd === cwd),
					)
					.map((send) => ({
						agentId: send.agentId,
						runId: send.runId,
						cancelled: state.cancelled.includes(send.runId),
					})),
				agents: state.created
					.filter((agent) => agent.options.local?.cwd === cwd)
					.map((agent) => ({
						agentId: agent.agentId,
						disposed: agent.disposed,
						mode: agent.options.mode,
						tools: agent.options.tools,
						settingSources: agent.options.local?.settingSources,
						storeRoot: storeRootOf(agent.options.local?.store),
						mcpServers: Object.keys(agent.options.mcpServers ?? {}),
						subagentNames: Object.keys(agent.options.agents ?? {}),
					})),
			},
			null,
			2,
		),
	);
}
