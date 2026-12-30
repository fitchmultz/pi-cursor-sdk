// Offline transport fixture matching the installed @cursor/sdk public
// SDKAgent/Run/AgentUsage contracts (dist/esm/{agent,run,usage-types}.d.ts).
// Controlled failures use RunResult's documented error/cancelled statuses;
// heldCwds controls transport completion, not Pi scheduling or attribution.
// Pi and the extension are not mocked.
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

/**
 * @typedef {{
 *   inputTokens: number;
 *   outputTokens: number;
 *   cacheReadTokens: number;
 *   cacheWriteTokens: number;
 *   totalTokens: number;
 * }} FixtureTokenUsage
 */

/**
 * @typedef {{
 *   inputTokens: number;
 *   outputTokens: number;
 *   cacheReadTokens: number;
 *   cacheWriteTokens: number;
 * }} FixtureRawUsage
 */

/**
 * @typedef {{
 *   local?: {
 *     cwd?: string;
 *     store?: FixtureStoreHandle;
 *     settingSources?: readonly string[];
 *     force?: boolean;
 *   };
 *   cloud?: unknown;
 *   agentId?: string;
 *   model?: unknown;
 *   mode?: unknown;
 *   tools?: readonly unknown[];
 *   mcpServers?: Record<string, { url?: string }>;
 *   agents?: Record<string, unknown>;
 * }} FixtureAgentOptions
 */

/**
 * @typedef {{
 *   agents: Record<string, unknown>;
 *   checkpoints: Record<string, unknown>;
 *   runs: Record<string, unknown>;
 *   runEvents: Record<string, unknown>;
 *   stateRoot?: string;
 *   disposed?: boolean;
 *   dispose: () => Promise<void>;
 * }} FixtureStoreHandle
 */

/**
 * @typedef {{
 *   agentId: string;
 *   options: FixtureAgentOptions;
 *   disposed: boolean;
 * }} FixtureCreatedAgent
 */

/**
 * @typedef {{
 *   agentId: string;
 *   runId: string;
 *   message: { text: string; images?: Array<{ data: string; mimeType: string }> | undefined };
 *   mode: unknown;
 *   force: boolean | undefined;
 * }} FixtureSendRecord
 */

/**
 * @typedef {{
 *   id: string;
 *   status: "finished" | "error" | "cancelled";
 *   result?: string;
 *   error?: { message: string };
 * }} FixtureRunResult
 */

/**
 * @typedef {{
 *   mode?: unknown;
 *   local?: { force?: boolean };
 *   onDelta: (event: { update: Record<string, unknown> }) => void;
 * }} FixtureSendOptions
 */

/**
 * @typedef {{
 *   entered: { resolve: () => void };
 *   release: { promise: Promise<void>; resolve: () => void };
 * }} FixtureCloudMutationWait
 */

/**
 * @typedef {{
 *   resolve: () => void;
 *   promise: Promise<void>;
 * }} FixtureSteerWait
 */

/**
 * @typedef {{
 *   stream: "stdout" | "stderr";
 *   bytes: string | Uint8Array;
 * }} FixtureOutputChunk
 */

/**
 * @typedef {{
 *   ready: Promise<void>;
 *   bytes: FixtureOutputChunk[];
 *   emitted: () => void;
 * }} FixtureWaitOutput
 */

/**
 * @typedef {{
 *   billed?: FixtureTokenUsage;
 *   raw?: FixtureRawUsage;
 * }} FixtureUsageControl
 */

/**
 * @typedef {{
 *   created: FixtureCreatedAgent[];
 *   sends: FixtureSendRecord[];
 *   disposed: string[];
 *   cancelled: string[];
 *   stores: FixtureStoreHandle[];
 *   resumed: Array<{ agentId: string; options: FixtureAgentOptions }>;
 *   bridgeCatalog: string[];
 *   bridgeResults: unknown[];
 *   steers: Array<{ id: string; text: string }>;
 *   steerOutcome: string | { outcome: "queued" } | undefined;
 *   waitForSteer: FixtureSteerWait | undefined;
 *   heldCwds: Set<string>;
 *   failedCwds: Set<string>;
 *   configured: unknown[];
 *   defaultRootCwds: string[];
 *   usageByCwd: Map<string, FixtureUsageControl>;
 *   cloudMutations: Array<{ action: "archive" | "delete"; agentId: string }>;
 *   cloudMutationWait: FixtureCloudMutationWait | undefined;
 *   outputByCwd: Map<string, FixtureOutputChunk[]>;
 *   waitOutputByCwd: Map<string, FixtureWaitOutput>;
 * }} FixtureState
 */

/** @returns {FixtureState} */
function createFixtureState() {
	return {
		created: [],
		sends: [],
		disposed: [],
		cancelled: [],
		stores: [],
		resumed: [],
		bridgeCatalog: [],
		bridgeResults: [],
		steers: [],
		steerOutcome: "complete_delivered",
		waitForSteer: undefined,
		heldCwds: new Set(),
		failedCwds: new Set(),
		configured: [],
		defaultRootCwds: [],
		usageByCwd: new Map(),
		cloudMutations: [],
		cloudMutationWait: undefined,
		outputByCwd: new Map(),
		waitOutputByCwd: new Map(),
	};
}

/**
 * @param {unknown} value
 * @returns {value is FixtureState}
 */
function isFixtureState(value) {
	return value !== null && typeof value === "object" && "created" in value && "sends" in value && "stores" in value;
}

const FIXTURE_STATE_KEY = Symbol.for("pi-cursor-native-fixture");
/** @returns {FixtureState} */
function getOrCreateFixtureState() {
	/** @type {unknown} */
	const existing = Reflect.get(globalThis, FIXTURE_STATE_KEY);
	if (isFixtureState(existing)) {
		return existing;
	}
	const created = createFixtureState();
	Reflect.set(globalThis, FIXTURE_STATE_KEY, created);
	return created;
}

export const state = getOrCreateFixtureState();
export function resetNativeCursorState() {
	// Preserve the object held by every loaded extension graph; replace all per-test observations and controls.
	Object.assign(state, createFixtureState());
}

/**
 * @param {FixtureOutputChunk} chunk
 */
function writeFixtureOutput({ stream, bytes }) {
	const target = stream === "stdout" ? process.stdout : process.stderr;
	target.write(bytes);
}

export const Cursor = {
	/** @param {unknown} options */
	configure(options) {
		state.configured.push(options);
	},
	models: {
		list: async () => [
			{
				id: "fixture",
				displayName: "Offline Cursor fixture",
				parameters: [{ id: "fast", displayName: "Fast", values: [{ value: "false" }, { value: "true" }] }],
				variants: [
					{ params: [{ id: "fast", value: "false" }], displayName: "Offline Cursor fixture", isDefault: true },
				],
			},
		],
	},
};
/** @param {string} cwd */
export const getDefaultSdkStateRoot = (cwd) => {
	state.defaultRootCwds.push(cwd);
	const agentDir = process.env["PI_CODING_AGENT_DIR"];
	if (agentDir === undefined || agentDir === "") {
		throw new Error("PI_CODING_AGENT_DIR must be set for native cursor fixture");
	}
	return join(agentDir, "cursor-state");
};
export const SqliteLocalAgentStore = {
	/** @param {{ stateRoot: string; [key: string]: unknown }} options */
	open: async (options) => {
		// Materialize the controlled store root so cleanup assertions exercise
		// extension-owned filesystem removal, not an already absent directory.
		await mkdir(options.stateRoot, { recursive: true });
		// Public LocalAgentStore components. The provider hands Agent.create/resume a wrapper over them,
		// so storeRootOf() maps a passed store back to this opened store by component identity.
		/** @type {FixtureStoreHandle} */
		const store = {
			...options,
			agents: {},
			checkpoints: {},
			runs: {},
			runEvents: {},
			dispose: async () => {
				store.disposed = true;
			},
		};
		state.stores.push(store);
		return store;
	},
};
/**
 * @param {FixtureStoreHandle | undefined} store
 * @returns {string | undefined}
 */
export function storeRootOf(store) {
	if (!store) {
		return;
	}
	const opened = state.stores.find((candidate) => candidate.agents === store.agents);
	if (!opened) {
		throw new Error("store was not opened through the offline fixture");
	}
	return opened.stateRoot;
}
export const createAgentPlatform = async () => ({ checkpointStore: { loadLatest: async () => undefined } });
export const Agent = {
	/** @param {string} agentId */
	archive: async (agentId) => {
		state.cloudMutations.push({ action: "archive", agentId });
		state.cloudMutationWait?.entered.resolve();
		await state.cloudMutationWait?.release.promise;
	},
	/** @param {string} agentId */
	delete: async (agentId) => {
		state.cloudMutations.push({ action: "delete", agentId });
		state.cloudMutationWait?.entered.resolve();
		await state.cloudMutationWait?.release.promise;
	},
	messages: { list: async () => [] },
	/**
	 * @param {string} agentId
	 * @param {FixtureAgentOptions} options
	 */
	resume: async (agentId, options) => {
		assertStoredAgent(agentId, options);
		state.resumed.push({ agentId, options });
		return Agent.create({ ...options, agentId });
	},
	/** @param {FixtureAgentOptions} options */
	create: async (options) => {
		const index = state.created.length + 1;
		const hasCloud = options.cloud !== undefined && options.cloud !== null && options.cloud !== false;
		const agentId =
			options.agentId ??
			(hasCloud ? `bc-00000000-0000-0000-0000-${index.toString(16).padStart(12, "0")}` : `agent-fixture-${index}`);
		/** @type {FixtureCreatedAgent} */
		const entry = { agentId, options, disposed: false };
		state.created.push(entry);
		/** @type {Array<{ runId: string; usage: FixtureTokenUsage }>} */
		const runs = [];
		const cwd = options.local?.cwd;
		return {
			agentId,
			model: options.model,
			listArtifacts: async () => [],
			getUsage: async () => {
				const control = cwd !== undefined ? state.usageByCwd.get(cwd) : undefined;
				if (control && !control.billed) {
					throw new Error("offline controlled usage unavailable");
				}
				const usage = {
					inputTokens: 0,
					outputTokens: 0,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
					totalTokens: 0,
				};
				for (const run of runs) {
					usage.inputTokens += run.usage.inputTokens;
					usage.outputTokens += run.usage.outputTokens;
					usage.cacheReadTokens += run.usage.cacheReadTokens;
					usage.cacheWriteTokens += run.usage.cacheWriteTokens;
					usage.totalTokens += run.usage.totalTokens;
				}
				return { usage, runs };
			},
			[Symbol.asyncDispose]: async () => {
				entry.disposed = true;
				state.disposed.push(agentId);
			},
			/**
			 * @param {{ text: string }} message
			 * @param {FixtureSendOptions} sendOptions
			 */
			send: async (message, sendOptions) => {
				// Diagnostic transport controls, not a real SDK/backend timing claim.
				if (cwd !== undefined) {
					for (const chunk of state.outputByCwd.get(cwd) ?? []) {
						writeFixtureOutput(chunk);
					}
				}
				const sendIndex = state.sends.length + 1;
				const id = `run-fixture-${sendIndex}`;
				state.sends.push({
					agentId,
					runId: id,
					message,
					mode: sendOptions.mode,
					force: sendOptions.local?.force,
				});
				const request = [...message.text.matchAll(/(?:^|\n)User: ([^\n]*)/g)].at(-1)?.[1] ?? "";
				let status = "running";
				/** @type {PromiseWithResolvers<FixtureRunResult>} */
				const { promise: completion, resolve: settle } = Promise.withResolvers();
				/** @param {string} result */
				const finish = (result) => {
					status = "finished";
					const control = cwd !== undefined ? state.usageByCwd.get(cwd) : undefined;
					const raw = control
						? control.raw
						: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 0 };
					sendOptions.onDelta({ update: { type: "turn-ended", usage: raw } });
					runs.push({
						runId: `00000000-0000-4000-8000-${sendIndex.toString(16).padStart(12, "0")}`,
						usage: control?.billed ?? {
							inputTokens: 10,
							outputTokens: 2,
							cacheReadTokens: 3,
							cacheWriteTokens: 0,
							totalTokens: 15,
						},
					});
					settle({ id, status: "finished", result });
				};
				const run = {
					id,
					agentId,
					get status() {
						return status;
					},
					/** @param {string} operation */
					supports: (operation) => operation !== "stream",
					unsupportedReason: () => "offline fixture",
					conversation: async () => [],
					onDidChangeStatus: () => () => {},
					...(state.steerOutcome !== undefined &&
						state.steerOutcome !== "" && {
							/** @param {string} text */
							steer: async (text) => {
								state.steers.push({ id, text });
								state.waitForSteer?.resolve();
								return status === "running" ? state.steerOutcome : "revert_to_followup";
							},
						}),
					wait: async () => {
						const output = cwd !== undefined ? state.waitOutputByCwd.get(cwd) : undefined;
						if (output) {
							await output.ready;
							for (const chunk of output.bytes) {
								writeFixtureOutput(chunk);
							}
							output.emitted();
						}
						return completion;
					},
					cancel: async () => {
						status = "cancelled";
						state.cancelled.push(id);
						settle({ id, status: "cancelled" });
					},
				};
				if (request.includes("CANCEL_FIXTURE") || (cwd !== undefined && state.heldCwds.has(cwd))) {
					return run;
				}
				if (cwd !== undefined && state.failedCwds.delete(cwd)) {
					status = "error";
					settle({ id, status: "error", error: { message: "offline controlled run failure" } });
					return run;
				}
				setTimeout(() => {
					(async () => {
						if (options.tools?.length !== 0 && request.includes("BRIDGE_FIXTURE")) {
							const mcpUrl = options.mcpServers?.["pi_tools"]?.url;
							if (mcpUrl === undefined || mcpUrl === "") {
								throw new Error("offline fixture missing pi_tools MCP URL");
							}
							const client = new Client({ name: "offline-cursor", version: "1" });
							const transport = new StreamableHTTPClientTransport(new URL(mcpUrl));
							try {
								await client.connect(transport);
								const catalog = await client.listTools();
								state.bridgeCatalog = catalog.tools.map((tool) => tool.name);
								const args = {
									providerIdentifier: "pi_tools",
									toolName: "pi__fixture_bridge",
									args: { value: "bridge value" },
								};
								const callId = `${id}-bridge`;
								const modelCallId = `${callId}-model`;
								sendOptions.onDelta({
									update: { type: "tool-call-started", callId, modelCallId, toolCall: { type: "mcp", args } },
								});
								const result = await client.callTool({ name: args.toolName, arguments: args.args });
								state.bridgeResults.push(result);
								const content = Array.isArray(result.content)
									? result.content.map((block) => ({
											text: {
												text:
													typeof block === "object" &&
													"type" in block &&
													block.type === "text" &&
													"text" in block &&
													typeof block.text === "string"
														? block.text
														: "",
											},
										}))
									: [];
								sendOptions.onDelta({
									update: {
										type: "tool-call-completed",
										callId,
										modelCallId,
										toolCall: {
											type: "mcp",
											args,
											result: {
												status: "success",
												value: {
													isError: result.isError === true,
													content,
												},
											},
										},
									},
								});
							} finally {
								await client.close();
								await transport.close();
							}
						}
						if (request.includes("BRIDGE_FIXTURE") && state.waitForSteer) {
							await state.waitForSteer.promise;
						}
						if (options.tools?.length !== 0 && request.includes("REPLAY_FIXTURE")) {
							const args = { path: "never-read.txt" };
							const callId = `${id}-read`;
							const modelCallId = `${callId}-model`;
							const content = "recorded offline read";
							sendOptions.onDelta({
								update: { type: "tool-call-started", callId, modelCallId, toolCall: { type: "read", args } },
							});
							sendOptions.onDelta({
								update: {
									type: "tool-call-completed",
									callId,
									modelCallId,
									toolCall: {
										type: "read",
										args,
										result: {
											status: "success",
											value: { fileSize: Buffer.byteLength(content), content, totalLines: 1 },
										},
									},
								},
							});
						}
						if (state.waitForSteer) {
							await state.waitForSteer.promise;
						}
						finish(request.includes("EMPTY_RESULT_FIXTURE") ? "" : `OFFLINE_CURSOR_DONE_${sendIndex}`);
					})().catch((/** @type {unknown} */ error) => {
						status = "error";
						settle({ id, status: "error", error: { message: String(error) } });
					});
				}, 20);
				return run;
			},
		};
	},
};

/**
 * @param {string} agentId
 * @param {FixtureAgentOptions} options
 */
function assertStoredAgent(agentId, options) {
	if (
		!state.created.some(
			(entry) =>
				entry.agentId === agentId &&
				storeRootOf(entry.options.local?.store) === storeRootOf(options.local?.store) &&
				entry.options.local?.cwd === options.local?.cwd,
		)
	) {
		throw new Error("offline agent not in selected store");
	}
}
