import { mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { beforeAll, describe, expect, it, vi } from "vitest";
import {
	buildPlatformArtifactBundle,
	extractPlatformArtifactBundle,
	formatPlatformArtifactBundle,
	scanArtifacts,
} from "../scripts/platform-smoke/artifacts.mjs";
import { bundleExtractedCheck, finalizeSuiteArtifacts } from "../scripts/platform-smoke/target-runtime.mjs";
import { artifactEntry, platformArtifactWire } from "./helpers/platform-artifact-test-wire.js";
import { warmUpExtractor } from "./helpers/platform-extractor.js";

const key = "fixture-structured-secret-123456789";
const auth = "potential auth/token assignment";
const literal = "CURSOR_API_KEY literal found";

const overwrittenMembers = [
	{ name: "auth field", path: "metadata.json", text: `{"apiKey":"${key}","apiKey":"placeholder"}`, violation: auth },
	{
		name: "auth field",
		path: "session.jsonl",
		text: `{}\n{"apiKey":"${key}","apiKey":"placeholder"}`,
		violation: auth,
	},
	{
		name: "escaped key and value",
		path: "metadata.json",
		text: String.raw`{"api\u004bey":"fixture-structured-\u0073ecret-123456789","apiKey":false}`,
		violation: auth,
	},
	{
		name: "overwritten container",
		path: "metadata.json",
		text: `{"nested":[{"apiKey":"${key}"}],"nested":{}}`,
		violation: auth,
	},
	{ name: "numeric token", path: "session.jsonl", text: '{"token":123456789012,"token":1}', violation: auth },
	{ name: "numeric overflow", path: "metadata.json", text: `{"token":${"7".repeat(400)},"token":1}`, violation: auth },
	{
		name: "bearer in array",
		path: "metadata.json",
		text: `[{"text":"Bearer ${key}","text":null}]`,
		violation: "potential bearer token",
	},
	{
		name: "credential URL",
		path: "session.jsonl",
		text: '{"url":"https://user:password@example.com/repo","url":"@scope/pkg"}',
		violation: "potential credential-bearing URL",
	},
	{
		name: "literal escaped value",
		path: "session.jsonl",
		text: String.raw`{"value":"fixture-structured-\u0073ecret-123456789","value":false}`,
		violation: literal,
	},
	{
		name: "literal escaped key",
		path: "metadata.json",
		text: String.raw`{"nested":{"fixture-structured-\u0073ecret-123456789":1},"nested":[]}`,
		violation: literal,
	},
];

describe("platform structured artifact evidence", () => {
	beforeAll(warmUpExtractor, 35_000);

	it.each(overwrittenMembers)(
		"rejects an overwritten $name in $path at both transport boundaries",
		({ path, text, violation }) => {
			vi.stubEnv("CURSOR_API_KEY", violation === literal ? key : undefined);
			try {
				using source = mkdtempDisposableSync(join(tmpdir(), "platform-duplicate-source-"));
				using out = mkdtempDisposableSync(join(tmpdir(), "platform-duplicate-out-"));
				const content = `${text}\n`;
				const finding = { file: path, violation };
				writeFileSync(join(source.path, path), content);
				expect(scanArtifacts(source.path)).toContainEqual(finding);

				const evidence = buildPlatformArtifactBundle(source.path, "evidence");
				expect(evidence.files.map((file) => file.path)).toEqual(["evidence/bundle-redaction-violations.json"]);
				const supplied = { files: [artifactEntry("safe.txt", "safe"), artifactEntry(path, content)] };
				expect(() => formatPlatformArtifactBundle(supplied)).toThrow("platform artifact bundle exceeds decoded limits");
				expect(extractPlatformArtifactBundle(out.path, platformArtifactWire(JSON.stringify(supplied))).extraction).toBe(
					"rejected",
				);
				expect(readdirSync(out.path)).toEqual([]);
				expect(
					extractPlatformArtifactBundle(out.path, formatPlatformArtifactBundle(evidence)).violations,
				).toContainEqual(finding);
			} finally {
				vi.unstubAllEnvs();
			}
		},
	);

	it("round-trips local-resume evidence and benign duplicate members byte-for-byte", () => {
		using source = mkdtempDisposableSync(join(tmpdir(), "platform-resume-source-"));
		using out = mkdtempDisposableSync(join(tmpdir(), "platform-resume-out-"));
		const document = String.raw`{"apiKey":["ordinary-long-identifier"],"api\u004bey":{},"ownerToken":1,"ownerToken":2,"name":"@scope/first","name":"@scope/second","docs":"apiKey=\"placeholder\" CURSOR_API_KEY=\"your-key\"","nested":[{"id":"agent-first","id":"agent-second"}],"empty":null,"enabled":true,"count":-1.25e+2}`;
		const inputs = {
			"debug/sessions/s1/session.json": JSON.stringify({ payload: "x".repeat(100_000) }, null, 2) + "\n",
			"metadata.json": `${document}\n`,
			"runtime-launches.jsonl": '{"extensionPath":"/packed/node_modules/pi-cursor-sdk"}\n',
			"sessions/session.jsonl": `${document}\r\n\r\n["@scope/pkg",null,false,42,{"apiKey":[],"id":"agent-fixture"}]\r\n`,
		};
		for (const [path, content] of Object.entries(inputs)) {
			const file = join(source.path, path);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, content);
		}
		const wire = formatPlatformArtifactBundle(buildPlatformArtifactBundle(source.path, "local-resume-evidence"));
		expect(extractPlatformArtifactBundle(out.path, wire)).toEqual({
			ok: true,
			extraction: "committed",
			violations: [],
		});
		for (const [path, content] of Object.entries(inputs)) {
			expect(readFileSync(join(out.path, "local-resume-evidence", path))).toEqual(Buffer.from(content));
		}
		expect(scanArtifacts(out.path)).toEqual([]);
	});

	it("fails qualification on malformed structured artifacts without repairing or dropping rows", () => {
		using out = mkdtempDisposableSync(join(tmpdir(), "platform-malformed-"));
		const inputs = {
			"metadata.json": '{"ownerToken":[redacted]}',
			"session.jsonl": '{"type":"session"}\n{"broken":\n{"type":"message"}\n',
		};
		const files = Object.entries(inputs).map(([path, text]) => artifactEntry(path, text));
		const result = extractPlatformArtifactBundle(out.path, formatPlatformArtifactBundle({ files }));
		expect(result).toMatchObject({ ok: false, extraction: "committed" });
		for (const [path, content] of Object.entries(inputs)) {
			expect(readFileSync(join(out.path, path), "utf8")).toBe(content);
		}
		expect(scanArtifacts(out.path)).toEqual(
			expect.arrayContaining([
				{ file: "metadata.json", violation: "invalid JSON" },
				{ file: "session.jsonl", violation: "invalid JSONL at line 2" },
			]),
		);
		const { assertions } = finalizeSuiteArtifacts(
			out.path,
			[bundleExtractedCheck("bundle-extracted", result)],
			{},
			Object.keys(inputs),
		);
		expect(assertions.ok).toBe(false);
		expect(assertions.checks).toEqual(
			expect.arrayContaining([
				{ id: "bundle-extracted", ok: false, error: "extraction committed (2 structured artifact violations)" },
				expect.objectContaining({ id: "structured-artifacts-parseable", ok: false }),
			]),
		);
	});
});
