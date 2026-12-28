export const DEFAULT_CHILD_SHUTDOWN_GRACE_MS = 2_000;
export const CHILD_PROCESS_TREE_SPAWN_OPTIONS = Object.freeze({
	detached: true,
});

// Node emits 'close' only after the process ends and its piped output streams close; 'exit' can
// come first, e.g. while a descendant still holds the inherited stdout.
/**
 * @param {import("node:child_process").ChildProcess} child
 * @returns {boolean}
 */
function isChildClosed(child) {
	if (child.exitCode === null && child.signalCode === null) {
		return false;
	}
	return child.stdio.every((stream, fd) => fd === 0 || stream === null || stream === undefined || stream.closed);
}

/**
 * @param {import("node:child_process").ChildProcess} child
 * @returns {Promise<number>}
 */
export function waitForChildClose(child) {
	if (isChildClosed(child)) {
		return Promise.resolve(child.exitCode ?? 1);
	}
	return new Promise((resolve) => {
		child.once("close", (code) => {
			resolve(code ?? 1);
		});
	});
}

/**
 * @param {import("node:child_process").ChildProcess} child
 * @param {NodeJS.Signals} signal
 * @returns {void}
 */
export function signalChild(child, signal) {
	const pid = child.pid;
	if (pid === undefined || pid <= 0) {
		return;
	}
	try {
		process.kill(-pid, signal);
	} catch {
		try {
			child.kill(signal);
		} catch {
			// child already exited
		}
	}
}

/**
 * @param {import("node:child_process").ChildProcess} child
 * @param {number} timeoutMs
 * @returns {Promise<boolean>}
 */
function waitForChildCloseWithin(child, timeoutMs) {
	if (isChildClosed(child)) {
		return Promise.resolve(true);
	}
	return new Promise((resolve) => {
		/** @param {boolean} closed */
		const finish = (closed) => {
			clearTimeout(timer);
			child.off("close", onClose);
			resolve(closed);
		};
		const onClose = () => {
			finish(true);
		};
		const timer = setTimeout(() => {
			finish(false);
		}, timeoutMs);
		child.once("close", onClose);
	});
}

/**
 * @param {number} pid
 * @returns {boolean}
 */
function posixProcessGroupExists(pid) {
	try {
		process.kill(-pid, 0);
		return true;
	} catch (error) {
		return !(typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH");
	}
}

/**
 * @param {number} pid
 * @param {number} timeoutMs
 * @returns {Promise<boolean>}
 */
async function waitForPosixProcessGroupExit(pid, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	while (posixProcessGroupExists(pid) && Date.now() < deadline) {
		await new Promise((resolve) => {
			setTimeout(resolve, Math.min(25, deadline - Date.now()));
		});
	}
	return !posixProcessGroupExists(pid);
}

/**
 * @param {import("node:child_process").ChildProcess} child
 * @param {{ graceMs?: number | undefined }} [options]
 * @returns {Promise<void>}
 */
export async function terminateChild(child, { graceMs = DEFAULT_CHILD_SHUTDOWN_GRACE_MS } = {}) {
	const pid = child.pid;
	if (pid === undefined || pid <= 0) {
		return;
	}
	const timeoutMs = Number.isFinite(graceMs) ? Math.max(1, Math.trunc(graceMs)) : DEFAULT_CHILD_SHUTDOWN_GRACE_MS;
	try {
		child.stdin?.end();
	} catch {
		child.stdin?.destroy();
	}
	await waitForChildCloseWithin(child, timeoutMs);

	if (posixProcessGroupExists(pid)) {
		signalChild(child, "SIGTERM");
	}
	let groupExited = await waitForPosixProcessGroupExit(pid, timeoutMs);
	if (!groupExited) {
		signalChild(child, "SIGKILL");
		groupExited = await waitForPosixProcessGroupExit(pid, timeoutMs);
	}
	const childClosed = await waitForChildCloseWithin(child, timeoutMs);
	if (!groupExited || !childClosed) {
		throw new Error(`failed to verify termination of POSIX process tree rooted at ${pid}`);
	}
}

// Names how a process ended from its native receipt: by the signal when one ended it, otherwise by the exit code.
// On a signal death Node's close reports code null and node-pty reports a placeholder exitCode 0.
/**
 * @param {number | null} code
 * @param {string | number | null} signal
 * @returns {string}
 */
export function describeProcessExit(code, signal) {
	if (signal !== null && signal !== "" && signal !== 0) {
		return `signal ${signal}`;
	}
	return `exit code ${String(code)}`;
}

/**
 * @param {string} stdout
 * @returns {unknown[]}
 */
export function parseJsonLines(stdout) {
	/** @type {unknown[]} */
	const events = [];
	for (const line of stdout.split("\n")) {
		if (line.trim().length === 0) {
			continue;
		}
		try {
			events.push(JSON.parse(line));
		} catch {
			// ignore partial lines
		}
	}
	return events;
}
