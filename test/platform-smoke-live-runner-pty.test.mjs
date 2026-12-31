import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";

// Live-suite runner PTY contract: run with node --test. It needs a built node-pty, so CI runs it in the
// Apple Silicon macOS native-platforms job after that job's node-pty check, not in Vitest.
// A real node-pty PTY runs test/fixtures/fake-pi-tui.mjs as pi's CLI entry. The fixture only behaves like pi;
// the runner's exit, live-status.json and PTY event log decide what was observed and whether pi exited.
const runner = resolve("scripts/platform-smoke/live-suite-runner.mjs");
const root = mkdtempSync(join(tmpdir(), "platform-live-runner-"));
const repo = join(root, "repo");
const prepDir = join(root, "prep");
const home = join(root, "home");
/** @param {string} mode */
const pidFile = (mode) => join(root, `${mode}.pid`);
// No inherited credentials: only what npm, the runner's shells and the PTY need.
const env = {
	HOME: home,
	TERM: "xterm-256color",
	npm_config_offline: "true",
	PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
};

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return value !== null && typeof value === "object";
}

/**
 * @param {string} raw
 * @returns {{ ok: boolean; observation: string; ptyExit: Record<string, unknown> }}
 */
function parseLiveStatus(raw) {
	/** @type {unknown} */
	const parsed = JSON.parse(raw);
	if (
		!isRecord(parsed) ||
		typeof parsed["ok"] !== "boolean" ||
		typeof parsed["observation"] !== "string" ||
		!isRecord(parsed["ptyExit"])
	) {
		throw new Error(`Invalid live-status.json: ${raw}`);
	}
	return { ok: parsed["ok"], observation: parsed["observation"], ptyExit: parsed["ptyExit"] };
}

before(() => {
	const piPackage = join(repo, "node_modules", "@earendil-works", "pi-coding-agent");
	for (const dir of [join(repo, "src"), join(repo, "node_modules", ".bin"), join(piPackage, "dist"), home]) {
		mkdirSync(dir, { recursive: true });
	}
	writeFileSync(
		join(repo, "package.json"),
		JSON.stringify({
			name: "pi-cursor-sdk",
			version: "0.0.0",
			scripts: {
				build: `node -e "const fs = require('node:fs'); fs.mkdirSync('dist'); fs.copyFileSync('src/index.ts', 'dist/index.js')"`,
				prepack: "node -e \"throw new Error('Pack must not run lifecycle scripts')\"",
			},
		}),
	);
	writeFileSync(join(repo, "README.md"), "fixture\n");
	writeFileSync(join(repo, "src", "index.ts"), "export {};\n");
	writeFileSync(join(repo, "node_modules", ".package-lock.json"), "{}\n");
	// The runner's own `pi install` and `pi list` steps only need a successful pi command.
	writeFileSync(join(repo, "node_modules", ".bin", "pi"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	writeFileSync(join(piPackage, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
	copyFileSync("test/fixtures/fake-pi-tui.mjs", join(piPackage, "dist", "cli.js"));
	// The runner loads this checkout's node-pty and, on POSIX, repairs its spawn-helper mode as on every target checkout.
	symlinkSync(resolve("node_modules/node-pty"), join(repo, "node_modules", "node-pty"));
	const prepare = spawnSync(process.execPath, [runner, "--prepare-only", "--target", "macos", "--prep-dir", prepDir], {
		cwd: repo,
		env,
		encoding: "utf8",
	});
	assert.equal(prepare.status, 0, prepare.stderr);
	assert.equal(
		readFileSync(join(prepDir, "packed-workspace", "node_modules", "pi-cursor-sdk", "dist", "index.js"), "utf8"),
		"export {};\n",
	);
});

after(() => {
	// Only the exit-ignoring pi outlives its runner; the others' pids are already gone and may be reused.
	try {
		process.kill(Number(readFileSync(pidFile("evidence-ignore-exit"), "utf8")), "SIGKILL");
	} catch {
		// Process may already have exited.
	}
	rmSync(root, { recursive: true, force: true });
});

/**
 * @param {string} mode
 * @returns {Promise<{
 *   status: number | null;
 *   stderr: string;
 *   elapsedMs: number;
 *   read: (name: string) => string;
 *   liveStatus: { ok: boolean; observation: string; ptyExit: Record<string, unknown> };
 *   exitSteps: string[];
 * }>}
 */
function runLiveSuite(mode) {
	const outDir = join(root, mode);
	const startedAt = Date.now();
	// Compress only the shutdown grace periods. The PTY, process, signals and exit observations are real.
	const invocation =
		mode === "evidence-ignore-exit"
			? [
					"--input-type=module",
					"-e",
					"const { main } = await import(process.argv[1]); await main({ quit: 100, interrupt: 100 }); process.exit(process.exitCode ?? 0);",
					runner,
				]
			: [runner];
	const child = spawn(
		process.execPath,
		[
			...invocation,
			"--suite",
			"cursor-http1-live",
			"--target",
			"macos",
			"--prep-dir",
			prepDir,
			"--out-dir",
			outDir,
			"--wait-ms",
			"8000",
		],
		{
			cwd: repo,
			env: { ...env, FAKE_PI_MODE: mode, FAKE_PI_PIDFILE: pidFile(mode) },
			stdio: ["ignore", "ignore", "pipe"],
		},
	);
	let stderr = "";
	child.stderr.on("data", (/** @type {Buffer | string} */ chunk) => {
		stderr += chunk.toString();
	});
	return new Promise((settle) => {
		child.on("close", (status) => {
			/** @param {string} name */
			const read = (name) => readFileSync(join(outDir, "artifacts", name), "utf8");
			const exitSteps = read("pty.events.jsonl")
				.trim()
				.split("\n")
				.flatMap((line) => {
					/** @type {unknown} */
					const parsed = JSON.parse(line);
					const type = isRecord(parsed) && typeof parsed["type"] === "string" ? parsed["type"] : undefined;
					return type !== undefined &&
						["quit_command_sent", "eof_sent", "interrupt_exit_sent", "kill_sent", "exit"].includes(type)
						? [type]
						: [];
				});
			settle({
				status,
				stderr,
				elapsedMs: Date.now() - startedAt,
				read,
				liveStatus: parseLiveStatus(read("live-status.json")),
				exitSteps,
			});
		});
	});
}

/** @type {Array<Promise<void>>} */
const registeredTests = [];

registeredTests.push(
	test(
		"pi answering but outliving every exit step fails the run while the answer stays observed",
		{
			timeout: 90_000,
		},
		async () => {
			const run = await runLiveSuite("evidence-ignore-exit");
			assert.equal(run.status, 1, run.stderr);
			assert.match(
				run.stderr,
				/pi PTY exit was not observed after \/quit, EOF, Ctrl\+C and kill; pi may still be running/,
			);
			assert.equal(run.liveStatus.ok, false);
			assert.equal(run.liveStatus.observation, "evidence-observed");
			assert.deepEqual(run.liveStatus.ptyExit, { kind: "not-observed" });
			assert.deepEqual(run.exitSteps, ["quit_command_sent", "eof_sent", "interrupt_exit_sent", "kill_sent"]);
			// Independent of the runner's record: that pi really is still running.
			assert.doesNotThrow(() => process.kill(Number(readFileSync(pidFile("evidence-ignore-exit"), "utf8")), 0));
		},
	),
);

registeredTests.push(
	test(
		"pi answering and then quitting passes with the answer and the exit both recorded",
		{ timeout: 60_000 },
		async () => {
			const run = await runLiveSuite("evidence-then-quit");
			assert.equal(run.status, 0, run.stderr);
			assert.equal(run.liveStatus.ok, true);
			assert.equal(run.liveStatus.observation, "evidence-observed");
			assert.equal(run.liveStatus.ptyExit["kind"], "exited");
			assert.equal(run.liveStatus.ptyExit["exitCode"], 0);
			assert.deepEqual(run.exitSteps, ["quit_command_sent", "exit"]);
			assert.match(run.read("session.jsonl"), /HTTP1_LIVE_OK/);
		},
	),
);

const EARLY_EXITS = [
	{
		name: "pi exiting before it answers is reported as that exit at once",
		mode: "early-exit",
		reported: "exit code 3",
		ptyExit: { kind: "exited", exitCode: 3 },
	},
	// POSIX only: node-pty's unix receipt for a signal death is { exitCode: 0 (its placeholder), signal }.
	{
		name: "pi killed by a signal before it answers is reported as that signal at once",
		mode: "signal-exit",
		reported: "signal 9",
		ptyExit: { kind: "exited", exitCode: 0, signal: 9 },
	},
];

for (const { name, mode, reported, ptyExit } of EARLY_EXITS) {
	registeredTests.push(
		test(name, { timeout: 60_000 }, async () => {
			const run = await runLiveSuite(mode);
			assert.equal(run.status, 1, run.stderr);
			assert.ok(run.stderr.includes(`pi exited (${reported}) before final marker HTTP1_LIVE_OK`), run.stderr);
			assert.equal(run.liveStatus.ok, false);
			assert.equal(run.liveStatus.observation, "pi-exited");
			for (const [field, value] of Object.entries(ptyExit)) {
				assert.equal(run.liveStatus.ptyExit[field], value, `ptyExit.${field}`);
			}
			assert.deepEqual(run.exitSteps, ["exit"]);
			// Not after waiting for a session only a live pi could still write.
			assert.ok(run.elapsedMs < 15_000, `${run.elapsedMs}ms`);
		}),
	);
}

await Promise.all(registeredTests);
