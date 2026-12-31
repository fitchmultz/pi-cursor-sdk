import type { CursorConfigureOptions } from "@cursor/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __testUtils as cursorHttp1TestUtils, configureCursorSdkHttp1 } from "../src/cursor-http1.js";
import { registerCursorSessionAgentLifecycle } from "../src/cursor-session-agent-lifecycle.js";
import { acquireSessionCursorAgent } from "../src/cursor-session-agent.js";
import {
	createBlockingGate,
	createSequentialAgentFactory,
	DEFAULT_AGENT_CWD,
	DEFAULT_AGENT_SCOPE_KEY,
	makeAcquireParams,
	resetSessionAgentTestState,
	teardownSessionAgentTestState,
} from "./helpers/cursor-session-agent-fixture.js";
import { createEventHarness } from "./helpers/pi-harness.js";

describe("Cursor session agent HTTP/1.1 pooling", () => {
	beforeEach(() => {
		resetSessionAgentTestState();
		cursorHttp1TestUtils.reset();
	});

	afterEach(async () => {
		await teardownSessionAgentTestState();
		cursorHttp1TestUtils.reset();
	});

	it("clears extension-owned SDK transport after agent disposal on reload", async () => {
		const configure = vi.fn<(options: CursorConfigureOptions) => void>();
		const disposeGate = createBlockingGate();
		const dispose = vi.fn<() => Promise<void>>(disposeGate.wait);
		const createAgent = createSequentialAgentFactory(() => ({
			agentId: "agent-http1-reload",
			[Symbol.asyncDispose]: dispose,
		}));
		const pi = createEventHarness();
		registerCursorSessionAgentLifecycle(pi);
		await pi.runSessionStart({
			cwd: DEFAULT_AGENT_CWD,
			sessionManager: { getSessionFile: () => DEFAULT_AGENT_SCOPE_KEY },
		});
		configureCursorSdkHttp1(
			{ Cursor: { configure } },
			{ value: true, source: "environment", trustLevel: "environment" },
		);
		await acquireSessionCursorAgent(makeAcquireParams({ useHttp1ForAgent: true, createAgent }));

		const shutdown = pi.runSessionShutdown({ reason: "reload" });
		await disposeGate.entered;
		expect(dispose).toHaveBeenCalledTimes(1);
		expect(configure).toHaveBeenCalledTimes(1);
		disposeGate.release();
		await shutdown;

		expect(configure).toHaveBeenNthCalledWith(1, { local: { useHttp1ForAgent: true } });
		expect(configure).toHaveBeenNthCalledWith(2, { local: { useHttp1ForAgent: null } });
		expect(dispose.mock.invocationCallOrder[0]).toBeLessThan(
			configure.mock.invocationCallOrder[1] ?? Number.POSITIVE_INFINITY,
		);
	});

	it("does not reuse an agent across default, HTTP/2, and HTTP/1.1 transport selections", async () => {
		const createAgent = createSequentialAgentFactory();
		const params = makeAcquireParams({ createAgent });
		const leases = [];
		for (const useHttp1ForAgent of [undefined, false, true]) {
			const lease = await acquireSessionCursorAgent({ ...params, useHttp1ForAgent });
			const reused = await acquireSessionCursorAgent({ ...params, useHttp1ForAgent });
			expect(reused.agent).toBe(lease.agent);
			leases.push(lease);
		}
		expect(new Set(leases.map((lease) => lease.agent)).size).toBe(3);
		expect(createAgent).toHaveBeenCalledTimes(3);
	});

	it("disposes the previous transport pool before creating its replacement", async () => {
		const disposeGate = createBlockingGate();
		const firstDispose = vi.fn<() => Promise<void>>(disposeGate.wait);
		const createAgent = createSequentialAgentFactory((index) =>
			index === 1 ? { [Symbol.asyncDispose]: firstDispose } : {},
		);
		const params = makeAcquireParams({ createAgent });
		await acquireSessionCursorAgent({ ...params, useHttp1ForAgent: true });

		const replacement = acquireSessionCursorAgent({ ...params, useHttp1ForAgent: false });
		await disposeGate.entered;
		expect(firstDispose).toHaveBeenCalledTimes(1);
		expect(createAgent).toHaveBeenCalledTimes(1);

		disposeGate.release();
		await replacement;
		expect(createAgent).toHaveBeenCalledTimes(2);
	});
});
