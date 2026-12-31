import type { AgentOptions } from "@cursor/sdk";
import { afterEach, assert, beforeEach, describe, expect, it } from "vitest";
import { acquireSessionCursorAgent } from "../src/cursor-session-agent.js";
import {
	createSequentialAgentFactory,
	makeAcquireParams,
	resetSessionAgentTestState,
	teardownSessionAgentTestState,
} from "./helpers/cursor-session-agent-fixture.js";
import { makeContext } from "./helpers/pi-harness.js";

const agents = {
	reviewer: {
		description: "D",
		prompt: "private prompt",
		model: {
			id: "fixture",
			params: [
				{ id: "fast", value: "false" },
				{ id: "context", value: "large" },
			],
		},
	},
	helper: { description: "H", prompt: "help", model: "inherit" },
} satisfies NonNullable<AgentOptions["agents"]>;

function makeSubagentParams() {
	const createAgent = createSequentialAgentFactory(() => ({ agentId: "agent-fixture" }));
	return { ...makeAcquireParams({ modelSelection: { id: "fixture" }, createAgent }), createAgent };
}

describe("session custom subagent identity", () => {
	beforeEach(() => {
		resetSessionAgentTestState({ scopeKey: "/tmp/sessions/custom-subagents.jsonl" });
	});

	afterEach(async () => {
		await teardownSessionAgentTestState();
	});

	it("reuses reordered equivalent definitions and omits agents by default", async () => {
		const base = makeSubagentParams();
		const plain = await acquireSessionCursorAgent(base);
		assert.isDefined(base.createAgent.mock.calls[0]);
		expect(base.createAgent.mock.calls[0][0]).not.toHaveProperty("agents");

		const configured = await acquireSessionCursorAgent({ ...base, agents });
		expect(base.createAgent.mock.calls[1]?.[0]?.agents).toEqual(agents);

		const reordered = {
			helper: { prompt: "help", model: "inherit" as const, description: "H" },
			reviewer: {
				model: {
					params: [
						{ value: "large", id: "context" },
						{ value: "false", id: "fast" },
					],
					id: "fixture",
				},
				prompt: "private prompt",
				description: "D",
			},
		};
		const reused = await acquireSessionCursorAgent({ ...base, agents: reordered });
		expect(reused.created).toBe(false);
		expect(reused.agent).toBe(configured.agent);
		expect(reused.poolKey).not.toContain("private prompt");
		expect(reused.poolKey).toMatch(/subagents:[a-f0-9]{64}$/);

		const removed = await acquireSessionCursorAgent({ ...base, agents: {} });
		expect(removed.poolKey).toBe(plain.poolKey);
		const lastCreateCall = base.createAgent.mock.calls.at(-1);
		assert.isDefined(lastCreateCall);
		expect(lastCreateCall[0]).not.toHaveProperty("agents");
	});

	it.each([
		["prompt", { ...agents, reviewer: { ...agents.reviewer, prompt: "changed" } }],
		["description", { ...agents, reviewer: { ...agents.reviewer, description: "changed" } }],
		["model", { ...agents, reviewer: { ...agents.reviewer, model: { id: "other" } } }],
		[
			"params",
			{
				...agents,
				reviewer: { ...agents.reviewer, model: { id: "fixture", params: [{ id: "fast", value: "true" }] } },
			},
		],
		["addition", { ...agents, extra: { description: "E", prompt: "P" } }],
		["removal", { reviewer: agents.reviewer }],
		["omitted vs inherit", { ...agents, helper: { description: "H", prompt: "help" } }],
	] satisfies Array<[string, NonNullable<AgentOptions["agents"]>]>)(
		"replaces and disposes on %s changes with fresh send state",
		async (_change, changed) => {
			const base = makeSubagentParams();
			const first = await acquireSessionCursorAgent({ ...base, agents });
			void first.commitSend(makeContext(), true);
			const replacement = await acquireSessionCursorAgent({ ...base, agents: changed });
			expect(first.agent[Symbol.asyncDispose]).toHaveBeenCalledOnce();
			expect(replacement.agent).not.toBe(first.agent);
			expect(replacement.poolKey).not.toBe(first.poolKey);
			expect(replacement.sendState).toEqual({ bootstrapped: false });
		},
	);
});
