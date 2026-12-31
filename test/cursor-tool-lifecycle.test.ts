import { expect, it } from "vitest";
import { formatCursorToolLifecycleProgressText } from "../src/cursor-tool-lifecycle.js";

it.each([
	[{ name: "mcp", args: { toolName: "external_search" } }, "Cursor MCP: external_search"],
	[
		{ name: "mcp", args: { toolName: "WebSearch", args: { search_term: "pi extension" } } },
		"Cursor web search: pi extension",
	],
	[{ name: "shell", args: { command: "cd /tmp/project && npm test" } }, "Cursor shell: cd /tmp/project && npm test"],
])("formats the pending label for %j", (tool, expected) => {
	expect(formatCursorToolLifecycleProgressText(tool)).toBe(`${expected}\n`);
});

it("bounds a long pending label", () => {
	const input = "search".repeat(100);
	expect(formatCursorToolLifecycleProgressText({ name: "mcp", args: { toolName: input } })).toBe(
		`Cursor MCP: ${input.slice(0, 239)}…\n`,
	);
});

it.each([
	[{ name: "mcp", args: { toolName: "Bearer fake-key" } }, "Cursor MCP: Bearer [redacted]"],
	[
		{ name: "shell", args: { command: "curl -H 'Authorization: Bearer fake-key' https://api.example.test" } },
		"Cursor shell: curl -H 'Authorization: [redacted] [redacted]' https://api.example.test",
	],
])("scrubs credentials from %j", (tool, expected) => {
	expect(formatCursorToolLifecycleProgressText(tool, "fake-key")).toBe(`${expected}\n`);
});

it.each([
	[{ name: "task", args: { description: "Inspect /root/.ssh/id_rsa" } }, "Cursor subagent: task"],
	[{ name: "task", args: { description: "Open file:///Users/test/secret" } }, "Cursor subagent: task"],
	[{ name: "task", args: { description: "--file=/Users/test/secret" } }, "Cursor subagent: task"],
	[{ name: "task", args: { description: "cwd=C:\\Users\\test\\secret" } }, "Cursor subagent: task"],
	[{ name: "task", args: { description: "path=~/secret" } }, "Cursor subagent: task"],
	[{ name: "semSearch", args: { query: "/Volumes/Secrets/file" } }, "Cursor semantic search: semantic search"],
	[{ name: "createPlan", args: { plan: "ssh://host/path\nnext step" } }, "Cursor plan: plan"],
	[
		{ name: "generateImage", args: { prompt: "Use file:///Users/test/secret" } },
		"Cursor image generation: image generation",
	],
	[{ name: "webFetch", args: { url: "https://api.example.test/private" } }, "Cursor web fetch: web fetch"],
])("does not publish private paths or URLs in labels for %j", (tool, expected) => {
	expect(formatCursorToolLifecycleProgressText(tool)).toBe(`${expected}\n`);
});
