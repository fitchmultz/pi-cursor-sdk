import { describe, it, expect } from "vitest";
import {
	collectEvents,
	getDoneEvent,
	makeContext,
	makeModel,
	emitCompletedSdkToolCall,
	createExtensionTestContext,
} from "./helpers/cursor-provider-harness.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import {
	installReplayTestState,
	mockReplayRun,
	registerReplayTools,
	replayToolTurn,
} from "./helpers/cursor-provider-replay-fixtures.js";

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { required } from "./helpers/required.js";

describe("streamCursor native replay file mutations", () => {
	installReplayTestState();

	it.each([
		{ label: "path-only edit", name: "edit", args: {}, expectedName: "cursor", variant: "activity" },
		{ label: "path-only write", name: "write", args: {}, expectedName: "cursor", variant: "activity" },
		{
			label: "StrReplace",
			name: "StrReplace",
			args: { old_string: "old\n", new_string: "new\n" },
			expectedName: "edit",
			variant: "nativeEdit",
		},
		{
			label: "write with content",
			name: "write",
			args: { content: "new\n" },
			expectedName: "write",
			variant: "nativeWrite",
		},
	])("displays $label without mutating the file", async ({ name, args, expectedName, variant }) => {
		const tools = await registerReplayTools();
		const dir = mkdtempSync(join(tmpdir(), "cursor-mutation-replay-"));
		try {
			const path = join(dir, "recorded.txt");
			writeFileSync(path, "old\n");
			const value =
				name === "write"
					? { linesCreated: 1, fileSize: 4, ...("content" in args && { fileContentAfterWrite: args.content }) }
					: { linesAdded: 1, linesRemoved: 1, diffString: "@@ -1 +1 @@\n-old\n+new" };
			const run = mockReplayRun((emit) =>
				emitCompletedSdkToolCall(emit, {
					callId: "mutation",
					name,
					args: { path, ...args },
					value,
				}),
			);
			const context = makeContext();
			const first = getDoneEvent(await collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" })));
			expect(first.reason).toBe("toolUse");
			const { call, result } = await replayToolTurn(context, first.message, tools);
			const displayPath = path.replace(/\\/g, "/");
			expect(call.name).toBe(expectedName);
			const edits = [{ oldText: "old\n", newText: "new\n" }];
			const diff: unknown = expect.stringContaining("-old");
			let expectedArgs: Record<string, unknown>;
			let expectedDetails: Record<string, unknown>;
			if (expectedName === "cursor") {
				expectedArgs = { activityTitle: `Cursor ${name}` };
				expectedDetails = { sourceToolName: name };
			} else if (expectedName === "edit") {
				expectedArgs = { edits };
				expectedDetails = { diff };
			} else {
				expectedArgs = { content: "new\n" };
				expectedDetails = { fileContentAfterWrite: "new\n" };
			}
			expect(call.arguments).toMatchObject({ path: displayPath, ...expectedArgs });
			expect(result.details).toMatchObject({ variant, ...expectedDetails });
			expect(readFileSync(path, "utf8")).toBe("old\n");

			run.finish("Done.");
			expect(getDoneEvent(await collectEvents(streamCursor(makeModel(), context, { apiKey: "test-key" }))).reason).toBe(
				"stop",
			);

			// A stale replay ID must never fall through to a real Pi mutation.
			const mutation = name === "write" ? "write" : "edit";
			const tool = required(tools.find((candidate) => candidate.name === mutation));
			const mutationArgs = mutation === "write" ? { path, content: "new\n" } : { path, edits };
			await expect(
				tool.execute(call.id, mutationArgs, undefined, undefined, createExtensionTestContext()),
			).rejects.toThrow("replay-only call does not execute work");
			expect(readFileSync(path, "utf8")).toBe("old\n");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
