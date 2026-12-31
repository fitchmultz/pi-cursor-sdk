import assert from "node:assert/strict";
import test from "node:test";
import {
	concurrentFixture,
	retainNativeEvidence,
	SessionManager,
	setupNativeCursorHarness,
	state,
} from "./helpers/native-cursor-harness.mjs";
import {
	hasResumeHandleForAgent,
	isBridgeToolResultEntry,
	isResumeHandleTag,
	isToolResultEntry,
	isUserMessageEntry,
	lastAssistantMessage,
	lastRecordedSend,
	readAssistantMessage,
	readResumeHandle,
	requireDefined,
	requireSessionFile,
} from "./helpers/native-cursor-ownership-support.mjs";

setupNativeCursorHarness();

/** @type {Array<Promise<void>>} */
const registeredTests = [];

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
				assert.equal(hasResumeHandleForAgent(a.manager.getBranch(), interrupted.agentId), false);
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
					continued.filter(isResumeHandleTag),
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
				assert.equal(hasResumeHandleForAgent(a.manager.getBranch(), interrupted.agentId), false);
				await retainNativeEvidence("native-bridge-delivered-kept-tree", a.manager, a.cwd);
			});
		},
	),
);

await Promise.all(registeredTests);
