import { describe, expect, it } from "vitest";
import { formatCursorCompactToolPath } from "../src/cursor-compact-tool-summary.js";
import { formatDisplayPath } from "../src/cursor-transcript-utils.js";

const cwd = "/workspace/project";
const fileName = "a\\b.ts";

describe("Cursor display paths", () => {
	it.each([fileName, `${cwd}/${fileName}`])("preserves backslashes in %s", (path) => {
		expect(formatDisplayPath(path, cwd)).toBe(fileName);
		expect(formatCursorCompactToolPath(path, { cwd })).toBe(fileName);
	});

	it("preserves backslashes in absolute transcript paths outside cwd", () => {
		const path = `/outside/${fileName}`;
		expect(formatDisplayPath(path, cwd)).toBe(path);
	});

	it.each(["~", "~/secret", "~\\secret", "..", "../secret", "..\\secret", "\\\\server\\share", "C:\\foo", "/workspace/project-other/secret"])(
		"omits %s from compact summaries",
		(path) => expect(formatCursorCompactToolPath(path, { cwd })).toBeUndefined(),
	);
});
