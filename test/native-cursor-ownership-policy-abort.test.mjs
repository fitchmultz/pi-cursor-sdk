import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import {
	assertIsolatedSummarySend,
	concurrentFixture,
	retainNativeEvidence,
	SessionManager,
	setupNativeCursorHarness,
	state,
} from "./helpers/native-cursor-harness.mjs";
import {
	isAssistantMessage,
	isAssistantMessageEntry,
	isBridgeToolResultEntry,
	isRecord,
	isToolResultEntry,
	lastAssistantMessage,
	lastRecordedSend,
	readAssistantMessage,
	readToolResultMessage,
	requireDefined,
	requireSessionFile,
	requireString,
} from "./helpers/native-cursor-ownership-support.mjs";

setupNativeCursorHarness();

/** @type {Array<Promise<void>>} */
const registeredTests = [];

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
					assert.match(mismatchError, /restore the prior policy.*\/cursor-abort/i);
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

					// Create a second mismatch. Pi abort while already idle does not cancel
					// the old SDK run, so recovery must use the registered explicit command.
					await owner.session.prompt("BRIDGE_FIXTURE");
					const originalRun = lastRecordedSend();
					assert.equal(lastAssistantMessage(owner.session).stopReason, "error");
					await owner.session.abort();
					assert.equal(
						state.cancelled.includes(originalRun.runId),
						false,
						"idle Pi abort must not claim to cancel the old SDK run",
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

registeredTests.push(
	test(
		"explicit active Pi abort before provider preparation releases the pending mismatched run",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ root, create }) => {
				process.env["PI_CURSOR_NATIVE_TOOLS"] = "1";
				const aborter = join(root, "abort-before-prepare.mjs");
				await writeFile(
					aborter,
					`export default function(pi) { let switched = false;
      pi.on("before_provider_headers", (_event, ctx) => {
        const branch = ctx.sessionManager.getBranch();
        const latestUser = branch.findLast(e => e.type === "message" && e.message.role === "user");
        if (JSON.stringify(latestUser?.message.content).includes("ABORT_BEFORE_PROVIDER")) { ctx.abort(); return; }
        if (!switched && branch.some(e => e.type === "message" && e.message.role === "toolResult")) {
          switched = true; process.env.PI_CURSOR_NATIVE_TOOLS = "0";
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
				await retainNativeEvidence("native-policy-active-abort", owner.manager, owner.cwd);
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
					await delay(5, undefined, { signal: t.signal });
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

await Promise.all(registeredTests);
