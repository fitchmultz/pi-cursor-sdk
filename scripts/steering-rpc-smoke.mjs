#!/usr/bin/env node
/** @import { ChildProcess } from "node:child_process" */
/**
 * RPC steering smoke: queue steer after a native-replay tool-use turn completes execution.
 */
import { spawn, spawnSync } from "node:child_process";
import { accessSync, chmodSync, constants, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	CHILD_PROCESS_TREE_SPAWN_OPTIONS,
	describeProcessExit,
	parseJsonLines,
	terminateChild,
	waitForChildClose,
} from "./lib/cursor-child-process.mjs";
import { apiKeySecretsFromProcess } from "./lib/cursor-cli-args.mjs";
import { buildCursorSmokeEnv, CURSOR_SDK_EVENT_DEBUG_ENV_NAMES } from "./lib/cursor-smoke-env.mjs";
import { ensureBuilt } from "./lib/ensure-built.mjs";
import { scrubSensitiveText } from "../shared/cursor-sensitive-text.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const DEBUG_ENV_NAMES = CURSOR_SDK_EVENT_DEBUG_ENV_NAMES;
const DEFAULT_CHILD_CLOSE_TIMEOUT_MS = 30_000;

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} error
 * @returns {Error}
 */
function toError(error) {
	return error instanceof Error ? error : new Error(String(error));
}

function printHelp() {
	console.log(`RPC steering smoke for pi-cursor-sdk live runs.

Usage:
  node scripts/steering-rpc-smoke.mjs

Environment:
  SMOKE_SESSION_DIR            Session directory for the RPC pi run. Defaults to /tmp/pi-cursor-steer-smoke-<timestamp>.
  PI_BIN                       Optional absolute pi executable path. smoke:live injects the parent-resolved path.
  CURSOR_API_KEY               Optional fallback auth. Stored pi auth in ~/.pi/agent/auth.json is also supported.

Options:
  -h, --help                   Show this help.
  --self-test                  Run the fake-PATH resolver probe without launching pi.

Exit codes:
  0  steering scenario completed without AgentBusyError; STEER_OK and STEER_CHAIN present
  1  validation failure, timeout, AgentBusyError, or non-zero pi exit

Notes:
  - Runs pi in RPC mode with native tool replay enabled and the pi bridge disabled.
  - Sends steer after the replayed bash tool finishes execution (post toolResult boundary).
  - Prints a single JSON result line on success; errors go to stderr.`);
}

/**
 * @param {string} message
 * @returns {never}
 */
function fail(message) {
	throw new Error(message);
}

/**
 * @param {string} text
 * @returns {string}
 */
function scrubForReport(text) {
	let scrubbed = scrubSensitiveText(text);
	for (const secret of apiKeySecretsFromProcess()) {
		if (secret !== undefined && secret !== "") {
			scrubbed = scrubSensitiveText(scrubbed, secret);
		}
	}
	return scrubbed;
}

/**
 * @param {string} stdout
 * @param {string} stderr
 * @returns {string}
 */
function smokeOutputTail(stdout, stderr) {
	return `stdoutTail=${scrubForReport(stdout.slice(-2000))}\nstderrTail=${scrubForReport(stderr.slice(-2000))}`;
}

/**
 * @param {ChildProcess} child
 * @param {number} timeoutMs
 * @param {() => string} [outputSummary]
 * @returns {Promise<number>}
 */
async function waitForChildCloseWithTimeout(child, timeoutMs, outputSummary = () => "") {
	/** @type {NodeJS.Timeout | undefined} */
	let timeout;
	try {
		/** @type {Promise<never>} */
		const deadline = new Promise((_resolve, reject) => {
			timeout = setTimeout(() => {
				const summary = outputSummary();
				reject(
					new Error(
						`pi did not exit and close its output within ${timeoutMs}ms after agent_settled${summary !== "" ? `\n${summary}` : ""}`,
					),
				);
			}, timeoutMs);
		});
		return await Promise.race([waitForChildClose(child), deadline]);
	} finally {
		if (timeout !== undefined) {
			clearTimeout(timeout);
		}
	}
}

/**
 * @param {string} path
 * @returns {boolean}
 */
function isExecutable(path) {
	try {
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * @param {string} command
 * @param {string} [envPath]
 * @returns {string}
 */
function resolveCommand(command, envPath = process.env["PATH"] ?? "") {
	if (command.trim() === "") {
		fail("empty command name");
	}
	if (command.includes("/")) {
		const path = resolve(command);
		if (!isExecutable(path)) {
			fail(`${command} is not executable`);
		}
		return path;
	}
	for (const entry of envPath.split(delimiter)) {
		if (entry === "") {
			continue;
		}
		const candidate = resolve(entry, command);
		if (isExecutable(candidate)) {
			return candidate;
		}
	}
	fail(`${command} is required on PATH`);
}

/**
 * @returns {string}
 */
function resolvePiBin() {
	const configured = process.env["PI_BIN"]?.trim();
	const path = configured !== undefined && configured !== "" ? configured : resolveCommand("pi");
	if (!path.startsWith("/")) {
		fail(`PI_BIN must be an absolute path when provided: ${path}`);
	}
	return path;
}

/**
 * @param {readonly unknown[]} events
 * @returns {string}
 */
function assistantText(events) {
	/** @type {string[]} */
	const messages = [];
	for (const event of events) {
		if (!isRecord(event) || event["type"] !== "message_end" || !isRecord(event["message"])) {
			continue;
		}
		if (event["message"]["role"] !== "assistant" || !Array.isArray(event["message"]["content"])) {
			continue;
		}
		/** @type {string[]} */
		const parts = [];
		for (const block of event["message"]["content"]) {
			if (isRecord(block) && block["type"] === "text" && typeof block["text"] === "string") {
				parts.push(block["text"]);
			}
		}
		messages.push(parts.join("\n"));
	}
	return messages.join("\n");
}

/**
 * @param {readonly unknown[]} events
 * @returns {boolean}
 */
function hasToolUseTurn(events) {
	return events.some(
		(event) =>
			isRecord(event) &&
			event["type"] === "message_end" &&
			isRecord(event["message"]) &&
			event["message"]["role"] === "assistant" &&
			event["message"]["stopReason"] === "toolUse",
	);
}

/**
 * @param {readonly unknown[]} events
 * @returns {boolean}
 */
function hasToolExecutionEnd(events) {
	return events.some((event) => isRecord(event) && event["type"] === "tool_execution_end");
}

/**
 * @typedef {{ code: number | null; signal: NodeJS.Signals | null }} ProcessExitState
 */

/**
 * Polls pi's stdout until one smoke phase is reached. Once pi has exited and closed its output no more
 * events can arrive, so the phase fails with pi's exit instead of polling out the timeout.
 *
 * @param {() => string} getStdout
 * @param {(events: unknown[]) => boolean} predicate
 * @param {{
 *   phase: string;
 *   getExit: () => ProcessExitState | undefined;
 *   getError: () => Error | undefined;
 *   getStderr: () => string;
 *   timeoutMs?: number;
 * }} options
 * @returns {Promise<unknown[]>}
 */
function waitFor(getStdout, predicate, { phase, getExit, getError, getStderr, timeoutMs = 300_000 }) {
	const start = Date.now();
	return new Promise((resolvePromise, rejectPromise) => {
		const tick = () => {
			const events = parseJsonLines(getStdout());
			const error = getError();
			if (error === undefined && predicate(events)) {
				resolvePromise(events);
				return;
			}
			const exit = getExit();
			if (exit !== undefined || error !== undefined) {
				const status = exit !== undefined ? `exited (${describeProcessExit(exit.code, exit.signal)})` : "RPC failed";
				const detail = error !== undefined ? `: ${error.message}` : "";
				rejectPromise(new Error(`pi ${status} before ${phase}${detail}\n${smokeOutputTail(getStdout(), getStderr())}`));
				return;
			}
			if (Date.now() - start > timeoutMs) {
				rejectPromise(
					new Error(
						`timeout after ${timeoutMs}ms waiting for ${phase}\nassistantText=${assistantText(events)}\n${smokeOutputTail(getStdout(), getStderr())}`,
					),
				);
				return;
			}
			setTimeout(tick, 500);
		};
		tick();
	});
}

/**
 * @param {Record<string, string | undefined>} [baseEnv]
 * @param {string} [nodePath]
 * @returns {Record<string, string | undefined>}
 */
function buildPiRpcEnv(baseEnv = process.env, nodePath = process.execPath) {
	return buildCursorSmokeEnv({
		baseEnv,
		nodePath,
		settingSources: "none",
		nativeToolDisplay: true,
		registerNativeTools: true,
		bridge: false,
	});
}

/**
 * @param {string} sessionDir
 * @param {string} piBin
 * @returns {Promise<{ ok: true; sessionDir: string; steerOk: true; steerChain: true }>}
 */
async function runPiRpcSmoke(sessionDir, piBin) {
	const args = [
		"--approve",
		"-e",
		root,
		"--cursor-no-fast",
		"--model",
		"cursor/grok-4.6",
		"--mode",
		"rpc",
		"--session-dir",
		sessionDir,
	];
	const env = buildPiRpcEnv();

	const child = spawn(piBin, args, {
		cwd: root,
		env,
		stdio: ["pipe", "pipe", "pipe"],
		...CHILD_PROCESS_TREE_SPAWN_OPTIONS,
	});
	let closed = false;
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (/** @type {Buffer | string} */ chunk) => {
		stdout += String(chunk);
	});
	child.stderr.on("data", (/** @type {Buffer | string} */ chunk) => {
		stderr += String(chunk);
	});
	// Node emits close after pi exits and its stdio closes, so every output chunk has arrived by then.
	/** @type {ProcessExitState | undefined} */
	let piExit;
	child.once("close", (code, signal) => {
		piExit = { code, signal };
	});
	// A child can exit between the writable check and the OS accepting the write.
	// Keep asynchronous spawn/write errors on the same failure and cleanup path.
	/** @type {Error | undefined} */
	let rpcError;
	/**
	 * @param {Error} error
	 * @returns {void}
	 */
	const recordError = (error) => {
		rpcError ??= error;
	};
	child.once("error", recordError);
	child.stdin.on("error", recordError);
	/**
	 * @param {string} phase
	 */
	const phaseOptions = (phase) => ({ phase, getExit: () => piExit, getError: () => rpcError, getStderr: () => stderr });

	/**
	 * @param {Record<string, unknown>} obj
	 * @returns {void}
	 */
	const send = (obj) => {
		if (!child.stdin.writable) {
			fail("pi stdin closed before smoke command could be sent");
		}
		child.stdin.write(`${JSON.stringify(obj)}\n`);
	};

	try {
		send({
			type: "prompt",
			message:
				"Steering smoke. Use bash once to run: git status --short. Do not answer until after the tool completes. Final answer must include STEER_OK=yes.",
		});

		await waitFor(
			() => stdout,
			(events) => hasToolUseTurn(events),
			phaseOptions("the tool-use turn"),
		);

		await waitFor(
			() => stdout,
			(events) => hasToolExecutionEnd(events),
			phaseOptions("the tool execution ended"),
		);

		send({ type: "steer", message: "and also include STEER_CHAIN=ok in the final answer" });

		await waitFor(
			() => stdout,
			(events) => {
				const text = assistantText(events);
				return (
					text.includes("STEER_OK=yes") &&
					text.includes("STEER_CHAIN=ok") &&
					events.some((event) => isRecord(event) && event["type"] === "agent_settled")
				);
			},
			phaseOptions("agent_settled with STEER_OK=yes and STEER_CHAIN=ok"),
		);

		const combined = stdout + stderr;
		if (/already has active run|AgentBusyError/i.test(combined)) {
			fail("AgentBusyError detected in smoke output");
		}

		const text = assistantText(parseJsonLines(stdout));
		if (!text.includes("STEER_OK=yes")) {
			fail(`missing STEER_OK=yes in assistant output: ${text.slice(0, 500)}`);
		}
		if (!text.includes("STEER_CHAIN=ok")) {
			fail(`missing STEER_CHAIN=ok in assistant output: ${text.slice(0, 500)}`);
		}

		child.stdin.end();
		const exitCode = await waitForChildCloseWithTimeout(child, DEFAULT_CHILD_CLOSE_TIMEOUT_MS, () =>
			smokeOutputTail(stdout, stderr),
		);
		closed = true;
		if (rpcError !== undefined) {
			throw toError(rpcError);
		}
		if (exitCode !== 0) {
			const status = child.signalCode !== null ? `was killed by ${child.signalCode}` : `exited ${exitCode}`;
			fail(`pi ${status}\nstderr=${scrubForReport(stderr.slice(-2000))}`);
		}

		return {
			ok: true,
			sessionDir,
			steerOk: true,
			steerChain: true,
		};
	} finally {
		if (!closed) {
			await terminateChild(child);
		}
	}
}

/**
 * @param {string} tempDir
 * @param {string} fakePi
 * @param {string} fakeNodeMarker
 * @param {string} hostilePath
 * @returns {void}
 */
function assertHostileEnvIsolation(tempDir, fakePi, fakeNodeMarker, hostilePath) {
	if (resolvePiBin() !== fakePi) {
		fail("self-test failed: resolvePiBin should use PATH when PI_BIN is absent");
	}
	process.env["PI_BIN"] = fakePi;
	if (resolvePiBin() !== fakePi) {
		fail("self-test failed: resolvePiBin should honor absolute PI_BIN");
	}
	const hostileEnv = buildPiRpcEnv({
		...Object.fromEntries(DEBUG_ENV_NAMES.map((name) => [name, join(tempDir, name)])),
		PATH: hostilePath,
		PI_CURSOR_REGISTER_NATIVE_TOOLS: "0",
		PI_CURSOR_SETTING_SOURCES: "all",
		PI_CURSOR_PI_TOOL_BRIDGE: "1",
	});
	if ((hostileEnv["PATH"] ?? "").split(delimiter)[0] !== dirname(process.execPath)) {
		fail("self-test failed: sealed PATH should start with resolved node directory");
	}
	if (hostileEnv["PI_CURSOR_REGISTER_NATIVE_TOOLS"] !== "1") {
		fail("self-test failed: native registration should be forced on");
	}
	if (hostileEnv["PI_CURSOR_SETTING_SOURCES"] !== "none") {
		fail("self-test failed: setting sources should be forced off");
	}
	if (hostileEnv["PI_CURSOR_PI_TOOL_BRIDGE"] !== "0") {
		fail("self-test failed: bridge should be forced off");
	}
	for (const name of DEBUG_ENV_NAMES) {
		if (name in hostileEnv) {
			fail(`self-test failed: ${name} should be cleared`);
		}
	}
	const probe = spawnSync(fakePi, ["--version"], { cwd: root, env: hostileEnv, encoding: "utf8" });
	if (probe.status !== 0) {
		fail(`self-test failed: fake pi shim exited ${probe.status ?? "null"}; stderr=${probe.stderr}`);
	}
	let fakeNodeUsed = false;
	try {
		accessSync(fakeNodeMarker, constants.F_OK);
		fakeNodeUsed = true;
	} catch {
		// Expected: sealed PATH should keep /usr/bin/env node away from the hostile fake node.
	}
	if (fakeNodeUsed) {
		fail("self-test failed: steering child env used hostile fake node");
	}
}

/**
 * @param {string} tempDir
 * @param {string} fakePi
 * @returns {Promise<void>}
 */
async function assertEarlyExitAndTimeout(tempDir, fakePi) {
	// Read the prompt before exiting so this probes an early exit, not a race with the first write.
	const earlyExit = await Promise.race([
		runPiRpcSmoke(join(tempDir, "early-exit-session"), fakePi).then(
			() => "resolved",
			(/** @type {unknown} */ error) => (error instanceof Error ? error.message : String(error)),
		),
		new Promise((/** @type {(value: string) => void} */ resolvePromise) => {
			setTimeout(() => {
				resolvePromise("still polling after 10000ms");
			}, 10_000).unref();
		}),
	]);
	if (!earlyExit.startsWith("pi exited (exit code 0) before the tool-use turn")) {
		fail(`self-test failed: early pi exit should fail the first phase with that exit: ${earlyExit}`);
	}
	const hangingChild = spawn(process.execPath, ["-e", "setTimeout(() => {}, 5_000)"], {
		stdio: "ignore",
		...CHILD_PROCESS_TREE_SPAWN_OPTIONS,
	});
	let closeTimedOut = false;
	try {
		await waitForChildCloseWithTimeout(hangingChild, 10, () => smokeOutputTail("STEER_OK=yes", ""));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		closeTimedOut =
			message.includes("pi did not exit and close its output within 10ms after agent_settled") &&
			message.includes("stdoutTail=STEER_OK=yes");
	} finally {
		await terminateChild(hangingChild);
	}
	if (!closeTimedOut) {
		fail("self-test failed: post-agent_settled child close wait should be bounded and report output tail");
	}
}

/**
 * @returns {Promise<void>}
 */
async function runSelfTest() {
	const tempDir = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-steering-self-test-"));
	try {
		const binDir = join(tempDir, "bin");
		mkdirSync(binDir, { recursive: true });
		const fakePi = join(binDir, "pi");
		const fakeNode = join(binDir, "node");
		const fakeNodeMarker = join(tempDir, "fake-node-used");
		writeFileSync(
			fakePi,
			`#!/usr/bin/env node
if (!process.argv.includes("--version")) process.stdin.once("data", () => process.exit(0));
`,
			"utf8",
		);
		writeFileSync(fakeNode, `#!/bin/sh\necho fake-node-used > ${JSON.stringify(fakeNodeMarker)}\nexit 99\n`, "utf8");
		chmodSync(fakePi, 0o755);
		chmodSync(fakeNode, 0o755);
		const hostilePath = `${binDir}${delimiter}${process.env["PATH"] ?? ""}`;
		if (buildPiRpcEnv({ PATH: "" })["PATH"]?.includes(delimiter) === true) {
			fail("self-test failed: empty inherited PATH left an empty PATH segment");
		}
		if (resolveCommand("pi", hostilePath) !== fakePi) {
			fail("self-test failed: direct PATH resolver did not prefer fake PATH head");
		}
		const originalPiBin = process.env["PI_BIN"];
		const originalPath = process.env["PATH"];
		try {
			delete process.env["PI_BIN"];
			process.env["PATH"] = hostilePath;
			assertHostileEnvIsolation(tempDir, fakePi, fakeNodeMarker, hostilePath);
			await assertEarlyExitAndTimeout(tempDir, fakePi);
		} finally {
			if (originalPiBin === undefined) {
				delete process.env["PI_BIN"];
			} else {
				process.env["PI_BIN"] = originalPiBin;
			}
			if (originalPath === undefined) {
				delete process.env["PATH"];
			} else {
				process.env["PATH"] = originalPath;
			}
		}
		console.log("[steering-rpc-smoke] self-test PASS");
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
	}
}

/**
 * @returns {Promise<void>}
 */
async function main() {
	if (process.argv.includes("-h") || process.argv.includes("--help")) {
		printHelp();
		return;
	}
	if (process.argv.includes("--self-test")) {
		await runSelfTest();
		return;
	}
	ensureBuilt();

	const sessionDir = process.env["SMOKE_SESSION_DIR"] ?? join("/tmp", `pi-cursor-steer-smoke-${Date.now()}`);
	const piBin = resolvePiBin();
	mkdirSync(sessionDir, { recursive: true });
	console.log(JSON.stringify(await runPiRpcSmoke(sessionDir, piBin)));
}

main().catch((/** @type {unknown} */ error) => {
	let scrubbed = scrubSensitiveText(error instanceof Error ? error.message : String(error));
	for (const secret of apiKeySecretsFromProcess()) {
		if (secret !== undefined && secret !== "") {
			scrubbed = scrubSensitiveText(scrubbed, secret);
		}
	}
	console.error(scrubbed);
	process.exitCode = 1;
});
