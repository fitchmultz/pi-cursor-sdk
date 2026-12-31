import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { describe, expect, it } from "vitest";

function envWithoutCursorKey(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env["CURSOR_API_KEY"];
	return env;
}

function runCommand(
	command: string,
	args: string[],
	env: NodeJS.ProcessEnv = envWithoutCursorKey(),
): Promise<{ status: number | null; stdout: string; stderr: string }> {
	return new Promise((resolveRun, rejectRun) => {
		const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk: string) => {
			stderr += chunk;
		});
		child.once("error", rejectRun);
		child.once("close", (status) => {
			resolveRun({ status, stdout, stderr });
		});
	});
}

describe("offline smoke entry points", () => {
	it.concurrent.each([
		{ label: "tmux-live-smoke.sh", command: "scripts/tmux-live-smoke.sh", args: ["--help"], expected: ["--self-test"] },
		{
			label: "isolated-cursor-smoke.sh",
			command: "scripts/isolated-cursor-smoke.sh",
			args: ["--help"],
			expected: ["plan-strip", "--self-test"],
		},
		{
			label: "steering-rpc-smoke.mjs",
			command: process.execPath,
			args: ["scripts/steering-rpc-smoke.mjs", "--help"],
			expected: ["--self-test"],
		},
		{
			label: "visual-tui-smoke.mjs",
			command: process.execPath,
			args: ["scripts/visual-tui-smoke.mjs", "--help"],
			expected: ["PI_CURSOR_REGISTER_NATIVE_TOOLS=1", "--expose-builtin-tools"],
		},
		{
			label: "validate-smoke-jsonl.mjs",
			command: process.execPath,
			args: ["scripts/validate-smoke-jsonl.mjs", "--help"],
			expected: ["--replay-errors"],
		},
		{
			label: "debug-sdk-events.mjs",
			command: process.execPath,
			args: ["scripts/debug-sdk-events.mjs", "--help"],
			expected: ["Usage:"],
		},
		{
			label: "debug-provider-events.mjs",
			command: process.execPath,
			args: ["scripts/debug-provider-events.mjs", "--help"],
			expected: ["Usage:"],
		},
		{
			label: "live-suite-runner.mjs",
			command: process.execPath,
			args: ["scripts/platform-smoke/live-suite-runner.mjs", "--help"],
			expected: ["--prep-dir"],
		},
		{
			label: "cloud-runtime-smoke.mjs",
			command: process.execPath,
			args: ["scripts/cloud-runtime-smoke.mjs", "--help"],
			expected: ["CURSOR_API_KEY", "--context-matrix", "2  invalid command-line usage"],
		},
		{
			label: "local-resume-smoke.mjs",
			command: process.execPath,
			args: ["scripts/local-resume-smoke.mjs", "--help"],
			expected: ["--safety", "--cleanup", "2  invalid command-line usage"],
		},
	])(
		"prints CLI help without live Cursor auth: $label",
		async ({ command, args, expected }) => {
			const result = await runCommand(command, args);
			expect(result.status, result.stderr).toBe(0);
			for (const fragment of expected) {
				expect(result.stdout).toContain(fragment);
			}
		},
		15_000,
	);

	it.concurrent.each([
		{ label: "visual-tui-smoke", command: process.execPath, args: ["scripts/visual-tui-smoke.mjs", "--self-test"] },
		{ label: "tmux-live-smoke", command: "scripts/tmux-live-smoke.sh", args: ["--self-test"] },
		{ label: "isolated-cursor-smoke", command: "scripts/isolated-cursor-smoke.sh", args: ["--self-test"] },
	])(
		"passes offline --self-test: $label",
		async ({ command, args }) => {
			const result = await runCommand(command, args);
			expect(result.status, result.stderr).toBe(0);
			expect(result.stdout).toContain("self-test PASS");
		},
		60_000,
	);

	it.concurrent("passes steering-rpc-smoke --self-test without rebuilding dist/index.js", async () => {
		// Concurrent package tests read dist/ from this checkout; the self-test must not rebuild it.
		const distBefore = statSync("dist/index.js", { throwIfNoEntry: false })?.ino;
		const result = await runCommand(process.execPath, ["scripts/steering-rpc-smoke.mjs", "--self-test"]);
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).toContain("self-test PASS");
		expect(statSync("dist/index.js", { throwIfNoEntry: false })?.ino).toBe(distBefore);
	}, 30_000);

	it.concurrent("rejects --expose-builtin-tools without --bridge in visual-tui-smoke", async () => {
		const result = await runCommand(process.execPath, [
			"scripts/visual-tui-smoke.mjs",
			"--label",
			"bad",
			"--prompt",
			"bad",
			"--expose-builtin-tools",
		]);
		expect(result.status).toBe(2);
		expect(result.stderr).toContain("--expose-builtin-tools requires --bridge");
	}, 15_000);
});
