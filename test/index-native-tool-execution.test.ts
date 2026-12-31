import { beforeEach, expect, it, vi } from "vitest";
import { registerOfflineIndex, useOfflineIndexEntrypoint } from "./helpers/index-entrypoint-fixture.js";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Component, stripTerminalSequences } from "@earendil-works/pi-tui";
import {
	createEditToolDefinition,
	createReadToolDefinition,
	createWriteToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
	getCursorNativeToolDisplayState,
	recordCursorNativeToolDisplay,
} from "../src/cursor-native-tool-display-state.js";
import { createExtensionPi, nativeToolDisplayTestUtils } from "./helpers/index-extension-test-kit.js";
import {
	createExtensionTestContext,
	getHarnessRegisteredTool,
	makeHarnessModel,
	makeModel,
} from "./helpers/pi-harness.js";
import { createRenderContext, createRenderTheme, type HarnessRenderContext } from "./helpers/render-fixtures.js";

useOfflineIndexEntrypoint();
beforeEach(() => {
	vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
});

it("updates registered native Cursor tool wrappers to the latest pi session cwd", async () => {
	const firstDir = mkdtempSync(join(tmpdir(), "pi-cursor-native-cwd-first-"));
	const secondDir = mkdtempSync(join(tmpdir(), "pi-cursor-native-cwd-second-"));
	try {
		writeFileSync(join(firstDir, "session-file.txt"), "from first cwd\n");
		writeFileSync(join(secondDir, "session-file.txt"), "from second cwd\n");
		const pi = await registerOfflineIndex();
		await pi.runSessionStart({ cwd: firstDir });
		const firstRead = getHarnessRegisteredTool(pi._tools, "read");
		const firstResult = await firstRead.execute(
			"ordinary-first-read",
			{ path: "session-file.txt" },
			undefined,
			undefined,
			createExtensionTestContext({ cwd: firstDir }),
		);
		expect(firstResult.content).toEqual([{ type: "text", text: "from first cwd\n" }]);
		await pi.runSessionStart({ cwd: secondDir });

		const readTool = getHarnessRegisteredTool(pi._tools, "read");
		const result = await readTool.execute(
			"ordinary-read",
			{ path: "session-file.txt" },
			undefined,
			undefined,
			createExtensionTestContext({ cwd: secondDir }),
		);
		expect(result.content).toEqual([{ type: "text", text: "from second cwd\n" }]);
	} finally {
		rmSync(firstDir, { recursive: true, force: true });
		rmSync(secondDir, { recursive: true, force: true });
	}
});

it("registered native Cursor tool wrappers return recorded Cursor results without executing built-ins", async () => {
	const pi = await registerOfflineIndex();
	await pi.runSessionStart();

	recordCursorNativeToolDisplay({
		id: "cursor-tool-1",
		toolName: "read",
		args: { path: "README.md" },
		result: { content: [{ type: "text", text: "# pi-cursor-sdk" }] },
		isError: false,
	});

	const readTool = getHarnessRegisteredTool(pi._tools, "read");
	const result = await readTool.execute(
		"cursor-tool-1",
		{ path: "README.md" },
		undefined,
		undefined,
		createExtensionTestContext(),
	);

	expect(result).toEqual({
		content: [{ type: "text", text: "# pi-cursor-sdk" }],
		details: undefined,
		terminate: true,
	});
});

it("preserves another binding's overwritten Cursor replay result while removing a shut-down binding's own results", async () => {
	const [owner, sibling] = [createExtensionPi(), createExtensionPi()];
	for (const pi of [owner, sibling]) {
		await registerOfflineIndex(pi);
		await pi.runSessionStart();
	}
	const record = (pi: object, id: string, text: string) =>
		recordCursorNativeToolDisplay(
			{
				id,
				toolName: "read",
				args: { path: "README.md" },
				result: { content: [{ type: "text", text }] },
				isError: false,
			},
			getCursorNativeToolDisplayState(pi),
		);
	expect(record(sibling, "cursor-replay-1-1-tool-1", "old sibling result")).toBe(true);
	expect(record(owner, "cursor-replay-1-1-tool-1", "owner result")).toBe(true);
	expect(record(sibling, "cursor-replay-1-2-tool-1", "sibling result")).toBe(true);

	await sibling.runSessionShutdown({ reason: "quit" });

	expect(nativeToolDisplayTestUtils.nativeToolResultCount()).toBe(1);
	const readTool = getHarnessRegisteredTool(owner._tools, "read");
	await expect(
		readTool.execute(
			"cursor-replay-1-1-tool-1",
			{ path: "README.md" },
			undefined,
			undefined,
			createExtensionTestContext(),
		),
	).resolves.toMatchObject({ content: [{ type: "text", text: "owner result" }] });
});

it("registered native Cursor tool wrappers replay recorded Cursor errors as tool errors", async () => {
	const pi = await registerOfflineIndex();
	await pi.runSessionStart();

	recordCursorNativeToolDisplay({
		id: "cursor-tool-error",
		toolName: "bash",
		args: { command: "exit 7" },
		result: { content: [{ type: "text", text: "Command exited with code 7" }] },
		isError: true,
	});

	const bashTool = getHarnessRegisteredTool(pi._tools, "bash");
	await expect(
		bashTool.execute("cursor-tool-error", { command: "exit 7" }, undefined, undefined, createExtensionTestContext()),
	).rejects.toThrow("Command exited with code 7");
});

it("core native Cursor wrappers delegate ordinary non-Cursor execution and rendering after model switch", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-cursor-native-cross-model-"));
	try {
		writeFileSync(join(dir, "input.txt"), "before\n");
		const pi = await registerOfflineIndex();
		await pi.runSessionStart({ cwd: dir, model: makeModel("composer-2.5") });
		await pi.runModelSelect(makeHarnessModel("openai-codex", "openai-codex-responses", "gpt-5.5"), { cwd: dir });

		expect(pi._activeToolNames()).toEqual(["read", "bash", "edit", "write"]);

		const context = createExtensionTestContext({
			cwd: dir,
			model: makeHarnessModel("openai-codex", "openai-codex-responses", "gpt-5.5"),
		});
		const readTool = getHarnessRegisteredTool(pi._tools, "read");
		const bashTool = getHarnessRegisteredTool(pi._tools, "bash");
		const editTool = getHarnessRegisteredTool(pi._tools, "edit");
		const writeTool = getHarnessRegisteredTool(pi._tools, "write");

		await expect(
			readTool.execute("ordinary-read", { path: "input.txt" }, undefined, undefined, context),
		).resolves.toMatchObject({
			content: [{ type: "text", text: "before\n" }],
		});
		const bashResult = await bashTool.execute("ordinary-bash", { command: "printf ok" }, undefined, undefined, context);
		expect(bashResult.content.map((entry) => (entry.type === "text" ? entry.text : "")).join("\n")).toContain("ok");
		await writeTool.execute(
			"ordinary-write",
			{ path: "created.txt", content: "created\n" },
			undefined,
			undefined,
			context,
		);
		expect(readFileSync(join(dir, "created.txt"), "utf8")).toBe("created\n");
		await editTool.execute(
			"ordinary-edit",
			{ path: "input.txt", edits: [{ oldText: "before\n", newText: "after\n" }] },
			undefined,
			undefined,
			context,
		);
		expect(readFileSync(join(dir, "input.txt"), "utf8")).toBe("after\n");

		const theme = createRenderTheme({ bg: (_style: string, text: string) => text });
		const emptyState: Record<string, never> = {};
		const renderCall = <TArgs extends Record<string, unknown>>(
			tool: {
				renderCall?:
					| ((
							args: TArgs,
							theme: ReturnType<typeof createRenderTheme>,
							context: Omit<HarnessRenderContext, "args" | "state"> & {
								args: TArgs;
								state: Record<string, never>;
							},
					  ) => Component)
					| undefined;
			},
			args: TArgs,
		) =>
			stripTerminalSequences(
				tool
					.renderCall?.(args, theme, {
						...createRenderContext({ isPartial: false, toolCallId: "ordinary-tool-call" }),
						state: emptyState,
						args,
					})
					.render(120)
					.join("\n") ?? "",
			);
		expect(renderCall(readTool, { path: "input.txt" })).toBe(
			renderCall(createReadToolDefinition(dir), { path: "input.txt" }),
		);
		const editArgs = { path: "input.txt", edits: [{ oldText: "after\n", newText: "again\n" }] };
		expect(renderCall(editTool, editArgs)).toBe(renderCall(createEditToolDefinition(dir), editArgs));
		expect(renderCall(writeTool, { path: "created.txt", content: "created\n" })).toBe(
			renderCall(createWriteToolDefinition(dir), { path: "created.txt", content: "created\n" }),
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

it("re-registers bash wrappers after the session registry falls back to builtins", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-cursor-replay-reregister-"));
	const markerPath = join(dir, "marker.txt");
	try {
		writeFileSync(markerPath, "");
		const pi = await registerOfflineIndex();
		await pi.runSessionStart({ cwd: dir });

		const kept = pi._tools.filter(
			(tool) => !["read", "bash", "edit", "write", "grep", "find", "ls", "cursor"].includes(tool.name),
		);
		pi._tools.length = 0;
		pi._tools.push(...kept);

		await pi.runSessionStart({ cwd: dir });

		const bashTool = getHarnessRegisteredTool(pi._tools, "bash");
		await expect(
			bashTool.execute(
				"cursor-replay-2-1-tool-1",
				{ command: `printf 'B\\n' >> marker.txt` },
				undefined,
				undefined,
				createExtensionTestContext({ cwd: dir }),
			),
		).rejects.toThrow("replay-only call does not execute work");
		expect(readFileSync(markerPath, "utf-8")).toBe("");

		recordCursorNativeToolDisplay({
			id: "cursor-replay-2-1-tool-2",
			toolName: "bash",
			args: { command: "printf recorded" },
			result: { content: [{ type: "text", text: "recorded" }] },
			isError: false,
		});
		const recorded = await bashTool.execute(
			"cursor-replay-2-1-tool-2",
			{ command: `printf 'B\\n' >> marker.txt` },
			undefined,
			undefined,
			createExtensionTestContext({ cwd: dir }),
		);
		expect(recorded.content).toEqual([{ type: "text", text: "recorded" }]);
		expect(readFileSync(markerPath, "utf-8")).toBe("");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
