import { assert, describe, expect, it } from "vitest";
import { resolveCursorRunOutcome } from "../src/cursor-provider-run-outcome.js";

describe("cursor-provider-run-outcome", () => {
	it.each([
		["cloud", "Cloud API authentication"],
		["local", "Cursor SDK API key may be invalid or unauthorized"],
	] as const)("provides %s authentication guidance for a failed SDK run", (runtimeTarget, guidance) => {
		const outcome = resolveCursorRunOutcome({
			waitResult: { id: "run-1", status: "error", result: "Invalid API key" },
			textDeltas: [],
			emittedText: "",
			runtimeTarget,
		});
		assert(outcome.kind === "error");
		expect(outcome.errorMessage).toContain(guidance);
	});
});
