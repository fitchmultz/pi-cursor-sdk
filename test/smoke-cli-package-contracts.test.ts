import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";
import { run } from "./helpers/smoke-command.js";

describe("smoke CLI and package contracts", () => {
	it("waits for final RPC settlement instead of a low-level run end", () => {
		for (const path of [
			"scripts/lib/cloud-smoke-lanes.mjs",
			"scripts/debug-provider-events.mjs",
			"scripts/lib/local-resume-smoke-harness.mjs",
			"scripts/steering-rpc-smoke.mjs",
		]) {
			const source = readFileSync(path, "utf8");
			expect(source).toContain("agent_settled");
			expect(source).not.toContain("agent_end");
		}
	});

	it("keeps the required paid cloud matrix CLI contract and helper surface", () => {
		const entrypointSource = readFileSync("scripts/cloud-runtime-smoke.mjs", "utf8");
		const runnerSource = readFileSync("scripts/lib/cloud-smoke-pi-runner.mjs", "utf8");
		const source = `${entrypointSource}\n${runnerSource}`;
		const normalizedSource = source.replace(/\s+/g, " ");
		expect(source).toContain('"--session-dir"');
		expect(source).toContain('"--session-id"');
		expect(source).not.toContain('"--no-session"');
		for (const shutdownAnchor of [
			"timeoutTermination = terminateChild(child)",
			"stopCloudSmokeTrackedChild(",
			"() => terminateChild(child, { graceMs: 15_000 })",
			"createCloudSmokeTerminalFailureState((error) => { rpc.close(error); })",
			"installCloudSmokeChildErrorHandlers(",
			"throwIfFailed: () => { terminalState.throwIfFailed(); }",
			"process.exitCode = 1",
		]) {
			expect(normalizedSource, shutdownAnchor).toContain(shutdownAnchor);
		}
		expect(normalizedSource).toContain(
			"installCloudSmokeSignalHandlers(cloudSmokeShutdown, process, () => { process.exitCode = 1; })",
		);
		expect(source).not.toContain("removeSignalHandlers");
		expect(source.match(/await checkpointCloudSmokeShutdown\(cloudSmokeShutdown\)/g)).toHaveLength(3);
		const stageIndex = normalizedSource.indexOf("const temporary = stageEvidenceSummary(summary)");
		const preCommitCheckpointIndex = normalizedSource.indexOf(
			"await checkpointCloudSmokeShutdown(cloudSmokeShutdown)",
			stageIndex,
		);
		const commitIndex = normalizedSource.indexOf("commitEvidenceSummary(temporary)", preCommitCheckpointIndex);
		const postCoordinatorCheckpointIndex = normalizedSource.indexOf(
			"await checkpointCloudSmokeShutdown(cloudSmokeShutdown)",
			commitIndex,
		);
		const artifactRemovalIndex = normalizedSource.indexOf("rmSync(artifactRoot", postCoordinatorCheckpointIndex);
		const finalCheckpointIndex = normalizedSource.indexOf(
			"await checkpointCloudSmokeShutdown(cloudSmokeShutdown)",
			artifactRemovalIndex,
		);
		const failureIndex = normalizedSource.indexOf("if (failure) { throw failure; }", finalCheckpointIndex);
		const successMarkerIndex = normalizedSource.indexOf("console.log(contextMatrix ?", failureIndex);
		expect(stageIndex).toBeGreaterThan(0);
		expect(preCommitCheckpointIndex).toBeGreaterThan(stageIndex);
		expect(commitIndex).toBeGreaterThan(preCommitCheckpointIndex);
		expect(postCoordinatorCheckpointIndex).toBeGreaterThan(commitIndex);
		expect(artifactRemovalIndex).toBeGreaterThan(postCoordinatorCheckpointIndex);
		expect(finalCheckpointIndex).toBeGreaterThan(artifactRemovalIndex);
		expect(failureIndex).toBeGreaterThan(finalCheckpointIndex);
		expect(successMarkerIndex).toBeGreaterThan(failureIndex);
	});

	it("rejects paid smoke typos and repeated or conflicting lanes before auth or runs", () => {
		const env: NodeJS.ProcessEnv = {
			...process.env,
			CURSOR_LOCAL_RESUME_SMOKE_TIMEOUT_MS: "-1",
		};
		delete env["CURSOR_API_KEY"];
		const cases = [
			{
				args: ["scripts/local-resume-smoke.mjs", "--safty"],
				expected: "unknown argument(s): --safty",
			},
			{
				args: ["scripts/local-resume-smoke.mjs", "--safety", "--safety"],
				expected: "only one smoke lane may be selected",
			},
			{
				args: ["scripts/local-resume-smoke.mjs", "--safety", "--tree"],
				expected: "only one smoke lane may be selected",
			},
			{
				args: ["scripts/cloud-runtime-smoke.mjs", "--context-matix"],
				expected: "unknown argument(s): --context-matix",
			},
			{
				args: ["scripts/cloud-runtime-smoke.mjs", "--context-matrix", "--context-matrix"],
				expected: "only one smoke lane may be selected",
			},
		];
		for (const testCase of cases) {
			const result = run(process.execPath, testCase.args, env);
			expect(result.status, testCase.args.join(" ")).toBe(2);
			expect(result.stderr).toContain("usage error");
			expect(result.stderr).toContain(testCase.expected);
			expect(result.stderr).not.toContain("CURSOR_API_KEY is required");
			expect(result.stderr).not.toContain("CURSOR_LOCAL_RESUME_SMOKE_TIMEOUT_MS");
		}
	});

	it("scrubs API keys from offline cloud and local-resume CLI validation errors", () => {
		const apiKey = "cursor-offline-smoke-secret-12345";
		const env = { ...process.env, CURSOR_API_KEY: apiKey };
		for (const script of ["scripts/cloud-runtime-smoke.mjs", "scripts/local-resume-smoke.mjs"]) {
			const result = run(process.execPath, [script, `--${apiKey}`], env);
			expect(result.status, script).toBe(2);
			expect(result.stderr).toContain("usage error");
			expect(result.stderr).toContain("[redacted]");
			expect(result.stderr).not.toContain(apiKey);
		}
	});

	it("rejects invalid platform paid-run arguments before artifacts or target runners", () => {
		const cwd = mkdtempSync(join(tmpdir(), "platform-smoke-cli-test-"));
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
		const cases = [
			["run", "extra"],
			["run", "--targt", "macos"],
			["run", "--target"],
			["run", "--suite"],
			["run", "run"],
			["run", "doctor"],
			["run", "--target", "macos", "--target", "ubuntu"],
			["run", "--target", "macos,macos"],
			["run", "--target", "macos,"],
			["run", "--suite", "platform-build", "--suite", "platform-build"],
			["run", "--target", "plan9"],
			["run", "--suite", "stdout-only"],
			["doctor", "--target", "macos"],
			["doctor", "--suite", "platform-build"],
			["--target", "macos"],
		];
		try {
			for (const args of cases) {
				const result = run(
					process.execPath,
					["--experimental-loader", pathToFileURL(loader).href, script, ...args],
					{
						...process.env,
						PLATFORM_SMOKE_CRABBOX: process.execPath,
					},
					cwd,
				);
				expect(result.status, args.join(" ")).toBe(2);
				expect(result.stderr).toContain("usage error:");
				const expectedStderr: string[] = [];
				if (args.includes("plan9")) {
					expectedStderr.push("unknown target(s): plan9", "macos, ubuntu");
				}
				if (args.includes("stdout-only")) {
					expectedStderr.push("unknown suite(s): stdout-only", "platform-build");
				}
				for (const fragment of expectedStderr) {
					expect(result.stderr).toContain(fragment);
				}
				expect(existsSync(sentinel), args.join(" ")).toBe(true);
				expect(existsSync(loadedMarker), args.join(" ")).toBe(false);
			}
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	}, 20_000);

	it("preserves local-resume target command construction in its focused runner", () => {
		const code = String.raw`
import { buildLocalResumeSuiteCommand } from "./scripts/platform-smoke/local-resume-runner.mjs";
const prepDir = ".platform-smoke-runs/local-resume-prep-1783794405965-ubuntu";
const posix = buildLocalResumeSuiteCommand("ubuntu", "smoke:local-resume:safety", prepDir, "pi-cursor-sdk", "cursor-local-resume-safety");
const result = { posix };
console.log(JSON.stringify(result));
for (const command of [posix]) {
  if (!command.includes("--prepare-only") || !command.includes("packed-workspace") || !command.includes("CURSOR_LOCAL_RESUME_SMOKE_EXTENSION_PATH") || !command.includes("CURSOR_LOCAL_RESUME_SMOKE_EMIT_BUNDLE")) process.exit(1);
  if (command.includes(" -e .") || command.includes("npm ci && npm run smoke:local-resume")) process.exit(1);
}
if (!posix.includes("npm run smoke:local-resume:safety")) process.exit(1);
`;
		const result = run(process.execPath, ["--input-type=module", "-e", code]);
		expect(result.status).toBe(0);
		expect(result.stdout).toContain('"posix":"node scripts/platform-smoke/live-suite-runner.mjs --prepare-only');
	});
});
