/** @import { ChildProcess, StdioOptions } from "node:child_process" */
/** @import { Readable } from "node:stream" */
import { spawn } from "node:child_process";

/**
 * @typedef {(command: string, args: readonly string[]) => Promise<void>} CompatibilityCommandRunner
 */

/**
 * @typedef {{
 *   cwd?: string | undefined;
 *   env?: NodeJS.ProcessEnv | undefined;
 *   input?: string | undefined;
 *   stdio?: StdioOptions | undefined;
 *   signal?: AbortSignal | undefined;
 *   timeout?: number | undefined;
 *   maxBuffer?: number | undefined;
 * }} CompatibilityCommandOptions
 */

/**
 * @typedef {{
 *   status: number | null;
 *   error: unknown;
 *   stdout: string;
 *   stderr: string;
 * }} CompatibilityCommandResult
 */

export const NATIVE_COMPATIBILITY_TEST_FILES = Object.freeze([
	"test/native-provider.test.mjs",
	"test/native-cursor-flow.test.mjs",
	"test/native-cursor-ownership.test.mjs",
	"test/native-cursor-preferences.test.mjs",
	"test/native-cursor-prompt.test.mjs",
]);

/**
 * Separate command watchdogs; a failed phase prevents every later phase.
 *
 * @param {CompatibilityCommandRunner} run
 * @returns {Promise<void>}
 */
export async function qualifySelectedHost(run) {
	await run("npm", ["run", "build"]);
	await run("npm", ["run", "check:runtime:built"]);
	await run(process.execPath, ["--test", ...NATIVE_COMPATIBILITY_TEST_FILES]);
}

/**
 * @param {string} command
 * @param {readonly string[]} args
 * @param {CompatibilityCommandOptions} options
 * @returns {number}
 */
function compatibilityTimeout(command, args, options) {
	const runtime = command === "npm" && args.length === 2 && args[0] === "run" && args[1] === "check:runtime:built";
	return options.timeout ?? (runtime ? 360_000 : 180_000);
}

/**
 * @param {ChildProcess} child
 * @returns {void}
 */
function killGroup(child) {
	if (child.pid === undefined) {
		return;
	}
	try {
		if (process.platform === "win32") {
			child.kill("SIGKILL");
		} else {
			process.kill(-child.pid, "SIGKILL");
		}
	} catch (error) {
		const isMissingProcess = typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH";
		if (!isMissingProcess) {
			throw error;
		}
	}
}

/**
 * Keep the event loop responsive to shutdown while owning the command and its descendants.
 *
 * @param {string} command
 * @param {readonly string[]} args
 * @param {CompatibilityCommandOptions} options
 * @returns {Promise<CompatibilityCommandResult>}
 */
export async function runCompatibilityCommand(command, args, options) {
	const { cwd, env, input, stdio, signal, maxBuffer = 8 * 1024 * 1024 } = options;
	signal?.throwIfAborted();
	const child = spawn(command, args, { cwd, env, stdio, detached: true });
	const timeout = compatibilityTimeout(command, args, options);
	/** @type {unknown} */
	let error;
	/**
	 * @param {unknown} reason
	 * @returns {void}
	 */
	function stop(reason) {
		error ??= reason;
		killGroup(child);
	}
	const abort = () => {
		stop(signal?.reason);
	};
	const timer =
		typeof timeout === "number" && !Number.isNaN(timeout) && timeout !== 0
			? setTimeout(() => {
					stop(Object.assign(new Error(`${command} timed out`), { code: "ETIMEDOUT" }));
				}, timeout)
			: undefined;
	signal?.addEventListener("abort", abort, { once: true });

	/**
	 * @param {Readable | null} stream
	 * @returns {Buffer[]}
	 */
	function capture(stream) {
		/** @type {Buffer[]} */
		const chunks = [];
		let bytes = 0;
		stream?.on("data", (/** @type {Buffer | string} */ chunk) => {
			const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
			bytes += buffer.length;
			if (bytes > maxBuffer) {
				stop(new Error(`${command} exceeded maxBuffer`));
			} else {
				chunks.push(buffer);
			}
		});
		return chunks;
	}
	try {
		const stdout = capture(child.stdout);
		const stderr = capture(child.stderr);
		child.on("error", stop);
		child.stdin?.on("error", stop);
		child.stdin?.end(input);
		const status = await new Promise((/** @type {(value: number | null) => void} */ resolve) => {
			child.once("close", resolve);
		});
		return { status, error, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
	} finally {
		if (timer !== undefined) {
			clearTimeout(timer);
		}
		signal?.removeEventListener("abort", abort);
	}
}
