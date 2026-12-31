import assert from "node:assert/strict";
import test from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	concurrentFixture,
	createAgentSession,
	SessionManager,
	setupNativeCursorHarness,
	state,
} from "./helpers/native-cursor-harness.mjs";
import {
	assertStopped,
	createdAgent,
	customData,
	finalAssistant,
	firstUserId,
	lastAssistantEntry,
	lastSend,
	required,
	sessionFile,
} from "./helpers/native-cursor-flow-support.mjs";

/**
 * @typedef {import("@earendil-works/pi-coding-agent").AgentSession} NativeSession
 * @typedef {import("@earendil-works/pi-ai").AssistantMessage} AssistantMessage
 * @typedef {{flags: Array<[string, boolean | string]>}} WorkingSession
 * @typedef {{state: WorkingSession; assertHeld(): void; release(): Promise<void>}} WorkingSessionHold
 */

setupNativeCursorHarness();

/** @type {Promise<void>[]} */
const pending = [];

/**
 * Only the fork exposes working-session handoffs.
 * @param {NativeSession} session
 * @returns {session is NativeSession & {acquireWorkingSession(options: {boundary: "settled"}): Promise<WorkingSessionHold>}}
 */
function supportsWorkingSession(session) {
	return "acquireWorkingSession" in session && typeof session.acquireWorkingSession === "function";
}

/** @param {{dispose(): void | Promise<void>}} session */
async function disposeRestoredSession(session) {
	await session.dispose();
}

pending.push(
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
					await disposeRestoredSession(restored);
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
	),
);

for (const runtime of ["local", "cloud"]) {
	pending.push(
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
						assert.equal(
							duringChild.results,
							before.results,
							"child must not resolve the parent's pending bridge call",
						);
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
						}
					} finally {
						Reflect.deleteProperty(globalThis, key);
					}
				});
			},
		),
	);
}

pending.push(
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
	),
);

pending.push(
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
	),
);

pending.push(
	test(
		"after leaving an interrupted replay branch, Cursor sends the new input and reload closes its pool",
		{ timeout: 30000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				const { session, manager } = await create("replay-branch");
				await session.prompt("initial turn");
				const target = firstUserId(manager.getEntries());
				/** @type {Promise<void> | undefined} */
				let aborting;
				const unsubscribe = session.subscribe((event) => {
					if (event.type === "tool_execution_start") {
						aborting ??= session.abort();
					}
				});
				try {
					await session.prompt("REPLAY_FIXTURE interrupted turn");
					await required(aborting);
				} finally {
					unsubscribe();
				}
				const abandoned = lastSend();
				const beforeTree = state.sends.length;
				await session.navigateTree(target, { summarize: false });
				await session.prompt("after tree");
				assert.equal(state.sends.length, beforeTree + 1);
				const next = lastSend();
				assert.notEqual(next.agentId, abandoned.agentId);
				assert.match(next.message.text, /User: after tree/);
				assertStopped(session);
				assert.match(
					JSON.stringify(finalAssistant(session.messages).content),
					new RegExp(`OFFLINE_CURSOR_DONE_${beforeTree + 1}`),
				);

				await session.reload();
				await session.prompt("after reload");
				assertStopped(session);
				assert.notEqual(lastSend().agentId, next.agentId);
				assert.ok(state.disposed.includes(next.agentId));
				await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				assert.equal(state.disposed.length, state.created.length);
				assert.ok(state.stores.every((store) => store.disposed === true));
			});
		},
	),
);

await Promise.all(pending);
