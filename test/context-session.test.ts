import { describe, it, expect } from "vitest";
import type { Context } from "@earendil-works/pi-ai";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
	buildCursorPrompt,
	buildCursorIncrementalPrompt,
	computeCursorContextFingerprint,
	getCursorToolTailGuardText,
} from "../src/context.js";
import { buildCursorSessionSendPrompt, planCursorSessionSend } from "../src/cursor-session-send-policy.js";
import { makeAssistantMessage } from "./helpers/context-fixtures.js";

describe("Cursor session prompt assembly", () => {
	it("sends an incremental prompt after a bootstrapped session agent send", () => {
		const priorContext: Context = {
			systemPrompt: "Be helpful.",
			messages: [{ role: "user", content: "Hello", timestamp: 1 }, makeAssistantMessage("Hi", 2)],
		};
		const context: Context = {
			systemPrompt: "Be helpful.",
			messages: [...priorContext.messages, { role: "user", content: "Follow up", timestamp: 3 }],
		};
		const sendState = {
			bootstrapped: true,
			contextFingerprint: computeCursorContextFingerprint(priorContext),
			incrementalSendCount: 1,
		};
		const plan = planCursorSessionSend(sendState, context);
		const prompt = buildCursorSessionSendPrompt(context, {}, plan);

		expect(plan.mode).toBe("incremental");
		expect(prompt.text).toContain("Continue the conversation using Cursor SDK capabilities only");
		expect(prompt.text).toContain("User: Follow up");
		expect(prompt.text).not.toContain("Cursor SDK tool boundary:");
		expect(prompt.text).not.toContain("System instructions from pi:");
		expect(prompt.text).not.toContain("Be helpful.");
		expect(prompt.text).not.toContain("User: Hello");
	});

	it("rebootstraps after branch shrink", () => {
		const context: Context = {
			messages: [{ role: "user", content: "Hello", timestamp: 1 }],
		};
		const sendState = {
			bootstrapped: true,
			contextFingerprint: computeCursorContextFingerprint({
				messages: [{ role: "user", content: "Hello", timestamp: 1 }, makeAssistantMessage("Hi", 2)],
			}),
			incrementalSendCount: 0,
		};

		expect(planCursorSessionSend(sendState, context).mode).toBe("bootstrap");
	});

	it("rebootstraps with current system instructions when the system context diverges", () => {
		const priorContext: Context = {
			systemPrompt: "Previous invariant instruction.",
			messages: [{ role: "user", content: "Hello", timestamp: 1 }],
		};
		const context: Context = {
			systemPrompt: "Current invariant instruction.",
			messages: priorContext.messages,
		};
		const sendState = {
			bootstrapped: true,
			contextFingerprint: computeCursorContextFingerprint(priorContext),
			incrementalSendCount: 0,
		};
		const plan = planCursorSessionSend(sendState, context);
		const prompt = buildCursorSessionSendPrompt(context, {}, plan);

		expect(plan).toMatchObject({ mode: "bootstrap", reason: "context_divergence" });
		expect(prompt.text).toContain("System instructions from pi:\nCurrent invariant instruction.");
		expect(prompt.text).not.toContain("Previous invariant instruction.");
	});

	it("preserves the latest user request and tail guard in incremental prompts under budget pressure", () => {
		const incremental = buildCursorIncrementalPrompt(
			{
				systemPrompt: "Long pi system prompt. ".repeat(20),
				messages: [{ role: "user", content: "Keep this exact follow-up request", timestamp: 3 }],
			},
			{ maxInputTokens: 80, charsPerToken: 1 },
		);

		expect(incremental.text).not.toContain("Long pi system prompt.");
		expect(incremental.text).toContain("User: Keep this exact follow-up request");
		expect(incremental.text.endsWith(getCursorToolTailGuardText())).toBe(true);
	});

	it("includes branch summaries from /tree navigation in bootstrap prompts", () => {
		const context = {
			messages: [
				{ role: "user", content: "Hello", timestamp: 1 },
				{
					role: "branchSummary",
					summary: "We explored approach A and decided against it.",
					fromId: "entry-a",
					timestamp: 2,
				},
				{ role: "user", content: "Continue on approach B", timestamp: 3 },
			] satisfies AgentMessage[],
		};

		const prompt = buildCursorPrompt(context);

		expect(prompt.text).toContain("summary of a branch that this conversation came back from");
		expect(prompt.text).toContain("We explored approach A and decided against it.");
		expect(prompt.text).toContain("User: Continue on approach B");

		const treeContext = { messages: context.messages.slice(0, -1) };
		const sendState = {
			bootstrapped: true,
			contextFingerprint: computeCursorContextFingerprint({ messages: context.messages.slice(0, 1) }),
			incrementalSendCount: 0,
		};
		expect(planCursorSessionSend(sendState, treeContext).mode).toBe("bootstrap");
	});

	it("includes compaction summaries in bootstrap prompts", () => {
		const context = {
			messages: [
				{
					role: "compactionSummary",
					summary: "Earlier work covered auth setup.",
					tokensBefore: 12000,
					timestamp: 1,
				},
				{ role: "user", content: "Continue", timestamp: 2 },
			] satisfies AgentMessage[],
		};

		const prompt = buildCursorPrompt(context);

		expect(prompt.text).toContain("conversation history before this point was compacted");
		expect(prompt.text).toContain("Earlier work covered auth setup.");
	});

	it("keeps context fingerprints invariant when a custom message precedes the system entry on rebuild", () => {
		const systemEntry = {
			role: "system",
			content: "",
			sections: { preamble: "Be helpful.", reply_style: "Label every reply." },
			timestamp: 1,
		} satisfies Context["messages"][number];
		const adhdRules = {
			role: "custom",
			customType: "i-have-adhd-rules",
			content: "ADHD MODE ACTIVE.",
			display: false,
			timestamp: 1,
		} satisfies AgentMessage;
		const firstUser: Context["messages"][number] = { role: "user", content: "Start task", timestamp: 2 };
		const firstAssistant = makeAssistantMessage("Done.", 3);
		const secondUser: Context["messages"][number] = { role: "user", content: "Continue", timestamp: 4 };

		const turn1LiveContext = { messages: [systemEntry, adhdRules, firstUser, firstAssistant] };
		const turn2RebuiltContext = { messages: [adhdRules, systemEntry, firstUser, firstAssistant, secondUser] };
		const sendState = {
			bootstrapped: true,
			contextFingerprint: computeCursorContextFingerprint(turn1LiveContext),
			incrementalSendCount: 0,
		};

		expect(computeCursorContextFingerprint({ messages: [adhdRules, systemEntry, firstUser, firstAssistant] })).toBe(
			sendState.contextFingerprint,
		);
		expect(planCursorSessionSend(sendState, turn2RebuiltContext).mode).toBe("incremental");
	});
});
