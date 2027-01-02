import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { z } from "zod";
import { writeRawTestEvidence } from "./helpers/raw-test-evidence.mjs";
import {
	concurrentFixture,
	expectedExtensionMessageText,
	retainNativeEvidence,
	setupNativeCursorHarness,
	state,
} from "./helpers/native-cursor-harness.mjs";

setupNativeCursorHarness();

/** @type {Array<Promise<void>>} */
const registeredTests = [];

const GITHUB_SOFT_GUIDANCE = "Do not comment on GitHub issues or PRs unless the user asked.";

/** @type {import("@earendil-works/pi-ai").ImageContent} */
const FIRST_PNG_IMAGE = {
	type: "image",
	mimeType: "image/png",
	data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
};

/** @type {import("@earendil-works/pi-ai").ImageContent} */
const SECOND_PNG_IMAGE = {
	type: "image",
	mimeType: "image/png",
	data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAEElEQVR4AQEFAPr/AFr/AH8E6QHZ96OSLAAAAABJRU5ErkJggg==",
};

/**
 * @template T
 * @param {T | undefined | null} value
 * @param {string} label
 * @returns {T}
 */
function requireDefined(value, label) {
	if (value === undefined || value === null) {
		throw new Error(`Expected ${label}`);
	}
	return value;
}

/**
 * @param {import("./helpers/native-cursor-harness.mjs").NativeAgentSession} session
 * @param {string} label
 */
function assertLastTurnStopped(session, label) {
	const lastMessage = requireDefined(session.messages.at(-1), `${label} assistant message`);
	assert.equal(lastMessage.role, "assistant", `${label} last message must be assistant`);
	assert.equal(lastMessage.stopReason, "stop", `${label}: ${lastMessage.errorMessage ?? lastMessage.stopReason}`);
}

/**
 * @param {string} filename
 * @param {() => unknown} buildPayload
 */
function writeEvidenceJson(filename, buildPayload) {
	const dir = process.env["PI_CURSOR_TEST_EVIDENCE_DIR"];
	if (dir !== undefined && dir !== "") {
		writeRawTestEvidence(dir, filename, JSON.stringify(buildPayload(), null, 2));
	}
}

const sessionEntry = z.object({
	type: z.string(),
	customType: z.string().optional(),
	display: z.boolean().optional(),
	data: z.unknown().optional(),
});
const usageData = z.object({
	kind: z.string(),
	turnId: z.string(),
	runId: z.string().optional(),
	origin: z.object({ sessionId: z.string(), anchorId: z.string() }),
});

registeredTests.push(
	test(
		"native user origin survives hidden notices, budgeted bootstrap, incremental images and custom-only continuation",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ root, create }) => {
				process.env["PI_CURSOR_LOCAL_RESUME"] = "1";
				const notice = join(root, "native-notice.mjs");
				await writeFile(
					notice,
					`export default function(pi) {
      let continueOnce;
      pi.on("before_agent_start", event => {
        continueOnce = ["BUDGETED_NATIVE_REQUEST", "RESET_ONLY_NATIVE_REQUEST"].includes(event.prompt) ? event.prompt : undefined;
        return { message: { customType: "native-notice", content: "HIDDEN_NATIVE_NOTICE", display: false } };
      });
      pi.on("agent_before_settle", (event, ctx) => {
        if (!continueOnce) return;
        const edits = continueOnce === "RESET_ONLY_NATIVE_REQUEST" ? [{ type: "context_edit",
          targetId: ctx.sessionManager.getBranch().find(e => e.type === "message" && e.message.role === "user").id,
          replacement: { content: "Edited historical native input" } }] : [];
        continueOnce = undefined;
        return { entries: [...event.entries, ...edits, { type: "custom_message", customType: "native-continuation",
          content: "CUSTOM_ONLY_CONTINUATION", display: false }], continue: true };
      });
    }`,
				);
				const owner = await create("native-input", { afterExtensions: [notice] });
				const config = requireDefined(owner.session.modelRuntime.getProvider("cursor"), "cursor provider");
				/** @type {Array<{ providerRoles: string[], nativeRoles: string[], customTypes: unknown[] }>} */
				const boundaries = [];
				const registrationRefresh = Promise.withResolvers();
				owner.session.extensionRunner.getModelRegistry().registerProvider({
					...config,
					...(config.refreshModels
						? {
								refreshModels: async (context) => {
									try {
										await config.refreshModels?.(context);
									} finally {
										if (!context.allowNetwork) {
											registrationRefresh.resolve(undefined);
										}
									}
								},
							}
						: {}),
					streamSimple: (model, context, options) => {
						boundaries.push({
							providerRoles: context.messages.map((m) => m.role),
							nativeRoles: owner.manager.buildSessionProjection().messages.map((m) => m.role),
							customTypes: context.messages.map((m) => ("customType" in m ? (m.customType ?? null) : null)),
						});
						return config.streamSimple(model, context, options);
					},
				});
				if (config.refreshModels) {
					await registrationRefresh.promise;
				}
				const initialModel = requireDefined(owner.session.model, "session model");
				await owner.session.setModel({ ...initialModel, contextWindow: 4096, maxTokens: 1024 });
				const start = state.sends.length;
				await owner.session.prompt(`OLD_NATIVE_REQUEST ${"old history ".repeat(3000)}`, {
					images: [FIRST_PNG_IMAGE],
				});
				assertLastTurnStopped(owner.session, "first native prompt");
				writeEvidenceJson("native-input-first-send.json", () => {
					const user = owner.manager.buildSessionProjection().messages.findLast((m) => m.role === "user");
					assert.ok(user !== undefined && typeof user.content !== "string");
					return {
						send: state.sends.at(-1),
						boundary: boundaries.at(-1),
						userImages: user.content.filter((b) => b.type === "image"),
					};
				});
				const firstSend = requireDefined(state.sends.at(-1), "first send");
				assert.deepEqual(
					firstSend.message.images,
					[{ data: FIRST_PNG_IMAGE.data, mimeType: FIRST_PNG_IMAGE.mimeType }],
					"actual user image must survive the host's trailing custom→user conversion",
				);
				const firstBoundary = requireDefined(boundaries[0], "first boundary");
				assert.deepEqual(firstBoundary.nativeRoles, ["system", "user", "custom"]);
				assert.deepEqual(
					firstBoundary.providerRoles,
					["system", "user", "user"],
					"installed Pi conversion erases custom origin before provider dispatch",
				);
				assert.ok(firstBoundary.customTypes.every((value) => value === null));
				const hiddenNotice = `Background context: ${expectedExtensionMessageText("native-notice", "HIDDEN_NATIVE_NOTICE")}`;
				const continuationNotice = `Background context: ${expectedExtensionMessageText("native-notice", "CUSTOM_ONLY_CONTINUATION")}`;
				const originalAgent = firstSend.agentId;
				await owner.session.prompt("LATEST_NATIVE_REQUEST", { images: [SECOND_PNG_IMAGE] });
				assertLastTurnStopped(owner.session, "latest native prompt");
				const send = requireDefined(state.sends.at(-1), "latest send");
				assert.equal(send.agentId, originalAgent, "hidden notices must not force a new ordinary session agent");
				assert.match(send.message.text, /User: LATEST_NATIVE_REQUEST/);
				assert.ok(send.message.text.includes(hiddenNotice), `expected ${hiddenNotice} in send payload`);
				assert.ok(
					send.message.text.indexOf("User: LATEST_NATIVE_REQUEST") < send.message.text.indexOf(hiddenNotice),
					"actual native request precedes its pending notice in the SDK payload",
				);
				assert.doesNotMatch(send.message.text, /OLD_NATIVE_REQUEST/);
				assert.deepEqual(send.message.images, [{ data: SECOND_PNG_IMAGE.data, mimeType: SECOND_PNG_IMAGE.mimeType }]);
				await owner.session.prompt("TEXT_ONLY_NATIVE_REQUEST");
				assertLastTurnStopped(owner.session, "text-only native prompt");
				const textOnlySend = requireDefined(state.sends.at(-1), "text-only send");
				assert.equal(
					textOnlySend.message.images,
					undefined,
					"a new image-free native request cannot reuse an old attachment",
				);
				assert.equal(textOnlySend.agentId, originalAgent);
				await owner.session.reload();
				const reloadedModel = requireDefined(owner.session.model, "reloaded session model");
				await owner.session.setModel({ ...reloadedModel, contextWindow: 4096, maxTokens: 1024 });
				await owner.session.prompt("BUDGETED_NATIVE_REQUEST", { images: [SECOND_PNG_IMAGE] });
				assertLastTurnStopped(owner.session, "budgeted native prompt");
				const sends = state.sends.slice(start);
				const bootstrap = requireDefined(sends.at(-2), "bootstrap send");
				assert.match(bootstrap.message.text, /Cursor SDK tool boundary:/);
				assert.match(bootstrap.message.text, /Earlier transcript omitted/);
				assert.match(bootstrap.message.text, /User: BUDGETED_NATIVE_REQUEST/);
				assert.ok(bootstrap.message.text.includes(hiddenNotice), `expected ${hiddenNotice} in bootstrap payload`);
				assert.deepEqual(bootstrap.message.images, [
					{ data: SECOND_PNG_IMAGE.data, mimeType: SECOND_PNG_IMAGE.mimeType },
				]);
				const continuation = requireDefined(sends.at(-1), "continuation send");
				assert.equal(continuation.agentId, bootstrap.agentId);
				assert.ok(
					continuation.message.text.includes(continuationNotice),
					`expected ${continuationNotice} in continuation payload`,
				);
				assert.doesNotMatch(continuation.message.text, /BUDGETED_NATIVE_REQUEST|HIDDEN_NATIVE_NOTICE/);
				assert.equal(continuation.message.images, undefined, "no native user was submitted for this continuation");
				await owner.session.prompt("RESET_ONLY_NATIVE_REQUEST", { images: [SECOND_PNG_IMAGE] });
				assertLastTurnStopped(owner.session, "reset continuation native prompt");
				await retainNativeEvidence("native-input", owner.manager, owner.cwd);
				writeEvidenceJson("native-input-payloads.json", () => ({ sends: state.sends.slice(start), boundaries }));
				const resetContinuation = requireDefined(state.sends.at(-1), "reset continuation send");
				const previousResetSend = requireDefined(state.sends.at(-2), "previous reset send");
				assert.notEqual(
					resetContinuation.agentId,
					previousResetSend.agentId,
					"the native context edit requires a fresh bootstrap",
				);
				assert.ok(
					resetContinuation.message.text.includes(continuationNotice),
					`expected ${continuationNotice} in reset continuation payload`,
				);
				assert.match(
					resetContinuation.message.text,
					/No new user request was submitted; earlier user requests are history/,
				);
				assert.doesNotMatch(resetContinuation.message.text, /Answer the latest user request above/);
				assert.equal(
					resetContinuation.message.images,
					undefined,
					"even a full bootstrap without new native input cannot resend an old image",
				);
				const sessionFile = owner.manager.getSessionFile();
				assert.ok(sessionFile !== undefined);
				const persisted = (await readFile(sessionFile, "utf8"))
					.trim()
					.split("\n")
					.map((line) => sessionEntry.parse(JSON.parse(line)));
				assert.ok(
					persisted.some((e) => e.type === "custom_message" && e.customType === "native-notice" && e.display === false),
				);
				const resume = persisted.findLast((e) => e.type === "custom" && e.customType === "cursor-sdk-agent-resume");
				const resumeData = z.object({ agentId: z.string(), scopeKey: z.string() }).parse(resume?.data);
				assert.equal(resumeData.agentId, resetContinuation.agentId);
				assert.equal(resumeData.scopeKey, owner.manager.getSessionFile());
				const usage = persisted
					.filter((e) => e.type === "custom" && e.customType === "pi-cursor-sdk:usage-v1")
					.map((e) => usageData.parse(e.data));
				const starts = usage.filter((e) => e.kind === "start");
				assert.equal(
					starts.length,
					state.sends.length - start,
					"each real send retains its own one-shot native accounting origin",
				);
				assert.ok(starts.every((e) => e.origin.sessionId === owner.manager.getSessionId()));
				const runs = usage.filter((e) => e.kind === "run");
				assert.equal(
					new Set(runs.map((e) => e.runId)).size,
					starts.length,
					"each SDK run retains a distinct durable fact",
				);
				assert.ok(
					runs.every((run) =>
						starts.some((origin) => origin.turnId === run.turnId && origin.origin.anchorId === run.origin.anchorId),
					),
				);
				assert.deepEqual(
					runs.map((run) => run.runId),
					state.sends.slice(start).map((sent) => sent.runId),
					"durable facts join the actual SDK sends",
				);
				for (const sent of state.sends.slice(start)) {
					assert.equal(
						sent.message.text.split(GITHUB_SOFT_GUIDANCE).length - 1,
						1,
						"GitHub soft guidance survives bootstrap, incremental and custom-only native input selection",
					);
				}
			});
		},
	),
);

for (const [transform, messages] of Object.entries({
	"equivalent conversion": "convertToLlm(event.messages)",
	"changed payload": 'event.messages.map(m => m.role === "custom" ? { ...m, content: "TRANSFORMED_NOTICE" } : m)',
	"changed order": "[...event.messages.slice(0, -2), event.messages.at(-1), event.messages.at(-2)]",
})) {
	registeredTests.push(
		test(`native source-role evidence handles ${transform}`, { timeout: 60000 }, async (t) => {
			await concurrentFixture(t, async ({ root, create }) => {
				const extension = join(root, "origin-transform.mjs");
				await writeFile(
					extension,
					`import { convertToLlm } from "@earendil-works/pi-coding-agent";
        export default function(pi) {
          pi.on("before_agent_start", () => ({ message: {
            customType: "same-text-notice", content: ${JSON.stringify(transform === "changed order" ? "ORDERED_NOTICE" : "IDENTICAL_USER_AND_NOTICE")}, display: false } }));
          pi.on("context_with_system", event => ({ messages: ${messages} }));
        }`,
				);
				const owner = await create(`origin-${transform}`, { afterExtensions: [extension] });
				const start = state.sends.length;
				await owner.session.prompt("IDENTICAL_USER_AND_NOTICE");
				assertLastTurnStopped(owner.session, `${transform} first prompt`);
				const firstAgent = requireDefined(state.sends.at(-1), "first origin send").agentId;
				await owner.session.prompt("IDENTICAL_USER_AND_NOTICE");
				assertLastTurnStopped(owner.session, `${transform} second prompt`);
				const send = requireDefined(state.sends.at(-1), "second origin send");
				assert.ok(send.message.text.includes(GITHUB_SOFT_GUIDANCE));
				const noticeBody = transform === "changed order" ? "ORDERED_NOTICE" : "IDENTICAL_USER_AND_NOTICE";
				const expectedNoticeText = expectedExtensionMessageText(
					"origin-transform",
					transform === "changed payload" ? "TRANSFORMED_NOTICE" : noticeBody,
				);
				if (transform === "equivalent conversion") {
					assert.equal(send.agentId, firstAgent, "public conversion does not change canonical native source identity");
					assert.equal(send.message.text.match(/User: IDENTICAL_USER_AND_NOTICE/g)?.length, 1);
					assert.equal(
						send.message.text.split(`Background context: ${expectedNoticeText}`).length - 1,
						1,
						"identical content cannot turn an injected notice into a native user submission",
					);
				} else {
					assert.notEqual(
						send.agentId,
						firstAgent,
						"unmatched transformed requests retain conservative bootstrap planning",
					);
					const expectedUserLine = `User: ${expectedNoticeText}`;
					assert.ok(send.message.text.includes(expectedUserLine), `expected ${expectedUserLine} in fallback payload`);
					assert.doesNotMatch(
						send.message.text,
						/Background context:/,
						"stale canonical role indexes must not be applied",
					);
				}
				const label = `origin-${transform.replaceAll(" ", "-")}`;
				await retainNativeEvidence(label, owner.manager, owner.cwd);
				writeEvidenceJson(`${label}-payloads.json`, () => state.sends.slice(start));
			});
		}),
	);
}

registeredTests.push(
	test(
		"offline native Cloud fresh prompts preserve genuine input and notices without historical requests or images",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ root, create }) => {
				const notice = join(root, "cloud-native-notice.mjs");
				await writeFile(
					notice,
					`export default function(pi) {
      let continueOnce = false;
      pi.on("before_agent_start", event => {
        continueOnce = event.prompt === "CURRENT_CLOUD_REQUEST";
        return { message: { customType: "cloud-native-notice", content: "CLOUD_BACKGROUND_NOTICE", display: false } };
      });
      pi.on("agent_before_settle", event => {
        if (!continueOnce) return;
        continueOnce = false;
        return { entries: [...event.entries, { type: "custom_message", customType: "cloud-native-continuation",
          content: "CLOUD_CUSTOM_ONLY_CONTINUATION", display: false }], continue: true };
      });
    }`,
				);
				const owner = await create("cloud-native-input", {
					afterExtensions: [notice],
					flags: {
						"cursor-runtime": "cloud",
						"cursor-cloud-ack": true,
						"cursor-cloud-context": "fresh",
						"cursor-cloud-allow-local-state": true,
					},
				});
				const start = state.sends.length;
				await owner.session.prompt("OLD_CLOUD_REQUEST", { images: [FIRST_PNG_IMAGE] });
				assertLastTurnStopped(owner.session, "first cloud prompt");
				assert.deepEqual(requireDefined(state.sends.at(-1), "first cloud send").message.images, [
					{ data: FIRST_PNG_IMAGE.data, mimeType: FIRST_PNG_IMAGE.mimeType },
				]);
				await owner.session.prompt("TEXT_ONLY_CLOUD_REQUEST");
				assertLastTurnStopped(owner.session, "text-only cloud prompt");
				const textOnlyCloudSend = requireDefined(state.sends.at(-1), "text-only cloud send");
				assert.equal(textOnlyCloudSend.message.images, undefined);
				assert.doesNotMatch(textOnlyCloudSend.message.text, /OLD_CLOUD_REQUEST/);
				await owner.session.prompt("CURRENT_CLOUD_REQUEST", { images: [SECOND_PNG_IMAGE] });
				assertLastTurnStopped(owner.session, "current cloud prompt");
				const cloudNotice = `Background context: ${expectedExtensionMessageText("cloud-native-notice", "CLOUD_BACKGROUND_NOTICE")}`;
				const cloudContinuation = `Background context: ${expectedExtensionMessageText("cloud-native-notice", "CLOUD_CUSTOM_ONLY_CONTINUATION")}`;
				const current = requireDefined(state.sends.at(-2), "current cloud send");
				assert.match(current.message.text, /User: CURRENT_CLOUD_REQUEST/);
				assert.ok(current.message.text.includes(cloudNotice), `expected ${cloudNotice} in current cloud payload`);
				assert.deepEqual(current.message.images, [
					{ data: SECOND_PNG_IMAGE.data, mimeType: SECOND_PNG_IMAGE.mimeType },
				]);
				const continuation = requireDefined(state.sends.at(-1), "cloud continuation send");
				assert.ok(
					continuation.message.text.includes(cloudContinuation),
					`expected ${cloudContinuation} in cloud continuation payload`,
				);
				assert.match(continuation.message.text, /No new user request was submitted/);
				assert.doesNotMatch(
					continuation.message.text,
					/CURRENT_CLOUD_REQUEST|TEXT_ONLY_CLOUD_REQUEST|OLD_CLOUD_REQUEST/,
				);
				assert.equal(continuation.message.images, undefined);
				assert.ok(
					state.sends.slice(start).every((send) =>
						Boolean(
							requireDefined(
								state.created.find((agent) => agent.agentId === send.agentId),
								"created agent",
							).options.cloud,
						),
					),
				);
				assert.ok(
					state.sends.slice(start).every((send) => send.message.text.includes(GITHUB_SOFT_GUIDANCE)),
					"offline Cloud fresh/custom-only payloads preserve the same GitHub soft guidance",
				);
				await retainNativeEvidence("cloud-native-input", owner.manager, owner.cwd);
				writeEvidenceJson("cloud-native-input-payloads.json", () => state.sends.slice(start));
			});
		},
	),
);

await Promise.all(registeredTests);
