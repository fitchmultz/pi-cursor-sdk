import { required } from "./helpers/required.js";
import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { LocalAgentRunDocument, LocalAgentStore, Run, RunResult } from "@cursor/sdk";
import { isRetryableAssistantError } from "@earendil-works/pi-ai";
import { asMockCursorRun } from "./helpers/sdk-fixtures.js";
import { makeLocalAgentStore } from "./helpers/cursor-session-store.js";
import { assert, describe, expect, it, onTestFinished, vi } from "vitest";
import { resolveCursorRunOutcome } from "../src/cursor-provider-run-outcome.js";
import { makeAssistantMessage } from "./helpers/context-fixtures.js";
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
	try {
		await once(child, "close");
	} finally {
		clearTimeout(timer);
	}
	expect(child.exitCode, stderr.slice(-2000)).toBe(0);
	return JSON.parse(required(stdout.trim().split("\n").at(-1)));
}

describe("cursor local run terminal error", () => {
	it("cancels an installed-SDK local run from its error row while it is still running and restores the SDK error", async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "cursor-run-terminal-error-")));
		onTestFinished(() => rmSync(root, { recursive: true, force: true }));
		const server = await startFailingRunBackend();
		onTestFinished(
			() =>
				new Promise<void>((closed, reject) => {
					server.close((error) => (error ? reject(error) : closed()));
					server.closeAllConnections();
				}),
		);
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
		const update = vi.fn<LocalAgentStore["runs"]["update"]>(async ({ run }) => run);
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

	it.each([
		["[connection_stalled] Connection stalled repeatedly", /Cursor SDK run interrupted/],
		["[RATE_LIMITED] Slow down", /Cursor SDK run interrupted/],
		["[unauthenticated] token rejected", /Cursor SDK authentication failed.*token rejected/],
		["[unavailable]", /^\[unavailable\]$/],
		["stream failed", /^stream failed$/],
		["Error", /Cursor SDK run failed/],
	] as const)(
		"reports a stored SDK failure without retrying an already dispatched run: %s",
		async (storedError, visibleError) => {
			const base = makeLocalAgentStore();
			const store = observeCursorLocalRunTerminalErrors({
				...base,
				runs: { ...base.runs, update: async ({ run }) => run },
			});
			const run = watchedRun("failed");
			watchCursorLocalRunTerminalError(store, run);
			await store.runs.update(row(run.id, "error", storedError));
			const outcome = resolveCursorRunOutcome({
				waitResult: resolveCursorLocalRunTerminalError(run, { id: run.id, status: "cancelled" }, false),
				textDeltas: [],
				emittedText: "",
				runtimeTarget: "local",
			});
			if (outcome.kind !== "error") {
				throw new Error(`Expected SDK run error, got ${outcome.kind}`);
			}
			expect(outcome.errorMessage).toMatch(visibleError);
			expect(
				isRetryableAssistantError({
					...makeAssistantMessage(""),
					stopReason: "error",
					errorMessage: outcome.errorMessage,
				}),
			).toBe(false);
		},
	);
});
