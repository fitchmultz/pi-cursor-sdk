import { getEventListeners } from "node:events";
import { scheduler } from "node:timers/promises";
import { afterEach, beforeEach, vi } from "vitest";
import { loadCursorSdk } from "../../src/cursor-sdk-runtime.js";

/**
 * Registers per-test fake Date/setTimeout/clearTimeout. Node's scheduler.wait and AbortSignal.timeout
 * use native timers, so they advance Vitest's clock (stopping early once an AbortSignal waiter detaches),
 * or run natively once a test restores real timers. Register after any beforeEach that resets timers.
 */
export function installCursorProviderVirtualTime(): void {
	let restoreTimers: () => void;
	beforeEach(async () => {
		// Load the lazy SDK bootstrap before fake timers so its first import can settle.
		await loadCursorSdk();
		vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
		const nativeWait = scheduler.wait.bind(scheduler);
		const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
		const nativeAny = AbortSignal.any.bind(AbortSignal);
		const compositeByTimeoutSignal = new WeakMap<AbortSignal, AbortSignal>();

		const wait = vi.spyOn(scheduler, "wait").mockImplementation(async (delay) => {
			await (vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(delay) : nativeWait(delay));
		});
		const any = vi.spyOn(AbortSignal, "any").mockImplementation((signals) => {
			const combined = nativeAny(signals);
			if (vi.isFakeTimers()) {
				for (const signal of signals) {
					compositeByTimeoutSignal.set(signal, combined);
				}
			}
			return combined;
		});
		const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((delay) => {
			if (!vi.isFakeTimers()) {
				return nativeTimeout(delay);
			}
			const controller = new AbortController();
			const timer = setTimeout(() => {
				controller.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
			}, delay);
			queueMicrotask(() => {
				(async () => {
					while (vi.isFakeTimers() && !controller.signal.aborted) {
						const observed = compositeByTimeoutSignal.get(controller.signal) ?? controller.signal;
						if (observed.aborted || getEventListeners(observed, "abort").length === 0) {
							break;
						}
						await vi.advanceTimersToNextTimerAsync();
					}
					if (vi.isFakeTimers() && !controller.signal.aborted) {
						clearTimeout(timer);
					}
				})().catch((error: unknown) => {
					controller.abort(error);
				});
			});
			return controller.signal;
		});
		restoreTimers = () => {
			timeout.mockRestore();
			any.mockRestore();
			wait.mockRestore();
		};
	});
	afterEach(() => {
		restoreTimers();
		vi.useRealTimers();
	});
}
