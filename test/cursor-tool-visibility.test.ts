import { expect, it } from "vitest";
import { classifyCursorToolVisibility } from "../src/cursor-tool-visibility.js";

it.each(["read", "grep", "glob", "ls"])("does not show a pending lifecycle label for quick %s calls", (name) => {
	expect(classifyCursorToolVisibility({ name })).toMatchObject({
		fastLocalDiscovery: true,
		lifecycleEligible: false,
	});
});

it.each(["shell", "task", "mcp", "generateImage"])("keeps %s eligible for lifecycle progress", (name) => {
	expect(classifyCursorToolVisibility({ name })).toMatchObject({
		fastLocalDiscovery: false,
		lifecycleEligible: true,
	});
});
