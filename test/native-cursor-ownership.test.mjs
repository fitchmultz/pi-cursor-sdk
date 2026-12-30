import assert from "node:assert/strict";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { join, toNamespacedPath } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import {
	assertIsolatedSummarySend,
	concurrentFixture,
	retainNativeEvidence,
	SessionManager,
	setupNativeCursorHarness,
	state,
	storeRootOf,
} from "./helpers/native-cursor-harness.mjs";

setupNativeCursorHarness();

/** @type {Array<Promise<void>>} */
const registeredTests = [];

/**
 * @typedef {import("./helpers/native-cursor-harness.mjs").NativeAgentSession} NativeAgentSession
 * @typedef {import("./helpers/native-cursor-harness.mjs").NativeSessionManager} NativeSessionManager
 * @typedef {import("./helpers/native-cursor-harness.mjs").NativeConcurrentFixtureContext} NativeConcurrentFixtureContext
 * @typedef {import("@earendil-works/pi-ai").ProviderHeaders} ProviderHeaders
 * @typedef {import("@earendil-works/pi-coding-agent").SessionEntry} SessionEntry
 * @typedef {{ role: "assistant"; stopReason: string; errorMessage?: string | undefined }} AssistantMessageView
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return value !== null && typeof value === "object";
}

/**
 * @template T
 * @param {T | undefined} value
 * @param {string} label
 * @returns {T}
 */
function requireDefined(value, label) {
	if (value === undefined) {
		throw new Error(`Expected ${label}`);
	}
	return value;
}

/**
 * @param {string | undefined} value
 * @param {string} label
 * @returns {string}
 */
function requireString(value, label) {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error(`Expected non-empty ${label}`);
	}
	return value;
}

/**
 * @param {NativeSessionManager} manager
 * @returns {string}
 */
function requireSessionFile(manager) {
	return requireString(manager.getSessionFile(), "session file");
}

function lastRecordedSend() {
	return requireDefined(state.sends.at(-1), "recorded send");
}

/**
 * @param {unknown} message
 * @returns {message is AssistantMessageView}
 */
function isAssistantMessage(message) {
	return (
		isRecord(message) &&
		message["role"] === "assistant" &&
		typeof message["stopReason"] === "string" &&
		(message["errorMessage"] === undefined || typeof message["errorMessage"] === "string")
	);
}

/**
 * @param {NativeAgentSession} session
 * @returns {AssistantMessageView}
 */
function lastAssistantMessage(session) {
	const last = session.messages.at(-1);
	if (!isAssistantMessage(last)) {
		throw new Error("Expected trailing assistant message");
	}
	return last;
}

/**
 * @param {SessionEntry} entry
 * @returns {boolean}
 */
function isUserMessageEntry(entry) {
	if (entry.type !== "message") {
		return false;
	}
	/** @type {unknown} */
	const message = entry.message;
	return isRecord(message) && message["role"] === "user";
}

/**
 * @param {SessionEntry} entry
 * @returns {boolean}
 */
function isAssistantMessageEntry(entry) {
	if (entry.type !== "message") {
		return false;
	}
	/** @type {unknown} */
	const message = entry.message;
	return isRecord(message) && message["role"] === "assistant";
}

/**
 * @param {SessionEntry} entry
 * @returns {boolean}
 */
function isToolResultEntry(entry) {
	if (entry.type !== "message") {
		return false;
	}
	/** @type {unknown} */
	const message = entry.message;
	return isRecord(message) && message["role"] === "toolResult";
}

/**
 * @param {SessionEntry} entry
 * @returns {boolean}
 */
function isBridgeToolResultEntry(entry) {
	if (!isToolResultEntry(entry) || entry.type !== "message") {
		return false;
	}
	/** @type {unknown} */
	const message = entry.message;
	return isRecord(message) && message["toolName"] === "fixture_bridge";
}

/**
 * @param {SessionEntry} entry
 * @returns {boolean}
 */
function isResumeHandleTag(entry) {
	return entry.type === "custom" && entry.customType === "cursor-sdk-agent-resume";
}

/**
 * @param {SessionEntry} entry
 * @returns {boolean}
 */
function isLineageTag(entry) {
	return entry.type === "custom" && entry.customType === "cursor-sdk-agent-lineage";
}

/**
 * @param {SessionEntry} entry
 */
function readUserMessage(entry) {
	if (entry.type !== "message") {
		throw new Error(`Expected user message entry, got ${entry.type}`);
	}
	/** @type {unknown} */
	const message = entry.message;
	if (!isRecord(message) || message["role"] !== "user") {
		throw new Error("Expected user message role");
	}
	return message;
}

/**
 * @param {SessionEntry} entry
 * @returns {AssistantMessageView}
 */
function readAssistantMessage(entry) {
	if (entry.type !== "message" || !isAssistantMessage(entry.message)) {
		throw new Error(`Expected assistant message entry, got ${entry.type}`);
	}
	return entry.message;
}

/**
 * @param {SessionEntry} entry
 */
function readToolResultMessage(entry) {
	if (entry.type !== "message") {
		throw new Error(`Expected toolResult message entry, got ${entry.type}`);
	}
	/** @type {unknown} */
	const message = entry.message;
	if (!isRecord(message) || message["role"] !== "toolResult") {
		throw new Error("Expected toolResult message role");
	}
	return message;
}

/**
 * @param {SessionEntry} entry
 */
function readResumeHandle(entry) {
	if (entry.type !== "custom" || entry.customType !== "cursor-sdk-agent-resume") {
		throw new Error(`Expected cursor-sdk-agent-resume entry, got ${entry.type}`);
	}
	const data = entry.data;
	if (
		!isRecord(data) ||
		typeof data["agentId"] !== "string" ||
		typeof data["scopeKey"] !== "string" ||
		typeof data["poolKey"] !== "string" ||
		!isRecord(data["storeIdentity"]) ||
		typeof data["storeIdentity"]["stateRoot"] !== "string"
	) {
		throw new Error("Malformed cursor-sdk-agent-resume entry data");
	}
	return {
		agentId: data["agentId"],
		scopeKey: data["scopeKey"],
		poolKey: data["poolKey"],
		compactionGeneration: data["compactionGeneration"],
		storeIdentity: { ...data["storeIdentity"], stateRoot: data["storeIdentity"]["stateRoot"] },
	};
}

/**
 * @param {SessionEntry} entry
 */
function readLineageData(entry) {
	if (entry.type !== "custom" || entry.customType !== "cursor-sdk-agent-lineage") {
		throw new Error(`Expected cursor-sdk-agent-lineage entry, got ${entry.type}`);
	}
	const data = entry.data;
	if (!isRecord(data) || typeof data["scopeKey"] !== "string" || typeof data["cwd"] !== "string") {
		throw new Error("Malformed cursor-sdk-agent-lineage entry data");
	}
	return { scopeKey: data["scopeKey"], cwd: data["cwd"] };
}

/**
 * @param {NativeSessionManager} manager
 */
function lastResumeHandle(manager) {
	const entry = requireDefined(manager.getEntries().findLast(isResumeHandleTag), "resume handle entry");
	return readResumeHandle(entry);
}

/**
 * @param {unknown} agent
 * @param {string} id
 * @returns {unknown}
 */
function modelParamValue(agent, id) {
	if (!isRecord(agent) || !isRecord(agent["options"]) || !isRecord(agent["options"]["model"])) {
		throw new Error("Expected agent.options.model object");
	}
	const params = agent["options"]["model"]["params"];
	if (!Array.isArray(params)) {
		throw new Error("Expected model.params array");
	}
	/** @type {unknown} */
	const param = params.find((entry) => isRecord(entry) && entry["id"] === id);
	return isRecord(param) ? param["value"] : undefined;
}

/**
 * @param {NativeAgentSession} session
 * @returns {unknown}
 */
function getCursorStreamSimpleRef(session) {
	const provider = session.modelRuntime.getProvider("cursor");
	/** @type {{ streamSimple?: unknown } | null} */
	const record = isRecord(provider) ? provider : null;
	const value = record?.streamSimple;
	if (typeof value !== "function") {
		throw new Error("Expected cursor provider streamSimple function");
	}
	return value;
}

/**
 * @param {unknown} value
 * @returns {{ persistenceStatus: unknown; runIds: string[] }}
 */
function readUsageViewSummary(value) {
	if (!isRecord(value) || !Array.isArray(value["records"])) {
		throw new Error("Expected cursor usage view with records array");
	}
	/** @type {string[]} */
	const runIds = [];
	for (const record of value["records"]) {
		if (!isRecord(record)) {
			throw new Error("Expected object record in cursor usage view");
		}
		if (record["kind"] === "run") {
			if (typeof record["runId"] !== "string") {
				throw new Error("Expected string runId on run usage record");
			}
			runIds.push(record["runId"]);
		}
	}
	return { persistenceStatus: value["persistenceStatus"], runIds };
}

/**
 * @param {NativeConcurrentFixtureContext["create"]} create
 * @param {NativeConcurrentFixtureContext["copyExtension"]} copyExtension
 */
async function sessionlessHost(create, copyExtension) {
	const bootstrap = await create("bootstrap", { bind: false, extensionPath: await copyExtension("bootstrap") });
	const runtime = bootstrap.session.modelRuntime;
	const registerNativeProvider = runtime.registerNativeProvider.bind(runtime);
	// A session-less host freezes this registration and ignores session registrations.
	runtime.registerNativeProvider = (next) => {
		if (next.id !== "cursor") {
			registerNativeProvider(next);
		}
	};
	return {
		runtime,
		model: requireDefined(bootstrap.session.model, "bootstrap model"),
		provider: runtime.getRegisteredNativeProvider("cursor"),
	};
}

registeredTests.push(
	test(
		"independent native managers reopening one persisted file survive terminal sibling shutdown",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				const a = await create("same-file-A");
				await a.session.prompt("first owner turn");
				const agentId = lastRecordedSend().agentId;
				const sessionFile = requireSessionFile(a.manager);
				const b = await create("same-file-B", { manager: SessionManager.open(sessionFile) });
				assert.notEqual(a.manager, b.manager);
				assert.equal(a.manager.getSessionFile(), b.manager.getSessionFile());
				assert.equal(a.manager.getSessionId(), b.manager.getSessionId());
				const closedProvider = requireDefined(b.session.modelRuntime.getProvider("cursor"), "cursor provider");
				const closedStream = closedProvider.streamSimple.bind(undefined);
				await b.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				await a.session.prompt("owner continues after sibling shutdown");
				const last = lastAssistantMessage(a.session);
				assert.equal(last.stopReason, "stop", last.errorMessage);
				assert.equal(lastRecordedSend().agentId, agentId);
				const persisted = SessionManager.open(sessionFile).getBranch();
				const user = requireDefined(persisted.findLast(isUserMessageEntry), "persisted user message");
				assert.match(JSON.stringify(readUserMessage(user)["content"]), /owner continues after sibling shutdown/);
				const assistant = requireDefined(persisted.findLast(isAssistantMessageEntry), "persisted assistant message");
				assert.equal(readAssistantMessage(assistant).stopReason, "stop");
				const before = state.sends.length;
				const closed = await closedStream(
					requireDefined(b.session.model, "sibling model"),
					normalizeContext({ messages: [] }),
					{
						apiKey: "offline-fixture-only",
					},
				).result();
				assert.match(closed.errorMessage ?? "", /binding is not active/);
				assert.equal(state.sends.length, before);
				await retainNativeEvidence("native-same-file-shutdown", a.manager, a.cwd);
			});
		},
	),
);

registeredTests.push(
	test(
		"separate extension graphs preserve live same-file agent claims and process-global transport cleanup",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create, copyExtension }) => {
				process.env["PI_CURSOR_LOCAL_RESUME"] = "1";
				process.env["PI_CURSOR_HTTP_1_1"] = "1";
				const { runtime, model, provider } = await sessionlessHost(create, copyExtension);
				const a = await create("shared-graph-A", {
					runtime,
					model,
					extensionPath: await copyExtension("owner-a"),
				});
				await a.session.prompt("record owned durable handle");
				const lastA = lastAssistantMessage(a.session);
				assert.equal(lastA.stopReason, "stop", lastA.errorMessage);
				const handle = lastResumeHandle(a.manager);
				const sessionFile = requireSessionFile(a.manager);
				const reopen = {
					runtime,
					cwd: a.cwd,
					model: requireDefined(a.session.model, "owner A model"),
					systemPrompt: "OWNER_shared-graph-A",
					toolDescription: "Owned by shared-graph-A",
				};
				const beforeResume = state.resumed.length;
				const b = await create("shared-graph-B", {
					...reopen,
					manager: SessionManager.open(sessionFile),
					extensionPath: await copyExtension("owner-b"),
				});
				assert.equal(runtime.getRegisteredNativeProvider("cursor"), provider);
				await b.session.prompt("same-file sibling cannot resume the live owner");
				const lastB = lastAssistantMessage(b.session);
				assert.equal(lastB.stopReason, "stop", lastB.errorMessage);
				const agentB = lastRecordedSend().agentId;
				assert.equal(
					state.resumed.length,
					beforeResume,
					"a live handle is never passed to Agent.resume across module copies",
				);
				assert.notEqual(agentB, handle.agentId);
				const configuredBeforeShutdown = state.configured.length;
				await a.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				assert.ok(state.disposed.includes(handle.agentId));
				assert.equal(state.disposed.includes(agentB), false);
				assert.equal(
					state.configured.length,
					configuredBeforeShutdown,
					"a sibling still owns the process-global HTTP override",
				);
				await b.session.prompt("survive another module's shutdown");
				const lastB2 = lastAssistantMessage(b.session);
				assert.equal(lastB2.stopReason, "stop", lastB2.errorMessage);
				assert.equal(lastRecordedSend().agentId, agentB);
				await retainNativeEvidence("native-shared-graph-owner", b.manager, b.cwd);
				await b.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				assert.deepEqual(state.configured.at(-1), { local: { useHttp1ForAgent: null } });
				const c = await create("shared-graph-C", {
					...reopen,
					manager: SessionManager.open(requireSessionFile(b.manager)),
					extensionPath: await copyExtension("owner-c"),
				});
				await c.session.prompt("a released handle remains resumable across module copies");
				const lastC = lastAssistantMessage(c.session);
				assert.equal(lastC.stopReason, "stop", lastC.errorMessage);
				assert.equal(state.resumed.at(-1)?.agentId, agentB);
				await retainNativeEvidence("native-shared-graph-resumed", c.manager, c.cwd);
				const d = await create("disposed-graph-D", {
					runtime,
					model: requireDefined(c.session.model, "owner C model"),
					extensionPath: await copyExtension("disposed-d"),
				});
				d.session.dispose();
				await c.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				assert.deepEqual(
					state.configured.at(-1),
					{ local: { useHttp1ForAgent: null } },
					"a directly disposed sibling cannot keep the process-global override alive",
				);
			});
		},
	),
);

/**
 * @param {{ session: NativeAgentSession; cwd: string }} owner
 * @param {string} prompt
 * @param {boolean} [fast]
 */
async function runOwnedTurn(owner, prompt, fast) {
	const before = state.sends.length;
	await owner.session.prompt(prompt);
	const last = lastAssistantMessage(owner.session);
	assert.equal(last.stopReason, "stop", last.errorMessage);
	assert.equal(state.sends.length, before + 1);
	const send = lastRecordedSend();
	const agent = requireDefined(
		state.created.find((entry) => entry.agentId === send.agentId),
		`created agent for ${send.agentId}`,
	);
	assert.equal(agent.options.local?.cwd, owner.cwd);
	if (fast !== undefined) {
		assert.equal(modelParamValue(agent, "fast"), String(fast));
	}
	return send;
}

registeredTests.push(
	test(
		"session-less bootstrap rejects a pending receipt whose owner was directly disposed",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ root, create, copyExtension }) => {
				const { runtime, model } = await sessionlessHost(create, copyExtension);
				const key = Symbol.for("cursor-native-park-headers");
				const park = join(root, "park-headers.mjs");
				// Loaded after Cursor, so Cursor has recorded the receipt before Pi dispatches it.
				await writeFile(
					park,
					`export default function(pi) {
      pi.on("before_provider_headers", () => globalThis[Symbol.for(${JSON.stringify(Symbol.keyFor(key))})]?.());
    }`,
				);
				try {
					const owner = await create("disposed-owner", {
						runtime,
						model,
						afterExtensions: [park],
						extensionPath: await copyExtension("disposed-owner"),
					});
					const sibling = await create("live-sibling", {
						runtime,
						model,
						extensionPath: await copyExtension("live-sibling"),
					});
					await runOwnedTurn(owner, "bootstrap serves the live owner");
					await retainNativeEvidence("native-disposed-receipt-owner", owner.manager, owner.cwd);
					const sessionFile = requireSessionFile(owner.manager);
					const persisted = await readFile(sessionFile);
					/** @type {PromiseWithResolvers<void>} */
					const parked = Promise.withResolvers();
					/** @type {PromiseWithResolvers<void>} */
					const release = Promise.withResolvers();
					Reflect.set(globalThis, key, () => {
						Reflect.deleteProperty(globalThis, key);
						parked.resolve();
						return release.promise;
					});
					const before = [state.sends.length, state.created.length, state.stores.length];
					// Disposal does not abort a bug-report summary's caller signal.
					const summary = owner.session.summarizeForBugReport({ hint: "disposed owner", signal: t.signal });
					await parked.promise;
					owner.session.dispose();
					release.resolve();
					await assert.rejects(summary, /binding is not active/);
					assert.deepEqual(
						[state.sends.length, state.created.length, state.stores.length],
						before,
						"no SDK work starts for a disposed owner",
					);
					assert.deepEqual(await readFile(sessionFile), persisted);
					await runOwnedTurn(sibling, "bootstrap still serves a live owner");
					await retainNativeEvidence("native-disposed-receipt-sibling", sibling.manager, sibling.cwd);
				} finally {
					Reflect.deleteProperty(globalThis, key);
				}
			});
		},
	),
);

registeredTests.push(
	test(
		"same-file sibling reload, tree navigation and shutdown leave a pending native bridge owned by its runtime",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				/** @type {PromiseWithResolvers<void>} */
				const entered = Promise.withResolvers();
				/** @type {PromiseWithResolvers<void>} */
				const release = Promise.withResolvers();
				let aborted = false;
				const a = await create("same-workspace-A", {
					tool: async (_id, _args, signal) => {
						requireDefined(signal, "abort signal").addEventListener(
							"abort",
							() => {
								aborted = true;
								release.resolve();
							},
							{ once: true },
						);
						entered.resolve();
						await release.promise;
						return { content: [{ type: "text", text: "surviving owned bridge" }], details: {} };
					},
				});
				await a.session.prompt("persist before concurrent bridge");
				const agentId = lastRecordedSend().agentId;
				const sessionFile = requireSessionFile(a.manager);
				const running = a.session.prompt("BRIDGE_FIXTURE");
				await entered.promise;
				try {
					const b = await create("same-workspace-B", {
						cwd: a.cwd,
						manager: SessionManager.open(sessionFile),
					});
					const before = state.bridgeResults.length;
					await b.session.prompt("independent same-file turn");
					const lastB = lastAssistantMessage(b.session);
					assert.equal(lastB.stopReason, "stop", lastB.errorMessage);
					assert.notEqual(lastRecordedSend().agentId, agentId);
					await b.session.reload();
					const target = requireDefined(b.manager.getEntries().find(isUserMessageEntry), "user entry").id;
					await b.session.navigateTree(target, { summarize: false });
					await b.session.prompt("sibling after reload and tree");
					const lastB2 = lastAssistantMessage(b.session);
					assert.equal(lastB2.stopReason, "stop", lastB2.errorMessage);
					await b.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
					assert.equal(aborted, false);
					assert.equal(state.disposed.includes(agentId), false);
					assert.equal(state.bridgeResults.length, before, "sibling cannot resolve A's pending MCP result");
				} finally {
					release.resolve();
				}
				await running;
				const lastA = lastAssistantMessage(a.session);
				assert.equal(lastA.stopReason, "stop", lastA.errorMessage);
				assert.equal(aborted, false);
				const result = requireDefined(
					SessionManager.open(sessionFile).getEntries().findLast(isBridgeToolResultEntry),
					"persisted bridge tool result",
				);
				const toolResult = readToolResultMessage(result);
				assert.equal(toolResult["isError"], false);
				assert.match(JSON.stringify(toolResult["content"]), /surviving owned bridge/);
				await a.session.prompt("survivor keeps its live agent");
				assert.equal(lastRecordedSend().agentId, agentId);
				assert.equal(lastAssistantMessage(a.session).stopReason, "stop");
				await retainNativeEvidence("native-same-file-pending", a.manager, a.cwd);
			});
		},
	),
);

registeredTests.push(
	test(
		"same-file durable resume handles remain stable but cannot reattach a live sibling agent",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				process.env["PI_CURSOR_LOCAL_RESUME"] = "1";
				const a = await create("resume-file-A");
				await a.session.prompt("record durable handle");
				const handle = lastResumeHandle(a.manager);
				const sessionFile = requireSessionFile(a.manager);
				assert.equal(handle.scopeKey, sessionFile);
				assert.equal(handle.poolKey.split("\0")[0], sessionFile);
				const before = state.resumed.length;
				const reopen = {
					cwd: a.cwd,
					model: requireDefined(a.session.model, "resume file A model"),
					toolDescription: "Owned by resume-file-A",
					systemPrompt: "OWNER_resume-file-A",
				};
				const b = await create("resume-file-B", { ...reopen, manager: SessionManager.open(sessionFile) });
				await b.session.prompt("same handle but independent runtime");
				const lastB = lastAssistantMessage(b.session);
				assert.equal(lastB.stopReason, "stop", lastB.errorMessage);
				assert.notEqual(lastRecordedSend().agentId, handle.agentId);
				assert.equal(state.resumed.length, before, "occupied durable handle is not passed to Agent.resume");
				await b.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				await a.session.reload();
				await a.session.prompt("reload releases and reattaches own handle");
				const lastA = lastAssistantMessage(a.session);
				assert.equal(lastA.stopReason, "stop", lastA.errorMessage);
				assert.equal(state.resumed.at(-1)?.agentId, handle.agentId);
				const restored = lastResumeHandle(a.manager);
				assert.equal(restored.scopeKey, handle.scopeKey);
				assert.equal(restored.poolKey, handle.poolKey);
				assert.deepEqual(restored.storeIdentity, handle.storeIdentity);
				await a.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				const c = await create("resume-file-C", { ...reopen, manager: SessionManager.open(sessionFile) });
				const d = await create("resume-file-D", { ...reopen, manager: SessionManager.open(sessionFile) });
				const resumeCount = state.resumed.length;
				const sendCount = state.sends.length;
				await Promise.all([
					c.session.prompt("new manager restores after terminal shutdown"),
					d.session.prompt("concurrent reopen cannot share the restored handle"),
				]);
				const lastC = lastAssistantMessage(c.session);
				const lastD = lastAssistantMessage(d.session);
				assert.equal(lastC.stopReason, "stop", lastC.errorMessage);
				assert.equal(lastD.stopReason, "stop", lastD.errorMessage);
				await retainNativeEvidence("native-same-file-resume", c.manager, c.cwd);
				assert.equal(state.resumed.length, resumeCount + 1);
				assert.equal(new Set(state.sends.slice(sendCount).map((send) => send.agentId)).size, 2);
				assert.equal(state.resumed.at(-1)?.agentId, handle.agentId);

				const sdkStateRoot = storeRootOf(state.resumed.at(-1)?.options.local?.store);
				assert.equal(sdkStateRoot, toNamespacedPath(handle.storeIdentity.stateRoot));
				assert.equal(
					await realpath(requireString(sdkStateRoot, "sdk state root")),
					await realpath(handle.storeIdentity.stateRoot),
				);
			});
		},
	),
);

// The offline transport finishes right after its replayed read, so the SDK run completes inside the replay toolUse turn.
for (const { delivery, prompt, lastMessageRole } of [
	{ delivery: "final answer", prompt: "REPLAY_FIXTURE answer after the read", lastMessageRole: "assistant" },
	{ delivery: "terminating replay", prompt: "REPLAY_FIXTURE EMPTY_RESULT_FIXTURE", lastMessageRole: "toolResult" },
]) {
	registeredTests.push(
		test(
			`a native replay run publishes its resume handle where Pi receives its ${delivery}`,
			{ timeout: 60000 },
			async (t) => {
				await concurrentFixture(t, async ({ create }) => {
					process.env["PI_CURSOR_LOCAL_RESUME"] = "1";
					const name = `replay-resume-${lastMessageRole}`;
					const a = await create(name);
					await a.session.prompt(prompt);
					const branch = a.manager.getBranch();
					const lastMessage = requireDefined(
						branch.findLast((e) => e.type === "message"),
						"last message entry",
					);
					assert.equal(lastMessage.message.role, lastMessageRole);
					const handleIndex = branch.findLastIndex(isResumeHandleTag);
					assert.ok(handleIndex > branch.indexOf(lastMessage), "the handle follows every message its run delivered");
					const handle = readResumeHandle(requireDefined(branch[handleIndex], "resume handle entry"));
					await a.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
					const resumeCount = state.resumed.length;
					const b = await create(`${name}-restart`, {
						cwd: a.cwd,
						model: requireDefined(a.session.model, "replay run model"),
						toolDescription: `Owned by ${name}`,
						systemPrompt: `OWNER_${name}`,
						manager: SessionManager.open(requireSessionFile(a.manager)),
					});
					await b.session.prompt("continue after restart");
					const lastB = lastAssistantMessage(b.session);
					assert.equal(lastB.stopReason, "stop", lastB.errorMessage);
					assert.equal(state.resumed.length, resumeCount + 1);
					assert.equal(state.resumed.at(-1)?.agentId, handle.agentId);
					await retainNativeEvidence(`native-replay-resume-${lastMessageRole}`, b.manager, b.cwd);
				});
			},
		),
	);
}

registeredTests.push(
	test(
		"threshold compaction between a replay run's successful send and its final answer cancels that run's resume handle",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				process.env["PI_CURSOR_LOCAL_RESUME"] = "1";
				const a = await create("replay-compaction", {
					compaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 1 },
				});
				await a.session.setModel({ ...requireDefined(a.session.model, "compaction model"), contextWindow: 128000 });
				// Only the replay run reports pressure, so Pi compacts before requesting that run's final answer.
				state.usageByCwd.set(a.cwd, {
					raw: { inputTokens: 125000, outputTokens: 6, cacheReadTokens: 5, cacheWriteTokens: 0 },
					billed: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 0, totalTokens: 15 },
				});
				const unsubscribe = a.session.subscribe((event) => {
					if (event.type === "tool_execution_start") {
						state.usageByCwd.delete(a.cwd);
					}
				});
				const sendCount = state.sends.length;
				await a.session.prompt("REPLAY_FIXTURE answer after the read");
				unsubscribe();
				const replay = requireDefined(state.sends[sendCount], "replay send");
				const branch = a.manager.getBranch();
				const compactionIndex = branch.findIndex((e) => e.type === "compaction");
				const lastMessageIndex = branch.findLastIndex((e) => e.type === "message");
				assert.ok(compactionIndex > branch.findIndex(isToolResultEntry), "Pi compacted after the replay turn");
				const lastBranchEntry = requireDefined(branch[lastMessageIndex], "last branch message entry");
				assert.equal(readAssistantMessage(lastBranchEntry).stopReason, "stop");
				const handles = branch.flatMap((e, index) =>
					isResumeHandleTag(e) ? [{ index, data: readResumeHandle(e) }] : [],
				);
				assert.deepEqual(
					handles.filter((h) => h.data.agentId === replay.agentId),
					[],
				);
				const lastHandle = requireDefined(handles.at(-1), "post-compaction resume handle");
				assert.ok(
					lastHandle.index > lastMessageIndex && lastHandle.data.compactionGeneration === 1,
					"the post-compaction send publishes after its answer",
				);
				await a.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				const resumeCount = state.resumed.length;
				const b = await create("replay-compaction-restart", {
					cwd: a.cwd,
					model: requireDefined(a.session.model, "compaction restart model"),
					toolDescription: "Owned by replay-compaction",
					systemPrompt: "OWNER_replay-compaction",
					manager: SessionManager.open(requireSessionFile(a.manager)),
				});
				await b.session.prompt("continue after restart");
				const lastB = lastAssistantMessage(b.session);
				assert.equal(lastB.stopReason, "stop", lastB.errorMessage);
				assert.deepEqual(
					state.resumed.slice(resumeCount).map((r) => r.agentId),
					[lastHandle.data.agentId],
				);
				await retainNativeEvidence("native-replay-compaction", b.manager, b.cwd);
			});
		},
	),
);

registeredTests.push(
	test(
		"a replay run finished before an abort cannot publish its resume handle on a branch selected afterwards",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				process.env["PI_CURSOR_LOCAL_RESUME"] = "1";
				const a = await create("replay-abort-tree");
				await a.session.prompt("first request");
				/** @type {Promise<void> | undefined} */
				let aborting;
				const unsubscribe = a.session.subscribe((event) => {
					if (event.type === "tool_execution_start") {
						aborting ??= a.session.abort();
					}
				});
				await a.session.prompt("REPLAY_FIXTURE interrupted request");
				await aborting;
				unsubscribe();
				// The offline run finished before Pi replayed its read, so its send succeeded before the abort.
				const interrupted = lastRecordedSend();
				const firstUser = requireDefined(a.manager.getEntries().find(isUserMessageEntry), "first user entry");
				await a.session.navigateTree(firstUser.id, { summarize: false });
				await a.session.prompt("after tree");
				assert.deepEqual(
					a.manager
						.getBranch()
						.filter(
							(e) =>
								e.type === "custom" &&
								e.customType === "cursor-sdk-agent-resume" &&
								isRecord(e.data) &&
								e.data["agentId"] === interrupted.agentId,
						),
					[],
				);
				await a.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				const resumeCount = state.resumed.length;
				const b = await create("replay-abort-tree-restart", {
					cwd: a.cwd,
					model: requireDefined(a.session.model, "abort tree restart model"),
					toolDescription: "Owned by replay-abort-tree",
					systemPrompt: "OWNER_replay-abort-tree",
					manager: SessionManager.open(requireSessionFile(a.manager)),
				});
				await b.session.prompt("continue after restart");
				const lastB = lastAssistantMessage(b.session);
				assert.equal(lastB.stopReason, "stop", lastB.errorMessage);
				assert.deepEqual(
					state.resumed
						.slice(resumeCount)
						.map((r) => r.agentId)
						.filter((id) => id === interrupted.agentId),
					[],
				);
				await retainNativeEvidence("native-replay-abort-tree", b.manager, b.cwd);
			});
		},
	),
);

registeredTests.push(
	test(
		"a replay run kept by a same-branch tree move replays without publishing its old-generation resume handle",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				process.env["PI_CURSOR_LOCAL_RESUME"] = "1";
				const a = await create("replay-abort-kept-tree");
				await a.session.prompt("first request");
				/** @type {Promise<void> | undefined} */
				let aborting;
				const unsubscribe = a.session.subscribe((event) => {
					if (event.type === "tool_execution_start") {
						aborting ??= a.session.abort();
					}
				});
				await a.session.prompt("REPLAY_FIXTURE interrupted request");
				await aborting;
				unsubscribe();
				const interrupted = lastRecordedSend();
				const abortError = requireDefined(
					a.manager.getBranch().findLast((e) => e.type === "message"),
					"abort assistant entry",
				);
				assert.ok(["aborted", "error"].includes(readAssistantMessage(abortError).stopReason));
				// Naming the session appends under the error, so selecting the error is a real tree move that keeps the run's result.
				a.session.setSessionName("kept run");
				await a.session.navigateTree(abortError.id, { summarize: false });
				assert.equal(a.manager.getLeafId(), abortError.id);
				assert.equal(state.disposed.includes(interrupted.agentId), false, "the kept run keeps its agent");
				const sendCount = state.sends.length;
				await a.session.prompt("continue on the kept branch");
				assert.equal(state.sends.length, sendCount, "the kept run's queued answer is replayed, not sent again");
				const branch = a.manager.getBranch();
				const continued = branch.slice(branch.findLastIndex(isUserMessageEntry));
				assert.deepEqual(
					continued.filter((e) => e.type === "custom" && e.customType === "cursor-sdk-agent-resume"),
					[],
					"a send issued before the tree move publishes no handle on the selected branch",
				);
				await retainNativeEvidence("native-replay-abort-kept-tree", a.manager, a.cwd);
			});
		},
	),
);

registeredTests.push(
	test(
		"tree navigation keeps a pending run when only its already-delivered bridge result remains on the branch",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				process.env["PI_CURSOR_LOCAL_RESUME"] = "1";
				const a = await create("bridge-delivered-kept-tree");
				await a.session.prompt("first request");
				const firstUser = requireDefined(a.manager.getEntries().find(isUserMessageEntry), "first user entry");

				const beforeResults = state.bridgeResults.length;
				/** @type {Promise<void> | undefined} */
				let aborting;
				const unsubscribe = a.session.subscribe((event) => {
					if (event.type === "tool_execution_start" && event.toolName !== "fixture_bridge") {
						aborting ??= a.session.abort();
					}
				});
				await a.session.prompt("BRIDGE_FIXTURE REPLAY_FIXTURE");
				await aborting;
				unsubscribe();
				assert.equal(
					state.bridgeResults.length,
					beforeResults + 1,
					"the bridge result was already delivered before the read replay aborted",
				);

				const interrupted = lastRecordedSend();
				const deliveredBridgeResult = requireDefined(
					a.manager.getBranch().findLast(isBridgeToolResultEntry),
					"delivered bridge result entry",
				);
				await a.session.navigateTree(deliveredBridgeResult.id, { summarize: false });
				assert.equal(a.manager.getLeafId(), deliveredBridgeResult.id);
				assert.equal(
					state.disposed.includes(interrupted.agentId),
					false,
					"branch holding the run's delivered bridge result keeps the run and its agent",
				);

				await a.session.navigateTree(firstUser.id, { summarize: false });
				assert.ok(
					state.disposed.includes(interrupted.agentId),
					"navigating off the delivered bridge result releases the kept run and its agent",
				);
				await a.session.prompt("after off-branch release");
				assert.equal(lastAssistantMessage(a.session).stopReason, "stop");
				assert.deepEqual(
					a.manager
						.getBranch()
						.filter(
							(e) =>
								e.type === "custom" &&
								e.customType === "cursor-sdk-agent-resume" &&
								isRecord(e.data) &&
								e.data["agentId"] === interrupted.agentId,
						),
					[],
				);
				await retainNativeEvidence("native-bridge-delivered-kept-tree", a.manager, a.cwd);
			});
		},
	),
);

registeredTests.push(
	test(
		"independent concurrent streams retain owned persisted lineage and sibling isolation",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				const a = await create("concurrent-A");
				const b = await create("concurrent-B");
				assert.notEqual(a.session.modelRuntime, b.session.modelRuntime, "SDK defaults create independent runtimes");
				state.heldCwds.add(a.cwd);
				const before = state.sends.length;
				const runningA = a.session.prompt("A held during B");
				while (state.sends.length === before) {
					await delay(1, undefined, { signal: t.signal });
				}
				await b.session.prompt("B overlaps A");
				assert.equal(lastAssistantMessage(b.session).stopReason, "stop");
				await a.session.abort();
				await runningA;
				state.heldCwds.delete(a.cwd);
				const sessionFileB = requireSessionFile(b.manager);
				const beforeB = await readFile(sessionFileB);
				for (let index = 0; index < 10; index++) {
					await a.session.prompt(`A bounded request ${index}`);
				}
				await a.session.prompt("/cursor-refresh-models");
				assert.deepEqual(
					await readFile(sessionFileB),
					beforeB,
					"A's repeated turns and refresh leave B's persisted session byte-identical",
				);
				for (const owner of [a, b]) {
					const ownerFile = requireSessionFile(owner.manager);
					const reopened = SessionManager.open(ownerFile);
					const entries = reopened.getEntries().filter(isLineageTag);
					assert.ok(entries.length > 0);
					assert.ok(
						entries.every((entry) => {
							const data = readLineageData(entry);
							return data.scopeKey === ownerFile && data.cwd === owner.cwd;
						}),
					);
					await retainNativeEvidence(
						owner === a ? "native-concurrent-owner" : "native-concurrent-sibling",
						owner.manager,
						owner.cwd,
					);
				}
			});
		},
	),
);

registeredTests.push(
	test(
		"MCP-only ordinary turns reach the real Pi tool_call block boundary without executing the tool",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ root, create }) => {
				process.env["PI_CURSOR_NATIVE_TOOLS"] = "0";
				const blocker = join(root, "block-fixture.mjs");
				await writeFile(
					blocker,
					`export default function(pi) {
      pi.on("tool_call", event => {
        if (event.toolName === "fixture_bridge") return { block: true, reason: "NATIVE_MCP_POLICY_DENIED" };
      });
    }`,
				);
				let executions = 0;
				const fixture = await create("native-mcp-policy", {
					beforeExtensions: [blocker],
					tool: async () => {
						executions++;
						return { content: [{ type: "text", text: "must not execute" }], details: {} };
					},
				});
				const beforeResults = state.bridgeResults.length;
				await fixture.session.prompt("BRIDGE_FIXTURE");
				const created = requireDefined(
					state.created.findLast((agent) => agent.options.local?.cwd === fixture.cwd),
					"created MCP-only agent",
				);
				assert.deepEqual(created.options.tools, ["mcp"]);
				assert.equal(executions, 0);
				assert.equal(state.bridgeResults.length, beforeResults + 1);
				const lastBridgeResult = state.bridgeResults.at(-1);
				if (!isRecord(lastBridgeResult)) {
					throw new Error("Expected bridge result record");
				}
				assert.equal(lastBridgeResult["isError"], true);
				assert.match(JSON.stringify(lastBridgeResult["content"]), /NATIVE_MCP_POLICY_DENIED/);
				const result = requireDefined(
					SessionManager.open(requireSessionFile(fixture.manager)).getBranch().findLast(isBridgeToolResultEntry),
					"blocked bridge tool result",
				);
				const toolResult = readToolResultMessage(result);
				assert.equal(toolResult["isError"], true);
				assert.match(JSON.stringify(toolResult["content"]), /NATIVE_MCP_POLICY_DENIED/);
				// Summary agents are intentionally independent of the ordinary MCP-only policy.
				const beforeAgents = state.created.length;
				const compacted = await fixture.session.compact();
				assert.match(compacted.summary, /OFFLINE_CURSOR_DONE/);
				assertIsolatedSummarySend(fixture.cwd, beforeAgents);
				await fixture.session.prompt("ordinary after MCP-only compaction");
				const ordinary = requireDefined(
					state.created.findLast((agent) => agent.options.local?.cwd === fixture.cwd),
					"ordinary agent after compaction",
				);
				assert.deepEqual(ordinary.options.tools, ["mcp"]);
				assert.ok(ordinary.options.mcpServers?.["pi_tools"]);
				await retainNativeEvidence("native-mcp-policy-blocked", fixture.manager, fixture.cwd);
			});
		},
	),
);

for (const nativeToolsEnabled of [true, false]) {
	registeredTests.push(
		test(
			`policy switch from nativeTools=${nativeToolsEnabled} preserves restore semantics and permits explicit cursor-abort recovery`,
			{ timeout: 60000 },
			async (t) => {
				await concurrentFixture(t, async ({ root, create }) => {
					process.env["PI_CURSOR_NATIVE_TOOLS"] = nativeToolsEnabled ? "1" : "0";
					const switcher = join(root, "switch-policy.mjs");
					await writeFile(
						switcher,
						`export default function(pi) { let handledResults = 0;
        pi.on("before_provider_headers", (_event, ctx) => {
          const count = ctx.sessionManager.getBranch().filter(e => e.type === "message" && e.message.role === "toolResult").length;
          if (count > handledResults) {
            handledResults = count; process.env.PI_CURSOR_NATIVE_TOOLS = ${JSON.stringify(nativeToolsEnabled ? "0" : "1")};
          }
        });
      }`,
					);
					/** @type {PromiseWithResolvers<void>} */
					const siblingEntered = Promise.withResolvers();
					/** @type {PromiseWithResolvers<void>} */
					const siblingRelease = Promise.withResolvers();
					let siblingAborted = false;
					const sibling = await create("live-policy-sibling", {
						tool: async (_id, _args, signal) => {
							requireDefined(signal, "sibling abort signal").addEventListener(
								"abort",
								() => {
									siblingAborted = true;
									siblingRelease.resolve();
								},
								{ once: true },
							);
							siblingEntered.resolve();
							await siblingRelease.promise;
							return { content: [{ type: "text", text: "sibling pending call survived" }], details: {} };
						},
					});
					const siblingPrompt = sibling.session.prompt("BRIDGE_FIXTURE");
					await siblingEntered.promise;
					const siblingSend = lastRecordedSend();
					const siblingAgentId = siblingSend.agentId;
					const siblingRunId = siblingSend.runId;
					let executions = 0;
					const owner = await create("live-policy-switch", {
						afterExtensions: [switcher],
						tool: async () => {
							executions++;
							return { content: [{ type: "text", text: "Pi work completed before policy switch" }], details: {} };
						},
					});

					const sendsBeforeEmptyCommand = state.sends.length;
					await owner.session.prompt("/cursor-abort");
					assert.equal(state.sends.length, sendsBeforeEmptyCommand, "no-owned-run command does not send a model turn");
					assert.equal(
						state.cancelled.includes(siblingRunId),
						false,
						"no-owned-run command must not fall back to another scope",
					);
					const resultsBefore = state.bridgeResults.length;
					await owner.session.prompt("BRIDGE_FIXTURE");
					assert.equal(executions, 1, "real Pi execution precedes continuation header hook");
					const mismatchMessage = lastAssistantMessage(owner.session);
					assert.equal(mismatchMessage.stopReason, "error");
					const mismatchError = requireString(mismatchMessage.errorMessage, "mismatch error message");
					assert.match(mismatchError, /native tool policy changed/i);
					const restorableRun = lastRecordedSend();
					assert.equal(
						state.bridgeResults.length,
						resultsBefore,
						"opposite-policy continuation must not deliver Pi results to the SDK MCP waiter",
					);
					assert.equal(
						state.cancelled.includes(restorableRun.runId),
						false,
						"ordinary rejection must not implicitly cancel the old run",
					);
					assert.equal(state.disposed.includes(restorableRun.agentId), false);
					await retainNativeEvidence(`native-policy-mismatch-${nativeToolsEnabled}`, owner.manager, owner.cwd);
					process.env["PI_CURSOR_NATIVE_TOOLS"] = nativeToolsEnabled ? "1" : "0";
					await owner.session.prompt("restore the prior native policy and continue");
					assert.equal(lastAssistantMessage(owner.session).stopReason, "stop");
					assert.equal(lastRecordedSend().agentId, restorableRun.agentId, "restoration keeps the original agent");
					assert.equal(state.bridgeResults.length, resultsBefore + 1, "only restoration delivers the prior Pi result");
					await retainNativeEvidence(`native-policy-restored-${nativeToolsEnabled}`, owner.manager, owner.cwd);

					// Create a second mismatch. Pi abort while already idle has no active
					// signal/event, so recovery must use the registered explicit command.
					await owner.session.prompt("BRIDGE_FIXTURE");
					const originalRun = lastRecordedSend();
					assert.equal(lastAssistantMessage(owner.session).stopReason, "error");
					assert.equal(state.cancelled.includes(originalRun.runId), false);
					assert.equal(owner.session.isIdle, true);
					assert.equal(owner.session.agent.signal, undefined);
					/** @type {string[]} */
					const idleAbortEvents = [];
					const unsubscribe = owner.session.subscribe((event) => {
						idleAbortEvents.push(event.type);
					});
					await owner.session.abort();
					unsubscribe();
					assert.deepEqual(idleAbortEvents, [], "idle Pi abort exposes no extension/provider abort event");
					assert.equal(
						state.cancelled.includes(originalRun.runId),
						false,
						"do not pretend idle Pi abort reached the old SDK run",
					);
					// A tree move that keeps the run's Pi result on the selected branch leaves the run recoverable.
					const pendingResult = requireDefined(
						owner.manager.getBranch().findLast(isToolResultEntry),
						"pending tool result entry",
					);
					assert.notEqual(pendingResult.id, owner.manager.getLeafId());
					await owner.session.navigateTree(pendingResult.id, { summarize: false });
					assert.equal(
						requireDefined(
							owner.manager.getBranch().findLast((entry) => entry.type === "message"),
							"last message entry after tree move",
						).id,
						pendingResult.id,
						"the mismatch error leaves the branch",
					);
					assert.equal(
						state.cancelled.includes(originalRun.runId),
						false,
						"same-branch tree navigation must not cancel the recoverable run",
					);
					assert.equal(
						state.disposed.includes(originalRun.agentId),
						false,
						"same-branch tree navigation must keep the recoverable run's agent",
					);
					const sendsBeforeCommand = state.sends.length;
					await owner.session.prompt("/cursor-abort");
					await retainNativeEvidence(`native-policy-explicit-abort-${nativeToolsEnabled}`, owner.manager, owner.cwd);
					assert.equal(state.sends.length, sendsBeforeCommand, "registered command must not send a model turn");
					assert.ok(
						state.cancelled.includes(originalRun.runId),
						"explicit scoped command must cancel the owned SDK run",
					);
					await owner.session.prompt("retry under the new native policy");
					const retry = lastAssistantMessage(owner.session);
					const retryRun = lastRecordedSend();
					await retainNativeEvidence(`native-policy-retry-${nativeToolsEnabled}`, owner.manager, owner.cwd);
					assert.equal(retry.stopReason, "stop", retry.errorMessage);
					assert.match(mismatchError, /restore the prior policy.*\/cursor-abort/i);
					assert.ok(
						state.cancelled.includes(originalRun.runId),
						"owned SDK run is cancelled, not orphaned after mismatch",
					);
					assert.ok(
						state.disposed.includes(originalRun.agentId),
						"owned agent is abandoned through the existing release path",
					);
					assert.notEqual(
						retryRun.agentId,
						originalRun.agentId,
						"retry acquires a new-policy agent rather than resending into the old one",
					);
					const replacement = requireDefined(
						state.created.find((agent) => agent.agentId === retryRun.agentId),
						"replacement agent",
					);
					assert.deepEqual(replacement.options.tools, nativeToolsEnabled ? ["mcp"] : undefined);
					assert.equal(executions, 2, "retry must not rerun either completed Pi tool");
					assert.equal(
						state.bridgeResults.length,
						resultsBefore + 1,
						"explicit cancellation/retry must not deliver the second stale Pi result",
					);
					const branch = SessionManager.open(requireSessionFile(owner.manager)).getBranch();
					assert.ok(branch.some(isBridgeToolResultEntry));
					assert.ok(
						branch.some(
							(entry) =>
								entry.type === "message" && isAssistantMessage(entry.message) && entry.message.stopReason === "error",
						),
					);
					const lastBranchAssistant = requireDefined(branch.findLast(isAssistantMessageEntry), "last branch assistant");
					assert.equal(readAssistantMessage(lastBranchAssistant).stopReason, "stop");

					assert.equal(
						state.disposed.includes(siblingAgentId),
						false,
						"owner release must not abandon the sibling agent",
					);
					assert.equal(state.cancelled.includes(siblingRunId), false);
					assert.equal(siblingAborted, false, "owner release must not abort the sibling's pending Pi execution");
					process.env["PI_CURSOR_NATIVE_TOOLS"] = nativeToolsEnabled ? "1" : "0";
					siblingRelease.resolve();
					await siblingPrompt;
					assert.equal(lastAssistantMessage(sibling.session).stopReason, "stop");
					assert.equal(
						state.bridgeResults.length,
						resultsBefore + 2,
						"only restoration and the sibling deliver their own Pi results",
					);
					await sibling.session.prompt("sibling continues with its unchanged policy");
					assert.equal(lastAssistantMessage(sibling.session).stopReason, "stop");
					assert.equal(lastRecordedSend().agentId, siblingAgentId);
					await retainNativeEvidence(`native-policy-sibling-${nativeToolsEnabled}`, sibling.manager, sibling.cwd);
				});
			},
		),
	);
}

for (const nativeToolsEnabled of [true, false]) {
	registeredTests.push(
		test(
			`explicit active Pi abort before provider preparation releases the pending nativeTools=${nativeToolsEnabled} run`,
			{ timeout: 60000 },
			async (t) => {
				await concurrentFixture(t, async ({ root, create }) => {
					process.env["PI_CURSOR_NATIVE_TOOLS"] = nativeToolsEnabled ? "1" : "0";
					const aborter = join(root, "abort-before-prepare.mjs");
					await writeFile(
						aborter,
						`export default function(pi) { let switched = false;
        pi.on("before_provider_headers", (_event, ctx) => {
          const branch = ctx.sessionManager.getBranch();
          const latestUser = branch.findLast(e => e.type === "message" && e.message.role === "user");
          if (JSON.stringify(latestUser?.message.content).includes("ABORT_BEFORE_PROVIDER")) { ctx.abort(); return; }
          if (!switched && branch.some(e => e.type === "message" && e.message.role === "toolResult")) {
            switched = true; process.env.PI_CURSOR_NATIVE_TOOLS = ${JSON.stringify(nativeToolsEnabled ? "0" : "1")};
          }
        });
      }`,
					);
					const owner = await create("active-abort-policy", { afterExtensions: [aborter] });
					const beforeResults = state.bridgeResults.length;
					await owner.session.prompt("BRIDGE_FIXTURE");
					assert.equal(lastAssistantMessage(owner.session).stopReason, "error");
					const originalRun = lastRecordedSend();
					assert.equal(state.cancelled.includes(originalRun.runId), false, "mismatch alone preserves the old run");
					await owner.session.prompt("ABORT_BEFORE_PROVIDER");
					await retainNativeEvidence(`native-policy-active-abort-${nativeToolsEnabled}`, owner.manager, owner.cwd);
					assert.equal(lastAssistantMessage(owner.session).stopReason, "aborted");
					assert.ok(
						state.cancelled.includes(originalRun.runId),
						"explicit active abort must release an old run even before a new prepared turn exists",
					);
					assert.ok(state.disposed.includes(originalRun.agentId));
					assert.equal(state.bridgeResults.length, beforeResults, "abort must not deliver the stale Pi result");
				});
			},
		),
	);
}

registeredTests.push(
	test(
		"cursor-abort explicitly aborts an active owning Pi turn while releasing its held SDK run",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				const owner = await create("command-active-sdk");
				state.heldCwds.add(owner.cwd);
				const beforeSends = state.sends.length;
				const running = owner.session.prompt("hold the SDK run until explicit abort");
				const deadline = Date.now() + 5000;
				while (state.sends.length === beforeSends && Date.now() < deadline) {
					await delay(5);
				}
				assert.equal(state.sends.length, beforeSends + 1);
				const held = lastRecordedSend();
				const activeSignal = owner.session.agent.signal;
				assert.ok(activeSignal && !activeSignal.aborted);
				await owner.session.prompt("/cursor-abort");
				await running;
				await retainNativeEvidence("native-command-active-sdk-abort", owner.manager, owner.cwd);
				assert.equal(activeSignal.aborted, true, "explicit command must also stop its active owning Pi loop");
				assert.ok(state.cancelled.includes(held.runId));
				assert.equal(
					state.sends.length,
					beforeSends + 1,
					"command must not continue into an automatic replacement send",
				);
				assert.equal(lastAssistantMessage(owner.session).stopReason, "aborted");
			});
		},
	),
);

registeredTests.push(
	test(
		"shared runtime keeps each session's tools, preferences and journal through sibling startup and shutdown",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create, copyExtension }) => {
				const { readCursorUsageView } = await import("../dist/cursor-usage-ledger.js");
				const a = await create("shared-A", {
					preferences: [["cursor-fast-state", { modelId: "fixture", fast: true }]],
				});
				const aStream = getCursorStreamSimpleRef(a.session);
				const b = await create("shared-B", {
					runtime: a.session.modelRuntime,
					bind: false,
					extensionPath: await copyExtension("shared-B"),
					preferences: [["cursor-fast-state", { modelId: "fixture", fast: false }]],
				});
				const sharedProvider = requireDefined(a.session.modelRuntime.getProvider("cursor"), "shared cursor provider");
				const sharedStreamRef = getCursorStreamSimpleRef(a.session);
				const sharedStream = sharedProvider.streamSimple.bind(undefined);
				assert.notEqual(sharedStreamRef, aStream);
				const initial = await runOwnedTurn(a, "before B starts", true);
				await b.session.bindExtensions({ mode: "rpc" });
				const bTurn = await runOwnedTurn(b, "BRIDGE_FIXTURE B owns the registration", false);
				const aTurn = await runOwnedTurn(a, "BRIDGE_FIXTURE while B is active", true);
				assert.deepEqual(
					state.bridgeResults.map((result) => (isRecord(result) ? result["content"] : undefined)),
					[[{ type: "text", text: "shared-B" }], [{ type: "text", text: "shared-A" }]],
				);
				await b.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				assert.equal(
					getCursorStreamSimpleRef(a.session),
					aStream,
					"shutting down the serving sibling hands registration back to a live sibling on the shared runtime",
				);
				const survivor = await runOwnedTurn(a, "after B shuts down", true);
				assert.equal(survivor.agentId, aTurn.agentId);
				for (const [owner, turns] of /** @type {Array<[typeof a, Array<typeof initial>]>} */ ([
					[a, [initial, aTurn, survivor]],
					[b, [bTurn]],
				])) {
					const sessionManager = SessionManager.open(requireSessionFile(owner.manager));
					const view = readUsageViewSummary(
						readCursorUsageView({ appendEntry() {} }, { ...a.session.extensionRunner.createContext(), sessionManager }),
					);
					assert.equal(view.persistenceStatus, "ok");
					assert.deepEqual(
						view.runIds,
						turns.map((turn) => turn.runId),
					);
				}
				const staleResult = await sharedStream(
					requireDefined(a.session.model, "session A model"),
					normalizeContext({ messages: [] }),
					{
						apiKey: "offline-fixture-only",
					},
				).result();
				assert.match(staleResult.errorMessage ?? "", /binding is not active/);
				let refreshedAfterHandoff = false;
				const liveProvider = requireDefined(
					a.session.modelRuntime.getRegisteredNativeProvider("cursor"),
					"registered cursor provider",
				);
				if (liveProvider.refreshModels) {
					const originalRefresh = liveProvider.refreshModels.bind(liveProvider);
					liveProvider.refreshModels = async (context) => {
						refreshedAfterHandoff = true;
						return originalRefresh(context);
					};
				} else {
					throw new Error("Expected refreshModels on registered cursor provider");
				}
				await a.session.prompt("/cursor-refresh-models");
				assert.equal(refreshedAfterHandoff, true, "catalog refresh runs on the surviving sibling without a reload");
				assert.equal(getCursorStreamSimpleRef(a.session), aStream);
				await a.session.reload();
				assert.notEqual(getCursorStreamSimpleRef(a.session), aStream);
				await runOwnedTurn(a, "after A reloads", true);
			});
		},
	),
);

for (const operation of ["ordinary", "bugreport"]) {
	registeredTests.push(
		test(
			`hidden unstarted shared B ${operation} cannot enter A after C overwrites B, shuts down and A refreshes`,
			{ timeout: 60000 },
			async (t) => {
				await concurrentFixture(t, async ({ create }) => {
					const a = await create("hidden-A");
					await a.session.prompt("A before sharing");
					const b = await create("hidden-B", { runtime: a.session.modelRuntime, bind: false });
					const c = await create("hidden-C", { runtime: a.session.modelRuntime, bind: false });
					await a.session.prompt("/cursor-refresh-models");
					await c.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
					await a.session.prompt("/cursor-refresh-models");
					await a.session.reload();
					const sessionFileA = requireSessionFile(a.manager);
					const beforeA = await readFile(sessionFileA, "utf8");
					const beforeSends = state.sends.length;
					const beforeStores = state.stores.length;
					if (operation === "ordinary") {
						await b.session.prompt("unbound B must not enter A");
						assert.match(lastAssistantMessage(b.session).errorMessage ?? "", /binding is not active/);
					} else {
						await assert.rejects(
							b.session.summarizeForBugReport({ hint: "hidden B", signal: t.signal }),
							/binding is not active/,
						);
					}
					assert.equal(state.sends.length, beforeSends);
					assert.equal(state.stores.length, beforeStores);
					assert.equal(await readFile(sessionFileA, "utf8"), beforeA);
					await b.session.bindExtensions({ mode: "rpc" });
					await runOwnedTurn(b, "bound B serves its own receipt through A");
					assert.equal(await readFile(sessionFileA, "utf8"), beforeA);
					await runOwnedTurn(a, "A with truthful receipt remains safe");
				});
			},
		),
	);
}

registeredTests.push(
	test(
		"catalog refresh awaiting auth cannot replace a sibling's native registration",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				const a = await create("refresh-A");
				const ownStream = getCursorStreamSimpleRef(a.session);
				const registry = a.session.extensionRunner.getModelRegistry();
				/** @type {PromiseWithResolvers<void>} */
				const enteredAuth = Promise.withResolvers();
				/** @type {PromiseWithResolvers<string>} */
				const auth = Promise.withResolvers();
				const getProviderAuth = registry.getProviderAuth.bind(registry);
				registry.getProviderAuth = async (...args) => {
					enteredAuth.resolve();
					await auth.promise;
					return getProviderAuth(...args);
				};
				const refreshing = a.session.prompt("/cursor-refresh-models");
				await enteredAuth.promise;
				const b = await create("refresh-B", { runtime: a.session.modelRuntime });
				const siblingStream = getCursorStreamSimpleRef(b.session);
				auth.resolve("offline-fixture-only");
				await refreshing;
				assert.notEqual(siblingStream, ownStream);
				assert.equal(getCursorStreamSimpleRef(a.session), siblingStream);
				await runOwnedTurn(a, "A keeps its own scope after stale refresh");
				await runOwnedTurn(b, "B retains its native registration");
			});
		},
	),
);

registeredTests.push(
	test(
		"native headers retain identity and mutations; only attributable side calls bypass receipts",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ root, create }) => {
				const key = Symbol.for("cursor-native-header-probe");
				/** @type {Array<{ phase: string; headers: ProviderHeaders | undefined }>} */
				const observed = [];
				Reflect.set(globalThis, key, observed);
				const before = join(root, "headers-before.mjs");
				const after = join(root, "headers-after.mjs");
				/** @type {Array<[string, string]>} */
				const hooks = [
					[before, "before"],
					[after, "after"],
				];
				for (const [path, phase] of hooks) {
					await writeFile(
						path,
						`export default function(pi) { pi.on("before_provider_headers", async (event) => {
        await Promise.resolve();
        event.headers["x-fixture-${phase}"] = "preserved";
        globalThis[Symbol.for("cursor-native-header-probe")].push({ phase: "${phase}", headers: event.headers });
      }); }`,
					);
				}
				try {
					const a = await create("headers-A", { beforeExtensions: [before], afterExtensions: [after] });
					const config = requireDefined(a.session.modelRuntime.getProvider("cursor"), "cursor provider config");
					/** @type {Array<ProviderHeaders | undefined>} */
					const headers = [];
					a.session.extensionRunner.getModelRegistry().registerProvider({
						...config,
						streamSimple: (model, context, options) => {
							headers.push(options?.headers);
							return config.streamSimple(model, context, options);
						},
					});
					await a.session.prompt("first headers");
					const target = requireDefined(a.manager.getEntries().find(isUserMessageEntry), "first user entry").id;
					await a.session.prompt("second headers");
					await a.session.navigateTree(target, { summarize: true });
					await a.session.prompt("third headers");
					await a.session.compact();
					await a.session.summarizeForBugReport({ hint: "headers retained", signal: t.signal });
					assert.ok(
						headers.length >= 6,
						"ordinary, tree, compaction and bug-report calls reached the registered provider",
					);
					assert.equal(observed.length, headers.length * 2);
					for (const [index, value] of headers.entries()) {
						assert.equal(observed[index * 2]?.headers, value);
						assert.equal(observed[index * 2 + 1]?.headers, value);
						const headerMap = requireDefined(value, `captured headers at index ${index}`);
						assert.equal(headerMap["x-fixture-before"], "preserved");
						assert.equal(headerMap["x-fixture-after"], "preserved");
					}
					const context = normalizeContext({
						messages: [{ role: "user", content: "side call", timestamp: Date.now() }],
					});
					const model = requireDefined(a.session.model, "session A model");
					/** @param {import("@earendil-works/pi-ai").SimpleStreamOptions} options */
					const sideCall = (options) =>
						config.streamSimple(model, context, { apiKey: "offline-fixture-only", ...options }).result();
					const beforeSends = state.sends.length;
					const capturedHeader = requireDefined(headers[0], "first captured headers");
					for (const options of [
						{ headers: capturedHeader },
						{ headers: capturedHeader, sessionId: a.manager.getSessionId() },
						{ sessionId: "unknown" },
					]) {
						const result = await sideCall(options);
						assert.match(result.errorMessage ?? "", /no native session request receipt/);
						assert.match(
							result.errorMessage ?? "",
							/owning AgentSession's stream path or an independent child AgentSession/,
						);
					}
					assert.equal(state.sends.length, beforeSends);
					for (const options of [{}, { headers: {} }]) {
						const beforeAgents = state.created.length;
						const result = await sideCall(options);
						assert.equal(result.stopReason, "stop", result.errorMessage);
						assertIsolatedSummarySend(a.cwd, beforeAgents);
					}
				} finally {
					Reflect.deleteProperty(globalThis, key);
				}
			});
		},
	),
);

await Promise.all(registeredTests);
