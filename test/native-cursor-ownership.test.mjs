import assert from "node:assert/strict";
import { readFile, realpath } from "node:fs/promises";
import { toNamespacedPath } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import {
	concurrentFixture,
	retainNativeEvidence,
	SessionManager,
	setupNativeCursorHarness,
	state,
	storeRootOf,
} from "./helpers/native-cursor-harness.mjs";
import {
	isAssistantMessageEntry,
	isBridgeToolResultEntry,
	isRecord,
	isUserMessageEntry,
	lastAssistantMessage,
	lastRecordedSend,
	lastResumeHandle,
	readAssistantMessage,
	readToolResultMessage,
	requireDefined,
	requireSessionFile,
	requireString,
	sessionlessHost,
} from "./helpers/native-cursor-ownership-support.mjs";

setupNativeCursorHarness();

/** @type {Array<Promise<void>>} */
const registeredTests = [];

/**
 * @typedef {import("@earendil-works/pi-coding-agent").SessionEntry} SessionEntry
 */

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
				for (let index = 0; index < 3; index++) {
					await a.session.prompt(`A repeated request ${index}`);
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

await Promise.all(registeredTests);
