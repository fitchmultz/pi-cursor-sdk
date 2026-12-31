import { expect, it, vi } from "vitest";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireSessionCursorAgent } from "../src/cursor-session-agent.js";
import { getCursorSessionScopeSnapshot } from "../src/cursor-session-scope.js";
import { createExtensionCommandContext, makeHarnessModel, makeModel } from "./helpers/pi-harness.js";
import { registerOfflineIndex, useOfflineIndexEntrypoint } from "./helpers/index-entrypoint-fixture.js";
import { asMockSdkAgent } from "./helpers/sdk-fixtures.js";

useOfflineIndexEntrypoint();

type Notify = ReturnType<typeof createExtensionCommandContext>["ui"]["notify"];

it("refreshes the current Cursor agent's filesystem config", async ({ onTestFinished }) => {
	const project = mkdtempDisposableSync(join(tmpdir(), "pi-cursor-refresh-config-"));
	onTestFinished(() => project.remove());
	const pi = await registerOfflineIndex();
	const notify = vi.fn<Notify>();
	const context = createExtensionCommandContext({
		cwd: project.path,
		model: makeModel("composer-2.5"),
		sessionManager: { getSessionFile: () => join(project.path, "session.jsonl") },
		ui: { notify },
	});
	await pi.runSessionStart(context);
	const reload = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
	await acquireSessionCursorAgent({
		scope: getCursorSessionScopeSnapshot(pi),
		apiKey: "test-key",
		agentMode: "agent",
		cwd: project.path,
		modelSelection: { id: "composer-2.5" },
		createAgent: async () => asMockSdkAgent({ reload }),
	});

	await pi.runCommand("cursor-refresh-config", "", context);
	expect(reload).toHaveBeenCalledOnce();
	expect(notify).toHaveBeenCalledWith("Cursor SDK agent config refreshed.", "info");
});

it.each([
	{
		model: makeModel("composer-2.5"),
		message: "No Cursor SDK agent exists yet; config will load on the next Cursor run.",
		level: "warning",
	},
	{
		model: makeHarnessModel("openai", "openai-chat", "gpt-test"),
		message: "Cursor config refresh is available only for Cursor models.",
		level: "info",
	},
])("explains when /cursor-refresh-config cannot run: $message", async ({ model, message, level }) => {
	const pi = await registerOfflineIndex();
	const notify = vi.fn<Notify>();
	const context = createExtensionCommandContext({ model, ui: { notify } });
	await pi.runCommand("cursor-refresh-config", "", context);
	expect(notify).toHaveBeenCalledExactlyOnceWith(message, level);
});
