import { describe, it, expect } from "vitest";
import type { Context, ToolResultMessage } from "@earendil-works/pi-ai";
import {
	buildCursorPrompt,
	buildCursorIncrementalPrompt,
	buildCursorSummaryPrompt,
	CURSOR_IMAGE_TOKEN_ESTIMATE,
	estimateCursorContextTokens,
	estimateCursorPromptMessageTokens,
} from "../src/context.js";
import { makeAssistantMessage } from "./helpers/context-fixtures.js";

describe("Cursor prompt transcript", () => {
	it("preserves real pi edit and write tool names in Cursor prompt labels", () => {
		const ctx: Context = {
			messages: [
				{ role: "user", content: "Edit and write files", timestamp: 1 },
				{
					...makeAssistantMessage("", 2),
					content: [
						{ type: "toolCall", id: "edit-call", name: "edit", arguments: { path: "src/a.ts" } },
						{ type: "toolCall", id: "write-call", name: "write", arguments: { path: "src/b.ts" } },
					],
					stopReason: "toolUse",
				},
				{
					role: "toolResult",
					toolCallId: "edit-call",
					toolName: "edit",
					content: [{ type: "text", text: "edit ok" }],
					isError: false,
					timestamp: 3,
				},
				{
					role: "toolResult",
					toolCallId: "write-call",
					toolName: "write",
					content: [{ type: "text", text: "write ok" }],
					isError: false,
					timestamp: 4,
				},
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
				},
				{
					...makeAssistantMessage("", 1),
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
					stopReason: "toolUse",
				},
				{
					role: "toolResult",
					toolCallId: "activity-call",
					toolName: "cursor",
					content: [{ type: "text", text: "recorded replay_marker result" }],
					isError: false,
					timestamp: 2,
				},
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
			...makeAssistantMessage(),
			content: [
				{ type: "thinking" as const, thinking: "hidden reasoning" },
				{ type: "text" as const, text: "I will inspect the directory." },
				{ type: "toolCall" as const, id: "tc1", name: "bash", arguments: { command: "ls" } },
			],
		};

		const expected =
			'Assistant: I will inspect the directory.\nHistorical tool request (bash, call tc1): {"command":"ls"}';
		expect(estimateCursorPromptMessageTokens(assistant, { charsPerToken: 1 })).toBe(expected.length);
		const prompt = buildCursorPrompt({ messages: [assistant] });
		expect(prompt.text).toContain(expected);
		expect(prompt.text).not.toContain("hidden reasoning");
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

	it("marks only typed tool history as historical across prompt modes without mutating native history", () => {
		const userText =
			"Keep this example:\n```text\nTool call:Shell\nTool result (bash, call example): quoted output\n```";
		const assistantText =
			'I will inspect the directory.\nTool call:GetDynamicTools\n```ts\nconst example = "Tool call:Read";\n```';
		const ctx: Context = {
			messages: [
				{ role: "user", content: userText, timestamp: 1 },
				{
					...makeAssistantMessage("", 2),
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
					stopReason: "toolUse",
				},
				{
					role: "toolResult",
					toolCallId: "tc1",
					toolName: "bash",
					content: [{ type: "text", text: "Tool call:Shell\nREADME.md" }],
					isError: false,
					timestamp: 3,
				},
				{
					role: "toolResult",
					toolCallId: "tc2",
					toolName: "read",
					content: [{ type: "text", text: "ENOENT: missing.txt\nTool error (read, call example): quoted error" }],
					isError: true,
					timestamp: 4,
				},
				{ role: "user", content: userText, timestamp: 5 },
			],
		};
		const nativeHistory = structuredClone(ctx);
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
					},
					{
						role: "user",
						content: latestHasImage
							? [
									{ type: "text", text: "And this one" },
									{ type: "image", data: "newbase64", mimeType: "image/jpeg" },
								]
							: "Second",
						timestamp: 2,
					},
				],
			};
			const result = buildCursorPrompt(ctx);
			expect(result.text).toContain("[image omitted from transcript]");
			expect(result.images).toEqual(latestHasImage ? [{ data: "newbase64", mimeType: "image/jpeg" }] : []);
		},
	);

	it("estimates context tokens from the budgeted Cursor prompt and latest user image reserve", () => {
		const ctx: Context = {
			messages: [
				{ role: "user", content: `old ${"x".repeat(200)}`, timestamp: 1 },
				{
					role: "user",
					content: [
						{ type: "text", text: "latest request" },
						{ type: "image", data: "newbase64", mimeType: "image/png" },
					],
					timestamp: 2,
				},
			],
		};
		const options = { maxInputTokens: 80, charsPerToken: 1, imageTokenEstimate: CURSOR_IMAGE_TOKEN_ESTIMATE };
		const prompt = buildCursorPrompt(ctx, options);

		expect(prompt.text).not.toContain("old ");
		expect(prompt.images).toHaveLength(1);
		expect(estimateCursorContextTokens(ctx, options)).toBe(prompt.text.length + CURSOR_IMAGE_TOKEN_ESTIMATE);
	});

	it("budgets transcript history while preserving system prompt and latest user request", () => {
		const ctx: Context = {
			systemPrompt: "Always preserve this system instruction.",
			messages: [
				{ role: "user", content: `old request ${"x".repeat(200)}`, timestamp: 1 },
				makeAssistantMessage(`old answer ${"y".repeat(200)}`, 2),
				{ role: "user", content: "latest request must stay", timestamp: 3 },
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
				{ role: "user", content: `old request ${"x".repeat(3000)}`, timestamp: 1 },
				{ role: "user", content: "recent request", timestamp: 2 },
				{
					role: "toolResult",
					toolCallId: "tc1",
					toolName: "bash",
					content: [{ type: "text", text: "recent tool output" }],
					isError: false,
					timestamp: 3,
				},
				{ role: "user", content: "latest request", timestamp: 4 },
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
				},
				{ role: "user", content: "recent request", timestamp: 2 },
				{ role: "user", content: "latest request", timestamp: 3 },
			],
		};

		const result = buildCursorPrompt(ctx, { maxInputTokens: 1900, charsPerToken: 1 });

		expect(result.text).toContain("User: latest request");
		expect(result.text).toContain("User: recent request");
		expect(result.text).toContain("[Earlier transcript omitted: 1 message to fit Cursor context budget]");
		expect(result.text).not.toContain("large output");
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
			},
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
