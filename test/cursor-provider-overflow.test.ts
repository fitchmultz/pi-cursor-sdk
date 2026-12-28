import { describe, expect, it } from "vitest";
import { isContextOverflow, type AssistantMessage } from "@earendil-works/pi-ai";
import type { MessageEndEvent, MessageEndEventResult } from "@earendil-works/pi-coding-agent";
import { registerCursorOverflowNormalization } from "../src/cursor-provider-overflow.js";
import { createExtensionTestContext, makeAssistantMessage, makeModel } from "./helpers/pi-harness.js";

function assistantError(errorMessage?: string): AssistantMessage {
	return {
		...makeAssistantMessage(""),
		provider: "cursor",
		stopReason: "error",
		...(errorMessage !== undefined && { errorMessage }),
	};
}

function isAssistantMessage(value: unknown): value is AssistantMessage {
	return (
		typeof value === "object" &&
		value !== null &&
		"role" in value &&
		value.role === "assistant" &&
		"stopReason" in value &&
		"content" in value &&
		"usage" in value
	);
}

function isMessageEndEventResult(value: unknown): value is MessageEndEventResult {
	return typeof value === "object" && value !== null && "message" in value && isAssistantMessage(value.message);
}

function boundary() {
	let handler: object | undefined;
	registerCursorOverflowNormalization({
		on: (event: string, callback: object) => {
			if (event === "message_end") {
				handler = callback;
			}
			return () => {};
		},
	});
	if (typeof handler !== "function") {
		throw new Error("Expected message_end handler to be registered");
	}
	const registeredHandler = handler;
	return async (
		message: MessageEndEvent["message"],
		model = makeModel(),
	): Promise<MessageEndEventResult | undefined> => {
		const raw: unknown = await Promise.resolve(
			Reflect.apply(registeredHandler, undefined, [
				{ type: "message_end", message },
				createExtensionTestContext({ model }),
			]),
		);
		if (raw === undefined) {
			return undefined;
		}
		if (!isMessageEndEventResult(raw)) {
			throw new Error("Expected message_end result object");
		}
		return raw;
	};
}

describe("registered Cursor overflow recovery", () => {
	it("rewrites Cursor overflow errors for Pi recovery and is idempotent", async () => {
		const deliver = boundary();
		for (const detail of [
			"Your input exceeds the context window of this model",
			"prompt is too long: 300000 tokens > 200000 maximum",
			"Input length exceeds the maximum context length",
			"prompt is too long for the model context window",
		]) {
			const original = assistantError(detail);
			const replacement = (await deliver(original))?.message;
			if (!replacement || replacement.role !== "assistant") {
				throw new Error("Expected rewritten assistant message");
			}
			expect(replacement).toEqual({ ...original, errorMessage: `context_length_exceeded: ${detail}` });
			expect(original.errorMessage).toBe(detail);
			expect(isContextOverflow(replacement)).toBe(true);
			expect(await deliver(replacement)).toBeUndefined();
		}
	});

	it("leaves throttling, auth, network and empty errors unchanged", async () => {
		const deliver = boundary();
		for (const detail of [
			"Too many requests, retry after 30s",
			"rate limited by upstream",
			"throttlingException: slow down",
			"Too many requests, retry after 10s",
			"rate limited: context window exceeded",
			"Cursor SDK request failed because the API key may be invalid",
			"Network error: Cursor SDK request failed",
			"Cursor SDK run failed.",
			undefined,
			"   ",
			"context_length_exceeded: prompt is too long",
		]) {
			expect(await deliver(assistantError(detail))).toBeUndefined();
		}
	});

	it("scopes replacement to Cursor assistant errors, including the current-model fallback", async () => {
		const deliver = boundary();
		const message = assistantError("exceeds the context window");
		const otherModel = { ...makeModel(), provider: "anthropic" };
		expect(await deliver({ ...message, provider: "anthropic" }, otherModel)).toBeUndefined();
		expect(await deliver({ ...message, stopReason: "stop" })).toBeUndefined();
		expect(await deliver({ role: "user", content: "exceeds the context window", timestamp: 1 })).toBeUndefined();
		expect((await deliver({ ...message, provider: "anthropic" }))?.message).toMatchObject({
			errorMessage: "context_length_exceeded: exceeds the context window",
		});
	});
});
