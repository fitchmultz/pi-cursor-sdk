import { afterEach, describe, it, expect, vi } from "vitest";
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

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it.each<{ name: string; state: SessionCursorAgentSendState; context: Context; expected: CursorSessionSendPlan }>([
		{
			name: "plans initial bootstrap without resetting the agent",
			state: { bootstrapped: false },
			context: priorContext,
			expected: { mode: "bootstrap", resetAgent: false, reason: "initial" },
		},
		{
			name: "plans incremental sends by default even at or above the legacy 20-send count",
			state: { bootstrapped: true, contextFingerprint: fingerprint, incrementalSendCount: MAX_COMPLETED_INCREMENTAL_SENDS_BEFORE_REBOOTSTRAP },
			context: followUpContext,
			expected: { mode: "incremental", resetAgent: false, reason: "incremental" },
		},
		{
			name: "plans incremental sends by default at high send counts",
			state: { bootstrapped: true, contextFingerprint: fingerprint, incrementalSendCount: 100 },
			context: followUpContext,
			expected: { mode: "incremental", resetAgent: false, reason: "incremental" },
		},
		{
			name: "plans context-divergence bootstrap with agent reset",
			state: { bootstrapped: true, contextFingerprint: fingerprint, incrementalSendCount: 2 },
			context: { messages: [{ role: "user", content: "Hello edited", timestamp: 1 }] } satisfies Context,
			expected: { mode: "bootstrap", resetAgent: true, reason: "context_divergence" },
		},
	])("$name", ({ state, context, expected }) => {
		vi.stubEnv("PI_CURSOR_SDK_MAX_INCREMENTAL_SENDS", undefined);
		expect(planCursorSessionSend(state, context)).toEqual(expected);
	});

	it("enforces PI_CURSOR_SDK_MAX_INCREMENTAL_SENDS when configured as a positive integer", () => {
		vi.stubEnv("PI_CURSOR_SDK_MAX_INCREMENTAL_SENDS", "5");
		expect(
			planCursorSessionSend(
				{ bootstrapped: true, contextFingerprint: fingerprint, incrementalSendCount: 4 },
				followUpContext,
			),
		).toEqual({ mode: "incremental", resetAgent: false, reason: "incremental" });
		expect(
			planCursorSessionSend(
				{ bootstrapped: true, contextFingerprint: fingerprint, incrementalSendCount: 5 },
				followUpContext,
			),
		).toEqual({ mode: "bootstrap", resetAgent: true, reason: "incremental_threshold" });
	});

	it.each(["", "0", "-5", "1.5", "abc"])("ignores invalid PI_CURSOR_SDK_MAX_INCREMENTAL_SENDS value %j", (raw) => {
		vi.stubEnv("PI_CURSOR_SDK_MAX_INCREMENTAL_SENDS", raw);
		expect(
			planCursorSessionSend(
				{ bootstrapped: true, contextFingerprint: fingerprint, incrementalSendCount: 50 },
				followUpContext,
			),
		).toEqual({ mode: "incremental", resetAgent: false, reason: "incremental" });
	});

	it("builds bootstrap and incremental prompts from the send plan", () => {
		const context: Context = {
			systemPrompt: "Be helpful.",
			messages: [{ role: "user", content: "Follow up", timestamp: 3 }],
		};
		const bootstrapPrompt = buildCursorSessionSendPrompt(context, {}, {
			mode: "bootstrap",
			resetAgent: false,
			reason: "initial",
		});
		const incrementalPrompt = buildCursorSessionSendPrompt(context, {}, {
			mode: "incremental",
			resetAgent: false,
			reason: "incremental",
		});

		expect(bootstrapPrompt.text).toContain("Cursor SDK tool boundary:");
		expect(bootstrapPrompt.text.endsWith(getCursorToolTailGuardText())).toBe(true);
		expect(incrementalPrompt.text).not.toContain("Cursor SDK tool boundary:");
		expect(incrementalPrompt.text.endsWith(getCursorToolTailGuardText())).toBe(true);
	});
});
