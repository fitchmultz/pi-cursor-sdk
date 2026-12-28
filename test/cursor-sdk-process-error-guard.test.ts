import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { readInstalledPackageDistText } from "./helpers/installed-package.js";
import {
	makeCursorSdkStallCutConnectError,
	makeWindowsCursorSdkStallCutConnectError,
} from "./helpers/cursor-sdk-stall-error.js";
import {
	installCursorSdkProcessErrorGuard,
	installCursorSdkSessionProcessErrorGuard,
} from "../src/cursor-sdk-process-error-guard.js";

function getProcessEmitProperty(): unknown {
	return Object.getOwnPropertyDescriptor(process, "emit")?.value;
}

function emitProcessEvent(event: string | symbol, ...args: unknown[]): boolean {
	const emitFn = getProcessEmitProperty();
	if (typeof emitFn !== "function") {
		throw new Error("Expected process.emit function");
	}
	return Reflect.apply(emitFn, process, [event, ...args]) === true;
}

// Other synthetic .35 inputs use retained transport frames or installed write/stall
// locations; the shared stall wrapper uses the actual default-depth offline capture.
function makeCursorSdkAbortConnectError(): Error & { rawMessage: string; code: number; cause: DOMException } {
	const error = Object.assign(new Error("[canceled] This operation was aborted"), {
		name: "ConnectError",
		rawMessage: "This operation was aborted",
		code: 1,
		cause: new DOMException("This operation was aborted", "AbortError"),
	});
	error.stack =
		"ConnectError: [canceled] This operation was aborted\n" +
		"    at i (file:///repo/node_modules/@cursor/sdk/dist/esm/769.js:1:809)\n" +
		"    at AbortSignal.l (file:///repo/node_modules/@cursor/sdk/dist/esm/769.js:1:13744)\n" +
		"Caused by: AbortError";
	return error;
}

const bunAvailable = spawnSync("bun", ["--version"], { stdio: "ignore" }).status === 0;

const guardUrl = pathToFileURL(resolve("src/cursor-sdk-process-error-guard.ts")).href;
const nodeTypeScriptImportHook = `data:text/javascript,${encodeURIComponent(`
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier.endsWith(".js") && context.parentURL?.startsWith("file:")) {
			const sourceUrl = new URL(specifier.slice(0, -3) + ".ts", context.parentURL);
			if (existsSync(fileURLToPath(sourceUrl))) return nextResolve(sourceUrl.href, context);
		}
		return nextResolve(specifier, context);
	},
});
`)}`;

function runNodeProcessErrorProbe(body: string) {
	return spawnSync(
		process.execPath,
		[
			"--import",
			nodeTypeScriptImportHook,
			"--input-type=module",
			"--eval",
			`import { installCursorSdkProcessErrorGuard, installCursorSdkSessionProcessErrorGuard } from ${JSON.stringify(guardUrl)};\n${body}`,
		],
		{ encoding: "utf8", timeout: 10_000 },
	);
}

function runBunProcessErrorProbe(body: string) {
	return spawnSync(
		"bun",
		[
			"--eval",
			`import { installCursorSdkProcessErrorGuard, installCursorSdkSessionProcessErrorGuard } from ${JSON.stringify(guardUrl)};\n${body}`,
		],
		{ encoding: "utf8", timeout: 10_000 },
	);
}

function makeCursorSdkWriteIterableClosedError(): Error {
	const error = new Error("WritableIterable is closed");
	error.name = "WriteIterableClosedError";
	error.stack =
		"WriteIterableClosedError: WritableIterable is closed\n" +
		"    at s.write (/repo/node_modules/@cursor/sdk/dist/esm/689.js:1:1086497)";
	return error;
}

function makeCursorSdkUnauthenticatedConnectError(): Error & { rawMessage: string; code: number } {
	const error = Object.assign(new Error("[unauthenticated] Error"), {
		name: "ConnectError",
		rawMessage: "Error",
		code: 16,
	});
	error.stack =
		"ConnectError: [unauthenticated] Error\n" +
		"    at file:///repo/node_modules/@connectrpc/connect/dist/esm/protocol-connect/error-json.js:53:19\n" +
		"    at file:///repo/node_modules/@cursor/sdk/dist/esm/769.js:1:19228";
	return error;
}

function makeCursorBackendUnauthenticatedConnectError(): Error & {
	rawMessage: string;
	code: number;
	details: Array<{ type: string }>;
} {
	const error = Object.assign(makeCursorSdkUnauthenticatedConnectError(), {
		details: [{ type: "aiserver.v1.ErrorDetails" }],
	});
	error.stack =
		"ConnectError: [unauthenticated] Error\n" +
		"    at file:///repo/node_modules/@connectrpc/connect/dist/esm/protocol-connect/error-json.js:53:19";
	return error;
}

function makeNonCursorUnauthenticatedConnectError(): Error & { rawMessage: string; code: number } {
	const error = makeCursorSdkUnauthenticatedConnectError();
	error.stack =
		"ConnectError: [unauthenticated] Error\n" +
		"    at file:///repo/node_modules/@connectrpc/connect/dist/esm/protocol-connect/error-json.js:53:19";
	return error;
}

function makeCursorSdkNetworkConnectError(): Error & {
	rawMessage: string;
	code: number;
	cause: NodeJS.ErrnoException;
} {
	const error = Object.assign(new Error("[aborted] read ECONNRESET"), {
		name: "ConnectError",
		rawMessage: "read ECONNRESET",
		code: 10,
		cause: Object.assign(new Error("read ECONNRESET"), {
			code: "ECONNRESET",
			syscall: "read",
		}),
	});
	error.stack =
		"ConnectError: [aborted] read ECONNRESET\n" +
		"    at file:///repo/node_modules/@cursor/sdk/dist/esm/769.js:1:19228\n" +
		"    at Object.unary (file:///repo/node_modules/@cursor/sdk/dist/esm/769.js:1:21058)";
	return error;
}

function makeCursorSdkHttp2EnhanceYourCalmConnectError(): Error & {
	rawMessage: string;
	code: number;
	cause: Error & { rawMessage: string; code: string };
} {
	const error = Object.assign(new Error("[internal] Stream closed with error code NGHTTP2_ENHANCE_YOUR_CALM"), {
		name: "ConnectError",
		rawMessage: "Stream closed with error code NGHTTP2_ENHANCE_YOUR_CALM",
		code: 2,
		cause: Object.assign(new Error("stream closed with error code NGHTTP2_ENHANCE_YOUR_CALM"), {
			rawMessage: "stream closed with error code NGHTTP2_ENHANCE_YOUR_CALM",
			code: "ERR_HTTP2_STREAM_ERROR",
		}),
	});
	error.stack =
		"ConnectError: [internal] Stream closed with error code NGHTTP2_ENHANCE_YOUR_CALM\n" +
		"    at file:///repo/node_modules/@connectrpc/connect/dist/esm/connect-error.js:71:20\n" +
		"    at file:///repo/node_modules/@cursor/sdk/dist/esm/769.js:1:19228";
	return error;
}

function makeCursorBackendNetworkConnectError(): Error & {
	rawMessage: string;
	code: number;
	cause: NodeJS.ErrnoException;
	details: Array<{ type: string }>;
} {
	const error = Object.assign(makeCursorSdkNetworkConnectError(), {
		details: [{ type: "aiserver.v1.ErrorDetails" }],
	});
	error.stack =
		"ConnectError: [aborted] read ECONNRESET\n" +
		"    at file:///repo/node_modules/@connectrpc/connect-node/dist/esm/node-universal-client.js:293:63";
	return error;
}

function makeCursorBackendUnavailableConnectError(): Error & {
	rawMessage: string;
	code: number;
	details: Array<{ type: string }>;
} {
	const error = Object.assign(new Error("[unavailable] Error"), {
		name: "ConnectError",
		rawMessage: "Error",
		code: 14,
		details: [{ type: "aiserver.v1.ErrorDetails" }],
	});
	error.stack =
		"ConnectError: [unavailable] Error\n" +
		"    at file:///repo/node_modules/@connectrpc/connect/dist/esm/protocol-connect/error-json.js:53:19";
	return error;
}

function makeProvenanceFreeNetworkConnectError(): Error & {
	rawMessage: string;
	code: number;
	cause: NodeJS.ErrnoException;
} {
	const error = makeCursorSdkNetworkConnectError();
	error.stack =
		"ConnectError: [aborted] read ECONNRESET\n" +
		"    at file:///repo/node_modules/some-other-connect-client/index.js:10:1";
	return error;
}

describe("Cursor SDK process error guard", () => {
	it("does not suppress a network failure from a similarly named Windows package", () => {
		const error = makeCursorSdkNetworkConnectError();
		error.stack = String.raw`ConnectError: [unavailable] at C:\deps\node_modules\@cursor\sdk-utils\dist\code.js:15:1`;
		const guard = installCursorSdkProcessErrorGuard();
		const listener = vi.fn<(...args: unknown[]) => void>();
		process.once("uncaughtException", listener);
		try {
			emitProcessEvent("uncaughtException", error, "uncaughtException");
			expect(listener).toHaveBeenCalledWith(error, "uncaughtException");
		} finally {
			process.off("uncaughtException", listener);
			guard.dispose();
		}
	});

	it("restores process hooks across repeated session guard cycles", () => {
		const originalEmit = getProcessEmitProperty();
		const originalUnhandledRejectionListeners = process.rawListeners("unhandledRejection");
		const hadCaptureCallback = process.hasUncaughtExceptionCaptureCallback();
		for (let cycle = 0; cycle < 3; cycle += 1) {
			const guard = installCursorSdkSessionProcessErrorGuard();
			expect(getProcessEmitProperty()).not.toBe(originalEmit);
			guard.dispose();
			expect(getProcessEmitProperty()).toBe(originalEmit);
			expect(process.rawListeners("unhandledRejection")).toEqual(originalUnhandledRejectionListeners);
			expect(process.hasUncaughtExceptionCaptureCallback()).toBe(hadCaptureCallback);
		}
	});

	it("preserves a pre-existing uncaught-exception capture callback", () => {
		expect(process.hasUncaughtExceptionCaptureCallback()).toBe(false);
		process.setUncaughtExceptionCaptureCallback(() => {});
		try {
			const guard = installCursorSdkSessionProcessErrorGuard();
			guard.dispose();
			expect(process.hasUncaughtExceptionCaptureCallback()).toBe(true);
		} finally {
			process.setUncaughtExceptionCaptureCallback(null);
		}
	});

	it("lets a later component own and clear the uncaught-exception capture callback", () => {
		expect(process.hasUncaughtExceptionCaptureCallback()).toBe(false);
		const guard = installCursorSdkSessionProcessErrorGuard();
		try {
			process.setUncaughtExceptionCaptureCallback(() => {});
			expect(process.hasUncaughtExceptionCaptureCallback()).toBe(true);
			process.setUncaughtExceptionCaptureCallback(null);
			expect(process.hasUncaughtExceptionCaptureCallback()).toBe(false);
		} finally {
			if (process.hasUncaughtExceptionCaptureCallback()) {
				process.setUncaughtExceptionCaptureCallback(null);
			}
			guard.dispose();
		}
	});

	it("preserves later process.emit wrappers until their owner releases them", () => {
		const originalEmitDescriptor = Object.getOwnPropertyDescriptor(process, "emit");
		const originalEmit: unknown = originalEmitDescriptor?.value;
		const sessionGuard = installCursorSdkSessionProcessErrorGuard();
		const turnGuard = installCursorSdkProcessErrorGuard();
		const cursorEmit = getProcessEmitProperty();
		if (typeof cursorEmit !== "function") {
			throw new Error("Expected wrapped process.emit function");
		}
		let laterPatchCalls = 0;
		const laterPatch = function (this: NodeJS.Process, event: string | symbol, ...args: unknown[]): boolean {
			laterPatchCalls += 1;
			return Reflect.apply(cursorEmit, this, [event, ...args]) === true;
		};
		let nextSessionGuard: ReturnType<typeof installCursorSdkSessionProcessErrorGuard> | undefined;
		try {
			Object.defineProperty(process, "emit", { value: laterPatch, configurable: true, writable: true });
			turnGuard.dispose();
			sessionGuard.dispose();
			expect(getProcessEmitProperty()).toBe(laterPatch);

			const callsBeforeEvent = laterPatchCalls;
			emitProcessEvent("cursor-sdk-emit-interoperability");
			expect(laterPatchCalls).toBe(callsBeforeEvent + 1);

			Object.defineProperty(process, "emit", { value: cursorEmit, configurable: true, writable: true });
			nextSessionGuard = installCursorSdkSessionProcessErrorGuard();
			nextSessionGuard.dispose();
			expect(getProcessEmitProperty()).toBe(originalEmit);
		} finally {
			nextSessionGuard?.dispose();
			turnGuard.dispose();
			sessionGuard.dispose();
			if (getProcessEmitProperty() !== originalEmit) {
				Object.defineProperty(process, "emit", { value: cursorEmit, configurable: true, writable: true });
				const cleanupGuard = installCursorSdkSessionProcessErrorGuard();
				cleanupGuard.dispose();
			}
			if (originalEmitDescriptor) {
				Object.defineProperty(process, "emit", originalEmitDescriptor);
			}
		}
	});

	it("tracks the installed Cursor SDK closed-writable error contract", () => {
		const sdkDist = readInstalledPackageDistText("@cursor/sdk");
		expect(sdkDist).toContain('this.name="WriteIterableClosedError"');
		expect(sdkDist).toContain('"WritableIterable is closed"');
		expect(sdkDist).toContain("SimpleControlledExecManager");
	});

	it("contains delayed exact SDK failures after the provider-turn guard is disposed in real Node", () => {
		const result = runNodeProcessErrorProbe(`
const forwarded = () => { throw new Error("SDK_FAILURE_FORWARDED_TO_PROCESS_LISTENER"); };
process.on("unhandledRejection", forwarded);
process.on("uncaughtException", forwarded);
const sessionGuard = installCursorSdkSessionProcessErrorGuard();
const turnGuard = installCursorSdkProcessErrorGuard();
turnGuard.dispose();
function exactError() {
	const error = new Error("WritableIterable is closed");
	error.name = "WriteIterableClosedError";
	error.stack = "WriteIterableClosedError: WritableIterable is closed\\n    at s.write (/repo/node_modules/@cursor/sdk/dist/esm/689.js:1:1086497)";
	return error;
}
setImmediate(() => Promise.reject(exactError()));
setImmediate(() => { throw exactError(); });
setImmediate(() => {
	console.log("survived delayed SDK failures");
	sessionGuard.dispose();
});
`);
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).toContain("survived delayed SDK failures");
	});

	it.each([
		[
			"closed-writable lookalike without Cursor SDK provenance",
			`const error = new Error("WritableIterable is closed");
error.name = "WriteIterableClosedError";
error.stack = "WriteIterableClosedError: WritableIterable is closed\\n    at write (/repo/src/stream.js:1:1)";
Promise.reject(error);`,
			"WritableIterable is closed",
		],
		["unrelated rejection", `Promise.reject(new Error("unrelated delayed failure"));`, "unrelated delayed failure"],
	])("keeps delayed %s fatal in real Node", (_name, rejection, expectedError) => {
		const result = runNodeProcessErrorProbe(`
const sessionGuard = installCursorSdkSessionProcessErrorGuard();
const turnGuard = installCursorSdkProcessErrorGuard();
turnGuard.dispose();
setImmediate(() => { ${rejection} });
setImmediate(() => {
	console.log("SURVIVED_UNEXPECTEDLY");
	sessionGuard.dispose();
});
`);
		expect(result.status).not.toBe(0);
		expect(result.stderr).toContain(expectedError);
		expect(result.stdout).not.toContain("SURVIVED_UNEXPECTEDLY");
	});

	it.skipIf(!bunAvailable)("suppresses a synthetic closed-writable rejection under Bun", () => {
		const result = runBunProcessErrorProbe(`
installCursorSdkSessionProcessErrorGuard();
const error = new Error("WritableIterable is closed");
error.name = "WriteIterableClosedError";
error.stack = "WriteIterableClosedError: WritableIterable is closed\\n    at s.write (/repo/node_modules/@cursor/sdk/dist/esm/689.js:1:1086497)";
Promise.reject(error);
setTimeout(() => console.log("survived"), 20);
`);
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).toContain("survived");
	});

	it.skipIf(!bunAvailable)("keeps unrelated Bun rejections fatal after a prior listener is removed", () => {
		const result = runBunProcessErrorProbe(`
const priorListener = () => {};
process.on("unhandledRejection", priorListener);
installCursorSdkProcessErrorGuard();
process.off("unhandledRejection", priorListener);
Promise.reject(new Error("unrelated listener-removal failure"));
setTimeout(() => console.log("SURVIVED_UNEXPECTEDLY"), 20);
`);
		expect(result.status).not.toBe(0);
		expect(result.stderr).toContain("unrelated listener-removal failure");
		expect(result.stdout).not.toContain("SURVIVED_UNEXPECTEDLY");
	});

	it.skipIf(!bunAvailable)("preserves a pre-existing Bun once rejection listener", () => {
		const result = runBunProcessErrorProbe(`
process.once("unhandledRejection", (error) => console.log("handled: " + error.message));
installCursorSdkProcessErrorGuard();
Promise.reject(new Error("owned by prior once listener"));
setTimeout(() => console.log("survived"), 20);
`);
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).toContain("handled: owned by prior once listener");
		expect(result.stdout).toContain("survived");
	});

	it("does not suppress a closed-writable lookalike without a Cursor SDK stack", () => {
		const suppression = installCursorSdkSessionProcessErrorGuard();
		const error = makeCursorSdkWriteIterableClosedError();
		error.stack = "WriteIterableClosedError: WritableIterable is closed\n    at write (/repo/src/stream.ts:1:1)";
		let listenerCalled = false;
		const listener = () => {
			listenerCalled = true;
		};
		process.once("uncaughtException", listener);
		try {
			const emitted = emitProcessEvent("uncaughtException", error, "uncaughtException");
			expect(emitted).toBe(true);
			expect(listenerCalled).toBe(true);
		} finally {
			process.removeListener("uncaughtException", listener);
			suppression.dispose();
		}
	});

	it("suppresses matching uncaught exceptions only after abort suppression is enabled", () => {
		const suppression = installCursorSdkProcessErrorGuard();
		let listenerCalled = false;
		const listener = () => {
			listenerCalled = true;
		};
		process.once("uncaughtException", listener);
		try {
			const unsuppressed = emitProcessEvent("uncaughtException", makeCursorSdkAbortConnectError(), "uncaughtException");
			expect(unsuppressed).toBe(true);
			expect(listenerCalled).toBe(true);
		} finally {
			process.removeListener("uncaughtException", listener);
		}

		listenerCalled = false;
		process.once("uncaughtException", listener);
		try {
			suppression.suppressAbortErrors();
			const emitted = emitProcessEvent("uncaughtException", makeCursorSdkAbortConnectError(), "uncaughtException");
			expect(emitted).toBe(true);
			expect(listenerCalled).toBe(false);
		} finally {
			process.removeListener("uncaughtException", listener);
			suppression.dispose();
		}
	});

	it.each([
		{
			label: "unauthenticated SDK stack",
			event: "uncaughtException",
			makeError: makeCursorSdkUnauthenticatedConnectError,
		},
		{
			label: "unauthenticated backend details",
			event: "uncaughtException",
			makeError: makeCursorBackendUnauthenticatedConnectError,
		},
		{ label: "network SDK stack", event: "uncaughtException", makeError: makeCursorSdkNetworkConnectError },
		{ label: "network backend details", event: "uncaughtException", makeError: makeCursorBackendNetworkConnectError },
		{
			label: "backend unavailable details",
			event: "uncaughtException",
			makeError: makeCursorBackendUnavailableConnectError,
		},
		{
			label: "HTTP/2 stream reset",
			event: "uncaughtException",
			makeError: makeCursorSdkHttp2EnhanceYourCalmConnectError,
		},
		{ label: "stall detector cut", event: "uncaughtException", makeError: makeCursorSdkStallCutConnectError },
		{
			label: "stall detector cut on Windows",
			event: "uncaughtException",
			makeError: makeWindowsCursorSdkStallCutConnectError,
		},
		{ label: "network SDK stack", event: "unhandledRejection", makeError: makeCursorSdkNetworkConnectError },
	] as const)("suppresses $label on $event while a provider turn is active", ({ event, makeError }) => {
		const suppression = installCursorSdkProcessErrorGuard();
		const listener = vi.fn<(...args: unknown[]) => void>();
		process.once(event, listener);
		try {
			const emitted = emitProcessEvent(
				event,
				makeError(),
				event === "unhandledRejection" ? Promise.resolve() : "uncaughtException",
			);
			expect(emitted).toBe(true);
			expect(listener).not.toHaveBeenCalled();
		} finally {
			process.removeListener(event, listener);
			suppression.dispose();
		}
	});

	it.each([
		["unauthenticated", makeNonCursorUnauthenticatedConnectError],
		["network", makeProvenanceFreeNetworkConnectError],
	] as const)("does not suppress non-Cursor %s ConnectErrors during an active provider turn", (_name, makeError) => {
		const suppression = installCursorSdkProcessErrorGuard();
		const listener = vi.fn<(...args: unknown[]) => void>();
		process.once("uncaughtException", listener);
		try {
			const emitted = emitProcessEvent("uncaughtException", makeError(), "uncaughtException");
			expect(emitted).toBe(true);
			expect(listener).toHaveBeenCalledOnce();
		} finally {
			process.removeListener("uncaughtException", listener);
			suppression.dispose();
		}
	});

	it.each([
		["Cursor SDK closed writable", makeCursorSdkWriteIterableClosedError],
		["Cursor SDK stack", makeCursorSdkNetworkConnectError],
		["Cursor SDK HTTP/2 stream reset", makeCursorSdkHttp2EnhanceYourCalmConnectError],
		["Cursor SDK stall detector cut", makeCursorSdkStallCutConnectError],
	])("does not suppress %s process errors after guard disposal", (_name, makeError) => {
		const suppression = installCursorSdkProcessErrorGuard();
		suppression.dispose();
		let listenerCalled = false;
		const listener = () => {
			listenerCalled = true;
		};
		process.once("uncaughtException", listener);
		try {
			const emitted = emitProcessEvent("uncaughtException", makeError(), "uncaughtException");
			expect(emitted).toBe(true);
			expect(listenerCalled).toBe(true);
		} finally {
			process.removeListener("uncaughtException", listener);
		}
	});
});
