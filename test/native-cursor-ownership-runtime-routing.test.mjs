import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import {
	assertIsolatedSummarySend,
	concurrentFixture,
	retainNativeEvidence,
	SessionManager,
	setupNativeCursorHarness,
	state,
} from "./helpers/native-cursor-harness.mjs";
import {
	isRecord,
	isUserMessageEntry,
	lastAssistantMessage,
	lastRecordedSend,
	requireDefined,
	requireSessionFile,
	sessionlessHost,
} from "./helpers/native-cursor-ownership-support.mjs";

setupNativeCursorHarness();

/** @type {Array<Promise<void>>} */
const registeredTests = [];

/**
 * @typedef {import("./helpers/native-cursor-harness.mjs").NativeAgentSession} NativeAgentSession
 * @typedef {import("@earendil-works/pi-ai").ProviderHeaders} ProviderHeaders
 */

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

registeredTests.push(
	test(
		"hidden unstarted shared B cannot enter A via bugreport or ordinary prompts after C overwrites B, shuts down and A refreshes",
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
				await assert.rejects(
					b.session.summarizeForBugReport({ hint: "hidden B", signal: t.signal }),
					/binding is not active/,
				);
				assert.equal(state.sends.length, beforeSends);
				assert.equal(state.stores.length, beforeStores);
				assert.equal(await readFile(sessionFileA, "utf8"), beforeA);
				await b.session.prompt("unbound B must not enter A");
				assert.match(lastAssistantMessage(b.session).errorMessage ?? "", /binding is not active/);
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
