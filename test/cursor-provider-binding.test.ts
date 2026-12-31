import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
	SessionManager,
	convertToLlm,
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SettingsManager,
	type AgentSession,
} from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, InMemoryCredentialStore, normalizeContext } from "@earendil-works/pi-ai";
import { processState } from "../shared/cursor-process-state.mjs";
import { required } from "./helpers/required.js";
import {
	createPiHarness,
	makeAssistantMessage,
	makeModel,
	collectEvents,
	createExtensionTestContext,
} from "./helpers/pi-harness.js";
import type { createCursorLazyStream } from "../src/cursor-provider-lazy.js";
import { registerCursorProviderBinding } from "../src/cursor-provider-binding.js";
import { registerCursorNativeToolDisplayState } from "../src/cursor-native-tool-display-state.js";
import { registerCursorSessionScope } from "../src/cursor-session-scope.js";
import { streamCursor } from "../src/cursor-provider.js";

function completedStream(text?: string) {
	const stream = createAssistantMessageEventStream();
	queueMicrotask(() => {
		const message = makeAssistantMessage(text);
		stream.push({ type: "done", reason: "stop", message });
		stream.end(message);
	});
	return stream;
}

vi.mock("../src/cursor-provider.js", () => ({
	streamCursor: vi.fn<typeof streamCursor>(() => completedStream()),
}));
beforeEach(() => vi.mocked(streamCursor).mockClear());

function errorContaining(text: string) {
	const errorMessage: unknown = expect.stringContaining(text);
	return { errorMessage };
}

function fixture() {
	const manager = SessionManager.inMemory("/tmp/provenance-owner");
	manager.appendMessage({ role: "user", content: "Hello", timestamp: 1 });
	const measured = makeAssistantMessage();
	measured.usage.totalTokens = 100000;
	const measuredId = manager.appendMessage(measured);
	const context = () =>
		normalizeContext({ messages: structuredClone(convertToLlm(manager.buildSessionProjection().messages)) });
	return { manager, measuredId, context };
}

describe("provider header receipts and operation membership", () => {
	async function binding(
		sessionId?: string,
		modules = { registerCursorProviderBinding, registerCursorSessionScope, registerCursorNativeToolDisplayState },
	) {
		const f = fixture();
		const pi = createPiHarness();
		modules.registerCursorSessionScope(pi);
		modules.registerCursorNativeToolDisplayState(pi);
		modules.registerCursorProviderBinding(pi)([], () => {});
		onTestFinished(async () => {
			await pi.runSessionShutdown({ reason: "quit" });
		});
		const ctx = createExtensionTestContext({
			cwd: "/tmp/provenance-owner",
			sessionManager: {
				getBranch: () => f.manager.getBranch(),
				buildSessionProjection: () => f.manager.buildSessionProjection(),
				getSessionId: () => sessionId ?? f.manager.getSessionId(),
				getSessionFile: () => undefined,
			},
		});
		await pi.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);
		const stream = required(pi._registered[0]?.config.streamSimple);
		async function receipt() {
			const headers = {};
			await pi.invokeEventWithContext("before_provider_headers", { type: "before_provider_headers", headers }, ctx);
			return headers;
		}
		async function send(model = makeModel(), context = f.context()) {
			await collectEvents(stream(model, context, { headers: await receipt() }));
			return vi.mocked(streamCursor).mock.calls.at(-1)?.[3];
		}
		return { ...f, pi, receipt, stream, send };
	}

	it("retains the original scope and measurement only for the matching dispatched request", async () => {
		const b = await binding();
		const model = makeModel();
		const context = b.context();
		for (const ownership of [
			await b.send({ ...model, id: "physically-routed-model" }),
			await b.send(model, normalizeContext({ messages: [] })),
		]) {
			expect(ownership?.request.purpose).toBe("normal");
			expect(ownership?.request.occupancyFloor).toBeUndefined();
		}
		const headers = await b.receipt();
		await b.pi.runSessionStart({ cwd: "/tmp/sibling", sessionManager: { getSessionId: () => "sibling" } });
		b.manager.appendContextEdit(b.measuredId, null);
		await collectEvents(b.stream(model, context, { headers }));
		expect(vi.mocked(streamCursor).mock.calls.at(-1)?.[3]).toMatchObject({
			scope: { sessionId: b.manager.getSessionId(), cwd: "/tmp/provenance-owner" },
			request: { purpose: "normal", occupancyFloor: 100000 },
		});
	});

	it("rejects replay when an older bootstrap consumed the receipt without marking its headers", async () => {
		const b = await binding();
		const headers = await b.receipt();
		// 0.5.62 takes the shared receipt and delegates directly to its issuer.
		const owners = processState(
			"pi-cursor-sdk.provider-request-receipts.v1",
			() => new WeakMap<object, { serve: ReturnType<typeof createCursorLazyStream> }>(),
			(value): value is WeakMap<object, { serve: ReturnType<typeof createCursorLazyStream> }> =>
				value instanceof WeakMap,
		);
		const owner = required(owners.get(headers));
		owners.delete(headers);
		const native = await collectEvents(owner.serve(makeModel(), b.context(), { headers }));
		expect(native.at(-1)?.type).toBe("done");

		const replay = await collectEvents(
			b.stream(makeModel(), b.context(), { headers, sessionId: b.manager.getSessionId() }),
		);
		expect(replay.at(-1)).toMatchObject({
			type: "error",
			error: errorContaining("no native session request receipt"),
		});
		expect(streamCursor).toHaveBeenCalledTimes(1);
	});

	it.each(["active", "closed"])("delegates a one-shot receipt when the sibling registration is %s", async (state) => {
		const a = await binding();
		const b = await binding();
		if (state === "closed") {
			await b.pi.runSessionShutdown({ reason: "quit" });
		}
		const headers = await a.receipt();
		const events = await collectEvents(b.stream(makeModel(), a.context(), { headers }));
		expect(events.at(-1)?.type).toBe("done");
		const sessionId = a.manager.getSessionId();
		expect(vi.mocked(streamCursor).mock.calls.at(-1)?.[3]).toMatchObject({
			scope: { sessionId },
			request: { purpose: "normal", occupancyFloor: 100000 },
		});
		const replay = await collectEvents(a.stream(makeModel(), a.context(), { headers, sessionId }));
		expect(replay.at(-1)).toMatchObject({
			type: "error",
			error: errorContaining("no native session request receipt"),
		});
		expect(streamCursor).toHaveBeenCalledTimes(1);
	});

	it("rejects side calls through a closed registration even when they name a live sibling", async () => {
		const a = await binding();
		const b = await binding();
		await b.pi.runSessionShutdown({ reason: "quit" });
		for (const sessionId of [undefined, a.manager.getSessionId()]) {
			const closed = await collectEvents(
				b.stream(makeModel(), a.context(), sessionId === undefined ? {} : { sessionId }),
			);
			expect(closed.at(-1)).toMatchObject({
				type: "error",
				error: errorContaining("not active"),
			});
		}
		expect(streamCursor).not.toHaveBeenCalled();
	});

	it("isolates repeated side calls from each other and from the only live session's turn", async () => {
		const b = await binding();
		const native = required(await b.send());
		const headers = { "x-session-id": "side-call" };
		const events = await collectEvents(b.stream(makeModel(), b.context(), { headers }));
		expect(events.at(-1)?.type).toBe("done");
		const ownership = required(vi.mocked(streamCursor).mock.calls.at(-1)?.[3]);
		expect(ownership).toMatchObject({
			request: { purpose: "normal", receiptless: true },
			scope: { sessionId: b.manager.getSessionId(), cwd: "/tmp/provenance-owner" },
		});
		expect(ownership.request).not.toHaveProperty("occupancyFloor");
		expect(ownership.scope.scopeKey).not.toBe(native.scope.scopeKey);
		expect(ownership.scope.settingsScopeKey).toBe(native.scope.scopeKey);
		const repeated = await collectEvents(
			b.stream(makeModel(), b.context(), { headers, sessionId: b.manager.getSessionId() }),
		);
		expect(repeated.at(-1)?.type).toBe("done");
		expect(vi.mocked(streamCursor).mock.calls.at(-1)?.[3]?.scope.scopeKey).not.toBe(ownership.scope.scopeKey);
	});

	it("keeps the purpose a receipt-less side call was asked to serve", async () => {
		const b = await binding();
		const signal = new AbortController().signal;
		// Pi compacts through a side call too; that is not a normal turn.
		await b.pi.runSessionBeforeCompact({ signal });
		await collectEvents(b.stream(makeModel(), b.context(), { signal }));
		const ownership = required(vi.mocked(streamCursor).mock.calls.at(-1)?.[3]);
		expect(ownership).toMatchObject({ request: { purpose: "compaction", receiptless: true } });
		expect(ownership.request).not.toHaveProperty("occupancyFloor");
	});

	it.each(["", "  "])("treats a blank session id (%j) as an unnamed side call", async (sessionId) => {
		const b = await binding();
		await collectEvents(b.stream(makeModel(), b.context(), { sessionId }));
		expect(vi.mocked(streamCursor).mock.calls.at(-1)?.[3]).toMatchObject({
			request: { purpose: "normal", receiptless: true },
		});
	});

	it("never borrows the sole live session for an unknown or shut-down session id", async () => {
		const b = await binding();
		const sibling = await binding();
		await sibling.pi.runSessionShutdown({ reason: "quit" });
		for (const sessionId of ["unknown", sibling.manager.getSessionId()]) {
			const events = await collectEvents(b.stream(makeModel(), b.context(), { sessionId }));
			expect(events.at(-1)).toMatchObject({
				type: "error",
				error: errorContaining("no native session request receipt"),
			});
		}
		expect(vi.mocked(streamCursor)).not.toHaveBeenCalled();
	});

	it("keeps a receipt-less side call fail-closed when another Cursor session is live", async () => {
		const b = await binding();
		await binding();
		const events = await collectEvents(b.stream(makeModel(), b.context()));
		expect(events.at(-1)).toMatchObject({
			type: "error",
			error: errorContaining("no native session request receipt"),
		});
		expect(vi.mocked(streamCursor)).not.toHaveBeenCalled();
	});

	it("serves a receipt-less side call from the session it names when several are live", async () => {
		const b = await binding();
		const sibling = await binding();
		// Two live Cursor sessions: the sole-live rule cannot pick one, so only a named session can.
		const named = await collectEvents(
			b.stream(makeModel(), b.context(), { sessionId: sibling.manager.getSessionId() }),
		);
		expect(named.at(-1)?.type).toBe("done");
		expect(vi.mocked(streamCursor).mock.calls.at(-1)?.[3]).toMatchObject({
			scope: { sessionId: sibling.manager.getSessionId() },
			request: { receiptless: true },
		});
	});

	it("cannot verify a named side call while an older live scope keeps its session id private", async () => {
		const b = await binding();
		const sessionId = b.manager.getSessionId();
		const sideCall = () => collectEvents(b.stream(makeModel(), b.context(), { sessionId }));
		// Older copies publish a live scope on start, but no route that identifies its owner.
		const older = createPiHarness();
		registerCursorSessionScope(older);
		onTestFinished(async () => {
			await older.runSessionShutdown({ reason: "quit" });
		});
		expect((await sideCall()).at(-1)?.type).toBe("done");
		await older.runSessionStart({ sessionManager: { getSessionId: () => sessionId } });
		expect((await sideCall()).at(-1)).toMatchObject({
			type: "error",
			error: errorContaining("reload"),
		});
		expect(streamCursor).toHaveBeenCalledTimes(1);
		expect(await b.send()).toMatchObject({ request: { purpose: "normal", occupancyFloor: 100000 } });
		await older.runSessionShutdown({ reason: "quit" });
		expect((await sideCall()).at(-1)?.type).toBe("done");
	});

	it.each(["shuts down", "is disposed"] as const)(
		"rejects ambiguous ownership and recovers when the duplicate %s",
		async (exit) => {
			const first = await binding("shared-session");
			const second = await binding("shared-session");
			// Two runtimes on one persisted session: picking either would spend the other's ledger.
			const ambiguous = await collectEvents(
				first.stream(makeModel(), first.context(), { sessionId: "shared-session" }),
			);
			expect(ambiguous.at(-1)).toMatchObject({
				type: "error",
				error: errorContaining("no native session request receipt"),
			});
			expect(vi.mocked(streamCursor)).not.toHaveBeenCalled();
			// The survivor becomes addressable again once the other runtime is gone.
			if (exit === "shuts down") {
				await second.pi.runSessionShutdown({ reason: "quit" });
			} else {
				Object.assign(second.pi, {
					getSessionName: () => {
						throw new Error("This extension ctx is stale after session replacement or reload.");
					},
				});
			}
			const named = await collectEvents(first.stream(makeModel(), first.context(), { sessionId: "shared-session" }));
			expect(named.at(-1)?.type).toBe("done");
			expect(vi.mocked(streamCursor).mock.calls.at(-1)?.[3]).toMatchObject({
				scope: { sessionId: "shared-session" },
				request: { receiptless: true },
			});
		},
	);

	it("routes through an unstarted bootstrap to a separately loaded session until it shuts down", async () => {
		const bootstrap = createPiHarness();
		registerCursorProviderBinding(bootstrap)([], () => {});
		const stream = required(bootstrap._registered[0]?.config.streamSimple);

		// Pi loads each extension's binding and session state in the same module graph.
		vi.resetModules();
		const ownerStream: typeof streamCursor = (_model, _context, _options, { request }) => {
			if (request.purpose === "compaction") {
				return completedStream("Owner summarized history");
			}
			return completedStream(request.receiptless === true ? "Owner answered side call" : "Owner answered turn");
		};
		vi.doMock("../src/cursor-provider.js", () => ({ streamCursor: ownerStream }));
		onTestFinished(() => {
			vi.doUnmock("../src/cursor-provider.js");
			vi.resetModules();
		});
		const ownerBinding = await import("../src/cursor-provider-binding.js");
		const ownerScope = await import("../src/cursor-session-scope.js");
		const ownerDisplay = await import("../src/cursor-native-tool-display-state.js");
		const owner = await binding(undefined, {
			registerCursorProviderBinding: ownerBinding.registerCursorProviderBinding,
			registerCursorSessionScope: ownerScope.registerCursorSessionScope,
			registerCursorNativeToolDisplayState: ownerDisplay.registerCursorNativeToolDisplayState,
		});
		const model = makeModel();
		const context = owner.context();
		const named = await collectEvents(stream(model, context, { sessionId: owner.manager.getSessionId() }));
		expect(named.at(-1)).toMatchObject({
			type: "done",
			message: { content: [{ type: "text", text: "Owner answered side call" }] },
		});
		expect((await collectEvents(stream(model, context, { sessionId: " " }))).at(-1)).toMatchObject({
			type: "error",
			error: errorContaining("not active"),
		});

		const signal = new AbortController().signal;
		await owner.pi.runSessionBeforeCompact({ signal });
		const summary = await collectEvents(stream(model, context, { signal, headers: await owner.receipt() }));
		expect(summary.at(-1)).toMatchObject({
			type: "done",
			message: { content: [{ type: "text", text: "Owner summarized history" }] },
		});
		const headers = await owner.receipt();
		await owner.pi.runSessionShutdown({ reason: "quit" });
		expect((await collectEvents(stream(model, context, { headers }))).at(-1)).toMatchObject({
			type: "error",
			error: errorContaining("not active"),
		});
	});

	it("receives real official native headers and compaction/tree signals through sequential summaries and a retry", async () => {
		const root = await mkdtemp(join(tmpdir(), "cursor-binding-native-"));
		let session: AgentSession | undefined;
		try {
			const agentDir = join(root, "agent");
			await mkdir(agentDir);
			const manager = SessionManager.create(root, join(root, "sessions"));
			manager.appendMessage({ role: "user", content: "Prior history", timestamp: 1 });
			const measured = makeAssistantMessage("Prior answer", 2);
			measured.usage.totalTokens = 100000;
			const target = manager.appendMessage(measured);
			manager.appendMessage({ role: "user", content: "Unfinished long prefix ".repeat(100), timestamp: 3 });
			manager.appendMessage(makeAssistantMessage("Retained tail ".repeat(100), 4));
			const settingsManager = SettingsManager.inMemory({
				defaultTools: [],
				compaction: { enabled: false, reserveTokens: 16384, keepRecentTokens: 1 },
				retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 },
			});
			const modelConfig = {
				id: "test-model",
				name: "Test",
				reasoning: false,
				input: ["text"] satisfies ("text" | "image")[],
				contextWindow: 128000,
				maxTokens: 16384,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			};
			const runtime = await ModelRuntime.create({
				credentials: new InMemoryCredentialStore(),
				modelsPath: null,
				modelsStorePath: join(root, "models.json"),
				allowModelNetwork: false,
			});
			runtime.registerProvider("cursor", {
				api: "cursor-sdk",
				apiKey: "offline-fixture",
				baseUrl: "http://127.0.0.1",
				models: [modelConfig],
			});
			const loader = new DefaultResourceLoader({
				cwd: root,
				agentDir,
				settingsManager,
				noExtensions: true,
				noSkills: true,
				noPromptTemplates: true,
				noThemes: true,
				noContextFiles: true,
				systemPromptOverride: () => "Offline binding test.",
				extensionFactories: [
					(pi) => {
						registerCursorSessionScope(pi);
						registerCursorNativeToolDisplayState(pi);
						registerCursorProviderBinding(pi)([modelConfig], () => {});
					},
				],
			});
			await loader.reload();
			({ session } = await createAgentSession({
				cwd: root,
				agentDir,
				modelRuntime: runtime,
				model: required(runtime.getModel("cursor", "test-model")),
				resourceLoader: loader,
				settingsManager,
				sessionManager: manager,
				tools: [],
			}));
			await session.bindExtensions({});
			await session.prompt("Ordinary first request");
			expect(vi.mocked(streamCursor).mock.calls[0]?.[3]).toMatchObject({
				request: { purpose: "normal", occupancyFloor: 100000 },
			});
			vi.mocked(streamCursor).mockClear();
			vi.mocked(streamCursor).mockImplementationOnce(() => {
				const stream = createAssistantMessageEventStream();
				const message = makeAssistantMessage();
				message.stopReason = "error";
				message.errorMessage = "terminated";
				queueMicrotask(() => {
					stream.push({ type: "error", reason: "error", error: message });
					stream.end(message);
				});
				return stream;
			});
			await session.compact();
			expect(vi.mocked(streamCursor).mock.calls).toHaveLength(3);
			for (const call of vi.mocked(streamCursor).mock.calls) {
				expect(call[3]).toHaveProperty("request", { purpose: "compaction" });
			}
			expect(manager.getBranch().filter((entry) => entry.type === "compaction")).toHaveLength(1);
			await session.prompt("Normal after compaction");
			const normalRequest = vi.mocked(streamCursor).mock.calls.at(-1)?.[3]?.request;
			expect(normalRequest?.purpose).toBe("normal");
			expect(normalRequest?.occupancyFloor).toBeUndefined();
			await session.navigateTree(target, { summarize: true });
			expect(vi.mocked(streamCursor).mock.calls.at(-1)?.[3]).toHaveProperty("request", { purpose: "tree" });
			expect(manager.getBranch().filter((entry) => entry.type === "branch_summary")).toHaveLength(1);
			const reopened = SessionManager.open(required(manager.getSessionFile()), join(root, "sessions"));
			expect(reopened.getEntries().filter((entry) => entry.type === "compaction")).toHaveLength(1);
			expect(reopened.getBranch().filter((entry) => entry.type === "branch_summary")).toHaveLength(1);
		} finally {
			if (session) {
				await session.abort();
				await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				session.dispose();
			}
			await rm(root, { recursive: true, force: true });
		}
	});
});
