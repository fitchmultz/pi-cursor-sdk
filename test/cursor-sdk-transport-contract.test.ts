import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
	createServer as createHttp2Server,
	type Http2ServerRequest,
	type Http2ServerResponse,
	type ServerHttp2Session,
} from "node:http2";
import { once } from "node:events";
import ts from "@typescript/typescript6";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import {
	installedCursorModuleDeclarations,
	installedCursorModules,
	requireFunction,
	requireRecord,
} from "./helpers/cursor-sdk-installed-modules.js";
import { classifyCursorConnectError, sanitizeCursorProviderError } from "../src/cursor-provider-errors.js";
import { installCursorSdkProcessErrorGuard } from "../src/cursor-sdk-process-error-guard.js";

afterEach(() => vi.unstubAllGlobals());

function isObjectConstructor(value: unknown): value is new () => object {
	if (typeof value !== "function") {
		return false;
	}
	const instance: unknown = Reflect.construct(value, []);
	return typeof instance === "object" && instance !== null;
}

function isUnaryMethodKind(value: unknown): value is { Unary: number } {
	return (
		value !== null &&
		value !== undefined &&
		typeof value === "object" &&
		"Unary" in value &&
		typeof value.Unary === "number"
	);
}

function installedEmptyMessage(modules: Awaited<ReturnType<typeof installedCursorModules>>): {
	Empty: new () => object;
	MethodKind: { Unary: number };
} {
	const [Empty] = Object.values(modules("/@bufbuild/protobuf/dist/esm/google/protobuf/empty_pb.js"));
	if (!isObjectConstructor(Empty)) {
		throw new Error("Expected Empty protobuf constructor");
	}
	const kinds = Object.values(modules("/@bufbuild/protobuf/dist/esm/service-type.js"));
	const MethodKind = kinds.find(isUnaryMethodKind);
	expect(MethodKind).toBeDefined();
	assert.isDefined(MethodKind);
	return { Empty, MethodKind };
}

function requireUnaryTransport(value: unknown): {
	unary: (...args: unknown[]) => Promise<{ message: unknown }>;
} {
	const record = requireRecord(value);
	const rawUnary = record["unary"];
	if (typeof rawUnary !== "function") {
		throw new Error("Expected transport.unary function");
	}
	return {
		unary: async (...args: unknown[]) => {
			const response = requireRecord(await Reflect.apply(rawUnary, record, args));
			return { message: response["message"] };
		},
	};
}

function getServerPort(server: ReturnType<typeof createServer> | ReturnType<typeof createHttp2Server>): number {
	const address = server.address();
	if (address === null || typeof address === "string") {
		throw new Error("Expected TCP server address");
	}
	return address.port;
}

async function closeServer(
	server: ReturnType<typeof createServer> | ReturnType<typeof createHttp2Server>,
): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		server.close((error) => {
			if (error) {
				reject(error);
			} else {
				resolve();
			}
		});
	});
}

type CancelableContext = {
	withCancel: (...args: unknown[]) => unknown;
};

function isCancelableContext(value: unknown): value is CancelableContext {
	return value !== null && typeof value === "object" && "withCancel" in value && typeof value.withCancel === "function";
}

function callWithCancel(rootContext: CancelableContext): [unknown, (reason: unknown) => void] {
	const result: unknown = rootContext.withCancel();
	if (!Array.isArray(result) || result.length < 2) {
		throw new Error("Expected withCancel() to return [context, cancel]");
	}
	const context: unknown = result[0];
	const cancel: unknown = result[1];
	if (
		typeof context !== "object" ||
		context === null ||
		!("signal" in context) ||
		!(context.signal instanceof AbortSignal)
	) {
		throw new Error("Expected withCancel() context to carry an AbortSignal");
	}
	if (typeof cancel !== "function") {
		throw new Error("Expected withCancel() cancel handle to be a function");
	}
	return [
		context,
		(reason: unknown) => {
			Reflect.apply(cancel, undefined, [reason]);
		},
	];
}

function createContractServer(httpVersion: "1.1" | "2"): {
	server: ReturnType<typeof createServer> | ReturnType<typeof createHttp2Server>;
	sessions: Set<ServerHttp2Session>;
} {
	const sessions = new Set<ServerHttp2Session>();
	const handleRequest = (
		request: { resume: () => void; url?: string | undefined },
		response: { writeHead: (statusCode: number, headers: Record<string, string>) => unknown; end: () => unknown },
	) => {
		request.resume();
		if (request.url?.endsWith("/Wait") === true) {
			return;
		} // Abort exercises the real vendored client.
		response.writeHead(200, { "content-type": "application/proto" });
		response.end();
	};
	if (httpVersion === "2") {
		const server = createHttp2Server();
		server.on("session", (session: ServerHttp2Session) => sessions.add(session));
		server.on("request", (request: Http2ServerRequest, response: Http2ServerResponse) => {
			handleRequest(request, response);
		});
		return { server, sessions };
	}
	const server = createServer((request: IncomingMessage, response: ServerResponse) => {
		handleRequest(request, response);
	});
	return { server, sessions };
}

describe("installed SDK vendored Node transport", () => {
	it.each(["1.1", "2"] as const)(
		"performs credential-free loopback HTTP/%s RPC and retains abort provenance",
		async (httpVersion) => {
			const modules = await installedCursorModules();
			const { Empty, MethodKind } = installedEmptyMessage(modules);
			const createSafeConnectTransport = requireFunction(
				modules("./src/agent/safe-connect-transport.ts")["createSafeConnectTransport"],
			);
			const delays: number[] = [];
			const timeout = globalThis.setTimeout;
			vi.stubGlobal(
				"setTimeout",
				<TArgs extends unknown[]>(
					callback: (...args: TArgs) => void,
					delay?: number,
					...args: TArgs
				): ReturnType<typeof setTimeout> => {
					if (typeof delay === "number") {
						delays.push(delay);
					}
					return timeout(callback, delay, ...args);
				},
			);
			const { server, sessions } = createContractServer(httpVersion);
			server.listen(0, "127.0.0.1");
			await once(server, "listening");
			try {
				const port = getServerPort(server);
				const transport = requireUnaryTransport(
					createSafeConnectTransport({ baseUrl: `http://127.0.0.1:${port}`, httpVersion }),
				);
				const service = { typeName: "offline.Contract" };
				const method = { name: "Probe", kind: MethodKind.Unary, I: Empty, O: Empty };
				const result = await transport.unary(service, method, undefined, 1000, {}, new Empty());
				expect(result.message).toBeInstanceOf(Empty);
				expect(
					httpVersion === "2" ? [29_000, 59_000].every((delay) => delays.includes(delay)) : true,
					`expected delays ${JSON.stringify(delays)} to contain 29000 and 59000`,
				).toBe(true);
				const controller = new AbortController();
				const pending = transport.unary(service, { ...method, name: "Wait" }, controller.signal, 1000, {}, new Empty());
				controller.abort();
				let error: unknown;
				try {
					await pending;
				} catch (caught) {
					error = caught;
				}
				assert(error instanceof Error);
				const errorRecord = requireRecord(error);
				expect(error.name).toBe("ConnectError");
				expect(errorRecord["code"]).toBe(1);
				expect(error.cause).toBe(controller.signal.reason);
				expect(error.stack).toContain("@cursor/sdk/dist");
				expect(classifyCursorConnectError(error)).toEqual({ kind: "abort", source: "cursor-sdk-stack" });
				const guard = installCursorSdkProcessErrorGuard();
				const listener = vi.fn<(caught: Error) => void>();
				process.on("uncaughtException", listener);
				try {
					process.emit("uncaughtException", error);
					expect(listener).toHaveBeenCalledOnce();
					listener.mockClear();
					guard.suppressAbortErrors();
					process.emit("uncaughtException", error);
					expect(listener).not.toHaveBeenCalled();
				} finally {
					process.off("uncaughtException", listener);
					guard.dispose();
				}
			} finally {
				for (const session of sessions) {
					session.destroy();
				}
				if ("closeAllConnections" in server) {
					server.closeAllConnections();
				}
				await closeServer(server);
			}
		},
	);

	it("classifies the installed stall detector's cut of a real request as a network failure", async () => {
		const modules = await installedCursorModules();
		const { Empty, MethodKind } = installedEmptyMessage(modules);
		const createSafeConnectTransport = requireFunction(
			modules("./src/agent/safe-connect-transport.ts")["createSafeConnectTransport"],
		);
		const rootContexts = Object.values(modules("../context/dist/core.js")).flatMap((value) => {
			if (typeof value !== "function" || value.length !== 0) {
				return [];
			}
			const candidate: unknown = Reflect.apply(value, undefined, []);
			return isCancelableContext(candidate) ? [candidate] : [];
		});
		expect(rootContexts).toHaveLength(1);
		const rootContext = rootContexts[0];
		assert.isDefined(rootContext);
		const { declarations } = installedCursorModuleDeclarations(modules.factorySource("./src/agent/local-executor.ts"));
		const detectors = [...declarations.values()].filter(
			(node) => ts.isClassDeclaration(node) && node.getText().includes("reportStall("),
		);
		expect(detectors).toHaveLength(1);
		const detectorDecl = detectors[0];
		assert.isDefined(detectorDecl);
		assert.isDefined(detectorDecl.name);
		const StallDetector = modules.observeFactoryBinding("./src/agent/local-executor.ts", detectorDecl.name.text);
		if (typeof StallDetector !== "function") {
			throw new Error("Expected StallDetector constructor");
		}
		const server = createServer((request) => {
			request.resume();
		}); // Never answers: the detector must cut it.
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		let rawDetector: unknown;
		let disposeDetector: unknown;
		try {
			const port = getServerPort(server);
			const transport = requireUnaryTransport(
				createSafeConnectTransport({ baseUrl: `http://127.0.0.1:${port}`, httpVersion: "1.1" }),
			);
			// The installed executor wires the detector the same way: its stall reason cancels the request context.
			const [context, cancel] = callWithCancel(rootContext);
			const signal =
				typeof context === "object" && context !== null && "signal" in context ? context.signal : undefined;
			assert(signal instanceof AbortSignal);
			const reasons: unknown[] = [];
			const pending = transport
				.unary(
					{ typeName: "offline.Contract" },
					{ name: "Wait", kind: MethodKind.Unary, I: Empty, O: Empty },
					signal,
					60_000,
					{},
					new Empty(),
				)
				.then(
					() => ({ ok: true as const, error: undefined }),
					(caught: unknown) => ({ ok: false as const, error: caught }),
				);
			rawDetector = Reflect.construct(StallDetector, [
				context,
				{
					thresholdMs: 25,
					onStall: (reason: unknown) => {
						reasons.push(reason);
						cancel(reason);
					},
				},
			]);
			if (typeof rawDetector !== "object" || rawDetector === null) {
				cancel(new Error("StallDetector construction failed"));
				await pending;
				throw new Error("Expected StallDetector instance object");
			}
			disposeDetector = Reflect.get(rawDetector, Symbol.dispose);
			if (typeof disposeDetector !== "function") {
				cancel(new Error("StallDetector missing Symbol.dispose"));
				await pending;
				throw new Error("Expected StallDetector[Symbol.dispose] function");
			}
			const { error } = await pending;
			expect(reasons).toHaveLength(1);
			const reason = reasons[0];
			assert(reason instanceof DOMException);
			expect(reason.name).toBe("AbortError");
			expect(reason.message).toBe("the stall detector cut the stream: no activity for 25 ms");
			expect(Object.getOwnPropertyDescriptor(reason, "cursorStallCut")).toMatchObject({
				value: true,
				enumerable: false,
			});
			expect(reason.stack).toContain("reportStall");
			assert(error instanceof Error);
			expect(error).toMatchObject({ name: "ConnectError", code: 1 });
			expect(error.message).toBe(`[canceled] ${reason.message}`);
			expect(error.cause).toBe(reason);
			expect(classifyCursorConnectError(error)).toEqual({ kind: "network", source: "cursor-sdk-stack" });
			const sanitized = sanitizeCursorProviderError(error, "test-key");
			expect(sanitized.toLowerCase()).toContain("network error");
			expect(sanitized).not.toContain("stall");
			const guard = installCursorSdkProcessErrorGuard();
			const listener = vi.fn<(caught: Error) => void>();
			process.on("uncaughtException", listener);
			try {
				process.emit("uncaughtException", error);
				process.emit("uncaughtException", reason);
				expect(listener).not.toHaveBeenCalled();
			} finally {
				process.off("uncaughtException", listener);
				guard.dispose();
			}
		} finally {
			if (typeof rawDetector === "object" && rawDetector !== null && typeof disposeDetector === "function") {
				Reflect.apply(disposeDetector, rawDetector, []);
			}
			server.closeAllConnections();
			await closeServer(server);
		}
	});
});
