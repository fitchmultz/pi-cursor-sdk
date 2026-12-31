import ts from "@typescript/typescript6";
import { describe, expect, it } from "vitest";
import { isCursorSdkConnectionStalledError, sanitizeCursorProviderError } from "../src/cursor-provider-errors.js";
import {
	installedCursorModuleDeclarations,
	installedCursorModules,
	requireFunction,
	requireRecord,
} from "./helpers/cursor-sdk-installed-modules.js";

async function installedStallFactory() {
	const modules = await installedCursorModules();
	const source = modules.factorySource("./src/agent/local-executor.ts");
	const { declarations, execute } = installedCursorModuleDeclarations(source);
	const factories = [...declarations.values()].filter(
		(node) => ts.isFunctionDeclaration(node) && node.getText().includes('"Connection stalled repeatedly"'),
	);
	const factory = factories[0];
	if (factories.length !== 1 || !factory) {
		throw new Error("Installed stall factory changed");
	}
	return requireFunction(execute(factory));
}

describe("installed Cursor SDK RetriableError connection-stalled contract", () => {
	it("executes installed stall branches and keeps classifier and error sanitization aligned", async () => {
		const makeError = await installedStallFactory();
		const cause = new Error("offline stall cause");
		const branches = [
			{ transportErrorRetries: undefined, message: "Connection stalled" },
			{ transportErrorRetries: 0, message: "Connection stalled" },
			{ transportErrorRetries: 1, message: "Connection stalled repeatedly" },
		] as const;

		for (const branch of branches) {
			const error = makeError({
				cause,
				requestId: "offline-request",
				connectCode: 1,
				...(branch.transportErrorRetries !== undefined && { transportErrorRetries: branch.transportErrorRetries }),
			});
			if (!(error instanceof Error)) {
				throw new Error("Expected Error instance from installed stall factory");
			}
			const record = requireRecord(error);
			expect({
				name: error.name,
				kind: record["kind"],
				message: error.message,
				code: record["code"],
			}).toEqual({
				name: "RetriableError",
				kind: "RetriableError",
				message: branch.message,
				code: "connection_stalled",
			});
			expect(requireRecord(record["displayInfo"])["isRetryable"]).toBe(true);
			expect(error.cause).toBe(cause);
			expect(record["requestId"]).toBe("offline-request");
			expect(error.stack).toMatch(/@cursor[\\/]sdk[\\/]dist[\\/]esm[\\/]/);
			expect(isCursorSdkConnectionStalledError(error)).toBe(true);
			const sanitized = sanitizeCursorProviderError(error, "test-key");
			expect(sanitized.toLowerCase()).toContain("network error");
			expect(sanitized).not.toMatch(/stalled(?: repeatedly)?/i);
		}
	}, 30_000);
});
