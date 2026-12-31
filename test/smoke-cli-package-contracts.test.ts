import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { buildLocalResumeSuiteCommand } from "../scripts/platform-smoke/local-resume-runner.mjs";
import { run } from "./helpers/smoke-command.js";

function runAsync(
	command: string,
	args: string[],
	env: NodeJS.ProcessEnv,
	cwd: string,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
	return new Promise((resolveRun, rejectRun) => {
		const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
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

describe("smoke CLI and package contracts", () => {
	it.each([
		{
			label: "local-resume typo",
			args: ["scripts/local-resume-smoke.mjs", "--safty"],
			expected: "unknown argument(s): --safty",
		},
		{
			label: "local-resume duplicate lane",
			args: ["scripts/local-resume-smoke.mjs", "--safety", "--safety"],
			expected: "only one smoke lane may be selected",
		},
		{
			label: "local-resume conflicting lanes",
			args: ["scripts/local-resume-smoke.mjs", "--safety", "--tree"],
			expected: "only one smoke lane may be selected",
		},
		{
			label: "cloud-runtime typo",
			args: ["scripts/cloud-runtime-smoke.mjs", "--context-matix"],
			expected: "unknown argument(s): --context-matix",
		},
		{
			label: "cloud-runtime duplicate lane",
			args: ["scripts/cloud-runtime-smoke.mjs", "--context-matrix", "--context-matrix"],
			expected: "only one smoke lane may be selected",
		},
	])("rejects paid smoke CLI misuse before auth or timeout checks: $label", ({ args, expected }) => {
		const env: NodeJS.ProcessEnv = {
			...process.env,
			CURSOR_LOCAL_RESUME_SMOKE_TIMEOUT_MS: "-1",
		};
		delete env["CURSOR_API_KEY"];
		const result = run(process.execPath, args, env);
		expect(result.status, args.join(" ")).toBe(2);
		expect(result.stderr).toContain("usage error");
		expect(result.stderr).toContain(expected);
		expect(result.stderr).not.toContain("CURSOR_API_KEY is required");
		expect(result.stderr).not.toContain("CURSOR_LOCAL_RESUME_SMOKE_TIMEOUT_MS");
	});

	it.each(["scripts/cloud-runtime-smoke.mjs", "scripts/local-resume-smoke.mjs"])(
		"scrubs API keys from offline CLI validation errors in %s",
		(script) => {
			const apiKey = "cursor-offline-smoke-secret-12345";
			const env = { ...process.env, CURSOR_API_KEY: apiKey };
			const result = run(process.execPath, [script, `--${apiKey}`], env);
			expect(result.status, script).toBe(2);
			expect(result.stderr).toContain("usage error");
			expect(result.stderr).toContain("[redacted]");
			expect(result.stderr).not.toContain(apiKey);
		},
	);

	it("rejects invalid platform paid-run arguments before artifacts or target runners", async ({ onTestFinished }) => {
		const cwd = mkdtempSync(join(tmpdir(), "platform-smoke-cli-test-"));
		onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
		const staleRun = join(cwd, ".artifacts", "platform-smoke", "run-1-stale");
		const sentinel = join(staleRun, "sentinel.txt");
		const loadedMarker = join(cwd, "targets-loaded.txt");
		const loader = join(cwd, "load-observer.mjs");
		mkdirSync(staleRun, { recursive: true });
		writeFileSync(sentinel, "keep");
		writeFileSync(
			loader,
			`import { appendFileSync } from "node:fs";\nexport async function load(url, context, nextLoad) {\n  if (url.endsWith("/scripts/platform-smoke/targets.mjs")) appendFileSync(${JSON.stringify(loadedMarker)}, url + "\\n");\n  return nextLoad(url, context);\n}\n`,
		);
		const script = join(process.cwd(), "scripts", "platform-smoke.mjs");
		const loaderUrl = pathToFileURL(loader).href;
		const env = {
			...process.env,
			PLATFORM_SMOKE_CRABBOX: process.execPath,
		};
		const cases: Array<{ args: string[]; fragments?: string[] }> = [
			{ args: ["run", "extra"] },
			{ args: ["run", "--targt", "macos"] },
			{ args: ["run", "--target"] },
			{ args: ["run", "doctor"] },
			{ args: ["run", "--target", "macos", "--target", "ubuntu"] },
			{ args: ["run", "--target", "macos,macos"] },
			{ args: ["run", "--target", "macos,"] },
			{ args: ["run", "--target", "plan9"], fragments: ["unknown target(s): plan9", "macos, ubuntu"] },
			{ args: ["run", "--suite", "stdout-only"], fragments: ["unknown suite(s): stdout-only", "platform-build"] },
			{ args: ["doctor", "--target", "macos"] },
			{ args: ["--target", "macos"] },
		];
		const results = await Promise.all(
			cases.map(async (testCase) => ({
				testCase,
				result: await runAsync(
					process.execPath,
					["--experimental-loader", loaderUrl, script, ...testCase.args],
					env,
					cwd,
				),
			})),
		);
		for (const { testCase, result } of results) {
			const label = testCase.args.join(" ");
			expect(result.status, label).toBe(2);
			expect(result.stderr, label).toContain("usage error:");
			for (const fragment of testCase.fragments ?? []) {
				expect(result.stderr, label).toContain(fragment);
			}
		}
		expect(existsSync(sentinel)).toBe(true);
		expect(existsSync(loadedMarker)).toBe(false);
	}, 20_000);

	it("builds a packed-workspace local-resume target command without checkout installs", () => {
		const prepDir = ".platform-smoke-runs/local-resume-prep-1783794405965-ubuntu";
		const command = buildLocalResumeSuiteCommand(
			"ubuntu",
			"smoke:local-resume:safety",
			prepDir,
			"pi-cursor-sdk",
			"cursor-local-resume-safety",
		);
		expect(command).toContain("node scripts/platform-smoke/live-suite-runner.mjs --prepare-only");
		expect(command).toContain("packed-workspace");
		expect(command).toContain("CURSOR_LOCAL_RESUME_SMOKE_EXTENSION_PATH");
		expect(command).toContain("CURSOR_LOCAL_RESUME_SMOKE_EMIT_BUNDLE");
		expect(command).toContain("npm run smoke:local-resume:safety");
		expect(command).not.toContain(" -e .");
		expect(command).not.toContain("npm ci && npm run smoke:local-resume");
	});
});
