import type { AgentOptions, SDKAgent } from "@cursor/sdk";
import { vi, type Mock } from "vitest";
import { __testUtils as resumeTestUtils } from "../../src/cursor-session-agent-resume.js";
import {
	type acquireSessionCursorAgent,
	__testUtils as sessionAgentTestUtils,
} from "../../src/cursor-session-agent.js";
import { __testUtils as scopeTestUtils } from "../../src/cursor-session-scope.js";
import { __testUtils as storeTestUtils } from "../../src/cursor-session-store.js";
import { installCursorSessionStoreMock } from "./cursor-session-store.js";
import { asMockSdkAgent } from "./sdk-fixtures.js";

export type AcquireSessionAgentParams = Parameters<typeof acquireSessionCursorAgent>[0];
export type CreateSessionAgentFn = NonNullable<AcquireSessionAgentParams["createAgent"]>;

export const DEFAULT_AGENT_CWD = "/tmp/project";
export const DEFAULT_AGENT_SCOPE_KEY = "/tmp/sessions/test.jsonl";

export function resetSessionAgentTestState(options?: {
	cwd?: string;
	scopeKey?: string;
	setDefaultScope?: boolean;
}): ReturnType<typeof installCursorSessionStoreMock> {
	const storeMock = installCursorSessionStoreMock();
	scopeTestUtils.reset();
	resumeTestUtils.reset();
	if (options?.setDefaultScope !== false) {
		scopeTestUtils.set(options?.cwd ?? DEFAULT_AGENT_CWD, options?.scopeKey ?? DEFAULT_AGENT_SCOPE_KEY);
	}
	vi.clearAllMocks();
	return storeMock;
}

export async function teardownSessionAgentTestState(): Promise<void> {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	await sessionAgentTestUtils.disposeAllSessionCursorAgents();
	storeTestUtils.setSdkOperations(undefined);
	scopeTestUtils.reset();
	resumeTestUtils.reset();
}

export function createSequentialAgentFactory(
	build?: (index: number, options?: AgentOptions) => Partial<SDKAgent> | Promise<SDKAgent>,
): Mock<CreateSessionAgentFn> {
	let count = 0;
	return vi.fn<CreateSessionAgentFn>().mockImplementation(async (options) => {
		count += 1;
		const custom = build?.(count, options);
		if (custom instanceof Promise) {
			return custom;
		}
		return asMockSdkAgent({ agentId: `agent-${count}`, ...custom });
	});
}

export function makeAcquireParams(overrides: Partial<AcquireSessionAgentParams> = {}): AcquireSessionAgentParams {
	return {
		apiKey: "test-key",
		agentMode: "agent",
		cwd: DEFAULT_AGENT_CWD,
		modelSelection: { id: "composer-2.5" },
		createAgent: createSequentialAgentFactory(),
		...overrides,
	};
}

export function createBlockingGate(): {
	entered: Promise<undefined>;
	release: () => void;
	wait: () => Promise<void>;
} {
	const entered = Promise.withResolvers<undefined>();
	const gate = Promise.withResolvers<undefined>();
	return {
		entered: entered.promise,
		release: () => gate.resolve(undefined),
		wait: async () => {
			entered.resolve(undefined);
			await gate.promise;
		},
	};
}
