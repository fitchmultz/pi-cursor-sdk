import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { readInstalledPackageDistText } from "./helpers/installed-package.js";
import { makeCursorSdkStallCutConnectError, makeCursorSdkStallCutReason } from "./helpers/cursor-sdk-stall-error.js";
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

function emitAndObserveListener(event: "uncaughtException" | "unhandledRejection", error: Error): boolean {
	let listenerCalled = false;
	const listener = () => {
		listenerCalled = true;
	};
	process.once(event, listener);
	try {
		const emitted = emitProcessEvent(
			event,
			error,
			event === "unhandledRejection" ? Promise.resolve() : "uncaughtException",
		);
		expect(emitted).toBe(true);
		return listenerCalled;
	} finally {
		process.removeListener(event, listener);
	}
}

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

function makeCursorSdkWriteIterableClosedError(
	stack = "WriteIterableClosedError: WritableIterable is closed\n    at s.write (/repo/node_modules/@cursor/sdk/dist/esm/689.js:1:1086497)",
): Error {
	const error = new Error("WritableIterable is closed");
	error.name = "WriteIterableClosedError";
	error.stack = stack;
	return error;
}

function makeCursorSdkRawAbortDomException(
	stack = "AbortError: This operation was aborted\n    at /repo/node_modules/@cursor/sdk/dist/esm/110.js:1:1",
): DOMException {
	const error = new DOMException("This operation was aborted", "AbortError");
	error.stack = stack;
	return error;
}

function makeCursorSdkRawAbortError(): Error {
	const error = new Error("This operation was aborted");
	error.name = "AbortError";
	error.stack =
		"AbortError: This operation was aborted\n" +
		"    at AbortSignal.l (file:///repo/node_modules/@cursor/sdk/dist/esm/769.js:1:13744)";
	return error;
}

function makeCursorSdkStalledRepeatedlyRetriableError(): Error {
	const error = new Error("Connection stalled repeatedly");
	error.name = "RetriableError";
	error.stack =
		"RetriableError: Connection stalled repeatedly\n    at /repo/node_modules/@cursor/sdk/dist/esm/110.js:1:1";
	return error;
}

function makeUnauthenticatedConnectError(
	stack: string,
	details?: Array<{ type: string }>,
): Error & { rawMessage: string; code: number; details?: Array<{ type: string }> } {
	const error = Object.assign(new Error("[unauthenticated] Error"), {
		name: "ConnectError",
		rawMessage: "Error",
		code: 16,
		...(details !== undefined ? { details } : {}),
	});
	error.stack = stack;
	return error;
}

function makeNetworkConnectError(stack: string): Error & {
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
	error.stack = stack;
	return error;
}

const SDK_STACK_UNAUTH =
	"ConnectError: [unauthenticated] Error\n" +
	"    at file:///repo/node_modules/@connectrpc/connect/dist/esm/protocol-connect/error-json.js:53:19\n" +
	"    at file:///repo/node_modules/@cursor/sdk/dist/esm/769.js:1:19228";
const NON_CURSOR_UNAUTH_STACK =
	"ConnectError: [unauthenticated] Error\n" +
	"    at file:///repo/node_modules/@connectrpc/connect/dist/esm/protocol-connect/error-json.js:53:19";
const SDK_STACK_NETWORK =
	"ConnectError: [aborted] read ECONNRESET\n" +
	"    at file:///repo/node_modules/@cursor/sdk/dist/esm/769.js:1:19228\n" +
	"    at Object.unary (file:///repo/node_modules/@cursor/sdk/dist/esm/769.js:1:21058)";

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

describe("Cursor SDK process error guard", () => {
	it("restores process hooks across repeated session guard cycles", () => {
		const originalEmit = getProcessEmitProperty();
		const originalUnhandledRejectionListeners = process.rawListeners("unhandledRejection");
		for (let cycle = 0; cycle < 3; cycle += 1) {
			const guard = installCursorSdkSessionProcessErrorGuard();
			expect(getProcessEmitProperty()).not.toBe(originalEmit);
			guard.dispose();
			expect(getProcessEmitProperty()).toBe(originalEmit);
			expect(process.rawListeners("unhandledRejection")).toEqual(originalUnhandledRejectionListeners);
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
		expect(sdkDist).toContain("WriteIterableClosedError");
		expect(sdkDist).toContain("WritableIterable is closed");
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

	it("suppresses ConnectError aborts only after suppressAbortErrors() is enabled", () => {
		const guard = installCursorSdkProcessErrorGuard();
		try {
			expect(emitAndObserveListener("uncaughtException", makeCursorSdkAbortConnectError())).toBe(true);
			guard.suppressAbortErrors();
			expect(emitAndObserveListener("uncaughtException", makeCursorSdkAbortConnectError())).toBe(false);
		} finally {
			guard.dispose();
		}
	});

	it.each([
		{
			label: "unauthenticated SDK stack",
			event: "uncaughtException",
			makeError: () => makeUnauthenticatedConnectError(SDK_STACK_UNAUTH),
		},
		{
			label: "unauthenticated backend details",
			event: "uncaughtException",
			makeError: () => makeUnauthenticatedConnectError(NON_CURSOR_UNAUTH_STACK, [{ type: "aiserver.v1.ErrorDetails" }]),
		},
		{
			label: "network SDK stack",
			event: "uncaughtException",
			makeError: () => makeNetworkConnectError(SDK_STACK_NETWORK),
		},
		{
			label: "network SDK stack",
			event: "unhandledRejection",
			makeError: () => makeNetworkConnectError(SDK_STACK_NETWORK),
		},
		{
			label: "stall detector ConnectError cut",
			event: "uncaughtException",
			makeError: makeCursorSdkStallCutConnectError,
		},
		{
			label: "raw AbortError DOMException on unhandledRejection",
			event: "unhandledRejection",
			makeError: () => makeCursorSdkRawAbortDomException(),
		},
		{
			label: "raw AbortError plain Error",
			event: "uncaughtException",
			makeError: makeCursorSdkRawAbortError,
		},
		{
			label: "raw stall-cut AbortError reason without suppressAbortErrors",
			event: "uncaughtException",
			makeError: () => makeCursorSdkStallCutReason(),
		},
		{
			label: "RetriableError Connection stalled repeatedly",
			event: "uncaughtException",
			makeError: makeCursorSdkStalledRepeatedlyRetriableError,
		},
	] as const)("suppresses $label on $event while a provider turn is active", ({ event, makeError }) => {
		const guard = installCursorSdkProcessErrorGuard();
		try {
			expect(emitAndObserveListener(event, makeError())).toBe(false);
		} finally {
			guard.dispose();
		}
	});

	it("suppresses raw Cursor SDK AbortError during a session guard but keeps RetriableError stalled fatal", () => {
		const guard = installCursorSdkSessionProcessErrorGuard();
		try {
			expect(emitAndObserveListener("uncaughtException", makeCursorSdkRawAbortDomException())).toBe(false);
			expect(emitAndObserveListener("uncaughtException", makeCursorSdkStalledRepeatedlyRetriableError())).toBe(true);
		} finally {
			guard.dispose();
		}
	});

	it.each([
		{
			label: "non-Cursor unauthenticated ConnectError",
			scope: "turn",
			makeError: () => makeUnauthenticatedConnectError(NON_CURSOR_UNAUTH_STACK),
		},
		{
			label: "provenance-free network ConnectError",
			scope: "turn",
			makeError: () =>
				makeNetworkConnectError(
					"ConnectError: [aborted] read ECONNRESET\n    at file:///repo/node_modules/some-other-connect-client/index.js:10:1",
				),
		},
		{
			label: "similarly named Windows package (@cursor\\sdk-utils)",
			scope: "turn",
			makeError: () =>
				makeNetworkConnectError(
					String.raw`ConnectError: [unavailable] at C:\deps\node_modules\@cursor\sdk-utils\dist\code.js:15:1`,
				),
		},
		{
			label: "raw AbortError without Cursor SDK provenance",
			scope: "turn",
			makeError: () =>
				makeCursorSdkRawAbortDomException(
					"AbortError: This operation was aborted\n    at abort (/repo/src/app.ts:1:1)",
				),
		},
		{
			label: "closed-writable lookalike without Cursor SDK stack",
			scope: "session",
			makeError: () =>
				makeCursorSdkWriteIterableClosedError(
					"WriteIterableClosedError: WritableIterable is closed\n    at write (/repo/src/stream.ts:1:1)",
				),
		},
		{
			label: "raw SDK AbortError with no active guard",
			scope: "none",
			makeError: () => makeCursorSdkRawAbortDomException(),
		},
	] as const)("does not suppress $label", ({ scope, makeError }) => {
		let guard:
			| ReturnType<typeof installCursorSdkProcessErrorGuard>
			| ReturnType<typeof installCursorSdkSessionProcessErrorGuard>
			| undefined;
		if (scope === "turn") {
			const turnGuard = installCursorSdkProcessErrorGuard();
			turnGuard.suppressAbortErrors();
			guard = turnGuard;
		} else if (scope === "session") {
			guard = installCursorSdkSessionProcessErrorGuard();
		}
		try {
			expect(emitAndObserveListener("uncaughtException", makeError())).toBe(true);
		} finally {
			guard?.dispose();
		}
	});

	it.each([
		["closed writable", () => makeCursorSdkWriteIterableClosedError()],
		["network ConnectError", () => makeNetworkConnectError(SDK_STACK_NETWORK)],
		["stall detector cut", makeCursorSdkStallCutConnectError],
	] as const)("does not suppress Cursor SDK %s after guard disposal", (_name, makeError) => {
		const guard = installCursorSdkProcessErrorGuard();
		guard.dispose();
		expect(emitAndObserveListener("uncaughtException", makeError())).toBe(true);
	});
});
