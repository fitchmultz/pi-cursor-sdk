import { spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import {
	allocateCursorSdkEventDebugTurn,
	resetCursorSdkEventDebugSessionStateForTests,
} from "../src/cursor-sdk-event-debug-session.js";
import { resolveCursorSettingSources } from "../src/cursor-setting-sources.js";
import { buildArtifactFixture } from "./helpers/artifact-fixture.js";

const roots: string[] = [];
function workspace(): string {
	const dir = mkdtempSync(join(tmpdir(), "cursor-lifetime-"));
	roots.push(dir);
	return dir;
}

afterEach(() => {
	resetCursorSdkEventDebugSessionStateForTests();
	for (const root of roots.splice(0)) {
		rmSync(root, { recursive: true, force: true });
	}
});

it.each(["unsupported", "project,all", "all,team", "plugins,user,bad"])("rejects invalid SDK sources: %s", (raw) => {
	expect(() => resolveCursorSettingSources(raw)).toThrow("PI_CURSOR_SETTING_SOURCES");
});

it("accepts all individual SDK settings sources", () => {
	const sources = ["project", "user", "team", "mdm", "plugins"];
	expect(resolveCursorSettingSources(sources.join(", "))).toEqual(sources);
});

it.each([{}, { turns: {} }, { turns: [null] }, { turns: [{ turn: "3" }] }])(
	"recovers invalid session manifest %j",
	(malformed) => {
		const dir = workspace();
		const env = { PI_CURSOR_SDK_EVENT_DEBUG_SESSION_DIR: dir };
		writeFileSync(join(dir, "session.json"), JSON.stringify(malformed));
		expect(allocateCursorSdkEventDebugTurn(dir, env).turn).toBe(1);
		resetCursorSdkEventDebugSessionStateForTests();
		expect(allocateCursorSdkEventDebugTurn(dir, env).turn).toBe(2);
	},
);

function executable(dir: string, name: string, script: string): string {
	const file = join(dir, name);
	writeFileSync(file, `#!/bin/sh\nset -eu\n${script}\n`, { mode: 0o755 });
	return file;
}

function environment(dir: string): NodeJS.ProcessEnv {
	return {
		HOME: dir,
		TMPDIR: dir,
		PATH: `${dir}:${process.env["PATH"] ?? ""}`,
		USER: "test",
		PLATFORM_SMOKE_CRABBOX: join(dir, "crabbox"),
		SKIP_UNIT: "1",
		SKIP_LIVE: "1",
		ISOLATED: join(dir, "isolated"),
		REAL_HOME: dir,
	};
}

function readyPid(dir: string): number {
	const pid = Number(readFileSync(join(dir, "ready"), "utf8"));
	if (!Number.isInteger(pid) || pid <= 0) {
		throw new Error("Missing child PID");
	}
	return pid;
}

function processRunning(pid: number): boolean {
	const state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
	if (state.error) {
		throw state.error;
	}
	// Container PID 1 may leave a stopped descendant as a zombie indefinitely.
	const status = state.stdout.trim();
	return status !== "" && !status.startsWith("Z");
}

async function interrupted(
	dir: string,
	args: string[],
	signal: "SIGINT" | "SIGTERM",
	check: () => void,
	options: { command?: string; timeoutMs?: number } = {},
) {
	const command = options.command ?? process.execPath;
	const timeoutMs = options.timeoutMs ?? 10_000;
	const child = spawn(command, args, { cwd: dir, env: environment(dir), stdio: ["ignore", "ignore", "pipe"] });
	let stderr = "";
	child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
		stderr += chunk;
	});
	const closed = new Promise<number | null>((done, reject) => {
		child.once("error", reject);
		child.once("close", done);
	});
	const timeout = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
	try {
		while (!existsSync(join(dir, "ready")) && child.exitCode === null && child.signalCode === null) {
			await delay(10);
		}
		expect(existsSync(join(dir, "ready")), stderr).toBe(true);
		check();
		child.kill(signal);
		expect(await closed, stderr).toBe(signal === "SIGINT" ? 130 : 143);
	} finally {
		clearTimeout(timeout);
		if (child.exitCode === null && child.signalCode === null) {
			child.kill("SIGKILL");
		}
		await closed;
	}
}

function seed(dir: string): void {
	mkdirSync(join(dir, ".pi/agent"), { recursive: true });
	writeFileSync(join(dir, ".pi/agent/auth.json"), "{}");
}

function visualArgs(dir: string): string[] {
	executable(dir, "pi", "exit 0");
	seed(dir);
	return [resolve("scripts/visual-tui-smoke.mjs"), "--label", "test", "--prompt", "hello", "--out-dir", dir];
}

function automation(dir: string, setup: string): string[] {
	mkdirSync(join(dir, "scripts"));
	writeFileSync(
		join(dir, "scripts/workspace.mjs"),
		`import { writeFileSync } from "node:fs";
export function isolatedEnvironment(root) { writeFileSync("root", root); ${setup} }`,
	);
	writeFileSync(
		join(dir, "scripts/json-io.mjs"),
		'export function writeJson() { throw new Error("unexpected success"); }',
	);
	writeFileSync(
		join(dir, "scripts/hosts.mjs"),
		'export function prepareHost() { throw new Error("unexpected"); }\nexport function selectDevelopmentHost() { throw new Error("unexpected"); }\n',
	);
	return [resolve("scripts/ci-compatibility.mjs"), "--automation", dir, "--select-only"];
}

describe.skipIf(process.platform === "win32")("owned command lifetimes", () => {
	it("does not launch Crabbox when cancellation precedes the command", () => {
		const dir = workspace();
		executable(dir, "crabbox", "touch started");
		const runner = new URL("../scripts/platform-smoke/crabbox-runner.mjs", import.meta.url).href;
		const code = `import { execCrabbox } from ${JSON.stringify(runner)};
console.log(JSON.stringify(await execCrabbox(["run"], { signal: AbortSignal.abort() })));`;
		const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
			cwd: dir,
			env: environment(dir),
			encoding: "utf8",
		});
		expect(result.status, result.stderr).toBe(0);
		expect(existsSync(join(dir, "started"))).toBe(false);
		expect(JSON.parse(result.stdout)).toEqual({
			stdout: "",
			stderr: "",
			code: 1,
			signal: "SIGTERM",
		});
	});

	it("cleans auth even when tmux startup fails", () => {
		const dir = workspace();
		executable(dir, "tmux", 'if [ "$1" = new-session ]; then test -f "$HOME/pi-agent/auth.json" && exit 9; fi');
		const result = spawnSync(process.execPath, visualArgs(dir), { cwd: dir, env: environment(dir), encoding: "utf8" });
		expect(result.stderr).toMatch(/tmux new-session failed: 9/);
		expect(existsSync(join(dir, "pi-agent/auth.json"))).toBe(false);
		expect(existsSync(join(dir, ".pi/agent/auth.json"))).toBe(true);
	});

	it("removes a compatibility root when setup fails, including --select-only", () => {
		const dir = workspace();
		const args = automation(dir, 'throw new Error("setup failed");');
		const result = spawnSync(process.execPath, args, { cwd: dir, env: environment(dir), encoding: "utf8" });
		expect(result.stderr).toContain("setup failed");
		expect(existsSync(readFileSync(join(dir, "root"), "utf8"))).toBe(false);
	});

	it("stops an unresponsive isolated smoke child and removes seeded auth on SIGTERM", async () => {
		const dir = workspace();
		seed(dir);
		const auth = join(dir, "isolated/home/.pi/agent/auth.json");
		executable(
			dir,
			"npm",
			`trap '' TERM; echo "$$" > "$HOME/ready.tmp" && mv "$HOME/ready.tmp" "$HOME/ready"; exec sleep 15`,
		);
		await interrupted(
			dir,
			[resolve("scripts/isolated-cursor-smoke.sh")],
			"SIGTERM",
			() => {
				expect(processRunning(readyPid(dir))).toBe(true);
				expect(existsSync(auth)).toBe(true);
			},
			{ command: "/bin/bash" },
		);
		expect(existsSync(auth)).toBe(false);
		await expect.poll(() => processRunning(readyPid(dir))).toBe(false);
	}, 15_000);

	it("tears down the owned tmux session and removes copied auth on SIGINT", async () => {
		const dir = workspace();
		executable(
			dir,
			"tmux",
			`case "$1" in
	new-session) echo "$4" > "$HOME/ready";;
	kill-session) echo "$3" >> "$HOME/stopped";;
esac`,
		);
		const auth = join(dir, "pi-agent/auth.json");
		await interrupted(dir, [...visualArgs(dir), "--startup-ms", "60000"], "SIGINT", () => {
			expect(readFileSync(auth, "utf8")).toBe("{}");
		});
		expect(existsSync(auth)).toBe(false);
		expect(readFileSync(join(dir, "stopped"), "utf8")).toBe(readFileSync(join(dir, "ready"), "utf8"));
	}, 15_000);

	it.each<{ signal: "SIGINT" | "SIGTERM"; label: string; suite?: string; trapTerm: boolean }>([
		{ signal: "SIGINT", label: "runSuite on SIGINT", suite: "platform-build", trapTerm: false },
		{ signal: "SIGTERM", label: "runTarget with unresponsive worker on SIGTERM", trapTerm: true },
	])(
		"stops the owned Crabbox lease before exiting ($label)",
		async ({ signal, suite, trapTerm }) => {
			const dir = workspace();
			// Only signal once the shell has launched a worker inheriting its pipes.
			executable(
				dir,
				"sleep",
				`if [ "$1" = 15 ]; then
	${trapTerm ? "trap '' TERM" : ""}
	echo "$$" > ready.tmp && mv ready.tmp ready
fi
exec /bin/sleep "$@"`,
			);
			executable(
				dir,
				"crabbox",
				`case "$1" in
	warmup) echo "leased test-lease";;
	run) sleep 15; echo done;;
	stop) sleep 0.05; echo "$*" >> stopped;;
esac`,
			);
			const args = [resolve("scripts/platform-smoke.mjs"), "run", "--target", "macos"];
			if (suite !== undefined) {
				args.push("--suite", suite);
			}
			try {
				await interrupted(dir, args, signal, () => {
					expect(processRunning(readyPid(dir))).toBe(true);
					expect(existsSync(join(dir, "stopped"))).toBe(false);
				});
				await expect.poll(() => processRunning(readyPid(dir))).toBe(false);
			} finally {
				if (existsSync(join(dir, "ready")) && processRunning(readyPid(dir))) {
					process.kill(readyPid(dir), "SIGKILL");
				}
			}
			expect(readFileSync(join(dir, "stopped"), "utf8")).toMatch(/^stop [^\n]+--id test-lease\n$/);
		},
		15_000,
	);

	it("kills detached compatibility descendants and removes the workspace on SIGINT", async () => {
		const dir = workspace();
		executable(dir, "git", 'sleep 15 & echo "$!" > ready.tmp && mv ready.tmp ready; wait');
		const args = automation(dir, "return process.env;");
		await interrupted(dir, args, "SIGINT", () => {
			expect(processRunning(readyPid(dir))).toBe(true);
			expect(existsSync(readFileSync(join(dir, "root"), "utf8"))).toBe(true);
		});
		expect(existsSync(readFileSync(join(dir, "root"), "utf8"))).toBe(false);
		await expect.poll(() => processRunning(readyPid(dir))).toBe(false);
	}, 15_000);

	it("clears the cached native helper on SIGTERM", async () => {
		const dir = workspace();
		const helper = new URL("../scripts/platform-smoke/artifact-anchored-extract.mjs", import.meta.url).href;
		const code = `import { statSync, writeFileSync } from "node:fs";
import { writeExtractedFilesAnchored } from ${JSON.stringify(helper)};
const status = writeExtractedFilesAnchored(process.cwd(), [{ path: "result", content: Buffer.from("ok") }], statSync("."));
if (status !== "committed") throw new Error(status);
writeFileSync("ready", ""); setInterval(() => {}, 1000);`;
		const dirs = () => readdirSync(dir).filter((name) => name.startsWith("pi-cursor-artifact-openat-"));
		await interrupted(
			dir,
			["--input-type=module", "-e", code],
			"SIGTERM",
			() => {
				expect(dirs()).toHaveLength(1);
			},
			{ timeoutMs: 15_000 },
		);
		expect(dirs()).toHaveLength(0);
	}, 20_000);

	const nativeBuildConfigs: readonly {
		readonly label: string;
		readonly buildFlags: readonly string[];
		readonly faults: readonly { readonly fault: "truncate" | "swap" | "close"; readonly status: number }[];
	}[] = [
		{
			label: "native release",
			buildFlags: ["-O2", "-DNDEBUG"],
			faults: [
				{ fault: "truncate", status: 3 },
				{ fault: "swap", status: 4 },
				{ fault: "close", status: 5 },
			],
		},
		{
			label: "native debug",
			buildFlags: ["-O0", "-g3"],
			faults: [{ fault: "truncate", status: 3 }],
		},
		{
			label: "fallback release",
			buildFlags: ["-O2", "-DNDEBUG", "-DCOMPAT_C23_FORCE_FALLBACK"],
			faults: [
				{ fault: "truncate", status: 3 },
				{ fault: "swap", status: 4 },
				{ fault: "close", status: 5 },
			],
		},
	];

	it.each(nativeBuildConfigs)(
		"rejects native extraction faults under sanitizers ($label)",
		({ buildFlags, faults }) => {
			const buildDir = workspace();
			const binary = join(buildDir, "extract");
			buildArtifactFixture("test/fixtures/artifact-verification.c", binary, buildFlags);
			const path = Buffer.from("parent/file");
			const header = Buffer.alloc(20);
			header.write("PIART01\0");
			header.writeUInt32LE(1, 8);
			header.writeUInt32LE(path.length, 12);
			header.writeUInt32LE(1, 16);
			const payload = Buffer.concat([header, path, Buffer.from("x")]);

			for (const { fault, status } of faults) {
				const dir = workspace();
				const root = statSync(dir);
				const result = spawnSync(binary, [dir, String(root.dev), String(root.ino), fault], {
					encoding: "utf8",
					input: payload,
				});
				expect(result.status, `${fault}: ${result.stderr}`).toBe(status);
				expect(result.stdout, fault).toBe(fault === "swap" ? "swapped\n" : "wrote\n");
				expect(result.stderr, fault).toMatch(fault === "close" ? /^close rollback parent descriptor:/u : /^$/u);
				const output = join(dir, "parent/file");
				const content = existsSync(output) ? readFileSync(output, "utf8") : undefined;
				expect(content, fault).toBe(fault === "close" ? "x" : undefined);
			}
		},
		20_000,
	);
});
