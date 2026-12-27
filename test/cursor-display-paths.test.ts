import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { formatCursorCompactToolPath } from "../src/cursor-compact-tool-summary.js";
import { formatDisplayPath } from "../src/cursor-transcript-utils.js";

const cwd = resolve("/workspace/project");
const fileName = "a\\b.ts";
const displayedName = process.platform === "win32" ? "a/b.ts" : fileName;

describe("Cursor display paths", () => {
	it.each([fileName, `${cwd}/${fileName}`])("uses the host's path separators in %s", (path) => {
		expect(formatDisplayPath(path, cwd)).toBe(displayedName);
		expect(formatCursorCompactToolPath(path, { cwd })).toBe(displayedName);
	});

	it("uses the host's separators in absolute transcript paths outside cwd", () => {
		const path = `/outside/${fileName}`;
		expect(formatDisplayPath(path, cwd)).toBe(`/outside/${displayedName}`);
	});

	it.runIf(process.platform === "win32").each(["C:\\work\\repo", "\\\\server\\share\\repo"])(
		"makes Windows paths under %s relative without accepting sibling paths",
		(windowsCwd) => {
			expect(formatCursorCompactToolPath(`${windowsCwd}\\a\\b.ts`, { cwd: windowsCwd })).toBe("a/b.ts");
			expect(formatCursorCompactToolPath(`${windowsCwd}-other\\a.ts`, { cwd: windowsCwd })).toBeUndefined();
		},
	);

	it.each([
		"~",
		"~/secret",
		"~\\secret",
		"..",
		"../secret",
		"..\\secret",
		"\\\\server\\share",
		"C:\\foo",
		"/workspace/project-other/secret",
	])("omits %s from compact summaries", (path) => expect(formatCursorCompactToolPath(path, { cwd })).toBeUndefined());
});
