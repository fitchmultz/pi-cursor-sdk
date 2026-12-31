import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import {
	CHILD_PROCESS_TREE_SPAWN_OPTIONS,
	terminateChild,
	waitForChildClose,
} from "../scripts/lib/cursor-child-process.mjs";
import { startRpc } from "../scripts/lib/local-resume-smoke-harness.mjs";

const PROCESS_TREE_TEST_TIMEOUT_MS = 15_000;
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function processExists(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return !(typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH");
	}
}

async function waitUntilGone(pids: number[], timeoutMs = 5_000): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (pids.some(processExists) && Date.now() < deadline) {
		await delay(25);
	}
	return pids.every((pid) => !processExists(pid));
}

function parseChildPids(line: string): { parentPid: number; grandchildPid: number } {
	const parsed: unknown = JSON.parse(line);
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		!("parentPid" in parsed) ||
		typeof parsed.parentPid !== "number" ||
		!("grandchildPid" in parsed) ||
		typeof parsed.grandchildPid !== "number"
	) {
		throw new Error(`unexpected child pid payload: ${line}`);
	}
	return { parentPid: parsed.parentPid, grandchildPid: parsed.grandchildPid };
}

async function readChildPids(parent: ChildProcess): Promise<{ parentPid: number; grandchildPid: number }> {
	const childStdout = parent.stdout;
	if (!childStdout) {
		throw new Error("expected child stdout pipe");
	}
	return new Promise((resolvePids, rejectPids) => {
		let stdout = "";
		const timer = setTimeout(() => {
			rejectPids(new Error("timed out waiting for descendant pids"));
		}, 5_000);
		childStdout.on("data", (chunk: Buffer | string) => {
			stdout += typeof chunk === "string" ? chunk : chunk.toString("utf8");
			const line = stdout.split("\n").find(Boolean);
			if (line === undefined || line.length === 0) {
				return;
			}
			clearTimeout(timer);
			try {
				resolvePids(parseChildPids(line));
			} catch (error) {
				rejectPids(error);
			}
		});
		parent.once("error", (error) => {
			clearTimeout(timer);
			rejectPids(error);
		});
	});
}

async function waitForChildCloseWithinTest(parent: ChildProcess, timeoutMs = 5_000): Promise<number> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			waitForChildClose(parent),
			new Promise<never>((_resolve, reject) => {
				timer = setTimeout(() => {
					reject(new Error("timed out waiting for child close"));
				}, timeoutMs);
			}),
		]);
	} finally {
		if (timer) {
			clearTimeout(timer);
		}
	}
}

async function outcomeWithin(promise: Promise<unknown>, timeoutMs: number): Promise<string> {
	return Promise.race([
		promise.then(
			() => "resolved",
			(error: unknown) => {
				const firstLine = (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
				return `rejected: ${firstLine}`;
			},
		),
		delay(timeoutMs, "pending", { ref: false }),
	]);
}

function stdoutHoldingParentSource(releasePath: string, detachedGrandchild: boolean): string {
	const grandchild = `const { existsSync } = require("node:fs");
const timer = setInterval(() => {
  if (!existsSync(${JSON.stringify(releasePath)})) return;
  clearInterval(timer);
  process.stdout.write("grandchild finished\\n");
}, 20);`;
	return `const { spawn } = require("node:child_process");
const grandchild = spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: ["ignore", "inherit", "ignore"], detached: ${detachedGrandchild} });
console.log(JSON.stringify({ parentPid: process.pid, grandchildPid: grandchild.pid }));
grandchild.unref();`;
}

async function forceCleanupProcess(pid: number | undefined): Promise<void> {
	if (pid === undefined || pid === 0 || !processExists(pid)) {
		return;
	}
	try {
		process.kill(pid, "SIGKILL");
	} catch {
		// Process may have exited before SIGKILL landed.
	}
	if (!(await waitUntilGone([pid], 2_000))) {
		throw new Error(`failed to clean up child process ${pid}`);
	}
}

function startOfflineLocalResumeRpc(root: string) {
	const extensionPath = join(root, "rpc-lifecycle-extension.mjs");
	writeFileSync(
		extensionPath,
		`import { writeFileSync } from "node:fs";
export default function (pi) {
  writeFileSync(${JSON.stringify(join(root, "pi.pid"))}, String(process.pid));
  pi.registerCommand("rpc_lifecycle_exit", { description: "Exit before answering", handler: async () => process.exit(0) });
}
`,
	);
	const baseEnv: NodeJS.ProcessEnv = { ...process.env, HOME: root, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" };
	delete baseEnv["CURSOR_API_KEY"];
	return startRpc({
		artifactDir: root,
		sessionDir: join(root, "sessions"),
		sessionId: "rpc-lifecycle",
		extraExtensions: [extensionPath],
		baseEnv,
	});
}

describe.skipIf(process.platform === "win32")("maintainer scripts POSIX process-tree lifecycle", () => {
	it(
		"allows child EOF cleanup before verified process-tree termination",
		async () => {
			const child = spawn(
				process.execPath,
				[
					"--input-type=module",
					"-e",
					`process.stdin.resume(); process.stdin.on("end", () => { console.log("graceful-cleanup"); process.exit(0); });`,
				],
				{ stdio: ["pipe", "pipe", "pipe"], ...CHILD_PROCESS_TREE_SPAWN_OPTIONS },
			);
			let stdout = "";
			child.stdout.setEncoding("utf8");
			child.stdout.on("data", (chunk: string) => {
				stdout += chunk;
			});
			await terminateChild(child, { graceMs: 2_000 });
			expect(stdout).toContain("graceful-cleanup");
		},
		PROCESS_TREE_TEST_TIMEOUT_MS,
	);

	it(
		"terminates a spawned parent and its long-lived grandchild",
		async () => {
			const parent = spawn(
				process.execPath,
				[
					"--input-type=module",
					"-e",
					`import { spawn } from "node:child_process";
const grandchild = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 60_000)"], { stdio: ["ignore", "pipe", "ignore"] });
grandchild.stdout.once("data", () => console.log(JSON.stringify({ parentPid: process.pid, grandchildPid: grandchild.pid })));
setInterval(() => {}, 60_000);`,
				],
				{ stdio: ["ignore", "pipe", "pipe"], ...CHILD_PROCESS_TREE_SPAWN_OPTIONS },
			);
			let grandchildPid: number | undefined;
			try {
				const pids = await readChildPids(parent);
				grandchildPid = pids.grandchildPid;
				expect(processExists(pids.parentPid)).toBe(true);
				expect(processExists(pids.grandchildPid)).toBe(true);
				await terminateChild(parent, { graceMs: 200 });
				expect(await waitUntilGone([pids.parentPid, pids.grandchildPid])).toBe(true);
			} finally {
				try {
					await terminateChild(parent, { graceMs: 500 });
				} finally {
					await forceCleanupProcess(grandchildPid);
				}
			}
		},
		PROCESS_TREE_TEST_TIMEOUT_MS,
	);

	it(
		"terminates a live grandchild after its detached parent has exited",
		async () => {
			const parent = spawn(
				process.execPath,
				[
					"--input-type=module",
					"-e",
					`import { spawn } from "node:child_process";
const grandchild = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 60_000)"], { stdio: ["ignore", "pipe", "ignore"] });
grandchild.stdout.once("data", () => {
  console.log(JSON.stringify({ parentPid: process.pid, grandchildPid: grandchild.pid }));
  grandchild.stdout.destroy();
  grandchild.unref();
});`,
				],
				{ stdio: ["ignore", "pipe", "pipe"], ...CHILD_PROCESS_TREE_SPAWN_OPTIONS },
			);
			let grandchildPid: number | undefined;
			try {
				const pids = await readChildPids(parent);
				grandchildPid = pids.grandchildPid;
				expect(await waitForChildCloseWithinTest(parent)).toBe(0);
				expect(processExists(pids.parentPid)).toBe(false);
				expect(processExists(pids.grandchildPid)).toBe(true);

				await terminateChild(parent, { graceMs: 200 });

				expect(await waitUntilGone([pids.grandchildPid])).toBe(true);
			} finally {
				try {
					await terminateChild(parent, { graceMs: 500 });
				} finally {
					await forceCleanupProcess(grandchildPid);
				}
			}
		},
		Math.max(30_000, PROCESS_TREE_TEST_TIMEOUT_MS),
	);

	it(
		"waits for stdio close, not exit, while a grandchild holds the parent's stdout",
		async () => {
			const root = makeTempDir("pi-cursor-child-close-");
			const releasePath = join(root, "release");
			const parent = spawn(process.execPath, ["-e", stdoutHoldingParentSource(releasePath, false)], {
				stdio: ["ignore", "pipe", "pipe"],
			});
			const exited = once(parent, "exit");
			let stdout = "";
			parent.stdout.setEncoding("utf8");
			parent.stdout.on("data", (chunk: string) => {
				stdout += chunk;
			});
			let grandchildPid: number | undefined;
			try {
				grandchildPid = (await readChildPids(parent)).grandchildPid;
				await exited;
				const closed = waitForChildClose(parent);
				expect(await outcomeWithin(closed, 200)).toBe("pending");
				writeFileSync(releasePath, "");
				expect(await closed).toBe(0);
				expect(stdout).toContain("grandchild finished");
			} finally {
				writeFileSync(releasePath, "");
				await forceCleanupProcess(grandchildPid);
			}
		},
		PROCESS_TREE_TEST_TIMEOUT_MS,
	);

	it(
		"does not verify termination while an escaped grandchild still holds stdout",
		async () => {
			const root = makeTempDir("pi-cursor-child-escaped-");
			const releasePath = join(root, "release");
			const parent = spawn(process.execPath, ["-e", stdoutHoldingParentSource(releasePath, true)], {
				stdio: ["ignore", "pipe", "pipe"],
				...CHILD_PROCESS_TREE_SPAWN_OPTIONS,
			});
			const exited = once(parent, "exit");
			let grandchildPid: number | undefined;
			try {
				grandchildPid = (await readChildPids(parent)).grandchildPid;
				await exited;
				await expect(terminateChild(parent, { graceMs: 100 })).rejects.toThrow(
					"failed to verify termination of POSIX process tree",
				);
				expect(processExists(grandchildPid)).toBe(true);
				writeFileSync(releasePath, "");
				expect(await waitForChildCloseWithinTest(parent)).toBe(0);
			} finally {
				writeFileSync(releasePath, "");
				await forceCleanupProcess(grandchildPid);
			}
		},
		PROCESS_TREE_TEST_TIMEOUT_MS,
	);
});

describe("maintainer scripts local resume RPC lifecycle", () => {
	it("rejects outstanding and later local resume RPC requests on stop, and every stop waits for termination", async () => {
		const root = makeTempDir("pi-cursor-local-rpc-stop-");
		const rpc = startOfflineLocalResumeRpc(root);
		try {
			const sessionName = "rpc\u2028lifecycle\u2029name";
			expect((await rpc.send("set_session_name", { name: sessionName }, 60_000)).success).toBe(true);
			const state = await rpc.send("get_state", {}, 60_000);
			expect(state.data?.["sessionName"]).toBe(sessionName);
			const piPid = Number(readFileSync(join(root, "pi.pid"), "utf8"));
			const outstanding = rpc.send("get_state", {}, 60_000);
			const stops: Promise<boolean>[] = [rpc.stop(), rpc.stop()].map((stop: Promise<void>) =>
				stop.then(() => processExists(piPid)),
			);
			expect(await outcomeWithin(outstanding, 5_000)).toBe("rejected: local resume smoke RPC stopped");
			expect(await outcomeWithin(rpc.send("get_state", {}, 60_000), 5_000)).toBe(
				"rejected: local resume smoke RPC stopped",
			);
			expect(await Promise.all(stops)).toEqual([false, false]);
		} finally {
			await rpc.stop();
		}
	}, 45_000);

	it("rejects outstanding and later local resume RPC requests when Pi exits", async () => {
		const root = makeTempDir("pi-cursor-local-rpc-exit-");
		const rpc = startOfflineLocalResumeRpc(root);
		try {
			expect((await rpc.send("get_state", {}, 60_000)).success).toBe(true);
			const exitPrompt = rpc.send("prompt", { message: "/rpc_lifecycle_exit" }, 60_000);
			expect(await outcomeWithin(exitPrompt, 10_000)).toMatch(/^rejected: local resume smoke RPC exited\. Stderr:/);
			expect(await outcomeWithin(rpc.send("get_state", {}, 60_000), 5_000)).toMatch(
				/^rejected: local resume smoke RPC exited\. Stderr:/,
			);
		} finally {
			await rpc.stop();
		}
	}, 45_000);
});
