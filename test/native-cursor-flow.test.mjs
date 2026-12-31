import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import {
	concurrentFixture,
	PiAgent,
	retainNativeEvidence,
	setupNativeCursorHarness,
	state,
} from "./helpers/native-cursor-harness.mjs";
import {
	assertStopped,
	bootstrapCapture,
	capabilityNotices,
	captureNativeOutput,
	deferred,
	finalAssistant,
	lastSend,
	readJsonLines,
	record,
	records,
	required,
	sessionFile,
} from "./helpers/native-cursor-flow-support.mjs";

/**
 * @typedef {import("@earendil-works/pi-ai").AssistantMessage} AssistantMessage
 * @typedef {import("@earendil-works/pi-agent-core").AgentMessage} AgentMessage
 */

setupNativeCursorHarness();

/** @type {Promise<void>[]} */
const pending = [];

pending.push(
	test(
		"Pi executes bridged tools once and displays SDK results without replaying their side effects",
		{ timeout: 30000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				let bridgeCalls = 0;
				const { session, manager, cwd } = await create("bridge-and-replay", {
					tool: async (_id, { value }) => {
						bridgeCalls++;
						return { content: [{ type: "text", text: value }], details: {} };
					},
				});
				await session.prompt("BRIDGE_FIXTURE REPLAY_FIXTURE");
				assertStopped(session);
				assert.equal(bridgeCalls, 1);
				assert.equal(state.bridgeResults.length, 1);
				assert.equal(record(state.bridgeResults[0])["isError"], undefined);
				assert.equal(state.sends.length, 1, "Pi bridge and replay continue the same SDK run");
				const results = manager
					.getEntries()
					.flatMap((entry) => (entry.type === "message" && entry.message.role === "toolResult" ? [entry.message] : []));
				assert.deepEqual(
					results.map((result) => result.toolName).sort((a, b) => a.localeCompare(b)),
					["fixture_bridge", "read"],
				);
				assert.ok(results.every((result) => !result.isError));
				assert.match(
					JSON.stringify(results.find((result) => result.toolName === "read")?.content),
					/recorded offline read/,
				);
				await assert.rejects(readFile(join(cwd, "never-read.txt")), { code: "ENOENT" });
				assert.match(JSON.stringify(finalAssistant(session.messages).content), /OFFLINE_CURSOR_DONE_1/);
				const first = lastSend();
				assert.match(first.message.text, /OWNER_bridge-and-replay/);
				await session.prompt("incremental followup");
				assertStopped(session);
				assert.equal(lastSend().agentId, first.agentId);
				assert.match(lastSend().message.text, /incremental followup/);
				assert.doesNotMatch(lastSend().message.text, /OWNER_bridge-and-replay/);
				const { input, cacheRead, output, totalTokens } = finalAssistant(session.messages).usage;
				assert.deepEqual(
					{ input, cacheRead, output, totalTokens },
					{ input: 7, cacheRead: 3, output: 2, totalTokens: 12 },
				);
			});
		},
	),
);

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
	pending.push(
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
						assert.doesNotMatch(
							JSON.stringify(rejected.content),
							/recorded offline read|B filesystem must not be read/,
						);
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
		),
	);
}

for (const cleanup of ["answer", "abort", "shutdown", "deadline"]) {
	const title =
		cleanup === "answer"
			? "real deferred bridged question survives idle abandonment and resumes the same SDK run"
			: `real pending bridge work still cleans up exactly once on ${cleanup}`;
	pending.push(
		test(title, { timeout: 60000 }, async (t) => {
			/** @param {string[] | undefined} retained */
			const exercise = (retained) =>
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
					const before = { sends: state.sends.length, results: state.bridgeResults.length };
					const outputReady = deferred(),
						outputEmitted = deferred();
					if (retained !== undefined) {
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
					}
					const running = owner.session.prompt("BRIDGE_FIXTURE");
					try {
						await entered.promise;
						if (retained !== undefined) {
							outputReady.resolve();
							await outputEmitted.promise;
							const output = retained.join("");
							assert.doesNotMatch(output, /local-plugins-bootstrap|managed_skills|shell-parser:/);
							assert.match(output, /Cursor skipped a local plugin/);
							assert.match(output, /Cursor shell analysis is degraded/);
						}
						const send = required(state.sends[before.sends]);
						if (cleanup === "answer") {
							await delay(80, undefined, { signal: t.signal });
							assert.equal(state.cancelled.includes(send.runId), false, "pending Pi execution is not idle abandonment");
							assert.equal(state.disposed.includes(send.agentId), false);
							assert.equal(state.bridgeResults.length, before.results);
						}
						if (cleanup === "answer") {
							answer.resolve();
						} else if (cleanup === "abort") {
							await owner.session.abort();
						} else if (cleanup === "shutdown") {
							await owner.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
						}
						await running;
						assert.equal(state.sends.length, before.sends + 1, "no fresh SDK send for continuation or cleanup");
						if (cleanup === "answer") {
							assert.equal(executionAborts, 0);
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
						if (retained !== undefined) {
							assert.deepEqual(
								capabilityNotices(owner.manager).map((e) => e["kind"]),
								["outsidePlugin", "parserUnavailable"],
							);
							assert.doesNotMatch(
								await readFile(sessionFile(owner.manager), "utf8"),
								/symlink target|natives are unavailable in this artifact/,
							);
						}
					} finally {
						outputReady.resolve();
						answer.resolve();
						await running;
					}
				});
			if (cleanup === "answer") {
				await captureNativeOutput(exercise);
			} else {
				await exercise(undefined);
			}
		}),
	);
}

await Promise.all(pending);
