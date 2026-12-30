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
	type ProviderConfig,
	ModelRegistry,
} from "@earendil-works/pi-coding-agent";
import {
	createAssistantMessageEventStream,
	InMemoryCredentialStore,
	normalizeContext,
	type Provider,
} from "@earendil-works/pi-ai";
import { processState } from "../shared/cursor-process-state.mjs";
import { required } from "./helpers/required.js";
import type * as Discovery from "../src/model-discovery.js";
import type { CursorModelCatalogProvenance } from "../src/model-discovery.js";
import { fingerprintApiKey } from "../src/model-list-cache.js";
import {
	createPiHarness,
	makeAssistantMessage,
	makeModel,
	collectEvents,
	createExtensionTestContext,
} from "./helpers/pi-harness.js";
import type { createCursorLazyStream } from "../src/cursor-provider-lazy.js";
import { registerCursorProviderBinding, type CursorServedCatalog } from "../src/cursor-provider-binding.js";
import { registerCursorNativeToolDisplayState } from "../src/cursor-native-tool-display-state.js";
import { isOnlyLiveCursorSession, registerCursorSessionScope } from "../src/cursor-session-scope.js";
import { captureCursorRequestProjection, resolveCursorRequestProvenance } from "../src/cursor-request-provenance.js";
import { streamCursor } from "../src/cursor-provider.js";

vi.mock("../src/cursor-provider.js", () => ({
	streamCursor: vi.fn<typeof streamCursor>(() => {
		const stream = createAssistantMessageEventStream();
		queueMicrotask(() => {
			const message = makeAssistantMessage();
			stream.push({ type: "done", reason: "stop", message });
			stream.end(message);
		});
		return stream;
	}),
}));
beforeEach(() => vi.mocked(streamCursor).mockClear());
const liveCatalog = { source: "live", keyFingerprint: fingerprintApiKey("live-key") } as const;

function errorContaining(text: string) {
	const errorMessage: unknown = expect.stringContaining(text);
	return { errorMessage };
}

function refreshProvider(provider: Provider, context: Parameters<NonNullable<Provider["refreshModels"]>>[0]) {
	if (!provider.refreshModels) {
		throw new Error("Missing provider refreshModels");
	}
	return provider.refreshModels(context);
}

async function createRegistry(overrides: Partial<ModelRegistry>) {
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		allowModelNetwork: false,
		modelsPath: null,
	});
	return Object.assign(new ModelRegistry(runtime), overrides);
}

function fixture() {
	const manager = SessionManager.inMemory("/tmp/provenance-owner");
	manager.appendMessage({ role: "user", content: "Hello", timestamp: 1 });
	const measured = makeAssistantMessage();
	measured.api = "cursor-sdk";
	measured.provider = "cursor";
	measured.model = makeModel().id;
	measured.usage.totalTokens = 100000;
	measured.timestamp = Date.now() + 86400000;
	const measuredId = manager.appendMessage(measured);
	const context = () =>
		normalizeContext({
			messages: structuredClone(convertToLlm(manager.buildSessionProjection().messages)),
		});
	return { manager, measured, measuredId, context };
}

describe("canonical native request provenance", () => {
	it("matches the native tool boundary independently of wrapper text and never treats a persisted user as a notice", () => {
		const { manager, context } = fixture();
		manager.appendMessage({
			role: "toolResult",
			toolCallId: "bridge-1",
			toolName: "read",
			content: [],
			isError: false,
			timestamp: 2,
		});
		manager.appendCustomMessageEntry("subagent-notify", "child report", true);
		const wrapped = context();
		wrapped.messages = [
			...wrapped.messages.slice(1, -1),
			{ role: "user", content: "<report>child report</report>", timestamp: 3 },
			{ role: "user", content: "observation", timestamp: 4 },
		];
		const resolve = () =>
			resolveCursorRequestProvenance(captureCursorRequestProjection(manager), makeModel(), wrapped, "normal");
		expect(resolve().background).toMatchObject({
			toolCallId: "bridge-1",
			persistedLength: wrapped.messages.length - 1,
		});
		expect(resolve().occupancyFloor).toBeUndefined();
		expect(resolve().nativeSourceRoles).toBeUndefined();
		const tool = required(wrapped.messages.find((message) => message.role === "toolResult"));
		tool.toolCallId = "another-run";
		expect(resolve().background).toBeUndefined();
		tool.toolCallId = "bridge-1";
		manager.appendMessage({ role: "user", content: "genuine steering", timestamp: 4 });
		expect(resolve().background).toBeUndefined();
	});

	it("invalidates retained future-clock usage after actual compaction or context edit", () => {
		for (const checkpoint of ["compaction", "context_edit"]) {
			const { manager, measuredId, context } = fixture();
			if (checkpoint === "compaction") {
				manager.appendCompaction("Short summary.", measuredId, 100000);
			} else {
				manager.appendContextEdit(measuredId, { content: [{ type: "text", text: "Short replacement." }] });
			}
			const request = resolveCursorRequestProvenance(
				captureCursorRequestProjection(manager),
				makeModel(),
				context(),
				"normal",
			);
			expect(request.purpose).toBe("normal");
			expect(request.occupancyFloor).toBeUndefined();
		}
	});

	it("preserves equal-ms postcheckpoint usage and ordinary quoted summary wrappers", () => {
		const { manager, measuredId, measured, context } = fixture();
		manager.appendMessage({
			role: "user",
			timestamp: 2,
			content:
				"The conversation history before this point was compacted into the following summary:\n\n<summary>\nQuoted text\n</summary>",
		});
		expect(
			resolveCursorRequestProvenance(captureCursorRequestProjection(manager), makeModel(), context(), "normal")
				.occupancyFloor,
		).toBe(100000);
		const checkpoint = manager.appendCompaction("Summary", measuredId, 100000);
		const timestamp = Date.parse(required(manager.getEntry(checkpoint)).timestamp);
		manager.appendMessage({ ...measured, timestamp, usage: { ...measured.usage, totalTokens: 1234 } });
		expect(
			resolveCursorRequestProvenance(captureCursorRequestProjection(manager), makeModel(), context(), "normal")
				.occupancyFloor,
		).toBe(1234);
	});

	it("requires actual model compatibility and full converted projection equivalence", () => {
		const { manager, context } = fixture();
		const snapshot = captureCursorRequestProjection(manager);
		const model = makeModel();
		expect(resolveCursorRequestProvenance(snapshot, model, context(), "normal").occupancyFloor).toBe(100000);
		const reordered = context();
		for (const original of reordered.messages) {
			for (const [key, value] of Object.entries(original).reverse()) {
				Reflect.deleteProperty(original, key);
				Object.defineProperty(original, key, { value, enumerable: true, writable: true, configurable: true });
			}
		}
		expect(resolveCursorRequestProvenance(snapshot, model, reordered, "normal").occupancyFloor).toBe(100000);
		for (const incompatible of [
			{ ...model, id: "routed-other" },
			{ ...model, provider: "other" },
			{ ...model, api: "other" },
			{ ...model, contextWindow: 1000 },
		]) {
			expect(
				resolveCursorRequestProvenance(snapshot, incompatible, context(), "normal").occupancyFloor,
			).toBeUndefined();
		}
		const dropped = context();
		dropped.messages = dropped.messages.filter((m) => m.role !== "assistant");
		const replaced = context();
		const message = required(replaced.messages.find((m) => m.role === "assistant"));
		message.content = [{ type: "text", text: "Transformed." }];
		for (const changed of [dropped, replaced]) {
			expect(resolveCursorRequestProvenance(snapshot, model, changed, "normal").occupancyFloor).toBeUndefined();
		}
		manager.appendContextEdit(required(manager.getLeafId()), null);
		expect(resolveCursorRequestProvenance(snapshot, model, context(), "normal").occupancyFloor).toBeUndefined();
		expect(Object.isFrozen(snapshot.measurements)).toBe(true);
	});

	it.each(["error", "aborted", "zero", "infinite"])("rejects an unusable canonical measurement: %s", (kind) => {
		const { manager, measured } = fixture();
		manager.appendContextEdit(required(manager.getLeafId()), null);
		const ordinary = kind === "zero" ? 0 : 100000;
		const invalid: typeof measured = {
			...measured,
			usage: { ...measured.usage, totalTokens: kind === "infinite" ? Infinity : ordinary },
			stopReason: kind === "error" || kind === "aborted" ? kind : "stop",
		};
		manager.appendMessage(invalid);
		expect(
			resolveCursorRequestProvenance(
				captureCursorRequestProjection(manager),
				makeModel(),
				{ messages: convertToLlm(manager.buildSessionProjection().messages) },
				"normal",
			).occupancyFloor,
		).toBeUndefined();
	});
});

describe("provider header receipts and operation membership", () => {
	async function binding(sessionId?: string) {
		const f = fixture();
		const pi = createPiHarness();
		registerCursorSessionScope(pi);
		registerCursorNativeToolDisplayState(pi);
		const register = registerCursorProviderBinding(pi);
		register([], () => {});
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
		async function send(signal?: AbortSignal, model = makeModel(), context = f.context()) {
			const headers = {};
			await pi.invokeEventWithContext("before_provider_headers", { type: "before_provider_headers", headers }, ctx);
			await collectEvents(stream(model, context, { ...(signal && { signal }), headers }));
			return vi.mocked(streamCursor).mock.calls.at(-1)?.[3];
		}
		return { ...f, pi, ctx, stream, send };
	}

	it.each(["compaction", "tree"] as const)(
		"keeps %s purpose through sequential summaries and retries, not the next normal request",
		async (purpose) => {
			const b = await binding();
			const signal = new AbortController().signal;
			if (purpose === "compaction") {
				await b.pi.runSessionBeforeCompact({ signal });
			} else {
				await b.pi.runSessionBeforeTree({ signal });
			}
			for (let i = 0; i < 3; i++) {
				const ownership = await b.send(signal);
				expect(ownership).toHaveProperty("request", { purpose });
			}
			expect(await b.send(new AbortController().signal)).toMatchObject({
				request: { purpose: "normal", occupancyFloor: 100000 },
			});
		},
	);

	it("captures scope and immutable canonical measurement at headers, dispatches actual model/context, and consumes once", async () => {
		const b = await binding();
		const model = makeModel();
		const context = b.context();
		const headers = {};
		await b.pi.invokeEventWithContext("before_provider_headers", { type: "before_provider_headers", headers }, b.ctx);
		await b.pi.runSessionStart({ cwd: "/tmp/sibling", sessionManager: { getSessionId: () => "sibling" } });
		b.manager.appendContextEdit(b.measuredId, null);
		await collectEvents(b.stream(model, context, { headers }));
		expect(vi.mocked(streamCursor).mock.calls.at(-1)?.[3]).toMatchObject({
			scope: { sessionId: b.manager.getSessionId(), cwd: "/tmp/provenance-owner" },
			request: { purpose: "normal", occupancyFloor: 100000 },
		});
		const repeated = await collectEvents(b.stream(model, context, { headers }));
		expect(repeated.at(-1)).toMatchObject({
			type: "error",
			error: errorContaining("no native session request receipt"),
		});
	});

	it("checks dispatched model and context without guessing auxiliary purpose", async () => {
		const b = await binding();
		expect(await b.send(undefined, { ...makeModel(), id: "physically-routed-model" })).toMatchObject({
			request: { purpose: "normal" },
		});
		const transformed = b.context();
		transformed.messages = [];
		const ownership = await b.send(undefined, makeModel(), transformed);
		expect(ownership).toHaveProperty("request", { purpose: "normal" });
	});

	it("rejects replay when an older bootstrap consumed the receipt without marking its headers", async () => {
		const b = await binding();
		const headers = {};
		await b.pi.invokeEventWithContext("before_provider_headers", { type: "before_provider_headers", headers }, b.ctx);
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
		const headers = {};
		await a.pi.invokeEventWithContext("before_provider_headers", { type: "before_provider_headers", headers }, a.ctx);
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

	it("serves a receipt-less side call from the only live session, isolated from its own turn", async () => {
		const b = await binding();
		// No before_provider_headers ran: this is Pi's compaction or another extension's side call.
		const events = await collectEvents(b.stream(makeModel(), b.context()));
		expect(events.at(-1)?.type).toBe("done");
		const ownership = required(vi.mocked(streamCursor).mock.calls.at(-1)?.[3]);
		expect(ownership).toMatchObject({
			request: { purpose: "normal", receiptless: true },
			scope: { sessionId: b.manager.getSessionId(), cwd: "/tmp/provenance-owner" },
		});
		// A unique key per call: the session key would resume its pooled agent mid-turn.
		expect(ownership.scope.scopeKey).toContain("\0side-call:");
		expect(ownership.request).not.toHaveProperty("occupancyFloor");
		// Settings and config must still resolve through the session: the unique key is
		// only for pooled agents and live-run isolation.
		const sessionScopeKey = ownership.scope.scopeKey.split("\0side-call:")[0];
		expect(ownership.scope.settingsScopeKey).toBe(sessionScopeKey);
		expect(ownership.scope.settingsScopeKey).not.toContain("side-call");
		await collectEvents(b.stream(makeModel(), b.context()));
		expect(vi.mocked(streamCursor).mock.calls.at(-1)?.[3]?.scope.scopeKey).not.toBe(ownership.scope.scopeKey);
	});

	it("allows side calls to reuse headers that never carried a receipt", async () => {
		const b = await binding();
		const headers = { "x-session-id": "side-call" };
		for (const sessionId of [undefined, b.manager.getSessionId()]) {
			const events = await collectEvents(
				b.stream(makeModel(), b.context(), { headers, ...(sessionId !== undefined && { sessionId }) }),
			);
			expect(events.at(-1)?.type).toBe("done");
		}
		expect(streamCursor).toHaveBeenCalledTimes(2);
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
		expect(isOnlyLiveCursorSession(b.pi)).toBe(true);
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
		const namedSelf = await collectEvents(
			sibling.stream(makeModel(), sibling.context(), { sessionId: b.manager.getSessionId() }),
		);
		expect(namedSelf.at(-1)?.type).toBe("done");
		expect(vi.mocked(streamCursor).mock.calls.at(-1)?.[3]).toMatchObject({
			scope: { sessionId: b.manager.getSessionId() },
			request: { receiptless: true },
		});
		// An unknown session id names nothing attributable, so it keeps failing closed.
		const unknown = await collectEvents(b.stream(makeModel(), b.context(), { sessionId: "not-a-cursor-session" }));
		expect(unknown.at(-1)).toMatchObject({
			type: "error",
			error: errorContaining("no native session request receipt"),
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

	it("keeps a named call fail-closed while two bindings claim the same session", async () => {
		const first = await binding("shared-session");
		const second = await binding("shared-session");
		// Two runtimes on one persisted session: picking either would spend the other's ledger.
		const ambiguous = await collectEvents(first.stream(makeModel(), first.context(), { sessionId: "shared-session" }));
		expect(ambiguous.at(-1)).toMatchObject({
			type: "error",
			error: errorContaining("no native session request receipt"),
		});
		expect(vi.mocked(streamCursor)).not.toHaveBeenCalled();
		// The survivor becomes addressable again once the other runtime is gone.
		await second.pi.runSessionShutdown({ reason: "quit" });
		const named = await collectEvents(first.stream(makeModel(), first.context(), { sessionId: "shared-session" }));
		expect(named.at(-1)?.type).toBe("done");
		expect(vi.mocked(streamCursor).mock.calls.at(-1)?.[3]).toMatchObject({
			scope: { sessionId: "shared-session" },
			request: { receiptless: true },
		});
	});

	it("stops probing a directly disposed duplicate when routing to the surviving session", async () => {
		const sessionId = "reopened-session";
		const survivor = await binding(sessionId);
		const disposed = await binding(sessionId);
		// AgentSession.dispose() invalidates the API without emitting session_shutdown.
		const stale = vi.fn<() => never>(() => {
			throw new Error("This extension ctx is stale after session replacement or reload.");
		});
		Object.assign(disposed.pi, { getSessionName: stale });
		expect(isOnlyLiveCursorSession(survivor.pi)).toBe(true);
		stale.mockClear();

		const events = await collectEvents(survivor.stream(makeModel(), survivor.context(), { sessionId }));
		expect(events.at(-1)?.type).toBe("done");
		expect(stale).not.toHaveBeenCalled();
	});

	it("only claims the sole live session when that session is the asking one", async () => {
		const b = await binding();
		expect(isOnlyLiveCursorSession(b.pi)).toBe(true);
		const sibling = await binding();
		// Two live scopes: neither may claim to be the only one.
		expect(isOnlyLiveCursorSession(b.pi)).toBe(false);
		expect(isOnlyLiveCursorSession(sibling.pi)).toBe(false);
		await sibling.pi.runSessionShutdown({ reason: "quit" });
		expect(isOnlyLiveCursorSession(b.pi)).toBe(true);
	});

	describe("shared ModelRuntime bootstrap registrant", () => {
		function expectNoBootstrapCall(ownerStream: typeof streamCursor) {
			if (ownerStream === streamCursor) {
				return;
			}
			expect(vi.mocked(streamCursor)).not.toHaveBeenCalled();
		}
		async function sharedRuntime() {
			const f = fixture();
			const bootstrap = createPiHarness();
			registerCursorSessionScope(bootstrap);
			registerCursorNativeToolDisplayState(bootstrap);
			registerCursorProviderBinding(bootstrap)([], () => {});
			const stream = required(bootstrap._registered[0]?.config.streamSimple);
			// Pi evaluates every extension instance with its own module graph (jiti moduleCache: false).
			vi.resetModules();
			const sessionCopy = {
				binding: await import("../src/cursor-provider-binding.js"),
				provider: await import("../src/cursor-provider.js"),
				scope: await import("../src/cursor-session-scope.js"),
				display: await import("../src/cursor-native-tool-display-state.js"),
			};
			const session = createPiHarness();
			sessionCopy.scope.registerCursorSessionScope(session);
			sessionCopy.display.registerCursorNativeToolDisplayState(session);
			sessionCopy.binding.registerCursorProviderBinding(session)([], () => {});
			onTestFinished(async () => {
				await session.runSessionShutdown({ reason: "quit" });
			});
			const ctx = createExtensionTestContext({
				cwd: "/tmp/provenance-owner",
				sessionManager: {
					getBranch: () => f.manager.getBranch(),
					buildSessionProjection: () => f.manager.buildSessionProjection(),
					getSessionId: () => f.manager.getSessionId(),
					getSessionFile: () => undefined,
				},
			});
			await session.invokeEventWithContext("session_start", { type: "session_start", reason: "startup" }, ctx);
			async function receipt() {
				const headers: Record<string, string> = {};
				await session.invokeEventWithContext(
					"before_provider_headers",
					{ type: "before_provider_headers", headers },
					ctx,
				);
				return headers;
			}
			const dispatch = (headers: Record<string, string>, signal?: AbortSignal) =>
				collectEvents(stream(makeModel(), f.context(), { ...(signal && { signal }), headers }));
			return { ...f, session, sessionCopy, stream, receipt, dispatch };
		}

		it("delegates a named side call to the live session without starting the bootstrap", async () => {
			const s = await sharedRuntime();
			const sessionId = s.manager.getSessionId();
			const events = await collectEvents(s.stream(makeModel(), s.context(), { sessionId }));
			expect(events.at(-1)?.type).toBe("done");
			const ownerStream = vi.mocked(s.sessionCopy.provider.streamCursor);
			expect(ownerStream.mock.calls.at(-1)?.[3]).toMatchObject({
				scope: { sessionId },
				request: { receiptless: true },
			});
			expectNoBootstrapCall(ownerStream);

			const unnamed = await collectEvents(s.stream(makeModel(), s.context(), { sessionId: " " }));
			expect(unnamed.at(-1)).toMatchObject({
				type: "error",
				error: errorContaining("not active"),
			});
		});

		it("serves the bound session that issued the receipt in that session's module", async () => {
			const s = await sharedRuntime();
			const signal = new AbortController().signal;
			await s.session.runSessionBeforeCompact({ signal });
			const events = await s.dispatch(await s.receipt(), signal);
			expect(events.at(-1)?.type).toBe("done");
			const ownerStream = vi.mocked(s.sessionCopy.provider.streamCursor);
			expect(ownerStream.mock.calls.at(-1)?.[3]).toMatchObject({
				scope: { sessionId: s.manager.getSessionId(), cwd: "/tmp/provenance-owner" },
				request: { purpose: "compaction" },
			});
			expectNoBootstrapCall(ownerStream);
		});

		it("rejects receipts from a shut-down session", async () => {
			const s = await sharedRuntime();
			const headers = await s.receipt();
			await s.session.runSessionShutdown({ reason: "quit" });
			expect((await s.dispatch(headers)).at(-1)).toMatchObject({
				type: "error",
				error: errorContaining("not active"),
			});
			expect(vi.mocked(streamCursor)).not.toHaveBeenCalled();
		});

		it("reports the serving provider's catalog provenance, including through a composed wrapper, until shutdown or dispose", async () => {
			const missingKey: CursorModelCatalogProvenance = {
				source: "bundled",
				issue: { reason: "missing-api-key", message: "bootstrap had no key" },
			};
			let next: CursorModelCatalogProvenance = missingKey;
			const fastMetadata = {
				piModelId: "live-fast-model",
				baseModelId: "live-fast-model",
				selectionModelId: "live-fast-model",
				displayName: "Live",
				defaultParams: [],
				contextWindow: 1,
				supportsFast: true,
				defaultFast: false,
				supportsReasoning: false,
				parameterIds: {
					context: false,
					reasoning: false,
					effort: false,
					thinking: false,
					reasoning_effort: false,
					fast: true,
				},
			};
			vi.doMock("../src/model-discovery.js", async () => {
				const actual = await vi.importActual<typeof Discovery>("../src/model-discovery.js");
				return {
					...actual,
					discoverModels: vi.fn<typeof Discovery.discoverModels>(async (options = {}) => {
						await options.publish?.([], next, () => {
							actual.replaceCursorModelMetadata(next.issue ? [] : [fastMetadata], next);
						});
						return [];
					}),
				};
			});
			try {
				const load = async () => {
					vi.resetModules();
					return {
						binding: await import("../src/cursor-provider-binding.js"),
						discovery: await import("../src/model-discovery.js"),
					};
				};
				const bootstrap = createPiHarness();
				(await load()).binding.registerCursorProviderBinding(bootstrap)([], () => {});
				const provider = required(bootstrap._registered[0]?.provider);
				const refresh = () =>
					refreshProvider(provider, {
						allowNetwork: true,
						force: true,
						signal: new AbortController().signal,
						publish: async (publication) => {
							publication.update?.();
							return true;
						},
					});
				await refresh();
				const session = createPiHarness();
				const seen: CursorServedCatalog[] = [];
				onTestFinished(async () => {
					await session.runSessionShutdown({ reason: "quit" });
				});
				const sessionMods = await load();
				sessionMods.binding.registerCursorProviderBinding(session)([], (provenance) => {
					seen.push(provenance);
				});
				next = liveCatalog;
				const wrapped = {
					...provider,
					streamSimple: () => {
						throw new Error("composed stream");
					},
				};
				const modelRegistry = await createRegistry({
					getProvider: () => wrapped,
					getRegisteredNativeProvider: () => provider,
					refresh: async () => {
						await refresh();
						return { aborted: false, errors: new Map() };
					},
				});
				await session.invokeEventWithContext(
					"session_start",
					{ type: "session_start", reason: "startup" },
					createExtensionTestContext({ modelRegistry }),
				);
				expect(seen).toEqual([missingKey, liveCatalog]);
				expect(sessionMods.discovery.getCursorModelMetadata("live-fast-model")?.supportsFast).toBe(true);
				sessionMods.discovery.invalidateCursorModelMetadataForCredential(fingerprintApiKey("other-key"));
				expect(sessionMods.discovery.getCursorModelMetadata("live-fast-model")).toBeUndefined();
				await session.runSessionShutdown({ reason: "quit" });
				next = { source: "bundled", issue: { reason: "cache-only", message: "after shutdown" } };
				await refresh();
				expect(seen).toHaveLength(2);
				const disposedSession = createPiHarness();
				const disposedSeen: CursorServedCatalog[] = [];
				onTestFinished(async () => {
					await disposedSession.runSessionShutdown({ reason: "quit" });
				});
				let disposeProbe = false;
				Object.assign(disposedSession, {
					getSessionName: () => {
						if (disposeProbe) {
							throw new Error("This extension ctx is stale after session replacement or reload.");
						}
						return "disposed";
					},
				});
				(await load()).binding.registerCursorProviderBinding(disposedSession)([], (provenance) => {
					disposedSeen.push(provenance);
				});
				next = liveCatalog;
				await disposedSession.invokeEventWithContext(
					"session_start",
					{ type: "session_start", reason: "startup" },
					createExtensionTestContext({ modelRegistry }),
				);
				const beforeDispose = disposedSeen.length;
				disposeProbe = true;
				next = { source: "bundled", issue: { reason: "cache-only", message: "after dispose" } };
				await refresh();
				expect(disposedSeen).toHaveLength(beforeDispose);
			} finally {
				vi.doUnmock("../src/model-discovery.js");
				vi.resetModules();
			}
		});

		it("follows a native provider that replaces the registration after session_start", async () => {
			const ownStartup: CursorModelCatalogProvenance = {
				source: "bundled",
				issue: { reason: "missing-api-key", message: "own startup" },
			};
			let next: CursorModelCatalogProvenance = ownStartup;
			vi.doMock("../src/model-discovery.js", async () => {
				const actual = await vi.importActual<typeof Discovery>("../src/model-discovery.js");
				return {
					...actual,
					discoverModels: vi.fn<typeof Discovery.discoverModels>(async (options = {}) => {
						await options.publish?.([], next, () => {});
						return [];
					}),
				};
			});
			try {
				const load = async () => {
					vi.resetModules();
					return await import("../src/cursor-provider-binding.js");
				};
				const slot: { provider: ReturnType<typeof createPiHarness>["_registered"][number]["provider"] } = {
					provider: undefined,
				};
				const refreshCurrent = () =>
					slot.provider?.refreshModels?.({
						allowNetwork: true,
						force: true,
						signal: new AbortController().signal,
						publish: async (publication: { update?: () => void }) => {
							publication.update?.();
							return true;
						},
					});
				const modelRegistry = await createRegistry({
					getProvider: () =>
						slot.provider && { ...slot.provider, streamSimple: () => createAssistantMessageEventStream() },
					getRegisteredNativeProvider: () => slot.provider,
					refresh: async () => ({ aborted: false, errors: new Map() }),
				});
				const started = createPiHarness();
				const seen: CursorServedCatalog[] = [];
				onTestFinished(async () => {
					await started.runSessionShutdown({ reason: "quit" });
				});
				(await load()).registerCursorProviderBinding(started)([], (provenance) => {
					seen.push(provenance);
				});
				slot.provider = required(started._registered[0]).provider;
				await refreshCurrent();
				await started.invokeEventWithContext(
					"session_start",
					{ type: "session_start", reason: "startup" },
					createExtensionTestContext({ modelRegistry }),
				);
				expect(seen).toEqual([ownStartup]);
				const replacement = createPiHarness();
				(await load()).registerCursorProviderBinding(replacement)([], () => {});
				slot.provider = required(replacement._registered[0]).provider;
				next = liveCatalog;
				await refreshCurrent();
				expect(seen).toEqual([ownStartup, liveCatalog]);
			} finally {
				vi.doUnmock("../src/model-discovery.js");
				vi.resetModules();
			}
		});

		it("hands provider registration and its published catalog to a live shared-runtime sibling on shutdown without touching independent runtimes", async () => {
			const makeDef = (id: string) => ({
				id,
				name: id,
				reasoning: false,
				input: ["text"] satisfies ("text" | "image")[],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 128000,
				maxTokens: 16384,
			});
			const makeMeta = (piModelId: string, baseModelId = piModelId, selectionModelId = piModelId) => ({
				piModelId,
				baseModelId,
				selectionModelId,
				displayName: piModelId,
				defaultParams: [],
				contextWindow: 128000,
				supportsFast: false,
				defaultFast: false,
				supportsReasoning: false,
				parameterIds: {
					context: false,
					reasoning: false,
					effort: false,
					thinking: false,
					reasoning_effort: false,
					fast: false,
				},
			});
			let nextDefs = [makeDef("b-model"), makeDef("b-alias")];
			let nextMeta = [makeMeta("b-model"), makeMeta("b-alias", "b-model", "b-model:fast")];
			let next: CursorModelCatalogProvenance = liveCatalog;
			vi.doMock("../src/model-discovery.js", async () => {
				const actual = await vi.importActual<typeof Discovery>("../src/model-discovery.js");
				return {
					...actual,
					discoverModels: vi.fn<typeof Discovery.discoverModels>(async (options = {}) => {
						await options.publish?.(nextDefs, next, () => {}, nextMeta);
						return nextDefs;
					}),
				};
			});
			try {
				const load = async () => {
					vi.resetModules();
					return await import("../src/cursor-provider-binding.js");
				};
				const sharedSlot: { provider: ReturnType<typeof createPiHarness>["_registered"][number]["provider"] } = {
					provider: undefined,
				};
				const independentSlot: { provider: ReturnType<typeof createPiHarness>["_registered"][number]["provider"] } = {
					provider: undefined,
				};
				const makeRegistry = (slot: typeof sharedSlot) =>
					createRegistry({
						getProviderAuth: async () => undefined,
						getRegisteredNativeProvider: () => slot.provider,
						refresh: async () => ({ aborted: false, errors: new Map() }),
					});
				const wireRegistration = (harness: ReturnType<typeof createPiHarness>, slot: typeof sharedSlot) => {
					const original = harness.registerProvider.bind(harness);
					harness.registerProvider = (provider: Provider | string, config?: ProviderConfig) => {
						if (typeof provider === "string") {
							original(provider, required(config));
						} else {
							original(provider);
						}
						slot.provider = harness._registered.at(-1)?.provider;
					};
				};
				const survivor = createPiHarness();
				const survivorSeen: CursorServedCatalog[] = [];
				wireRegistration(survivor, sharedSlot);
				onTestFinished(async () => {
					await survivor.runSessionShutdown({ reason: "quit" });
				});
				(await load()).registerCursorProviderBinding(survivor)(
					[makeDef("a-model")],
					(provenance) => {
						survivorSeen.push(provenance);
					},
					[makeMeta("a-model")],
				);
				const survivorProvider = required(sharedSlot.provider);
				await survivor.invokeEventWithContext(
					"session_start",
					{ type: "session_start", reason: "startup" },
					createExtensionTestContext({ modelRegistry: await makeRegistry(sharedSlot) }),
				);

				const independent = createPiHarness();
				wireRegistration(independent, independentSlot);
				onTestFinished(async () => {
					await independent.runSessionShutdown({ reason: "quit" });
				});
				(await load()).registerCursorProviderBinding(independent)([makeDef("independent-model")], () => {});
				const independentRegistrations = independent._registered.length;
				await independent.invokeEventWithContext(
					"session_start",
					{ type: "session_start", reason: "startup" },
					createExtensionTestContext({ modelRegistry: await makeRegistry(independentSlot) }),
				);

				const closing = createPiHarness();
				wireRegistration(closing, sharedSlot);
				(await load()).registerCursorProviderBinding(closing)([makeDef("b-initial")], () => {});
				await closing.invokeEventWithContext(
					"session_start",
					{ type: "session_start", reason: "startup" },
					createExtensionTestContext({ modelRegistry: await makeRegistry(sharedSlot) }),
				);
				expect(sharedSlot.provider).not.toBe(survivorProvider);
				await refreshProvider(required(sharedSlot.provider), {
					allowNetwork: true,
					force: true,
					signal: new AbortController().signal,
					publish: async (publication: { update?: () => void }) => {
						publication.update?.();
						return true;
					},
				});
				expect(
					required(sharedSlot.provider)
						.getModels()
						.map((m) => m.id),
				).toContain("b-model");

				// Immediately after B shuts down (before any new refresh), A takes over
				// with B's last published models and alias filter intact.
				await closing.runSessionShutdown({ reason: "quit" });
				expect(sharedSlot.provider).toBe(survivorProvider);
				expect(independent._registered).toHaveLength(independentRegistrations);
				const handedOffProvider = required(sharedSlot.provider);
				const handedOffRows = handedOffProvider.getModels();
				if (!handedOffProvider.filterModels) {
					throw new Error("Missing provider filterModels");
				}
				expect(handedOffRows.map((m) => m.id)).toContain("b-model");
				expect(handedOffRows.map((m) => m.id)).toContain("b-alias");
				expect(handedOffRows.map((m) => m.id)).not.toContain("a-model");
				expect(handedOffProvider.filterModels(handedOffRows, undefined).map((m) => m.id)).toContain("b-model");
				expect(handedOffProvider.filterModels(handedOffRows, undefined).map((m) => m.id)).not.toContain("b-alias");

				nextDefs = [makeDef("after-handoff")];
				nextMeta = [makeMeta("after-handoff")];
				next = { source: "cache", keyFingerprint: liveCatalog.keyFingerprint };
				await refreshProvider(required(sharedSlot.provider), {
					allowNetwork: true,
					force: true,
					signal: new AbortController().signal,
					publish: async (publication: { update?: () => void }) => {
						publication.update?.();
						return true;
					},
				});
				expect(
					required(sharedSlot.provider)
						.getModels()
						.map((m) => m.id),
				).toContain("after-handoff");
				expect(survivorSeen.at(-1)).toEqual(next);
			} finally {
				vi.doUnmock("../src/model-discovery.js");
				vi.resetModules();
			}
		});

		it.each(["live", "cache"] as const)(
			"keeps a published %s catalog when an unstarted provider is refreshed offline without a key",
			async (source) => {
				const previousKey = process.env["CURSOR_API_KEY"];
				delete process.env["CURSOR_API_KEY"];
				const { keyFingerprint } = liveCatalog;
				const discover = vi.fn<typeof Discovery.discoverModels>(async (options = {}) => {
					await options.publish?.(
						[],
						options.allowNetwork === false
							? { source: "bundled", issue: { reason: "missing-api-key", message: "no key" } }
							: { source, keyFingerprint },
						() => {},
					);
					return [];
				});
				vi.doMock("../src/model-discovery.js", async () => {
					const actual = await vi.importActual<typeof Discovery>("../src/model-discovery.js");
					return { ...actual, discoverModels: discover };
				});
				try {
					vi.resetModules();
					const { registerCursorProviderBinding: register } = await import("../src/cursor-provider-binding.js");
					const bootstrap = createPiHarness();
					const seen: CursorServedCatalog[] = [];
					register(bootstrap)([], (provenance) => {
						seen.push(provenance);
					});
					const provider = required(bootstrap._registered[0]?.provider);
					const publish = async (publication: { update?: () => void }) => {
						publication.update?.();
						return true;
					};
					// A forced refresh fetches live; an ordinary one can serve the fresh matching cache.
					await refreshProvider(provider, {
						allowNetwork: true,
						force: source === "live",
						signal: new AbortController().signal,
						credential: { type: "api_key", key: "live-key" },
						publish,
					});
					await refreshProvider(provider, { allowNetwork: false, signal: new AbortController().signal, publish });
					expect(discover).toHaveBeenCalledTimes(1);
					// The kept catalog is republished, not fetched again.
					expect(seen).toEqual([
						{ source, keyFingerprint },
						{ source: "cache", keyFingerprint },
					]);
					vi.stubEnv("PI_CURSOR_TEAM_ID", "42");
					await refreshProvider(provider, { allowNetwork: false, signal: new AbortController().signal, publish });
					expect(discover).toHaveBeenCalledTimes(2);
					expect(discover.mock.calls.at(-1)?.[0]).toHaveProperty("teamId", 42);
					expect(seen.at(-1)?.source).toBe("bundled");
				} finally {
					vi.unstubAllEnvs();
					if (previousKey === undefined) {
						delete process.env["CURSOR_API_KEY"];
					} else {
						process.env["CURSOR_API_KEY"] = previousKey;
					}
					vi.doUnmock("../src/model-discovery.js");
					vi.resetModules();
				}
			},
		);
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
