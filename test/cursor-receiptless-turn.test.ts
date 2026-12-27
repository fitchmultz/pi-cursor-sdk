import { captureProviderTestOwnership } from "./helpers/cursor-provider-ownership.js";
import { describe, expect, it, vi } from "vitest";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { resolveCursorSdkConfig, type CursorResolvedSdkConfig } from "../src/cursor-config.js";
import { installCursorSdkProcessErrorGuard } from "../src/cursor-sdk-process-error-guard.js";
import { makeAssistantMessage, makeContext, makeModel } from "./helpers/pi-harness.js";

function configFor(runtime: "local" | "cloud"): CursorResolvedSdkConfig {
	return resolveCursorSdkConfig({
		env: {},
		user: {},
		// allowLocalState false is what sends cloud preparation through the local-state
		// inspection this suite asserts on, so pin it rather than inherit a builtin default.
		builtIn: { runtime, cloud: { contextHandoff: "bootstrap", allowLocalState: false } },
	});
}

const receiptless = { purpose: "normal" as const, receiptless: true as const };

/**
 * A receiptless side call is served as a tool-less turn. Only the local runtime has such a
 * turn, so on cloud it has to refuse rather than hand the caller the session's tools.
 */
describe("receiptless side calls never reach a tool-bearing turn", () => {
	it("refuses a receiptless call on the cloud runtime instead of serving it with tools", async () => {
		const { prepareCursorProviderTurn } = await import("../src/cursor-provider-turn-prepare.js");
		const model = makeModel();
		const context = makeContext();

		await expect(
			prepareCursorProviderTurn({
				nativeToolsEnabled: true,
				params: {
					...captureProviderTestOwnership(model, context),
					model,
					context,
					stream: { push: vi.fn() } as never,
					partial: { content: [] } as never,
					sdkEventDebugRef: {},
					request: receiptless,
				},
				cwd: process.cwd(),
				resolvedApiKey: "key",
				sdkEventDebug: undefined,
				throwIfAborted: vi.fn(),
				resolvedConfig: configFor("cloud"),
			}),
		).rejects.toThrow(/only served on the local runtime/);
	});

	it("does not treat a receipt-backed cloud compaction as a receipt-less side call", async () => {
		vi.resetModules();
		// Cloud preparation inspects local state before dispatch. A sentinel from that call proves
		// the cloud path was actually entered, not some earlier guard or unrelated throw.
		const sentinel = new Error("cloud preparation reached dispatch");
		const inspected = vi.fn(async () => {
			throw sentinel;
		});
		vi.doMock("../src/cursor-cloud-local-state.js", async (importOriginal) => ({
			...(await importOriginal<typeof import("../src/cursor-cloud-local-state.js")>()),
			inspectCursorCloudLocalState: inspected,
		}));
		try {
			const { prepareCursorProviderTurn } = await import("../src/cursor-provider-turn-prepare.js");
			const model = makeModel();
			const context = makeContext();
			// purpose compaction WITH a receipt, on cloud: an owned turn, never a side call.
			await expect(
				prepareCursorProviderTurn({
					nativeToolsEnabled: true,
					params: {
						...captureProviderTestOwnership(model, context),
						model,
						context,
						stream: { push: vi.fn() } as never,
						partial: { content: [] } as never,
						sdkEventDebugRef: {},
						request: { purpose: "compaction" },
					},
					cwd: process.cwd(),
					resolvedApiKey: "key",
					sdkEventDebug: undefined,
					throwIfAborted: vi.fn(),
					resolvedConfig: configFor("cloud"),
				}),
			).rejects.toBe(sentinel);
			expect(inspected).toHaveBeenCalledTimes(1);
		} finally {
			vi.doUnmock("../src/cursor-cloud-local-state.js");
			vi.resetModules();
		}
	});
	it("skips the live-run drain, which belongs to conversation turns", async () => {
		vi.resetModules();
		const drain = vi.fn(async () => "continueSend" as const);
		vi.doMock("../src/cursor-provider-live-run-drain.js", async (importOriginal) => ({
			...(await importOriginal<typeof import("../src/cursor-provider-live-run-drain.js")>()),
			drainExistingCursorLiveRunBeforeSend: drain,
		}));
		try {
			const prepare = vi.fn(async () => {
				throw new Error("stop after the drain decision");
			});
			vi.doMock("../src/cursor-provider-turn-prepare.js", async (importOriginal) => ({
				...(await importOriginal<typeof import("../src/cursor-provider-turn-prepare.js")>()),
				resolveCursorProviderTurnConfig: () => configFor("local"),
				prepareCursorProviderTurn: prepare,
			}));

			const { CursorProviderTurnRunner } = await import("../src/cursor-provider-turn-runner.js");
			const model = makeModel();
			const context = makeContext();
			const runner = new CursorProviderTurnRunner({
				...captureProviderTestOwnership(model, context),
				model,
				context,
				stream: createAssistantMessageEventStream(),
				partial: makeAssistantMessage(""),
				options: { apiKey: "test-key" },
				sdkEventDebugRef: {},
				request: receiptless,
			});

			await runner.run(installCursorSdkProcessErrorGuard());

			expect(drain).not.toHaveBeenCalled();
			expect(prepare).toHaveBeenCalledTimes(1);
		} finally {
			vi.doUnmock("../src/cursor-provider-live-run-drain.js");
			vi.doUnmock("../src/cursor-provider-turn-prepare.js");
			vi.resetModules();
		}
	});
});
