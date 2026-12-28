#!/usr/bin/env node
/**
 * Purpose: Produce the compiled runtime files that the Pi extension manifest loads.
 * Responsibilities: Run TypeScript emit into a staging directory, then publish it with two renames:
 * the previous dist/ moves aside and the staged tree moves into dist/. This is not an atomic swap;
 * dist/ is briefly absent between the renames. A failed emit never touches dist/, and a failed
 * publication restores the previous build or reports where it is retained.
 * Usage: `npm run build`; also invoked by scripts/prepare.mjs during install lifecycles.
 * Invariants/Assumptions: `node_modules` provides `typescript`; dist/ is generated output. Builds of
 * one checkout compile concurrently but publish one at a time under dist.lock, so only the lock
 * holder moves trees in or out of dist/, and the previous build is deleted only after dist/ holds
 * this build's output.
 */

import { execFile as execFileCallback } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);
const RM_OPTIONS = { force: true, maxRetries: 5, recursive: true, retryDelay: 100 };
const RENAME_RETRY_LIMIT = 50;
const RENAME_RETRY_MS = 50;
const LOCK_BUSY_TIMEOUT_MS = 50;
const SQLITE_BUSY = 5;
// Run tsc's JS entrypoint directly through the current node binary: no .cmd shim,
// no shell, safe for install paths containing spaces on every platform.
const tscPath = join(process.cwd(), "node_modules", "typescript", "bin", "tsc");

/**
 * @param {unknown} error
 * @returns {string}
 */
function formatErrorMessage(error) {
	if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") {
		return error.message;
	}
	return String(error);
}

/**
 * @param {unknown} error
 * @param {"stdout" | "stderr"} field
 * @returns {string | Uint8Array | undefined}
 */
function getStreamOutput(error, field) {
	if (typeof error !== "object" || error === null) {
		return;
	}
	if (field === "stdout") {
		if ("stdout" in error && (typeof error.stdout === "string" || error.stdout instanceof Uint8Array)) {
			return error.stdout;
		}
		return;
	}
	if ("stderr" in error && (typeof error.stderr === "string" || error.stderr instanceof Uint8Array)) {
		return error.stderr;
	}
	return;
}

/**
 * @param {string} path
 * @param {string} label
 * @returns {Promise<void>}
 */
async function discard(path, label) {
	try {
		await rm(path, RM_OPTIONS);
	} catch (error) {
		// Cleanup is always best-effort: it must not turn a successful publication
		// into failure or replace the compiler/publish error that matters.
		console.warn(`could not remove ${label} ${path}: ${formatErrorMessage(error)}`);
	}
}

/**
 * @param {number} pid
 * @returns {boolean}
 */
function isOwnerGone(pid) {
	try {
		process.kill(pid, 0);
		return false;
	} catch (error) {
		return typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH";
	}
}

/**
 * @param {string} cwd
 * @returns {Promise<void>}
 */
async function reapStrandedStaging(cwd) {
	// Signal 0 proves only that the owner was gone at probe time. Pid reuse
	// between this probe and removal is inherent to pid-based reaping.
	for (const entry of await readdir(cwd, { withFileTypes: true })) {
		const match = /^dist\.staging\.(\d+)$/.exec(entry.name);
		if (!match || !entry.isDirectory()) {
			continue;
		}
		const ownerPid = Number(match[1]);
		if (ownerPid === process.pid || !isOwnerGone(ownerPid)) {
			continue;
		}
		await discard(join(cwd, entry.name), "staging");
	}
}

/**
 * @param {string} cwd
 * @param {string} stagingDir
 * @returns {Promise<void>}
 */
async function compileToStaging(cwd, stagingDir) {
	try {
		const { stderr, stdout } = await execFile(
			process.execPath,
			[tscPath, "-p", "tsconfig.build.json", "--outDir", stagingDir],
			{ cwd, maxBuffer: 10 * 1024 * 1024 },
		);
		if (stdout !== "") {
			process.stdout.write(stdout);
		}
		if (stderr !== "") {
			process.stderr.write(stderr);
		}
	} catch (error) {
		const stdout = getStreamOutput(error, "stdout");
		if (stdout !== undefined && stdout.length > 0) {
			process.stdout.write(stdout);
		}
		const stderr = getStreamOutput(error, "stderr");
		if (stderr !== undefined && stderr.length > 0) {
			process.stderr.write(stderr);
		}
		await discard(stagingDir, "staging");
		throw error;
	}
}

// Serializes publication across the builds of one checkout. SQLite holds the EXCLUSIVE
// transaction with OS file locks (POSIX advisory locks, LockFileEx on Windows) that the OS
// releases when this process exits, even after a crash, so a dead holder never blocks the next
// build. There is no deadline: a live holder only runs the bounded renames below.
/**
 * @param {string} lockPath
 * @returns {DatabaseSync}
 */
function lockPublication(lockPath) {
	const lock = new DatabaseSync(lockPath, { timeout: LOCK_BUSY_TIMEOUT_MS });
	for (;;) {
		try {
			lock.exec("BEGIN EXCLUSIVE");
			return lock;
		} catch (error) {
			// SQLITE_BUSY after the busy timeout means another build still holds the lock.
			const isBusy =
				typeof error === "object" &&
				error !== null &&
				"errcode" in error &&
				typeof error.errcode === "number" &&
				(error.errcode & 0xff) === SQLITE_BUSY;
			if (isBusy) {
				continue;
			}
			lock.close();
			throw error;
		}
	}
}

// Renames one tree within the bounded retry policy: at most 50 retries (~2.5s) while the
// source still exists, so persistent filesystem errors fail instead of hanging.
/**
 * @param {string} from
 * @param {string} to
 * @returns {Promise<void>}
 */
async function renameWithRetry(from, to) {
	for (let retry = 0; ; retry++) {
		try {
			await rename(from, to);
			return;
		} catch (error) {
			if (existsSync(from) && retry < RENAME_RETRY_LIMIT) {
				await delay(RENAME_RETRY_MS);
				continue;
			}
			throw error;
		}
	}
}

// Returns whether the previous build is back in dist/. If not, it stays where it is and its
// path is reported; it is never deleted.
/**
 * @param {string} previousDir
 * @param {string} distDir
 * @returns {Promise<boolean>}
 */
async function restorePrevious(previousDir, distDir) {
	try {
		await renameWithRetry(previousDir, distDir);
		return true;
	} catch (error) {
		console.error(
			`could not restore dist/; the previous build is retained at ${previousDir}: ${formatErrorMessage(error)}`,
		);
		return false;
	}
}

/**
 * @param {string} stagingDir
 * @param {string} distDir
 * @returns {Promise<void>}
 */
async function publishStaging(stagingDir, distDir) {
	/** @type {DatabaseSync | undefined} */
	let lock;
	/** @type {string | undefined} */
	let previousDir;
	/** @type {boolean} */
	let canDiscardPrevious = false;
	try {
		lock = lockPublication(`${distDir}.lock`);
		// Move the previous build aside instead of deleting it, so a failed publication can
		// restore it. The unique name never collides with a backup a crashed build left behind.
		if (existsSync(distDir)) {
			const target = `${distDir}.previous.${process.pid}.${randomUUID()}`;
			await renameWithRetry(distDir, target);
			previousDir = target;
		}
		try {
			// Two renames, not an atomic swap: dist/ stays absent until this rename publishes.
			await renameWithRetry(stagingDir, distDir);
			canDiscardPrevious = true;
		} catch (error) {
			if (previousDir !== undefined) {
				canDiscardPrevious = await restorePrevious(previousDir, distDir);
			}
			throw error;
		}
	} finally {
		lock?.close();
		// Safe after success too: rename moved stagingDir, so force makes this a no-op.
		await discard(stagingDir, "staging");
		// dist/ holds this build or the restored previous build; a failed restore keeps it.
		if (previousDir !== undefined && canDiscardPrevious) {
			await discard(previousDir, "previous build");
		}
	}
}

/**
 * @returns {Promise<void>}
 */
async function main() {
	const cwd = process.cwd();
	if (!existsSync(tscPath)) {
		throw new Error(`typescript is not installed at ${tscPath}; run npm install first.`);
	}
	await reapStrandedStaging(cwd);
	// Pid-scoped staging isolates concurrent emits; only a complete tree publishes.
	const stagingDir = join(cwd, `dist.staging.${process.pid}`);
	await rm(stagingDir, RM_OPTIONS);
	await compileToStaging(cwd, stagingDir);
	await publishStaging(stagingDir, join(cwd, "dist"));
}

main().catch((/** @type {unknown} */ error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
});
