import { describe, expect, it } from "vitest";
import { buildCursorPiToolBridgeSnapshot } from "../src/cursor-pi-tool-bridge.js";
import { buildCursorToolManifestText, resolveCursorToolManifestEnabled } from "../src/cursor-tool-manifest.js";
import { createBridgePiHarness, createTestToolInfo } from "./helpers/pi-harness.js";

describe("Cursor tool manifest", () => {
	const bridgeSnapshot = buildCursorPiToolBridgeSnapshot(
		createBridgePiHarness({
			active: ["external_tool"],
			tools: [createTestToolInfo("external_tool")],
		}),
	);

	it("advertises callable bridge names and identifies replay IDs as display-only", () => {
		const text = buildCursorToolManifestText({ bridgeSnapshot });
		expect(text).toContain("Cursor host/MCP");
		expect(text).toContain("Pi tool toggles affect pi tools/bridge exposure only");
		expect(text).toContain("call exposed pi__* MCP names (pi__external_tool)");
		expect(text).toContain("Not callable: cursor-replay-*");
	});

	it("omits Pi bridge guidance when disabled without suppressing the host/MCP surface", () => {
		const text = buildCursorToolManifestText({ bridgeSnapshot, includePiBridgeGuidance: false });
		expect(text).toContain("Cursor host/MCP");
		expect(text).not.toContain("Pi bridge:");
		expect(text).not.toContain("pi__external_tool");
	});

	it("distinguishes a disabled bridge from an enabled bridge with no exposed tools", () => {
		expect(buildCursorToolManifestText({ piBridgeEnabled: false })).toContain("Pi bridge: disabled");
		expect(buildCursorToolManifestText()).toContain("no pi__* tools exposed");
	});

	it("describes MCP-only without advertising native host tools", () => {
		const text = buildCursorToolManifestText({ nativeToolsEnabled: false });
		expect(text).toContain("Cursor native tools (including task/subagents): disabled");
		expect(text).toContain("configured MCP depends on Cursor settings");
		expect(text).not.toContain("read/shell/search/edit/write");
	});

	it("defaults the manifest on and honors the documented opt-out", () => {
		expect(resolveCursorToolManifestEnabled({})).toBe(true);
		expect(resolveCursorToolManifestEnabled({ PI_CURSOR_TOOL_MANIFEST: "0" })).toBe(false);
	});
});
