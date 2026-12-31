import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, vi } from "vitest";
import { CLOUD_LIFECYCLE_ENTRY_TYPE } from "../../shared/cursor-cloud-lifecycle-constants.mjs";
import { __testUtils as journal } from "../../src/cursor-cloud-lifecycle-journal.js";
import {
	__testUtils as lifecycle,
	registerCursorCloudLifecycleLedger,
	runCursorCloudLifecycleCommand,
} from "../../src/cursor-cloud-lifecycle.js";
import { createPiHarness, type PiHarness } from "./pi-harness.js";

export type CloudOperation = NonNullable<Parameters<typeof lifecycle.setSdkOperations>[0]>["archive"];

export function cloudAgentId(index = 1): string {
	return `bc-00000000-0000-0000-0000-${index.toString(16).padStart(12, "0")}`;
}

export function lifecycleEntry(id: string, data: Record<string, unknown>): SessionEntry {
	return {
		type: "custom",
		id,
		parentId: null,
		timestamp: "2026-07-07T00:00:00.000Z",
		customType: CLOUD_LIFECYCLE_ENTRY_TYPE,
		data,
	};
}

export function recordEntry(agentId = cloudAgentId()): SessionEntry {
	return lifecycleEntry(`record-${agentId}`, {
		action: "record",
		runtime: "cloud",
		agentId,
		runId: "run-1",
		timestamp: "2026-07-07T00:00:00.000Z",
		branches: [
			{ repoUrl: "github.com/acme/repo", branch: "cursor/work", prUrl: "https://github.com/acme/repo/pull/7" },
		],
	});
}

export function resetCloudLifecycleTestState(): void {
	lifecycle.reset();
	journal.reset();
	lifecycle.setRuntimeApiKeyResolver(async () => "test-key");
	const unexpectedMutation = async () => {
		throw new Error("Unexpected Cloud SDK mutation in offline lifecycle test");
	};
	lifecycle.setSdkOperations({ archive: unexpectedMutation, delete: unexpectedMutation });
}

export function useCloudLifecycleTestState(): void {
	beforeEach(resetCloudLifecycleTestState);
	afterEach(() => {
		lifecycle.reset();
		journal.reset();
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		vi.useRealTimers();
	});
}

export function createCloudLifecycleHarness(manager?: SessionManager): PiHarness {
	const pi = createPiHarness();
	if (manager) {
		pi.appendEntry.mockImplementation((type, data) => manager.appendCustomEntry(type, data));
	}
	registerCursorCloudLifecycleLedger(pi);
	pi.registerCommand("cursor-cloud", {
		description: "test",
		handler: (args, ctx) => runCursorCloudLifecycleCommand(pi, args, ctx),
	});
	return pi;
}
