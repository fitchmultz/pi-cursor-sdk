import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { stripTerminalSequences, Text } from "@earendil-works/pi-tui";
import { createReadToolDefinition, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { registerNativeCursorTool, wrapNativeCursorTool } from "../src/cursor-native-tool-display-tools.js";
import { getCursorNativeToolDisplayState } from "../src/cursor-native-tool-display-state.js";
import { buildCursorPiBridgeToolCallId } from "../src/cursor-pi-tool-bridge-constants.js";
import { createExtensionTestContext, createPiHarness, getHarnessRegisteredTool } from "./helpers/pi-harness.js";
import { createRenderContext, createRenderOptions, createRenderTheme } from "./helpers/render-fixtures.js";

function wideSolidPng(): Buffer {
	const chunk = (type: string, data: Buffer) => {
		const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
		const header = Buffer.alloc(4);
		header.writeUInt32BE(data.length);
		const checksum = Buffer.alloc(4);
		checksum.writeUInt32BE(crc32(body));
		return Buffer.concat([header, body, checksum]);
	};
	const width = 2001; // Just past Pi's resize threshold, with only one row to encode.
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(1, 4);
	ihdr[8] = 8; // Bits per channel; the zero color type selects grayscale.
	return Buffer.concat([
		Buffer.from("89504e470d0a1a0a", "hex"),
		chunk("IHDR", ihdr),
		chunk("IDAT", deflateSync(Buffer.alloc(1 + width))), // Filter byte, then black pixels.
		chunk("IEND", Buffer.alloc(0)),
	]);
}

describe("wrapNativeCursorTool", () => {
	it("respects Pi's image resizing setting for bridged reads", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "cursor-bridge-image-"));
		onTestFinished(() => rm(cwd, { recursive: true, force: true }));
		const path = join(cwd, "wide.png");
		await writeFile(path, wideSolidPng());
		const pi = createPiHarness();
		const ctx = createExtensionTestContext({ cwd });
		const expectedUnresized = await createReadToolDefinition(cwd, { autoResizeImages: false }).execute(
			"direct-unresized",
			{ path },
			undefined,
			undefined,
			ctx,
		);
		const expectedResized = await createReadToolDefinition(cwd, { autoResizeImages: true }).execute(
			"direct-resized",
			{ path },
			undefined,
			undefined,
			ctx,
		);
		expect(expectedResized.content).not.toEqual(expectedUnresized.content);

		pi.getSettings.mockReturnValue({ images: { autoResize: false } });
		registerNativeCursorTool(pi, "read", () => cwd, getCursorNativeToolDisplayState());
		const read = getHarnessRegisteredTool(pi._tools, "read");
		const execute = () =>
			read.execute(buildCursorPiBridgeToolCallId(randomUUID(), 1), { path }, undefined, undefined, ctx);
		expect((await execute()).content).toEqual(expectedUnresized.content);
		pi.getSettings.mockReturnValue({ images: { autoResize: true } });
		expect((await execute()).content).toEqual(expectedResized.content);
	});

	it.skipIf(process.platform === "win32").each([false, true])(
		"runs bridged bash with Pi's chosen shell and command prefix (tilde: %s)",
		async (tilde) => {
			const cwd = await mkdtemp(join(tmpdir(), "cursor-bridge-shell-"));
			onTestFinished(() => rm(cwd, { recursive: true, force: true }));
			const shellPath = join(cwd, "configured-shell");
			await writeFile(shellPath, '#!/bin/sh\nexport CURSOR_TEST_SHELL=chosen\nexec /bin/sh "$@"\n', { mode: 0o700 });
			const pi = createPiHarness();
			if (tilde) {
				vi.stubEnv("HOME", cwd);
			}
			try {
				pi.getSettings.mockReturnValue({
					shellPath: tilde ? "~/configured-shell" : shellPath,
					shellCommandPrefix: "export CURSOR_TEST_PREFIX=applied;",
				});
				registerNativeCursorTool(pi, "bash", () => cwd, getCursorNativeToolDisplayState());

				const tool = getHarnessRegisteredTool(pi._tools, "bash");
				const result = await tool.execute(
					buildCursorPiBridgeToolCallId(randomUUID(), 1),
					{ command: 'printf "%s/%s" "$CURSOR_TEST_SHELL" "$CURSOR_TEST_PREFIX"' },
					undefined,
					undefined,
					createExtensionTestContext({ cwd }),
				);
				expect(result.content).toEqual([{ type: "text", text: "chosen/applied" }]);
			} finally {
				if (tilde) {
					vi.unstubAllEnvs();
				}
			}
		},
	);

	it("does not use Cursor replay rendering for ordinary pi edit toolCallIds", () => {
		const parameters = Type.Object({});
		type EditToolDefinition = ToolDefinition<typeof parameters, unknown, unknown>;
		const delegateRenderResult = vi.fn<NonNullable<EditToolDefinition["renderResult"]>>(
			() => new Text("pi edit", 0, 0),
		);
		const definition: EditToolDefinition = {
			name: "edit",
			label: "edit",
			description: "edit",
			parameters,
			execute: vi.fn<() => Promise<{ content: never[]; details: undefined }>>(async () => ({
				content: [],
				details: undefined,
			})),
			renderResult: delegateRenderResult,
		};
		const wrapped = wrapNativeCursorTool(definition, () => definition, getCursorNativeToolDisplayState());
		const theme = createRenderTheme();

		const rendered = wrapped.renderResult?.(
			{
				content: [{ type: "text", text: "edit src/foo.ts" }],
				details: {
					variant: "nativeEdit",
					path: "src/foo.ts",
					diffString: "--- a\n+++ b\n",
					linesAdded: 1,
					linesRemoved: 1,
				},
			},
			createRenderOptions(),
			theme,
			createRenderContext({ isError: false, toolCallId: "ordinary-edit-1" }),
		);

		expect(rendered?.render(120).map(stripTerminalSequences).join("\n").trimEnd()).toBe("pi edit");
		expect(delegateRenderResult).toHaveBeenCalledOnce();
	});
});
