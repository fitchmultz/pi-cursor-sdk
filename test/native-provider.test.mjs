import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { afterEach } from "node:test";
import { createAssistantMessageEventStream, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	convertToLlm,
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
	resolveCliModel,
} from "@earendil-works/pi-coding-agent";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { Type } from "typebox";
import { writeRawTestEvidence } from "./helpers/raw-test-evidence.mjs";
import { buildCursorBackgroundPrompt, buildCursorIncrementalPrompt, buildCursorPrompt } from "../dist/context.js";
import { resolveCursorPiContext } from "../dist/cursor-pi-context.js";
import { CursorLiveRunSteering } from "../dist/cursor-live-run-steering.js";
import { cursorLiveRuns, drainCursorLiveRunTurn } from "../dist/cursor-provider-live-run-drain.js";
import { __testUtils as replayState } from "../dist/cursor-native-tool-display-state.js";
import { __testUtils as outputFilterTestUtils } from "../shared/cursor-sdk-output-filter.mjs";

afterEach(() => outputFilterTestUtils.resetProcessOutputFilter());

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
 * @param {unknown} value
 * @returns {value is import("@earendil-works/pi-ai").Model<import("@earendil-works/pi-ai").Api>}
 */
function isPiModel(value) {
	return (
		typeof value === "object" &&
		value !== null &&
		"id" in value &&
		typeof value.id === "string" &&
		"api" in value &&
		typeof value.api === "string" &&
		"provider" in value &&
		typeof value.provider === "string"
	);
}

/**
 * @param {unknown} value
 * @returns {value is import("@cursor/sdk").SDKImage}
 */
function isSdkImage(value) {
	return (
		typeof value === "object" &&
		value !== null &&
		"data" in value &&
		typeof value.data === "string" &&
		"mimeType" in value &&
		typeof value.mimeType === "string"
	);
}

/**
 * @param {(context: never) => import("../dist/context.js").CursorPrompt} build
 * @param {object} context
 * @returns {import("../dist/context.js").CursorPrompt}
 */
function invokePromptBuilder(build, context) {
	/** @type {unknown} */
	const result = Reflect.apply(build, undefined, [context]);
	if (
		typeof result !== "object" ||
		result === null ||
		!("text" in result) ||
		typeof result.text !== "string" ||
		!("images" in result) ||
		!Array.isArray(result.images)
	) {
		throw new Error("Expected CursorPrompt result");
	}
	/** @type {unknown[]} */
	const rawImages = result.images;
	/** @type {import("@cursor/sdk").SDKImage[]} */
	const images = [];
	for (const item of rawImages) {
		if (!isSdkImage(item)) {
			throw new Error("Expected SDKImage entry");
		}
		images.push(item);
	}
	return { text: result.text, images };
}

/**
 * @param {readonly import("@earendil-works/pi-ai").Message[]} messages
 * @returns {import("@earendil-works/pi-ai").UserMessage[]}
 */
function requireUserMessages(messages) {
	/** @type {import("@earendil-works/pi-ai").UserMessage[]} */
	const users = [];
	for (const message of messages) {
		assert.equal(message.role, "user");
		users.push(message);
	}
	return users;
}

/**
 * @param {unknown} value
 * @returns {value is import("@earendil-works/pi-ai").Message}
 */
function isPiMessage(value) {
	return (
		typeof value === "object" &&
		value !== null &&
		"role" in value &&
		(value.role === "user" || value.role === "assistant" || value.role === "toolResult") &&
		"content" in value &&
		"timestamp" in value &&
		typeof value.timestamp === "number"
	);
}

/**
 * @param {readonly object[]} messages
 * @returns {import("@earendil-works/pi-ai").Message[]}
 */
function convertRuntimeMessages(messages) {
	/** @type {unknown} */
	const result = Reflect.apply(convertToLlm, undefined, [messages]);
	if (!Array.isArray(result)) {
		throw new Error("Expected Message[] from convertToLlm");
	}
	/** @type {unknown[]} */
	const items = result;
	/** @type {import("@earendil-works/pi-ai").Message[]} */
	const converted = [];
	for (const item of items) {
		if (!isPiMessage(item)) {
			throw new Error("Expected Pi Message entry from convertToLlm");
		}
		converted.push(item);
	}
	return converted;
}

/** @returns {import("@cursor/sdk").SDKAgent} */
function createUnusedSdkAgent() {
	const unused = () => {
		throw new Error("Unexpected SDKAgent call during replay-only test");
	};
	return {
		agentId: "json-replay-agent",
		model: undefined,
		send: unused,
		close: unused,
		reload: unused,
		listArtifacts: unused,
		downloadArtifact: unused,
		getUsage: unused,
		summarize: unused,
		[Symbol.asyncDispose]: async () => {},
	};
}

/** @type {Array<Promise<void>>} */
const registeredTests = [];

registeredTests.push(
	test("bootstrap and incremental prompts retain media-only user turns without attachment payloads", () => {
		for (const block of [
			{ type: "audio", data: "UklGRg==", mimeType: "audio/wav" },
			{ type: "video", data: "ZnR5cA==", mimeType: "video/mp4" },
			{ type: "document", filename: "notes.pdf", data: "JVBERg==", mimeType: "application/pdf" },
		]) {
			const context = { messages: [{ role: "user", content: [block], timestamp: 1 }] };
			for (const build of [buildCursorPrompt, buildCursorIncrementalPrompt]) {
				const prompt = invokePromptBuilder(build, context);
				assert.ok(prompt.text.includes(`User: [${block.type} omitted from transcript]`), prompt.text);
				assert.ok(!prompt.text.includes(block.data));
				assert.deepEqual(prompt.images, []);
			}
		}
	}),
);

registeredTests.push(
	test("native background prompts keep text and images in order without sending other attachments", () => {
		const first = { data: "iVBORw0KGgo=", mimeType: "image/png" };
		const second = { data: "/9j/4AAQSkZJRg==", mimeType: "image/jpeg" };
		const notice = { role: "custom", customType: "notice", display: false, timestamp: 1 };
		const messages = requireUserMessages(
			convertRuntimeMessages([
				{ ...notice, content: [{ type: "video", mimeType: "video/mp4", source: { kind: "client", videoId: "clip" } }] },
				{
					...notice,
					content: [
						{ type: "text", text: "Before" },
						{ type: "audio", data: "UklGRg==", mimeType: "audio/wav" },
						{ type: "image", ...first },
						{
							type: "document",
							filename: "notes.pdf",
							mimeType: "application/pdf",
							source: { kind: "uri", uri: "https://example.org/notes.pdf" },
						},
						{ type: "text", text: "Between" },
						{ type: "video", data: "ZnR5cA==", mimeType: "video/mp4" },
						{ type: "image", ...second },
						{ type: "text", text: "After" },
					],
				},
			]),
		);
		assert.deepEqual(buildCursorBackgroundPrompt(messages), {
			text: "Before\n[attached image]\nBetween\n[attached image]\nAfter",
			images: [first, second],
		});
	}),
);

registeredTests.push(
	test("native background notices with only unsupported media do not trigger empty SDK turns", async () => {
		const messages = convertRuntimeMessages([
			{ role: "toolResult", toolCallId: "call", toolName: "read", content: [], isError: false, timestamp: 1 },
			{
				role: "custom",
				customType: "notice",
				display: false,
				timestamp: 2,
				content: [{ type: "audio", data: "UklGRg==", mimeType: "audio/wav" }],
			},
		]);
		const steering = new CursorLiveRunSteering();
		/** @type {string[]} */
		const steers = [];
		steering.enqueue(
			{
				steer: async (text) => {
					steers.push(text);
					return "revert_to_followup";
				},
			},
			{ messages },
			{ purpose: "normal", background: { index: 0, toolCallId: "call", persistedLength: messages.length } },
		);
		/** @type {unknown} */
		const history = await steering.finish();
		assert.deepEqual(steers, []);
		assert.equal(steering.followUp, undefined);
		assert.ok(typeof history === "object" && history !== null && "messages" in history);
		assert.deepEqual(history.messages, messages);
	}),
);

registeredTests.push(
	test("native replay completes with the same JSON arguments as its streamed delta", { timeout: 30_000 }, async () => {
		const stream = createAssistantMessageEventStream();
		/** @type {import("@earendil-works/pi-ai").Model<import("@earendil-works/pi-ai").Api>} */
		const model = {
			id: "fixture",
			provider: "cursor",
			api: "cursor-sdk",
			name: "fixture",
			baseUrl: "http://127.0.0.1",
			reasoning: false,
			input: ["text"],
			contextWindow: 128000,
			maxTokens: 1024,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		};
		/** @type {import("@earendil-works/pi-ai").AssistantMessage} */
		const partial = {
			role: "assistant",
			api: model.api,
			provider: model.provider,
			model: model.id,
			content: [],
			stopReason: "pending",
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
		// The completed external operation is data only; no SDK agent is invoked by replay.
		const run = cursorLiveRuns.start({ id: "json-replay", agent: createUnusedSdkAgent(), promptInputTokens: 0 });
		replayState.registerNativeToolNameForTests("read");
		const args = { path: "README.md", offset: undefined, nested: { keep: false, omit: undefined } };
		cursorLiveRuns.queueEvent(run, {
			type: "tool",
			tool: {
				id: "json-replay-tool-1",
				toolName: "read",
				args,
				result: { content: [{ type: "text", text: "recorded result" }] },
				isError: false,
			},
		});
		cursorLiveRuns.settle(run, { kind: "finished", finalText: "" });
		try {
			assert.equal(
				await drainCursorLiveRunTurn(
					stream,
					partial,
					model,
					{
						messages: [],
						tools: [{ name: "read", description: "Read", parameters: Type.Object({ path: Type.String() }) }],
					},
					run,
					0,
				),
				"toolUse",
			);
			stream.end();
			const events = [];
			for await (const event of stream) {
				events.push(event);
			}
			const delta = requireDefined(
				events.find((event) => event.type === "toolcall_delta"),
				"toolcall_delta event",
			);
			const completed = requireDefined(
				events.find((event) => event.type === "toolcall_end"),
				"toolcall_end event",
			).toolCall;
			args.path = "changed after emission";
			args.nested.keep = true;
			assert.deepEqual(
				completed.arguments,
				{ path: "README.md", nested: { keep: false } },
				"later external argument mutation must not alter the persisted call",
			);
			assert.deepEqual(completed.arguments, JSON.parse(delta.delta));
		} finally {
			await cursorLiveRuns.release(run);
			replayState.reset();
		}
	}),
);

// Exercise real Pi transcript construction, then the production Cursor prompt boundary.
// This deliberately stops before Cursor SDK execution: no Cursor credentials or service.
registeredTests.push(
	test(
		"compiled provider registers and shapes native Pi transcript/tool transitions",
		{ timeout: 30_000 },
		async (t) => {
			const root = await mkdtemp(join(tmpdir(), "cursor-native-provider-"));
			const agentDir = join(root, "agent");
			await mkdir(agentDir);
			const oldEnv = { ...process.env };
			process.env["PI_CODING_AGENT_DIR"] = agentDir;
			process.env["PI_OFFLINE"] = "1";
			delete process.env["CURSOR_API_KEY"];
			process.env["PI_CURSOR_SETTING_SOURCES"] = "none";
			process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
			process.env["PI_CURSOR_ASK_QUESTION"] = "0";
			const originalFetch = globalThis.fetch;
			globalThis.fetch = async () => {
				throw new Error("Native Cursor contract must not access the network");
			};
			t.after(async () => {
				globalThis.fetch = originalFetch;
				for (const key of Object.keys(process.env)) {
					if (!(key in oldEnv)) {
						delete process.env[key];
					}
				}
				Object.assign(process.env, oldEnv);
				await rm(root, { recursive: true, force: true });
			});
			const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
			let filterContext = false;
			const loader = new DefaultResourceLoader({
				cwd: root,
				agentDir,
				settingsManager,
				noExtensions: true,
				noSkills: true,
				noPromptTemplates: true,
				noThemes: true,
				noContextFiles: true,
				additionalExtensionPaths: [fileURLToPath(new URL("../", import.meta.url))],
				extensionFactories: [
					(pi) => {
						pi.on("context", (event) => {
							assert.ok(event.messages.every((message) => message.role !== "system"));
							if (filterContext) {
								return { messages: event.messages.slice(-1) };
							}
							return;
						});
					},
				],
				systemPromptOverride: () => "NATIVE_CURSOR_SYSTEM_SENTINEL",
			});
			await loader.reload();
			assert.deepEqual(loader.getExtensions().errors, []);
			assert.equal(loader.getExtensions().extensions.length, 2);
			const modelRuntime = await ModelRuntime.create({
				credentials: new InMemoryCredentialStore(),
				modelsPath: null,
				modelsStorePath: join(agentDir, "models-store.json"),
				allowModelNetwork: false,
			});
			/**
			 * @param {unknown} value
			 * @returns {value is Record<string, unknown>}
			 */
			const isRecord = (value) => typeof value === "object" && value !== null;
			/**
			 * @param {unknown} value
			 * @returns {string[]}
			 */
			const readToolNames = (value) => {
				assert.ok(isRecord(value) && Array.isArray(value["tools"]));
				return value["tools"].map((tool) => {
					assert.ok(isRecord(tool) && typeof tool["name"] === "string");
					return tool["name"];
				});
			};
			/**
			 * @param {unknown} value
			 * @returns {{ text: string; images: unknown[] }}
			 */
			const readPrompt = (value) => {
				assert.ok(isRecord(value) && typeof value["text"] === "string" && Array.isArray(value["images"]));
				return { text: value["text"], images: value["images"] };
			};
			/** @type {Array<{ context: { systemPrompt?: unknown; tools?: unknown; messages: Array<{ role: string }> }; toolNames: string[]; prompt: { text: string; images: unknown[] } }>} */
			const requests = [];
			modelRuntime.registerProvider("native-contract", {
				api: "native-contract",
				apiKey: "fixture",
				baseUrl: "http://127.0.0.1",
				models: [
					{
						id: "test",
						name: "Native contract",
						reasoning: false,
						input: ["text", "image"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: 128000,
						maxTokens: 1024,
					},
				],
				streamSimple(model, context) {
					requests.push({
						context: structuredClone(context),
						toolNames: readToolNames(resolveCursorPiContext(context)),
						prompt: readPrompt(buildCursorPrompt(context)),
					});
					const stream = createAssistantMessageEventStream();
					/** @type {import("@earendil-works/pi-ai").AssistantMessage} */
					const message = {
						role: "assistant",
						content: [{ type: "text", text: "fixture answer" }],
						api: model.api,
						provider: model.provider,
						model: model.id,
						timestamp: Date.now(),
						stopReason: "stop",
						usage: {
							input: 1,
							output: 1,
							cacheRead: 0,
							cacheWrite: 0,
							totalTokens: 2,
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
						},
					};
					queueMicrotask(() => {
						stream.push({ type: "done", reason: "stop", message });
						stream.end();
					});
					return stream;
				},
			});
			const contractModel = requireDefined(modelRuntime.getModel("native-contract", "test"), "native-contract model");
			const { session } = await createAgentSession({
				cwd: root,
				agentDir,
				modelRuntime,
				model: contractModel,
				resourceLoader: loader,
				settingsManager,
				sessionManager: SessionManager.inMemory(root),
				tools: ["contract_alpha", "contract_beta", "read"],
				customTools: ["contract_alpha", "contract_beta"].map((name) => ({
					name,
					label: name,
					description: `${name} description`,
					parameters: Type.Object({ value: Type.String() }),
					execute: async () => ({ content: [{ type: "text", text: "unused" }], details: {} }),
				})),
			});
			/** @type {unknown[]} */
			const errors = [];
			try {
				await session.bindExtensions({ onError: (error) => errors.push(error) });
				assert.ok(modelRuntime.getProviders().some((provider) => provider.id === "cursor"));
				assert.ok(modelRuntime.getModels().some((model) => model.provider === "cursor" && model.api === "cursor-sdk"));
				session.setActiveToolsByName(["contract_alpha"]);
				// Real 1x1 PNG, also used in index-native-tools.test.ts: native hosts may decode/resize images.
				/** @type {import("@earendil-works/pi-ai").ImageContent} */
				const image = {
					type: "image",
					data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
					mimeType: "image/png",
				};
				await session.prompt("first native request", { images: [image] });
				session.setActiveToolsByName(["contract_beta"]);
				await session.prompt("second native request");
				assert.equal(requests.length, 2);
				for (const request of requests) {
					assert.equal(request.context.systemPrompt, undefined, "Pi supplies messages-only context");
					assert.equal(request.context.tools, undefined);
					assert.ok(request.context.messages.some((message) => message.role === "system"));
					assert.match(request.prompt.text, /NATIVE_CURSOR_SYSTEM_SENTINEL/);
					assert.match(request.prompt.text, /Cursor SDK tool boundary:/);
				}
				const firstRequest = requireDefined(requests[0], "first request");
				const secondRequest = requireDefined(requests[1], "second request");
				assert.deepEqual(firstRequest.toolNames, ["contract_alpha"]);
				assert.deepEqual(secondRequest.toolNames, ["contract_beta"]);
				assert.deepEqual(firstRequest.prompt.images, [{ data: image.data, mimeType: image.mimeType }]);
				assert.deepEqual(secondRequest.prompt.images, [], "old user images must not be resent");
				assert.match(secondRequest.prompt.text, /User: second native request/);
				assert.match(secondRequest.prompt.text, /Assistant: fixture answer/);

				const original = session.sessionManager
					.getBranch()
					.find((entry) => entry.type === "message" && entry.message.role === "user");
				assert.ok(original !== undefined && original.type === "message");
				session.sessionManager.appendContextEdit(original.id, { content: "EDITED_NATIVE_INPUT" });
				session.refreshContext();
				await session.prompt("after context edit");
				const thirdRequest = requireDefined(requests[2], "third request");
				assert.match(thirdRequest.prompt.text, /EDITED_NATIVE_INPUT/);
				assert.doesNotMatch(thirdRequest.prompt.text, /first native request/);
				const message = isRecord(original.message) ? original.message : undefined;
				if (!message || !Array.isArray(message.content)) {
					assert.fail("expected array message content");
				}
				/** @type {unknown} */
				const firstBlock = message.content[0];
				assert.ok(isRecord(firstBlock) && firstBlock["type"] === "text");
				assert.equal(firstBlock["text"], "first native request", "raw history stays intact");

				filterContext = true;
				await session.prompt("filtered request");
				assert.equal(requests.length, 4);
				const fourthRequest = requireDefined(requests[3], "fourth request");
				assert.match(fourthRequest.prompt.text, /NATIVE_CURSOR_SYSTEM_SENTINEL/);
				assert.match(fourthRequest.prompt.text, /User: filtered request/);
				assert.doesNotMatch(fourthRequest.prompt.text, /EDITED_NATIVE_INPUT|fixture answer/);
				assert.deepEqual(fourthRequest.toolNames, ["contract_beta"]);
				session.setActiveToolsByName([]);
				await session.prompt("filtered request without tools");
				assert.equal(requests.length, 5);
				const fifthRequest = requireDefined(requests[4], "fifth request");
				assert.match(fifthRequest.prompt.text, /NATIVE_CURSOR_SYSTEM_SENTINEL/);
				assert.deepEqual(fifthRequest.toolNames, [], "removed tools stay absent after context filtering");
				session.setActiveToolsByName(["read"]);
				assert.deepEqual(session.getActiveToolNames(), ["read"]);
				await session.setModel(requireDefined(modelRuntime.getModel("cursor", "grok-4.6"), "cursor grok-4.6 model"));
				assert.deepEqual(session.getActiveToolNames(), ["read"], "wrapper registration preserves active tools");
				await session.prompt("Cursor prompt with only read active").catch((/** @type {unknown} */ error) => {
					assert.match(String(error), /API key/i);
				});
				assert.deepEqual(session.getActiveToolNames(), ["read"], "a Cursor prompt does not activate replay tools");
				assert.deepEqual(errors, []);
			} finally {
				await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				session.dispose();
			}
		},
	),
);
registeredTests.push(
	test(
		"actual extension loader composes native Cursor auth and rejects a late installed-SDK catalog response",
		{ timeout: 30_000 },
		async (t) => {
			const root = await mkdtemp(join(tmpdir(), "cursor-native-auth-loader-"));
			const agentDir = join(root, "agent");
			await mkdir(agentDir);
			const oldEnv = { ...process.env };
			const oldFetch = globalThis.fetch;
			process.env["PI_CODING_AGENT_DIR"] = agentDir;
			process.env["PI_OFFLINE"] = "1";
			process.env["PI_CURSOR_HIDE_MODELS_WHEN_LOGGED_OUT"] = "1";
			delete process.env["CURSOR_API_KEY"];
			let catalogCalls = 0;
			/** @type {(() => void) | undefined} */
			let enter;
			/** @type {(() => void) | undefined} */
			let release;
			/** @type {Promise<void> | undefined} */
			let gate;
			/** @type {AbortSignal | null | undefined} */
			let transportSignal;
			// SDK 1.0.36's installed listCloudModels reads the HTTP /v1/models items
			// array. Only that external transport is stubbed, never Pi or registration.
			globalThis.fetch = async (url, options) => {
				let urlText;
				if (url instanceof URL) {
					urlText = url.href;
				} else if (url instanceof Request) {
					urlText = url.url;
				} else {
					urlText = url;
				}
				assert.equal(new URL(urlText).pathname, "/v1/models", "only catalog transport is authorized");
				catalogCalls++;
				transportSignal = options?.signal ?? (url instanceof Request ? url.signal : undefined);
				if (gate !== undefined) {
					enter?.();
					await gate;
				}
				return new Response(
					JSON.stringify({
						items: [{ id: gate !== undefined ? "late-catalog" : "live-catalog", displayName: "Fixture" }],
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			};
			t.after(async () => {
				globalThis.fetch = oldFetch;
				for (const key of Object.keys(process.env)) {
					if (!(key in oldEnv)) {
						delete process.env[key];
					}
				}
				Object.assign(process.env, oldEnv);
				await rm(root, { recursive: true, force: true });
			});
			const credentials = new InMemoryCredentialStore();
			const modelsPath = join(agentDir, "models.json");
			writeFileSync(modelsPath, JSON.stringify({ providers: {} }));
			const runtime = await ModelRuntime.create({ credentials, modelsPath, allowModelNetwork: false });
			runtime.registerProvider("neutral-fixture", {
				api: "neutral-fixture",
				apiKey: "synthetic-neutral",
				baseUrl: "http://127.0.0.1",
				models: [
					{
						id: "neutral",
						name: "Neutral",
						reasoning: false,
						input: ["text"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: 128000,
						maxTokens: 1024,
					},
				],
				streamSimple() {
					throw new Error("Model sends prohibited");
				},
			});
			const settingsManager = SettingsManager.inMemory({
				defaultTools: [],
				compaction: { enabled: false },
				retry: { enabled: false },
			});
			const manager = SessionManager.create(root, join(root, "sessions"));
			// Pi persists a new session at its first user message; nothing is sent to a model.
			manager.appendMessage({ role: "user", content: "Offline catalog selection fixture; do not send.", timestamp: 1 });
			const loader = new DefaultResourceLoader({
				cwd: root,
				agentDir,
				settingsManager,
				noExtensions: true,
				noSkills: true,
				noPromptTemplates: true,
				noThemes: true,
				noContextFiles: true,
				additionalExtensionPaths: [fileURLToPath(new URL("../", import.meta.url))],
			});
			await loader.reload();
			assert.deepEqual(loader.getExtensions().errors, []);
			const neutralModel = requireDefined(runtime.getModel("neutral-fixture", "neutral"), "neutral model");
			const { session } = await createAgentSession({
				cwd: root,
				agentDir,
				modelRuntime: runtime,
				model: neutralModel,
				resourceLoader: loader,
				settingsManager,
				sessionManager: manager,
				tools: [],
			});
			/** @type {unknown[]} */
			const errors = [];
			try {
				await session.bindExtensions({ onError: (error) => errors.push(error) });
				assert.equal(catalogCalls, 0);
				assert.deepEqual(await runtime.getAvailable("cursor"), []);
				assert.equal(
					resolveCliModel({ cliProvider: "cursor", cliModel: "grok-4.6", modelRuntime: runtime }).model?.id,
					"grok-4.6",
				);
				const key = "synthetic-native-loader";
				const cachePath = join(agentDir, "cursor-sdk-model-list.json");
				writeFileSync(
					cachePath,
					JSON.stringify({
						version: 1,
						fetchedAt: Date.now(),
						keyFingerprint: createHash("sha256").update(key).digest("hex").slice(0, 16),
						models: [{ id: "cached-catalog", displayName: "Cached" }],
					}),
				);
				await runtime.login("cursor", "api_key", { prompt: async () => key, notify() {} });
				assert.deepEqual(
					(await runtime.getAvailable("cursor")).map((m) => m.id),
					["cached-catalog"],
				);
				assert.equal(catalogCalls, 0);
				await session.setModel(requireDefined(runtime.getModel("cursor", "cached-catalog"), "cached-catalog model"));
				/** @type {unknown} */
				const sessionModel = session.model;
				assert.ok(isPiModel(sessionModel));
				// This catalog-only fixture uses the installed SDK. An unknown owner must fail before any send.
				const unowned = await runtime.streamSimple(sessionModel, { messages: [] }, { sessionId: "unknown" }).result();
				assert.equal(unowned.stopReason, "error");
				assert.match(unowned.errorMessage ?? "", /no native session request receipt/);
				assert.equal(catalogCalls, 0);
				writeFileSync(modelsPath, JSON.stringify({ providers: { cursor: { apiKey: "synthetic-config" } } }));
				await runtime.refresh({ providers: ["cursor"], allowNetwork: false });
				await runtime.logout("cursor");
				const authResult = requireDefined(await runtime.getAuth("cursor"), "cursor auth result");
				assert.equal(requireDefined(authResult.auth, "cursor auth").apiKey, "synthetic-config");
				assert.ok(existsSync(cachePath), "surviving config auth must not delete the prior catalog");
				await runtime.refresh({ providers: ["cursor"], allowNetwork: true, force: true });
				assert.deepEqual(
					(await runtime.getAvailable("cursor")).map((m) => m.id),
					["live-catalog"],
				);
				const accepted = readFileSync(cachePath);
				const entered = new Promise((resolve) => {
					enter = () => resolve(undefined);
				});
				gate = new Promise((resolve) => {
					release = () => resolve(undefined);
				});
				const controller = new AbortController();
				const pending = runtime.refresh({
					providers: ["cursor"],
					allowNetwork: true,
					force: true,
					signal: controller.signal,
				});
				await entered;
				assert.equal(transportSignal, undefined, "SDK 1.0.36 catalog transport has no caller-abort option");
				controller.abort();
				assert.equal((await pending).aborted, true);
				release?.();
				await new Promise((resolve) => {
					setImmediate(resolve);
				});
				await new Promise((resolve) => {
					setImmediate(resolve);
				});
				assert.deepEqual(
					(await runtime.getAvailable("cursor")).map((m) => m.id),
					["live-catalog"],
				);
				assert.deepEqual(readFileSync(cachePath), accepted);
				const sessionFile = requireDefined(manager.getSessionFile(), "session file");
				const reopened = SessionManager.open(sessionFile);
				assert.ok(
					reopened
						.getBranch()
						.some(
							(entry) =>
								entry.type === "model_change" && entry.provider === "cursor" && entry.modelId === "cached-catalog",
						),
				);
				if (
					process.env["PI_CURSOR_TEST_EVIDENCE_DIR"] !== undefined &&
					process.env["PI_CURSOR_TEST_EVIDENCE_DIR"].length > 0
				) {
					writeRawTestEvidence(
						process.env["PI_CURSOR_TEST_EVIDENCE_DIR"],
						"auth-native-model-selection.jsonl",
						readFileSync(sessionFile),
					);
					writeRawTestEvidence(process.env["PI_CURSOR_TEST_EVIDENCE_DIR"], "auth-native-accepted-cache.json", accepted);
				}
				assert.deepEqual(errors, []);
			} finally {
				await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				session.dispose();
			}
		},
	),
);

await Promise.all(registeredTests);
