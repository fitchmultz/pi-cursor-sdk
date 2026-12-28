import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { CHILD_PROCESS_TREE_SPAWN_OPTIONS, terminateChild } from "./cursor-child-process.mjs";
import { createPiRpcChannel } from "./cursor-pi-rpc.mjs";
import {
	awaitCloudSmokeShutdown,
	createCloudSmokeTerminalFailureState,
	installCloudSmokeChildErrorHandlers,
	routeCloudSmokeChildClose,
	stopCloudSmokeTrackedChild,
} from "./cloud-smoke-shutdown.mjs";

/**
 * @typedef {import("./cloud-smoke-shutdown.mjs").CloudSmokeShutdownController} CloudSmokeShutdownController
 * @typedef {import("./cursor-pi-rpc.mjs").PiRpcRecord} PiRpcRecord
 * @typedef {import("./cursor-pi-rpc.mjs").PiRpcResponse} PiRpcResponse
 */

/**
 * @typedef {{
 *   code: number | null,
 *   signal: NodeJS.Signals | null,
 *   stdout: string,
 *   stderr: string,
 * }} CloudSmokePiRunResult
 */

/**
 * @param {string | Buffer} chunk
 * @returns {string}
 */
function chunkToUtf8(chunk) {
	return typeof chunk === "string" ? chunk : chunk.toString("utf8");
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
 * @param {{
 *   root: string,
 *   model: string,
 *   shutdown: CloudSmokeShutdownController,
 *   buildEnv: (artifactDir: string, options?: Record<string, unknown>) => NodeJS.ProcessEnv,
 *   buildWorkspace: (artifactDir: string) => string,
 * }} options
 * @returns {{
 *   runPi: (options: {
 *     artifactDir: string,
 *     envOptions?: Record<string, unknown> | undefined,
 *     message: string,
 *     sessionId: string,
 *     timeoutMs: number,
 *   }) => Promise<CloudSmokePiRunResult>,
 *   startRpc: (options: {
 *     artifactDir: string,
 *     contextHandoff?: string | undefined,
 *     sessionId: string,
 *     envOptions?: Record<string, unknown> | undefined,
 *   }) => Promise<{
 *     events: PiRpcRecord[],
 *     send: (type: string, extra?: Record<string, unknown>, timeoutMs?: number) => Promise<PiRpcResponse>,
 *     stop: () => Promise<void>,
 *     throwIfFailed: () => void,
 *     readonly stderr: string,
 *   }>,
 * }}
 */
export function createCloudSmokePiRunner({ root, model, shutdown, buildEnv, buildWorkspace }) {
	/** @returns {string} */
	const findPiBin = () => {
		const local = join(root, "node_modules", ".bin", "pi");
		return existsSync(local) ? local : "pi";
	};

	/**
	 * @param {string} artifactDir
	 * @param {Record<string, unknown>} envOptions
	 * @returns {{ sessionDir: string, cwd: string, env: NodeJS.ProcessEnv }}
	 */
	const prepareSpawnContext = (artifactDir, envOptions) => {
		const sessionDir = join(artifactDir, "sessions");
		mkdirSync(sessionDir, { recursive: true });
		return {
			sessionDir,
			cwd: buildWorkspace(artifactDir),
			env: buildEnv(artifactDir, envOptions),
		};
	};

	/**
	 * @param {{
	 *   artifactDir: string,
	 *   envOptions?: Record<string, unknown> | undefined,
	 *   message: string,
	 *   sessionId: string,
	 *   timeoutMs: number,
	 * }} options
	 * @returns {Promise<CloudSmokePiRunResult>}
	 */
	const runPi = ({ artifactDir, envOptions = {}, message, sessionId, timeoutMs }) => {
		shutdown.throwIfRequested();
		const { sessionDir, cwd, env } = prepareSpawnContext(artifactDir, envOptions);
		const child = spawn(
			findPiBin(),
			[
				"-e",
				root,
				"--model",
				model,
				"--approve",
				"--session-dir",
				sessionDir,
				"--session-id",
				sessionId,
				"-p",
				message,
			],
			{
				cwd,
				env,
				stdio: ["ignore", "pipe", "pipe"],
				...CHILD_PROCESS_TREE_SPAWN_OPTIONS,
			},
		);
		const tracking = shutdown.track(child);
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (/** @type {string | Buffer} */ chunk) => {
			stdout += chunkToUtf8(chunk);
		});
		child.stderr.on("data", (/** @type {string | Buffer} */ chunk) => {
			stderr += chunkToUtf8(chunk);
		});
		return new Promise((resolveRun, rejectRun) => {
			let settled = false;
			let timeoutStarted = false;
			/** @type {Promise<void>} */
			let timeoutTermination = Promise.resolve();
			/**
			 * @template T
			 * @param {(value: T) => void} callback
			 * @param {T} value
			 * @returns {void}
			 */
			const settle = (callback, value) => {
				if (settled) {
					return;
				}
				settled = true;
				clearTimeout(timer);
				shutdown.signal.removeEventListener("abort", onShutdown);
				callback(value);
			};
			const onShutdown = () => {
				const termination = (async () => {
					const results = await Promise.allSettled([tracking, timeoutTermination]);
					const failed = results.find((result) => result.status === "rejected");
					if (failed) {
						throw toError(failed.reason, "cloud smoke child termination failed");
					}
				})();
				awaitCloudSmokeShutdown(shutdown, termination)
					.then((error) => {
						settle(rejectRun, error);
						return true;
					})
					.catch((/** @type {unknown} */ error) => {
						settle(rejectRun, toError(error, "cloud smoke shutdown failed"));
					});
			};
			const timer = setTimeout(() => {
				if (shutdown.signal.aborted) {
					onShutdown();
					return;
				}
				timeoutStarted = true;
				timeoutTermination = terminateChild(child);
				timeoutTermination
					.then(() => {
						if (shutdown.signal.aborted) {
							onShutdown();
						} else {
							settle(rejectRun, new Error(`pi cloud smoke timed out after ${timeoutMs}ms`));
						}
						return true;
					})
					.catch((/** @type {unknown} */ error) => {
						if (shutdown.signal.aborted) {
							onShutdown();
						} else {
							settle(
								rejectRun,
								new Error(
									`pi cloud smoke timed out and cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
									{ cause: error },
								),
							);
						}
					});
			}, timeoutMs);
			shutdown.signal.addEventListener("abort", onShutdown, { once: true });
			if (shutdown.signal.aborted) {
				onShutdown();
			}
			tracking.catch((/** @type {unknown} */ error) => {
				if (shutdown.signal.aborted) {
					onShutdown();
				} else {
					settle(rejectRun, toError(error, "cloud smoke child tracking failed"));
				}
			});
			child.once("error", (error) => {
				routeCloudSmokeChildClose(
					shutdown,
					timeoutStarted,
					onShutdown,
					(failure) => {
						settle(rejectRun, failure);
					},
					error,
				);
			});
			child.once("close", (code, signal) => {
				routeCloudSmokeChildClose(
					shutdown,
					timeoutStarted,
					onShutdown,
					(result) => {
						settle(resolveRun, result);
					},
					{
						code,
						signal,
						stdout,
						stderr,
					},
				);
			});
		});
	};

	/**
	 * @param {{
	 *   artifactDir: string,
	 *   contextHandoff?: string | undefined,
	 *   sessionId: string,
	 *   envOptions?: Record<string, unknown> | undefined,
	 * }} options
	 */
	const startRpc = async ({ artifactDir, contextHandoff = "fresh", sessionId, envOptions = {} }) => {
		shutdown.throwIfRequested();
		const { sessionDir, cwd, env } = prepareSpawnContext(artifactDir, { contextHandoff, ...envOptions });
		const child = spawn(
			findPiBin(),
			[
				"--mode",
				"rpc",
				"-e",
				root,
				"--model",
				model,
				"--approve",
				"--session-dir",
				sessionDir,
				"--session-id",
				sessionId,
			],
			{
				cwd,
				env,
				stdio: ["pipe", "pipe", "pipe"],
				...CHILD_PROCESS_TREE_SPAWN_OPTIONS,
			},
		);
		const tracking = shutdown.track(child);
		const rpc = createPiRpcChannel(child, { idPrefix: "cloud_smoke" });
		const terminalState = createCloudSmokeTerminalFailureState((error) => {
			rpc.close(error);
		});
		// After a shutdown request, nothing settles until child termination completes.
		const rejectAfterShutdown = () => {
			rpc.close(awaitCloudSmokeShutdown(shutdown, tracking));
		};
		shutdown.signal.addEventListener("abort", rejectAfterShutdown, { once: true });
		if (shutdown.signal.aborted) {
			rejectAfterShutdown();
		}
		installCloudSmokeChildErrorHandlers(child, shutdown, rejectAfterShutdown, (error) => {
			terminalState.record(error);
		});
		child.once("close", () => {
			shutdown.signal.removeEventListener("abort", rejectAfterShutdown);
			if (shutdown.signal.aborted) {
				rejectAfterShutdown();
			} else {
				terminalState.record(new Error(`cloud smoke RPC exited. Stderr: ${rpc.stderr}`));
			}
		});
		/**
		 * @param {string} type
		 * @param {Record<string, unknown>} [extra]
		 * @param {number} [timeoutMs]
		 * @returns {Promise<PiRpcResponse>}
		 */
		const send = async (type, extra = {}, timeoutMs = 120_000) => {
			shutdown.throwIfRequested();
			terminalState.throwIfFailed();
			return await rpc.send(type, extra, timeoutMs);
		};
		const stop = async () => {
			shutdown.signal.removeEventListener("abort", rejectAfterShutdown);
			if (!shutdown.signal.aborted) {
				terminalState.record(new Error("cloud smoke RPC stopped"));
			}
			try {
				const shutdownReason = await stopCloudSmokeTrackedChild(shutdown, tracking, () =>
					terminateChild(child, { graceMs: 15_000 }),
				);
				if (shutdownReason) {
					rpc.close(shutdownReason);
				}
			} catch (error) {
				rpc.close(toError(error, "cloud smoke RPC stop failed"));
				throw error;
			}
		};
		try {
			await tracking;
			if (shutdown.signal.aborted) {
				throw await awaitCloudSmokeShutdown(shutdown, tracking);
			}
		} catch (error) {
			rpc.close(toError(error, "cloud smoke RPC startup failed"));
			throw error;
		}
		return {
			events: rpc.events,
			send,
			stop,
			throwIfFailed: () => {
				terminalState.throwIfFailed();
			},
			get stderr() {
				return rpc.stderr;
			},
		};
	};

	return { runPi, startRpc };
}
