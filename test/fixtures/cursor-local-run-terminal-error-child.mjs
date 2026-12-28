// Runs one real installed @cursor/sdk local run against the test's loopback backend and prints one JSON line.
// mode "observed" wraps the SDK SQLite store with the extension's terminal-error observer (Node 24 strips its types).
import { join } from "node:path";

const [mode, root] = process.argv.slice(2);
if (root === undefined || root === "") {
	throw new Error("Expected root directory argument");
}
const { Agent } = await import("@cursor/sdk");
const { SqliteLocalAgentStore } = await import("@cursor/sdk/sqlite");
// Dynamic specifier preserves direct Node 24 .ts loading under checkJs without allowImportingTsExtensions.
const observerModulePath = "../../src/cursor-local-run-terminal-error.ts";
/**
 * @param {unknown} value
 * @returns {value is typeof import("../../src/cursor-local-run-terminal-error.js").observeCursorLocalRunTerminalErrors}
 */
function isObserveCursorLocalRunTerminalErrors(value) {
	return typeof value === "function";
}
/**
 * @param {unknown} value
 * @returns {value is typeof import("../../src/cursor-local-run-terminal-error.js").resolveCursorLocalRunTerminalError}
 */
function isResolveCursorLocalRunTerminalError(value) {
	return typeof value === "function";
}
/**
 * @param {unknown} value
 * @returns {value is typeof import("../../src/cursor-local-run-terminal-error.js").watchCursorLocalRunTerminalError}
 */
function isWatchCursorLocalRunTerminalError(value) {
	return typeof value === "function";
}
/** @type {unknown} */
const observerModule = await import(observerModulePath);
if (
	observerModule === null ||
	typeof observerModule !== "object" ||
	!("observeCursorLocalRunTerminalErrors" in observerModule) ||
	!isObserveCursorLocalRunTerminalErrors(observerModule.observeCursorLocalRunTerminalErrors) ||
	!("resolveCursorLocalRunTerminalError" in observerModule) ||
	!isResolveCursorLocalRunTerminalError(observerModule.resolveCursorLocalRunTerminalError) ||
	!("watchCursorLocalRunTerminalError" in observerModule) ||
	!isWatchCursorLocalRunTerminalError(observerModule.watchCursorLocalRunTerminalError)
) {
	throw new Error("Expected cursor-local-run-terminal-error exports");
}

const sqlite = await SqliteLocalAgentStore.open({ workspaceRef: root, stateRoot: join(root, "state") });
const store = mode === "observed" ? observerModule.observeCursorLocalRunTerminalErrors(sqlite) : sqlite;
const agent = await Agent.create({
	apiKey: "offline-not-a-key",
	model: { id: "offline-model" },
	local: { cwd: root, settingSources: [], store },
});
const run = await agent.send("offline terminal failure");
if (mode === "observed") {
	observerModule.watchCursorLocalRunTerminalError(store, run);
}
const statusAtSend = run.status;
const waitResult = await run.wait();
/** @type {{ statusAtSend: string; wait: { status: string; error?: unknown }; resolved?: { status: string; error: unknown }; row?: { status: unknown; error: unknown } }} */
const result = {
	statusAtSend,
	wait: { status: waitResult.status, ...(waitResult.error ? { error: waitResult.error } : {}) },
};
if (mode === "observed") {
	const resolved = observerModule.resolveCursorLocalRunTerminalError(run, waitResult, false);
	result.resolved = { status: resolved.status, error: resolved.error };
}
const row = await sqlite.runs.get({ agentId: run.agentId, runId: run.id });
result.row = { status: row?.status, error: row?.error };
await agent[Symbol.asyncDispose]();
await sqlite.dispose();
process.stdout.write(`${JSON.stringify(result)}\n`);
process.exit(0);
