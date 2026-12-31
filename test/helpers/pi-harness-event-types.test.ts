import type { BeforeAgentStartEvent } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { createEventHarness, createDefaultSystemPromptOptions } from "./pi-harness.js";

function userStartEvent() {
	return {
		type: "before_agent_start",
		messageType: "user",
		prompt: "hello",
		systemPrompt: "base",
		systemPromptOptions: createDefaultSystemPromptOptions("/repo"),
	} satisfies BeforeAgentStartEvent & { messageType: "user" };
}

describe("pi-harness before_agent_start results", () => {
	it("passes prompt edits to later handlers through both the event and context", async () => {
		const pi = createEventHarness();
		pi.on("before_agent_start", (event, ctx) => {
			expect(ctx.getSystemPrompt()).toBe("base");
			return { systemPrompt: `${event.systemPrompt}-first` };
		});
		pi.on("before_agent_start", (event, ctx) => {
			expect(event.systemPrompt).toBe("base-first");
			expect(ctx.getSystemPrompt()).toBe("base-first");
			return { systemPrompt: `${event.systemPrompt}-second` };
		});

		expect(await pi.invokeEvent("before_agent_start", userStartEvent())).toEqual({
			systemPrompt: "base-first-second",
		});
	});

	it("collects messages from multiple handlers in order", async () => {
		const pi = createEventHarness();
		const firstMessage = {
			customType: "notice",
			content: "first",
			display: false,
		};
		const secondMessage = {
			customType: "notice",
			content: [{ type: "text" as const, text: "second" }],
			display: false,
		};
		pi.on("before_agent_start", () => ({ message: firstMessage }));
		pi.on("before_agent_start", () => ({ message: secondMessage }));

		expect(await pi.invokeEvent("before_agent_start", userStartEvent())).toEqual({
			messages: [firstMessage, secondMessage],
		});
	});
});

describe("pi-harness tool_call results", () => {
	it("short-circuits later handlers when a handler returns block", async () => {
		const pi = createEventHarness();
		const secondHandler = vi.fn<() => undefined>();
		pi.on("tool_call", () => ({ block: true, reason: "blocked" }));
		pi.on("tool_call", secondHandler);

		const result = await pi.runToolCall({
			type: "tool_call",
			toolCallId: "call-1",
			toolName: "bash",
			input: { command: "echo hi" },
		});

		expect(result).toEqual({ block: true, reason: "blocked" });
		expect(secondHandler).not.toHaveBeenCalled();
	});
});
