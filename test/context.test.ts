import { describe, it, expect } from "vitest";
import type { Context } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { buildCursorPrompt, buildCursorIncrementalPrompt } from "../src/context.js";
import { loadInstalledPiBuildSystemPrompt } from "./helpers/pi-system-prompt.js";

describe("Cursor prompt guidance", () => {
	it("keeps MCP-only bootstrap and incremental plan guidance free of unavailable native tools", () => {
		const context = { messages: [{ role: "user" as const, content: "inspect", timestamp: 1 }] };
		for (const build of [buildCursorPrompt, buildCursorIncrementalPrompt]) {
			const text = build(context, { nativeToolsEnabled: false, agentMode: "plan" }).text;
			expect(text).toContain("native Shell and task/subagents are disabled");
			expect(text).not.toContain("Shell: use explicit");
			expect(text).not.toContain("Safe/read-only shell commands");
			expect(text).not.toContain("Cursor-native subagents only");
		}
	});

	it("omits pi tool catalogs while preserving local skill catalogs for Cursor-facing system instructions", () => {
		const prompt = loadInstalledPiBuildSystemPrompt()({
			cwd: "/repo",
			selectedTools: ["custom_private_tool", "read"],
			toolSnippets: { custom_private_tool: "private local tool", read: "read files" },
			promptGuidelines: ["Use custom_private_tool for private work"],
			contextFiles: [{ path: "/repo/AGENTS.md", content: "Project instruction stays." }],
			skills: [
				{
					name: "private-skill",
					description: "private local skill",
					filePath: "/skills/private-skill/SKILL.md",
					baseDir: "/skills/private-skill",
					sourceInfo: {
						source: "test",
						path: "/skills/private-skill/SKILL.md",
						scope: "temporary",
						origin: "top-level",
					},
					disableModelInvocation: false,
				},
			],
		});
		const ctx: Context = {
			systemPrompt: `${prompt}\n\nSemantic code intelligence priority:\n- Prefer custom_private_tool for symbols`,
			messages: [],
		};
		const result = buildCursorPrompt(ctx);
		expect(result.text).toContain("Pi tool catalog omitted");
		expect(result.text).toContain("Project instruction stays.");
		expect(result.text).toContain("<cwd>\n/repo\n</cwd>");
		expect(result.text).not.toContain("custom_private_tool");
		expect(result.text).toContain("private-skill");
		expect(result.text).not.toContain("Semantic code intelligence priority");
	});

	it("explains that only latest user images are available as image bytes", () => {
		const result = buildCursorPrompt({ messages: [{ role: "user", content: "test", timestamp: 1 }] });
		expect(result.text).toContain("only latest user images are sent");
		expect(result.text).toContain("ask to reattach prior images");
	});

	it("places tool manifest after boundary and before system instructions when provided", () => {
		const ctx: Context = {
			systemPrompt: "Be helpful.",
			messages: [{ role: "user", content: "test", timestamp: 1 }],
		};
		const manifest = "Callable tool surfaces this run:\n- sample";
		const result = buildCursorPrompt(ctx, { toolManifest: manifest });
		expect(result.text).toContain(manifest);
		expect(result.text).toContain("See callable surfaces below.");
		expect(result.text).toContain("Cursor SDK tool boundary:");
		expect(result.text.indexOf("Cursor SDK tool boundary:")).toBeLessThan(result.text.indexOf(manifest));
		expect(result.text.indexOf(manifest)).toBeLessThan(result.text.indexOf("System instructions from pi:"));
		const withoutManifest = buildCursorPrompt(ctx);
		expect(withoutManifest.text).not.toContain(manifest);
		expect(withoutManifest.text).not.toContain("See callable surfaces below.");
	});

	it("omits Pi bridge instructions when guidance is disabled, including in plan mode", () => {
		const context: Context = { messages: [{ role: "user", content: "Inspect this", timestamp: 1 }] };
		for (const build of [buildCursorPrompt, buildCursorIncrementalPrompt]) {
			const prompt = build(context, { agentMode: "plan", includePiBridgeGuidance: false });
			expect(prompt.text).toContain("Cursor SDK mode is plan for this run");
			expect(prompt.text).not.toContain("Exposed pi__* bridge tools");
			expect(prompt.text).not.toContain("prefer matching exposed pi__* tools");
		}
	});

	it("keeps pi-bridge framing when context tools are present or unknown", () => {
		const readTool: NonNullable<Context["tools"]>[number] = {
			name: "read",
			description: "Read files",
			parameters: Type.Object({}),
		};
		const withTools = buildCursorPrompt({
			messages: [{ role: "user", content: "test", timestamp: 1 }],
			tools: [readTool],
		});
		const unknownTools = buildCursorPrompt({ messages: [{ role: "user", content: "test", timestamp: 1 }] });

		expect(withTools.text).toContain("For exposed pi bridge tools");
		expect(withTools.text).not.toContain("Use pi__cursor_ask_question");
		expect(unknownTools.text).toContain("For exposed pi bridge tools");
		expect(unknownTools.text).not.toContain("Use pi__cursor_ask_question");
	});

	it("instructs Cursor not to claim web search without an actual Cursor web tool", () => {
		const ctx: Context = {
			systemPrompt: "You can use WebSearch and WebFetch.",
			messages: [{ role: "user", content: "search the web for Cursor SDK best practices", timestamp: 1 }],
		};
		const result = buildCursorPrompt(ctx);
		expect(result.text.indexOf("Cursor SDK tool boundary:")).toBeLessThan(
			result.text.indexOf("System instructions from pi:"),
		);
		expect(result.text).toContain("pi history names, replay labels, and transcript names are not callable");
		expect(result.text).toContain("call pi__* MCP names");
		expect(result.text).toContain("not pi card/history names");
		expect(result.text).toContain("Do not claim pi-side or WebSearch/WebFetch tools");
		expect(result.text).toContain("Do not comment on GitHub issues or PRs unless the user asked");
		expect(result.text).toContain(
			"prefer matching exposed pi__* tools using their listed names, schemas, and prompt guidelines",
		);
	});

	it("adds plan-mode guidance without disabling inspection tools", () => {
		const context = { messages: [{ role: "user" as const, content: "test", timestamp: 1 }] };
		const bootstrap = buildCursorPrompt(context, { agentMode: "plan" });
		const incremental = buildCursorIncrementalPrompt(context, { agentMode: "plan" });

		expect(bootstrap.text).toContain("Cursor SDK mode is plan for this run");
		expect(bootstrap.text).toContain("Safe/read-only shell commands");
		expect(bootstrap.text).toContain("Exposed pi__* bridge tools are also callable in plan mode");
		expect(incremental.text).toContain("Cursor SDK mode is plan for this run");
		expect(buildCursorPrompt(context).text).not.toContain("Cursor SDK mode is plan for this run");
	});
});
