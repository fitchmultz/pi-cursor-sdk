// Install the external SDK transport mock before the static provider dependency graph evaluates.
import {
	asMockCursorRun,
	collectEvents,
	getCreatedAgentOptions,
	getErrorEvent,
	makeContext,
	makeModel,
	mockCreatedAgent,
	mockedCreateAgentPlatform,
	mockedMessagesList,
	resetCursorProviderTestState,
} from "./helpers/cursor-provider-harness.js";
import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, toNamespacedPath } from "node:path";
import type { Run, RunResult } from "@cursor/sdk";
import { assert, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureProviderTestOwnership, streamCursor } from "./helpers/cursor-provider-ownership.js";
import { streamCursor as streamOwnedCursor } from "../src/cursor-provider.js";
import type * as LiveRunDrainModule from "../src/cursor-provider-live-run-drain.js";
import { __testUtils as cursorSessionScopeTestUtils } from "../src/cursor-session-scope.js";
import { buildCursorSessionStateRoot } from "../src/cursor-session-store.js";
import { installCursorSessionStoreMock, sessionStoreBackedBy } from "./helpers/cursor-session-store.js";

const changeDuringDrain = vi.hoisted(() => ({ root: undefined as string | undefined }));
vi.mock("../src/cursor-provider-live-run-drain.js", async (importOriginal) => {
	const actual = await importOriginal<typeof LiveRunDrainModule>();
	return {
		...actual,
		drainExistingCursorLiveRunBeforeSend: async (
			options: Parameters<typeof actual.drainExistingCursorLiveRunBeforeSend>[0],
		) => {
			const result = await actual.drainExistingCursorLiveRunBeforeSend(options);
			if (changeDuringDrain.root !== undefined) {
				vi.stubEnv("PI_CURSOR_SDK_STATE_ROOT", changeDuringDrain.root);
			}
			return result;
		},
	};
});

describe("streamCursor session store", () => {
	beforeEach(resetCursorProviderTestState);
	let root: string | undefined;
	afterEach(() => {
		changeDuringDrain.root = undefined;
		vi.unstubAllEnvs();
		if (root !== undefined) {
			rmSync(root, { recursive: true, force: true });
		}
		root = undefined;
	});

	it.each(["default", "custom"] as const)(
		"threads the captured %s store through create, reads and checkpoints despite an env change during drain",
		async (domain) => {
			const storeMock = installCursorSessionStoreMock();
			let workspace = "/tmp/cursor-sdk-state/workspace";
			if (domain === "custom") {
				root = realpathSync(mkdtempSync(join(tmpdir(), "cursor-provider-custom-root-")));
				const selected = join(root, "captured");
				vi.stubEnv("PI_CURSOR_SDK_STATE_ROOT", selected);
				changeDuringDrain.root = join(root, "changed");
				workspace = join(selected, createHash("sha256").update(process.cwd()).digest("hex").slice(0, 32));
			}
			const scopeKey = "/tmp/provider-store-session.jsonl";
			cursorSessionScopeTestUtils.set(process.cwd(), scopeKey);
			mockCreatedAgent({
				send: vi.fn<() => Promise<Run>>().mockResolvedValue(
					asMockCursorRun({
						id: "run-store",
						agentId: "agent-1",
						status: "finished",
						wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({ id: "run-store", status: "finished" }),
						cancel: vi.fn<() => Promise<void>>(),
						supports: () => true,
						unsupportedReason: () => undefined,
					}),
				),
			});

			await collectEvents(streamCursor(makeModel("gpt-5.5@1m"), makeContext(), { apiKey: "test-key" }));

			const store = getCreatedAgentOptions().local?.store;
			expect(storeMock.openSqliteStore).toHaveBeenCalledWith({
				workspaceRef: process.cwd(),
				stateRoot: toNamespacedPath(buildCursorSessionStateRoot(workspace, scopeKey)),
			});
			assert.isDefined(storeMock.stores[0]);
			expect(store).toEqual(sessionStoreBackedBy(storeMock.stores[0]));
			expect(mockedMessagesList).toHaveBeenCalledWith("agent-1", expect.objectContaining({ store }));
			expect(mockedCreateAgentPlatform).toHaveBeenCalledWith(expect.objectContaining({ localStore: store }));
		},
	);

	it("cancels a local run when its session store records the SDK error and still reports that error", async () => {
		installCursorSessionStoreMock();
		const failure = "[permission_denied] offline terminal failure";
		let cancelled = false;
		const cancel = vi.fn<() => Promise<void>>(async () => {
			cancelled = true;
		});
		const run = asMockCursorRun({
			id: "run-failed",
			agentId: "agent-1",
			status: "running",
			// SDK error ordering, proven against the installed SDK in cursor-local-run-terminal-error.test.ts:
			// the error row is written while the run is still running, and cancel() then decides wait()'s status.
			wait: vi.fn<() => Promise<RunResult>>(async () => {
				const store = getCreatedAgentOptions().local?.store;
				if (!store) {
					throw new Error("Expected local session store on created agent options");
				}
				await store.runs.update({
					run: {
						runId: "run-failed",
						agentId: "agent-1",
						turnNumber: 1,
						status: "error",
						error: failure,
						createdAt: 0,
						updatedAt: 0,
					},
				});
				return {
					id: "run-failed",
					status: cancelled ? "cancelled" : "error",
					...(cancelled ? {} : { error: { message: failure } }),
				};
			}),
			cancel,
		});
		mockCreatedAgent({ send: vi.fn<() => Promise<Run>>().mockResolvedValue(run) });

		const events = await collectEvents(streamCursor(makeModel(), makeContext(), { apiKey: "test-key" }));

		expect(cancel).toHaveBeenCalledTimes(1);
		const errorMessage = getErrorEvent(events).error.errorMessage;
		expect(getErrorEvent(events).error.stopReason).toBe("error");
		expect(errorMessage).toContain(failure);
	});

	it.each([
		{
			outcome: "finished",
			terminal: "done",
			wait: async (): Promise<RunResult> => ({ id: "run-summary", status: "finished", result: "SUMMARY" }),
		},
		{
			outcome: "failed",
			terminal: "error",
			wait: async (): Promise<RunResult> => {
				throw new Error("summary wait failed");
			},
		},
	] as const)(
		"disposes the isolated summary agent and ephemeral store before the $outcome summary result",
		async ({ terminal, wait }) => {
			vi.stubEnv("PI_CURSOR_TEAM_ID", "41");
			process.env["PI_CURSOR_SANDBOX"] = "off";
			const storeMock = installCursorSessionStoreMock();
			const agentDispose = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
			mockCreatedAgent({
				send: vi.fn<() => Promise<Run>>().mockResolvedValue(
					asMockCursorRun({
						id: "run-summary",
						agentId: "agent-1",
						status: "running",
						wait: vi.fn<() => Promise<RunResult>>(wait),
					}),
				),
				[Symbol.asyncDispose]: agentDispose,
			});
			const model = makeModel();
			const context = makeContext();
			const stream = streamOwnedCursor(
				model,
				context,
				{ apiKey: "test-key" },
				{ ...captureProviderTestOwnership(model, context), request: { purpose: "compaction" } },
			);
			// Pi's summarization awaits this result, so the temporary agent and store must already be released.
			const resultObserved = vi.fn<() => void>();
			const resultObservedPromise = (async () => {
				await stream.result();
				resultObserved();
			})();

			const events = await collectEvents(stream);
			await resultObservedPromise;

			expect(events.at(-1)?.type).toBe(terminal);
			expect(getCreatedAgentOptions().teamId).toBe(41);
			expect(getCreatedAgentOptions().local?.sandboxOptions).toEqual({ enabled: false });
			const openedStore = storeMock.stores[0];
			if (!openedStore) {
				throw new Error("Expected opened summary store");
			}
			const storeDispose = vi.mocked(openedStore.dispose);
			expect(agentDispose).toHaveBeenCalledOnce();
			expect(storeDispose).toHaveBeenCalledOnce();
			expect(resultObserved).toHaveBeenCalledOnce();
			const resultOrder = resultObserved.mock.invocationCallOrder[0];
			if (resultOrder === undefined) {
				throw new Error("Expected resultObserved call order");
			}
			expect(agentDispose.mock.invocationCallOrder[0]).toBeLessThan(resultOrder);
			expect(storeDispose.mock.invocationCallOrder[0]).toBeLessThan(resultOrder);
		},
	);
});
