import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "@typescript/typescript6";
import { describe, expect, it } from "vitest";
import { isCursorSdkConnectionStalledError, sanitizeCursorProviderError } from "../src/cursor-provider-errors.js";
import {
	installedCursorModuleDeclarations,
	installedCursorModules,
	requireFunction,
	requireRecord,
} from "./helpers/cursor-sdk-installed-modules.js";
import { readInstalledPackageVersion } from "./helpers/installed-package.js";

interface RetriableStalledBranch {
	transportErrorRetries: number | null;
	error: {
		name: string;
		kind: string;
		message: string;
		code: string;
		displayInfo: Record<string, unknown>;
	};
}

interface RetriableStalledFixture {
	provenance: { sdkPackage: string; sdkVersion: string; sourceFile: string; sourceSha256: string };
	branches: RetriableStalledBranch[];
}

function parseBranch(entry: unknown): RetriableStalledBranch {
	const rec = requireRecord(entry);
	const err = requireRecord(rec["error"]);
	const displayInfo = requireRecord(err["displayInfo"]);
	if (
		(rec["transportErrorRetries"] !== null && typeof rec["transportErrorRetries"] !== "number") ||
		typeof err["name"] !== "string" ||
		typeof err["kind"] !== "string" ||
		typeof err["message"] !== "string" ||
		typeof err["code"] !== "string"
	) {
		throw new Error("Invalid retriable-stalled branch fixture");
	}
	return {
		transportErrorRetries: rec["transportErrorRetries"],
		error: {
			name: err["name"],
			kind: err["kind"],
			message: err["message"],
			code: err["code"],
			displayInfo,
		},
	};
}

function parseRetriableStalledFixture(raw: unknown): RetriableStalledFixture {
	const rec = requireRecord(raw);
	const provenance = requireRecord(rec["provenance"]);
	if (
		typeof provenance["sdkPackage"] !== "string" ||
		typeof provenance["sdkVersion"] !== "string" ||
		typeof provenance["sourceFile"] !== "string" ||
		typeof provenance["sourceSha256"] !== "string" ||
		!Array.isArray(rec["branches"])
	) {
		throw new Error("Invalid retriable-stalled fixture");
	}
	return {
		provenance: {
			sdkPackage: provenance["sdkPackage"],
			sdkVersion: provenance["sdkVersion"],
			sourceFile: provenance["sourceFile"],
			sourceSha256: provenance["sourceSha256"],
		},
		branches: rec["branches"].map(parseBranch),
	};
}

const fixture = parseRetriableStalledFixture(
	JSON.parse(readFileSync(new URL("./fixtures/cursor-sdk-retriable-stalled-1.5.6.json", import.meta.url), "utf8")),
);

async function installedStallFactory() {
	const modules = await installedCursorModules();
	const source = modules.factorySource("./src/agent/local-executor.ts");
	// Retain the distinct synchronous stall-callback provenance guard, without
	// freezing minified names. This is a source contract, not a service recovery test.
	// The SDK passes the detector's abort reason through the callback into the cancel;
	// test/cursor-sdk-transport-contract.test.ts executes that path.
	expect(source).toContain("reportStall(");
	expect(source).toContain("this.onStall?.(function(");
	expect(source).toMatch(
		/onStall:([\w$]+)=>\{[\w$]+\("stall_detector",\{thresholdMs:[\w$]+,advisoryThresholdMs:[\w$]+\}\),[\w$]+\(\1\)\}/,
	);
	const capturedSource = readFileSync(new URL(`../${fixture.provenance.sourceFile}`, import.meta.url), "utf8");
	expect(capturedSource).toContain(source);
	expect(createHash("sha256").update(capturedSource).digest("hex")).toBe(fixture.provenance.sourceSha256);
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
	it("executes installed stall/retry branches and preserves cause, request, display and classifier provenance", async () => {
		expect(fixture.provenance.sdkPackage).toBe("@cursor/sdk");
		expect(fixture.provenance.sdkVersion).toBe(readInstalledPackageVersion("@cursor/sdk"));
		const makeError = await installedStallFactory();
		const cause = new Error("offline stall cause");
		for (const branch of fixture.branches) {
			const error = makeError({
				cause,
				requestId: "offline-request",
				connectCode: 1,
				...(branch.transportErrorRetries !== null && { transportErrorRetries: branch.transportErrorRetries }),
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
				displayInfo: record["displayInfo"],
			}).toEqual(branch.error);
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
