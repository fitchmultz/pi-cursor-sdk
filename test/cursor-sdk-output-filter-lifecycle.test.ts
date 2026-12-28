import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
	__testUtils,
	installCursorSdkOutputFilter,
	installCursorSdkProcessOutputFilter,
	isCursorSdkOutputSuppressed,
} from "../src/cursor-sdk-output-filter.js";
import { prepareInstalledBootstrapEmitters } from "./helpers/cursor-sdk-bootstrap.js";
import { collectOutput } from "./helpers/process-output.js";

import type * as OutputFilterModule from "../shared/cursor-sdk-output-filter.mjs";

function ownWriteMethod(stream: NodeJS.WriteStream): unknown {
	return Object.getOwnPropertyDescriptor(stream, "write")?.value;
}
describe("Cursor SDK process output filter lifetime", () => {
	it.each([false, true])("shares published v1 leases and Bun cleanup across versions (mirrored=%s)", (mirrored) => {
		const moduleUrl = new URL("../shared/cursor-sdk-output-filter.mjs", import.meta.url).href;
		const result = spawnSync(
			process.execPath,
			[
				"--input-type=module",
				"--eval",
				`
			import assert from "node:assert/strict";
			import { AsyncLocalStorage } from "node:async_hooks";
			const key = Symbol.for("pi-cursor-sdk:output-filter:v1");
			const v1 = process[key] = { suppression: new AsyncLocalStorage(), noticeOwner: new AsyncLocalStorage(), installs: 0 };
			if (${mirrored}) globalThis[key] = v1;
			process.versions.bun = "test";
			const calls = [];
			const log = console.log = console.warn = message => calls.push(message);
			const noise = "18:05:57.959 INFO  CursorPluginsAgentSkillsService load completed";
			const stdoutWrite = process.stdout.write, stderrWrite = process.stderr.write;
			let currentWrite = stdoutWrite;
			Object.defineProperty(process.stdout, "write", {
				configurable: false,
				get: () => currentWrite,
				set: value => { currentWrite = value; },
			});

			// A published process lease already owns both writes. Its sinks have no console API.
			v1.installs = 1;
			v1.originals = { stdoutWrite, stderrWrite };
			v1.sinks = [process.stdout, process.stderr].map(stream => ({
				write: stream.write = stream.write.bind(stream),
				flush() { calls.push("flush"); },
				restore() { calls.push("restore"); },
			}));
			v1.processCleanup = () => {};
			const filter = await import(${JSON.stringify(moduleUrl)});
			filter.installCursorSdkProcessOutputFilter();
			assert.equal(v1.installs, 1);
			assert.equal(process.stdout.write, v1.sinks[0].write);
			v1.suppression.run({ active: true }, () => console.warn("muted"));
			console.log(noise);
			assert.deepEqual(calls, ["flush", "flush"]);
			const retained = console.log;
			const release = filter.installCursorSdkOutputFilter();
			assert.equal(console.log, retained);
			assert.equal(v1.installs, 2);
			v1.noticeOwner.run(kind => calls.push(kind), () =>
				console.warn("[local-plugins-bootstrap] loadUserLocalPlugin outside rejected: symlink target /outside is outside /root {}"));
			assert.equal(calls.at(-1), "outsidePlugin");
			v1.processCleanup = undefined;
			v1.installs--;
			release(); // current copy releases last
			assert.equal(process.stdout.write, stdoutWrite);
			assert.equal(process.stderr.write, stderrWrite);
			assert.equal(console.log, log);
			assert.deepEqual(calls.slice(-2), ["restore", "restore"]);

			// Restoring the accessor descriptor alone would leave its backing value filtered.
			const releaseAccessor = filter.installCursorSdkOutputFilter();
			assert.notEqual(process.stdout.write, stdoutWrite);
			releaseAccessor();
			assert.equal(process.stdout.write, stdoutWrite);

			// Now the current copy installs first, and the published copy releases last.
			const releaseCurrent = filter.installCursorSdkOutputFilter();
			v1.installs++;
			releaseCurrent();
			assert.equal(v1.originals.stdoutWrite, stdoutWrite);
			assert.equal(v1.originals.stderrWrite, stderrWrite);
			const later = console.log.bind(console);
			console.log = later;
			v1.installs--;
			process.stdout.write = v1.originals.stdoutWrite;
			process.stderr.write = v1.originals.stderrWrite;
			const finishing = v1.sinks;
			v1.sinks = v1.originals = undefined;
			for (const sink of finishing) sink.restore();
			assert.equal(console.log, later);
			assert.equal(console.warn, log);
			console.log(noise);
			assert.equal(calls.at(-1), noise);
		`,
			],
			{ encoding: "utf8", timeout: 10_000 },
		);
		expect(result.error).toBeUndefined();
		expect(result.status, result.stderr).toBe(0);
	});

	it("intercepts the installed SDK logger and creation warnings on Bun", ({ skip }) => {
		const filter = new URL("../shared/cursor-sdk-output-filter.mjs", import.meta.url).href;
		const helper = new URL("./helpers/cursor-sdk-installed-modules.ts", import.meta.url).href;
		const result = spawnSync(
			"bun",
			[
				"--eval",
				`
			import { installCursorSdkProcessOutputFilter, suppressCursorSdkOutput, __testUtils } from ${JSON.stringify(filter)};
			import { installedCursorModules } from ${JSON.stringify(helper)};
			installCursorSdkProcessOutputFilter();
			const load = await installedCursorModules();
			const core = Object.values(load("../context/dist/core.js"));
			const loggers = Object.values(load("../context/dist/logger.js"));
			const context = core.find(f => typeof f === "function" && f.length === 0)().withName("loadRules");
			const logger = loggers.find(f => typeof f === "function" && f.length === 1 && typeof f("probe")?.info === "function")("cursor-rules");
			function emit() {
				logger.info(context, "CursorPluginsAgentSkillsService load completed");
				logger.info(context, "AgentSkillsCursorRulesService load completed");
			}
			emit();
			suppressCursorSdkOutput(() => console.warn("creation only"));
			console.warn("visible warning");
			__testUtils.resetProcessOutputFilter();
			console.log("restored");
			emit();
		`,
			],
			{ encoding: "utf8", timeout: 25_000 },
		);
		if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
			skip("Bun is not on PATH");
		}
		expect(result.error).toBeUndefined();
		expect(result.status, result.stderr).toBe(0);
		expect(result.stderr).toBe("visible warning\n");
		expect(result.stdout.trimEnd().split("\n")).toEqual([
			"restored",
			expect.stringContaining("CursorPluginsAgentSkillsService load completed"),
			expect.stringContaining("AgentSkillsCursorRulesService load completed"),
		]);
	}, 30_000);

	it("shares one sink and async ownership across reevaluation, temporary leases and reload gaps", async () => {
		const bindSdk = await prepareInstalledBootstrapEmitters();
		const output = collectOutput();
		const original = { stdout: ownWriteMethod(process.stdout), stderr: ownWriteMethod(process.stderr) };
		const listeners = { beforeExit: process.listenerCount("beforeExit"), exit: process.listenerCount("exit") };
		let releaseTurn: (() => void) | undefined;
		try {
			const sdk = await bindSdk(false);
			installCursorSdkProcessOutputFilter(); // extension initialization, before any turn
			const filtered = ownWriteMethod(process.stdout);
			installCursorSdkProcessOutputFilter(); // another extension/session
			expect(ownWriteMethod(process.stdout)).toBe(filtered);
			expect(process.listenerCount("beforeExit")).toBe(listeners.beforeExit + 1);
			expect(process.listenerCount("exit")).toBe(listeners.exit + 1);
			// A distinct native module evaluation must reuse the full process state,
			// including ALS scopes, not just a flag pointing at old stream wrappers.
			const fresh = await vi.importActual<typeof OutputFilterModule>(
				new URL("../shared/cursor-sdk-output-filter.mjs?lifetime-contract", import.meta.url).href,
			);
			expect(fresh.installCursorSdkProcessOutputFilter).not.toBe(installCursorSdkProcessOutputFilter);
			fresh.installCursorSdkProcessOutputFilter();
			expect(ownWriteMethod(process.stdout)).toBe(filtered);
			expect(process.listenerCount("beforeExit")).toBe(listeners.beforeExit + 1);
			releaseTurn = fresh.installCursorSdkOutputFilter();
			const firstCompletion = sdk.completions[0];
			const secondCompletion = sdk.completions[1];
			if (firstCompletion === undefined || secondCompletion === undefined) {
				throw new Error("Expected two installed SDK bootstrap completions");
			}
			sdk.completion(firstCompletion);
			releaseTurn();
			// No active provider/session lease: this is the asynchronous interval
			// between old shutdown and replacement initialization, or failed reload.
			await new Promise<void>((resolve) => {
				setImmediate(() => {
					sdk.completion(secondCompletion);
					resolve();
				});
			});
			expect(output.stdout).toEqual([]);
			const notices: string[] = [];
			await fresh.withCursorSdkOutputNoticeHandler(
				(kind) => {
					notices.push(kind);
				},
				async () => {
					await Promise.resolve();
					process.stderr.write(sdk.parserWarning + "\n");
				},
			);
			expect(notices).toEqual(["parserUnavailable"]);
			expect(output.stderr).toEqual([]);
			fresh.suppressCursorSdkOutput(() => {
				expect(isCursorSdkOutputSuppressed()).toBe(true);
				process.stdout.write("creation-only mute\n");
			});
			expect(output.stdout).toEqual([]);
			const detached = Promise.withResolvers<undefined>();
			const detachedSuppression: boolean[] = [];
			await fresh.suppressCursorSdkOutput(async () => {
				setImmediate(() => {
					detachedSuppression.push(isCursorSdkOutputSuppressed());
					process.stdout.write("VISIBLE detached warning after creation\n");
					detached.resolve(undefined);
				});
				process.stdout.write("still inside creation\n");
				await Promise.resolve();
			});
			await detached.promise;
			expect(detachedSuppression).toEqual([false]);
			expect(Buffer.concat(output.stdout).toString()).toBe("VISIBLE detached warning after creation\n");
			output.stdout.length = 0;
			process.stderr.write("[hooks] Refusing to load user config via symlink path: /unsafe\n");
			process.stderr.write(sdk.parserWarning + "\n"); // no owner: warning stays raw
			expect(Buffer.concat(output.stderr).toString()).toBe(
				`[hooks] Refusing to load user config via symlink path: /unsafe\n${sdk.parserWarning}\n`,
			);
			releaseTurn = installCursorSdkOutputFilter();
			process.stdout.write("18:05:");
			fresh.__testUtils.resetProcessOutputFilter();
			expect(ownWriteMethod(process.stdout)).toBe(filtered); // temporary owner still active
			releaseTurn();
			expect(ownWriteMethod(process.stdout)).toBe(original.stdout);
			expect(ownWriteMethod(process.stderr)).toBe(original.stderr);
			expect(Buffer.concat(output.stdout).toString()).toBe("18:05:");
			expect(process.listenerCount("beforeExit")).toBe(listeners.beforeExit);
			expect(process.listenerCount("exit")).toBe(listeners.exit);
			if (typeof filtered !== "function") {
				throw new Error("Expected filtered stdout.write function");
			}
			Reflect.apply(filtered, process.stdout, ["VISIBLE retained delegate\n"]);
			expect(Buffer.concat(output.stdout).toString()).toBe("18:05:VISIBLE retained delegate\n");
		} finally {
			releaseTurn?.();
			__testUtils.resetProcessOutputFilter();
			output.restore();
		}
	}, 30_000);

	it.each([
		{ explicit: false, temporary: false },
		{ explicit: true, temporary: false },
		{ explicit: false, temporary: true },
		{ explicit: true, temporary: true },
	])("flushes exit tails with explicit=$explicit temporary=$temporary", ({ explicit, temporary }) => {
		const moduleUrl = new URL("../shared/cursor-sdk-output-filter.mjs", import.meta.url).href;
		const result = spawnSync(
			process.execPath,
			[
				"--input-type=module",
				"--eval",
				`
			import { installCursorSdkProcessOutputFilter, installCursorSdkOutputFilter } from ${JSON.stringify(moduleUrl)};
			installCursorSdkProcessOutputFilter();
			${temporary ? "installCursorSdkOutputFilter();" : ""}
			process.stdout.write("18:05:");
			${explicit ? "process.exit(0);" : ""}
		`,
			],
			{ encoding: "utf8", timeout: 10_000 },
		);
		expect(result.error).toBeUndefined();
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).toBe("18:05:");
	});

	it("keeps the lifetime sink when another beforeExit listener schedules more work", () => {
		const moduleUrl = new URL("../shared/cursor-sdk-output-filter.mjs", import.meta.url).href;
		const result = spawnSync(
			process.execPath,
			[
				"--input-type=module",
				"--eval",
				`
			import { installCursorSdkProcessOutputFilter } from ${JSON.stringify(moduleUrl)};
			installCursorSdkProcessOutputFilter();
			process.stdout.write("18:05:");
			process.once("beforeExit", () => setImmediate(() => {
				process.stdout.write('12:34:56.789 INFO  LocalCursorRulesService load completed\\n');
				process.stdout.write('VISIBLE resumed work\\n');
			}));
		`,
			],
			{ encoding: "utf8", timeout: 10_000 },
		);
		expect(result.error).toBeUndefined();
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).toBe("18:05:VISIBLE resumed work\n");
	});
});
