import { describe, expect, it } from "vitest";
import { resolveCursorEditDiff } from "../src/cursor-edit-diff.js";

describe("SDK edit diff payloads", () => {
	it.each([
		[{ diffString: "canonical", diff: "legacy", unifiedDiff: "notebook", patch: "patch" }, "canonical"],
		[{ diffString: "", diff: "legacy", unifiedDiff: "notebook", patch: "patch" }, "legacy"],
		[{ diff: ["malformed"], unifiedDiff: "notebook", patch: "patch" }, "notebook"],
		[{ patch: "patch" }, "patch"],
		[{ diffString: "" }, undefined],
		[undefined, undefined],
	] as const)("extracts the highest-priority usable diff from %j", (payload, expected) => {
		expect(resolveCursorEditDiff(payload)).toBe(expected);
	});
});
