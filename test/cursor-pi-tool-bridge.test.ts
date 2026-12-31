import { expect, it, onTestFinished } from "vitest";
import { Type } from "typebox";
import {
	__testUtils,
	buildCursorPiToolBridgeSnapshot,
	resolveCursorPiToolBridgeEnabled,
} from "../src/cursor-pi-tool-bridge.js";
import {
	registerCursorNativeToolDisplayState,
	__testUtils as nativeToolDisplayTestUtils,
} from "../src/cursor-native-tool-display-state.js";
import { createBridgePiHarness, createBuiltinToolInfo, createTestToolInfo } from "./helpers/pi-harness.js";

it.each([
	["disabled", "0", ["external_tool"]],
	["no active tools", undefined, []],
])("does not inject an MCP server when the bridge has %s", async (_case, enabled, active) => {
	const pi = createBridgePiHarness({ active, tools: [createTestToolInfo("external_tool")] });
	const registry = __testUtils.createRegistry(pi, { PI_CURSOR_PI_TOOL_BRIDGE: enabled });
	onTestFinished(() => registry.disposeAll());
	const run = await registry.createRun();

	expect(run.mcpServers).toBeUndefined();
	expect(registry.getHttpServerAddress()).toBeUndefined();
});

it("keeps active third-party tools but excludes the Cursor-owned replay wrapper", () => {
	const schema = Type.Object({ target: Type.String() });
	const pi = createBridgePiHarness({
		active: ["sem_reindex", "cursor"],
		tools: [
			createTestToolInfo("sem_reindex", schema, "Reindex semantic cache"),
			createTestToolInfo("inactive_tool"),
			createTestToolInfo("cursor"),
		],
	});

	expect(buildCursorPiToolBridgeSnapshot(pi).tools.map((tool) => tool.piToolName)).toEqual(["sem_reindex", "cursor"]);
	registerCursorNativeToolDisplayState(pi);
	onTestFinished(() => nativeToolDisplayTestUtils.reset());
	nativeToolDisplayTestUtils.registerNativeToolNameForTests("cursor", pi);

	expect(buildCursorPiToolBridgeSnapshot(pi).tools).toEqual([
		expect.objectContaining({
			piToolName: "sem_reindex",
			mcpToolName: "pi__sem_reindex",
			description: "Reindex semantic cache",
			inputSchema: schema,
		}),
	]);
});

it("only exposes overlapping tools on opt-in, even when edit and write have native replay wrappers", async () => {
	const overlapping = ["read", "bash", "write", "edit", "grep", "find", "ls"];
	const pi = createBridgePiHarness({
		active: [...overlapping, "todo", "sem_reindex", "stay_silent"],
		tools: [
			...overlapping.map((name) => createBuiltinToolInfo(name)),
			createBuiltinToolInfo("todo"),
			createTestToolInfo("sem_reindex"),
			createTestToolInfo("stay_silent"),
		],
	});
	registerCursorNativeToolDisplayState(pi);
	onTestFinished(() => nativeToolDisplayTestUtils.reset());
	nativeToolDisplayTestUtils.registerNativeToolNameForTests("edit", pi);
	nativeToolDisplayTestUtils.registerNativeToolNameForTests("write", pi);

	const env: Record<string, string | undefined> = {};
	const registry = __testUtils.createRegistry(pi, env);
	onTestFinished(() => registry.disposeAll());
	const defaultRun = await registry.createRun();
	expect(defaultRun.snapshot.tools.map((tool) => tool.piToolName)).toEqual(["todo", "sem_reindex"]);

	env["PI_CURSOR_EXPOSE_BUILTIN_TOOLS"] = "1";
	const optInRun = await registry.createRun();
	expect(optInRun.snapshot.tools.map((tool) => tool.piToolName)).toEqual([...overlapping, "todo", "sem_reindex"]);
});

it("distinguishes names that sanitize to the same MCP name and keeps their mapping stable", () => {
	const tools = [createTestToolInfo("tool one"), createTestToolInfo("tool_one")];
	const pi = createBridgePiHarness({ active: tools.map((tool) => tool.name), tools });
	const snapshot = buildCursorPiToolBridgeSnapshot(pi);
	const names = snapshot.tools.map((tool) => tool.mcpToolName);

	expect(names).toEqual(["pi__tool_one", expect.stringMatching(/^pi__tool_one__.+$/)]);
	expect(names.map((name) => snapshot.mcpToolNameToPiToolName.get(name))).toEqual(["tool one", "tool_one"]);
	expect(buildCursorPiToolBridgeSnapshot(pi).piToolNameToMcpToolName).toEqual(snapshot.piToolNameToMcpToolName);
});

it("changes the session reuse signature when an existing MCP tool's input schema changes", () => {
	const tools = [createTestToolInfo("sem_reindex", Type.Object({ target: Type.String() }))];
	const pi = createBridgePiHarness({ active: ["sem_reindex"], tools });
	const registry = __testUtils.createRegistry(pi, {});
	const before = registry.getToolSurfaceSignature();

	tools[0] = createTestToolInfo(
		"sem_reindex",
		Type.Object({ target: Type.String(), force: Type.Optional(Type.Boolean()) }),
	);

	expect(registry.getToolSurfaceSignature()).not.toBe(before);
});

it("defaults the bridge on unless explicitly disabled", () => {
	expect(resolveCursorPiToolBridgeEnabled({})).toBe(true);
	expect(resolveCursorPiToolBridgeEnabled({ PI_CURSOR_PI_TOOL_BRIDGE: "off" })).toBe(false);
});
