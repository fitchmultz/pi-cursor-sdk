import assert from "node:assert/strict";
import { isUtf8 } from "node:buffer";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setImmediate as nextTick, setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import registerTest from "node:test";
import { createAssistantMessageEventStream, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	concurrentFixture,
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	PiAgent,
	retainNativeEvidence,
	seedOfflineCatalog,
	SessionManager,
	SettingsManager,
	setupNativeCursorHarness,
} from "./helpers/native-cursor-harness.mjs";
import { Type } from "typebox";
import { state } from "./fixtures/native-cursor-sdk.mjs";
import {
	CLOUD_LIFECYCLE_ENTRY_TYPE,
	CLOUD_LIFECYCLE_JOURNAL_PREFIX,
} from "../shared/cursor-cloud-lifecycle-constants.mjs";

setupNativeCursorHarness();

// Register every test before awaiting any of them. Otherwise Node can run the harness's
// after hook between tests and remove the offline SDK resolver.
/** @type {Promise<void>[]} */
const pending = [];
/**
 * @param {string} title
 * @param {import("node:test").TestOptions} options
 * @param {import("node:test").TestFn} run
 */
function test(title, options, run) {
	pending.push(registerTest(title, options, run));
}

/**
 * @typedef {import("@earendil-works/pi-coding-agent").AgentSession} NativeSession
 * @typedef {import("@earendil-works/pi-coding-agent").SessionEntry} SessionEntry
 * @typedef {import("@earendil-works/pi-ai").AssistantMessage} AssistantMessage
 * @typedef {import("@earendil-works/pi-agent-core").AgentMessage} AgentMessage
 * @typedef {import("@earendil-works/pi-coding-agent").SessionManager} Manager
 * @typedef {{flags: Array<[string, boolean | string]>}} WorkingSession
 * @typedef {{state: WorkingSession; assertHeld(): void; release(): Promise<void>}} WorkingSessionHold
 */

/**
 * Only the fork exposes working-session handoffs.
 * @param {NativeSession} session
 * @returns {session is NativeSession & {acquireWorkingSession(options: {boundary: "settled"}): Promise<WorkingSessionHold>}}
 */
function supportsWorkingSession(session) {
	return "acquireWorkingSession" in session && typeof session.acquireWorkingSession === "function";
}

/** @param {{dispose(): void | Promise<void>}} session */
async function disposeSession(session) {
	await session.dispose();
}

/**
 * @template T
 * @param {T | undefined | null} value
 * @returns {T}
 */
function required(value) {
	assert.ok(value !== undefined && value !== null);
	return value;
}

/** @param {Manager} manager */
function sessionFile(manager) {
	return required(manager.getSessionFile());
}

function lastSend() {
	return required(state.sends.at(-1));
}

/** @param {string} agentId */
function createdAgent(agentId) {
	return required(state.created.find((agent) => agent.agentId === agentId));
}

/** @param {AgentMessage[]} messages */
function finalAssistant(messages) {
	const message = required(messages.at(-1));
	assert.equal(message.role, "assistant");
	return message;
}

/** @param {NativeSession} session */
function assertStopped(session) {
	const message = finalAssistant(session.messages);
	assert.equal(message.stopReason, "stop", message.errorMessage);
}

/** @param {SessionEntry[]} entries */
function lastAssistantEntry(entries) {
	const entry = required(entries.findLast((e) => e.type === "message" && e.message.role === "assistant"));
	assert.equal(entry.type, "message");
	assert.equal(entry.message.role, "assistant");
	return entry.message;
}

/** @param {SessionEntry[]} entries */
function firstUserId(entries) {
	return required(entries.find((entry) => entry.type === "message" && entry.message.role === "user")).id;
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** @param {unknown} value */
function record(value) {
	assert.ok(isRecord(value));
	return value;
}

/** @param {unknown} value */
function records(value) {
	assert.ok(Array.isArray(value));
	return value.map(record);
}

/** @param {string} path */
async function readJsonLines(path) {
	return (await readFile(path, "utf8"))
		.trim()
		.split("\n")
		.map((line) => record(JSON.parse(line)));
}

/**
 * @param {SessionEntry[]} entries
 * @param {string} customType
 */
function customData(entries, customType) {
	return entries.flatMap((e) => (e.type === "custom" && e.customType === customType ? [record(e.data)] : []));
}

/** @param {Manager} manager */
function capabilityNotices(manager) {
	return customData(manager.getEntries(), "pi-cursor-sdk:capability-notice");
}

/** @returns {PromiseWithResolvers<void>} */
function deferred() {
	return Promise.withResolvers();
}

async function bootstrapCapture() {
	const proof = process.env["PI_CURSOR_BOOTSTRAP_PROOF_DIR"];
	const capture =
		proof === undefined || proof === ""
			? undefined
			: record(JSON.parse(await readFile(join(proof, "sdk-capture-ansi.json"), "utf8")));
	const plugin =
		capture?.["plugin"] ??
		"[local-plugins-bootstrap] loadUserLocalPlugin outside rejected: symlink target /outside is outside /local-root {}\n";
	const parser =
		capture?.["parserWarning"] ??
		"shell-parser: tree-sitter natives are unavailable in this artifact; shell command analysis degrades to parsingFailed";
	assert.ok(typeof plugin === "string");
	assert.ok(typeof parser === "string");
	return { plugin, parser, capture };
}

/**
 * Preserve identity for comparisons and restoration. Invoke only on the original owner.
 * @template T
 * @template {keyof T} K
 * @param {T} owner
 * @param {K} key
 */
function methodReference(owner, key) {
	return owner[key];
}

test(
	"working sessions keep an armed CLI force but not a consumed force or a corrected invalid mode",
	{ timeout: 60000 },
	async (t) => {
		await concurrentFixture(t, async ({ root, create }) => {
			const probe = join(root, "flag-probe.mjs");
			await writeFile(
				probe,
				`export default function(pi) {
      pi.registerFlag("fixture-can-reset", { type: "boolean", default: typeof pi.resetFlag === "function" });
    }`,
			);
			const { session, manager, cwd } = await create("flag-owner", {
				flags: { "cursor-local-force": true, "cursor-mode": "review", "cursor-no-fast": true },
				beforeExtensions: [probe],
			});
			if (
				session.extensionRunner.getFlagValues().get("fixture-can-reset") !== true ||
				!supportsWorkingSession(session)
			) {
				t.skip("Host has no working-session flag reset");
				return;
			}
			const capture = async () => {
				const hold = await session.acquireWorkingSession({ boundary: "settled" });
				try {
					hold.assertHeld();
					return hold.state;
				} finally {
					await hold.release();
				}
			};
			await session.prompt("/cursor-mode plan");
			const before = new Map((await capture()).flags);
			assert.equal(before.get("cursor-mode"), "");
			assert.equal(before.get("cursor-local-force"), true);
			await session.prompt("consume the CLI force");
			assertStopped(session);
			assert.equal(lastSend().force, true);
			const workingSession = await capture();
			const after = new Map(workingSession.flags);
			assert.equal(after.get("cursor-local-force"), false);
			assert.equal(after.get("cursor-no-fast"), true);
			/** @type {import("@earendil-works/pi-coding-agent").CreateAgentSessionOptions & {workingSession: WorkingSession}} */
			const options = { workingSession };
			const { session: restored } = await createAgentSession(options);
			try {
				await restored.bindExtensions({ mode: "rpc" });
				await restored.prompt("continue after restore");
				assertStopped(restored);
				assert.equal(lastSend().force, undefined);
				assert.equal(lastSend().mode, "plan");
			} finally {
				await restored.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				await disposeSession(restored);
			}
			const fresh = await create("new-owner", {
				cwd,
				manager: SessionManager.open(sessionFile(manager)),
				flags: { "cursor-local-force": true },
			});
			await fresh.session.prompt("new explicit request on the same journal");
			assertStopped(fresh.session);
			assert.equal(lastSend().force, true);
		});
	},
);

// Capture beneath the process-owned sink by installing before extension
// initialization. Keep capture installed until all fixture sessions shut down.
/**
 * @typedef {(error?: Error | null) => void} WriteCallback
 * @typedef {(bytes: string | Uint8Array, encoding?: BufferEncoding | WriteCallback, callback?: WriteCallback) => boolean} Write
 * @param {(output: {collect: Write; retained: string[]}) => Promise<void>} run
 */
async function captureNativeOutput(run) {
	const stdout = methodReference(process.stdout, "write");
	const stderr = methodReference(process.stderr, "write");
	/** @type {string[]} */
	const retained = [];
	/** @type {Write} */
	const collect = (bytes, encoding, callback) => {
		const buffer = typeof bytes === "string" ? Buffer.from(bytes, "utf8") : Buffer.from(bytes);
		retained.push(buffer.toString());
		(typeof encoding === "function" ? encoding : callback)?.();
		return true;
	};
	// Node's test worker also writes binary reporter frames here, including prior failures.
	/** @type {Write} */
	const write = (bytes, encoding, callback) => {
		if (typeof bytes !== "string" && !isUtf8(bytes)) {
			if (typeof encoding === "function") {
				return stdout.call(process.stdout, bytes, undefined, encoding);
			}
			return stdout.call(process.stdout, bytes, encoding, callback);
		}
		return collect(bytes, encoding, callback);
	};
	process.stdout.write = write;
	process.stderr.write = collect;
	try {
		await run({ collect, retained });
	} finally {
		process.stdout.write = stdout;
		process.stderr.write = stderr;
	}
}

test(
	"registered Cursor provider preserves native bridge, replay, usage, queues, tree, compaction, abort and reload",
	{ timeout: 60000 },
	async (t) => {
		const root = await mkdtemp(join(tmpdir(), "cursor-native-flow-"));
		const agentDir = join(root, "agent");
		await mkdir(agentDir);
		await seedOfflineCatalog(agentDir);
		const previousEnv = { ...process.env };
		Object.assign(process.env, {
			PI_CODING_AGENT_DIR: agentDir,
			PI_OFFLINE: "1",
			PI_CURSOR_SETTING_SOURCES: "none",
			CURSOR_API_KEY: "offline-fixture-only",
			PI_CURSOR_NATIVE_TOOL_DISPLAY: "1",
			PI_CURSOR_ASK_QUESTION: "0",
			PI_CURSOR_LOCAL_RESUME: "0",
		});
		const settingsManager = SettingsManager.inMemory({
			defaultTools: ["fixture_bridge", "read"],
			compaction: { enabled: false, keepRecentTokens: 1 },
			retry: { enabled: false },
		});
		const loader = new DefaultResourceLoader({
			cwd: root,
			agentDir,
			settingsManager,
			noExtensions: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			noContextFiles: true,
			additionalExtensionPaths: [fileURLToPath(new URL("../", import.meta.url))],
			systemPromptOverride: () => "NATIVE_CURSOR_FLOW_SYSTEM",
		});
		/** @type {NativeSession | undefined} */
		let session;
		let fetchCalls = 0;
		const originalFetch = globalThis.fetch;
		// Allow only the extension-owned loopback MCP transport.
		globalThis.fetch = (input, options) => {
			const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
			assert.equal(url.hostname, "127.0.0.1", "offline native flow must not access external services");
			fetchCalls++;
			return originalFetch(input, options);
		};
		try {
			await loader.reload();
			assert.deepEqual(loader.getExtensions().errors, []);
			const runtime = await ModelRuntime.create({
				credentials: new InMemoryCredentialStore(),
				modelsPath: null,
				modelsStorePath: join(root, "models.json"),
				allowModelNetwork: false,
			});
			// Binding installs the real extension's provider before selecting its model.
			const manager = SessionManager.create(root, join(root, "sessions"));
			let bridgeCalls = 0;
			({ session } = await createAgentSession({
				cwd: root,
				agentDir,
				resourceLoader: loader,
				modelRuntime: runtime,
				sessionManager: manager,
				settingsManager,
				customTools: [
					{
						name: "fixture_bridge",
						label: "Fixture bridge",
						description: "Offline bridge fixture",
						parameters: Type.Object({ value: Type.String() }),
						execute: async (_id, args) => {
							bridgeCalls++;
							assert.ok(isRecord(args) && typeof args["value"] === "string");
							return { content: [{ type: "text", text: args["value"] }], details: {} };
						},
					},
				],
			}));
			/** @type {unknown[]} */
			const errors = [];
			await session.bindExtensions({ mode: "rpc", onError: (error) => errors.push(error) });
			const model = runtime.getModel("cursor", "fixture");
			assert.ok(model);
			await session.setModel(model);
			assert.deepEqual(errors, []);
			await session.prompt("BRIDGE_FIXTURE REPLAY_FIXTURE");
			assert.equal(
				bridgeCalls,
				1,
				JSON.stringify({
					errors,
					assistantMessages: session.messages.filter((message) => message.role === "assistant"),
				}),
			);
			assert.ok(fetchCalls > 0);
			assert.ok(state.bridgeCatalog.includes("pi__fixture_bridge"));
			assert.equal(record(state.bridgeResults[0])["isError"], undefined);
			assert.equal(state.created.length, 1, "bridge and native replay must drain the same Cursor agent/run");
			let entries = manager.getEntries();
			const results = entries.flatMap((entry) =>
				entry.type === "message" && entry.message.role === "toolResult" ? [entry.message] : [],
			);
			assert.equal(state.bridgeResults.length, 1);
			assert.deepEqual(
				results.map((result) => result.toolName).sort((a, b) => a.localeCompare(b)),
				["fixture_bridge", "read"],
				"SDK bridge echoes must not create extra results or replay cards",
			);
			assert.ok(results.some((result) => result.toolName === "fixture_bridge" && !result.isError));
			assert.ok(
				results.some(
					(result) =>
						result.toolName === "read" &&
						!result.isError &&
						result.content.some((block) => block.type === "text" && block.text.includes("recorded offline read")),
				),
				JSON.stringify({
					active: session.getActiveToolNames(),
					tools: session.getAllTools().map((tool) => tool.name),
					results,
					errors,
				}),
			);
			await assert.rejects(readFile(join(root, "never-read.txt")), { code: "ENOENT" });
			// The SDK finished with text behind the replayed read: replay must not end Pi's loop before that answer.
			const finalTurn = finalAssistant(session.messages);
			assert.equal(finalTurn.stopReason, "stop", JSON.stringify(finalTurn));
			assert.match(
				finalTurn.content.map((block) => (block.type === "text" ? block.text : "")).join(""),
				/OFFLINE_CURSOR_DONE_1/,
			);
			const firstSend = required(state.sends[0]).message.text;
			assert.match(firstSend, /NATIVE_CURSOR_FLOW_SYSTEM/);
			await session.prompt("incremental followup");
			assert.equal(state.created.length, 1);
			assert.doesNotMatch(lastSend().message.text, /NATIVE_CURSOR_FLOW_SYSTEM/);
			assert.match(lastSend().message.text, /incremental followup/);
			entries = manager.getEntries();
			const usage = lastAssistantEntry(entries).usage;
			assert.equal(usage.input, 7);
			assert.equal(usage.cacheRead, 3);
			assert.equal(usage.output, 2);
			assert.equal(usage.totalTokens, 12);
			const branchTarget = firstUserId(entries);
			// Esc while a replayed read executes leaves that SDK run pending on the branch the tree then leaves.
			/** @type {{aborting?: Promise<void>}} */
			const replay = {};
			const current = session;
			const unsubscribeAbort = session.subscribe((event) => {
				if (event.type === "tool_execution_start" && replay.aborting === undefined) {
					replay.aborting = current.abort();
				}
			});
			await session.prompt("REPLAY_FIXTURE before tree");
			await replay.aborting;
			unsubscribeAbort();
			const sendsBeforeTree = state.sends.length;
			await session.navigateTree(branchTarget, { summarize: false });
			await session.prompt("after tree");
			assert.equal(
				state.sends.length,
				sendsBeforeTree + 1,
				"the request after tree navigation is sent, not answered by the run left on the old branch",
			);
			assert.equal([...lastSend().message.text.matchAll(/(?:^|\n)User: ([^\n]*)/g)].at(-1)?.[1], "after tree");
			const afterTree = lastAssistantEntry(SessionManager.open(sessionFile(manager)).getBranch());
			assert.deepEqual(
				afterTree.content.filter((block) => block.type === "text").map((block) => block.text),
				[`OFFLINE_CURSOR_DONE_${state.sends.length}`],
			);
			assert.equal(state.created.length, 2);
			await session.prompt("before compaction");
			const compaction = await session.compact();
			assert.ok(compaction.summary.includes("OFFLINE_CURSOR_DONE"));
			assert.ok(manager.getEntries().some((entry) => entry.type === "compaction"));
			await session.prompt("after compaction");
			assert.match(lastSend().message.text, /NATIVE_CURSOR_FLOW_SYSTEM/);
			const running = session.prompt("CANCEL_FIXTURE");
			while (!lastSend().message.text.includes("CANCEL_FIXTURE")) {
				await delay(10, undefined, { signal: t.signal });
			}
			await session.steer("queued request boundary");
			assert.deepEqual(session.getSteeringMessages(), ["queued request boundary"]);
			await session.abort();
			await running;
			assert.ok(state.cancelled.length > 0);
			// Preserve the queued input until the next ordinary request boundary.
			await session.prompt("resume after abort");
			assert.match(lastSend().message.text, /queued request boundary/);
			const persisted = await readFile(sessionFile(manager), "utf8");
			assert.match(persisted, /cursor-sdk-agent-lineage/);
			assert.match(persisted, /"type":"compaction"/);
			assert.match(persisted, /queued request boundary/);
			const beforeReload = state.created.length;
			await session.reload();
			await session.prompt("after reload");
			assert.ok(state.created.length > beforeReload);
			assert.ok(state.disposed.length > 0);
			assert.deepEqual(errors, []);
			await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			assert.equal(state.disposed.length, state.created.length);
			assert.ok(state.stores.every((store) => store.disposed === true));
		} finally {
			if (session) {
				await session.abort();
				await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				await disposeSession(session);
			}
			globalThis.fetch = originalFetch;
			for (const key of Object.keys(process.env)) {
				if (!(key in previousEnv)) {
					delete process.env[key];
				}
			}
			Object.assign(process.env, previousEnv);
			await rm(root, { recursive: true, force: true });
		}
	},
);

test(
	"native request receipts route bounded capability notices only to their owning persisted session",
	{ timeout: 30000 },
	async (t) => {
		await captureNativeOutput(({ retained }) =>
			concurrentFixture(t, async ({ create }) => {
				const a = await create("notice-owner"),
					b = await create("notice-sibling");
				const { plugin, parser } = await bootstrapCapture();
				state.outputByCwd.set(a.cwd, [{ stream: "stderr", bytes: plugin + plugin + parser + "\n" }]);
				await Promise.all([a.session.prompt("notice owner request"), b.session.prompt("notice sibling request")]);
				const persisted = await readFile(sessionFile(a.manager), "utf8");
				const notices = capabilityNotices(a.manager);
				assert.deepEqual(
					notices.map((e) => e["kind"]),
					["outsidePlugin", "parserUnavailable"],
				);
				assert.ok(notices.every((e) => typeof e["message"] === "string" && e["message"].length < 200));
				assert.doesNotMatch(
					persisted,
					/symlink target|\/outside|local-root|managed_skills|natives are unavailable in this artifact/,
				);
				assert.doesNotMatch(await readFile(sessionFile(b.manager), "utf8"), /capability-notice/);
				assert.match(retained.join(""), /Cursor skipped a local plugin/);
				assert.match(retained.join(""), /Cursor shell analysis is degraded/);
				assert.doesNotMatch(retained.join(""), /local-plugins-bootstrap|managed_skills|shell-parser:/);
				await a.session.prompt("after notices");
				assert.doesNotMatch(lastSend().message.text, /Cursor skipped a local plugin|Cursor shell analysis is degraded/);
				await retainNativeEvidence("native-notice-owner", a.manager, a.cwd);
				await retainNativeEvidence("native-notice-sibling", b.manager, b.cwd);
			}),
		);
	},
);

test(
	"one process sink spans actual Pi reload awaits and keeps post-reload notices request-owned",
	{ timeout: 60000 },
	async (t) => {
		await captureNativeOutput(({ retained }) =>
			concurrentFixture(t, async ({ create }) => {
				const owner = await create("reload-output");
				const sink = methodReference(process.stderr, "write");
				const loader = owner.session.resourceLoader;
				const reload = methodReference(loader, "reload");
				let gapObserved = false;
				loader.reload = async function (...args) {
					// AgentSession.reload has shut down/inactivated the old runtime here,
					// but has not constructed or started the replacement extension runtime.
					await nextTick();
					gapObserved = true;
					process.stdout.write("12:34:56.789 INFO  LocalCursorRulesService load completed\n");
					return reload.apply(this, args);
				};
				try {
					await owner.session.reload();
				} finally {
					loader.reload = reload;
				}
				assert.equal(gapObserved, true);
				assert.equal(
					methodReference(process.stderr, "write"),
					sink,
					"actual reloaded extension shares the original process sink",
				);
				assert.doesNotMatch(retained.join(""), /LocalCursorRulesService load completed/);
				const plugin =
					"[local-plugins-bootstrap] loadUserLocalPlugin outside rejected: symlink target /outside is outside /local-root {}\n";
				const parser =
					"shell-parser: tree-sitter natives are unavailable in this artifact; shell command analysis degrades to parsingFailed";
				state.outputByCwd.set(owner.cwd, [{ stream: "stderr", bytes: plugin + parser + "\n" }]);
				await owner.session.prompt("notices after actual extension reload");
				const notices = capabilityNotices(owner.manager);
				assert.deepEqual(
					notices.map((e) => e["kind"]),
					["outsidePlugin", "parserUnavailable"],
				);
				assert.doesNotMatch(retained.join(""), /local-plugins-bootstrap|shell-parser:/);
				assert.match(retained.join(""), /Cursor skipped a local plugin/);
				loader.reload = async () => {
					await nextTick();
					process.stdout.write("12:34:56.789 INFO  AgentSkillsCursorRulesService load completed\n");
					throw new Error("offline reload failure");
				};
				try {
					await assert.rejects(owner.session.reload(), /offline reload failure/);
				} finally {
					loader.reload = reload;
				}
				assert.equal(
					methodReference(process.stderr, "write"),
					sink,
					"failed reload without a replacement startup keeps the process sink",
				);
				process.stderr.write("[hooks] unrelated reload failure remains visible\n");
				assert.doesNotMatch(retained.join(""), /Service load completed/);
				assert.match(retained.join(""), /unrelated reload failure remains visible/);
			}),
		);
	},
);

for (const runtime of ["local", "cloud"]) {
	test(
		`real ${runtime} fork inheriting a pending bridge result cannot drain, block or dispose its parent`,
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ root, create }) => {
				const key = Symbol.for("cursor-native-fork-pause");
				const pause = join(root, "fork-pause.mjs");
				await writeFile(
					pause,
					`export default function(pi) { let paused = false;
        pi.on("before_provider_headers", async (_event, ctx) => {
          if (!paused && ctx.sessionManager.getBranch().some(e => e.type === "message" && e.message.role === "toolResult")) {
            paused = true; await globalThis[Symbol.for("cursor-native-fork-pause")]();
          }
        }); }`,
				);
				/** @type {{duringChild?: {child: Awaited<ReturnType<typeof create>>, parentAgent: string, results: number, cancelled: number, disposed: boolean}}} */
				const fork = {};
				const parent = await create("fork-parent", { afterExtensions: [pause] });
				const before = { results: state.bridgeResults.length, cancelled: state.cancelled.length };
				const pauseFork = async () => {
					const parentAgent = lastSend().agentId;
					const manager = SessionManager.forkFrom(
						sessionFile(parent.manager),
						join(root, "fork-child"),
						join(root, "sessions"),
					);
					const child = await create("fork-child", {
						manager,
						flags:
							runtime === "cloud"
								? {
										"cursor-runtime": "cloud",
										"cursor-cloud-ack": true,
										"cursor-cloud-context": "fresh",
										"cursor-cloud-allow-local-state": true,
									}
								: {},
					});
					assert.ok(
						manager.getBranch().some((e) => e.type === "message" && e.message.role === "toolResult"),
						"fork carries the real parent's completed Pi tool result",
					);
					await child.session.prompt("child fork continuation");
					fork.duringChild = {
						child,
						parentAgent,
						results: state.bridgeResults.length,
						cancelled: state.cancelled.length,
						disposed: state.disposed.includes(parentAgent),
					};
				};
				Object.assign(globalThis, { [key]: pauseFork });
				try {
					await parent.session.prompt("BRIDGE_FIXTURE");
					const { duringChild } = fork;
					assert.ok(duringChild, "native callback ran between Pi result and Cursor continuation");
					const { child } = duringChild;
					assert.equal(duringChild.results, before.results, "child must not resolve the parent's pending bridge call");
					assert.equal(duringChild.cancelled, before.cancelled);
					assert.equal(duringChild.disposed, false);
					assertStopped(child.session);
					assertStopped(parent.session);
					assert.equal(state.bridgeResults.length, before.results + 1, "parent itself resolves its pending result");
					await parent.session.prompt("parent keeps its original pool");
					assert.equal(lastSend().agentId, duringChild.parentAgent);
					for (const owner of runtime === "local" ? [parent, child] : [parent]) {
						const agents = state.created.filter((e) => e.options.local?.cwd === owner.cwd);
						assert.equal(agents.length, 1);
						assert.match(await readFile(sessionFile(owner.manager), "utf8"), new RegExp(required(agents[0]).agentId));
					}
					if (runtime === "cloud") {
						const cloudSend = required(state.sends.findLast((e) => e.agentId.startsWith("bc-")));
						const cloudAgent = createdAgent(cloudSend.agentId);
						assert.ok(Boolean(cloudAgent.options.cloud));
						assert.match(await readFile(sessionFile(child.manager), "utf8"), new RegExp(cloudAgent.agentId));
						assert.ok(
							(await cloudJournal(child.manager)).every((e) => e["sessionFile"] === sessionFile(child.manager)),
						);
					}
				} finally {
					Reflect.deleteProperty(globalThis, key);
				}
			});
		},
	);
}

/**
 * @param {import("@earendil-works/pi-ai").ToolCall} toolCall
 * @returns {import("@earendil-works/pi-agent-core").StreamFn}
 */
function modelToolStream(toolCall) {
	let sent = false;
	return (model) => {
		const stopReason = sent ? "stop" : "toolUse";
		/** @type {AssistantMessage} */
		const message = {
			role: "assistant",
			api: model.api,
			provider: model.provider,
			model: model.id,
			content: sent ? [{ type: "text", text: "adversary complete" }] : [toolCall],
			stopReason,
			timestamp: Date.now(),
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
		};
		sent = true;
		const stream = createAssistantMessageEventStream();
		stream.push({ type: "done", reason: stopReason, message });
		stream.end(message);
		return stream;
	};
}

for (const attack of ["foreign owner", "wrong tool"]) {
	test(
		`public Pi scheduler rejects ${attack} delivery of a real pending Cursor replay ID`,
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ root, create }) => {
				const key = Symbol.for("cursor-native-replay-pause");
				const pause = join(root, "replay-pause.mjs");
				await writeFile(
					pause,
					`export default function(pi) {
        pi.on("tool_call", async event => {
          if (event.toolName === "read" && event.toolCallId.startsWith("cursor-replay-"))
            await globalThis[Symbol.for("cursor-native-replay-pause")](event.toolCallId);
        }); }`,
				);
				const a = await create("replay-A", { afterExtensions: [pause] });
				const b = await create("replay-B");
				await writeFile(join(b.cwd, "native-fallback.txt"), "B filesystem must not be read");
				const marker = join(a.cwd, "wrong-tool-side-effect");
				/** @type {{actualId?: string; rejected?: AgentMessage | undefined}} */
				const delivery = {};
				const pauseReplay = async (/** @type {string} */ id) => {
					delivery.actualId = id;
					if (attack === "foreign owner") {
						const originalStream = b.session.agent.streamFunction;
						b.session.agent.streamFunction = modelToolStream({
							type: "toolCall",
							id,
							name: "read",
							arguments: { path: "native-fallback.txt" },
						});
						try {
							await b.session.prompt("untrusted model presents A replay id");
							delivery.rejected = b.session.messages.findLast((m) => m.role === "toolResult" && m.toolCallId === id);
						} finally {
							b.session.agent.streamFunction = originalStream;
						}
					} else {
						const agent = new PiAgent({
							initialState: { model: required(a.session.model), tools: a.session.agent.state.tools },
							streamFn: modelToolStream({
								type: "toolCall",
								id,
								name: "bash",
								arguments: { command: "printf forbidden > wrong-tool-side-effect" },
							}),
						});
						await agent.prompt("untrusted model presents read replay id as bash");
						delivery.rejected = agent.state.messages.findLast((m) => m.role === "toolResult" && m.toolCallId === id);
					}
				};
				Object.assign(globalThis, { [key]: pauseReplay });
				try {
					await a.session.prompt("REPLAY_FIXTURE");
					const { actualId, rejected } = delivery;
					assert.ok(
						actualId !== undefined && actualId !== "",
						"ID comes from A's SDK completion and actual Pi tool_call, not a fabricated receipt",
					);
					assert.ok(rejected);
					assert.equal(rejected.role, "toolResult");
					assert.equal(rejected.isError, true, JSON.stringify(rejected));
					assert.doesNotMatch(JSON.stringify(rejected.content), /recorded offline read|B filesystem must not be read/);
					await assert.rejects(readFile(marker), { code: "ENOENT" });
					const rightful = a.manager
						.getEntries()
						.flatMap((e) => (e.type === "message" && e.message.role === "toolResult" ? [e.message] : []))
						.find((message) => message.toolCallId === actualId);
					assert.ok(rightful !== undefined && !rightful.isError, JSON.stringify(rightful));
					assert.match(
						JSON.stringify(rightful.content),
						/recorded offline read/,
						"denied delivery leaves A's result available",
					);
					await assert.rejects(readFile(join(a.cwd, "never-read.txt")), { code: "ENOENT" });
					if (attack === "foreign owner") {
						const originalStream = b.session.agent.streamFunction;
						b.session.agent.streamFunction = modelToolStream({
							type: "toolCall",
							id: "ordinary-native-read",
							name: "read",
							arguments: { path: "native-fallback.txt" },
						});
						try {
							await b.session.prompt("ordinary native read");
						} finally {
							b.session.agent.streamFunction = originalStream;
						}
						const ordinary = b.session.messages.findLast(
							(m) => m.role === "toolResult" && m.toolCallId === "ordinary-native-read",
						);
						assert.ok(ordinary?.role === "toolResult" && !ordinary.isError);
						assert.match(JSON.stringify(ordinary.content), /B filesystem must not be read/);
					}
				} finally {
					Reflect.deleteProperty(globalThis, key);
				}
			});
		},
	);
}

const offlineCloudAgent = "bc-00000000-0000-0000-0000-000000000234";
/** @param {Manager} manager */
function appendCloudRecord(manager) {
	return manager.appendCustomEntry(CLOUD_LIFECYCLE_ENTRY_TYPE, {
		action: "record",
		runtime: "cloud",
		agentId: offlineCloudAgent,
		timestamp: new Date().toISOString(),
	});
}
/** @param {Manager} manager */
async function cloudJournal(manager) {
	const directory = dirname(sessionFile(manager));
	const paths = (await readdir(directory)).filter(
		(p) => p.startsWith(CLOUD_LIFECYCLE_JOURNAL_PREFIX) && p.endsWith(".journal"),
	);
	const entries = [];
	for (const path of paths) {
		entries.push(...(await readJsonLines(join(directory, path))));
	}
	return entries.filter((entry) => entry["sessionId"] === manager.getSessionId());
}

test(
	"owning public manager cannot acquire Cloud delete authority by switching branches during auth",
	{ timeout: 60000 },
	async (t) => {
		await concurrentFixture(t, async ({ create }) => {
			const a = await create("cloud-auth");
			await a.session.prompt("persist original branch");
			const originalLeaf = required(a.manager.getLeafId());
			const targetLeaf = appendCloudRecord(a.manager);
			a.manager.branch(originalLeaf);
			const entered = deferred();
			/** @type {PromiseWithResolvers<string>} */
			const auth = Promise.withResolvers();
			const registry = a.session.extensionRunner.getModelRegistry();
			registry.getApiKeyForProvider = () => {
				entered.resolve();
				return auth.promise;
			};
			const before = state.cloudMutations.length;
			const command = a.session.prompt(`/cursor-cloud delete ${offlineCloudAgent} --yes`);
			await entered.promise;
			a.manager.branch(targetLeaf);
			auth.resolve("offline-fixture-only");
			await command;
			assert.equal(
				state.cloudMutations.length,
				before,
				"unrecorded originating branch cannot borrow the newly selected branch's authority",
			);
			assert.deepEqual(await cloudJournal(a.manager), [], "no destructive intent after authority changed");
		});
	},
);

for (const transition of ["branch", "reload", "shutdown"]) {
	test(
		`Cloud SDK completion survives owning ${transition} in the original durable journal`,
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				const a = await create(`cloud-${transition}`);
				await a.session.prompt("persist cloud command owner");
				const originalLeaf = required(a.manager.getLeafId());
				const recordLeaf = appendCloudRecord(a.manager);
				const entered = deferred();
				const release = deferred();
				state.cloudMutationWait = { entered, release };
				const before = state.cloudMutations.length;
				const command = a.session.prompt(`/cursor-cloud delete ${offlineCloudAgent} --yes`);
				await entered.promise;
				const postStartLeaf = a.manager.getLeafId();
				const intent = required((await cloudJournal(a.manager)).at(-1));
				assert.equal(intent["action"], "delete_intent");
				assert.equal(intent["anchorEntryId"], recordLeaf);
				if (transition === "branch") {
					a.manager.branch(originalLeaf);
				} else if (transition === "reload") {
					await a.session.reload();
				} else {
					await a.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				}
				const selectedLeaf = a.manager.getLeafId();
				release.resolve();
				await command;
				const journal = await cloudJournal(a.manager);
				assert.deepEqual(
					journal.map((e) => e["action"]),
					["delete_intent", "delete"],
				);
				assert.equal(
					required(journal.at(-1))["anchorEntryId"],
					postStartLeaf,
					"completion retains its original post-start anchor",
				);
				assert.ok(journal.every((e) => e["sessionFile"] === sessionFile(a.manager)));
				assert.equal(state.cloudMutations.length, before + 1);
				assert.equal(a.manager.getLeafId(), selectedLeaf, "no mirror into the replacement/current branch");
			});
		},
	);
}

test(
	"real parent bridge tool launches a child before parent turn_end without journal/pool bleed",
	{ timeout: 60000 },
	async (t) => {
		await concurrentFixture(t, async ({ create }) => {
			let parentTurnEnded = false;
			/** @type {{ child?: Awaited<ReturnType<typeof create>>, childResult?: AssistantMessage }} */
			const launched = {};
			const parent = await create("parent", {
				tool: async () => {
					assert.equal(parentTurnEnded, false, "host tools execute inside the parent turn");
					const child = await create("child");
					launched.child = child;
					await child.session.prompt("child owned request");
					launched.childResult = lastAssistantEntry(child.manager.getEntries());
					return { content: [{ type: "text", text: "child complete" }], details: {} };
				},
			});
			parent.session.subscribe((event) => {
				if (event.type === "turn_end") {
					parentTurnEnded = true;
				}
			});
			await parent.session.prompt("BRIDGE_FIXTURE");
			const { child, childResult } = launched;
			assert.ok(child);
			assert.ok(childResult);
			assert.equal(childResult.stopReason, "stop", childResult.errorMessage);
			for (const owner of [parent, child]) {
				const lineage = customData(owner.manager.getEntries(), "cursor-sdk-agent-lineage");
				assert.ok(lineage.length > 0);
				assert.ok(
					lineage.every((entry) => entry["scopeKey"] === sessionFile(owner.manager) && entry["cwd"] === owner.cwd),
				);
				const agents = state.created.filter((entry) => entry.options.local?.cwd === owner.cwd);
				assert.equal(agents.length, 1);
				assert.ok(state.stores.some((store) => "workspaceRef" in store && store.workspaceRef === owner.cwd));
				assert.ok((await readFile(sessionFile(owner.manager), "utf8")).includes(required(agents[0]).agentId));
			}
			await parent.session.prompt("parent followup");
			assert.equal(state.created.filter((entry) => entry.options.local?.cwd === parent.cwd).length, 1);
		});
	},
);

for (const cleanup of ["answer", "abort", "shutdown", "deadline"]) {
	const title =
		cleanup === "answer"
			? "real deferred bridged question survives idle abandonment and resumes the same SDK run"
			: `real pending bridge work still cleans up exactly once on ${cleanup}`;
	test(title, { timeout: 60000 }, async (t) => {
		await captureNativeOutput(({ collect, retained }) =>
			concurrentFixture(t, async ({ create }) => {
				process.env["PI_CURSOR_LIVE_RUN_IDLE_DISPOSE_MS"] = "20";
				if (cleanup === "deadline") {
					process.env["PI_CURSOR_PI_BRIDGE_CALL_TIMEOUT_MS"] = "500";
				}
				const entered = deferred();
				const answer = deferred();
				let actualToolCallId;
				let executionAborts = 0;
				const owner = await create(`pending-${cleanup}`, {
					tool: async (id, _args, signal) => {
						actualToolCallId = id;
						const abort = () => {
							executionAborts++;
							answer.reject(new Error("owned execution aborted"));
						};
						assert.ok(signal);
						signal.addEventListener("abort", abort, { once: true });
						entered.resolve();
						try {
							await answer.promise;
						} finally {
							signal.removeEventListener("abort", abort);
						}
						return { content: [{ type: "text", text: "delayed owned answer" }], details: {} };
					},
				});
				// ctx.abort() reaches Pi through session.abort(); the user abort below calls the original directly.
				const userAbort = owner.session.abort.bind(owner.session);
				const extensionAbortRequests = t.mock.method(owner.session, "abort").mock;
				const before = { sends: state.sends.length, results: state.bridgeResults.length };
				const outputReady = deferred(),
					outputEmitted = deferred();
				const { plugin, parser, capture } = await bootstrapCapture();
				/** @type {import("./fixtures/native-cursor-sdk.mjs").FixtureOutputChunk[]} */
				const bytes = [{ stream: "stderr", bytes: plugin + plugin + parser + "\n" }];
				if (capture !== undefined) {
					assert.ok(typeof capture["inventory"] === "string");
					bytes.push({ stream: "stdout", bytes: capture["inventory"] });
				}
				state.waitOutputByCwd.set(owner.cwd, {
					ready: outputReady.promise,
					emitted: outputEmitted.resolve,
					bytes,
				});
				const running = owner.session.prompt("BRIDGE_FIXTURE");
				try {
					await entered.promise;
					const liveSink = methodReference(process.stderr, "write");
					assert.notEqual(liveSink, collect, "sink lease survives the actual Pi tool-use stream ending");
					outputReady.resolve();
					await outputEmitted.promise; // fixture run.wait is still deferred on the real pending bridge
					assert.equal(
						methodReference(process.stderr, "write"),
						liveSink,
						"diagnostic uses the same lease, not a replacement",
					);
					assert.doesNotMatch(retained.join(""), /local-plugins-bootstrap|managed_skills|shell-parser:/);
					assert.match(retained.join(""), /Cursor skipped a local plugin/);
					assert.match(retained.join(""), /Cursor shell analysis is degraded/);
					const send = required(state.sends[before.sends]);
					if (cleanup !== "deadline") {
						await delay(80, undefined, { signal: t.signal });
						assert.equal(state.cancelled.includes(send.runId), false, "pending Pi execution is not idle abandonment");
						assert.equal(state.disposed.includes(send.agentId), false);
						assert.equal(state.bridgeResults.length, before.results);
					}
					if (cleanup === "answer") {
						answer.resolve();
					} else if (cleanup === "abort") {
						await userAbort();
					} else if (cleanup === "shutdown") {
						await owner.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
					}
					await running;
					assert.equal(state.sends.length, before.sends + 1, "no fresh SDK send for continuation or cleanup");
					if (cleanup === "answer") {
						assert.equal(executionAborts, 0);
						assert.equal(extensionAbortRequests.callCount(), 0);
						assert.equal(state.bridgeResults.length, before.results + 1);
						assert.deepEqual(record(state.bridgeResults.at(-1))["content"], [
							{ type: "text", text: "delayed owned answer" },
						]);
						assertStopped(owner.session);
						const persisted = await readJsonLines(sessionFile(owner.manager));
						const messages = persisted.filter((e) => e["type"] === "message").map((e) => record(e["message"]));
						const calls = messages
							.filter((message) => message["role"] === "assistant")
							.flatMap((message) => records(message["content"]).filter((c) => c["type"] === "toolCall"));
						const results = messages.filter((message) => message["role"] === "toolResult");
						assert.equal(calls.length, 1);
						assert.equal(required(calls[0])["id"], actualToolCallId);
						assert.equal(results.length, 1);
						assert.equal(required(results[0])["toolCallId"], actualToolCallId);
						assert.equal(required(results[0])["isError"], false);
						assert.match(JSON.stringify(required(results[0])["content"]), /delayed owned answer/);
						assert.equal(state.created.filter((e) => e.options.local?.cwd === owner.cwd).length, 1);
						assert.ok(
							persisted.some(
								(e) =>
									e["type"] === "custom" &&
									e["customType"] === "cursor-sdk-agent-lineage" &&
									record(e["data"])["agentId"] === send.agentId,
							),
						);
						const facts = persisted
							.filter((e) => e["type"] === "custom" && e["customType"] === "pi-cursor-sdk:usage-v1")
							.map((e) => record(e["data"]));
						assert.ok(
							facts.some(
								(fact) =>
									fact["kind"] === "run" &&
									fact["runId"] === send.runId &&
									record(fact["origin"])["sessionFile"] === sessionFile(owner.manager),
							),
						);
						assert.ok(facts.some((fact) => fact["kind"] === "terminal" && fact["status"] === "success"));
					} else {
						// SDK/MCP completion and its existing fail-closed finalizer are asynchronous.
						while (!state.disposed.includes(send.agentId)) {
							await delay(5, undefined, { signal: t.signal });
						}
						assert.equal(executionAborts, 1);
						assert.equal(extensionAbortRequests.callCount(), 1, "cleanup asks Pi to abort the owned execution once");
						assert.equal(state.cancelled.filter((id) => id === send.runId).length, 1);
						assert.equal(state.disposed.filter((id) => id === send.agentId).length, 1);
						assert.ok(
							state.stores
								.filter((store) => "workspaceRef" in store && store.workspaceRef === owner.cwd)
								.every((store) => store.disposed === true),
						);
					}
					await retainNativeEvidence(
						`pending-bridge-${cleanup === "answer" ? "idle" : cleanup}`,
						owner.manager,
						owner.cwd,
					);
					assert.equal(
						methodReference(process.stderr, "write"),
						liveSink,
						"process sink survives provider completion/cancellation and session shutdown",
					);
					const notices = capabilityNotices(owner.manager);
					assert.deepEqual(
						notices.map((e) => e["kind"]),
						["outsidePlugin", "parserUnavailable"],
					);
					assert.ok(notices.every((e) => typeof e["message"] === "string" && e["message"].length < 200));
					assert.doesNotMatch(
						await readFile(sessionFile(owner.manager), "utf8"),
						/symlink target|natives are unavailable in this artifact/,
					);
				} finally {
					outputReady.resolve();
					answer.resolve();
					await running;
				}
			}),
		);
	});
}

for (const scenario of ["overlay", "custom", "native", "revert", "missing", "image", "queued", "settled"]) {
	test(`background input after a tool result stays on the pooled agent: ${scenario}`, { timeout: 10000 }, async (t) => {
		await concurrentFixture(t, async ({ root, create }) => {
			process.env["PI_CURSOR_LOCAL_RESUME"] = "1";
			const overlay = scenario === "overlay";
			const native = scenario === "native" || scenario === "settled";
			// The loopback client can finish before bridge delivery flushes. Keep
			// live scenarios running until injection; the settled case must not wait.
			const canSteer = !["missing", "image", "settled"].includes(scenario);
			if (canSteer) {
				state.waitForSteer = deferred();
			}
			const followUp = ["revert", "missing", "image", "settled"].includes(scenario);
			if (scenario === "revert") {
				state.steerOutcome = "revert_to_followup";
			}
			if (scenario === "missing") {
				state.steerOutcome = undefined;
			}
			if (scenario === "queued") {
				state.steerOutcome = { outcome: "queued" };
			}
			const probe = join(root, "notifications.mjs");
			await writeFile(
				probe,
				`export default function(pi) {
        pi.on("tool_result", event => {
          if (${overlay} || event.toolName !== "${native ? "read" : "fixture_bridge"}") return;
          pi.sendMessage({ customType: "subagent-notify", content: "child finished", display: true }, { deliverAs: "steer" });
        });
        pi.on("context_with_system", ({ messages }) => {
          const last = messages.at(-1);
          if (${overlay} && last.role === "toolResult") {
            return { messages: [...messages, { role: "user", content: "lens observation", timestamp: Date.now() }] };
          }
          if (last.customType !== "subagent-notify") return;
          const content = [{ type: "text", text: "<notice>" + last.content + "</notice>" }];
          if (${scenario === "image"}) content.push({ type: "image", data: "AQID", mimeType: "image/png" });
          return { messages: [...messages.slice(0, -1), { ...last, content }] };
        });
      }`,
			);
			const { session, manager } = await create("background", { afterExtensions: [probe] });
			await session.prompt(native ? "REPLAY_FIXTURE" : "BRIDGE_FIXTURE REPLAY_FIXTURE");
			assertStopped(session);
			const first = required(state.sends[0]);
			const notice = overlay ? "lens observation" : "<notice>child finished</notice>";
			assert.deepEqual(state.steers, canSteer ? [{ id: first.runId, text: notice }] : []);
			assert.deepEqual(state.cancelled, []);
			assert.deepEqual(state.disposed, []);
			assert.equal(state.bridgeResults.length, native ? 0 : 1);
			assert.equal(session.messages.filter((m) => m.role === "toolResult" && m.toolName === "read").length, 1);
			assert.equal(state.sends.length, followUp ? 2 : 1);
			if (followUp) {
				assert.equal(
					finalAssistant(session.messages)
						.content.filter((block) => block.type === "text")
						.map((block) => block.text)
						.join(""),
					"OFFLINE_CURSOR_DONE_1\n\nOFFLINE_CURSOR_DONE_2",
				);
				const message = required(state.sends[1]).message;
				const { text } = message;
				assert.ok(text.includes(notice));
				assert.doesNotMatch(text, /REPLAY_FIXTURE|Historical tool/);
				if (scenario === "image") {
					assert.ok("images" in message);
					assert.deepEqual(message.images, [{ data: "AQID", mimeType: "image/png" }]);
				}
			}
			const branch = SessionManager.open(sessionFile(manager)).getBranch();
			const handle = customData(branch, "cursor-sdk-agent-resume").at(-1);
			assert.equal(handle?.["agentId"], first.agentId);
			assert.equal(
				branch.filter((e) => e.type === "custom_message" && e.customType === "subagent-notify").length,
				overlay ? 0 : 1,
			);
			assert.doesNotMatch(JSON.stringify(branch), /lens observation/);
			await session.prompt("ordinary next request");
			assertStopped(session);
			assert.equal(state.created.length, 1);
			assert.ok(state.sends.every((send) => send.agentId === first.agentId));
			assert.match(lastSend().message.text, /User: ordinary next request/);
			assert.doesNotMatch(
				lastSend().message.text,
				/Cursor SDK tool boundary|child finished|lens observation|REPLAY_FIXTURE/,
			);
		});
	});
}

test(
	"a second tool batch with the same request-local notice does not steer the live run twice",
	{ timeout: 10000 },
	async (t) => {
		await concurrentFixture(t, async ({ root, create }) => {
			const probe = join(root, "repeat-notice.mjs");
			await writeFile(
				probe,
				`export default function(pi) {
      pi.on("context_with_system", ({ messages }) => {
        const result = messages.at(-1);
        if (result.role !== "toolResult") return;
        pi.appendEntry("notice-injected-after", result.toolName);
        return { messages: [...messages, { role: "user", content: "same observation", timestamp: Date.now() }] };
      });
    }`,
			);
			// The transport emits the native read only after the bridge notice was steered.
			state.waitForSteer = deferred();
			const { session, manager } = await create("repeated-overlay", { afterExtensions: [probe] });
			/** @type {Array<[string,number]>} */
			const batches = [];
			session.subscribe((event) => {
				if (event.type === "tool_execution_start") {
					batches.push([event.toolName, state.steers.length]);
				}
			});
			await session.prompt("BRIDGE_FIXTURE REPLAY_FIXTURE");
			assertStopped(session);
			assert.deepEqual(batches, [
				["fixture_bridge", 0],
				["read", 1],
			]);
			assert.deepEqual(
				manager
					.getBranch()
					.flatMap((e) =>
						"customType" in e && e.customType === "notice-injected-after" ? ["data" in e ? e.data : undefined] : [],
					),
				["fixture_bridge", "read"],
			);
			assert.equal(state.sends.length, 1, "no duplicate follow-up after batch two");
			assert.deepEqual(state.steers, [{ id: required(state.sends[0]).runId, text: "same observation" }]);
			assert.deepEqual(state.cancelled, []);
		});
	},
);

test(
	"real Pi steering after a bridge result cancels the still-running SDK run and sends the new input",
	{ timeout: 60000 },
	async (t) => {
		await concurrentFixture(t, async ({ create }) => {
			const entered = deferred(),
				answer = deferred(),
				oldRunWait = deferred();
			const owner = await create("steer-after-result", {
				tool: async () => {
					entered.resolve();
					await answer.promise;
					return { content: [{ type: "text", text: "Pi result before steering" }], details: {} };
				},
			});
			// A deferred fixture run.wait() keeps the SDK run running after it streams its queued read replay.
			state.waitOutputByCwd.set(owner.cwd, { ready: oldRunWait.promise, emitted: () => {}, bytes: [] });
			// If the old run's queued replay ever reaches Pi, let that run finish so the assertions below report it.
			owner.session.subscribe((event) => {
				if (event.type === "tool_execution_start" && event.toolName !== "fixture_bridge") {
					oldRunWait.resolve();
				}
			});
			const before = { results: state.bridgeResults.length, sends: state.sends.length };
			const running = owner.session.prompt("BRIDGE_FIXTURE REPLAY_FIXTURE");
			try {
				await entered.promise;
				state.waitOutputByCwd.delete(owner.cwd); // The old run's wait() is already deferred; the next run's is not.
				const old = lastSend();
				await owner.session.steer("STEER_AFTER_RESULT");
				answer.resolve();
				await running;
				await retainNativeEvidence("native-steer-after-result", owner.manager, owner.cwd);
				assert.equal(state.bridgeResults.length, before.results + 1, "the Pi result reaches the old SDK run once");
				assert.ok(state.cancelled.includes(old.runId), "the new input cancels the still-running SDK run");
				assert.ok(state.disposed.includes(old.agentId), "cancellation abandons the old pooled agent");
				assert.equal(state.sends.length, before.sends + 2);
				const next = lastSend();
				assert.notEqual(next.agentId, old.agentId);
				assert.equal([...next.message.text.matchAll(/(?:^|\n)User: ([^\n]*)/g)].at(-1)?.[1], "STEER_AFTER_RESULT");
				const messages = SessionManager.open(sessionFile(owner.manager))
					.getBranch()
					.flatMap((e) => (e.type === "message" && e.message.role !== "system" ? [e.message] : []));
				assert.deepEqual(
					messages.map((m) => (m.role === "toolResult" ? `toolResult:${m.toolName}` : m.role)),
					["user", "assistant", "toolResult:fixture_bridge", "user", "assistant"],
					"the old run's queued read replay never reaches Pi",
				);
				const steering = required(messages[3]);
				assert.ok("content" in steering);
				assert.match(JSON.stringify(steering.content), /STEER_AFTER_RESULT/);
				const reply = finalAssistant(messages);
				assert.equal(reply.stopReason, "stop", reply.errorMessage);
				assert.deepEqual(
					reply.content.filter((b) => b.type === "text").map((b) => b.text),
					[`OFFLINE_CURSOR_DONE_${state.sends.length}`],
				);
			} finally {
				answer.resolve();
				oldRunWait.resolve();
				await running;
			}
		});
	},
);

for (const operation of ["compact", "tree", "bugreport"]) {
	test(
		`idle A ${operation} after B binds retains A's direct-stream storage and persisted lineage`,
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ root, create }) => {
				await writeFile(
					join(root, "agent", "cursor-sdk.json"),
					JSON.stringify({
						subagents: { reviewer: { description: "Review changes", prompt: "Review the work.", model: "inherit" } },
					}),
				);
				const a = await create("A", { flags: { "cursor-mode": "plan" } });
				await a.session.prompt("first A");
				assert.deepEqual(Object.keys(required(createdAgent(lastSend().agentId).options.agents)), ["reviewer"]);
				const branchTarget = firstUserId(a.manager.getEntries());
				await a.session.prompt("second A");
				const b = await create("B");
				await b.session.prompt("B idle");
				const beforeB = await readFile(sessionFile(b.manager), "utf8");
				const before = state.sends.length;
				const storesBefore = state.stores.length;
				const derivationsBefore = state.defaultRootCwds.length;
				const lineageBefore = a.manager
					.getEntries()
					.filter(
						(e) =>
							e.type === "custom" && ["cursor-sdk-agent-lineage", "cursor-sdk-agent-resume"].includes(e.customType),
					);
				const previousRoot = process.env["PI_CURSOR_SDK_STATE_ROOT"];
				try {
					if (operation !== "bugreport") {
						process.env["PI_CURSOR_SDK_STATE_ROOT"] = "unusable-relative-persistent-root";
					}
					if (operation === "compact") {
						await a.session.compact();
					} else if (operation === "tree") {
						await a.session.navigateTree(branchTarget, { summarize: true });
					} else {
						await a.session.summarizeForBugReport({ hint: "summarize A", signal: t.signal });
					}
				} finally {
					if (previousRoot === undefined) {
						delete process.env["PI_CURSOR_SDK_STATE_ROOT"];
					} else {
						process.env["PI_CURSOR_SDK_STATE_ROOT"] = previousRoot;
					}
				}
				assert.ok(state.sends.length > before, "real host issued a direct auxiliary stream");
				for (const send of state.sends.slice(before)) {
					const agent = createdAgent(send.agentId);
					assert.equal(agent.options.local?.cwd, a.cwd);
					if (operation !== "bugreport") {
						assertIsolatedSummary(agent, send);
					} else {
						assert.equal(
							agent.options.mode,
							"plan",
							"no public bug-report purpose hook: ordinary capabilities stay intact",
						);
						assert.deepEqual(Object.keys(required(agent.options.agents)), ["reviewer"]);
					}
				}
				if (operation !== "bugreport") {
					assert.equal(
						new Set(state.sends.slice(before).map((send) => send.agentId)).size,
						state.sends.length - before,
						"each native summary gets a fresh agent",
					);
					assert.deepEqual(
						a.manager
							.getEntries()
							.filter(
								(e) =>
									e.type === "custom" && ["cursor-sdk-agent-lineage", "cursor-sdk-agent-resume"].includes(e.customType),
							),
						lineageBefore,
					);
					assert.equal(
						state.defaultRootCwds.length,
						derivationsBefore,
						"summaries never derive a persistent workspace root",
					);
					const summaryStores = state.stores.slice(storesBefore);
					assert.equal(
						new Set(summaryStores.map((store) => store.stateRoot)).size,
						summaryStores.length,
						"each invocation has a unique temporary store",
					);
					await assertSummaryStoresRemoved(summaryStores);
				}
				assert.equal(await readFile(sessionFile(b.manager), "utf8"), beforeB);
				const metadataPaths = (await readdir(a.cwd, { recursive: true })).filter((path) =>
					path.endsWith("metadata.json"),
				);
				assert.ok(metadataPaths.length > 0);
				for (const path of metadataPaths) {
					const metadata = record(JSON.parse(await readFile(join(a.cwd, path), "utf8")));
					assert.equal(metadata["sessionFile"], sessionFile(a.manager));
				}
				assert.ok(
					customData(a.manager.getEntries(), "cursor-sdk-agent-lineage").every(
						(entry) => entry["scopeKey"] === sessionFile(a.manager),
					),
				);
				await a.session.prompt("A resumes after auxiliary");
				const resumed = createdAgent(lastSend().agentId);
				assert.equal(resumed.options.local?.cwd, a.cwd);
				assert.equal(resumed.options.mode, "plan");
				assert.ok(resumed.options.mcpServers?.["pi_tools"], "ordinary bridge restored after summary");
				assert.deepEqual(Object.keys(required(resumed.options.agents)), ["reviewer"]);
				await retainNativeEvidence(`auxiliary-${operation}`, a.manager, a.cwd);
			});
		},
	);
}

test(
	"real unstarted child reload cannot dispose or terminally close parent's pooled agent",
	{ timeout: 60000 },
	async (t) => {
		await concurrentFixture(t, async ({ create }) => {
			const parent = await create("parent");
			await parent.session.prompt("parent alive");
			const parentAgent = lastSend().agentId;
			const child = await create("unstarted", { bind: false });
			await child.session.reload();
			assert.equal(state.disposed.includes(parentAgent), false);
			await parent.session.prompt("parent still alive");
			assert.equal(lastSend().agentId, parentAgent);
			assertStopped(parent.session);
		});
	},
);

for (const failure of ["cancel", "error"]) {
	test(
		`real compaction ${failure} releases only A and permits a resumed ordinary turn`,
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				process.env["PI_CURSOR_LOCAL_RESUME"] = "1";
				const a = await create("failure-A");
				await a.session.prompt("A first");
				await a.session.prompt("A second");
				const b = await create("failure-B");
				await b.session.prompt("B stays live");
				const bAgent = lastSend().agentId;
				const beforeB = await readFile(sessionFile(b.manager), "utf8");
				if (failure === "cancel") {
					state.heldCwds.add(a.cwd);
				} else {
					state.failedCwds.add(a.cwd);
				}
				const before = state.sends.length;
				const storesBefore = state.stores.length;
				const compact = a.session.compact();
				const observed = assert.rejects(compact);
				while (state.sends.length === before) {
					await delay(1, undefined, { signal: t.signal });
				}
				if (failure === "cancel") {
					a.session.abortCompaction();
				}
				await observed;
				for (const send of state.sends.slice(before)) {
					assertIsolatedSummary(createdAgent(send.agentId), send);
				}
				await assertSummaryStoresRemoved(state.stores.slice(storesBefore));
				state.heldCwds.delete(a.cwd);
				assert.equal(state.disposed.includes(bAgent), false);
				assert.equal(await readFile(sessionFile(b.manager), "utf8"), beforeB);
				await a.session.prompt("A resumes after failed compact");
				assertStopped(a.session);
				assert.ok(
					createdAgent(lastSend().agentId).options.mcpServers?.["pi_tools"],
					"ordinary bridge remains available after failed/cancelled summary",
				);
				const resume = customData(a.manager.getEntries(), "cursor-sdk-agent-resume").at(-1);
				assert.ok(resume, "ordinary turn persists its own resume after unsuccessful compaction");
				assert.equal(resume["scopeKey"], sessionFile(a.manager));
				assert.equal(resume["agentId"], lastSend().agentId);
				await b.session.prompt("B unchanged pool");
				assert.equal(lastSend().agentId, bAgent);
				await retainNativeEvidence(`summary-${failure}`, a.manager, a.cwd);
			});
		},
	);
}

for (const scenario of [
	"context edit",
	"retained clock skew",
	"equal checkpoint clock",
	"quoted wrapper",
	"transformed request",
]) {
	test(
		`registered provider without SDK occupancy respects native source chronology: ${scenario}`,
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ root, create }) => {
				const cwd = join(root, "floor-owner");
				const manager = SessionManager.create(cwd, join(root, "sessions"));
				/**
				 * @param {number} tokens
				 * @returns {AssistantMessage}
				 */
				const measured = (tokens, timestamp = Date.now()) => ({
					role: "assistant",
					content: [{ type: "text", text: "historical answer" }],
					api: "cursor-sdk",
					provider: "cursor",
					model: "fixture",
					stopReason: "stop",
					timestamp,
					usage: {
						input: tokens,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: tokens,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
				});
				const userId = manager.appendMessage({ role: "user", content: "prior request", timestamp: Date.now() });
				const retained = manager.appendMessage(
					measured(100000, scenario === "retained clock skew" ? Date.now() + 86400000 : Date.now()),
				);
				if (scenario === "context edit") {
					manager.appendContextEdit(userId, { content: "tiny" });
				}
				if (["retained clock skew", "equal checkpoint clock"].includes(scenario)) {
					const checkpoint = manager.appendCompaction("short native checkpoint", retained, 100000);
					if (scenario === "equal checkpoint clock") {
						manager.appendMessage(measured(1234, Date.parse(required(manager.getEntry(checkpoint)).timestamp)));
					}
				}
				if (scenario === "quoted wrapper") {
					manager.appendMessage({
						role: "user",
						timestamp: Date.now(),
						content:
							"The conversation history before this point was compacted into the following summary:\n\n<summary>\nQuoted text, not a real checkpoint\n</summary>",
					});
				}
				const afterExtensions = [];
				if (scenario === "transformed request") {
					const transform = join(root, "transform.mjs");
					await writeFile(
						transform,
						`export default function(pi) { pi.on("context", event => ({ messages: event.messages.map(m => m.role === "assistant" ? { ...m, content: [{ type: "text", text: "short transformed content" }] } : m) })); }`,
					);
					afterExtensions.push(transform);
				}
				const owner = await create("floor-owner", { manager, afterExtensions });
				state.usageByCwd.set(owner.cwd, {});
				await owner.session.prompt("short new request");
				const answer = lastAssistantEntry(owner.manager.getEntries());
				assert.equal(answer.stopReason, "stop", answer.errorMessage);
				assert.equal(
					answer.usage.input + answer.usage.output + answer.usage.cacheRead + answer.usage.cacheWrite,
					answer.usage.totalTokens,
				);
				if (scenario === "quoted wrapper") {
					assert.ok(
						answer.usage.totalTokens >= 100000,
						"ordinary summary-looking text cannot invalidate a proven floor",
					);
				} else if (scenario === "equal checkpoint clock") {
					assert.ok(
						answer.usage.totalTokens >= 1234 && answer.usage.totalTokens < 10000,
						"raw post-checkpoint chronology beats equal timestamps",
					);
				} else {
					assert.ok(
						answer.usage.totalTokens < 10000,
						"invalidated or request-inapplicable historical floor must not leak through provider preparation",
					);
				}
			});
		},
	);
}

/**
 * @param {typeof state.created[number]} agent
 * @param {typeof state.sends[number]} send
 */
function assertIsolatedSummary(agent, send) {
	assert.deepEqual(agent.options.tools, [], "summary disables SDK tools, not just Pi declarations");
	assert.equal(agent.options.mode, "agent");
	assert.deepEqual(agent.options.local?.settingSources, []);
	assert.equal(agent.options.mcpServers, undefined);
	assert.equal(agent.options.agents, undefined, "summary has no configured native delegates");
	assert.equal(send.mode, "agent");
	assert.doesNotMatch(send.message.text, /Callable tool surfaces this run:|Cursor SDK mode is plan for this run/);
	assert.ok(state.disposed.includes(agent.agentId), "summary agent disposed before native operation completes");
}

/** @param {typeof state.stores} stores */
async function assertSummaryStoresRemoved(stores) {
	assert.ok(stores.length > 0, "summary opens its own store");
	for (const store of stores) {
		assert.equal(store.disposed, true);
		assert.ok(store.stateRoot !== undefined);
		await assert.rejects(
			readdir(store.stateRoot),
			{ code: "ENOENT" },
			`summary store root survives: ${store.stateRoot}`,
		);
	}
}

for (const pressure of [false, true]) {
	test(
		`real registered provider ${pressure ? "genuine pressure auto-compacts" : "large cumulative bills never trigger false overflow"}`,
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				const owner = await create(`occupancy-${pressure}`, {
					compaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 1 },
				});
				assert.ok(owner.session.model);
				await owner.session.setModel({ ...owner.session.model, contextWindow: 128000 });
				// SDK turn-ended input includes cache. Public AgentUsage categories are
				// disjoint cumulative spend, not the current prompt's occupancy.
				state.usageByCwd.set(owner.cwd, {
					raw: { inputTokens: pressure ? 125000 : 25, outputTokens: 6, cacheReadTokens: 5, cacheWriteTokens: 0 },
					billed: {
						inputTokens: 150000,
						outputTokens: 40,
						cacheReadTokens: 150000,
						cacheWriteTokens: 0,
						totalTokens: 300040,
					},
				});
				for (let index = 0; index < (pressure ? 1 : 3); index++) {
					await owner.session.prompt(`short occupancy turn ${index}`);
				}
				const persisted = await readJsonLines(sessionFile(owner.manager));
				const compactions = persisted.filter((e) => e["type"] === "compaction");
				const ordinary = persisted
					.filter((e) => e["type"] === "message")
					.map((e) => record(e["message"]))
					.filter((message) => message["role"] === "assistant");
				assert.equal(ordinary.length, pressure ? 1 : 3);
				for (const message of ordinary) {
					assert.equal(
						message["stopReason"],
						"stop",
						typeof message["errorMessage"] === "string" ? message["errorMessage"] : undefined,
					);
					const usage = record(message["usage"]);
					assert.ok(
						typeof usage["input"] === "number" &&
							typeof usage["output"] === "number" &&
							typeof usage["cacheRead"] === "number" &&
							typeof usage["cacheWrite"] === "number",
					);
					assert.equal(
						usage["input"] + usage["output"] + usage["cacheRead"] + usage["cacheWrite"],
						usage["totalTokens"],
					);
					assert.equal(usage["totalTokens"], pressure ? 125006 : 31);
				}
				assert.equal(
					compactions.length,
					pressure ? 1 : 0,
					"native scheduler honors current occupancy, not agent spend",
				);
				if (!pressure) {
					const facts = persisted
						.filter((e) => e["type"] === "custom" && e["customType"] === "pi-cursor-sdk:usage-v1")
						.map((e) => record(e["data"]));
					const starts = facts.filter(
						(fact) => fact["kind"] === "start" && record(fact["data"])["purpose"] === "normal",
					);
					assert.equal(starts.length, 3, "each native ordinary send has its own durable origin");
					const ordinaryTurns = new Set(starts.map((fact) => fact["turnId"]));
					for (const fact of facts.filter((candidate) => ordinaryTurns.has(candidate["turnId"]))) {
						const origin = record(fact["origin"]);
						assert.equal(origin["sessionFile"], sessionFile(owner.manager));
						assert.equal(origin["sessionId"], owner.manager.getSessionId());
						const claim = required(persisted.find((entry) => entry["id"] === origin["anchorId"]));
						assert.equal(claim["customType"], "pi-cursor-sdk:usage-origin-v1");
						assert.equal(
							record(claim["data"])["turnId"],
							fact["turnId"],
							"usage is anchored to its actual native claim, not the latest mutable leaf",
						);
					}
					const raw = facts.filter((fact) => fact["kind"] === "raw" && ordinaryTurns.has(fact["turnId"]));
					assert.equal(raw.length, 3);
					assert.ok(
						raw.every((fact) => {
							const reported = record(fact["reported"]);
							const corrected = record(fact["corrected"]);
							return (
								reported["inputTokens"] === 25 &&
								reported["totalTokens"] === 36 &&
								corrected["inputTokens"] === 20 &&
								corrected["totalTokens"] === 31
							);
						}),
						"raw SDK telemetry and corrected context partition remain separately persisted",
					);
					const bills = facts
						.filter((fact) => fact["kind"] === "billing" && ordinaryTurns.has(fact["turnId"]))
						.map((fact) => record(fact["observation"]));
					assert.equal(bills.length, 3);
					const bill = required(bills.at(-1));
					assert.equal(bill["status"], "observed-pending-settlement");
					assert.equal(
						record(bill["usage"])["totalTokens"],
						900120,
						"complete cumulative bills survive outside native occupancy",
					);
					assert.deepEqual(
						bills.map((observation) => records(observation["upsertRuns"]).length),
						[1, 1, 1],
						"each compact revision persists only its new billing UUID, not the full history",
					);
					assert.ok(
						bills.every(
							(observation) => Array.isArray(observation["deletedRunIds"]) && observation["deletedRunIds"].length === 0,
						),
					);
					const result = await owner.session.compact();
					assert.match(result.summary, /OFFLINE_CURSOR_DONE/);
					const reopened = SessionManager.open(sessionFile(owner.manager));
					assert.equal(
						reopened.getEntries().filter((e) => e.type === "compaction").length,
						1,
						"manual compaction remains persisted and functional",
					);
					assert.equal(
						customData(reopened.getEntries(), "pi-cursor-sdk:usage-v1").filter(
							(data) => data["kind"] === "raw" && ordinaryTurns.has(data["turnId"]),
						).length,
						3,
						"ordinary origin/raw facts survive native compaction and reopen",
					);
				}
				await retainNativeEvidence(`occupancy-${pressure ? "pressure" : "billing"}`, owner.manager, owner.cwd);
			});
		},
	);
}

await Promise.all(pending);
