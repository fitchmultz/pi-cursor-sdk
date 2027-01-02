import { describe, expect, it, onTestFinished, vi } from "vitest";
import { SessionManager, convertToLlm } from "@earendil-works/pi-coding-agent";
import { normalizeContext, type Context, type UserMessage } from "@earendil-works/pi-ai";
import type * as PiAi from "@earendil-works/pi-ai";
import { required } from "./helpers/required.js";
import { makeAssistantMessage, makeModel } from "./helpers/pi-harness.js";
import { captureCursorRequestProjection, resolveCursorRequestProvenance } from "../src/cursor-request-provenance.js";

function fixture() {
	const manager = SessionManager.inMemory("/tmp/provenance-owner");
	manager.appendMessage({ role: "user", content: "Hello", timestamp: 1 });
	const measured = makeAssistantMessage();
	measured.usage.totalTokens = 100000;
	measured.timestamp = Date.now() + 86400000;
	const measuredId = manager.appendMessage(measured);
	const context = (): Context =>
		normalizeContext({ messages: structuredClone(convertToLlm(manager.buildSessionProjection().messages)) });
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
		reordered.messages = reordered.messages.map(({ timestamp, ...message }) => ({ timestamp, ...message }));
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
	});

	it.each(["error", "aborted", "zero", "infinite"])("rejects an unusable canonical measurement: %s", (kind) => {
		const { manager, measured, context } = fixture();
		manager.appendContextEdit(required(manager.getLeafId()), null);
		const ordinary = kind === "zero" ? 0 : 100000;
		const invalid: typeof measured = {
			...measured,
			usage: { ...measured.usage, totalTokens: kind === "infinite" ? Infinity : ordinary },
			stopReason: kind === "error" || kind === "aborted" ? kind : "stop",
		};
		manager.appendMessage(invalid);
		expect(
			resolveCursorRequestProvenance(captureCursorRequestProjection(manager), makeModel(), context(), "normal")
				.occupancyFloor,
		).toBeUndefined();
	});

	it("preserves provenance when normalizeContext strips and projects user origin metadata", async () => {
		const withOrigin = (
			message: UserMessage,
			origin: { readonly kind: string; readonly name?: string },
		): UserMessage => {
			const tagged: UserMessage = { ...message };
			Reflect.set(tagged, "origin", origin);
			return tagged;
		};
		const manager = SessionManager.inMemory("/tmp/provenance-origin");
		manager.appendMessage(withOrigin({ role: "user", content: "Hello", timestamp: 1 }, { kind: "human" }));
		const measured = makeAssistantMessage("Hi", 2);
		measured.usage.totalTokens = 100000;
		manager.appendMessage(measured);
		manager.appendMessage(
			withOrigin({ role: "user", content: "Follow-up", timestamp: 3 }, { kind: "agent", name: "reviewer" }),
		);
		const raw: Context = { messages: structuredClone(convertToLlm(manager.buildSessionProjection().messages)) };
		const projected: Context = {
			messages: [
				{ role: "user", content: "Hello", timestamp: 1 },
				structuredClone(measured),
				{ role: "user", content: "[agent:reviewer] Follow-up [/agent]", timestamp: 3 },
			],
		};
		const actualPiAi = await vi.importActual<typeof PiAi>("@earendil-works/pi-ai");
		const hostProjectsOrigins = typeof Reflect.get(actualPiAi, "projectUserMessage") === "function";
		let normalizedInput: Context["messages"] | undefined = hostProjectsOrigins ? raw.messages : undefined;
		if (!hostProjectsOrigins) {
			vi.doMock("@earendil-works/pi-ai", () => ({
				...actualPiAi,
				normalizeContext: (ctx: Context) => {
					normalizedInput = ctx.messages;
					return structuredClone(projected);
				},
			}));
			onTestFinished(() => {
				vi.doUnmock("@earendil-works/pi-ai");
				vi.resetModules();
			});
			vi.resetModules();
		}
		const provenance = hostProjectsOrigins
			? { captureCursorRequestProjection, resolveCursorRequestProvenance }
			: await import("../src/cursor-request-provenance.js");

		const snapshot = provenance.captureCursorRequestProjection(manager);
		expect(normalizedInput).toEqual(raw.messages);
		const model = makeModel();

		expect(provenance.resolveCursorRequestProvenance(snapshot, model, projected, "normal")).toMatchObject({
			purpose: "normal",
			occupancyFloor: 100000,
			nativeSourceRoles: ["user", "assistant", "user"],
		});
		const rawResolved = provenance.resolveCursorRequestProvenance(snapshot, model, raw, "normal");
		expect(rawResolved.purpose).toBe("normal");
		expect(rawResolved.occupancyFloor).toBeUndefined();
		expect(rawResolved.nativeSourceRoles).toBeUndefined();

		const changedContent = structuredClone(projected);
		const last = required(changedContent.messages.at(-1));
		if (last.role === "user") {
			last.content = "[agent:reviewer] Tampered [/agent]";
		}
		const changedOrder: Context = { messages: [...projected.messages].reverse() };
		for (const mutated of [changedContent, changedOrder]) {
			const resolved = provenance.resolveCursorRequestProvenance(snapshot, model, mutated, "normal");
			expect(resolved.occupancyFloor).toBeUndefined();
			expect(resolved.nativeSourceRoles).toBeUndefined();
		}
	});
});
