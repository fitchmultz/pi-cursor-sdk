import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "./helpers/smoke-command.js";

const tempDirs: string[] = [];

function makeSmokeDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-cursor-smoke-jsonl-test-"));
	tempDirs.push(dir);
	return dir;
}

function runValidator(smokeDir: string, extraArgs: string[] = []) {
	return run(process.execPath, ["scripts/validate-smoke-jsonl.mjs", ...extraArgs, smokeDir]);
}

function writeSession(smokeDir: string, name: string, content: string | readonly unknown[]): void {
	const sessionDir = join(smokeDir, name);
	mkdirSync(sessionDir, { recursive: true });
	const raw = typeof content === "string" ? content : `${content.map((line) => JSON.stringify(line)).join("\n")}\n`;
	writeFileSync(join(sessionDir, "session.jsonl"), raw);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSummaries(stdout: string): Record<string, unknown>[] {
	return stdout
		.trim()
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line): Record<string, unknown> => {
			const parsed: unknown = JSON.parse(line);
			if (!isRecord(parsed)) {
				throw new Error(`Expected summary object, got: ${line}`);
			}
			return parsed;
		});
}

describe("validate-smoke-jsonl", () => {
	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("accepts assistant messages with valid usage", () => {
		const smokeDir = makeSmokeDir();
		writeSession(smokeDir, "valid", [
			{ type: "message", message: { role: "user", content: "hi" } },
			{
				type: "message",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "hello" }],
					usage: { input: 1, output: 2, totalTokens: 3, cacheRead: 4, cacheWrite: 0 },
				},
			},
		]);

		const result = runValidator(smokeDir);

		expect(result.status).toBe(0);
		expect(parseSummaries(result.stdout)).toEqual([
			expect.objectContaining({ assistantCount: 1, badUsageCount: 0, parseErrorCount: 0 }),
		]);
	});

	it.each<{
		name: string;
		content: string | readonly unknown[];
		expected: Record<string, number>;
	}>([
		{ name: "empty", content: "", expected: { lineCount: 0, assistantCount: 0 } },
		{
			name: "no-assistant",
			content: [{ type: "message", message: { role: "user", content: "hi" } }],
			expected: { assistantCount: 0 },
		},
		{
			name: "missing-or-negative-usage",
			content: [
				{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "missing" }] } },
				{
					type: "message",
					message: {
						role: "assistant",
						content: [{ type: "text", text: "bad cache" }],
						usage: { input: 1, output: 1, totalTokens: 2, cacheRead: -1, cacheWrite: 0 },
					},
				},
			],
			expected: { assistantCount: 2, usageCount: 1, badUsageCount: 2 },
		},
		{ name: "invalid-jsonl", content: "{not-json}\n", expected: { parseErrorCount: 1 } },
	])("rejects $name JSONL files", ({ name, content, expected }) => {
		const smokeDir = makeSmokeDir();
		writeSession(smokeDir, name, content);

		const result = runValidator(smokeDir);

		expect(result.status).toBe(1);
		expect(parseSummaries(result.stdout)).toEqual([expect.objectContaining(expected)]);
	});

	it("returns exit code 2 when no JSONL files are found", () => {
		const result = runValidator(makeSmokeDir());

		expect(result.status).toBe(2);
		expect(result.stderr).toContain("no JSONL files");
	});

	it("fails --replay-errors-only on toolResult errors and ignores text in successful reads", () => {
		const cleanDir = makeSmokeDir();
		writeSession(cleanDir, "clean-replay", [
			{
				type: "message",
				message: {
					role: "toolResult",
					toolName: "grep",
					content: [{ type: "text", text: "src/app.css" }],
					isError: false,
				},
			},
		]);
		writeSession(cleanDir, "doc-mention", [
			{
				type: "message",
				message: {
					role: "toolResult",
					toolName: "read",
					content: [{ type: "text", text: "Fails on:\n- Tool grep not found\n- Tool cursor not found" }],
					isError: false,
				},
			},
		]);

		const cleanResult = runValidator(cleanDir, ["--replay-errors-only"]);
		expect(cleanResult.status).toBe(0);
		expect(parseSummaries(cleanResult.stdout).map((summary) => summary["replayErrorCount"])).toEqual([0, 0]);

		const errorDir = makeSmokeDir();
		writeSession(errorDir, "replay-error", [
			{
				type: "message",
				message: {
					role: "toolResult",
					toolName: "grep",
					content: [{ type: "text", text: "Tool grep not found" }],
					isError: true,
				},
			},
		]);

		const errorResult = runValidator(errorDir, ["--replay-errors-only"]);
		expect(errorResult.status).toBe(1);
		expect(parseSummaries(errorResult.stdout)).toEqual([expect.objectContaining({ replayErrorCount: 1 })]);
	});

	it("fails default usage validation with --replay-errors when replay tool failures are present", () => {
		const smokeDir = makeSmokeDir();
		writeSession(smokeDir, "usage-and-replay", [
			{
				type: "message",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "ok" }],
					usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0 },
				},
			},
			{
				type: "message",
				message: {
					role: "toolResult",
					toolName: "cursor",
					content: [{ type: "text", text: "Tool cursor not found" }],
					isError: true,
				},
			},
		]);

		const result = runValidator(smokeDir, ["--replay-errors"]);

		expect(result.status).toBe(1);
		expect(parseSummaries(result.stdout)).toEqual([expect.objectContaining({ replayErrorCount: 1 })]);
	});
});
