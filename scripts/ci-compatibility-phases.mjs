import { spawnSync } from "node:child_process";

export const NATIVE_COMPATIBILITY_TEST_FILES = Object.freeze([
  "test/native-provider.test.mjs",
  "test/native-cursor-flow.test.mjs",
  "test/native-cursor-ownership.test.mjs",
  "test/native-cursor-preferences.test.mjs",
  "test/native-cursor-prompt.test.mjs",
  "test/native-release-review.test.mjs",
]);

/** Separate command watchdogs; a failed phase prevents every later phase. */
export function qualifySelectedHost(run) {
  run("npm", ["run", "build"]);
  run("npm", ["run", "check:runtime"]);
  run(process.execPath, ["--test", ...NATIVE_COMPATIBILITY_TEST_FILES]);
}

/** Own POSIX descendants so a timed-out npm cannot outlive isolated-root cleanup. */
export function runCompatibilityCommand(command, args, options) {
  const defaultTimeout = command === "npm" && args.length === 2 && args[0] === "run" && args[1] === "check:runtime"
    ? 360_000 : 180_000;
  const result = spawnSync(command, args, {
    ...options,
    timeout: options.timeout ?? defaultTimeout,
    detached: true,
    killSignal: "SIGKILL",
  });
  if (result.error && result.pid) {
    try {
      process.kill(-result.pid, "SIGKILL");
    } catch (error) {
      // An already-exited group has no descendants left to stop.
      if (error.code !== "ESRCH") throw error;
    }
  }
  return result;
}
