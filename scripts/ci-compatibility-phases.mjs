import { spawn } from "node:child_process";

export const NATIVE_COMPATIBILITY_TEST_FILES = Object.freeze([
	"test/native-provider.test.mjs",
	"test/native-cursor-flow.test.mjs",
	"test/native-cursor-ownership.test.mjs",
	"test/native-cursor-preferences.test.mjs",
	"test/native-cursor-prompt.test.mjs",
]);

/** Separate command watchdogs; a failed phase prevents every later phase. */
export async function qualifySelectedHost(run) {
	await run("npm", ["run", "build"]);
	await run("npm", ["run", "check:runtime"]);
	await run(process.execPath, ["--test", ...NATIVE_COMPATIBILITY_TEST_FILES]);
}

function compatibilityTimeout(command, args, options) {
	const runtime = command === "npm" && args.length === 2 && args[0] === "run" && args[1] === "check:runtime";
	return options.timeout ?? (runtime ? 360_000 : 180_000);
}

function killGroup(child) {
	if (!child.pid) {
		return;
	}
	try {
		if (process.platform === "win32") {
			child.kill("SIGKILL");
		} else {
			process.kill(-child.pid, "SIGKILL");
		}
	} catch (error) {
		if (error.code !== "ESRCH") {
			throw error;
		}
	}
}

/** Keep the event loop responsive to shutdown while owning the command and its descendants. */
export async function runCompatibilityCommand(command, args, options) {
	const { cwd, env, input, stdio, signal, maxBuffer = 8 * 1024 * 1024 } = options;
	signal?.throwIfAborted();
	const child = spawn(command, args, { cwd, env, stdio, detached: true });
	const timeout = compatibilityTimeout(command, args, options);
	let error;
	function stop(reason) {
		error ??= reason;
		killGroup(child);
	}
	const abort = () => stop(signal.reason);
	const timer =
		timeout && setTimeout(() => stop(Object.assign(new Error(command + " timed out"), { code: "ETIMEDOUT" })), timeout);
	signal?.addEventListener("abort", abort, { once: true });

	function capture(stream) {
		const chunks = [];
		let bytes = 0;
		stream?.on("data", (chunk) => {
			bytes += chunk.length;
			if (bytes > maxBuffer) {
				stop(new Error(command + " exceeded maxBuffer"));
			} else {
				chunks.push(chunk);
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
		const status = await new Promise((resolve) => child.once("close", resolve));
		return { status, error, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
	} finally {
		if (timer) {
			clearTimeout(timer);
		}
		signal?.removeEventListener("abort", abort);
	}
}
