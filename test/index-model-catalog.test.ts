import { expect, it, vi } from "vitest";
import { createExtensionCommandContext, makeHarnessModel, makeModel } from "./helpers/pi-harness.js";
import {
	mockedIndexDiscovery,
	registerOfflineIndex,
	useOfflineIndexEntrypoint,
} from "./helpers/index-entrypoint-fixture.js";

useOfflineIndexEntrypoint();

type Notify = ReturnType<typeof createExtensionCommandContext>["ui"]["notify"];

it.each([
	{ result: { aborted: true, errors: new Map() }, message: "Cursor model catalog refresh was cancelled." },
	{
		result: { aborted: false, errors: new Map([["cursor", new Error("catalog offline")]]) },
		message: "Cursor model catalog refresh failed; the previous catalog was retained.",
	},
])("reports native refresh outcome: $message", async ({ result, message }) => {
	const pi = await registerOfflineIndex();
	const signal = new AbortController().signal;
	const notify = vi.fn<Notify>();
	const context = createExtensionCommandContext({ signal, ui: { notify } });
	const refresh = vi.spyOn(context.modelRegistry, "refresh").mockResolvedValue(result);
	try {
		await pi.runCommand("cursor-refresh-models", "", context);
		expect(refresh).toHaveBeenCalledWith({ providers: ["cursor"], allowNetwork: true, force: true, signal });
		expect(pi._registered).toHaveLength(1);
		expect(notify).toHaveBeenCalledExactlyOnceWith(message, "warning");
	} finally {
		refresh.mockRestore();
	}
});

it("warns when Cursor is selected in a session with UI, once per session", async () => {
	const issue = { reason: "missing-api-key", message: "missing key; using fallback models" } as const;
	mockedIndexDiscovery.mockImplementationOnce(async (options) => {
		options?.onCatalog?.({ source: "bundled", issue });
		return [];
	});
	const pi = await registerOfflineIndex();
	const notify = vi.fn<Notify>();
	const ui = { notify };
	const firstSession = { getSessionFile: () => "/tmp/catalog-first.jsonl" };
	const nextSession = { getSessionFile: () => "/tmp/catalog-next.jsonl" };
	const cursor = makeModel("composer-2");
	const other = makeHarnessModel("anthropic", "anthropic-messages", "claude-sonnet-4-5");

	await pi.runSessionStart({ model: cursor, hasUI: false, sessionManager: firstSession, ui });
	expect(notify).not.toHaveBeenCalled();
	await pi.runModelSelect(other, { sessionManager: firstSession, ui });
	expect(notify).not.toHaveBeenCalled();

	await pi.runModelSelect(cursor, { sessionManager: firstSession, ui });
	await pi.runTurnStart({ model: cursor, sessionManager: firstSession, ui });
	expect(notify).toHaveBeenCalledExactlyOnceWith(issue.message, "warning");

	await pi.runSessionStart({ model: cursor, sessionManager: nextSession, ui });
	expect(notify).toHaveBeenCalledTimes(2);
	expect(notify).toHaveBeenLastCalledWith(issue.message, "warning");
});
