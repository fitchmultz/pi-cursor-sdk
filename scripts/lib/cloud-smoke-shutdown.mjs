/**
 * @typedef {import("node:child_process").ChildProcess} ChildProcess
 */

/**
 * @typedef {Error & { signal?: string | undefined }} SignalError
 */

/**
 * @typedef {{
 *   signal: AbortSignal,
 *   track: (child: ChildProcess) => Promise<() => boolean>,
 *   request: (signalName: string) => Promise<Error>,
 *   readonly reason: Error | undefined,
 *   wait: () => Promise<void>,
 *   throwIfRequested: () => void,
 * }} CloudSmokeShutdownController
 */

/**
 * @param {string} message
 * @param {string | undefined} signal
 * @param {unknown} [cause]
 * @returns {SignalError}
 */
function createSignalError(message, signal, cause) {
	const error = cause === undefined ? new Error(message) : new Error(message, { cause });
	return Object.assign(error, { signal });
}

/**
 * @param {unknown} value
 * @param {string} fallbackMessage
 * @returns {Error}
 */
function toError(value, fallbackMessage) {
	return value instanceof Error ? value : new Error(fallbackMessage, { cause: value });
}

/**
 * @param {(child: ChildProcess) => void | Promise<void>} terminate
 * @returns {CloudSmokeShutdownController}
 */
export function createCloudSmokeShutdownController(terminate) {
	if (typeof terminate !== "function") {
		throw new TypeError("terminate must be a function");
	}
	/** @type {Set<ChildProcess>} */
	const activeChildren = new Set();
	const abortController = new AbortController();
	/** @type {Promise<void> | undefined} */
	let shutdownPromise;
	/** @type {SignalError | undefined} */
	let reason;
	/** @type {string | undefined} */
	let requestedSignal;
	/** @type {SignalError | undefined} */
	let terminationFailureReason;

	/**
	 * @param {unknown} error
	 * @returns {SignalError}
	 */
	const terminationFailure = (error) => {
		if (terminationFailureReason) {
			return terminationFailureReason;
		}
		terminationFailureReason = createSignalError(
			`cloud smoke ${requestedSignal ?? "unknown"} child termination failed`,
			requestedSignal,
			error,
		);
		reason = terminationFailureReason;
		return terminationFailureReason;
	};

	/**
	 * @param {ChildProcess} child
	 * @returns {Promise<() => boolean>}
	 */
	const track = async (child) => {
		if (abortController.signal.aborted) {
			try {
				await terminate(child);
			} catch (error) {
				throw terminationFailure(error);
			}
			throw reason ?? new Error("cloud smoke shutdown requested");
		}
		activeChildren.add(child);
		const untrack = () => activeChildren.delete(child);
		if (typeof child.once === "function") {
			child.once("close", untrack);
		}
		return untrack;
	};

	/**
	 * @param {string} signalName
	 * @returns {Promise<Error>}
	 */
	const request = async (signalName) => {
		if (!abortController.signal.aborted) {
			requestedSignal = signalName;
			const interruptReason = createSignalError(`cloud smoke interrupted by ${signalName}`, signalName);
			reason = interruptReason;
			const terminations = [...activeChildren].map((child) => Promise.resolve().then(() => terminate(child)));
			shutdownPromise = (async () => {
				const results = await Promise.allSettled(terminations);
				const failed = results.find((result) => result.status === "rejected");
				if (failed) {
					throw terminationFailure(failed.reason);
				}
			})();
			abortController.abort(interruptReason);
		}
		await shutdownPromise;
		return reason ?? new Error(`cloud smoke interrupted by ${signalName}`);
	};

	return {
		signal: abortController.signal,
		track,
		request,
		get reason() {
			return reason;
		},
		wait: () => shutdownPromise ?? Promise.resolve(),
		throwIfRequested: () => {
			if (abortController.signal.aborted) {
				throw reason ?? new Error("cloud smoke shutdown requested");
			}
		},
	};
}

/**
 * @param {CloudSmokeShutdownController} shutdown
 * @param {Promise<unknown>} [tracking]
 * @returns {Promise<Error>}
 */
export async function awaitCloudSmokeShutdown(shutdown, tracking = Promise.resolve()) {
	const results = await Promise.allSettled([shutdown.wait(), tracking]);
	const failed = results.find((result) => result.status === "rejected");
	if (failed) {
		return toError(failed.reason, "cloud smoke shutdown failed");
	}
	return toError(shutdown.reason, "cloud smoke shutdown failed");
}

/**
 * @param {CloudSmokeShutdownController} shutdown
 * @returns {Promise<void>}
 */
export async function checkpointCloudSmokeShutdown(shutdown) {
	await new Promise((resolve) => {
		setImmediate(resolve);
	});
	shutdown.throwIfRequested();
}

/**
 * @param {(error: Error) => void} rejectPending
 * @returns {{ record: (error: Error) => void, throwIfFailed: () => void }}
 */
export function createCloudSmokeTerminalFailureState(rejectPending) {
	/** @type {Error | undefined} */
	let failure;
	return {
		record: (error) => {
			failure ??= error;
			rejectPending(failure);
		},
		throwIfFailed: () => {
			if (failure) {
				throw failure;
			}
		},
	};
}

/**
 * @param {CloudSmokeShutdownController} shutdown
 * @param {Promise<unknown>} tracking
 * @param {() => void | Promise<void>} terminateChild
 * @returns {Promise<Error | undefined>}
 */
export async function stopCloudSmokeTrackedChild(shutdown, tracking, terminateChild) {
	const termination = Promise.resolve().then(terminateChild);
	const [terminationResult] = await Promise.allSettled([termination]);
	if (shutdown.signal.aborted) {
		const results = await Promise.allSettled([shutdown.wait(), tracking, termination]);
		const failed = results.find((result) => result.status === "rejected");
		if (failed) {
			throw toError(failed.reason, "cloud smoke child termination failed");
		}
		return shutdown.reason;
	}
	if (terminationResult.status === "rejected") {
		throw toError(terminationResult.reason, "cloud smoke child termination failed");
	}
	return;
}

/**
 * @param {CloudSmokeShutdownController} shutdown
 * @param {() => void} onShutdown
 * @param {(error: Error) => void} onError
 * @param {Error} error
 * @returns {void}
 */
export function routeCloudSmokeChildError(shutdown, onShutdown, onError, error) {
	if (shutdown.signal.aborted) {
		onShutdown();
	} else {
		onError(error);
	}
}

/**
 * @param {ChildProcess} child
 * @param {CloudSmokeShutdownController} shutdown
 * @param {() => void} onShutdown
 * @param {(error: Error) => void} onError
 * @returns {(error: Error) => void}
 */
export function installCloudSmokeChildErrorHandlers(child, shutdown, onShutdown, onError) {
	/** @param {Error} error */
	const routeError = (error) => routeCloudSmokeChildError(shutdown, onShutdown, onError, error);
	child.once("error", routeError);
	child.stdin?.on("error", routeError);
	return routeError;
}

/**
 * @template T
 * @param {CloudSmokeShutdownController} shutdown
 * @param {boolean} timedOut
 * @param {() => void} onShutdown
 * @param {(result: T) => void} onClose
 * @param {T} result
 * @returns {void}
 */
export function routeCloudSmokeChildClose(shutdown, timedOut, onShutdown, onClose, result) {
	if (shutdown.signal.aborted) {
		onShutdown();
	} else if (!timedOut) {
		onClose(result);
	}
}

/**
 * @param {CloudSmokeShutdownController} shutdown
 * @param {{
 *   on: (signalName: string, handler: () => void) => unknown,
 *   off: (signalName: string, handler: () => void) => unknown,
 * }} [processLike]
 * @param {(signalName: string) => void} [onSignal]
 * @returns {() => void}
 */
export function installCloudSmokeSignalHandlers(shutdown, processLike = process, onSignal) {
	/** @type {Map<string, () => void>} */
	const handlers = new Map();
	for (const signalName of ["SIGINT", "SIGTERM"]) {
		const handler = () => {
			try {
				onSignal?.(signalName);
			} finally {
				shutdown.request(signalName).catch(() => {
					// Shutdown failure is surfaced through shutdown.wait()/reason.
				});
			}
		};
		handlers.set(signalName, handler);
		processLike.on(signalName, handler);
	}
	return () => {
		for (const [signalName, handler] of handlers) {
			processLike.off(signalName, handler);
		}
	};
}
