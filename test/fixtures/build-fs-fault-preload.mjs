import { syncBuiltinESMExports } from "node:module";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import timersPromises from "node:timers/promises";
import { basename, join } from "node:path";

const originalRename = fsPromises.rename;
const originalRm = fsPromises.rm;
const realDelay = timersPromises.setTimeout;
let elapsedMs = 0;

// Advance the build's native retry clock without waiting on wall time.
function useSimulatedRetryClock() {
	/** @type {typeof timersPromises.setTimeout} */
	const fakeSetTimeout = async (delay = 0, value) => {
		elapsedMs += delay;
		return realDelay(0, value);
	};
	timersPromises.setTimeout = fakeSetTimeout;
}

// Cross-process barriers order real builds that share one cwd. The wall-clock
// limit only turns a hang into a failure inside the test's own timeout.
/**
 * @param {string} name
 */
const barrier = (name) => join(process.env["BUILD_SWAP_BARRIER_DIR"] ?? "", name);
/**
 * @param {string} name
 */
const signal = (name) => fs.writeFileSync(barrier(name), "");
/**
 * @param {string} name
 */
async function reached(name) {
	const deadline = Date.now() + 20_000;
	while (!fs.existsSync(barrier(name))) {
		if (Date.now() > deadline) {
			throw new Error(`build-swap barrier not reached: ${name}`);
		}
		await realDelay(5);
	}
}
const pause = new Int32Array(new SharedArrayBuffer(4));
/**
 * @param {string} name
 */
function reachedSync(name) {
	const deadline = Date.now() + 20_000;
	while (!fs.existsSync(barrier(name))) {
		if (Date.now() > deadline) {
			throw new Error(`build-swap barrier not reached: ${name}`);
		}
		Atomics.wait(pause, 0, 0, 5);
	}
}

// The publication lock stays real: wrapping node:sqlite's exec only runs a step just before a
// build waits for the lock and another once it holds it (synchronously, like the lock call).
/**
 * @param {unknown} value
 * @returns {value is typeof DatabaseSync.prototype.exec}
 */
function isDatabaseExec(value) {
	return typeof value === "function";
}

/**
 * @param {() => void} beforeWait
 * @param {() => void} [onAcquired]
 */
function aroundLockWait(beforeWait, onAcquired = () => {}) {
	/** @type {unknown} */
	const rawExec = Object.getOwnPropertyDescriptor(DatabaseSync.prototype, "exec")?.value;
	if (!isDatabaseExec(rawExec)) {
		throw new Error("Expected DatabaseSync.prototype.exec");
	}
	const originalExec = rawExec;
	DatabaseSync.prototype.exec = function (/** @type {string} */ sql) {
		if (!/^BEGIN/i.test(sql)) {
			originalExec.call(this, sql);
			return;
		}
		beforeWait();
		originalExec.call(this, sql);
		onAcquired();
	};
}

/**
 * @param {string} from
 */
const publishing = (from) => from === `dist.staging.${process.pid}`;
/**
 * @param {string} _from
 * @param {string} to
 */
const intoDist = (_from, to) => to === "dist";
/**
 * @param {string} from
 */
const fromDist = (from) => from === "dist";
const permanentFailure = async () => {
	throw new Error(`synthetic permanent rename failure after ${elapsedMs}ms`);
};

/**
 * @param {Parameters<typeof fsPromises.rename>} args
 * @returns {Promise<void>}
 */
function callOriginalRename(...args) {
	return originalRename(...args);
}

// A fault replaces only the renames of its targeted publication phase; the
// rest of the transaction runs against the real filesystem.
/**
 * @param {(from: string, to: string) => boolean} inPhase
 * @param {(...args: Parameters<typeof fsPromises.rename>) => Promise<void>} fault
 */
function patchRename(inPhase, fault) {
	fsPromises.rename = async (oldPath, newPath) => {
		const from = basename(String(oldPath));
		const to = basename(String(newPath));
		return inPhase(from, to) ? fault(oldPath, newPath) : callOriginalRename(oldPath, newPath);
	};
}

/** @type {Record<string, () => void>} */
const faults = {
	"stale-rm"() {
		fsPromises.rm = async (path, options) => {
			if (basename(String(path)) === process.env["LOCKED_STAGING_NAME"]) {
				throw new Error("synthetic stale-staging lock");
			}
			return originalRm(path, options);
		};
	},
	"late-winner"() {
		useSimulatedRetryClock();
		patchRename(publishing, async (oldPath, newPath) => {
			if (elapsedMs < 2_200) {
				throw new Error("synthetic late-winner race");
			}
			fs.writeFileSync(join(String(oldPath), "late-winner.txt"), String(elapsedMs));
			return callOriginalRename(oldPath, newPath);
		});
	},
	"race-loss"() {
		useSimulatedRetryClock();
		patchRename(publishing, async () => {
			const cwd = process.cwd();
			const dist = join(cwd, "dist");
			fs.mkdirSync(dist, { recursive: true });
			fs.writeFileSync(join(dist, "winner.txt"), "published");
			// Same optional asset-list interface as pi-mcp-adapter's separate fixture copy.
			// Its __tests__/packaging/build-script-swap.test.ts supplies assets; this package does not.
			for (const asset of (process.env["BUILD_SWAP_RUNTIME_ASSETS"] ?? "").split(",").filter(Boolean)) {
				fs.copyFileSync(join(cwd, asset), join(dist, asset));
			}
			throw new Error("synthetic race loss");
		});
	},
	"rename-always"() {
		useSimulatedRetryClock();
		patchRename(publishing, permanentFailure);
	},
	"rename-into-dist-always"() {
		useSimulatedRetryClock();
		patchRename(intoDist, permanentFailure);
	},
	"dist-locked"() {
		useSimulatedRetryClock();
		patchRename(fromDist, async () => {
			throw new Error(`synthetic dist lock after ${elapsedMs}ms`);
		});
	},
	// Three real builds share one checkout. The holder takes the publication lock, moves dist/
	// aside and fails its publication only once both other builds wait for the lock. The healthy
	// build then publishes; the failing build moves that output aside and fails afterwards.
	"serialized-publication"() {
		useSimulatedRetryClock();
		const role = process.env["BUILD_SWAP_ROLE"];
		if (role === "holder") {
			fsPromises.rename = async (oldPath, newPath) => {
				const from = basename(String(oldPath));
				if (publishing(from)) {
					await reached("healthy-waiting");
					await reached("failing-waiting");
					return permanentFailure();
				}
				await callOriginalRename(oldPath, newPath);
				if (fromDist(from)) {
					signal("holder-moved-dist");
				}
			};
			return;
		}
		if (role === "healthy") {
			aroundLockWait(
				() => {
					reachedSync("holder-moved-dist");
					signal("healthy-waiting");
				},
				() => signal("healthy-locked"),
			);
			return;
		}
		aroundLockWait(() => {
			reachedSync("holder-moved-dist");
			signal("failing-waiting");
			reachedSync("healthy-locked");
		});
		patchRename(publishing, permanentFailure);
	},
	// The victim takes the publication lock, moves dist/ aside and then holds the lock until
	// the test kills it.
	"hold-publication"() {
		patchRename(publishing, async () => {
			signal("victim-holding");
			await realDelay(60_000);
			throw new Error("hold-publication victim was not killed");
		});
	},
	"vanish-staging"() {
		patchRename(publishing, async (oldPath, newPath) => {
			await originalRm(oldPath, { force: true, recursive: true });
			return callOriginalRename(oldPath, newPath);
		});
	},
	"empty-dist"() {
		let firstRename = true;
		patchRename(publishing, async (oldPath, newPath) => {
			const dist = join(process.cwd(), "dist");
			if (firstRename) {
				firstRename = false;
				fs.mkdirSync(dist, { recursive: true });
				throw new Error("synthetic empty dist");
			}
			fs.rmSync(dist, { recursive: true, force: true });
			return callOriginalRename(oldPath, newPath);
		});
	},
};

const faultName = process.env["BUILD_SWAP_FAULT"];
if (faultName !== undefined && faultName !== "") {
	const fault = Object.hasOwn(faults, faultName) ? faults[faultName] : undefined;
	if (!fault) {
		throw new Error(`unknown build-swap fault: ${faultName}`);
	}
	fault();
}
syncBuiltinESMExports();
