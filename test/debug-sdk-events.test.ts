import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { buildSummary, createEventJsonlSink, parseDebugSdkEventsArgs } from "../scripts/debug-sdk-events.mjs";

const scriptPath = "scripts/debug-sdk-events.mjs";

function run(args: string[], envOverrides: Record<string, string | undefined> = {}) {
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const [key, value] of Object.entries(envOverrides)) {
		if (value === undefined) {
			delete env[key];
		} else {
			env[key] = value;
		}
	}
	return spawnSync(process.execPath, [scriptPath, ...args], {
		cwd: process.cwd(),
		encoding: "utf8",
		env,
	});
}

function collectStrings(value: unknown, strings: string[] = []): string[] {
	if (typeof value === "string") {
		strings.push(value);
		return strings;
	}
	if (Array.isArray(value)) {
		for (const entry of value) {
			collectStrings(entry, strings);
		}
		return strings;
	}
	if (value !== null && typeof value === "object") {
		for (const entry of Object.values(value)) {
			collectStrings(entry, strings);
		}
	}
	return strings;
}

describe("debug-sdk-events maintainer probe", () => {
	it("parses args and setting source overrides", () => {
		expect(
			parseDebugSdkEventsArgs(["--cwd", "/tmp/work", "--model", "composer-2.5", "--prompt", "hello"], {
				CURSOR_API_KEY: "key",
				PI_CURSOR_SETTING_SOURCES: "all",
			}),
		).toMatchObject({
			cwd: resolve("/tmp/work"),
			model: "composer-2.5",
			prompt: "hello",
			apiKey: "key",
			settingSources: ["all"],
		});

		expect(
			parseDebugSdkEventsArgs(["--setting-sources", "project,user", "--prompt", "x"], {
				PI_CURSOR_SETTING_SOURCES: "all",
			}),
		).toMatchObject({
			settingSources: ["project", "user"],
		});

		expect(parseDebugSdkEventsArgs(["--setting-sources", "none", "--prompt", "x"], {})).toMatchObject({
			settingSources: undefined,
		});
	});

	it("builds stdout-safe summaries without raw SDK payloads", () => {
		const artifactDir = "/tmp/pi-cursor-sdk-sdk-events-test";
		const summary = buildSummary({
			artifactDir,
			counts: {
				stream: { assistant: 1 },
				onDelta: { "text-delta": 1 },
				onStep: { toolCall: 1 },
			},
			timing: {
				stream: { eventCount: 1, firstMs: 0, lastMs: 0 },
				onDelta: { eventCount: 1, firstMs: 100, lastMs: 100 },
				onStep: { eventCount: 1, firstMs: 200, lastMs: 200 },
			},
			waitResult: { status: "finished", durationMs: 250, result: "secret payload" },
			conversation: [{ role: "user", content: "hello" }],
			includeConversation: true,
		});

		expect(summary.counts).toEqual({
			stream: { assistant: 1 },
			onDelta: { "text-delta": 1 },
			onStep: { toolCall: 1 },
		});
		expect(summary.wait).toEqual({ status: "finished", durationMs: 250, hasResultText: true });
		expect(summary.conversation).toEqual({ turnCount: 1 });
		expect(summary.files.streamEvents).toBe(join(artifactDir, "stream-events.jsonl"));

		const stdoutPayload = JSON.stringify(summary);
		expect(stdoutPayload).not.toContain("secret payload");
		expect(collectStrings(summary)).not.toContain("hello");
	});

	it("appends JSONL event records incrementally and preserves partial artifacts", async () => {
		const artifactDir = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-sdk-events-"));
		onTestFinished(() => rmSync(artifactDir, { recursive: true, force: true }));
		writeFileSync(join(artifactDir, "stream-events.jsonl"), "stale\n");
		const sink = createEventJsonlSink(artifactDir, Date.now());
		try {
			sink.appendStream({ type: "assistant", message: { content: [{ type: "text", text: "partial" }] } });
			sink.appendDelta({ type: "text-delta", text: "delta" });
			sink.appendStep({ type: "toolCall", message: { name: "read" } });

			const streamEvents = readFileSync(join(artifactDir, "stream-events.jsonl"), "utf8");
			expect(streamEvents).not.toContain("stale");
			expect(streamEvents.trim().split("\n")).toHaveLength(1);
			expect(JSON.parse(streamEvents.trim())).toMatchObject({ event: { type: "assistant" } });

			const deltaEvents = readFileSync(join(artifactDir, "on-delta.jsonl"), "utf8");
			expect(JSON.parse(deltaEvents.trim())).toMatchObject({ update: { type: "text-delta" } });

			expect(sink.getSummaryState().counts.stream).toEqual({ assistant: 1 });
			expect(readFileSync(join(artifactDir, "on-step.jsonl"), "utf8").trim()).not.toBe("");
		} finally {
			await sink.close();
		}
	});

	it("runs packaged help from node_modules without importing TypeScript helpers", () => {
		const root = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-package-runtime-"));
		onTestFinished(() => rmSync(root, { recursive: true, force: true }));
		const packageRoot = join(root, "node_modules", "pi-cursor-sdk");
		mkdirSync(join(packageRoot, "scripts", "lib"), { recursive: true });
		mkdirSync(join(packageRoot, "shared"), { recursive: true });
		mkdirSync(join(packageRoot, "src"), { recursive: true });
		cpSync("package.json", join(packageRoot, "package.json"));
		cpSync(scriptPath, join(packageRoot, scriptPath));
		for (const sharedFile of [
			"cursor-process-state.mjs",
			"cursor-setting-sources.mjs",
			"cursor-sensitive-text.mjs",
			"cursor-sdk-output-filter.mjs",
		]) {
			cpSync(`shared/${sharedFile}`, join(packageRoot, "shared", sharedFile));
		}
		for (const libFile of ["cursor-cli-args.mjs", "cursor-script-fail.mjs", "cursor-sdk-output-filter.mjs"]) {
			cpSync(`scripts/lib/${libFile}`, join(packageRoot, "scripts/lib", libFile));
		}

		const result = spawnSync(process.execPath, [scriptPath, "--help"], { cwd: packageRoot, encoding: "utf8" });
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).toContain("Capture timestamped Cursor SDK event timelines");
		expect(result.stderr).not.toContain("ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING");
	});

	it("fails fast on missing prompt and missing api key without printing secrets", () => {
		const leakedKey = "super-secret-cursor-key-12345";

		const missingPrompt = run(["--api-key", leakedKey], { CURSOR_API_KEY: undefined });
		expect(missingPrompt.status).toBe(1);
		expect(missingPrompt.stderr).toContain("--prompt is required");
		expect(`${missingPrompt.stdout}${missingPrompt.stderr}`).not.toContain(leakedKey);

		const missingKey = run(["--prompt", "hello"], { CURSOR_API_KEY: undefined });
		expect(missingKey.status).toBe(1);
		expect(missingKey.stderr).toContain("Cursor API key is required");
		expect(`${missingKey.stdout}${missingKey.stderr}`).not.toContain("hello");
	});
});
