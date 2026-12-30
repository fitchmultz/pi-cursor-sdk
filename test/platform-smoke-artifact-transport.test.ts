import { createHash, randomBytes } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

import { beforeAll, describe, expect, it, vi } from "vitest";
import { run } from "./helpers/smoke-command.js";
import { warmUpExtractor } from "./helpers/platform-extractor.js";

function requireDefined<T>(value: T | undefined, label: string): T {
	if (value === undefined) {
		throw new Error(`Expected ${label}`);
	}
	return value;
}

function firstBundleFile(bundle: { files: Array<{ path: string; size: number; contentBase64: string }> }) {
	return requireDefined(bundle.files[0], "at least one file in artifact bundle");
}

function readReasons(jsonText: string): string[] {
	const parsed: unknown = JSON.parse(jsonText);
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		!("reasons" in parsed) ||
		!Array.isArray(parsed.reasons) ||
		!parsed.reasons.every((item): item is string => typeof item === "string")
	) {
		throw new Error("Expected reasons string array in artifact report");
	}
	return parsed.reasons;
}

function encodeBinaryText(value: string, encoding: "utf16le" | "utf16be" | "utf32le" | "utf32be") {
	if (encoding.startsWith("utf16")) {
		const result = Buffer.from(value, "utf16le");
		if (encoding === "utf16be") {
			result.swap16();
		}
		return result;
	}
	const codePoints = Array.from(value, (character) => requireDefined(character.codePointAt(0), "code point"));
	const result = Buffer.alloc(codePoints.length * 4);
	for (const [index, codePoint] of codePoints.entries()) {
		if (encoding === "utf32le") {
			result.writeUInt32LE(codePoint, index * 4);
		} else {
			result.writeUInt32BE(codePoint, index * 4);
		}
	}
	return result;
}

describe("platform smoke artifact transport", () => {
	beforeAll(warmUpExtractor, 35_000);

	const duplicateSecret = "credential-free-review-secret-123456789";
	const duplicateCases = [
		{
			name: "auth field",
			text: `{"apiKey":"${duplicateSecret}","apiKey":"placeholder"}`,
			violation: "potential auth/token assignment",
		},
		{
			name: "escaped key and value",
			text: String.raw`{"api\u004bey":"credential-free-review-\u0073ecret-123456789","apiKey":"placeholder"}`,
			violation: "potential auth/token assignment",
		},
		{
			name: "overwritten container",
			text: `{"nested":[{"apiKey":"${duplicateSecret}"}],"nested":{}}`,
			violation: "potential auth/token assignment",
		},
		{ name: "numeric token", text: '{"token":123456789012,"token":1}', violation: "potential auth/token assignment" },
		{
			name: "numeric overflow",
			text: `{"token":${"7".repeat(400)},"token":1}`,
			violation: "potential auth/token assignment",
		},
		{
			name: "bearer in array",
			text: `[{"text":"Bearer ${duplicateSecret}","text":null}]`,
			violation: "potential bearer token",
		},
		{
			name: "credential URL",
			text: '{"url":"https://user:password@example.com/repo","url":"@scope/pkg"}',
			violation: "potential credential-bearing URL",
		},
		{
			name: "literal escaped value",
			text: String.raw`{"value":"credential-free-review-\u0073ecret-123456789","value":false}`,
			violation: "CURSOR_API_KEY literal found",
		},
		{
			name: "literal escaped key in overwritten object",
			text: String.raw`{"nested":{"credential-free-review-\u0073ecret-123456789":1},"nested":[]}`,
			violation: "CURSOR_API_KEY literal found",
		},
	].flatMap((fixture) =>
		[false, true]
			.filter((withEnv) => withEnv || fixture.violation !== "CURSOR_API_KEY literal found")
			.map((withEnv) => ({ name: fixture.name, text: fixture.text, violation: fixture.violation, withEnv })),
	);

	it.each(["metadata.json", "session.jsonl"])("never bundles overwritten secret members in %s", async (path) => {
		const { buildPlatformArtifactBundle, extractPlatformArtifactBundle, formatPlatformArtifactBundle } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		for (const fixture of duplicateCases) {
			vi.stubEnv("CURSOR_API_KEY", fixture.withEnv ? duplicateSecret : undefined);
			const root = mkdtempSync(join(tmpdir(), "platform-duplicate-source-"));
			const out = mkdtempSync(join(tmpdir(), "platform-duplicate-out-"));
			try {
				writeFileSync(join(root, path), fixture.text + "\n");
				const bundle = buildPlatformArtifactBundle(root, "evidence");
				expect
					.soft(
						bundle.files.map((file) => file.path),
						fixture.name,
					)
					.toEqual(["evidence/bundle-redaction-violations.json"]);
				const result = extractPlatformArtifactBundle(out, formatPlatformArtifactBundle(bundle));
				expect.soft(result.violations, fixture.name).toContainEqual({ file: path, violation: fixture.violation });
				expect.soft(existsSync(join(out, "evidence", path)), fixture.name).toBe(false);
			} finally {
				vi.unstubAllEnvs();
				rmSync(root, { recursive: true, force: true });
				rmSync(out, { recursive: true, force: true });
			}
		}
	});

	it.each(["metadata.json", "session.jsonl"])(
		"rejects overwritten secrets during validation and forged-envelope extraction of %s",
		async (path) => {
			const {
				extractPlatformArtifactBundle,
				formatPlatformArtifactBundle,
				PLATFORM_ARTIFACT_BUNDLE_START,
				PLATFORM_ARTIFACT_BUNDLE_END,
			} = await import("../scripts/platform-smoke/artifacts.mjs");
			for (const fixture of duplicateCases) {
				vi.stubEnv("CURSOR_API_KEY", fixture.withEnv ? duplicateSecret : undefined);
				const out = mkdtempSync(join(tmpdir(), "platform-duplicate-forged-"));
				try {
					const content = Buffer.from(fixture.text + "\n");
					const bundle = {
						files: [
							{ path: "evidence/first.txt", size: 4, contentBase64: Buffer.from("safe").toString("base64") },
							{ path: `evidence/${path}`, size: content.length, contentBase64: content.toString("base64") },
						],
					};
					// The formatter invokes bundle validation; bypass it to test the receiver independently.
					expect.soft(() => formatPlatformArtifactBundle(bundle), fixture.name).toThrow(Error);
					const compressed = gzipSync(Buffer.from(JSON.stringify(bundle)));
					const envelope = `${PLATFORM_ARTIFACT_BUNDLE_START}\n${JSON.stringify({
						encoding: "gzip-base64",
						size: compressed.length,
						sha256: createHash("sha256").update(compressed).digest("hex"),
						contentBase64: compressed.toString("base64"),
					})}\n${PLATFORM_ARTIFACT_BUNDLE_END}\n`;
					expect.soft(extractPlatformArtifactBundle(out, envelope).ok, fixture.name).toBe(false);
					expect.soft(readdirSync(out), fixture.name).toEqual([]);
				} finally {
					vi.unstubAllEnvs();
					rmSync(out, { recursive: true, force: true });
				}
			}
		},
	);

	it.each(["metadata.json", "session.jsonl"])("final-scans all overwritten members in retained %s", async (path) => {
		const { scanArtifacts } = await import("../scripts/platform-smoke/artifacts.mjs");
		const root = mkdtempSync(join(tmpdir(), "platform-duplicate-scan-"));
		try {
			for (const fixture of duplicateCases) {
				vi.stubEnv("CURSOR_API_KEY", fixture.withEnv ? duplicateSecret : undefined);
				writeFileSync(join(root, path), fixture.text + "\n");
				expect.soft(scanArtifacts(root), fixture.name).toContainEqual({ file: path, violation: fixture.violation });
			}
		} finally {
			vi.unstubAllEnvs();
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("retains benign duplicate members, scoped IDs and escaped docs byte-for-byte", async () => {
		const { buildPlatformArtifactBundle, extractPlatformArtifactBundle, formatPlatformArtifactBundle, scanArtifacts } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		const root = mkdtempSync(join(tmpdir(), "platform-benign-duplicate-"));
		const out = mkdtempSync(join(tmpdir(), "platform-benign-duplicate-out-"));
		// Container punctuation must end scalar auth context, not label array elements as tokens.
		const document = String.raw`{"apiKey":["ordinary-long-identifier"],"api\u004bey":{},"ownerToken":1,"ownerToken":2,"name":"@scope/first","name":"@scope/second","docs":"apiKey=\"placeholder\" CURSOR_API_KEY=\"your-key\"","nested":[{"id":"agent-first","id":"agent-second"}],"empty":null,"enabled":true,"count":-1.25e+2}`;
		const record = {
			ownerToken: 1,
			packageName: "@scope/package",
			text: 'CURSOR_API_KEY="your-key" apiKey="placeholder"',
			usage: { input: 3 },
			id: "agent-fixture",
		};
		const inputs = {
			"metadata.json": document + "\n",
			"session.jsonl": `${document}\r\n\r\n["@scope/pkg",null,false,42,{"apiKey":[],"id":"agent-fixture"}]\r\n`,
			"pretty.json": JSON.stringify(record, null, 2) + "\n",
			"ordinary.jsonl":
				[
					record,
					{ type: "compaction", summary: record.text },
					{ type: "message", message: { role: "assistant", content: [] } },
				]
					.map((value) => JSON.stringify(value))
					.join("\r\n") + "\r\n",
		};
		try {
			for (const [path, content] of Object.entries(inputs)) {
				writeFileSync(join(root, path), content);
			}
			expect(scanArtifacts(root)).toEqual([]);
			const bundle = buildPlatformArtifactBundle(root, "evidence");
			expect(bundle.files).toHaveLength(4);
			const result = extractPlatformArtifactBundle(out, formatPlatformArtifactBundle(bundle));
			expect(result.ok).toBe(true);
			for (const [path, content] of Object.entries(inputs)) {
				expect(readFileSync(join(out, "evidence", path))).toEqual(Buffer.from(content));
			}
			const parsedPretty: unknown = JSON.parse(readFileSync(join(out, "evidence/pretty.json"), "utf8"));
			expect(parsedPretty).toEqual(record);
			expect(result.violations).toEqual([]);
			expect(scanArtifacts(out)).toEqual([]);
		} finally {
			rmSync(root, { recursive: true, force: true });
			rmSync(out, { recursive: true, force: true });
		}
	});

	it("fails qualification on malformed structured artifacts without repairing or dropping rows", async () => {
		const { extractPlatformArtifactBundle, formatPlatformArtifactBundle, scanArtifacts } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		const { bundleExtractedCheck, finalizeSuiteArtifacts } =
			await import("../scripts/platform-smoke/target-runtime.mjs");
		const root = mkdtempSync(join(tmpdir(), "platform-malformed-"));
		const inputs = {
			"metadata.json": '{"ownerToken":[redacted]}',
			"session.jsonl": '{"type":"session"}\n{"broken":\n{"type":"message"}\n',
		};
		try {
			const files = Object.entries(inputs).map(([path, text]) => ({
				path,
				size: Buffer.byteLength(text),
				contentBase64: Buffer.from(text).toString("base64"),
			}));
			const result = extractPlatformArtifactBundle(root, formatPlatformArtifactBundle({ files }));
			expect(result.ok).toBe(false);
			expect(result.extraction).toBe("committed");
			expect(bundleExtractedCheck("bundle-extracted", result).error).toBe(
				"extraction committed (2 structured artifact violations)",
			);
			for (const [path, content] of Object.entries(inputs)) {
				expect(readFileSync(join(root, path), "utf8")).toBe(content);
			}
			expect(scanArtifacts(root)).toContainEqual({ file: "metadata.json", violation: "invalid JSON" });
			expect(scanArtifacts(root)).toContainEqual({ file: "session.jsonl", violation: "invalid JSONL at line 2" });
			const finalized = finalizeSuiteArtifacts(
				root,
				[bundleExtractedCheck("bundle-extracted", result)],
				{},
				Object.keys(inputs),
			);
			expect(finalized.assertions.ok).toBe(false);
			expect(finalized.assertions.checks).toContainEqual({
				id: "bundle-extracted",
				ok: false,
				error: "extraction committed (2 structured artifact violations)",
			});
			expect(finalized.assertions.checks).toContainEqual(
				expect.objectContaining({ id: "structured-artifacts-parseable", ok: false }),
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("scans decoded JSON scalars and auth fields without classifying ordinary identifiers as credentials", async () => {
		const { scanArtifactSecrets } = await import("../scripts/platform-smoke/artifact-secrets.mjs");
		const secret = "fixture-secret-123456789";
		vi.stubEnv("CURSOR_API_KEY", secret);
		try {
			for (const value of [
				{ apiKey: 'abcdefghijkl\\"mnopqrst' },
				{ accessToken: "abcdefghijklmnop" },
				{ cookie: "abcdefghijklmnop" },
				{ session: "abcdefghijklmnop" },
				{ token: 123456789012 },
				{ nested: [{ text: `Bearer ${secret}` }] },
				{ [secret]: "ordinary" },
				{ url: "https://user:password@example.com/repo" },
				{ url: "user:password@example.com:repo" },
			]) {
				expect(scanArtifactSecrets("metadata.json", Buffer.from(JSON.stringify(value))).length).toBeGreaterThan(0);
			}
			expect(scanArtifactSecrets("session.jsonl", '{"text":"fixture-\\u0073ecret-123456789"}\n')).toContain(
				"CURSOR_API_KEY literal found",
			);
			expect(
				scanArtifactSecrets(
					"metadata.json",
					'{"ownerToken":1,"name":"@scope/pkg","id":"agent-fixture","enabled":true,"empty":null}',
				),
			).toEqual([]);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("still redacts log secrets and rejects secret-bearing structured transport before writing", async () => {
		const {
			buildPlatformArtifactBundle,
			extractPlatformArtifactBundle,
			formatPlatformArtifactBundle,
			redactSecrets,
			scanForSecrets,
		} = await import("../scripts/platform-smoke/artifacts.mjs");
		const root = mkdtempSync(join(tmpdir(), "platform-structured-secret-"));
		const out = mkdtempSync(join(tmpdir(), "platform-structured-secret-out-"));
		try {
			const secret = "credential-free-token-123456789";
			const text = `Authorization: Bearer ${secret}`;
			expect(redactSecrets(text)).not.toContain(secret);
			expect(scanForSecrets(redactSecrets(text))).toEqual([]);
			for (const name of ["metadata.json", "session.jsonl"]) {
				writeFileSync(join(root, name), JSON.stringify({ apiKey: secret }) + "\n");
			}
			const bundle = buildPlatformArtifactBundle(root, "evidence");
			expect(bundle.files.map((file) => file.path)).toEqual(["evidence/bundle-redaction-violations.json"]);
			const result = extractPlatformArtifactBundle(out, formatPlatformArtifactBundle(bundle));
			expect(result.violations.length).toBeGreaterThan(0);
			expect(existsSync(join(out, "evidence/metadata.json"))).toBe(false);
			expect(existsSync(join(out, "evidence/session.jsonl"))).toBe(false);
		} finally {
			rmSync(root, { recursive: true, force: true });
			rmSync(out, { recursive: true, force: true });
		}
	});

	it("detects a Cursor key in binary artifacts and never transports or extracts the binary", async () => {
		const { buildPlatformArtifactBundle, extractPlatformArtifactBundle, formatPlatformArtifactBundle, scanArtifacts } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		const root = mkdtempSync(join(tmpdir(), "platform-binary-secret-"));
		const out = mkdtempSync(join(tmpdir(), "platform-binary-secret-out-"));
		const previousKey = process.env["CURSOR_API_KEY"];
		const key = "cursor-binary-secret-123456789";
		process.env["CURSOR_API_KEY"] = key;
		try {
			writeFileSync(
				join(root, "leak.bin"),
				Buffer.concat([Buffer.from([0, 255, 0]), Buffer.from(key), Buffer.from([0])]),
			);
			const findings = scanArtifacts(root);
			const bundle = buildPlatformArtifactBundle(root, "evidence");
			const extracted = extractPlatformArtifactBundle(out, formatPlatformArtifactBundle(bundle));

			expect(findings).toContainEqual({ file: "leak.bin", violation: "CURSOR_API_KEY literal found" });
			expect(bundle.files).toHaveLength(1);
			expect(firstBundleFile(bundle).path).toBe("evidence/bundle-redaction-violations.json");
			expect(extracted.ok).toBe(true);
			expect(extracted.violations).toContainEqual({ file: "leak.bin", violation: "CURSOR_API_KEY literal found" });
			expect(existsSync(join(out, "evidence", "leak.bin"))).toBe(false);
		} finally {
			if (previousKey === undefined) {
				delete process.env["CURSOR_API_KEY"];
			} else {
				process.env["CURSOR_API_KEY"] = previousKey;
			}
			rmSync(root, { recursive: true, force: true });
			rmSync(out, { recursive: true, force: true });
		}
	});

	it("detects exact and structured secrets in UTF-16 and UTF-32 binary artifacts", async () => {
		const { buildPlatformArtifactBundle, scanArtifacts, scanForSecrets } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		const root = mkdtempSync(join(tmpdir(), "platform-encoded-binary-secret-"));
		const previousKey = process.env["CURSOR_API_KEY"];
		const key = "cursor-encoded-secret-123456789";
		process.env["CURSOR_API_KEY"] = key;
		const encodings = ["utf16le", "utf16be", "utf32le", "utf32be"] as const;
		try {
			for (const encoding of encodings) {
				writeFileSync(join(root, `leak-${encoding}.bin`), encodeBinaryText(key, encoding));
				const embeddedBearer = Buffer.concat([
					Buffer.alloc(70_003, 65),
					encodeBinaryText("Authorization: Bearer abcdefghijklmnopqrstuvwxyz", encoding),
					Buffer.from([4, 5]),
				]);
				expect(scanForSecrets(embeddedBearer)).toContain("potential Authorization header");
			}
			const findings = scanArtifacts(root);
			for (const encoding of encodings) {
				expect(findings).toContainEqual({ file: `leak-${encoding}.bin`, violation: "CURSOR_API_KEY literal found" });
			}
			const bundle = buildPlatformArtifactBundle(root, "evidence");
			expect(bundle.files.map((file) => file.path)).toEqual(["evidence/bundle-redaction-violations.json"]);
		} finally {
			if (previousKey === undefined) {
				delete process.env["CURSOR_API_KEY"];
			} else {
				process.env["CURSOR_API_KEY"] = previousKey;
			}
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("flags generic auth assignments before redaction or transport", async () => {
		const { buildPlatformArtifactBundle, redactSecrets, scanArtifacts, scanForSecrets } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		const root = mkdtempSync(join(tmpdir(), "platform-auth-assignment-"));
		const secret = "abcdefghijklmnopqrstuvwxyz123456";
		const content = `api_key=${secret}`;
		try {
			writeFileSync(join(root, "evidence.txt"), content);
			expect(redactSecrets(content)).not.toContain(secret);
			expect(scanForSecrets(content)).toContain("potential auth/token assignment");
			for (const literal of [
				`apiKey="${"a".repeat(24)}"`,
				`apiKey='abc"abcdefghijklmnop'`,
				`apiKey="abc'abcdefghijklmnop"`,
				`api_key=\`${secret}\``,
				"api_key=`abcdefghijkl${value}`",
				`api_key='${secret}`,
				...["&", ")", "]", "#"].map((delimiter) => `api_key=${secret}${delimiter}`),
			]) {
				expect(scanForSecrets(literal), literal).toContain("potential auth/token assignment");
				expect(redactSecrets(literal), literal).not.toContain("abcdefghijklmnop");
			}
			for (const escapedLiteral of [
				String.raw`apiKey="AAAAAAAAAAAA\"BBBBBBBBBBBB"`,
				String.raw`apiKey='AAAAAAAAAAAA\'BBBBBBBBBBBB'`,
			]) {
				expect(scanForSecrets(escapedLiteral), escapedLiteral).toContain("potential auth/token assignment");
				const redacted = redactSecrets(escapedLiteral);
				expect(redacted).not.toMatch(/[AB]{12}/);
				expect(scanForSecrets(redacted)).toEqual([]);
			}
			for (const sourceExpression of [
				"apiKey = resolveCursorApiKey(await",
				"apiKey = params.apiKey",
				"Token = options.charsPerToken",
				"Authorization: `Bearer ${options.apiKey}`",
				"charsPerToken=123456789012",
				"myApiKey=123456789012",
				"notauthorization=123456789012",
			]) {
				expect(scanForSecrets(sourceExpression), sourceExpression).toEqual([]);
			}
			expect(scanForSecrets("apiKey=abcdefghijklmnopqrst ".repeat(20_000))).toEqual([]);
			expect(scanArtifacts(root)).toContainEqual({
				file: "evidence.txt",
				violation: "potential auth/token assignment",
			});
			const bundle = buildPlatformArtifactBundle(root, "evidence");
			expect(bundle.files.map((file) => file.path)).toEqual(["evidence/bundle-redaction-violations.json"]);
			expect(JSON.stringify(bundle)).not.toContain(secret);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("redacts secret-bearing paths and rejects secret bundle metadata", async () => {
		const { buildPlatformArtifactBundle, extractPlatformArtifactBundle, formatPlatformArtifactBundle, scanArtifacts } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		const previousKey = process.env["CURSOR_API_KEY"];
		const key = "cursor-path-secret-123456789";
		process.env["CURSOR_API_KEY"] = key;
		const root = mkdtempSync(join(tmpdir(), `platform-${key}-`));
		const out = mkdtempSync(join(tmpdir(), "platform-path-secret-out-"));
		try {
			writeFileSync(join(root, `${key}.txt`), "safe");
			const findings = scanArtifacts(root);
			const bundle = buildPlatformArtifactBundle(root, "evidence");
			const serialized = JSON.stringify(bundle);
			expect(findings).toContainEqual({ file: "[redacted].txt", violation: "CURSOR_API_KEY literal found" });
			expect(Object.hasOwn(bundle, "root")).toBe(false);
			expect(serialized).not.toContain(key);
			expect(extractPlatformArtifactBundle(out, formatPlatformArtifactBundle(bundle)).ok).toBe(true);
			expect(JSON.stringify(readdirSync(out, { recursive: true }))).not.toContain(key);

			const pathContent = Buffer.from("safe");
			expect(() =>
				formatPlatformArtifactBundle({
					files: [
						{
							path: `evidence/${key}.txt`,
							contentBase64: pathContent.toString("base64"),
							size: pathContent.length,
						},
					],
				}),
			).toThrow(Error);
			const secretContent = Buffer.from(key);
			expect(() =>
				formatPlatformArtifactBundle({
					files: [
						{
							path: "evidence/safe.txt",
							contentBase64: secretContent.toString("base64"),
							size: secretContent.length,
						},
					],
				}),
			).toThrow(Error);
			expect(() => formatPlatformArtifactBundle({ root: key, files: [] })).toThrow(Error);
			expect(() =>
				formatPlatformArtifactBundle({
					files: [
						{
							path: "evidence/safe.txt",
							contentBase64: pathContent.toString("base64"),
							size: pathContent.length,
							metadata: key,
						},
					],
				}),
			).toThrow(Error);
		} finally {
			if (previousKey === undefined) {
				delete process.env["CURSOR_API_KEY"];
			} else {
				process.env["CURSOR_API_KEY"] = previousKey;
			}
			rmSync(root, { recursive: true, force: true });
			rmSync(out, { recursive: true, force: true });
		}
	});

	it("scans then ignores benign binary files with unknown extensions", async () => {
		const { buildPlatformArtifactBundle, scanArtifacts } = await import("../scripts/platform-smoke/artifacts.mjs");
		const root = mkdtempSync(join(tmpdir(), "platform-benign-binary-"));
		try {
			writeFileSync(join(root, "rg.bin"), Buffer.from([0, 255, 0, 1, 2, 3]));
			expect(scanArtifacts(root)).toEqual([]);
			expect(buildPlatformArtifactBundle(root, "evidence").files).toEqual([]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("scans a secret-bearing .env but transports only violation evidence", async () => {
		const { buildPlatformArtifactBundle, extractPlatformArtifactBundle, formatPlatformArtifactBundle, scanArtifacts } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		const root = mkdtempSync(join(tmpdir(), "platform-env-secret-"));
		const out = mkdtempSync(join(tmpdir(), "platform-env-secret-out-"));
		const previousKey = process.env["CURSOR_API_KEY"];
		const key = "cursor-env-secret-123456789";
		process.env["CURSOR_API_KEY"] = key;
		try {
			writeFileSync(join(root, ".env.local"), `CURSOR_API_KEY=${key}\n`);
			const findings = scanArtifacts(root);
			const bundle = buildPlatformArtifactBundle(root, "evidence");
			const extracted = extractPlatformArtifactBundle(out, formatPlatformArtifactBundle(bundle));

			expect(findings).toContainEqual({ file: ".env.local", violation: "CURSOR_API_KEY literal found" });
			expect(bundle.files.map((file) => file.path)).toEqual(["evidence/bundle-redaction-violations.json"]);
			expect(extracted.violations).toContainEqual({ file: ".env.local", violation: "CURSOR_API_KEY literal found" });
			expect(existsSync(join(out, "evidence", ".env.local"))).toBe(false);
		} finally {
			if (previousKey === undefined) {
				delete process.env["CURSOR_API_KEY"];
			} else {
				process.env["CURSOR_API_KEY"] = previousKey;
			}
			rmSync(root, { recursive: true, force: true });
			rmSync(out, { recursive: true, force: true });
		}
	});

	it("does not apply broad credential URL heuristics to binary bytes", async () => {
		const { scanForSecrets } = await import("../scripts/platform-smoke/artifacts.mjs");
		const urlLike = "https://repo-user:repo-password@example.com/repo.git";
		const scpLike = "repo-user:repo-password@example.com:org/repo.git";

		for (const value of [urlLike, scpLike]) {
			expect(scanForSecrets(Buffer.concat([Buffer.from([0, 255]), Buffer.from(value), Buffer.from([0])]))).toEqual([]);
		}
		expect(scanForSecrets(urlLike)).toContain("potential credential-bearing URL");
		expect(scanForSecrets(scpLike)).toContain("potential credential-bearing SCP URL");
	});

	it("rejects binary content under an allowlisted text extension before transport or extraction", async () => {
		const {
			buildPlatformArtifactBundle,
			extractPlatformArtifactBundle,
			formatPlatformArtifactBundle,
			PLATFORM_ARTIFACT_BUNDLE_END,
			PLATFORM_ARTIFACT_BUNDLE_START,
		} = await import("../scripts/platform-smoke/artifacts.mjs");
		const root = mkdtempSync(join(tmpdir(), "platform-binary-text-extension-"));
		const out = mkdtempSync(join(tmpdir(), "platform-binary-text-extension-out-"));
		try {
			mkdirSync(join(root, "artifacts"));
			const content = Buffer.concat([
				Buffer.from([0, 255]),
				Buffer.from("https://repo-user:repo-password@example.com/repo.git"),
				Buffer.from([0]),
			]);
			writeFileSync(join(root, "artifacts", "terminal.ansi"), content);
			const bundle = buildPlatformArtifactBundle(root);
			const evidence = Buffer.from(firstBundleFile(bundle).contentBase64, "base64").toString("utf8");
			expect(bundle.files.map((file) => file.path)).toEqual(["artifacts/bundle-limit-exceeded.json"]);
			expect(readReasons(evidence)).toEqual(["binary-content"]);
			expect(JSON.stringify(bundle)).not.toContain("repo-password");

			const rawBundle = {
				files: [{ path: "artifacts/terminal.ansi", contentBase64: content.toString("base64"), size: content.length }],
			};
			expect(() => formatPlatformArtifactBundle(rawBundle)).toThrow(Error);
			const compressed = gzipSync(Buffer.from(JSON.stringify(rawBundle)));
			const stdout = `${PLATFORM_ARTIFACT_BUNDLE_START}\n${JSON.stringify({
				encoding: "gzip-base64",
				size: compressed.length,
				sha256: createHash("sha256").update(compressed).digest("hex"),
				contentBase64: compressed.toString("base64"),
			})}\n${PLATFORM_ARTIFACT_BUNDLE_END}\n`;
			expect(extractPlatformArtifactBundle(out, stdout).ok).toBe(false);
			expect(readdirSync(out)).toEqual([]);
		} finally {
			rmSync(root, { recursive: true, force: true });
			rmSync(out, { recursive: true, force: true });
		}
	});

	it("rejects unknown binary extensions from canonical bundles", async () => {
		const {
			extractPlatformArtifactBundle,
			formatPlatformArtifactBundle,
			PLATFORM_ARTIFACT_BUNDLE_END,
			PLATFORM_ARTIFACT_BUNDLE_START,
		} = await import("../scripts/platform-smoke/artifacts.mjs");
		const content = Buffer.from("safe");
		const bundle = {
			files: [{ path: "evidence/file.bin", contentBase64: content.toString("base64"), size: content.length }],
		};
		expect(() => formatPlatformArtifactBundle(bundle)).toThrow(Error);
		const compressed = gzipSync(Buffer.from(JSON.stringify(bundle)));
		const stdout = `${PLATFORM_ARTIFACT_BUNDLE_START}\n${JSON.stringify({
			encoding: "gzip-base64",
			size: compressed.length,
			sha256: createHash("sha256").update(compressed).digest("hex"),
			contentBase64: compressed.toString("base64"),
		})}\n${PLATFORM_ARTIFACT_BUNDLE_END}\n`;
		const out = mkdtempSync(join(tmpdir(), "platform-binary-bundle-out-"));
		try {
			expect(extractPlatformArtifactBundle(out, stdout).ok).toBe(false);
			expect(existsSync(join(out, "evidence", "file.bin"))).toBe(false);
		} finally {
			rmSync(out, { recursive: true, force: true });
		}
	});

	it("reports oversized sparse artifacts without reading or transporting their content", async () => {
		const { buildPlatformArtifactBundle, MAX_BUNDLE_FILE_BYTES, scanArtifacts } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		const root = mkdtempSync(join(tmpdir(), "platform-sparse-artifact-"));
		try {
			const sparse = join(root, "oversized.txt");
			writeFileSync(sparse, "");
			truncateSync(sparse, MAX_BUNDLE_FILE_BYTES + 1);
			const bundle = buildPlatformArtifactBundle(root, "evidence");
			const firstFile = firstBundleFile(bundle);
			const evidence = Buffer.from(firstFile.contentBase64, "base64").toString("utf8");

			expect(bundle.files).toHaveLength(1);
			expect(firstFile.path).toBe("evidence/bundle-limit-exceeded.json");
			expect(firstFile.size).toBeLessThan(2_000);
			expect(readReasons(evidence)).toContain("file-size");
			expect(scanArtifacts(root)).toContainEqual({ file: "oversized.txt", violation: "artifact scan file-size" });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("round-trips local-resume session, debug, and runtime evidence through the canonical bundle", async () => {
		const { buildPlatformArtifactBundle, extractPlatformArtifactBundle, formatPlatformArtifactBundle } =
			await import("../scripts/platform-smoke/artifacts.mjs");
		const root = mkdtempSync(join(tmpdir(), "local-resume-bundle-source-"));
		const out = mkdtempSync(join(tmpdir(), "local-resume-bundle-out-"));
		try {
			mkdirSync(join(root, "sessions"), { recursive: true });
			mkdirSync(join(root, "debug", "sessions", "s1"), { recursive: true });
			writeFileSync(join(root, "sessions", "session.jsonl"), "{}\n");
			writeFileSync(
				join(root, "debug", "sessions", "s1", "session.json"),
				JSON.stringify({ payload: "x".repeat(100_000) }) + "\n",
			);
			writeFileSync(
				join(root, "runtime-launches.jsonl"),
				JSON.stringify({ extensionPath: "/packed/node_modules/pi-cursor-sdk" }) + "\n",
			);
			const stdout = formatPlatformArtifactBundle(buildPlatformArtifactBundle(root, "local-resume-evidence"));
			expect(extractPlatformArtifactBundle(out, stdout).ok).toBe(true);
			expect(readFileSync(join(out, "local-resume-evidence", "sessions", "session.jsonl"), "utf8")).toBe("{}\n");
			const debugSession: unknown = JSON.parse(
				readFileSync(join(out, "local-resume-evidence", "debug", "sessions", "s1", "session.json"), "utf8"),
			);
			expect(
				typeof debugSession === "object" && debugSession !== null && "payload" in debugSession
					? debugSession.payload
					: undefined,
			).toHaveLength(100_000);
			expect(readFileSync(join(out, "local-resume-evidence", "runtime-launches.jsonl"), "utf8")).toContain(
				"/packed/node_modules/pi-cursor-sdk",
			);
			expect(Math.max(...stdout.split("\n").map((line) => line.length))).toBeLessThan(32768);
		} finally {
			rmSync(root, { recursive: true, force: true });
			rmSync(out, { recursive: true, force: true });
		}
	});

	it("spills, chunks, validates, and extracts large platform bundles without changing scenario exit", async () => {
		const {
			extractPlatformArtifactBundle,
			PLATFORM_ARTIFACT_BUNDLE_END,
			PLATFORM_ARTIFACT_BUNDLE_FILE_MARKER,
			PLATFORM_ARTIFACT_BUNDLE_START,
			writePlatformArtifactBundle,
		} = await import("../scripts/platform-smoke/artifacts.mjs");
		const { fetchPlatformArtifactBundle } = await import("../scripts/platform-smoke/target-runtime.mjs");
		const root = mkdtempSync(join(tmpdir(), "bundle-spill-test-"));
		const out = mkdtempSync(join(tmpdir(), "bundle-spill-out-"));
		const outside = mkdtempSync(join(tmpdir(), "bundle-spill-writer-outside-"));
		const chunkRoot = mkdtempSync(join(tmpdir(), "bundle-spill-chunk-"));
		const outsideSentinel = join(outside, "sentinel.gz");
		try {
			writeFileSync(outsideSentinel, "outside-writer-sentinel");
			symlinkSync(outsideSentinel, ".platform-artifact-bundle.gz");
			const artifacts = join(root, "artifacts");
			mkdirSync(artifacts, { recursive: true });
			const terminal = randomBytes(150_000).toString("hex");
			writeFileSync(join(artifacts, "terminal.ansi"), terminal);
			let marker = "";
			let preservedExitCode: typeof process.exitCode;
			const originalExitCode = process.exitCode;
			const stdout = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
				marker += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
				return true;
			});
			try {
				process.exitCode = 7;
				writePlatformArtifactBundle(root);
				preservedExitCode = process.exitCode;
			} finally {
				process.exitCode = originalExitCode;
				stdout.mockRestore();
			}
			expect(preservedExitCode).toBe(7);
			expect(marker).toContain(PLATFORM_ARTIFACT_BUNDLE_FILE_MARKER);
			const metadata: unknown = JSON.parse(
				marker.slice(
					marker.indexOf(PLATFORM_ARTIFACT_BUNDLE_FILE_MARKER) + PLATFORM_ARTIFACT_BUNDLE_FILE_MARKER.length,
				),
			);
			if (
				typeof metadata !== "object" ||
				metadata === null ||
				!("path" in metadata) ||
				typeof metadata.path !== "string" ||
				!("size" in metadata) ||
				typeof metadata.size !== "number"
			) {
				throw new Error("Expected bundle file marker metadata with path and size");
			}
			expect(metadata.path).toBe(".platform-artifact-bundle.gz");
			expect(readFileSync(outsideSentinel, "utf8")).toBe("outside-writer-sentinel");
			const compressed = readFileSync(resolve(metadata.path));
			const offsets: number[] = [];
			const runOptions: unknown[] = [];
			const chunkRun =
				(mutate?: (chunk: { offset: number; total: number; bytes: number; contentBase64: string }) => void) =>
				async (_target: string, _lease: string, command: string | string[], options?: unknown) => {
					if (!Array.isArray(command)) {
						throw new Error("Expected argv array command");
					}
					const option = (name: string) => requireDefined(command[command.indexOf(name) + 1], `option ${name}`);
					const offset = Number(option("--offset"));
					const length = Number(option("--length"));
					offsets.push(offset);
					runOptions.push(options);
					const content = compressed.subarray(offset, offset + length);
					const chunk = {
						offset,
						total: compressed.length,
						bytes: content.length,
						contentBase64: content.toString("base64"),
					};
					mutate?.(chunk);
					return { code: 0, signal: null, stderr: "", stdout: `PLATFORM_BUNDLE_CHUNK_JSON=${JSON.stringify(chunk)}\n` };
				};
			const fetched = await fetchPlatformArtifactBundle("macos", "lease", marker, {}, chunkRun());
			expect(fetched.ok).toBe(true);
			expect(offsets).toEqual(
				Array.from({ length: Math.ceil(compressed.length / (32 * 1024)) }, (_, index) => index * 32 * 1024),
			);
			expect(runOptions).toEqual(offsets.map(() => ({ timeout: 120_000, sync: false, config: {} })));
			expect(extractPlatformArtifactBundle(out, fetched.stdout).ok).toBe(true);
			expect(readFileSync(join(out, "artifacts", "terminal.ansi"), "utf8")).toBe(terminal);

			writeFileSync(join(chunkRoot, metadata.path), compressed);
			const chunkCli = run(
				process.execPath,
				[
					resolve("scripts/platform-smoke/artifact-bundle-chunk.mjs"),
					"--path",
					metadata.path,
					"--offset",
					"0",
					"--length",
					String(Math.min(32 * 1024, compressed.length)),
				],
				process.env,
				chunkRoot,
			);
			expect(chunkCli.status, chunkCli.stderr).toBe(0);
			expect(chunkCli.stderr).toBe("");
			expect(chunkCli.stdout).toContain("PLATFORM_BUNDLE_CHUNK_JSON=");

			const envelopeLines = fetched.stdout.trim().split(/\r?\n/);
			const envelopeHeader = requireDefined(envelopeLines[0], "envelope start line");
			const envelopeBody = requireDefined(envelopeLines[1], "envelope payload line");
			const envelopeFooter = requireDefined(envelopeLines[2], "envelope end line");
			const envelope: unknown = JSON.parse(envelopeBody);
			if (
				typeof envelope !== "object" ||
				envelope === null ||
				!("contentBase64" in envelope) ||
				typeof envelope.contentBase64 !== "string"
			) {
				throw new Error("Expected envelope contentBase64 string");
			}
			const corruptedEnvelope = { ...envelope, contentBase64: `${envelope.contentBase64}!!!` };
			expect(
				extractPlatformArtifactBundle(
					out,
					`${envelopeHeader}\n${JSON.stringify(corruptedEnvelope)}\n${envelopeFooter}\n`,
				).ok,
			).toBe(false);
			const badInnerBundle = {
				root: "bad",
				files: [{ path: "artifacts/bad.txt", contentBase64: Buffer.from("x").toString("base64"), size: 2 }],
			};
			const badInnerCompressed = gzipSync(Buffer.from(JSON.stringify(badInnerBundle)));
			const badInnerSize = `${PLATFORM_ARTIFACT_BUNDLE_START}\n${JSON.stringify({
				encoding: "gzip-base64",
				size: badInnerCompressed.length,
				sha256: createHash("sha256").update(badInnerCompressed).digest("hex"),
				contentBase64: badInnerCompressed.toString("base64"),
			})}\n${PLATFORM_ARTIFACT_BUNDLE_END}\n`;
			expect(extractPlatformArtifactBundle(out, badInnerSize).ok).toBe(false);

			for (const mutate of [
				(chunk: { offset: number }) => {
					chunk.offset += 1;
				},
				(chunk: { total: number }) => {
					chunk.total += 1;
				},
				(chunk: { bytes: number }) => {
					chunk.bytes -= 1;
				},
				(chunk: { contentBase64: string }) => {
					chunk.contentBase64 += "!!!";
				},
			]) {
				expect((await fetchPlatformArtifactBundle("macos", "lease", marker, {}, chunkRun(mutate))).ok).toBe(false);
			}
			expect(
				(
					await fetchPlatformArtifactBundle(
						"macos",
						"lease",
						marker,
						{},
						chunkRun((chunk) => {
							const content = Buffer.from(chunk.contentBase64, "base64");
							content.writeUInt8(content.readUInt8(0) ^ 1, 0);
							chunk.contentBase64 = content.toString("base64");
						}),
					)
				).ok,
			).toBe(false);
			const oversized = marker.replace(`"size":${metadata.size}`, `"size":${20 * 1024 * 1024 + 1}`);
			const nested = marker.replace(".platform-artifact-bundle.gz", "parent/.platform-artifact-bundle.gz");
			let invalidMetadataRuns = 0;
			for (const invalidMarker of [oversized, nested]) {
				expect(
					(
						await fetchPlatformArtifactBundle("macos", "lease", invalidMarker, {}, async () => {
							invalidMetadataRuns += 1;
							throw new Error("must not run");
						})
					).ok,
				).toBe(false);
			}
			expect(invalidMetadataRuns).toBe(0);
		} finally {
			rmSync(".platform-artifact-bundle.gz", { force: true });
			rmSync(root, { recursive: true, force: true });
			rmSync(out, { recursive: true, force: true });
			rmSync(outside, { recursive: true, force: true });
			rmSync(chunkRoot, { recursive: true, force: true });
		}
	});

	it("redacts platform smoke artifacts before writing and scopes Cursor auth to allowed Crabbox runs", () => {
		const code = String.raw`
process.env.CURSOR_API_KEY = "cursor-secret-token-12345";
process.env.PLATFORM_SMOKE_CRABBOX = process.execPath;
const { redactSecrets, scanForSecrets } = await import("./scripts/platform-smoke/artifacts.mjs");
const { execCrabbox, buildTargetBaseArgs } = await import("./scripts/platform-smoke/crabbox-runner.mjs");
const smokeConfig = (await import("./platform-smoke.config.mjs")).default;
const raw = "Authorization: Bearer abcdefghijklmnopqrstuvwxyz cursor-secret-token-12345 https://repo-user:repo-p@ss@example.com/org/repo.git repo-user:repo-p@ss@example.com:org/repo.git";
const redacted = redactSecrets(raw);
const stripped = await execCrabbox(["-e", "process.stdout.write(process.env.CURSOR_API_KEY || 'missing')"]);
const allowed = await execCrabbox(["-e", "process.stdout.write(process.env.CURSOR_API_KEY || 'missing')"], { allowEnv: ["CURSOR_API_KEY"] });
delete process.env.PLATFORM_SMOKE_UBUNTU_IMAGE;
const ubuntuArgs = buildTargetBaseArgs("ubuntu", { ubuntuContainerImage: "example/node:24" });
const result = {
  rawViolations: scanForSecrets(raw),
  redactedViolations: scanForSecrets(redacted),
  redacted,
  stripped: stripped.stdout,
  allowed: allowed.stdout,
  ubuntuImage: ubuntuArgs[ubuntuArgs.indexOf("--local-container-image") + 1],
  crabboxMinVersion: smokeConfig.requiredCrabbox.minVersion,
};
console.log(JSON.stringify(result));
if (!result.rawViolations.includes("CURSOR_API_KEY literal found") || !result.rawViolations.includes("potential credential-bearing URL") || !result.rawViolations.includes("potential credential-bearing SCP URL")) process.exit(1);
if (result.redacted.includes("cursor-secret-token-12345") || result.redacted.includes("repo-user") || result.redacted.includes("repo-p") || result.redacted.includes("@ss@") || result.redactedViolations.length !== 0) process.exit(1);
if (result.stripped !== "missing" || result.allowed !== "cursor-secret-token-12345") process.exit(1);
if (result.ubuntuImage !== "example/node:24") process.exit(1);
if (result.crabboxMinVersion !== "0.26.0") process.exit(1);
`;
		const result = run(process.execPath, ["--input-type=module", "-e", code]);
		expect(result.status).toBe(0);
		expect(result.stdout).toContain('"stripped":"missing"');
		expect(result.stdout).toContain('"ubuntuImage":"example/node:24"');
		expect(result.stdout).toContain('"crabboxMinVersion":"0.26.0"');
	});
});
