import { describe, expect, it } from "vitest";
import { CURSOR_REPLAY_ACTIVITY_TOOL_NAME } from "../src/cursor-tool-presentation-registry.js";
import { buildCursorPiToolDisplay, formatCursorToolTranscript } from "../src/cursor-tool-transcript.js";

const search = {
	sourceToolName: "webSearch",
	title: "Cursor web search",
	label: "web search",
	summary: "Pi documentation",
	displayArgs: { query: "Pi documentation" },
};
const fetch = {
	sourceToolName: "webFetch",
	title: "Cursor web fetch",
	label: "web fetch",
	summary: "https://example.com/docs",
	displayArgs: { url: "https://example.com/docs" },
};

describe("cursor web tool activity", () => {
	it.each([
		...(
			[
				["WebSearch", search],
				["web-search", search],
				["web_search", search],
				["websearch", search],
				["WebFetch", fetch],
				["web-fetch", fetch],
				["web_fetch", fetch],
				["webfetch", fetch],
			] as const
		).map(([name, display]) => ({ name, args: display.displayArgs, display })),
		{ name: "mcp", args: { toolName: "WebSearch", args: { search_term: search.summary } }, display: search },
		{ name: "mcp", args: { tool_name: "web_search", args: search.displayArgs }, display: search },
		{ name: "mcp", args: { tool_name: "web_fetch", args: fetch.displayArgs }, display: fetch },
	])("renders $name web activity with $args", ({ name, args, display }) => {
		const { sourceToolName, title, label, summary, displayArgs } = display;
		const toolCall = {
			name,
			args,
			result: { status: "success", value: { content: [{ text: { text: "Example result" } }] } },
		};
		expect(buildCursorPiToolDisplay(toolCall)).toMatchObject({
			toolName: CURSOR_REPLAY_ACTIVITY_TOOL_NAME,
			args: { ...displayArgs, activityTitle: title, activitySummary: summary },
			result: { details: { variant: "activity", sourceToolName, title, summary } },
			isError: false,
		});
		expect(formatCursorToolTranscript(toolCall)).toBe(`${label} ${summary}\n\nExample result\n`);
	});
});
