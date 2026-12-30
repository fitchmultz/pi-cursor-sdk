/**
 * Crabbox runner — thin wrapper around the Crabbox CLI.
 *
 * Handles warmup, sync-aware run, stop, and artifact collection.
 * Never prints CURSOR_API_KEY.
 */

import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { DEFAULT_CHILD_SHUTDOWN_GRACE_MS, signalChild } from "../lib/cursor-child-process.mjs";

/** @typedef {Partial<typeof import("../../platform-smoke.config.mjs").default> & {signal?:AbortSignal,artifactRoot:string}} SmokeConfig */
/** @typedef {Omit<Partial<SmokeConfig>,"requiredCrabbox"> & {requiredCrabbox?:{install?:string,version?:string,minVersion?:string,commit?:string}}} CrabboxConfig */
/** @typedef {{stdout:string,stderr:string,code:number,signal:NodeJS.Signals|null}} CommandResult */
/** @typedef {{env?:NodeJS.ProcessEnv|undefined,allowEnv?:string[]|undefined,signal?:AbortSignal|undefined,timeout?:number,spawnOpts?:import("node:child_process").SpawnOptionsWithoutStdio}} ExecOptions */
/** @typedef {ExecOptions & {config?:CrabboxConfig,shell?:boolean,sync?:boolean|undefined,freshSync?:boolean,captureStdoutPath?:string}} RunOptions */
const CRABBOX_BIN = env("PLATFORM_SMOKE_CRABBOX", "crabbox");

/**
 * @param {string} name
 * @param {string} fallback=""
 */
function env(name, fallback = "") {
	const value = process.env[name];
	return value !== undefined && value.length > 0 ? value : fallback;
}

/** @param {CrabboxConfig} [config] */
export function ensureUbuntuContainerImage(config = {}) {
	const override = env("PLATFORM_SMOKE_UBUNTU_IMAGE");
	if (override.length > 0) {
		return override;
	}
	const image = config.ubuntuContainerImage;
	const baseImage = config.ubuntuContainerBaseImage;
	const nodeImage = config.ubuntuContainerNodeImage;
	if (
		image === undefined ||
		image === "" ||
		baseImage === undefined ||
		baseImage === "" ||
		nodeImage === undefined ||
		nodeImage === ""
	) {
		throw new Error(
			"platform smoke config requires ubuntuContainerImage, ubuntuContainerBaseImage and ubuntuContainerNodeImage",
		);
	}
	const childEnv = { ...process.env };
	delete childEnv["CURSOR_API_KEY"];
	execFileSync("docker", ["build", "--quiet", "--tag", image, "-"], {
		env: childEnv,
		input: `FROM ${nodeImage} AS node\nFROM ${baseImage}\nUSER root\nCOPY --from=node /usr/local/bin/node /usr/local/bin/node\n`,
		stdio: ["pipe", "pipe", "pipe"],
		timeout: 300_000,
	});
	return image;
}

/** @param {ExecOptions} [opts] */
function buildCrabboxEnv(opts = {}) {
	/** @type {NodeJS.ProcessEnv} */
	const childEnv = { ...process.env, CRABBOX_SYNC_GIT_SEED: "false", ...opts.env };
	const allowed = new Set(opts.allowEnv ?? []);
	if (!allowed.has("CURSOR_API_KEY")) {
		delete childEnv["CURSOR_API_KEY"];
	}
	return childEnv;
}

/** Run a crabbox command, returning stdout+stderr+exit+signal. */
/**
 * @param {string[]} args
 * @param {ExecOptions} [opts]
 * @returns {Promise<CommandResult>}
 */
export function execCrabbox(args, opts = {}) {
	if (opts.signal?.aborted === true) {
		return Promise.resolve({
			stdout: "",
			stderr: "",
			code: 1,
			signal: "SIGTERM",
		});
	}
	return new Promise((resolvePromise) => {
		const timeoutMs = opts.timeout ?? 0;
		const child = spawn(CRABBOX_BIN, args, {
			stdio: ["pipe", "pipe", "pipe"],
			env: buildCrabboxEnv(opts),
			...opts.spawnOpts,
			detached: process.platform !== "win32",
		});

		/** @type {Buffer[]} */
		const stdoutChunks = [];
		/** @type {Buffer[]} */
		const stderrChunks = [];
		/** @type {NodeJS.Timeout|undefined} */
		let timeout;
		/** @type {NodeJS.Timeout|undefined} */
		let killTimeout;
		// A wrapper can exit while its workers still hold our output pipes open.
		/** @param {number} graceMs */
		function terminate(graceMs) {
			if (killTimeout) {
				return;
			}
			clearTimeout(timeout);
			signalChild(child, "SIGTERM");
			killTimeout = setTimeout(() => signalChild(child, "SIGKILL"), graceMs);
		}
		const abort = () => terminate(DEFAULT_CHILD_SHUTDOWN_GRACE_MS);
		opts.signal?.addEventListener("abort", abort, { once: true });
		if (timeoutMs > 0) {
			timeout = setTimeout(() => {
				stderrChunks.push(Buffer.from(`\n[platform-smoke] crabbox command timed out after ${timeoutMs}ms\n`));
				terminate(10_000);
			}, timeoutMs);
		}

		child.stdout.on("data", (/** @type {Buffer} */ d) => stdoutChunks.push(d));
		child.stderr.on("data", (/** @type {Buffer} */ d) => stderrChunks.push(d));

		function cleanup() {
			opts.signal?.removeEventListener("abort", abort);
			clearTimeout(timeout);
			clearTimeout(killTimeout);
		}

		child.on("close", (code, signal) => {
			if (killTimeout) {
				signalChild(child, "SIGKILL");
			}
			cleanup();
			resolvePromise({
				stdout: Buffer.concat(stdoutChunks).toString(),
				stderr: Buffer.concat(stderrChunks).toString(),
				code: code ?? (signal !== null ? 1 : 0),
				signal,
			});
		});

		child.on("error", (err) => {
			cleanup();
			resolvePromise({
				stdout: Buffer.concat(stdoutChunks).toString(),
				stderr: (Buffer.concat(stderrChunks).toString() + "\n" + err.message).trim(),
				code: 1,
				signal: null,
			});
		});
	});
}

/**
 * Build the base crabbox args for a target (used for warmup, run, stop).
 * These include provider, connection details, and work root.
 * Callers should append command-specific flags/args.
 */
/**
 * @param {string} targetName
 * @param {CrabboxConfig} [config]
 */
export function buildTargetBaseArgs(targetName, config = {}) {
	switch (targetName) {
		case "macos": {
			const host = env("PLATFORM_SMOKE_MAC_HOST", "localhost");
			const user = env("PLATFORM_SMOKE_MAC_USER", env("USER"));
			const workRoot = env("PLATFORM_SMOKE_MAC_WORK_ROOT", `/Users/${env("USER")}/crabbox/pi-cursor-sdk`);
			return [
				"--provider",
				"ssh",
				"--target",
				"macos",
				"--static-host",
				host,
				"--static-user",
				user,
				"--static-port",
				"22",
				"--static-work-root",
				workRoot,
			];
		}
		case "ubuntu": {
			const image = env("PLATFORM_SMOKE_UBUNTU_IMAGE", config.ubuntuContainerImage);
			if (image.length === 0) {
				throw new Error("platform smoke config requires ubuntuContainerImage");
			}
			return ["--provider", "local-container", "--target", "linux", "--local-container-image", image];
		}
		default:
			throw new Error(`unknown target: ${targetName}`);
	}
}

/**
 * Get the internal lease ID for a target.
 * For static SSH, this is "static_localhost".
 * For local-container, it's the slug (pi-cursor-sdk-ubuntu).
 */
/** @param {string} targetName */
export function leaseIdFor(targetName) {
	switch (targetName) {
		case "macos":
			return "static_localhost";
		case "ubuntu":
			return "pi-cursor-sdk-ubuntu";
		default:
			return `pi-cursor-sdk-${targetName}`;
	}
}

/** @param {string} output */
function parseLeaseId(output) {
	return output.match(/\bleased\s+(\S+)/)?.[1] ?? output.match(/\blease=(\S+)/)?.[1] ?? null;
}

/**
 * Warm up a Crabbox target lease.
 * Returns { ok, stdout, stderr, leaseId }.
 * The lease will be kept until explicitly stopped.
 */
/**
 * @param {string} targetName
 * @param {string} slug
 * @param {CrabboxConfig} [config]
 */
export async function warmupLease(targetName, slug, config = {}) {
	if (targetName === "ubuntu") {
		try {
			const image = ensureUbuntuContainerImage(config);
			console.log(`  prepared Ubuntu container image ${image}`);
		} catch (error) {
			return {
				ok: false,
				stdout: "",
				stderr: `failed to prepare Ubuntu container image: ${error instanceof Error ? error.message : String(error)}`,
				code: 1,
				signal: null,
				leaseId: leaseIdFor(targetName),
			};
		}
	}
	const fullArgs = ["warmup", ...buildTargetBaseArgs(targetName, config), "--slug", slug, "--keep"];
	if (targetName === "macos") {
		fullArgs.push("--reclaim");
	}
	console.log(`  [crabbox] ${fullArgs.join(" ")}`);
	const result = await execCrabbox(fullArgs, { timeout: 300_000 });
	return {
		ok: result.code === 0,
		...result,
		leaseId: parseLeaseId(result.stdout) ?? parseLeaseId(result.stderr) ?? leaseIdFor(targetName),
	};
}

/**
 * @param {string[]} args
 * @param {string|string[]} command
 * @param {boolean|undefined} shell
 */
function appendCommand(args, command, shell) {
	if (shell === true) {
		args.push("--shell", String(command));
	} else {
		args.push("--", ...(Array.isArray(command) ? command : command.split(" ")));
	}
}
/**
 * Run a command on a warmed-up lease.
 * The lease must already exist from a prior warmup. By default this performs
 * one fresh sync so platform smoke always tests the current local checkout.
 */
/**
 * @param {string} targetName
 * @param {string} leaseId
 * @param {string|string[]} command
 * @param {RunOptions} [opts]
 */
export async function runOnLease(targetName, leaseId, command, opts = {}) {
	const signal = opts.config?.signal;
	signal?.throwIfAborted();
	const args = ["run", ...buildTargetBaseArgs(targetName, opts.config), "--id", leaseId];
	for (const name of opts.allowEnv ?? []) {
		args.push("--allow-env", name);
	}
	if (opts.sync === false) {
		args.push("--no-sync");
	} else if (opts.freshSync !== false) {
		args.push("--fresh-sync");
	}
	const capture = opts.captureStdoutPath === "" ? undefined : opts.captureStdoutPath;
	if (capture !== undefined) {
		args.push("--capture-stdout", capture);
	}
	appendCommand(args, command, opts.shell);
	console.log(`  [crabbox] run ${args.slice(1, 6).join(" ")} ...`);
	const result = await execCrabbox(args, {
		signal,
		timeout: opts.timeout ?? 600_000,
		env: opts.env,
		allowEnv: opts.allowEnv,
	});
	try {
		signal?.throwIfAborted();
		if (capture === undefined || !existsSync(capture)) {
			return result;
		}
		return { ...result, stdout: readFileSync(capture, "utf8") };
	} finally {
		if (capture !== undefined) {
			rmSync(capture, { force: true });
		}
	}
}

/**
 * Stop/release a warmed-up lease.
 */
/**
 * @param {string} targetName
 * @param {string} leaseId
 * @param {CrabboxConfig} [config]
 */
export async function stopLease(targetName, leaseId, config = {}) {
	const args = ["stop", ...buildTargetBaseArgs(targetName, config), "--id", leaseId];
	console.log(`  [crabbox] ${args.join(" ")}`);
	return execCrabbox(args, { timeout: 60_000 });
}

/**
 * One-shot: run a command through Crabbox without warmup.
 * Crabbox syncs the checkout, executes, and releases the lease.
 */
/**
 * @param {string} targetName
 * @param {string|string[]} command
 * @param {RunOptions} [opts]
 */
export async function runOneShot(targetName, command, opts = {}) {
	if (targetName === "ubuntu") {
		ensureUbuntuContainerImage(opts.config);
	}
	const args = ["run", ...buildTargetBaseArgs(targetName, opts.config)];
	appendCommand(args, command, opts.shell);
	console.log(`  [crabbox] run (one-shot) ${args.slice(1, 6).join(" ")} ...`);
	return execCrabbox(args, {
		timeout: opts.timeout ?? 600_000,
		env: opts.env,
		allowEnv: opts.allowEnv,
	});
}
