import { ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
	backfillPiSessionSnapshot,
	parseDebugProviderEventsArgs,
	waitForDebugPiExit,
} from "../scripts/debug-provider-events.mjs";
import { DEFAULT_CHILD_SHUTDOWN_GRACE_MS } from "../scripts/lib/cursor-child-process.mjs";
import { resolveCursorSettingSources, serializeCursorSettingSources } from "../shared/cursor-setting-sources.mjs";
import { __testUtils as sdkEventDebugTestUtils } from "../src/cursor-sdk-event-debug.js";
import { required } from "./helpers/required.js";

function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

// Runs main() minus ensureBuilt() in its own process, because failures call process.exit(1),
// with a fake Pi RPC child as `pi` on PATH.
function startDebugProviderEventsRun(env: NodeJS.ProcessEnv = {}) {
	const baseDir = mkdtempSync(join(tmpdir(), "pi-cursor-debug-provider-held-output-"));
	const bin = join(baseDir, "bin");
	const out = join(baseDir, "artifacts");
	const launchesPath = join(baseDir, "pi-launches");
	const pidsPath = join(baseDir, "pids");
	const fakePi = join(baseDir, "fake-pi.cjs");
	mkdirSync(bin);
	// Pi RPC stand-in: settles the prompt with a complete capture and leaves a descendant on its
	// stdout/stderr. Like Pi's RPC mode, it disposes for a while after stdin EOF and exits 143 on
	// SIGTERM; here disposal outlasts the default termination grace.
	writeFileSync(
		fakePi,
		`const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let index = buffer.indexOf("\\n"); index >= 0; index = buffer.indexOf("\\n")) {
    const command = JSON.parse(buffer.slice(0, index));
    buffer = buffer.slice(index + 1);
    if (command.type !== "prompt") continue;
    const runDir = process.env.PI_CURSOR_SDK_EVENT_DEBUG_RUN_DIR;
    writeFileSync(join(runDir, "summary.json"), JSON.stringify({ artifactDir: runDir, artifacts: {}, counts: { errors: 0 }, elapsedMs: 1, waitResultRecorded: true }));
    const descendant = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "inherit", "inherit"] });
    writeFileSync(${JSON.stringify(pidsPath)}, process.pid + " " + descendant.pid);
    process.stdout.write(JSON.stringify({ type: "agent_settled" }) + "\\n");
  }
});
process.stdin.on("end", () => setTimeout(() => process.exit(0), ${DEFAULT_CHILD_SHUTDOWN_GRACE_MS + 1_000}));
process.on("SIGTERM", () => process.exit(143));
`,
	);
	const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
	writeFileSync(
		join(bin, "pi"),
		`#!/bin/sh\necho launched >> ${shellQuote(launchesPath)}\nexec ${shellQuote(process.execPath)} ${shellQuote(fakePi)}\n`,
		{ mode: 0o755 },
	);
	const moduleUrl = pathToFileURL(resolve("scripts/debug-provider-events.mjs")).href;
	const driver = spawn(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`import { parseDebugProviderEventsArgs, runDebugProviderEvents } from ${JSON.stringify(moduleUrl)};
console.log(JSON.stringify(await runDebugProviderEvents(parseDebugProviderEventsArgs(process.argv.slice(1)))));`,
			"--",
			"--cwd",
			baseDir,
			"--out",
			out,
			"--model",
			"cursor/test",
			"--prompt",
			"hello",
			"--api-key",
			"test-dummy-key",
		],
		{
			env: { PATH: `${bin}${delimiter}${process.env["PATH"] ?? ""}`, HOME: baseDir, ...env },
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	let stdout = "";
	let stderr = "";
	driver.stdout.setEncoding("utf8");
	driver.stderr.setEncoding("utf8");
	driver.stdout.on("data", (chunk: string) => {
		stdout += chunk;
	});
	driver.stderr.on("data", (chunk: string) => {
		stderr += chunk;
	});
	const closed = new Promise<number | null>((resolveClose) => {
		driver.once("close", resolveClose);
	});
	const piAndDescendantPids = () => (existsSync(pidsPath) ? readFileSync(pidsPath, "utf8").split(" ").map(Number) : []);
	return {
		out,
		exitCodeWithin: (ms: number) => Promise.race([closed, delay(ms, "still running")]),
		stdout: () => stdout,
		stderr: () => stderr,
		piLaunched: () => existsSync(launchesPath),
		piAndDescendantPids,
		async cleanup() {
			for (const pid of piAndDescendantPids()) {
				if (isRunning(pid)) {
					process.kill(pid, "SIGKILL");
				}
			}
			driver.kill("SIGKILL");
			await Promise.race([closed, delay(10_000)]);
			rmSync(baseDir, { recursive: true, force: true });
		},
	};
}

describe("debug-provider-events maintainer probe", () => {
	it("backfills a missing pi session snapshot after pi exits", () => {
		const baseDir = mkdtempSync(join(tmpdir(), "pi-cursor-debug-provider-backfill-"));
		onTestFinished(() => rmSync(baseDir, { recursive: true, force: true }));
		const artifactDir = join(baseDir, "artifacts");
		const sessionDir = join(baseDir, "session");
		const sessionFile = join(sessionDir, "session.jsonl");
		mkdirSync(artifactDir, { recursive: true });
		mkdirSync(sessionDir, { recursive: true });
		writeFileSync(sessionFile, '{"type":"session"}\n');
		const summary = {
			artifactDir,
			sessionFile,
			counts: { errors: 0 },
			piSessionSnapshot: {
				copied: false,
				sessionFile,
				reason: "session file not found at debug finalization",
			},
		};
		writeFileSync(join(artifactDir, sdkEventDebugTestUtils.ARTIFACTS.summary), `${JSON.stringify(summary, null, 2)}\n`);

		const updated = backfillPiSessionSnapshot(summary, artifactDir, sessionDir);

		expect(updated).toBeDefined();
		expect(required(updated).piSessionSnapshot).toMatchObject({
			copied: true,
			sessionFile,
			recoveredAfterChildExit: true,
		});
		expect(readFileSync(join(artifactDir, sdkEventDebugTestUtils.ARTIFACTS.piSessionSnapshot), "utf8")).toContain(
			'"type":"session"',
		);
		expect(readFileSync(join(sessionDir, "pi-session.jsonl"), "utf8")).toContain('"type":"session"');
		expect(JSON.parse(readFileSync(join(artifactDir, sdkEventDebugTestUtils.ARTIFACTS.summary), "utf8"))).toMatchObject(
			{
				piSessionSnapshot: { copied: true, recoveredAfterChildExit: true },
			},
		);
	});

	it("leaves missing pi session snapshots optional when the file never appears", () => {
		const baseDir = mkdtempSync(join(tmpdir(), "pi-cursor-debug-provider-backfill-missing-"));
		onTestFinished(() => rmSync(baseDir, { recursive: true, force: true }));
		const artifactDir = join(baseDir, "artifacts");
		const sessionDir = join(baseDir, "session");
		const sessionFile = join(sessionDir, "missing.jsonl");
		const summary = {
			artifactDir,
			counts: { errors: 0 },
			piSessionSnapshot: {
				copied: false,
				sessionFile,
				reason: "session file not found at debug finalization",
			},
		};

		const updated = backfillPiSessionSnapshot(summary, artifactDir, sessionDir);

		expect(updated).toBe(summary);
		expect(existsSync(join(artifactDir, sdkEventDebugTestUtils.ARTIFACTS.piSessionSnapshot))).toBe(false);
	});

	it("caps an oversized shutdown timeout at Node's maximum instead of expiring after 1 ms", async () => {
		const timeout = vi.spyOn(AbortSignal, "timeout");
		onTestFinished(() => timeout.mockRestore());
		const child = new ChildProcess();
		const waiting = waitForDebugPiExit(child, 2 ** 31);
		expect(timeout).toHaveBeenCalledWith(2 ** 31 - 1);
		child.emit("exit", 0, null);
		await waiting;
		expect(child.listenerCount("exit")).toBe(0);
	});

	it("stops waiting without rejecting when pi's shutdown deadline expires", async () => {
		const child = new ChildProcess();
		await waitForDebugPiExit(child, 1);
		expect(child.listenerCount("exit")).toBe(0);
		expect(child.listenerCount("error")).toBe(0);
	});

	it("returns the capture after pi's own shutdown and terminates a descendant still holding pi's output", async () => {
		const run = startDebugProviderEventsRun();
		try {
			expect(await run.exitCodeWithin(15_000)).toBe(0);
			expect(JSON.parse(run.stdout())).toMatchObject({
				artifactDir: run.out,
				counts: { errors: 0 },
				waitResultRecorded: true,
			});
			expect(run.piAndDescendantPids().map(isRunning)).toEqual([false, false]);
		} finally {
			await run.cleanup();
		}
	}, 40_000);

	it("rejects a non-finite PI_PROVIDER_EVENT_DEBUG_TIMEOUT_MS before creating artifacts or launching pi", async () => {
		const run = startDebugProviderEventsRun({ PI_PROVIDER_EVENT_DEBUG_TIMEOUT_MS: "10m" });
		try {
			expect(await run.exitCodeWithin(15_000)).toBe(1);
			expect(run.stderr()).toContain("PI_PROVIDER_EVENT_DEBUG_TIMEOUT_MS must be a finite number of milliseconds");
			// The run creates its artifact directory before spawning pi, so this is the ordering
			// proof; a pi launched just before process.exit(1) may not have written its marker yet.
			expect(existsSync(run.out)).toBe(false);
			expect(run.piLaunched()).toBe(false);
		} finally {
			await run.cleanup();
		}
	}, 40_000);

	it("parses provider probe prompt and option overrides", () => {
		expect(
			parseDebugProviderEventsArgs(["--cwd", "/tmp/work", "--model", "cursor/composer-2.5", "--prompt", "hello"], {
				CURSOR_API_KEY: "key",
			}),
		).toMatchObject({
			cwd: resolve("/tmp/work"),
			model: "cursor/composer-2.5",
			prompt: "hello",
			apiKey: "key",
		});
	});

	it.each(["none", "  ,  "])("keeps disabled setting sources %j disabled through child env", (sources) => {
		const args = parseDebugProviderEventsArgs(["--prompt", "hello", "--setting-sources", sources], {
			CURSOR_API_KEY: "key",
		});
		expect(args.settingSources).toBeUndefined();
		const forwarded = serializeCursorSettingSources(args.settingSources);
		expect(forwarded).toBe("none");
		expect(resolveCursorSettingSources(forwarded)).toBeUndefined();
	});
});
