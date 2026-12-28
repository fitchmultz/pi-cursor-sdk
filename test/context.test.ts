import { describe, it, expect } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import {
	buildCursorPrompt,
	buildCursorIncrementalPrompt,
	buildCursorSummaryPrompt,
	buildCursorPromptFromHistory,
	computeCursorContextFingerprint,
	shouldBootstrapCursorContext,
	CURSOR_IMAGE_TOKEN_ESTIMATE,
	estimateCursorContextTokens,
	estimateCursorPromptMessageTokens,
} from "../src/context.js";
import { buildCursorSessionSendPrompt, planCursorSessionSend } from "../src/cursor-session-send-policy.js";
import type { Context, UserMessage, AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import { loadInstalledPiBuildSystemPrompt } from "./helpers/pi-system-prompt.js";

// Session history includes Pi-native rows before conversion to API messages.
function sessionContext(messages: AgentMessage[]) {
	return { messages };
}
const TOOL_TAIL_GUARD = [
	"Shell: use explicit `cd` to repo path for project commands; session cwd may differ from tool args.",
	"Exact-output requests: output exactly the requested text; no preamble or checks unless asked.",
	"Tools: call available Cursor SDK/MCP tools; never print tool cards as assistant text.",
	"Do not comment on GitHub issues or PRs unless the user asked.",
	"For MCP work and delegation, prefer matching exposed pi__* tools using their listed names, schemas, and prompt guidelines; use Cursor-configured MCP or Cursor-native subagents only when the matching pi tool is not exposed or unavailable.",
].join("\n");

describe("buildCursorPrompt", () => {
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

	it("defensively formats assistant string content", () => {
		const assistant = {
			role: "assistant",
			content: "String assistant text",
			api: "cursor-sdk",
			provider: "cursor",
			model: "test",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: 2,
		} satisfies Omit<AssistantMessage, "content"> & { content: string };
		const result = buildCursorPromptFromHistory({ messages: [assistant] });
		expect(result.text).toContain("Assistant: String assistant text");
	});

	it("omits thinking content from transcript", () => {
		const ctx: Context = {
			messages: [
				{ role: "user", content: "Think hard", timestamp: 1 } satisfies UserMessage,
				{
					role: "assistant",
					content: [
						{ type: "thinking", thinking: "internal thought" },
						{ type: "text", text: "Final answer" },
					],
					api: "cursor-sdk",
					provider: "cursor",
					model: "test",
					usage: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 0,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "stop",
					timestamp: 2,
				} satisfies AssistantMessage,
			],
		};
		const result = buildCursorPrompt(ctx);
		expect(result.text).toContain("Final answer");
		expect(result.text).not.toContain("internal thought");
	});

	it("preserves real pi edit and write tool names in Cursor prompt labels", () => {
		const ctx: Context = {
			messages: [
				{ role: "user", content: "Edit and write files", timestamp: 1 } satisfies UserMessage,
				{
					role: "assistant",
					content: [
						{ type: "toolCall", id: "edit-call", name: "edit", arguments: { path: "src/a.ts" } },
						{ type: "toolCall", id: "write-call", name: "write", arguments: { path: "src/b.ts" } },
					],
					api: "cursor-sdk",
					provider: "cursor",
					model: "test",
					usage: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 0,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "toolUse",
					timestamp: 2,
				} satisfies AssistantMessage,
				{
					role: "toolResult",
					toolCallId: "edit-call",
					toolName: "edit",
					content: [{ type: "text", text: "edit ok" }],
					isError: false,
					timestamp: 3,
				} satisfies ToolResultMessage,
				{
					role: "toolResult",
					toolCallId: "write-call",
					toolName: "write",
					content: [{ type: "text", text: "write ok" }],
					isError: false,
					timestamp: 4,
				} satisfies ToolResultMessage,
			],
		};

		const result = buildCursorPrompt(ctx);

		expect(result.text).toContain('Historical tool request (edit, call edit-call): {"path":"src/a.ts"}');
		expect(result.text).toContain('Historical tool request (write, call write-call): {"path":"src/b.ts"}');
		expect(result.text).toContain("Historical tool result (edit, call edit-call): edit ok");
		expect(result.text).toContain("Historical tool result (write, call write-call): write ok");
		expect(result.text).not.toContain("Historical tool request (Cursor edit");
		expect(result.text).not.toContain("Historical tool request (Cursor write");
		expect(result.text).not.toContain("Historical tool result (Cursor edit");
		expect(result.text).not.toContain("Historical tool result (Cursor write");
	});

	it("labels canonical neutral Cursor replay activity without rewriting literal transcript text", () => {
		const ctx: Context = {
			messages: [
				{
					role: "user",
					content: "Please search for the literal string replay_marker.",
					timestamp: 0,
				} satisfies UserMessage,
				{
					role: "assistant",
					content: [
						{ type: "text", text: "I will preserve literal activity_marker text." },
						{
							type: "toolCall",
							id: "activity-call",
							name: "cursor",
							arguments: { activityTitle: "Cursor MCP", note: "result_marker" },
						},
						{ type: "toolCall", id: "bash-call", name: "bash", arguments: { command: "echo mcp_marker" } },
					],
					api: "cursor-sdk",
					provider: "cursor",
					model: "test",
					usage: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 0,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "toolUse",
					timestamp: 1,
				} satisfies AssistantMessage,
				{
					role: "toolResult",
					toolCallId: "activity-call",
					toolName: "cursor",
					content: [{ type: "text", text: "recorded replay_marker result" }],
					isError: false,
					timestamp: 2,
				} satisfies ToolResultMessage,
			],
		};

		const result = buildCursorPrompt(ctx);

		expect(result.text).toContain("User: Please search for the literal string replay_marker.");
		expect(result.text).toContain("Assistant: I will preserve literal activity_marker text.");
		expect(result.text).toContain("Historical tool request (Cursor activity, call activity-call)");
		expect(result.text).toContain('{"activityTitle":"Cursor MCP","note":"result_marker"}');
		expect(result.text).toContain('Historical tool request (bash, call bash-call): {"command":"echo mcp_marker"}');
		expect(result.text).toContain(
			"Historical tool result (Cursor activity, call activity-call): recorded replay_marker result",
		);
	});

	it("estimates assistant prompt-message tokens from replayed text and tool calls but not thinking", () => {
		const assistant = {
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "hidden reasoning" },
				{ type: "text", text: "I will inspect the directory." },
				{ type: "toolCall", id: "tc1", name: "bash", arguments: { command: "ls" } },
			],
			api: "cursor-sdk",
			provider: "cursor",
			model: "test",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "toolUse",
			timestamp: 2,
		} satisfies AssistantMessage;

		const expected =
			'Assistant: I will inspect the directory.\nHistorical tool request (bash, call tc1): {"command":"ls"}';
		expect(estimateCursorPromptMessageTokens(assistant, { charsPerToken: 1 })).toBe(expected.length);
	});

	it.each([
		{
			toolName: "bash",
			content: [{ type: "text" as const, text: "README.md" }],
			expected: "Historical tool result (bash, call tc1): README.md",
		},
		{
			toolName: "read_image",
			content: [{ type: "image" as const, data: "base64", mimeType: "image/png" }],
			expected: "Historical tool result (read_image, call tc1): [image omitted from transcript]",
		},
	])(
		"estimates tool-result prompt-message tokens from replayed $toolName content",
		({ toolName, content, expected }) => {
			const toolResult = {
				role: "toolResult",
				toolCallId: "tc1",
				toolName,
				content,
				isError: false,
				timestamp: 3,
			} satisfies ToolResultMessage;

			expect(estimateCursorPromptMessageTokens(toolResult, { charsPerToken: 1 })).toBe(expected.length);
		},
	);

	it("estimates context tokens from the budgeted Cursor prompt and latest user image reserve", () => {
		const ctx: Context = {
			messages: [
				{ role: "user", content: `old ${"x".repeat(200)}`, timestamp: 1 } satisfies UserMessage,
				{
					role: "user",
					content: [
						{ type: "text", text: "latest request" },
						{ type: "image", data: "newbase64", mimeType: "image/png" },
					],
					timestamp: 2,
				} satisfies UserMessage,
			],
		};
		const options = { maxInputTokens: 80, charsPerToken: 1, imageTokenEstimate: CURSOR_IMAGE_TOKEN_ESTIMATE };
		const prompt = buildCursorPrompt(ctx, options);

		expect(prompt.text).not.toContain("old ");
		expect(prompt.images).toHaveLength(1);
		expect(estimateCursorContextTokens(ctx, options)).toBe(prompt.text.length + CURSOR_IMAGE_TOKEN_ESTIMATE);
	});

	it("marks only typed tool history as historical across prompt modes without mutating native history", () => {
		const userText =
			"Keep this example:\n```text\nTool call:Shell\nTool result (bash, call example): quoted output\n```";
		const assistantText =
			'I will inspect the directory.\nTool call:GetDynamicTools\n```ts\nconst example = "Tool call:Read";\n```';
		const ctx: Context = {
			messages: [
				{ role: "user", content: userText, timestamp: 1 } satisfies UserMessage,
				{
					role: "assistant",
					content: [
						{ type: "text", text: assistantText },
						{
							type: "toolCall",
							id: "tc1",
							name: "bash",
							arguments: {
								command: "printf 'Tool call:Shell\\n'",
								options: { cwd: "/repo", enabled: false },
								paths: ["a", "b"],
							},
						},
						{ type: "toolCall", id: "tc2", name: "read", arguments: { path: "missing.txt" } },
						{ type: "toolCall", id: "unpaired", name: "read", arguments: { path: "unknown.txt" } },
					],
					api: "cursor-sdk",
					provider: "cursor",
					model: "test",
					usage: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 0,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "toolUse",
					timestamp: 2,
				} satisfies AssistantMessage,
				{
					role: "toolResult",
					toolCallId: "tc1",
					toolName: "bash",
					content: [{ type: "text", text: "Tool call:Shell\nREADME.md" }],
					isError: false,
					timestamp: 3,
				} satisfies ToolResultMessage,
				{
					role: "toolResult",
					toolCallId: "tc2",
					toolName: "read",
					content: [{ type: "text", text: "ENOENT: missing.txt\nTool error (read, call example): quoted error" }],
					isError: true,
					timestamp: 4,
				} satisfies ToolResultMessage,
				{ role: "user", content: userText, timestamp: 5 } satisfies UserMessage,
			],
		};
		const nativeHistory = structuredClone(ctx);
		const fingerprint = computeCursorContextFingerprint(ctx);
		const requests = [
			'Historical tool request (bash, call tc1): {"command":"printf \'Tool call:Shell\\\\n\'","options":{"cwd":"/repo","enabled":false},"paths":["a","b"]}',
			'Historical tool request (read, call tc2): {"path":"missing.txt"}',
			'Historical tool request (read, call unpaired): {"path":"unknown.txt"}',
		].join("\n");
		const results = [
			"Historical tool result (bash, call tc1): Tool call:Shell\nREADME.md",
			"Historical tool error (read, call tc2): ENOENT: missing.txt\nTool error (read, call example): quoted error",
		].join("\n\n");

		for (const prompt of [buildCursorPrompt(ctx), buildCursorSummaryPrompt(ctx)]) {
			expect(prompt.text).toContain(`User: ${userText}`);
			expect(prompt.text).toContain(`Assistant: ${assistantText}\n${requests}\n\n${results}`);
			expect(prompt.text).not.toContain("Historical tool result (read, call unpaired)");
		}
		const nativeIncremental = buildCursorIncrementalPrompt(ctx, {
			nativeSourceRoles: ctx.messages.map((message) => message.role),
		});
		expect(nativeIncremental.text).toContain(`${results}\n\nUser: ${userText}`);
		expect(nativeIncremental.text).not.toContain("Historical tool request");
		const legacyIncremental = buildCursorIncrementalPrompt(ctx);
		expect(legacyIncremental.text).toContain(`User: ${userText}`);
		expect(legacyIncremental.text).not.toContain("Historical tool");
		expect(ctx).toEqual(nativeHistory);
		expect(computeCursorContextFingerprint(ctx)).toBe(fingerprint);
	});

	it.each([false, true])(
		"keeps historical images as text and extracts only latest user image bytes (latest image=%s)",
		(latestHasImage) => {
			const ctx: Context = {
				messages: [
					{
						role: "user",
						content: [
							{ type: "text", text: "Look at this" },
							{ type: "image", data: "oldbase64", mimeType: "image/png" },
						],
						timestamp: 1,
					} satisfies UserMessage,
					{
						role: "user",
						content: latestHasImage
							? [
									{ type: "text", text: "And this one" },
									{ type: "image", data: "newbase64", mimeType: "image/jpeg" },
								]
							: "Second",
						timestamp: 2,
					} satisfies UserMessage,
				],
			};
			const result = buildCursorPrompt(ctx);
			expect(result.text).toContain("[image omitted from transcript]");
			expect(result.images).toEqual(latestHasImage ? [{ data: "newbase64", mimeType: "image/jpeg" }] : []);
		},
	);

	it("explains that only latest user images are available as image bytes", () => {
		const result = buildCursorPrompt({ messages: [{ role: "user", content: "test", timestamp: 1 }] });
		expect(result.text).toContain("only latest user images are sent");
		expect(result.text).toContain("ask to reattach prior images");
	});

	it("budgets transcript history while preserving system prompt and latest user request", () => {
		const ctx: Context = {
			systemPrompt: "Always preserve this system instruction.",
			messages: [
				{ role: "user", content: `old request ${"x".repeat(200)}`, timestamp: 1 } satisfies UserMessage,
				{
					role: "assistant",
					content: [{ type: "text", text: `old answer ${"y".repeat(200)}` }],
					api: "cursor-sdk",
					provider: "cursor",
					model: "test",
					usage: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 0,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "stop",
					timestamp: 2,
				} satisfies AssistantMessage,
				{ role: "user", content: "latest request must stay", timestamp: 3 } satisfies UserMessage,
			],
		};

		const result = buildCursorPrompt(ctx, { maxInputTokens: 120, charsPerToken: 1 });

		expect(result.text).toContain("Always preserve this system instruction.");
		expect(result.text).toContain("User: latest request must stay");
		expect(result.text).toContain("Answer the latest user request");
		expect(result.text).toContain("[Earlier transcript omitted: 2 messages to fit Cursor context budget]");
		expect(result.text).not.toContain("old request");
		expect(result.text).not.toContain("old answer");
	});

	it("keeps recent transcript messages that fit the budget", () => {
		const ctx: Context = {
			messages: [
				{ role: "user", content: `old request ${"x".repeat(3000)}`, timestamp: 1 } satisfies UserMessage,
				{ role: "user", content: "recent request", timestamp: 2 } satisfies UserMessage,
				{
					role: "toolResult",
					toolCallId: "tc1",
					toolName: "bash",
					content: [{ type: "text", text: "recent tool output" }],
					isError: false,
					timestamp: 3,
				} satisfies ToolResultMessage,
				{ role: "user", content: "latest request", timestamp: 4 } satisfies UserMessage,
			],
		};

		const result = buildCursorPrompt(ctx, { maxInputTokens: 2200, charsPerToken: 1 });

		expect(result.text).toContain("User: latest request");
		expect(result.text).toContain("User: recent request");
		expect(result.text).toContain("Historical tool result (bash, call tc1): recent tool output");
		expect(result.text).not.toContain("old request");
	});

	it("omits oversized old tool results before older text that still fits", () => {
		const ctx: Context = {
			messages: [
				{
					role: "toolResult",
					toolCallId: "tc1",
					toolName: "bash",
					content: [{ type: "text", text: `large output ${"z".repeat(1200)}` }],
					isError: false,
					timestamp: 1,
				} satisfies ToolResultMessage,
				{ role: "user", content: "recent request", timestamp: 2 } satisfies UserMessage,
				{ role: "user", content: "latest request", timestamp: 3 } satisfies UserMessage,
			],
		};

		const result = buildCursorPrompt(ctx, { maxInputTokens: 1900, charsPerToken: 1 });

		expect(result.text).toContain("User: latest request");
		expect(result.text).toContain("User: recent request");
		expect(result.text).toContain("[Earlier transcript omitted: 1 message to fit Cursor context budget]");
		expect(result.text).not.toContain("large output");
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
		expect(result.text.indexOf("Cursor SDK tool boundary:")).toBeLessThan(result.text.indexOf(manifest));
		expect(result.text.indexOf(manifest)).toBeLessThan(result.text.indexOf("System instructions from pi:"));
	});

	it("omits tool manifest by default", () => {
		const result = buildCursorPrompt({ messages: [{ role: "user", content: "test", timestamp: 1 }] });
		expect(result.text).not.toContain("Callable tool surfaces this run:");
		expect(result.text).not.toContain("See callable surfaces below.");
	});

	it("uses compact pi-bridge framing when bridge guidance is disabled", () => {
		const ctx: Context = {
			systemPrompt: "Reply with code only.",
			messages: [{ role: "user", content: "def add(a, b):", timestamp: 1 }],
			tools: [],
		};
		const defaultPrompt = buildCursorPrompt(ctx, { charsPerToken: 1 });
		const compactPrompt = buildCursorPrompt(ctx, { charsPerToken: 1, includePiBridgeGuidance: false });

		expect(compactPrompt.text).toContain("Cursor SDK tool boundary:");
		expect(compactPrompt.text).toContain("Call only Cursor SDK/MCP tools exposed in this run");
		expect(compactPrompt.text).toContain("Reply with code only.");
		expect(compactPrompt.text).toContain("User: def add(a, b):");
		expect(compactPrompt.text).not.toContain("Bridged pi tools:");
		expect(compactPrompt.text).not.toContain("Use pi__cursor_ask_question");
		expect(compactPrompt.text).not.toContain("Exposed pi__* bridge tools");
		expect(compactPrompt.text).not.toContain("prefer matching exposed pi__* tools");
		expect(defaultPrompt.text.length - compactPrompt.text.length).toBeGreaterThan(100);

		const planPrompt = buildCursorPrompt(ctx, { agentMode: "plan", includePiBridgeGuidance: false });
		expect(planPrompt.text).toContain("Cursor SDK mode is plan for this run");
		expect(planPrompt.text).not.toContain("Exposed pi__* bridge tools");
		const incrementalPlanPrompt = buildCursorIncrementalPrompt(ctx, {
			agentMode: "plan",
			includePiBridgeGuidance: false,
		});
		expect(incrementalPlanPrompt.text).toContain("Cursor SDK mode is plan for this run");
		expect(incrementalPlanPrompt.text).not.toContain("Exposed pi__* bridge tools");
		expect(incrementalPlanPrompt.text).not.toContain("prefer matching exposed pi__* tools");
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

		const unknownToolsPlan = buildCursorPrompt(
			{ messages: [{ role: "user", content: "test", timestamp: 1 }] },
			{ agentMode: "plan" },
		);
		expect(unknownToolsPlan.text).toContain("Exposed pi__* bridge tools");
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
		expect(result.text).not.toContain("Use pi__cursor_ask_question");
		expect(result.text).toContain(
			"prefer matching exposed pi__* tools using their listed names, schemas, and prompt guidelines",
		);
		expect(result.text).not.toContain("Pi bridge contract:");
		expect(result.text).not.toContain("do not use SwitchMode");
	});

	it("adds plan-mode guidance without disabling inspection tools", () => {
		const context = { messages: [{ role: "user" as const, content: "test", timestamp: 1 }] };
		const bootstrap = buildCursorPrompt(context, { agentMode: "plan" });
		const incremental = buildCursorIncrementalPrompt(context, { agentMode: "plan" });

		expect(bootstrap.text.match(/Cursor SDK mode is plan for this run/g)).toHaveLength(1);
		expect(bootstrap.text).toContain("Safe/read-only shell commands");
		expect(bootstrap.text).toContain("Exposed pi__* bridge tools are also callable in plan mode");
		expect(incremental.text.match(/Cursor SDK mode is plan for this run/g)).toHaveLength(1);
		expect(buildCursorPrompt(context).text).not.toContain("Cursor SDK mode is plan for this run");
	});
});

describe("cursor session prompt assembly", () => {
	it("sends an incremental prompt after a bootstrapped session agent send", () => {
		const priorContext: Context = {
			systemPrompt: "Be helpful.",
			messages: [
				{ role: "user", content: "Hello", timestamp: 1 },
				{
					role: "assistant",
					content: [{ type: "text", text: "Hi" }],
					api: "cursor-sdk",
					provider: "cursor",
					model: "test",
					usage: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 0,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "stop",
					timestamp: 2,
				},
			],
		};
		const context: Context = {
			systemPrompt: "Be helpful.",
			messages: [...priorContext.messages, { role: "user", content: "Follow up", timestamp: 3 }],
		};
		const sendState = {
			bootstrapped: true,
			contextFingerprint: computeCursorContextFingerprint(priorContext),
			incrementalSendCount: 1,
		};
		const plan = planCursorSessionSend(sendState, context);
		const prompt = buildCursorSessionSendPrompt(context, {}, plan);

		expect(plan.mode).toBe("incremental");
		expect(prompt.text).toContain("Continue the conversation using Cursor SDK capabilities only");
		expect(prompt.text).toContain("User: Follow up");
		expect(prompt.text).not.toContain("Cursor SDK tool boundary:");
		expect(prompt.text).not.toContain("System instructions from pi:");
		expect(prompt.text).not.toContain("Be helpful.");
		expect(prompt.text).not.toContain("User: Hello");
		expect(prompt.text.endsWith(TOOL_TAIL_GUARD)).toBe(true);
	});

	it("rebootstraps after branch shrink using shouldBootstrapCursorContext", () => {
		const context: Context = {
			messages: [{ role: "user", content: "Hello", timestamp: 1 }],
		};
		const sendState = {
			bootstrapped: true,
			contextFingerprint: computeCursorContextFingerprint({
				messages: [
					{ role: "user", content: "Hello", timestamp: 1 },
					{
						role: "assistant",
						content: [{ type: "text", text: "Hi" }],
						api: "cursor-sdk",
						provider: "cursor",
						model: "test",
						usage: {
							input: 0,
							output: 0,
							cacheRead: 0,
							cacheWrite: 0,
							totalTokens: 0,
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
						},
						stopReason: "stop",
						timestamp: 2,
					},
				],
			}),
			incrementalSendCount: 0,
		};

		expect(shouldBootstrapCursorContext(sendState, context)).toBe(true);
		expect(planCursorSessionSend(sendState, context).mode).toBe("bootstrap");
	});

	it("rebootstraps with current system instructions when the system context diverges", () => {
		const priorContext: Context = {
			systemPrompt: "Previous invariant instruction.",
			messages: [{ role: "user", content: "Hello", timestamp: 1 }],
		};
		const context: Context = {
			systemPrompt: "Current invariant instruction.",
			messages: priorContext.messages,
		};
		const sendState = {
			bootstrapped: true,
			contextFingerprint: computeCursorContextFingerprint(priorContext),
			incrementalSendCount: 0,
		};
		const plan = planCursorSessionSend(sendState, context);
		const prompt = buildCursorSessionSendPrompt(context, {}, plan);

		expect(plan).toMatchObject({ mode: "bootstrap", reason: "context_divergence" });
		expect(prompt.text).toContain("System instructions from pi:\nCurrent invariant instruction.");
		expect(prompt.text).not.toContain("Previous invariant instruction.");
	});

	it("ends bootstrap and incremental prompts with the tool tail guard", () => {
		const context: Context = {
			systemPrompt: "Be helpful.",
			messages: [{ role: "user", content: "Follow up", timestamp: 3 }],
		};
		const bootstrap = buildCursorPrompt(context);
		const incremental = buildCursorIncrementalPrompt(context);
		const tail = TOOL_TAIL_GUARD;

		expect(bootstrap.text.endsWith(tail)).toBe(true);
		expect(incremental.text.endsWith(tail)).toBe(true);
	});

	it("preserves the latest user request and tail guard in incremental prompts under budget pressure", () => {
		const incremental = buildCursorIncrementalPrompt(
			{
				systemPrompt: "Long pi system prompt. ".repeat(20),
				messages: [{ role: "user", content: "Keep this exact follow-up request", timestamp: 3 }],
			},
			{ maxInputTokens: 80, charsPerToken: 1 },
		);

		expect(incremental.text).not.toContain("Long pi system prompt.");
		expect(incremental.text).toContain("User: Keep this exact follow-up request");
		expect(incremental.text).toContain(TOOL_TAIL_GUARD);
	});

	it("includes branch summaries from /tree navigation in bootstrap prompts", () => {
		const context = sessionContext([
			{ role: "user", content: "Hello", timestamp: 1 },
			{
				role: "branchSummary",
				summary: "We explored approach A and decided against it.",
				fromId: "entry-a",
				timestamp: 2,
			},
			{ role: "user", content: "Continue on approach B", timestamp: 3 },
		]);

		const prompt = buildCursorPrompt(context);

		expect(prompt.text).toContain("summary of a branch that this conversation came back from");
		expect(prompt.text).toContain("We explored approach A and decided against it.");
		expect(prompt.text).toContain("User: Continue on approach B");

		const treeContext = { messages: context.messages.slice(0, -1) };
		const sendState = {
			bootstrapped: true,
			contextFingerprint: computeCursorContextFingerprint({ messages: context.messages.slice(0, 1) }),
			incrementalSendCount: 0,
		};
		expect(shouldBootstrapCursorContext(sendState, treeContext)).toBe(true);
		expect(planCursorSessionSend(sendState, treeContext).mode).toBe("bootstrap");
	});

	it("includes compaction summaries in bootstrap prompts", () => {
		const context = sessionContext([
			{
				role: "compactionSummary",
				summary: "Earlier work covered auth setup.",
				tokensBefore: 12000,
				timestamp: 1,
			},
			{ role: "user", content: "Continue", timestamp: 2 },
		]);

		const prompt = buildCursorPrompt(context);

		expect(prompt.text).toContain("conversation history before this point was compacted");
		expect(prompt.text).toContain("Earlier work covered auth setup.");
	});

	it("keeps context fingerprints invariant when a custom message precedes the system entry on rebuild", () => {
		const systemEntry = {
			role: "system",
			content: "",
			sections: { preamble: "Be helpful.", reply_style: "Label every reply." },
			timestamp: 1,
		} satisfies Context["messages"][number];
		const adhdRules = {
			role: "custom",
			customType: "i-have-adhd-rules",
			content: "ADHD MODE ACTIVE.",
			display: false,
			timestamp: 1,
		} satisfies AgentMessage;
		const firstUser: UserMessage = { role: "user", content: "Start task", timestamp: 2 };
		const firstAssistant = {
			role: "assistant",
			content: [{ type: "text", text: "Done." }],
			api: "cursor-sdk",
			provider: "cursor",
			model: "gemini-4-neon@1m",
			usage: {
				input: 10,
				output: 5,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 15,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: 3,
		} satisfies Context["messages"][number];
		const secondUser: UserMessage = { role: "user", content: "Continue", timestamp: 4 };

		const turn1LiveContext = sessionContext([systemEntry, adhdRules, firstUser, firstAssistant]);
		const turn2RebuiltContext = sessionContext([adhdRules, systemEntry, firstUser, firstAssistant, secondUser]);
		const sendState = {
			bootstrapped: true,
			contextFingerprint: computeCursorContextFingerprint(turn1LiveContext),
			incrementalSendCount: 0,
		};

		expect(computeCursorContextFingerprint({ messages: [adhdRules, systemEntry, firstUser, firstAssistant] })).toBe(
			sendState.contextFingerprint,
		);
		expect(shouldBootstrapCursorContext(sendState, turn2RebuiltContext)).toBe(false);
		expect(planCursorSessionSend(sendState, turn2RebuiltContext).mode).toBe("incremental");
	});
});

describe("buildCursorSummaryPrompt images", () => {
	const context: Context = {
		messages: [
			{
				role: "user",
				content: [
					{ type: "text", text: "what is wrong here?" },
					{ type: "image", data: "shotbase64", mimeType: "image/png" },
				],
				timestamp: 1,
			} satisfies UserMessage,
		],
	};

	it("omits images for a compaction or tree summary, which is a summarization request", () => {
		expect(buildCursorSummaryPrompt(context).images).toHaveLength(0);
	});

	it("keeps the latest user image when a receipt-less side call stands in for a conversation turn", () => {
		const prompt = buildCursorSummaryPrompt(context, { includeImages: true });
		expect(prompt.images).toHaveLength(1);
		expect(prompt.images[0]).toMatchObject({ data: "shotbase64", mimeType: "image/png" });
	});
});
