import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Agent } from "@cursor/sdk";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vitest";
import { registerCursorSessionAgentResume, __testUtils as resume } from "../src/cursor-session-agent-resume.js";
import { acquireSessionCursorAgent, __testUtils as pool } from "../src/cursor-session-agent.js";
import { registerCursorSessionScope } from "../src/cursor-session-scope.js";
import {
	createSequentialAgentFactory,
	DEFAULT_AGENT_CWD,
	makeAcquireParams,
	resetSessionAgentTestState,
	teardownSessionAgentTestState,
} from "./helpers/cursor-session-agent-fixture.js";
import { createPiHarness, makeAssistantMessage, makeContext } from "./helpers/pi-harness.js";
import { required } from "./helpers/required.js";
import { asMockSdkAgent } from "./helpers/sdk-fixtures.js";

function makeNativeToolsParams(cwd = DEFAULT_AGENT_CWD) {
	const createAgent = createSequentialAgentFactory((index) => ({ agentId: `agent-created-${index}` }));
	const resumeAgent = vi.fn<typeof Agent.resume>().mockImplementation(async (agentId) => asMockSdkAgent({ agentId }));
	return {
		...makeAcquireParams({ cwd, modelSelection: { id: "fixture" }, createAgent, resumeAgent, localResume: true }),
		createAgent,
		resumeAgent,
	};
}

describe("local conversation policy compatibility", () => {
	beforeEach(() => {
		resetSessionAgentTestState({ scopeKey: "/tmp/sessions/native-tools.jsonl" });
	});

	afterEach(async () => {
		await teardownSessionAgentTestState();
	});

	it("keeps default bytes, replaces on policy switches, and reuses the same MCP-only policy", async () => {
		const base = makeNativeToolsParams();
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
			const base = makeNativeToolsParams(root);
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
