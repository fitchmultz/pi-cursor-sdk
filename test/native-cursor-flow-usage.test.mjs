import assert from "node:assert/strict";
import test from "node:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	concurrentFixture,
	retainNativeEvidence,
	SessionManager,
	setupNativeCursorHarness,
	state,
} from "./helpers/native-cursor-harness.mjs";
import {
	customData,
	lastAssistantEntry,
	readJsonLines,
	record,
	records,
	required,
	sessionFile,
} from "./helpers/native-cursor-flow-support.mjs";

/** @typedef {import("@earendil-works/pi-ai").AssistantMessage} AssistantMessage */

setupNativeCursorHarness();

/** @type {Promise<void>[]} */
const pending = [];

for (const scenario of [
	"context edit",
	"retained clock skew",
	"equal checkpoint clock",
	"quoted wrapper",
	"transformed request",
]) {
	pending.push(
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
		),
	);
}

for (const pressure of [false, true]) {
	pending.push(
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
								(observation) =>
									Array.isArray(observation["deletedRunIds"]) && observation["deletedRunIds"].length === 0,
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
		),
	);
}

await Promise.all(pending);
