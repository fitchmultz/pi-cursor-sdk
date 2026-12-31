import { expect, it, vi } from "vitest";
import { registerOfflineIndex, useOfflineIndexEntrypoint } from "./helpers/index-entrypoint-fixture.js";
import { Type } from "typebox";
import {
	canRenderCursorToolNatively,
	isCursorNativeToolDisplayRuntimeEnabled,
} from "../src/cursor-native-tool-display-state.js";
import { buildCursorPiToolBridgeSnapshot } from "../src/cursor-pi-tool-bridge.js";
import { CURSOR_ASK_QUESTION_TOOL_NAME } from "../src/cursor-question-tool.js";
import { createBuiltinToolInfo, createTestToolInfo, makeHarnessModel, makeModel } from "./helpers/pi-harness.js";
import { createExtensionPi, createExtensionPiWithOptions } from "./helpers/index-extension-test-kit.js";

useOfflineIndexEntrypoint();

const nonCursor = makeHarnessModel("openai-codex", "openai-codex-responses", "gpt-5.5");
const cursor = makeModel("composer-2.5");
const replayOnly = ["grep", "find", "ls", "cursor"];

it.each(["other", "unknown"] as const)(
	"defers native replay until a Cursor model is available (%s)",
	async (initial) => {
		vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
		vi.stubEnv("PI_CURSOR_ASK_QUESTION", "1");
		const pi = createExtensionPi();
		pi.getAllTools.mockImplementationOnce(() => {
			throw new Error("registry is not available on extension load");
		});
		await registerOfflineIndex(pi);
		const names = () => pi._tools.map(({ name }) => name);
		expect(names()).not.toContain("cursor");
		expect(pi.getAllTools).not.toHaveBeenCalled();
		pi.getAllTools.mockReset();
		await pi.runSessionStart({ model: initial === "other" ? nonCursor : undefined });
		expect(names()).not.toContain("cursor");

		if (initial === "other") {
			await pi.runModelSelect(cursor);
		} else {
			await pi.runBeforeAgentStart({ model: cursor });
		}
		expect(names()).toEqual(expect.arrayContaining(replayOnly));
		expect(pi._activeToolNames()).toEqual(["read", "bash", "edit", "write", CURSOR_ASK_QUESTION_TOOL_NAME]);
		pi.setActiveTools(["read", "bash", "edit", "write"]);
		await pi.runTurnStart({ model: cursor });
		expect(pi._activeToolNames()).toEqual(["read", "bash", "edit", "write", CURSOR_ASK_QUESTION_TOOL_NAME]);
		await pi.runModelSelect(nonCursor);
		expect(pi._activeToolNames()).toEqual(["read", "bash", "edit", "write"]);
	},
);

it.each([{ loadout: ["read"] }, { loadout: [] }])(
	"preserves the restricted Pi loadout $loadout during native replay setup",
	async ({ loadout }) => {
		vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
		vi.stubEnv("PI_CURSOR_ASK_QUESTION", loadout.length === 0 ? "1" : "0");
		const pi = await registerOfflineIndex(createExtensionPiWithOptions({ activeTools: loadout }));
		await pi.runSessionStart();
		await pi.runBeforeAgentStart();
		await pi.runTurnStart();
		expect(pi._activeToolNames()).toEqual(loadout);
		expect(buildCursorPiToolBridgeSnapshot(pi).tools.every(({ piToolName }) => loadout.includes(piToolName))).toBe(
			true,
		);
	},
);

it.each([
	{ mode: "json" as const, replay: true },
	{ mode: "rpc" as const, replay: true },
	{ mode: "print" as const, replay: false },
])("registers replay in $mode mode only when the host shows tool events", async ({ mode, replay }) => {
	const pi = await registerOfflineIndex();
	await pi.runSessionStart({ mode, hasUI: false });
	expect(pi._tools.some(({ name }) => name === "cursor")).toBe(replay);
	expect(pi._activeToolNames()).toEqual(["read", "bash", "edit", "write"]);
});

it("turns replay off in print mode without rewriting the active tools", async () => {
	const pi = await registerOfflineIndex();
	await pi.runSessionStart({ mode: "json", hasUI: false });
	pi.setActiveTools(["grep"]);
	for (const [mode, replay] of [
		["print", false],
		["json", true],
	] as const) {
		await pi.runTurnStart({ mode, hasUI: false });
		expect(isCursorNativeToolDisplayRuntimeEnabled()).toBe(replay);
		expect(pi._activeToolNames()).toEqual(["grep"]);
	}
});

it.each(["PI_CURSOR_NATIVE_TOOL_DISPLAY", "PI_CURSOR_REGISTER_NATIVE_TOOLS"])(
	"honors %s=0 at registration",
	async (disabledEnv) => {
		vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
		vi.stubEnv(disabledEnv, "0");
		const pi = await registerOfflineIndex();
		await pi.runSessionStart();
		expect(pi._tools.some(({ name }) => replayOnly.includes(name))).toBe(false);
		expect(canRenderCursorToolNatively("read")).toBe(false);
	},
);

it("warns once for conflicting native Cursor tool wrappers across turn lifecycle hooks", async () => {
	vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
	const notify = vi.fn<(message: string, level?: "info" | "warning" | "error") => void>();
	const ui = { notify, setStatus: vi.fn<(key: string, text: string | undefined) => void>() };
	const pi = createExtensionPi([
		{
			...createTestToolInfo("read", Type.Object({}), "hashline read"),
			sourceInfo: {
				source: "package",
				path: "/opt/homebrew/lib/node_modules/pi-hashline-edit/index.ts",
				scope: "user",
				origin: "package",
			},
		},
		createBuiltinToolInfo("bash"),
		createBuiltinToolInfo("grep"),
		createBuiltinToolInfo("find"),
		createBuiltinToolInfo("ls"),
		createBuiltinToolInfo("edit"),
		createBuiltinToolInfo("write"),
	]);
	await registerOfflineIndex(pi);

	await pi.runSessionStart({ ui });
	await pi.runBeforeAgentStart({ ui });
	await pi.runTurnStart({ ui });
	await pi.runModelSelect(makeModel("composer-2.5"), { ui });

	expect(pi._tools.map(({ name }) => name)).not.toContain("read");
	expect(pi._tools.map(({ name }) => name)).toEqual(expect.arrayContaining(["bash", ...replayOnly]));
	expect(notify).toHaveBeenCalledTimes(1);
	expect(notify).toHaveBeenCalledWith(expect.stringContaining("Cursor native tool replay skipped for read"), "warning");
});
