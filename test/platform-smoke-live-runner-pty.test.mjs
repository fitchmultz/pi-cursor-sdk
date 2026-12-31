import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	constants,
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";

// Live-suite runner PTY contract: run with node --test. It needs a built node-pty, so CI runs it in the
// Apple Silicon macOS native-platforms job after that job's node-pty check, not in Vitest.
// A real node-pty PTY runs test/fixtures/fake-pi-tui.mjs as pi's CLI entry. The fixture only behaves like pi;
// the runner's exit, live-status.json and PTY event log decide what was observed and whether pi exited.
const root = realpathSync(mkdtempSync(join(tmpdir(), "platform-live-runner-")));
const repo = join(root, "repo");
const runner = join(repo, "scripts/platform-smoke/live-suite-runner.mjs");
const prepDir = join(root, "prep");
const home = join(root, "home");
const fakePiPidFile = join(root, "ignore-exit.pid");
const piPackage = join(repo, "node_modules", "@earendil-works", "pi-coding-agent");
const fakePiCli = join(piPackage, "dist", "cli.js");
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

before(() => {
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
	copyFileSync("test/fixtures/fake-pi-tui.mjs", fakePiCli);
	// The runner repairs spawn-helper under cwd but imports node-pty relative to itself.
	for (const path of ["scripts", "shared", "node_modules/node-pty"]) {
		cpSync(resolve(path), join(repo, path), { recursive: true, mode: constants.COPYFILE_FICLONE });
	}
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
	try {
		if (existsSync(fakePiPidFile)) {
			// Only the exit-ignoring fixture should survive. Verify the PID still belongs to it.
			const pid = readFileSync(fakePiPidFile, "utf8").trim();
			const ps = spawnSync("/bin/ps", ["-ww", "-p", pid, "-o", "command="], { encoding: "utf8" });
			if (ps.status === 0 && ps.stdout.includes(fakePiCli)) {
				process.kill(Number(pid), "SIGKILL");
			}
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

/**
 * @param {string} mode
 * @returns {Promise<{
 *   status: number | null;
 *   stderr: string;
 *   elapsedMs: number;
 *   read: (name: string) => string;
 *   liveStatus: unknown;
 *   exitSteps: string[];
 * }>}
 */
async function runLiveSuite(mode) {
	const outDir = join(root, mode);
	const startedAt = Date.now();
	const ignoresExit = mode === "evidence-ignore-exit";
	// Compress only the shutdown grace periods. The PTY, process, signals and exit observations are real.
	const invocation = ignoresExit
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
			env: { ...env, FAKE_PI_MODE: mode, FAKE_PI_PIDFILE: ignoresExit ? fakePiPidFile : undefined },
			stdio: ["ignore", "ignore", "pipe"],
		},
	);
	let stderr = "";
	child.stderr.setEncoding("utf8").on("data", (/** @type {string} */ chunk) => {
		stderr += chunk;
	});
	await once(child, "close");
	/** @param {string} name */
	const read = (name) => readFileSync(join(outDir, "artifacts", name), "utf8");
	/** @type {unknown} */
	const liveStatus = JSON.parse(read("live-status.json"));
	assert.ok(existsSync(join(outDir, "artifacts", "pty.events.jsonl")), stderr);
	const exitSteps = read("pty.events.jsonl")
		.trim()
		.split("\n")
		.flatMap((line) => {
			/** @type {unknown} */
			const event = JSON.parse(line);
			const type = isRecord(event) && typeof event["type"] === "string" ? event["type"] : undefined;
			return type !== undefined &&
				["quit_command_sent", "eof_sent", "interrupt_exit_sent", "kill_sent", "exit"].includes(type)
				? [type]
				: [];
		});
	return { status: child.exitCode, stderr, elapsedMs: Date.now() - startedAt, read, liveStatus, exitSteps };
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
			assert.partialDeepStrictEqual(run.liveStatus, {
				ok: false,
				observation: "evidence-observed",
				ptyExit: { kind: "not-observed" },
			});
			assert.deepEqual(run.exitSteps, ["quit_command_sent", "eof_sent", "interrupt_exit_sent", "kill_sent"]);
			// Independent of the runner's record: that pi really is still running.
			assert.doesNotThrow(() => process.kill(Number(readFileSync(fakePiPidFile, "utf8")), 0));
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
			assert.partialDeepStrictEqual(run.liveStatus, {
				ok: true,
				observation: "evidence-observed",
				ptyExit: { kind: "exited", exitCode: 0 },
			});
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
			assert.partialDeepStrictEqual(run.liveStatus, { ok: false, observation: "pi-exited", ptyExit });
			assert.deepEqual(run.exitSteps, ["exit"]);
			// Not after waiting for a session only a live pi could still write.
			assert.ok(run.elapsedMs < 15_000, `${run.elapsedMs}ms`);
		}),
	);
}

await Promise.all(registeredTests);
