import { assert, expect, expectTypeOf, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type builtExtension from "../dist/index.js";
import { createAssistantMessageEventStream, normalizeContext, type AssistantMessageEvent } from "@earendil-works/pi-ai";
import { streamCursor } from "../src/cursor-provider.js";
import { makeAssistantMessage, makeContext, makeModel, makeProviderModelConfig } from "./helpers/pi-harness.js";
import {
	mockedIndexDiscovery,
	registerOfflineIndex,
	useOfflineIndexEntrypoint,
} from "./helpers/index-entrypoint-fixture.js";

vi.mock("../src/cursor-provider.js", () => ({
	streamCursor: vi.fn<typeof streamCursor>(),
}));

const mockedStreamCursor = vi.mocked(streamCursor);
useOfflineIndexEntrypoint();

expectTypeOf<typeof builtExtension>().toExtend<(pi: ExtensionAPI) => Promise<void>>();

it("registers the public Cursor flags and commands", async () => {
	const pi = await registerOfflineIndex();
	const stringFlags = [
		"cursor-mode",
		"cursor-runtime",
		"cursor-cloud-repo",
		"cursor-cloud-branch",
		"cursor-cloud-context",
		"cursor-cloud-env",
		"cursor-cloud-env-type",
		"cursor-cloud-env-name",
	];
	const booleanFlags = [
		"cursor-fast",
		"cursor-no-fast",
		"cursor-cloud-direct-push",
		"cursor-cloud-auto-create-pr",
		"cursor-cloud-skip-reviewer-request",
		"cursor-cloud-allow-local-state",
		"cursor-cloud-env-from-files",
		"cursor-auto-review",
		"cursor-sandbox",
		"cursor-local-resume",
		"cursor-no-local-resume",
	];
	for (const flag of stringFlags) {
		expect(pi.registerFlag).toHaveBeenCalledWith(flag, expect.objectContaining({ type: "string", default: "" }));
	}
	for (const flag of booleanFlags) {
		expect(pi.registerFlag).toHaveBeenCalledWith(flag, expect.objectContaining({ type: "boolean", default: false }));
	}
	expect([...pi._commands.keys()]).toEqual(
		expect.arrayContaining([
			"cursor-fast",
			"cursor-mode",
			"cursor-runtime",
			"cursor-tools",
			"cursor-http",
			"cursor-cloud",
			"cursor-local-resume-cleanup",
			"cursor-refresh-models",
			"cursor-abort",
			"cursor-refresh-config",
			"cursor-usage",
		]),
	);
});

it("registers a Cursor provider with native auth and the discovered models", async () => {
	const model = makeProviderModelConfig("composer-2", { name: "Cursor Composer 2" });
	mockedIndexDiscovery.mockResolvedValueOnce([model]);
	const pi = await registerOfflineIndex();
	expect(pi._registered).toHaveLength(1);
	const login: unknown = expect.any(Function);
	expect(pi._registered[0]).toMatchObject({
		name: "cursor",
		config: { name: "Cursor", api: "cursor-sdk", models: [expect.objectContaining(model)] },
		provider: { auth: { apiKey: { login } } },
	});
	expect(pi._registered[0]?.config.apiKey).toBeUndefined();
});

it("registers a lazy Cursor stream wrapper that delegates only when invoked", async () => {
	const inner = createAssistantMessageEventStream();
	mockedStreamCursor.mockImplementationOnce(() => inner);
	const pi = await registerOfflineIndex();

	expect(mockedStreamCursor).not.toHaveBeenCalled();
	await pi.runSessionStart();
	const headers = {};
	await pi.invokeEvent("before_provider_headers", { type: "before_provider_headers", headers });
	const streamSimple = pi._registered[0]?.config.streamSimple;
	assert.isDefined(streamSimple);
	const stream = streamSimple(makeModel("composer-2"), normalizeContext(makeContext()), {
		apiKey: "test-key",
		headers,
	});
	const resultPromise = stream.result();
	await Promise.resolve();
	const message = makeAssistantMessage("done");
	inner.push({ type: "done", reason: "stop", message });

	await expect(resultPromise).resolves.toBe(message);
	expect(mockedStreamCursor).toHaveBeenCalledOnce();
});

it("reports and scrubs synchronous Cursor provider runtime failures through the stream", async () => {
	const apiKey = "cursor-dogfood-secret-key";
	mockedStreamCursor.mockImplementationOnce(() => {
		throw new Error(`synchronous provider failure: Bearer ${apiKey}`);
	});
	const pi = await registerOfflineIndex();
	await pi.runSessionStart();
	const headers = {};
	await pi.invokeEvent("before_provider_headers", { type: "before_provider_headers", headers });
	const streamSimple = pi._registered[0]?.config.streamSimple;
	assert.isDefined(streamSimple);
	const stream = streamSimple(makeModel("composer-2"), normalizeContext(makeContext()), { apiKey, headers });
	const events: AssistantMessageEvent[] = [];
	const consumeEvents = (async () => {
		for await (const event of stream) {
			events.push(event);
		}
	})();

	const result = await stream.result();
	await consumeEvents;

	expect(events).toHaveLength(1);
	const [errorEvent] = events;
	expect(errorEvent).toMatchObject({ type: "error", reason: "error" });
	if (errorEvent?.type !== "error") {
		throw new Error("Expected a provider error event");
	}
	expect(errorEvent.error).toBe(result);
	expect(result.stopReason).toBe("error");
	expect(result.errorMessage).toMatch(/^Cursor provider runtime failed: /);
	expect(result.errorMessage).toContain("[redacted]");
	expect(result.errorMessage).not.toContain(apiKey);
});
