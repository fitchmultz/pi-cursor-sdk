import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Agent, AgentOptions, SDKAgent } from "@cursor/sdk";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireSessionCursorAgent, __testUtils as pool } from "../src/cursor-session-agent.js";
import { registerCursorSessionScope, __testUtils as scope } from "../src/cursor-session-scope.js";
import { registerCursorSessionAgentResume, __testUtils as resume } from "../src/cursor-session-agent-resume.js";
import { createPiHarness, makeAssistantMessage, makeContext } from "./helpers/pi-harness.js";
import { installCursorSessionStoreMock } from "./helpers/cursor-session-store.js";
import { asMockSdkAgent } from "./helpers/sdk-fixtures.js";
import { required } from "./helpers/required.js";

function agent(agentId: string): SDKAgent {
	return asMockSdkAgent({ agentId, [Symbol.asyncDispose]: vi.fn<() => Promise<void>>().mockResolvedValue(undefined) });
}
function params(cwd = "/tmp/project") {
	const createAgent = vi
		.fn<(options?: AgentOptions) => Promise<SDKAgent>>()
		.mockImplementation(async () => agent(`agent-created-${createAgent.mock.calls.length}`));
	return {
		apiKey: "test-key",
		cwd,
		agentMode: "agent" as const,
		modelSelection: { id: "fixture" },
		createAgent,
		resumeAgent: vi.fn<typeof Agent.resume>().mockImplementation(async (id) => agent(id)),
		localResume: true,
	};
}

describe("local conversation policy compatibility", () => {
	beforeEach(async () => {
		installCursorSessionStoreMock();
		await pool.disposeAllSessionCursorAgents();
		scope.reset();
		resume.reset();
		scope.set("/tmp/project", "/tmp/sessions/native-tools.jsonl");
	});

	it("keeps default bytes, replaces on policy switches, and reuses the same MCP-only policy", async () => {
		const base = params();
		const plain = await acquireSessionCursorAgent(base);
		const enabled = await acquireSessionCursorAgent({ ...base, nativeToolsEnabled: true });
		expect(enabled.agent).toBe(plain.agent);
		assert.isDefined(base.createAgent.mock.calls[0]);
		expect(base.createAgent.mock.calls[0][0]).not.toHaveProperty("tools");
		void plain.commitSend(makeContext(), true);
		const restricted = await acquireSessionCursorAgent({ ...base, nativeToolsEnabled: false });
		expect(plain.agent[Symbol.asyncDispose]).toHaveBeenCalledOnce();
		expect(restricted.poolKey).toBe(`${plain.poolKey}\0tools:mcp-only`);
		expect(restricted.sendState.bootstrapped).toBe(false);
		expect(base.createAgent.mock.calls[1]?.[0]?.tools).toEqual(["mcp"]);
		const reused = await acquireSessionCursorAgent({ ...base, nativeToolsEnabled: false });
		expect(reused.agent).toBe(restricted.agent);
		const restored = await acquireSessionCursorAgent(base);
		expect(restricted.agent[Symbol.asyncDispose]).toHaveBeenCalledOnce();
		expect(restored.poolKey).toBe(plain.poolKey);
		assert.isDefined(base.createAgent.mock.calls[2]);
		expect(base.createAgent.mock.calls[2][0]).not.toHaveProperty("tools");
	});

	it.each([
		{ nativeToolsEnabled: false, sandboxEnabled: undefined },
		{ nativeToolsEnabled: true, sandboxEnabled: undefined },
		{ nativeToolsEnabled: true, sandboxEnabled: false },
	])(
		"resumes matching tools=$nativeToolsEnabled sandbox=$sandboxEnabled from real JSONL, refusing a policy change",
		async ({ nativeToolsEnabled, sandboxEnabled }) => {
			const root = mkdtempSync(join(tmpdir(), "cursor-native-policy-"));
			const base = params(root);
			const options = { ...base, nativeToolsEnabled, localSafety: { sandboxEnabled } };
			try {
				let manager = SessionManager.create(root, join(root, "sessions"));
				const pi = createPiHarness();
				pi.appendEntry.mockImplementation((type, data) => {
					manager.appendCustomEntry(type, data);
				});
				registerCursorSessionScope(pi);
				registerCursorSessionAgentResume(pi);
				const context = () => ({
					cwd: root,
					sessionManager: {
						getSessionFile: () => manager.getSessionFile(),
						getSessionId: () => manager.getSessionId(),
						getBranch: () => manager.getBranch(),
						getEntries: () => manager.getEntries(),
					},
				});
				await pi.runSessionStart(context());
				manager.appendMessage({ role: "user", content: "request", timestamp: 1 });
				await pi.runBeforeAgentStart(context());
				const first = await acquireSessionCursorAgent(options);
				first.commitSend(makeContext(), true)?.publish();
				manager.appendMessage(makeAssistantMessage("answer"));
				await pi.runTurnEnd({}, context());
				const file = manager.getSessionFile();
				assert.isDefined(file);
				expect(readFileSync(file, "utf8").includes("tools:mcp-only")).toBe(!nativeToolsEnabled);

				await pool.disposeAllSessionCursorAgents();
				resume.reset();
				manager = SessionManager.open(file, join(root, "sessions"), root);
				await pi.runSessionStart(context());
				const samePolicy = await acquireSessionCursorAgent(options);
				expect(samePolicy.resumed).toBe(true);
				const resumeOptions = required(base.resumeAgent.mock.calls[0]?.[1], "Expected resumeAgent options");
				const createOptions = required(base.createAgent.mock.calls[0]?.[0], "Expected createAgent options");
				expect(resumeOptions.local?.sandboxOptions?.enabled).toBe(sandboxEnabled);
				expect(resumeOptions.tools).toEqual(nativeToolsEnabled ? undefined : ["mcp"]);
				expect(createOptions.tools).toEqual(resumeOptions.tools);

				await pool.disposeAllSessionCursorAgents();
				resume.reset();
				manager = SessionManager.open(file, join(root, "sessions"), root);
				await pi.runSessionStart(context());
				const otherPolicy = await acquireSessionCursorAgent(
					sandboxEnabled === false ? base : { ...base, nativeToolsEnabled: !nativeToolsEnabled },
				);
				expect(otherPolicy.resumed).toBe(false);
				expect(base.resumeAgent).toHaveBeenCalledOnce();
				expect(base.createAgent).toHaveBeenCalledTimes(2);
			} finally {
				await pool.disposeAllSessionCursorAgents();
				rmSync(root, { recursive: true, force: true });
			}
		},
	);
});
