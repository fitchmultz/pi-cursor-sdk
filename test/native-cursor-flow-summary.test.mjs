import assert from "node:assert/strict";
import test from "node:test";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
	concurrentFixture,
	retainNativeEvidence,
	setupNativeCursorHarness,
	state,
} from "./helpers/native-cursor-harness.mjs";
import {
	assertStopped,
	createdAgent,
	customData,
	firstUserId,
	lastSend,
	record,
	required,
	sessionFile,
} from "./helpers/native-cursor-flow-support.mjs";

setupNativeCursorHarness();

/** @type {Promise<void>[]} */
const pending = [];

for (const operation of ["compact", "tree", "bugreport"]) {
	pending.push(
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
										e.type === "custom" &&
										["cursor-sdk-agent-lineage", "cursor-sdk-agent-resume"].includes(e.customType),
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
					if (operation === "compact") {
						assert.ok(a.manager.getEntries().some((entry) => entry.type === "compaction"));
						assert.match(lastSend().message.text, /OWNER_A/, "a manual compaction bootstraps the next Cursor turn");
					}
					assert.equal(resumed.options.mode, "plan");
					assert.ok(resumed.options.mcpServers?.["pi_tools"], "ordinary bridge restored after summary");
					assert.deepEqual(Object.keys(required(resumed.options.agents)), ["reviewer"]);
					await retainNativeEvidence(`auxiliary-${operation}`, a.manager, a.cwd);
				});
			},
		),
	);
}

for (const failure of ["cancel", "error"]) {
	pending.push(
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
		),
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

await Promise.all(pending);
