import assert from "node:assert/strict";
import test from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
	concurrentFixture,
	expectedExtensionMessageText,
	hostProjectsMessageOrigins,
	retainNativeEvidence,
	SessionManager,
	setupNativeCursorHarness,
	state,
} from "./helpers/native-cursor-harness.mjs";
import {
	assertStopped,
	customData,
	deferred,
	finalAssistant,
	lastSend,
	required,
	sessionFile,
} from "./helpers/native-cursor-flow-support.mjs";

setupNativeCursorHarness();

/** @type {Promise<void>[]} */
const pending = [];

for (const scenario of ["custom", "native", "revert", "missing", "image", "queued", "settled"]) {
	pending.push(
		test(
			`background input after a tool result stays on the pooled agent: ${scenario}`,
			{ timeout: 10000 },
			async (t) => {
				await concurrentFixture(t, async ({ root, create }) => {
					process.env["PI_CURSOR_LOCAL_RESUME"] = "1";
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
          if (event.toolName !== "${native ? "read" : "fixture_bridge"}") return;
          pi.sendMessage({ customType: "subagent-notify", content: "child finished", display: true }, { deliverAs: "steer" });
        });
        pi.on("context_with_system", ({ messages }) => {
          const last = messages.at(-1);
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
					const notice = "<notice>child finished</notice>";
					const expectedNotice = expectedExtensionMessageText("notifications", notice);
					assert.deepEqual(state.steers, canSteer ? [{ id: first.runId, text: expectedNotice }] : []);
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
						assert.doesNotMatch(text, /REPLAY_FIXTURE|Historical tool/);
						if (scenario === "image") {
							const expectedImageText = hostProjectsMessageOrigins
								? `[extension:notifications]\n${notice}\n[attached image]\n[/extension]`
								: `${notice}\n[attached image]`;
							assert.ok(
								text.includes(expectedImageText),
								`expected ${JSON.stringify(expectedImageText)} in ${JSON.stringify(text)}`,
							);
							if (!hostProjectsMessageOrigins) {
								assert.doesNotMatch(text, /\[extension:notifications\]|\[\/extension\]/);
							}
							assert.ok("images" in message);
							assert.deepEqual(message.images, [{ data: "AQID", mimeType: "image/png" }]);
						} else {
							assert.ok(
								text.includes(expectedNotice),
								`expected ${JSON.stringify(expectedNotice)} in ${JSON.stringify(text)}`,
							);
						}
					}
					const branch = SessionManager.open(sessionFile(manager)).getBranch();
					const handle = customData(branch, "cursor-sdk-agent-resume").at(-1);
					assert.equal(handle?.["agentId"], first.agentId);
					assert.equal(
						branch.filter((e) => e.type === "custom_message" && e.customType === "subagent-notify").length,
						1,
					);
					await session.prompt("ordinary next request");
					assertStopped(session);
					assert.equal(state.created.length, 1);
					assert.ok(state.sends.every((send) => send.agentId === first.agentId));
					assert.match(lastSend().message.text, /User: ordinary next request/);
					assert.doesNotMatch(lastSend().message.text, /Cursor SDK tool boundary|child finished|REPLAY_FIXTURE/);
				});
			},
		),
	);
}

pending.push(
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
				await session.prompt("BRIDGE_FIXTURE REPLAY_FIXTURE");
				assertStopped(session);
				assert.deepEqual(
					manager
						.getBranch()
						.flatMap((e) =>
							"customType" in e && e.customType === "notice-injected-after" ? ["data" in e ? e.data : undefined] : [],
						),
					["fixture_bridge", "read"],
				);
				assert.equal(state.sends.length, 1, "no duplicate follow-up after batch two");
				const first = required(state.sends[0]);
				assert.deepEqual(state.steers, [{ id: first.runId, text: "same observation" }]);
				assert.doesNotMatch(await readFile(sessionFile(manager), "utf8"), /same observation/);
				await session.prompt("ordinary next request");
				assertStopped(session);
				assert.equal(lastSend().agentId, first.agentId);
				assert.doesNotMatch(lastSend().message.text, /same observation/);
			});
		},
	),
);

pending.push(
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
	),
);

pending.push(
	test(
		"user input queued during an aborted Cursor run reaches the next ordinary turn",
		{ timeout: 30000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				const { session, manager } = await create("abort-queue");
				const running = session.prompt("CANCEL_FIXTURE");
				try {
					while (state.sends.at(-1)?.message.text.includes("CANCEL_FIXTURE") !== true) {
						await delay(10, undefined, { signal: t.signal });
					}
					await session.steer("queued request boundary");
				} finally {
					await session.abort();
					await running;
				}
				assert.ok(state.cancelled.includes(required(state.sends[0]).runId));
				await session.prompt("resume after abort");
				assertStopped(session);
				assert.match(lastSend().message.text, /queued request boundary/);
				assert.match(await readFile(sessionFile(manager), "utf8"), /queued request boundary/);
			});
		},
	),
);

await Promise.all(pending);
