import { required } from "./helpers/required.js";
import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { LocalAgentRunDocument, LocalAgentStore, Run, RunError, RunResult } from "@cursor/sdk";
import { isRetryableAssistantError } from "@earendil-works/pi-ai";
import { asMockCursorRun } from "./helpers/sdk-fixtures.js";
import { makeLocalAgentStore } from "./helpers/cursor-session-store.js";
import { assert, afterEach, describe, expect, it, vi } from "vitest";
import { resolveCursorRunOutcome } from "../src/cursor-provider-run-outcome.js";
import { makeAssistantMessage } from "./helpers/context-fixtures.js";
import { installedCursorConnect, installedCursorModules } from "./helpers/cursor-sdk-installed-modules.js";
import {
	observeCursorLocalRunTerminalErrors,
	resolveCursorLocalRunTerminalError,
	watchCursorLocalRunTerminalError,
} from "../src/cursor-local-run-terminal-error.js";

function row(runId: string, status: LocalAgentRunDocument["status"], error?: string): { run: LocalAgentRunDocument } {
	return {
		run: { runId, agentId: "agent-1", turnNumber: 1, createdAt: 1, updatedAt: 2, status, error: error ?? null },
	};
}
function watchedRun(id: string) {
	const cancel = vi.fn<Run["cancel"]>().mockResolvedValue(undefined);
	return { ...asMockCursorRun({ id, agentId: "agent-1", status: "running", wait: vi.fn<Run["wait"]>() }), cancel };
}

const FAILURE = "[permission_denied] offline terminal failure";

function connectEndStream(body: object): Buffer {
	const json = Buffer.from(JSON.stringify(body));
	const head = Buffer.alloc(5);
	head.writeUInt8(2, 0);
	head.writeUInt32BE(json.length, 1);
	return Buffer.concat([head, json]);
}

// Credential-free Cursor backend stand-in: every run stream fails with a non-retryable Connect error.
async function startFailingRunBackend(): Promise<Server> {
	const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
	const token = `${encode({ alg: "none", typ: "JWT" })}.${encode({ sub: "offline", exp: Math.floor(Date.now() / 1000) + 3600 })}.offline`;
	const server = createServer((request, response) => {
		request.resume();
		request.on("end", () => {
			const path = request.url ?? "";
			const contentType = request.headers["content-type"] ?? "";
			if (path === "/auth/exchange_user_api_key") {
				response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ accessToken: token }));
			} else if (path.startsWith("/v1/models")) {
				response
					.writeHead(200, { "content-type": "application/json" })
					.end(JSON.stringify({ items: [{ id: "offline-model", displayName: "Offline model", aliases: [] }] }));
			} else if (path === "/agent.v1.AgentService/RunSSE") {
				response.writeHead(200, { "content-type": "application/connect+proto" });
				setTimeout(
					() =>
						response.end(
							connectEndStream({ error: { code: "permission_denied", message: "offline terminal failure" } }),
						),
					50,
				);
			} else if (contentType.includes("connect+")) {
				response.writeHead(200, { "content-type": contentType }).end(connectEndStream({}));
			} else {
				const json = contentType.includes("json");
				response
					.writeHead(200, { "content-type": json ? "application/json" : "application/proto" })
					.end(json ? "{}" : undefined);
			}
		});
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return server;
}

async function runInstalledSdk(mode: "baseline" | "observed", backendUrl: string, root: string): Promise<unknown> {
	const home = join(root, `home-${mode}`);
	const child = spawn(
		process.execPath,
		[resolve("test/fixtures/cursor-local-run-terminal-error-child.mjs"), mode, root],
		{
			cwd: process.cwd(),
			env: {
				PATH: process.env["PATH"],
				HOME: home,
				CURSOR_BACKEND_URL: backendUrl,
			},
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	let stdout = "";
	let stderr = "";
	child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
		stdout += chunk;
	});
	child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
		stderr += chunk;
	});
	const timer = setTimeout(() => child.kill("SIGKILL"), 45_000);
	await once(child, "exit");
	clearTimeout(timer);
	expect(child.exitCode, stderr.slice(-2000)).toBe(0);
	return JSON.parse(required(stdout.trim().split("\n").at(-1)));
}

describe("cursor local run terminal error", () => {
	let root: string | undefined;
	let server: Server | undefined;
	afterEach(() => {
		server?.close();
		server = undefined;
		if (root !== undefined) {
			rmSync(root, { recursive: true, force: true });
		}
		root = undefined;
	});

	it("cancels an installed-SDK local run from its error row while it is still running and restores the SDK error", async () => {
		root = realpathSync(mkdtempSync(join(tmpdir(), "cursor-run-terminal-error-")));
		server = await startFailingRunBackend();
		const address = server.address();
		assert.isOk(address !== null && typeof address !== "string");
		const backendUrl = `http://127.0.0.1:${address.port}`;

		const baseline = await runInstalledSdk("baseline", backendUrl, root);
		const observed = await runInstalledSdk("observed", backendUrl, root);

		expect(baseline).toEqual({
			statusAtSend: "running",
			wait: { status: "error", error: { code: "permission_denied", message: "offline terminal failure" } },
			row: { status: "error", error: FAILURE },
		});
		// Run.cancel() is a no-op once the status leaves "running", so "cancelled" proves the write came first.
		expect(observed).toEqual({
			statusAtSend: "running",
			wait: { status: "cancelled" },
			resolved: { status: "error", error: { message: FAILURE } },
			row: { status: "error", error: FAILURE },
		});
	}, 120_000);

	it("cancels only a still-running watched run once and leaves caller aborts and other outcomes unchanged", async () => {
		const written: unknown[] = [];
		const update = vi.fn<LocalAgentStore["runs"]["update"]>(async ({ run }) => {
			written.push(run);
			return run;
		});
		const base = makeLocalAgentStore();
		const store = observeCursorLocalRunTerminalErrors({ ...base, runs: { ...base.runs, update } });
		const finished = watchedRun("finished");
		const userCancelled = watchedRun("user-cancelled");
		const failed = watchedRun("failed");
		const failedWrite = watchedRun("failed-write");
		for (const watched of [finished, userCancelled, failed, failedWrite]) {
			watchCursorLocalRunTerminalError(store, watched);
		}
		userCancelled.status = "cancelled";

		await store.runs.update(row("finished", "finished"));
		await store.runs.update(row("finished", "error", "late"));
		await store.runs.update(row("user-cancelled", "error", "ignored"));
		await store.runs.update(row("failed", "running"));
		await store.runs.update(row("failed", "error", " stream failed "));
		await store.runs.update(row("failed", "error", "again"));
		update.mockRejectedValueOnce(new Error("disk full"));
		await expect(store.runs.update(row("failed-write", "error", "write failed"))).rejects.toThrow("disk full");

		expect(written).toHaveLength(6);
		expect(finished.cancel).not.toHaveBeenCalled();
		expect(userCancelled.cancel).not.toHaveBeenCalled();
		expect(failed.cancel).toHaveBeenCalledTimes(1);
		expect(failedWrite.cancel).toHaveBeenCalledTimes(1);
		const resolveWatched = (watched: Run, status: RunResult["status"], callerAborted = false) =>
			resolveCursorLocalRunTerminalError(watched, { id: watched.id, status }, callerAborted);
		expect(resolveWatched(finished, "finished")).toEqual({ id: "finished", status: "finished" });
		expect(resolveWatched(userCancelled, "cancelled")).toEqual({ id: "user-cancelled", status: "cancelled" });
		expect(resolveWatched(failed, "cancelled")).toEqual({
			id: "failed",
			status: "error",
			error: { message: "stream failed" },
		});
		expect(resolveWatched(failedWrite, "cancelled", true)).toEqual({ id: "failed-write", status: "cancelled" });
	});

	it("reports a coded failure with the installed SDK run-store text, which carries the error code", async () => {
		const modules = await installedCursorModules();
		const { ConnectError, Code } = installedCursorConnect(modules);
		// The SDK does not export these from its entry; select them from the installed errors module by behavior.
		const errorExports = Object.values(modules("./src/agent/errors.ts")).filter(
			(value): value is (input: unknown) => unknown => typeof value === "function",
		);
		const select = (accepts: (candidate: (input: unknown) => unknown) => boolean) => {
			const matches = errorExports.filter((candidate) => {
				try {
					return accepts(candidate);
				} catch {
					return false;
				}
			});
			expect(matches).toHaveLength(1);
			return required(matches[0]);
		};
		const convert = select((candidate) => {
			const converted = candidate(Object.assign(new Error("probe"), { code: "connection_stalled" }));
			return (
				typeof converted === "object" &&
				converted !== null &&
				converted.constructor === Object &&
				"message" in converted &&
				converted.message === "probe" &&
				"code" in converted &&
				converted.code === "connection_stalled"
			);
		});
		function isRunError(value: unknown): value is RunError {
			return (
				value !== null &&
				typeof value === "object" &&
				"message" in value &&
				typeof value.message === "string" &&
				(!("code" in value) || typeof value.code === "string")
			);
		}
		const toRunError = (error: Error) => {
			const converted = convert(error);
			assert.isOk(isRunError(converted));
			return converted;
		};
		const format = select((candidate) => {
			const stored = candidate({ message: "probe", code: "probe_code" });
			return (
				typeof stored === "string" && stored !== "probe" && stored.includes("probe_code") && stored.endsWith("probe")
			);
		});

		const formatStoredRunError = (value: unknown) => {
			const output = format(value);
			assert.isOk(typeof output === "string");
			return output;
		};
		// The text Pi reports after the extension cancels the failed run and restores the stored error.
		const report = async (id: string, storedError: string) => {
			const base = makeLocalAgentStore();
			const store = observeCursorLocalRunTerminalErrors({
				...base,
				runs: { ...base.runs, update: async ({ run }) => run },
			});
			const run = watchedRun(id);
			watchCursorLocalRunTerminalError(store, run);
			await store.runs.update(row(id, "error", storedError));
			const waitResult = resolveCursorLocalRunTerminalError(run, { id, status: "cancelled" }, false);
			const outcome = resolveCursorRunOutcome({
				waitResult,
				textDeltas: [],
				emittedText: "",
				runtimeTarget: "local",
			});
			expect(outcome.kind).toBe("error");
			return outcome.kind === "error" ? outcome.errorMessage : "";
		};
		const retried = (errorMessage: string) =>
			isRetryableAssistantError({ ...makeAssistantMessage(""), stopReason: "error", errorMessage });

		const stalled = toRunError(
			Object.assign(new Error("Connection stalled repeatedly"), { code: "connection_stalled" }),
		);
		expect(stalled).toEqual({ message: "Connection stalled repeatedly", code: "connection_stalled" });
		const stalledStored = formatStoredRunError(stalled);
		expect(stalledStored).not.toBe(stalled.message);
		assert.isOk("code" in stalled);
		expect(stalledStored).toContain(stalled.code);
		const stalledReported = await report("stalled", stalledStored);
		expect(stalledReported).toContain("Cursor SDK run interrupted");
		expect(retried(stalledReported)).toBe(false);
		// An uncoded failure is stored and reported as its message alone.
		const uncoded = toRunError(new Error("stream failed"));
		expect(uncoded).toEqual({ message: "stream failed" });
		expect(formatStoredRunError(uncoded)).toBe(uncoded.message);
		expect(await report("uncoded", formatStoredRunError(uncoded))).toBe(uncoded.message);

		// The code is visible to the authentication check even when the message has no such wording.
		const rejected = toRunError(new ConnectError("token rejected", Code.Unauthenticated));
		expect(rejected).toEqual({ message: "token rejected", code: "unauthenticated" });
		const rejectedStored = formatStoredRunError(rejected);
		expect(await report("rejected", rejectedStored)).toBe(`Cursor SDK authentication failed. ${rejectedStored}`);
		expect(await report("rejected-message", rejected.message)).toBe(rejected.message);

		// The stored code must not opt a run that already dispatched into Pi retry.
		const limited: RunError = { message: "Slow down", code: "RATE_LIMITED" };
		const limitedReported = await report("limited", formatStoredRunError(limited));
		expect(limitedReported).toContain("Cursor SDK run interrupted");
		expect(retried(limitedReported)).toBe(false);
		expect(retried(await report("limited-message", limited.message))).toBe(false);

		// A Connect error always has message text, so an empty backend message is not reported as a generic failure.
		const emptyStored = formatStoredRunError(toRunError(new ConnectError("", Code.Unavailable)));
		expect(emptyStored).toContain("unavailable");
		expect(await report("empty", emptyStored)).toBe(emptyStored);
		// A generic post-dispatch failure exposes run details without opting into retry.
		const genericReported = await report("generic", formatStoredRunError(toRunError(new Error("Error"))));
		expect(genericReported).toContain("Cursor SDK run failed");
		expect(retried(genericReported)).toBe(false);
		const codedGenericStored = formatStoredRunError(toRunError(new ConnectError("Error", Code.Unavailable)));
		const codedGenericReported = await report("coded-generic", codedGenericStored);
		expect(codedGenericReported).toBe(codedGenericStored);
		expect(retried(codedGenericReported)).toBe(false);
	});
});
