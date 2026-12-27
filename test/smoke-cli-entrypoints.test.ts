import { statSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { run } from "./helpers/smoke-command.js";

describe("offline smoke entry points", () => {
	it("keeps smoke helper syntax and help paths working without live Cursor auth", () => {
		expect(run("bash", ["-n", "scripts/lib/cursor-smoke-shell.sh"]).status).toBe(0);
		expect(run("bash", ["-n", "scripts/tmux-live-smoke.sh"]).status).toBe(0);
		expect(run("bash", ["-n", "scripts/isolated-cursor-smoke.sh"]).status).toBe(0);

		const liveHelp = run("scripts/tmux-live-smoke.sh", ["--help"]);
		const isolatedHelp = run("scripts/isolated-cursor-smoke.sh", ["--help"]);
		const steeringHelp = run(process.execPath, ["scripts/steering-rpc-smoke.mjs", "--help"]);
		const visualHelp = run(process.execPath, ["scripts/visual-tui-smoke.mjs", "--help"]);
		const jsonlHelp = run(process.execPath, ["scripts/validate-smoke-jsonl.mjs", "--help"]);
		const sdkEventsHelp = run(process.execPath, ["scripts/debug-sdk-events.mjs", "--help"]);
		const providerEventsHelp = run(process.execPath, ["scripts/debug-provider-events.mjs", "--help"]);
		const platformLiveHelp = run(process.execPath, ["scripts/platform-smoke/live-suite-runner.mjs", "--help"]);
		const cloudHelp = run(process.execPath, ["scripts/cloud-runtime-smoke.mjs", "--help"]);
		const localResumeHelp = run(process.execPath, ["scripts/local-resume-smoke.mjs", "--help"]);

		expect(liveHelp.status).toBe(0);
		expect(liveHelp.stdout).toContain("single attempt; no automatic paid retries");
		expect(liveHelp.stdout).toContain("--self-test");
		expect(isolatedHelp.status).toBe(0);
		expect(isolatedHelp.stdout).toContain("plan-strip");
		expect(isolatedHelp.stdout).toContain("--self-test");
		expect(steeringHelp.status).toBe(0);
		expect(steeringHelp.stdout).toContain("RPC steering smoke");
		expect(visualHelp.status).toBe(0);
		expect(visualHelp.stdout).toContain("Canonical offscreen TUI visual smoke runner");
		expect(visualHelp.stdout).toContain("PI_CURSOR_REGISTER_NATIVE_TOOLS=1");
		expect(visualHelp.stdout).toContain("--expose-builtin-tools");
		expect(jsonlHelp.status).toBe(0);
		expect(jsonlHelp.stdout).toContain("Validate assistant presence");
		expect(jsonlHelp.stdout).toContain("--replay-errors");
		expect(sdkEventsHelp.status).toBe(0);
		expect(sdkEventsHelp.stdout).toContain("Capture timestamped Cursor SDK event timelines");
		expect(providerEventsHelp.status).toBe(0);
		expect(providerEventsHelp.stdout).toContain(
			"Capture raw Cursor SDK onDelta/onStep payloads through pi's provider path",
		);
		expect(platformLiveHelp.status).toBe(0);
		expect(platformLiveHelp.stdout).toContain("--prep-dir");
		expect(cloudHelp.status).toBe(0);
		expect(cloudHelp.stdout).toContain("npm run smoke:cloud");
		expect(cloudHelp.stdout).toContain("CURSOR_API_KEY");
		expect(cloudHelp.stdout).toContain("--context-matrix");
		expect(cloudHelp.stdout).toContain("private throwaway GitHub repository");
		expect(cloudHelp.stdout).toContain("direct push");
		expect(cloudHelp.stdout).toContain("lifecycle delete");
		expect(cloudHelp.stdout).toContain("2  invalid command-line usage");
		expect(localResumeHelp.status).toBe(0);
		expect(localResumeHelp.stdout).toContain("smoke:local-resume");
		expect(localResumeHelp.stdout).toContain("--safety");
		expect(localResumeHelp.stdout).toContain("--tool-surface");
		expect(localResumeHelp.stdout).toContain("--abort");
		expect(localResumeHelp.stdout).toContain("--tree");
		expect(localResumeHelp.stdout).toContain("--copy-switch");
		expect(localResumeHelp.stdout).toContain("--fallback");
		expect(localResumeHelp.stdout).toContain("--compaction");
		expect(localResumeHelp.stdout).toContain("--default-dry-run");
		expect(localResumeHelp.stdout).toContain("--cleanup");
		expect(localResumeHelp.stdout).toContain("2  invalid command-line usage");
	}, 30_000);

	it("exercises the offline self-tests without rebuilding the checkout", () => {
		const visualSelfTest = run(process.execPath, ["scripts/visual-tui-smoke.mjs", "--self-test"]);
		expect(visualSelfTest.status).toBe(0);
		expect(visualSelfTest.stdout).toContain("self-test PASS");
		// Concurrent package tests read dist/ from this checkout; the self-test must not rebuild it.
		const distBefore = statSync("dist/index.js", { throwIfNoEntry: false })?.ino;
		const steeringSelfTest = run(process.execPath, ["scripts/steering-rpc-smoke.mjs", "--self-test"]);
		expect(steeringSelfTest.status, steeringSelfTest.stderr).toBe(0);
		expect(steeringSelfTest.stdout).toContain("self-test PASS");
		expect(statSync("dist/index.js", { throwIfNoEntry: false })?.ino).toBe(distBefore);
		const liveSelfTest = run("scripts/tmux-live-smoke.sh", ["--self-test"]);
		expect(liveSelfTest.status).toBe(0);
		expect(liveSelfTest.stdout).toContain("self-test PASS");
		const isolatedSelfTest = run("scripts/isolated-cursor-smoke.sh", ["--self-test"]);
		expect(isolatedSelfTest.status).toBe(0);
		expect(isolatedSelfTest.stdout).toContain("self-test PASS");
		const invalidVisualArgs = run(process.execPath, [
			"scripts/visual-tui-smoke.mjs",
			"--label",
			"bad",
			"--prompt",
			"bad",
			"--expose-builtin-tools",
		]);
		expect(invalidVisualArgs.status).toBe(2);
		expect(invalidVisualArgs.stderr).toContain("--expose-builtin-tools requires --bridge");
	}, 90_000);
});
