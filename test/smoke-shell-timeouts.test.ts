import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";
import { run } from "./helpers/smoke-command.js";

describe.skipIf(process.platform === "win32")("smoke shell timeouts", () => {
	it("reports failed and timed out commands", () => {
		const failedCommand = run("bash", [
			"-c",
			"set -e; . scripts/lib/cursor-smoke-shell.sh; smoke_run_with_timeout_or_fail repro 1 bash -c 'exit 42'",
		]);
		expect(failedCommand.status).toBe(1);
		expect(failedCommand.stderr).toContain("repro exited 42");

		// TERM at 1s, KILL after the 2s grace: a command that ignores TERM cannot run to its own 20s end.
		const termIgnoredStartedAt = Date.now();
		const termIgnored = run("bash", [
			"-c",
			". scripts/lib/cursor-smoke-shell.sh; smoke_run_with_timeout_or_fail stuck 1 bash -c 'trap \"\" TERM; for i in $(seq 100); do sleep 0.2; done'",
		]);
		expect(termIgnored.status).toBe(1);
		expect(termIgnored.stderr).toContain("stuck timed out after 1s");
		expect(Date.now() - termIgnoredStartedAt).toBeLessThan(10_000);
	}, 15_000);

	it("stops the fallback watcher's sleep when the command exits", async () => {
		const bin = mkdtempSync(join(tmpdir(), "smoke-shell-fallback-"));
		const pidFile = join(bin, "sleep.pid");
		const sleep = run("bash", ["-c", "command -v sleep"]).stdout.trim();
		let leftoverPid: number | undefined;
		let cleanupError: unknown;
		try {
			// The watcher runs our shim; exec preserves its PID. Don't inspect other processes.
			writeFileSync(join(bin, "sleep"), '#!/bin/sh\necho $$ > "$PID_FILE"\nexec "$REAL_SLEEP" "$@"\n', { mode: 0o755 });
			const result = spawnSync(
				"/bin/bash",
				[
					"-c",
					`
				. scripts/lib/cursor-smoke-shell.sh
				command_under_test() {
					while [[ ! -s "$PID_FILE" ]]; do "$REAL_SLEEP" 0.01; done
					return 5
				}
				smoke_run_with_timeout 15 command_under_test
			`,
				],
				{ env: { PATH: bin, PID_FILE: pidFile, REAL_SLEEP: sleep }, timeout: 5_000 },
			);
			const pid = Number(readFileSync(pidFile, "utf8"));
			leftoverPid = pid;
			expect(result.status).toBe(5);
			await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" })), {
				timeout: 2_000,
			});
			leftoverPid = undefined;
		} finally {
			if (leftoverPid !== undefined) {
				try {
					process.kill(leftoverPid, "SIGKILL");
				} catch (error) {
					if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) {
						cleanupError = error;
					}
				}
			}
			rmSync(bin, { recursive: true, force: true });
		}
		if (cleanupError !== undefined) {
			throw cleanupError instanceof Error ? cleanupError : new Error("Failed to kill leftover test process");
		}
	}, 10_000);
});
