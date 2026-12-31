// Install the external SDK transport mock before the static provider dependency graph evaluates.
import {
	asMockCursorRun,
	collectEvents,
	getCreatedAgentOptions,
	getErrorEvent,
	mockCreatedAgent,
	mockedCreate,
	resetCursorProviderTestState,
} from "./helpers/cursor-provider-harness.js";
import type { Run, SDKAgent } from "@cursor/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerCursorNativeToolDisplayState } from "../src/cursor-native-tool-display-state.js";
import { streamCursor } from "../src/cursor-provider.js";
import { getCursorSessionScopeSnapshot, registerCursorSessionScope } from "../src/cursor-session-scope.js";
import { CURSOR_FOOTER_ENV, registerCursorRuntimeControls } from "../src/cursor-state.js";
import { captureProviderTestOwnership } from "./helpers/cursor-provider-ownership.js";
import { createCursorStateControlsHarness } from "./helpers/cursor-state-controls-harness.js";
import { createPiHarness, makeModel } from "./helpers/pi-harness.js";

describe("Cursor runtime provider boundaries", () => {
	beforeEach(resetCursorProviderTestState);

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("rejects an invalid runtime before SDK creation even when the footer is hidden", async () => {
		vi.stubEnv(CURSOR_FOOTER_ENV, "0");
		vi.stubEnv("PI_CURSOR_RUNTIME", "remote");
		const harness = createCursorStateControlsHarness({ modelId: "gpt-5.5@1m" });
		await harness.startSession();
		expect(harness.setStatus).toHaveBeenLastCalledWith("cursor", undefined);

		registerCursorNativeToolDisplayState(harness.pi);
		const model = makeModel("gpt-5.5@1m");
		const context = { messages: [{ role: "user" as const, content: "hello", timestamp: 1 }] };
		const ownership = captureProviderTestOwnership(model, context, undefined, harness.pi);
		const events = await collectEvents(streamCursor(model, context, { apiKey: "offline-key" }, ownership));

		expect(getErrorEvent(events).error.errorMessage).toContain("Invalid PI_CURSOR_RUNTIME");
		expect(mockedCreate).not.toHaveBeenCalled();
	});

	it("ignores mutable fast flags in cloud mode while preserving catalog defaults and explicit aliases", async () => {
		mockCreatedAgent({
			agentId: "bc-00000000-0000-0000-0000-000000000001",
			send: vi.fn<SDKAgent["send"]>().mockResolvedValue(
				asMockCursorRun({
					id: "run-1",
					agentId: "bc-00000000-0000-0000-0000-000000000001",
					status: "finished",
					wait: vi.fn<Run["wait"]>().mockResolvedValue({ id: "run-1", status: "finished", result: "cloud done" }),
					cancel: vi.fn<Run["cancel"]>(),
					supports: () => true,
					unsupportedReason: () => undefined,
				}),
			),
		});
		const cases = [
			{ modelId: "gpt-5.5@1m", flag: "cursor-fast", expected: "false" },
			{ modelId: "gpt-5.5@1m:fast", flag: "cursor-no-fast", expected: "true" },
			{ modelId: "gpt-5.5@1m:slow", flag: "cursor-fast", expected: "false" },
		] as const;

		for (const { modelId, flag } of cases) {
			const pi = createPiHarness({
				flagValues: {
					"cursor-runtime": "cloud",
					"cursor-cloud-allow-local-state": true,
					"cursor-cloud-ack": true,
					[flag]: true,
				},
			});
			registerCursorSessionScope(pi);
			registerCursorNativeToolDisplayState(pi);
			registerCursorRuntimeControls(pi);
			await pi.runSessionStart({ model: makeModel(modelId) });
			await collectEvents(
				streamCursor(
					makeModel(modelId),
					{
						systemPrompt: "Be helpful.",
						messages: [{ role: "user", content: "hello", timestamp: 1 }],
					},
					{ apiKey: "test-key" },
					captureProviderTestOwnership(makeModel(modelId), { messages: [] }, getCursorSessionScopeSnapshot(pi), pi),
				),
			);
			await pi.runSessionShutdown({ reason: "quit" });
		}

		expect(
			mockedCreate.mock.calls.map(
				(_, index) => getCreatedAgentOptions(index).model?.params?.find((param) => param.id === "fast")?.value,
			),
		).toEqual(cases.map(({ expected }) => expected));
	});
});
