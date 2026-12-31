import { beforeEach, expect, it, vi } from "vitest";
import { registerOfflineIndex, useOfflineIndexEntrypoint } from "./helpers/index-entrypoint-fixture.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetCapabilitiesCache, setCapabilities, stripTerminalSequences } from "@earendil-works/pi-tui";
import { recordCursorNativeToolDisplay } from "../src/cursor-native-tool-display-state.js";
import { getHarnessRegisteredTool } from "./helpers/pi-harness.js";
import { createRenderContext, createRenderOptions, createRenderTheme } from "./helpers/render-fixtures.js";

useOfflineIndexEntrypoint();
beforeEach(() => {
	vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
});

it("labels collapsed native read replay cards when only local preview content is available", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-cursor-read-preview-replay-"));
	try {
		writeFileSync(join(dir, "README.md"), "# Local preview body\n");
		const pi = await registerOfflineIndex();
		await pi.runSessionStart({ cwd: dir });

		const notice = "[local file preview at transcript time; Cursor read result content was unavailable]";
		recordCursorNativeToolDisplay({
			id: "cursor-replay-1-1-tool-1",
			toolName: "read",
			args: { path: "README.md", localReadPreview: true },
			result: {
				content: [{ type: "text", text: `${notice}\n# Local preview body\n` }],
				details: { localReadPreview: true },
			},
			isError: false,
		});

		const readTool = getHarnessRegisteredTool(pi._tools, "read");
		const theme = createRenderTheme({
			fg: (style: string, text: string) =>
				style === "warning" || style === "muted" ? `<${style}>${text}</${style}>` : text,
		});
		const replayContext = createRenderContext({
			isError: false,
			toolCallId: "cursor-replay-1-1-tool-1",
			args: { path: "README.md", localReadPreview: true },
			expanded: false,
		});
		const options = createRenderOptions();

		const callRendered =
			readTool
				.renderCall?.({ path: "README.md", localReadPreview: true }, theme, replayContext)
				.render(120)
				.join("\n") ?? "";
		const resultRendered =
			readTool
				.renderResult?.(
					{
						content: [{ type: "text", text: `${notice}\n# Local preview body\n` }],
						details: { localReadPreview: true },
					},
					options,
					theme,
					replayContext,
				)
				.render(120)
				.join("\n") ?? "";

		const callRenderedText = stripTerminalSequences(callRendered);
		expect(callRenderedText).toContain("read README.md");
		expect(callRenderedText).toContain("local file preview");
		expect(resultRendered).toContain(notice);
		expect(resultRendered).not.toContain("# Local preview body");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

it("renders Cursor generateImage replay results with a visible path and image fallback", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-cursor-image-replay-"));
	const imagePath = join(dir, "badge.png");
	writeFileSync(
		imagePath,
		Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
			"base64",
		),
	);
	setCapabilities({ images: null, trueColor: false, hyperlinks: false });
	try {
		const pi = await registerOfflineIndex();
		await pi.runSessionStart();

		const cursorTool = getHarnessRegisteredTool(pi._tools, "cursor");
		const component = cursorTool.renderResult?.(
			{
				content: [{ type: "text", text: `generateImage Small badge\n\nSaved image: ${imagePath}` }],
				details: {
					variant: "generateImage",
					summary: `saved ${imagePath}`,
					imagePath,
					imageDisplayPath: imagePath,
					imageMimeType: "image/png",
					expandedText: `generateImage Small badge\n\nSaved image: ${imagePath}`,
				},
			},
			createRenderOptions(),
			createRenderTheme(),
			createRenderContext({ isError: false, showImages: true }),
		);

		const rendered = component ? component.render(120).join("\n") : "";
		expect(rendered.replace(/\s+/g, "")).toContain(`Cursor image generation saved ${imagePath}`.replace(/\s+/g, ""));
		expect(rendered).toContain("[Image: badge.png [image/png] 1x1]");
	} finally {
		resetCapabilitiesCache();
		rmSync(dir, { recursive: true, force: true });
	}
});

it("renders Cursor web replay cards summary-only until expanded", async () => {
	const pi = await registerOfflineIndex();
	await pi.runSessionStart();
	const theme = createRenderTheme();
	const context = createRenderContext({ isError: false, showImages: false });
	const cursorTool = getHarnessRegisteredTool(pi._tools, "cursor");
	const result = {
		content: [
			{
				type: "text" as const,
				text: "web search azure-functions python\n\nLinks:\n1. [Release](https://example.com)",
			},
		],
		details: {
			variant: "activity",
			sourceToolName: "webSearch",
			title: "Cursor web search",
			summary: "web search azure-functions python",
			expandedText: "web search azure-functions python\n\nLinks:\n1. [Release](https://example.com)",
			collapseDetailsByDefault: true,
		},
	};

	const collapsed =
		cursorTool
			.renderResult?.(result, createRenderOptions(), theme, context)
			.render(120)
			.map(stripTerminalSequences)
			.join("\n")
			.trimEnd() ?? "";
	const expanded =
		cursorTool
			.renderResult?.(result, createRenderOptions({ expanded: true }), theme, context)
			.render(120)
			.join("\n") ?? "";

	expect(collapsed).toBe("Cursor web search web search azure-functions python");
	expect(collapsed).not.toContain("Links:");
	expect(expanded).toContain("Cursor web search web search azure-functions python");
	expect(expanded).toContain("Links:");
	expect(expanded).toContain("https://example.com");
});

it("renders canonical neutral Cursor activity labels", async () => {
	const pi = await registerOfflineIndex();
	await pi.runSessionStart();
	const theme = createRenderTheme();
	const options = createRenderOptions();
	const context = createRenderContext({ isError: false, showImages: false });

	const cursorTool = getHarnessRegisteredTool(pi._tools, "cursor");

	const rendered = [
		cursorTool
			.renderCall?.(
				{ activityTitle: "Cursor MCP", activitySummary: "git" },
				theme,
				createRenderContext({ isPartial: true }),
			)
			.render(120)
			.join("\n"),
		cursorTool
			.renderResult?.(
				{
					content: [{ type: "text", text: "mcp git\n\nstatus" }],
					details: {
						variant: "activity",
						sourceToolName: "mcp",
						title: "Cursor MCP activity",
						summary: "git",
						expandedText: "status",
					},
				},
				options,
				theme,
				context,
			)
			.render(120)
			.join("\n"),
	]
		.filter((entry): entry is string => Boolean(entry))
		.join("\n");

	expect(rendered).toContain("Cursor MCP git");
	expect(rendered).toContain("Cursor MCP activity git");
});

it("renders native edit and write replay wrappers without synthetic card names", async () => {
	const pi = await registerOfflineIndex();
	await pi.runSessionStart();
	const theme = createRenderTheme({
		fg: (style: string, text: string) =>
			["toolDiffAdded", "toolDiffRemoved", "toolDiffContext", "toolOutput"].includes(style)
				? `<${style}>${text}</${style}>`
				: text,
	});
	const options = createRenderOptions();
	const replayContext = createRenderContext({
		isError: false,
		showImages: false,
		toolCallId: "cursor-replay-1-1-tool-1",
	});

	const editTool = getHarnessRegisteredTool(pi._tools, "edit");
	const writeTool = getHarnessRegisteredTool(pi._tools, "write");
	const rendered = [
		editTool
			.renderCall?.(
				{ path: "src/index.ts" },
				theme,
				createRenderContext({ isPartial: true, toolCallId: "cursor-replay-1-1-tool-1" }),
			)
			.render(120)
			.join("\n"),
		editTool
			.renderResult?.(
				{
					content: [{ type: "text", text: "edit src/index.ts\n\n+1 -1" }],
					details: {
						variant: "nativeEdit",
						path: "src/index.ts",
						linesAdded: 1,
						linesRemoved: 1,
						diff: "--- a/src/index.ts\n+++ b/src/index.ts\n@@ -1 +1 @@\n-old line\n+new line",
					},
				},
				options,
				theme,
				replayContext,
			)
			.render(120)
			.join("\n"),
		writeTool
			.renderCall?.(
				{ path: "new.txt", content: "hello\n" },
				theme,
				createRenderContext({ isPartial: true, toolCallId: "cursor-replay-1-1-tool-2" }),
			)
			.render(120)
			.join("\n"),
		writeTool
			.renderResult?.(
				{
					content: [{ type: "text", text: "write new.txt\n\nCreated 3 lines\n\n# Title\n\nBody" }],
					details: {
						variant: "nativeWrite",
						path: "new.txt",
						linesCreated: 3,
						fileSize: 13,
						fileContentAfterWrite: "# Title\n\nBody\n",
					},
				},
				options,
				theme,
				replayContext,
			)
			.render(120)
			.join("\n"),
	]
		.filter((entry): entry is string => Boolean(entry))
		.join("\n");

	expect(rendered).toContain("edit src/index.ts");
	expect(rendered).toContain("write new.txt");
	expect(rendered).toContain("write new.txt (1 line)");
	expect(rendered).toContain("write new.txt 3 lines, 13 bytes");
	expect(rendered).toContain("<toolDiffRemoved>-1 old line</toolDiffRemoved>");
	expect(rendered).toContain("<toolDiffAdded>+1 new line</toolDiffAdded>");
	expect(rendered).toContain("<toolOutput># Title</toolOutput>");
	expect(rendered).toContain("<toolOutput>Body</toolOutput>");
});

it("renders Cursor replay-only results with collapsed previews instead of summary-only cards", async () => {
	const pi = await registerOfflineIndex();
	await pi.runSessionStart();
	const theme = createRenderTheme({
		fg: (style: string, text: string) =>
			["toolDiffAdded", "toolDiffRemoved", "toolDiffContext"].includes(style) ? `<${style}>${text}</${style}>` : text,
	});
	const options = createRenderOptions();
	const context = createRenderContext({ isError: false, showImages: false, toolCallId: "cursor-replay-1-1-tool-1" });

	const cursorTool = getHarnessRegisteredTool(pi._tools, "cursor");
	const todosRendered =
		cursorTool
			.renderResult?.(
				{
					content: [
						{
							type: "text",
							text: "updateTodos\n\n✓ Demo TodoWrite tool output (completed)\n… Run remaining Cursor tools once (inProgress)",
						},
					],
					details: {
						variant: "activity",
						sourceToolName: "updateTodos",
						title: "Cursor todos",
						summary: "1/2 completed, 1 in progress",
						expandedText:
							"updateTodos\n\n✓ Demo TodoWrite tool output (completed)\n… Run remaining Cursor tools once (inProgress)",
					},
				},
				options,
				theme,
				context,
			)
			.render(120)
			.join("\n") ?? "";
	expect(todosRendered).toContain("Demo TodoWrite tool output");
	expect(todosRendered).toContain("Run remaining Cursor tools once");

	const taskRendered =
		cursorTool
			.renderResult?.(
				{
					content: [{ type: "text", text: "subagent Quick repo file count\n\n20" }],
					details: {
						variant: "activity",
						sourceToolName: "task",
						title: "Cursor subagent",
						summary: "Quick repo file count: 20",
						expandedText: "subagent Quick repo file count\n\n20",
					},
				},
				options,
				theme,
				context,
			)
			.render(120)
			.join("\n") ?? "";
	expect(taskRendered).toContain("Cursor subagent Quick repo file count: 20");

	const editTool = getHarnessRegisteredTool(pi._tools, "edit");
	const editRendered =
		editTool
			.renderResult?.(
				{
					content: [{ type: "text", text: "edit src/index.ts\n\n+1 -1" }],
					details: {
						variant: "nativeEdit",
						path: "src/index.ts",
						linesAdded: 1,
						linesRemoved: 1,
						diffString: "--- a/src/index.ts\n+++ b/src/index.ts\n@@ -1 +1 @@\n-old line\n+new line",
					},
				},
				options,
				theme,
				context,
			)
			.render(120)
			.join("\n") ?? "";
	expect(editRendered).toContain("edit src/index.ts added 1 line, removed 1 line");
	expect(editRendered).not.toContain("Cursor updated");
	expect(editRendered).toContain("<toolDiffRemoved>-1 old line</toolDiffRemoved>");
	expect(editRendered).toContain("<toolDiffAdded>+1 new line</toolDiffAdded>");
	expect(editRendered).not.toContain("--- a/src/index.ts");
	expect(editRendered).not.toContain("@@");
	expect(editRendered).not.toContain("expand for diff");

	const createRendered =
		editTool
			.renderResult?.(
				{
					content: [{ type: "text", text: "edit new.txt\n\n+2 -1" }],
					details: {
						variant: "nativeEdit",
						path: "new.txt",
						linesAdded: 2,
						linesRemoved: 1,
						diffString: "--- /dev/null\n+++ b/new.txt\n@@ -1 +1,2 @@\n-\n+first line\n+second line",
					},
				},
				options,
				theme,
				context,
			)
			.render(120)
			.join("\n") ?? "";
	expect(createRendered).toContain("edit new.txt created 2 lines");
	expect(createRendered).not.toContain("Cursor created");
	expect(createRendered).toContain("<toolDiffAdded>+1 first line</toolDiffAdded>");
	expect(createRendered).toContain("<toolDiffAdded>+2 second line</toolDiffAdded>");
	expect(createRendered).not.toContain("/dev/null");
	expect(createRendered).not.toContain("@@");

	const neutralPathOnlyEditRendered =
		cursorTool
			.renderResult?.(
				{
					content: [{ type: "text", text: "edit .tool-demo/ux-demo.ts\n\n+1 -1" }],
					details: {
						variant: "activity",
						sourceToolName: "edit",
						title: "Cursor edit",
						summary: ".tool-demo/ux-demo.ts added 1 line, removed 1 line",
						path: ".tool-demo/ux-demo.ts",
						expandedText: "edit .tool-demo/ux-demo.ts\n\n+1 -1",
					},
				},
				options,
				theme,
				context,
			)
			.render(120)
			.join("\n") ?? "";
	expect(neutralPathOnlyEditRendered).toContain("Cursor edit .tool-demo/ux-demo.ts added 1 line, removed 1 line");
	expect(neutralPathOnlyEditRendered).not.toContain("<toolDiffRemoved>");
	expect(neutralPathOnlyEditRendered).not.toContain("@@");
});
