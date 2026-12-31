import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, toNamespacedPath } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { resolveCursorSdkPlatformPackageDirectory } from "../src/cursor-ripgrep-path.js";
import { resolveInstalledPackageRoot } from "./helpers/installed-package.js";

// Public Node APIs only: no SDK substitution, bundle IDs, or private factory execution.
const firstSendProbe = `
import { registerHooks, syncBuiltinESMExports } from "node:module";
import net from "node:net";
import tls from "node:tls";
import http from "node:http";
import https from "node:https";
import http2 from "node:http2";
import dns from "node:dns";
import dgram from "node:dgram";
import childProcess from "node:child_process";
import workers from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { relative, isAbsolute, sep } from "node:path";
const [sdkUrl, sdkRoot, denyLazyImport, sdkNativeVendorRoot] = process.argv.slice(1);
const evidence = { created: false, sent: false, disposed: false, blocked: [], denied: false, nativeAddons: [] };
const networkError = "SDK_CONTRACT_NETWORK_BLOCKED";
const block = (api) => (...args) => {
	evidence.blocked.push({ api, afterCreate: evidence.created, url: api === "fetch" ? String(args[0]) : undefined });
	throw new Error(networkError);
};
// Guard before SDK evaluation, including named builtin imports and socket fallbacks.
net.Socket.prototype.connect = block("socket");
net.connect = net.createConnection = block("net");
tls.connect = block("tls");
http.request = http.get = block("http");
https.request = https.get = block("https");
http2.connect = block("http2");
globalThis.fetch = block("fetch");
dgram.createSocket = block("dgram");
dgram.Socket.prototype.send = dgram.Socket.prototype.connect = block("dgram");
for (const target of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
	for (const name of Object.getOwnPropertyNames(target)) {
		if (name === "lookup" || name === "lookupService" || name.startsWith("resolve") || name === "reverse") {
			target[name] = block("dns");
		}
	}
}
// No subprocess, worker, or native-addon escape to an unguarded network stack.
const denyEscape = () => { throw new Error("SDK_CONTRACT_PROCESS_BLOCKED"); };
for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
	childProcess[name] = denyEscape;
}
workers.Worker = denyEscape;
// The SDK finds its platform package from its own module directory and loads the vendored
// tree-sitter parsers on first send. Only those files may load; any other addon is an escape.
const loadNativeAddon = process.dlopen;
process.dlopen = function (module, filename, ...rest) {
	const path = relative(sdkNativeVendorRoot, filename);
	if (!path || path === ".." || path.startsWith(".." + sep) || isAbsolute(path)) denyEscape();
	evidence.nativeAddons.push(path);
	return loadNativeAddon.call(this, module, filename, ...rest);
};
syncBuiltinESMExports();
let agent, run, hook;
const watchdog = setTimeout(() => process.exit(124), 20_000);
try {
	const { Agent, JsonlLocalAgentStore } = await import(sdkUrl);
	agent = await Agent.create({
		model: { id: "offline-contract" }, tools: [],
		local: { cwd: process.cwd(), settingSources: [], enableAgentRetries: false,
			store: new JsonlLocalAgentStore(process.cwd() + "/store") },
	});
	evidence.created = true;
	if (denyLazyImport === "true") {
		hook = registerHooks({ resolve(specifier, context, nextResolve) {
			const result = nextResolve(specifier, context);
			if (result.url.startsWith("file:")) {
				const path = relative(sdkRoot, fileURLToPath(result.url));
				if (path && path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path)) {
					evidence.denied = true;
					throw Object.assign(new Error("SDK_CONTRACT_LAZY_MODULE_MISSING"), { code: "ERR_MODULE_NOT_FOUND" });
				}
			}
			return result;
		} });
	}
	run = await agent.send("Credential-free first-send import contract");
	evidence.sent = true;
	evidence.outcome = await run.wait();
} catch (error) {
	evidence.failure = { name: error.name, message: error.message };
} finally {
	hook?.deregister();
	try {
		if (run?.status === "running") await run.cancel();
		if (agent) {
			await agent[Symbol.asyncDispose]();
			evidence.disposed = true;
		}
	} catch (error) {
		evidence.cleanupError = error.message;
		process.exitCode = 1;
	}
	clearTimeout(watchdog);
	console.log("SDK_FIRST_SEND_CONTRACT=" + JSON.stringify(evidence));
}
`;

function readRecordField(value: unknown, key: string): unknown {
	if (typeof value !== "object" || value === null || !(key in value)) {
		return undefined;
	}
	return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function isErrorWithMessage(value: unknown, substring: string): boolean {
	const message = readRecordField(value, "message");
	return typeof message === "string" && message.includes(substring);
}

function readOutcomeErrorMessage(value: unknown): string | undefined {
	if (readRecordField(value, "status") !== "error") {
		return undefined;
	}
	const message = readRecordField(readRecordField(value, "error"), "message");
	return typeof message === "string" ? message : undefined;
}

describe("Cursor SDK lazy runtime contracts", () => {
	it.each([false, true])(
		"exercises real installed SDK first-send linking offline (deny lazy module: %s)",
		(denyLazyImport) => {
			const tmpAgentDir = realpathSync(mkdtempSync(join(tmpdir(), "pi-cursor-sdk-first-send-")));
			onTestFinished(() => rmSync(tmpAgentDir, { recursive: true, force: true }));
			const sdkRoot = resolveInstalledPackageRoot("@cursor/sdk");
			const sdkPlatformPackage = resolveCursorSdkPlatformPackageDirectory();
			expect(sdkPlatformPackage).toBeDefined();
			if (sdkPlatformPackage === undefined) {
				throw new Error("Expected installed Cursor SDK platform package directory");
			}
			const sdkNativeVendorRoot = join(sdkPlatformPackage, "vendor");
			const env: NodeJS.ProcessEnv = {
				HOME: tmpAgentDir,
				XDG_CONFIG_HOME: tmpAgentDir,
				XDG_DATA_HOME: tmpAgentDir,
				XDG_CACHE_HOME: tmpAgentDir,
				TMPDIR: tmpAgentDir,
				TMP: tmpAgentDir,
				TEMP: tmpAgentDir,
				PATH: "",
			};
			const child = spawnSync(
				process.execPath,
				[
					"--input-type=module",
					"--eval",
					firstSendProbe,
					import.meta.resolve("@cursor/sdk"),
					sdkRoot,
					String(denyLazyImport),
					sdkNativeVendorRoot,
				],
				{
					cwd: tmpAgentDir,
					env,
					encoding: "utf8",
					timeout: 25_000,
					killSignal: "SIGKILL",
					maxBuffer: 256 * 1024,
				},
			);
			expect(child.error, child.stderr).toBeUndefined();
			expect(child.status, child.stderr).toBe(0);
			const receipt = child.stdout.split(/\r?\n/).find((line) => line.startsWith("SDK_FIRST_SEND_CONTRACT="));
			expect(receipt, child.stdout).toBeDefined();
			if (receipt === undefined) {
				throw new Error("Expected SDK_FIRST_SEND_CONTRACT receipt line");
			}
			const rawEvidence: unknown = JSON.parse(receipt.slice("SDK_FIRST_SEND_CONTRACT=".length));
			if (typeof rawEvidence !== "object" || rawEvidence === null) {
				throw new Error("Expected JSON object in SDK_FIRST_SEND_CONTRACT receipt");
			}
			const evidence: Record<string, unknown> = Object.fromEntries(Object.entries(rawEvidence));
			expect(evidence).toMatchObject({ created: true, disposed: true, denied: denyLazyImport });
			expect(evidence["cleanupError"]).toBeUndefined();
			expect(evidence["sent"]).toBe(!denyLazyImport);
			expect(evidence["nativeAddons"]).toEqual(
				denyLazyImport ? [] : ["tree-sitter/binding.node", "tree-sitter-bash/binding.node"],
			);
			expect(evidence["blocked"]).toEqual(
				denyLazyImport
					? []
					: [
							{
								api: "fetch",
								afterCreate: true,
								url: "https://api2.cursor.sh/auth/exchange_user_api_key",
							},
						],
			);
			const failureMatches = denyLazyImport
				? isErrorWithMessage(evidence["failure"], "SDK_CONTRACT_LAZY_MODULE_MISSING")
				: evidence["failure"] === undefined;
			expect(failureMatches, JSON.stringify(evidence["failure"])).toBe(true);
			const outcomeError = readOutcomeErrorMessage(evidence["outcome"]);
			const outcomeMatches = denyLazyImport || outcomeError?.includes("SDK_CONTRACT_NETWORK_BLOCKED") === true;
			expect(outcomeMatches, JSON.stringify(evidence["outcome"])).toBe(true);
		},
		30_000,
	);

	it("returns null for a missing agent checkpoint using installed SDK SQLite under an owned temporary root", async () => {
		const tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-checkpoint-contract-"));
		onTestFinished(() => rmSync(tmpAgentDir, { recursive: true, force: true }));
		const stateRoot = toNamespacedPath(join(tmpAgentDir, "state"));
		const { loadCursorSdk } = await import("../src/cursor-sdk-runtime.js");
		const { createAgentPlatform } = await loadCursorSdk();
		const { SqliteLocalAgentStore } = await import("@cursor/sdk/sqlite");
		const localStore = await SqliteLocalAgentStore.open({ workspaceRef: tmpAgentDir, stateRoot });

		try {
			const platform = await createAgentPlatform({
				workspaceRef: tmpAgentDir,
				scopedWorkspaceRef: tmpAgentDir,
				localStore,
			});
			const checkpoint = await platform.checkpointStore.loadLatest("pi-cursor-sdk-checkpoint-contract-test");
			expect(checkpoint).toBeNull();
			expect(statSync(join(stateRoot, "index.db")).isFile()).toBe(true);
		} finally {
			await localStore.dispose();
		}
	}, 20_000);
});
