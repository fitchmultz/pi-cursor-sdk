import { afterEach, describe, expect, it, vi } from "vitest";
import {
	__testUtils as cleanupTestUtils,
	CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE,
} from "../src/cursor-session-agent-cleanup.js";
import { createCursorStateControlsHarness, setupCursorStateTestEnv } from "./helpers/cursor-state-controls-harness.js";
import { createTestToolInfo } from "./helpers/tool-fixtures.js";

describe("Cursor state utility commands", () => {
	setupCursorStateTestEnv("pi-cursor-state-commands-");

	afterEach(() => {
		cleanupTestUtils.reset();
	});

	it("reports enabled bridge, setting sources, and builtin tool exposure through /cursor-tools", async () => {
		vi.stubEnv("PI_CURSOR_PI_TOOL_BRIDGE", "1");
		vi.stubEnv("PI_CURSOR_SETTING_SOURCES", "none");
		vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "0");
		const { pi, ctx, notify } = createCursorStateControlsHarness({
			activeTools: ["custom_bridge_tool", "read"],
			initialTools: [
				createTestToolInfo("custom_bridge_tool", undefined, "Custom bridge tool"),
				createTestToolInfo("read"),
			],
		});

		await pi.runCommand("cursor-tools", "", { ui: ctx.ui, hasUI: true });
		const report = notify.mock.calls[0]?.[0];
		expect(report).toContain("PI_CURSOR_PI_TOOL_BRIDGE: enabled");
		expect(report).toContain("PI_CURSOR_SETTING_SOURCES: none (effective: none)");
		expect(report).toContain("Pi bridge exposure eligibility: pi__custom_bridge_tool.");

		vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "1");
		await pi.runCommand("cursor-tools", "", { ui: ctx.ui, hasUI: true });
		expect(notify).toHaveBeenLastCalledWith(
			expect.stringContaining("Pi bridge exposure eligibility: pi__custom_bridge_tool, pi__read."),
			"info",
		);
	});

	it("reports disabled bridge and manifest through /cursor-tools", async () => {
		vi.stubEnv("PI_CURSOR_PI_TOOL_BRIDGE", "0");
		vi.stubEnv("PI_CURSOR_TOOL_MANIFEST", "0");
		vi.stubEnv("PI_CURSOR_SETTING_SOURCES", "project");
		const { pi, ctx, notify } = createCursorStateControlsHarness();

		await pi.runCommand("cursor-tools", "", { ui: ctx.ui, hasUI: true });
		const report = notify.mock.calls[0]?.[0];
		expect(report).toContain("PI_CURSOR_PI_TOOL_BRIDGE: disabled");
		expect(report).toContain("Pi bridge: disabled (PI_CURSOR_PI_TOOL_BRIDGE=0).");
		expect(report).toContain("PI_CURSOR_TOOL_MANIFEST: disabled");
		expect(report).toContain("PI_CURSOR_SETTING_SOURCES: project (effective: project)");
	});

	it("writes /cursor-tools to stderr when UI is unavailable", async () => {
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			const { pi } = createCursorStateControlsHarness();
			await pi.runCommand("cursor-tools", "", { hasUI: false });

			expect(stderr).toHaveBeenCalledWith(
				expect.stringMatching(/^Cursor tool surfaces \(current registry snapshot; not a live run\):.*\n$/s),
			);
			expect(stdout).not.toHaveBeenCalled();
		} finally {
			stdout.mockRestore();
			stderr.mockRestore();
		}
	});

	it.each([
		["", "No recorded superseded local Cursor SDK agents are cleanup-eligible.", "info", { action: "dry-run" }],
		[
			"--dry-run",
			"No recorded superseded local Cursor SDK agents are cleanup-eligible.",
			"info",
			{ action: "dry-run" },
		],
		[
			"--yes",
			"No recorded superseded local Cursor SDK agents to delete.",
			"info",
			{ action: "delete", phase: "result", deletedAgentIds: [] },
		],
	] as const)(
		"registered local cleanup %s ignores unrelated invalid runtime config",
		async (args, message, level, ledger) => {
			const deleteAgent =
				vi.fn<NonNullable<NonNullable<Parameters<typeof cleanupTestUtils.setSdkOperations>[0]>["delete"]>>();
			cleanupTestUtils.setSdkOperations({ delete: deleteAgent });
			vi.stubEnv("PI_CURSOR_RUNTIME", "invalid-unrelated-runtime");

			const { pi, notify, runCommand } = createCursorStateControlsHarness();
			await runCommand("cursor-local-resume-cleanup", args);

			expect(notify).toHaveBeenCalledWith(message, level);
			expect(pi.appendEntry).toHaveBeenCalledOnce();
			expect(pi.appendEntry).toHaveBeenCalledWith(
				CURSOR_SESSION_AGENT_CLEANUP_ENTRY_TYPE,
				expect.objectContaining({ ...ledger, runtime: "local", candidateAgentIds: [] }),
			);
			expect(deleteAgent).not.toHaveBeenCalled();
		},
	);

	it.each(["--help", "--invalid"] as const)(
		"registered local cleanup %s rejects invalid arguments while ignoring unrelated invalid runtime config",
		async (args) => {
			const deleteAgent =
				vi.fn<NonNullable<NonNullable<Parameters<typeof cleanupTestUtils.setSdkOperations>[0]>["delete"]>>();
			cleanupTestUtils.setSdkOperations({ delete: deleteAgent });
			vi.stubEnv("PI_CURSOR_RUNTIME", "invalid-unrelated-runtime");

			const { pi, notify, runCommand } = createCursorStateControlsHarness();
			await runCommand("cursor-local-resume-cleanup", args);

			expect(notify).toHaveBeenCalledWith(
				"Invalid Cursor local resume cleanup arguments. Usage: /cursor-local-resume-cleanup [--dry-run|--yes]",
				"error",
			);
			expect(pi.appendEntry).not.toHaveBeenCalled();
			expect(deleteAgent).not.toHaveBeenCalled();
		},
	);
});
