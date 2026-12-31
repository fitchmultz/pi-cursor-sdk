import { ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { cloudSmokeRepositoryDescription } from "../scripts/lib/cloud-smoke-github.mjs";
import { createCloudSmokePiRunner } from "../scripts/lib/cloud-smoke-pi-runner.mjs";
import { coordinateCloudSmokeReleaseGate } from "../scripts/lib/cloud-smoke-release-gate.mjs";
import {
	awaitCloudSmokeShutdown,
	checkpointCloudSmokeShutdown,
	createCloudSmokeShutdownController,
	createCloudSmokeTerminalFailureState,
	installCloudSmokeChildErrorHandlers,
	installCloudSmokeSignalHandlers,
	routeCloudSmokeChildClose,
	routeCloudSmokeChildError,
	stopCloudSmokeTrackedChild,
} from "../scripts/lib/cloud-smoke-shutdown.mjs";
import { terminateChild } from "../scripts/lib/cursor-child-process.mjs";
import { required } from "./helpers/required.js";

const agentId = "bc-00000000-0000-0000-0000-000000000099";
const ownershipToken = "11111111-2222-4333-8444-555555555555";
const ownedFullName = `owner/pi-cursor-cloud-smoke-${ownershipToken}`;
const ownedRepo = {
	fullName: ownedFullName,
	repoUrl: `https://github.com/${ownedFullName}.git`,
	seedDir: "/tmp/seed",
	ownershipToken,
	description: cloudSmokeRepositoryDescription(ownershipToken),
};

describe("cloud smoke shutdown, signal, and RPC lifecycle", () => {
	it.each(["precommit", "postcommit"] as const)(
		"handles real OS SIGTERM on the %s side of the evidence commit point",
		async (mode) => {
			const fixtureRoot = mkdtempSync(join(tmpdir(), "cloud-smoke-signal-test-"));
			const evidencePath = join(fixtureRoot, "evidence.json");
			const releasePath = join(fixtureRoot, "release");
			const child = spawn(
				process.execPath,
				[resolve("test/fixtures/cloud-smoke-signal-finalization.mjs"), evidencePath, releasePath, mode],
				{ cwd: resolve("."), stdio: ["ignore", "pipe", "pipe"] },
			);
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
			try {
				const marker = mode === "postcommit" ? "COMMITTED" : "FINALIZING";
				await new Promise<void>((resolveReady, rejectReady) => {
					const timer = setTimeout(() => rejectReady(new Error(`fixture did not reach ${marker}: ${stderr}`)), 5_000);
					child.stdout.on("data", () => {
						if (!stdout.includes(marker)) {
							return;
						}
						clearTimeout(timer);
						resolveReady();
					});
				});
				const closed = new Promise<number | null>((resolveClose, rejectClose) => {
					const timer = setTimeout(() => rejectClose(new Error(`fixture did not exit: ${stderr}`)), 5_000);
					child.once("close", (code) => {
						clearTimeout(timer);
						resolveClose(code);
					});
				});
				expect(child.kill("SIGTERM")).toBe(true);
				writeFileSync(releasePath, "continue\n");
				const exitCode = await closed;
				expect(exitCode, stderr).toBe(1);
				expect(stdout).toContain("INTERRUPTED cloud smoke interrupted by SIGTERM");
				expect(stdout).not.toContain("UNEXPECTED_SUCCESS");
				expect(existsSync(evidencePath)).toBe(mode === "postcommit");
			} finally {
				if (child.exitCode === null && child.signalCode === null) {
					child.kill("SIGKILL");
				}
				rmSync(fixtureRoot, { recursive: true, force: true });
			}
		},
		15_000,
	);

	it("routes an actual RPC stdin EPIPE into terminal state", async () => {
		const child = spawn(
			process.execPath,
			["-e", "require('node:fs').closeSync(0); console.log('READY'); setTimeout(() => {}, 2000)"],
			{ stdio: ["pipe", "pipe", "ignore"] },
		);
		const closed = new Promise<void>((resolveClose) => {
			child.once("close", () => resolveClose());
		});
		const shutdown = createCloudSmokeShutdownController(async () => {});
		await shutdown.track(child);
		let shutdownRoutes = 0;
		const terminalError = Promise.withResolvers<Error>();
		const terminalState = createCloudSmokeTerminalFailureState(terminalError.resolve);
		installCloudSmokeChildErrorHandlers(
			child,
			shutdown,
			() => {
				shutdownRoutes++;
			},
			terminalState.record.bind(terminalState),
		);
		try {
			await new Promise<void>((resolveReady, rejectReady) => {
				const timer = setTimeout(() => rejectReady(new Error("EPIPE fixture did not become ready")), 5_000);
				child.stdout.once("data", () => {
					clearTimeout(timer);
					resolveReady();
				});
			});
			child.stdin.write(Buffer.alloc(1024 * 1024));
			const timeout = Promise.withResolvers<never>();
			const timer = setTimeout(() => timeout.reject(new Error("stdin EPIPE was not routed")), 5_000);
			const error = await Promise.race([terminalError.promise, timeout.promise]).finally(() => clearTimeout(timer));
			expect(error).toMatchObject({ code: "EPIPE" });
			expect(child.exitCode).toBeNull();
			expect(child.signalCode).toBeNull();
			expect(shutdownRoutes).toBe(0);
			expect(() => terminalState.throwIfFailed()).toThrow(error);
		} finally {
			if (child.exitCode === null && child.signalCode === null) {
				child.kill("SIGKILL");
			}
			await closed;
		}
	}, 10_000);

	it("passes sessionful RPC args and settles requests on stop, child exit, and shutdown", async () => {
		const root = mkdtempSync(join(tmpdir(), "cloud-smoke-rpc-test-"));
		const bin = join(root, "node_modules", ".bin");
		mkdirSync(bin, { recursive: true });
		// Answers immediately, except "hold" (answered only after stdin ends) and "exit" (never answered).
		const fakePi = join(root, "fake-pi.cjs");
		writeFileSync(
			fakePi,
			`let buffer = "";
const held = [];
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let index = buffer.indexOf("\\n"); index >= 0; index = buffer.indexOf("\\n")) {
    const command = JSON.parse(buffer.slice(0, index));
    buffer = buffer.slice(index + 1);
    if (command.type === "exit") process.exit(0);
    const response = JSON.stringify({ id: command.id, type: "response", command: command.type, success: true, data: { pid: process.pid, argv: process.argv.slice(2) } }) + "\\n";
    if (command.type === "hold") held.push(response);
    else process.stdout.write(response);
  }
});
process.stdin.on("end", () => process.stdout.write(held.join("")));
`,
		);
		const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
		writeFileSync(join(bin, "pi"), `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(fakePi)} "$@"\n`, {
			mode: 0o755,
		});
		const isRunning = (pid: number) => {
			try {
				process.kill(pid, 0);
				return true;
			} catch {
				return false;
			}
		};
		const outcome = (request: Promise<unknown>) =>
			request.then(
				() => "resolved",
				(error: unknown) => {
					if (!(error instanceof Error)) {
						throw error;
					}
					return error.message;
				},
			);
		const shutdown = createCloudSmokeShutdownController((child) => terminateChild(child, { graceMs: 2_000 }));
		const runner = createCloudSmokePiRunner({
			root,
			model: "cursor/test",
			shutdown,
			buildEnv: () => ({ PATH: process.env["PATH"] }),
			buildWorkspace: (artifactDir) => artifactDir,
		});
		try {
			const stopped = await runner.startRpc({ artifactDir: join(root, "stop"), sessionId: "stop" });
			const stateResponse = await stopped.send("get_state");
			expect(stateResponse).toMatchObject({ type: "response", success: true });
			const spawnedArgv = stateResponse.data?.["argv"];
			expect(Array.isArray(spawnedArgv) ? spawnedArgv : []).toEqual(
				expect.arrayContaining([
					"--mode",
					"rpc",
					"--session-dir",
					join(root, "stop", "sessions"),
					"--session-id",
					"stop",
				]),
			);
			expect(Array.isArray(spawnedArgv) ? spawnedArgv : []).not.toContain("--no-session");

			const stoppedHold = outcome(stopped.send("hold"));
			await stopped.stop();
			expect(await stoppedHold).toBe("cloud smoke RPC stopped");
			expect(await outcome(stopped.send("get_state"))).toBe("cloud smoke RPC stopped");
			expect(() => stopped.throwIfFailed()).toThrow("cloud smoke RPC stopped");

			const exiting = await runner.startRpc({ artifactDir: join(root, "exit"), sessionId: "exit" });
			const exitingRequests = Promise.all([outcome(exiting.send("hold")), outcome(exiting.send("exit"))]);
			expect(await exitingRequests).toEqual([
				expect.stringMatching(/^cloud smoke RPC exited/),
				expect.stringMatching(/^cloud smoke RPC exited/),
			]);
			expect(() => exiting.throwIfFailed()).toThrow("cloud smoke RPC exited");
			await exiting.stop();

			const interrupted = await runner.startRpc({ artifactDir: join(root, "shutdown"), sessionId: "shutdown" });
			const pid = Number((await interrupted.send("get_state")).data?.["pid"]);
			// Termination closes stdin, so the held response arrives during shutdown and must not resolve.
			const interruptedHold = interrupted.send("hold").then(
				() => "resolved",
				(error: unknown) => {
					if (!(error instanceof Error)) {
						throw error;
					}
					return { message: error.message, childRunning: isRunning(pid) };
				},
			);
			const request = shutdown.request("SIGTERM");
			expect(await interruptedHold).toEqual({ message: "cloud smoke interrupted by SIGTERM", childRunning: false });
			await expect(request).resolves.toMatchObject({ signal: "SIGTERM" });
			expect(await outcome(interrupted.send("get_state"))).toBe("cloud smoke interrupted by SIGTERM");
			await interrupted.stop();
		} finally {
			await shutdown.request("SIGTERM");
			rmSync(root, { recursive: true, force: true });
		}
	}, 15_000);

	it("waits for detached and late-tracked child termination before signal-triggered resource cleanup", async () => {
		const processLike = new EventEmitter();
		const child = new ChildProcess();
		const termination = Promise.withResolvers<undefined>();
		const terminate = vi.fn<() => Promise<void>>(async () => {
			await termination.promise;
			child.emit("close");
		});
		const shutdown = createCloudSmokeShutdownController(terminate);
		await shutdown.track(child);
		const observedSignals: string[] = [];
		const removeSignalHandlers = installCloudSmokeSignalHandlers(shutdown, processLike, (signalName) =>
			observedSignals.push(signalName),
		);
		const cleanedAgents: string[] = [];
		const cleanedRepos: string[] = [];
		const writes: unknown[] = [];

		const run = coordinateCloudSmokeReleaseGate({
			throwIfInterrupted: () => shutdown.throwIfRequested(),
			run: async (state) => {
				state.repository = ownedRepo;
				await new Promise<void>((resolveAbort) => {
					shutdown.signal.addEventListener(
						"abort",
						() => {
							resolveAbort();
						},
						{ once: true },
					);
				});
				await shutdown.wait();
				throw required(shutdown.reason);
			},
			harvestAgentIds: () => [agentId],
			cleanupAgent: async (id) => {
				cleanedAgents.push(id);
				return { agentId: id, archived: true, deleted: true, listExcluded: true };
			},
			cleanupRepository: async (repo) => {
				cleanedRepos.push(repo.fullName);
				return { deleted: true as const, httpStatus: 404 as const };
			},
			writeEvidence: async (input) => {
				writes.push(input);
			},
		});
		processLike.emit("SIGTERM");
		await Promise.resolve();

		expect(cleanedAgents).toEqual([]);
		expect(cleanedRepos).toEqual([]);
		termination.resolve(undefined);
		await expect(run).rejects.toThrow(/interrupted by SIGTERM/);
		expect(terminate).toHaveBeenCalledWith(child);
		expect(observedSignals).toEqual(["SIGTERM"]);
		expect(cleanedAgents).toEqual([agentId]);
		expect(cleanedRepos).toEqual([ownedFullName]);
		expect(writes).toEqual([]);
		removeSignalHandlers();
		expect(processLike.listenerCount("SIGTERM")).toBe(0);

		const failedChild = new ChildProcess();
		const deferredChild = new ChildProcess();
		const deferred = Promise.withResolvers<undefined>();
		const failedShutdown = createCloudSmokeShutdownController((trackedChild) => {
			if (trackedChild === failedChild) {
				throw new Error("terminate failed");
			}
			return deferred.promise;
		});
		await failedShutdown.track(failedChild);
		await failedShutdown.track(deferredChild);
		const failedRequest = failedShutdown.request("SIGINT");
		let failedRequestSettled = false;
		void failedRequest.catch(() => {
			failedRequestSettled = true;
		});
		await new Promise<void>((resolveImmediate) => {
			setImmediate(resolveImmediate);
		});
		expect(failedRequestSettled).toBe(false);
		deferred.resolve(undefined);
		await expect(failedRequest).rejects.toThrow(/child termination failed/);

		const activeChild = new ChildProcess();
		const lateChild = new ChildProcess();
		const active = Promise.withResolvers<undefined>();
		const late = Promise.withResolvers<undefined>();
		const lateShutdown = createCloudSmokeShutdownController((trackedChild) =>
			trackedChild === activeChild ? active.promise : late.promise,
		);
		await lateShutdown.track(activeChild);
		const originalRequest = lateShutdown.request("SIGTERM");
		const originalWait = lateShutdown.wait();
		const rejectedLateTrack = lateShutdown.track(lateChild);
		let combinedSettled = false;

		const combinedShutdown = awaitCloudSmokeShutdown(lateShutdown, rejectedLateTrack).finally(() => {
			combinedSettled = true;
		});
		await Promise.resolve();
		active.resolve(undefined);
		await expect(originalRequest).resolves.toMatchObject({ signal: "SIGTERM" });
		await expect(originalWait).resolves.toBeUndefined();
		await new Promise<void>((resolveImmediate) => {
			setImmediate(resolveImmediate);
		});
		expect(combinedSettled).toBe(false);
		late.resolve(undefined);
		await expect(rejectedLateTrack).rejects.toThrow(/interrupted by SIGTERM/);
		await expect(combinedShutdown).resolves.toMatchObject({ message: "cloud smoke interrupted by SIGTERM" });
	});

	it("routes child close and error events through the shutdown barrier after abort", async () => {
		const idleShutdown = createCloudSmokeShutdownController(async () => {});
		await expect(checkpointCloudSmokeShutdown(idleShutdown)).resolves.toBeUndefined();
		await expect(awaitCloudSmokeShutdown(idleShutdown)).resolves.toMatchObject({
			message: "cloud smoke shutdown failed",
		});
		await expect(
			awaitCloudSmokeShutdown(
				idleShutdown,
				Promise.try(() => AbortSignal.abort("tracking failed").throwIfAborted()),
			),
		).resolves.toMatchObject({
			message: "cloud smoke shutdown failed",
			cause: "tracking failed",
		});

		const closeResults: string[] = [];
		routeCloudSmokeChildClose(
			idleShutdown,
			true,
			() => closeResults.push("shutdown"),
			(result) => closeResults.push(result),
			"closed",
		);
		expect(closeResults).toEqual([]);
		routeCloudSmokeChildClose(
			idleShutdown,
			false,
			() => closeResults.push("shutdown"),
			(result) => closeResults.push(result),
			"closed",
		);
		expect(closeResults).toEqual(["closed"]);
		await idleShutdown.request("SIGTERM");
		routeCloudSmokeChildClose(
			idleShutdown,
			true,
			() => closeResults.push("shutdown"),
			(result) => closeResults.push(result),
			"closed",
		);
		expect(closeResults).toEqual(["closed", "shutdown"]);

		const exitedChild = new ChildProcess();
		const timeoutShutdown = createCloudSmokeShutdownController(async () => {});
		await timeoutShutdown.track(exitedChild);
		exitedChild.emit("close");
		const timeoutTermination = Promise.withResolvers<undefined>();
		await timeoutShutdown.request("SIGINT");

		let timeoutOutcomeSettled = false;
		const timeoutOutcome = awaitCloudSmokeShutdown(timeoutShutdown, timeoutTermination.promise).finally(() => {
			timeoutOutcomeSettled = true;
		});
		await new Promise<void>((resolveImmediate) => {
			setImmediate(resolveImmediate);
		});
		expect(timeoutOutcomeSettled).toBe(false);
		timeoutTermination.resolve(undefined);
		await expect(timeoutOutcome).resolves.toMatchObject({ message: "cloud smoke interrupted by SIGINT" });

		const exitedRpcChild = new ChildProcess();
		const rpcShutdown = createCloudSmokeShutdownController(async () => {});
		const rpcTracking = rpcShutdown.track(exitedRpcChild);
		await rpcTracking;
		exitedRpcChild.emit("close");
		await rpcShutdown.request("SIGTERM");
		const rpcTermination = Promise.withResolvers<undefined>();
		const terminateExitedRpc = vi.fn<() => Promise<void>>(() => rpcTermination.promise);

		let stoppedRpcSettled = false;
		const stoppedRpc = stopCloudSmokeTrackedChild(rpcShutdown, rpcTracking, terminateExitedRpc).finally(() => {
			stoppedRpcSettled = true;
		});
		await new Promise<void>((resolveImmediate) => {
			setImmediate(resolveImmediate);
		});
		expect(terminateExitedRpc).toHaveBeenCalledOnce();
		expect(stoppedRpcSettled).toBe(false);
		rpcTermination.resolve(undefined);
		await expect(stoppedRpc).resolves.toMatchObject({ message: "cloud smoke interrupted by SIGTERM" });

		const rejectedTerminalFailures: Error[] = [];
		const terminalState = createCloudSmokeTerminalFailureState((error) => rejectedTerminalFailures.push(error));
		const firstTerminalFailure = new Error("RPC closed");
		terminalState.record(firstTerminalFailure);
		terminalState.record(new Error("later error"));
		expect(rejectedTerminalFailures).toEqual([firstTerminalFailure, firstTerminalFailure]);
		expect(() => terminalState.throwIfFailed()).toThrow(firstTerminalFailure);

		const child = new ChildProcess();
		const termination = Promise.withResolvers<undefined>();
		const shutdown = createCloudSmokeShutdownController(() => termination.promise);
		const tracking = shutdown.track(child);
		await tracking;
		let normalError: Error | undefined;
		let shutdownSettled = false;
		const route = Promise.withResolvers<Error | undefined>();
		child.once("error", (error: Error) =>
			routeCloudSmokeChildError(
				shutdown,
				() => {
					route.resolve(undefined);
				},
				(failure) => {
					normalError = failure;
					route.resolve(failure);
				},
				error,
			),
		);
		const childFailure = route.promise
			.then((failure) => failure ?? awaitCloudSmokeShutdown(shutdown, tracking))
			.finally(() => {
				shutdownSettled = true;
			});
		const request = shutdown.request("SIGINT");
		await Promise.resolve();
		child.emit("error", new Error("kill failed before close"));
		await new Promise<void>((resolveImmediate) => {
			setImmediate(resolveImmediate);
		});
		expect(normalError).toBeUndefined();
		expect(shutdownSettled).toBe(false);
		termination.resolve(undefined);
		await expect(request).resolves.toMatchObject({ signal: "SIGINT" });
		await expect(childFailure).resolves.toMatchObject({ message: "cloud smoke interrupted by SIGINT" });
	});
});
