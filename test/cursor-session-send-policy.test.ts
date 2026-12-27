import { describe, it, expect } from "vitest";
import type { Context } from "@earendil-works/pi-ai";
import { computeCursorContextFingerprint } from "../src/context.js";
import type { SessionCursorAgentSendState } from "../src/cursor-session-agent.js";
import {
	buildCursorSessionSendPrompt,
	MAX_COMPLETED_INCREMENTAL_SENDS_BEFORE_REBOOTSTRAP,
	planCursorSessionSend,
	type CursorSessionSendPlan,
} from "../src/cursor-session-send-policy.js";
import { getCursorToolTailGuardText } from "../src/context.js";

describe("cursor-session-send-policy", () => {
	const priorContext: Context = {
		messages: [{ role: "user", content: "Hello", timestamp: 1 }],
	};
	const followUpContext: Context = {
		messages: [...priorContext.messages, { role: "user", content: "Follow up", timestamp: 2 }],
	};
	const fingerprint = computeCursorContextFingerprint(priorContext);

	it.each<{ name: string; state: SessionCursorAgentSendState; context: Context; expected: CursorSessionSendPlan }>([
		{
			name: "plans initial bootstrap without resetting the agent",
			state: { bootstrapped: false },
			context: priorContext,
			expected: { mode: "bootstrap", resetAgent: false, reason: "initial" },
		},
		{
			name: "plans incremental sends below the rebootstrap threshold",
			state: {
				bootstrapped: true,
				contextFingerprint: fingerprint,
				incrementalSendCount: MAX_COMPLETED_INCREMENTAL_SENDS_BEFORE_REBOOTSTRAP - 1,
			},
			context: followUpContext,
			expected: { mode: "incremental", resetAgent: false, reason: "incremental" },
		},
		{
			name: "plans agent reset and bootstrap at the incremental threshold",
			state: {
				bootstrapped: true,
				contextFingerprint: fingerprint,
				incrementalSendCount: MAX_COMPLETED_INCREMENTAL_SENDS_BEFORE_REBOOTSTRAP,
			},
			context: followUpContext,
			expected: { mode: "bootstrap", resetAgent: true, reason: "incremental_threshold" },
		},
		{
			name: "plans context-divergence bootstrap with agent reset",
			state: { bootstrapped: true, contextFingerprint: fingerprint, incrementalSendCount: 2 },
			context: { messages: [{ role: "user", content: "Hello edited", timestamp: 1 }] } satisfies Context,
			expected: { mode: "bootstrap", resetAgent: true, reason: "context_divergence" },
		},
	])("$name", ({ state, context, expected }) => {
		expect(planCursorSessionSend(state, context)).toEqual(expected);
	});

	it("builds bootstrap and incremental prompts from the send plan", () => {
		const context: Context = {
			systemPrompt: "Be helpful.",
			messages: [{ role: "user", content: "Follow up", timestamp: 3 }],
		};
		const bootstrapPrompt = buildCursorSessionSendPrompt(
			context,
			{},
			{
				mode: "bootstrap",
				resetAgent: false,
				reason: "initial",
			},
		);
		const incrementalPrompt = buildCursorSessionSendPrompt(
			context,
			{},
			{
				mode: "incremental",
				resetAgent: false,
				reason: "incremental",
			},
		);

		expect(bootstrapPrompt.text).toContain("Cursor SDK tool boundary:");
		expect(bootstrapPrompt.text.endsWith(getCursorToolTailGuardText())).toBe(true);
		expect(incrementalPrompt.text).not.toContain("Cursor SDK tool boundary:");
		expect(incrementalPrompt.text.endsWith(getCursorToolTailGuardText())).toBe(true);
	});

	it("reserves image tokens before budgeting background follow-up prompts", () => {
		const context: Context = {
			messages: [
				{ role: "user", content: "Old history: " + "a".repeat(600), timestamp: 1 },
				{
					role: "assistant",
					content: [{ type: "text", text: "Old answer." }],
					api: "cursor-sdk",
					provider: "cursor",
					model: "auto",
					usage: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 0,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "stop",
					timestamp: 2,
				},
				{ role: "user", content: "Middle history: " + "b".repeat(600), timestamp: 3 },
				{
					role: "assistant",
					content: [{ type: "text", text: "Middle answer." }],
					api: "cursor-sdk",
					provider: "cursor",
					model: "auto",
					usage: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 0,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "stop",
					timestamp: 4,
				},
			],
		};
		const imageFollowUp = {
			messages: [
				{
					role: "user" as const,
					content: [
						{ type: "text" as const, text: "Notice with image" },
						{ type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" },
					],
					timestamp: 5,
				},
			],
			persistedIndexes: new Set<number>(),
			seen: new Set<string>(),
		};
		const textOnlyFollowUp = {
			messages: [{ role: "user" as const, content: "Notice with image\n[attached image]", timestamp: 5 }],
			persistedIndexes: new Set<number>(),
			seen: new Set<string>(),
		};
		const options = { maxInputTokens: 700, imageTokenEstimate: 400 };
		const withImage = buildCursorSessionSendPrompt(
			context,
			options,
			{
				mode: "bootstrap",
				resetAgent: false,
				reason: "initial",
			},
			imageFollowUp,
		);
		const withoutImage = buildCursorSessionSendPrompt(
			context,
			options,
			{
				mode: "bootstrap",
				resetAgent: false,
				reason: "initial",
			},
			textOnlyFollowUp,
		);

		expect(withImage.images).toEqual([{ data: "iVBORw0KGgo=", mimeType: "image/png" }]);
		expect(withImage.text.length).toBeLessThan(withoutImage.text.length);
		expect(withImage.text).toContain("Notice with image");
		expect(withImage.text).not.toContain("Old history:");
		expect(withoutImage.text).toContain("Old history:");
	});
});
