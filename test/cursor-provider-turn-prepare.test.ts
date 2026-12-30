import { captureProviderTestOwnership } from "./helpers/cursor-provider-ownership.js";
import { describe, expect, it, vi } from "vitest";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { resolveCursorSdkConfig, type CursorResolvedSdkConfig } from "../src/cursor-config.js";
import type * as TurnPrepareModule from "../src/cursor-provider-turn-prepare.js";
import type * as LiveRunDrainModule from "../src/cursor-provider-live-run-drain.js";
import { installCursorSdkProcessErrorGuard } from "../src/cursor-sdk-process-error-guard.js";
import { makeAssistantMessage, makeContext, makeModel } from "./helpers/pi-harness.js";

function makeResolvedConfig(runtime: "local" | "cloud"): CursorResolvedSdkConfig {
	return resolveCursorSdkConfig({
		env: {},
		user: { local: { storeRoot: runtime === "local" ? "/captured-root" : "/changed-root" } },
		builtIn: { runtime, cloud: { contextHandoff: "bootstrap" } },
	});
}

const { mockResolveCursorProviderTurnConfig, mockPrepareCursorProviderTurn } = vi.hoisted(() => ({
	mockResolveCursorProviderTurnConfig: vi.fn<typeof TurnPrepareModule.resolveCursorProviderTurnConfig>(),
	mockPrepareCursorProviderTurn: vi.fn<typeof TurnPrepareModule.prepareCursorProviderTurn>(),
}));

vi.mock("../src/cursor-provider-turn-prepare.js", async (importOriginal) => {
	const actual = await importOriginal<typeof TurnPrepareModule>();
	return {
		...actual,
		resolveCursorProviderTurnConfig: mockResolveCursorProviderTurnConfig,
		prepareCursorProviderTurn: mockPrepareCursorProviderTurn,
	};
});

vi.mock("../src/cursor-provider-live-run-drain.js", async (importOriginal) => {
	const actual = await importOriginal<typeof LiveRunDrainModule>();
	return {
		...actual,
		drainExistingCursorLiveRunBeforeSend: vi.fn<typeof LiveRunDrainModule.drainExistingCursorLiveRunBeforeSend>(
			async () => {
				// Simulate the config changing underneath the turn while the drain await is in flight.
				mockResolveCursorProviderTurnConfig.mockReturnValue(makeResolvedConfig("cloud"));
				process.env["PI_CURSOR_NATIVE_TOOLS"] = "1";
				vi.stubEnv("PI_CURSOR_TEAM_ID", "42");
				return "continueSend";
			},
		),
	};
});

describe("CursorProviderTurnRunner config snapshotting (F3)", () => {
	it("resolves the effective config exactly once per turn and threads the same snapshot into prepare, even if config changes during drain", async () => {
		const { CursorProviderTurnRunner } = await import("../src/cursor-provider-turn-runner.js");

		process.env["PI_CURSOR_NATIVE_TOOLS"] = "0";
		vi.stubEnv("PI_CURSOR_TEAM_ID", "41");
		const localSnapshot = makeResolvedConfig("local");
		mockResolveCursorProviderTurnConfig.mockReturnValueOnce(localSnapshot);
		const prepareMarker = new Error("stop after prepare capture");
		mockPrepareCursorProviderTurn.mockImplementation(async () => {
			throw prepareMarker;
		});

		const runner = new CursorProviderTurnRunner({
			...captureProviderTestOwnership(makeModel(), makeContext()),
			model: makeModel(),
			context: makeContext(),
			stream: createAssistantMessageEventStream(),
			partial: makeAssistantMessage(""),
			options: { apiKey: "test-key" },
			sdkEventDebugRef: {},
		});

		await runner.run(installCursorSdkProcessErrorGuard());

		expect(mockResolveCursorProviderTurnConfig).toHaveBeenCalledTimes(1);
		expect(mockPrepareCursorProviderTurn).toHaveBeenCalledTimes(1);
		const preparedCallArgs = mockPrepareCursorProviderTurn.mock.calls[0]?.[0];
		if (!preparedCallArgs) {
			throw new Error("Expected prepareCursorProviderTurn to be called");
		}
		expect(preparedCallArgs.nativeToolsEnabled).toBe(false);
		expect(preparedCallArgs).toHaveProperty("teamId", 41);
		vi.unstubAllEnvs();
		delete process.env["PI_CURSOR_NATIVE_TOOLS"];
		expect(preparedCallArgs.resolvedConfig).toBe(localSnapshot);
		expect(preparedCallArgs.resolvedConfig.runtime.value).toBe("local");
		expect(preparedCallArgs.resolvedConfig.local.storeRoot.value).toBe("/captured-root");
	});
});
