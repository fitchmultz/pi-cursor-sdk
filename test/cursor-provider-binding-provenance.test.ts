import { describe, expect, it } from "vitest";
import { SessionManager, convertToLlm } from "@earendil-works/pi-coding-agent";
import type { Context } from "@earendil-works/pi-ai";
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
	const context = (): Context => ({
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
