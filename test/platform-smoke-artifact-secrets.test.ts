import { mkdtempDisposableSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { scanArtifactSecrets } from "../scripts/platform-smoke/artifact-secrets.mjs";
import {
	buildPlatformArtifactBundle,
	extractPlatformArtifactBundle,
	formatPlatformArtifactBundle,
	redactSecrets,
	scanArtifacts,
	scanForSecrets,
} from "../scripts/platform-smoke/artifacts.mjs";
import { artifactEntry, platformArtifactWire } from "./helpers/platform-artifact-test-wire.js";
import { warmUpExtractor } from "./helpers/platform-extractor.js";

const key = "fixture-artifact-secret-123456789";
const authViolation = "potential auth/token assignment";
const keyViolation = "CURSOR_API_KEY literal found";
const binary = (content: string) => Buffer.concat([Buffer.from([0, 255]), Buffer.from(content), Buffer.from([0])]);

function encodeText(text: string, width: 2 | 4, bigEndian: boolean) {
	// All fixtures use ASCII, which has a single code unit in every tested encoding.
	const encoded = Buffer.alloc(text.length * width);
	for (let index = 0; index < text.length; index++) {
		encoded[index * width + (bigEndian ? width - 1 : 0)] = text.charCodeAt(index);
	}
	return encoded;
}

afterEach(() => vi.unstubAllEnvs());

describe("platform artifact secret scanning", () => {
	it.each([
		["UTF-16LE", 2, false],
		["UTF-16BE", 2, true],
		["UTF-32LE", 4, false],
		["UTF-32BE", 4, true],
	] as const)("detects literal keys and auth headers in %s binary data", (_encoding, width, bigEndian) => {
		vi.stubEnv("CURSOR_API_KEY", key);
		expect(scanForSecrets(encodeText(key, width, bigEndian))).toContain(keyViolation);
		const bearer = encodeText("Authorization: Bearer abcdefghijklmnopqrstuvwxyz", width, bigEndian);
		expect(scanForSecrets(Buffer.concat([Buffer.alloc(70_003, 65), bearer, Buffer.from([4, 5])]))).toContain(
			"potential Authorization header",
		);
	});

	it.each([
		["https://repo-user:repo-p@ss@example.com/org/repo.git", "potential credential-bearing URL"],
		["repo-user:repo-p@ss@example.com:org/repo.git", "potential credential-bearing SCP URL"],
	])("redacts text credentials without interpreting binary URL-like bytes: %s", (value, violation) => {
		expect(scanForSecrets(value)).toContain(violation);
		expect(scanForSecrets(binary(value))).toEqual([]);
		const redacted = redactSecrets(value);
		expect(redacted).not.toMatch(/repo-user|repo-p|@ss@/);
		expect(scanForSecrets(redacted)).toEqual([]);
	});

	it("redacts the exact Cursor key and bearer credentials from log text", () => {
		vi.stubEnv("CURSOR_API_KEY", key);
		const bearer = "abcdefghijklmnopqrstuvwxyz";
		const text = `Authorization: Bearer ${bearer} ${key}`;
		expect(scanForSecrets(text)).toContain(keyViolation);
		const redacted = redactSecrets(text);
		expect(redacted).not.toContain(key);
		expect(redacted).not.toContain(bearer);
		expect(scanForSecrets(redacted)).toEqual([]);
	});

	it.each(["accessToken", "cookie", "session"])("recognizes the structured %s field as credential-bearing", (field) => {
		expect(scanArtifactSecrets("metadata.json", JSON.stringify({ [field]: "abcdefghijklmnop" }))).toContain(
			"potential auth/token JSON field",
		);
	});

	it.each([
		["unquoted before a query delimiter", "api_key=abcdefghijklmnop123456&next=1"],
		["quoted without digits", 'apiKey="abcdefghijklmnopqrst"'],
		["alternate quote inside literal", `apiKey='abc"abcdefghijklmnop'`],
		["escaped inner quote", String.raw`apiKey="abcdefghijklmnop\"qrstuvwxyz987654"`],
		["backtick literal", "api_key=`abcdefghijklmnop${value}`"],
		["unterminated quote", "api_key='abcdefghijklmnop123456"],
	])("redacts generic auth assignments: %s", (_name, text) => {
		expect(scanForSecrets(text)).toContain(authViolation);
		const redacted = redactSecrets(text);
		expect(redacted).not.toMatch(/abcdefghijklmnop|qrstuvwxyz987654/);
		expect(scanForSecrets(redacted)).toEqual([]);
	});

	it.each([
		"apiKey = resolveCursorApiKey(await",
		"apiKey = params.apiKey",
		"Authorization: `Bearer ${options.apiKey}`",
		"charsPerToken=123456789012 myApiKey=123456789012 notauthorization=123456789012",
	])("does not flag a source expression or unrelated identifier: %s", (text) => {
		expect(scanForSecrets(text)).toEqual([]);
	});
});

describe("platform artifact credential transport", () => {
	beforeAll(warmUpExtractor, 35_000);

	it("scans binary data, dotfiles, text, and paths but sends only sanitized findings", () => {
		vi.stubEnv("CURSOR_API_KEY", key);
		using source = mkdtempDisposableSync(join(tmpdir(), "platform-secret-source-"));
		using out = mkdtempDisposableSync(join(tmpdir(), "platform-secret-out-"));
		writeFileSync(join(source.path, "leak.bin"), binary(key));
		writeFileSync(join(source.path, ".env.local"), `CURSOR_API_KEY=${key}\n`);
		writeFileSync(join(source.path, `${key}.txt`), "safe");
		writeFileSync(join(source.path, "run.log"), "api_key=abcdefghijklmnopqrstuvwxyz123456");
		const findings = [
			{ file: "leak.bin", violation: keyViolation },
			{ file: ".env.local", violation: keyViolation },
			{ file: "[redacted].txt", violation: keyViolation },
			{ file: "run.log", violation: authViolation },
		];
		expect(scanArtifacts(source.path)).toEqual(expect.arrayContaining(findings));
		const evidence = buildPlatformArtifactBundle(source.path, "evidence");
		const { ok, violations } = extractPlatformArtifactBundle(out.path, formatPlatformArtifactBundle(evidence));
		expect(ok).toBe(true);
		expect(violations).toEqual(expect.arrayContaining(findings));
		expect(JSON.stringify(violations)).not.toContain(key);
		expect(readdirSync(join(out.path, "evidence"))).toEqual(["bundle-redaction-violations.json"]);
	});

	it.each([
		["path", { files: [artifactEntry(`evidence/${key}.txt`, "safe")] }],
		["content", { files: [artifactEntry("evidence/safe.txt", key)] }],
		["bundle metadata", { root: key, files: [] }],
		["entry metadata", { files: [{ ...artifactEntry("evidence/safe.txt", "safe"), metadata: key }] }],
	])("rejects a credential in supplied %s", (_name, bundle) => {
		vi.stubEnv("CURSOR_API_KEY", key);
		using out = mkdtempDisposableSync(join(tmpdir(), "platform-secret-wire-"));
		expect(() => formatPlatformArtifactBundle(bundle)).toThrow("platform artifact bundle exceeds decoded limits");
		expect(extractPlatformArtifactBundle(out.path, platformArtifactWire(JSON.stringify(bundle))).extraction).toBe(
			"rejected",
		);
		expect(readdirSync(out.path)).toEqual([]);
	});
});
