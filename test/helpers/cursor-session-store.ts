import type {
	LocalAgentStore,
	LocalAgentStoreAgents,
	LocalAgentStoreCheckpoints,
	LocalAgentStoreRunEvents,
	LocalAgentStoreRuns,
} from "@cursor/sdk";
import { expect, vi, type Mock } from "vitest";
import { __testUtils as cursorSessionStoreTestUtils } from "../../src/cursor-session-store.js";

export type MockLocalAgentStore = LocalAgentStore & { dispose: () => Promise<void> };

export function makeLocalAgentStore(id = 0): MockLocalAgentStore {
	const agents: LocalAgentStoreAgents & { id: number } = {
		id,
		get: vi.fn<LocalAgentStoreAgents["get"]>(),
		create: vi.fn<LocalAgentStoreAgents["create"]>(),
		update: vi.fn<LocalAgentStoreAgents["update"]>(),
		delete: vi.fn<LocalAgentStoreAgents["delete"]>(),
		list: vi.fn<LocalAgentStoreAgents["list"]>(),
	};
	const checkpoints: LocalAgentStoreCheckpoints & { id: number } = {
		id,
		get: vi.fn<LocalAgentStoreCheckpoints["get"]>(),
		create: vi.fn<LocalAgentStoreCheckpoints["create"]>(),
		update: vi.fn<LocalAgentStoreCheckpoints["update"]>(),
		delete: vi.fn<LocalAgentStoreCheckpoints["delete"]>(),
		list: vi.fn<LocalAgentStoreCheckpoints["list"]>(),
	};
	const runs: LocalAgentStoreRuns & { id: number } = {
		id,
		get: vi.fn<LocalAgentStoreRuns["get"]>(),
		create: vi.fn<LocalAgentStoreRuns["create"]>(),
		update: vi.fn<LocalAgentStoreRuns["update"]>().mockResolvedValue({
			runId: "run-1",
			agentId: "agent-1",
			turnNumber: 1,
			status: "finished",
			createdAt: 0,
			updatedAt: 0,
		}),
		delete: vi.fn<LocalAgentStoreRuns["delete"]>(),
		list: vi.fn<LocalAgentStoreRuns["list"]>(),
	};
	const runEvents: LocalAgentStoreRunEvents & { id: number } = {
		id,
		append: vi.fn<LocalAgentStoreRunEvents["append"]>(),
		list: vi.fn<LocalAgentStoreRunEvents["list"]>(),
		delete: vi.fn<LocalAgentStoreRunEvents["delete"]>(),
	};
	return {
		agents,
		checkpoints,
		runs,
		runEvents,
		dispose: vi.fn(async () => {}),
	};
}

export function installCursorSessionStoreMock(
	getDefaultStateRoot: () => string | Promise<string> = () => "/tmp/cursor-sdk-state/workspace",
): {
	openSqliteStore: Mock<(options: { workspaceRef: string; stateRoot: string }) => Promise<MockLocalAgentStore>>;
	openedOptions: Array<{ workspaceRef: string; stateRoot: string }>;
	stores: MockLocalAgentStore[];
} {
	const stores: MockLocalAgentStore[] = [];
	const openedOptions: Array<{ workspaceRef: string; stateRoot: string }> = [];
	const openSqliteStore = vi.fn(async (options: { workspaceRef: string; stateRoot: string }) => {
		openedOptions.push(options);
		const store = makeLocalAgentStore(stores.length);
		stores.push(store);
		return store;
	});
	cursorSessionStoreTestUtils.setSdkOperations({
		getDefaultStateRoot,
		openSqliteStore,
	});
	return { openSqliteStore, openedOptions, stores };
}

/** Matches the store handed to the SDK, which wraps the opened SDK store to observe terminal run errors. */
export function sessionStoreBackedBy(opened: LocalAgentStore): unknown {
	const matcher: unknown = expect.objectContaining({
		agents: opened.agents,
		checkpoints: opened.checkpoints,
		runEvents: opened.runEvents,
	});
	return matcher;
}
