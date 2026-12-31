import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { Terminal } from "@xterm/xterm";
import { describe, expect, it, vi } from "vitest";
import { parseArgs as parsePiArgs } from "../node_modules/@earendil-works/pi-coding-agent/dist/cli/args.js";
import { buildInitialMessage } from "../node_modules/@earendil-works/pi-coding-agent/dist/cli/initial-message.js";
import { buildCloudSmokeEnv, buildCloudSmokeWorkspace } from "../scripts/cloud-runtime-smoke.mjs";
import { buildLocalResumeSmokeEnv } from "../scripts/local-resume-smoke.mjs";
import {
	isSafePlatformBundlePath,
	platformSmokeSuiteEvidence,
	prunePlatformSmokeArtifacts,
	writeLatestPlatformSmokeIndex,
} from "../scripts/platform-smoke/artifacts.mjs";
import { assertRequiredCards, detectCards } from "../scripts/platform-smoke/card-detect.mjs";
import {
	extractContentText,
	extractFinalTextContent,
	jsonlHasAssistantFinalTextMarker,
} from "../scripts/platform-smoke/jsonl-text.mjs";
import { summarizeLocalResumeEvidence } from "../scripts/platform-smoke/local-resume-runner.mjs";
import { renderHTML } from "../scripts/platform-smoke/render-ansi.mjs";
import { getScenario, renderPrompt, SCENARIOS } from "../scripts/platform-smoke/scenarios.mjs";
import { finalizeSuiteArtifacts } from "../scripts/platform-smoke/target-runtime.mjs";
import { hasAbortSuccessClaim } from "../scripts/platform-smoke/targets.mjs";
import { findVisualEvidenceItems } from "../scripts/platform-smoke/visual-evidence.mjs";
import { CURSOR_REPLAY_SOURCE_TOOL_NAMES } from "../src/cursor-replay-source-names.js";
import { required } from "./helpers/required.js";

type HyperlinkCapture = { lane: string; ansi: string };

function readHyperlinkCaptures(): HyperlinkCapture[] {
	const parsed: unknown = JSON.parse(readFileSync("test/fixtures/platform-read-hyperlinks.json", "utf8"));
	if (!Array.isArray(parsed)) {
		throw new Error("Expected hyperlink capture array");
	}
	return parsed.map((entry: unknown) => {
		if (
			typeof entry !== "object" ||
			entry === null ||
			!("lane" in entry) ||
			typeof entry.lane !== "string" ||
			!("ansi" in entry) ||
			typeof entry.ansi !== "string"
		) {
			throw new Error("Invalid hyperlink capture entry");
		}
		return { lane: entry.lane, ansi: entry.ansi };
	});
}

function writeTerm(term: Terminal, data: string): Promise<void> {
	return new Promise((resolveWrite) => {
		term.write(data, resolveWrite);
	});
}

describe("smoke tooling behavior", () => {
	it("rejects local-resume evidence from any non-packed extension path", ({ onTestFinished }) => {
		const root = mkdtempSync(join(tmpdir(), "local-resume-packed-path-"));
		onTestFinished(() => rmSync(root, { recursive: true, force: true }));
		mkdirSync(join(root, "sessions"), { recursive: true });
		mkdirSync(join(root, "debug"), { recursive: true });
		writeFileSync(join(root, "sessions", "session.jsonl"), "{}\n");
		writeFileSync(join(root, "debug", "session.json"), "{}\n");
		writeFileSync(
			join(root, "runtime-launches.jsonl"),
			[
				JSON.stringify({ extensionPath: "/work/prep/packed-workspace/node_modules/pi-cursor-sdk" }),
				JSON.stringify({ extensionPath: "/work/checkout" }),
			].join("\n") + "\n",
		);

		const mismatch = summarizeLocalResumeEvidence(root, "/work/prep/packed-workspace/node_modules/pi-cursor-sdk");
		expect(mismatch.packedExtensionPathMatched).toBe(false);

		writeFileSync(
			join(root, "runtime-launches.jsonl"),
			[
				JSON.stringify({ extensionPath: "C:\\work\\prep\\packed-workspace\\node_modules\\pi-cursor-sdk" }),
				JSON.stringify({ extensionPath: "c:/work/prep/packed-workspace/node_modules/pi-cursor-sdk" }),
			].join("\n") + "\n",
		);
		const windowsMatch = summarizeLocalResumeEvidence(
			root,
			"C:\\work\\prep\\packed-workspace\\node_modules\\pi-cursor-sdk",
		);
		expect(windowsMatch.packedExtensionPathMatched).toBe(true);
	});

	it("isolates cloud smoke from user and project Cursor config", ({ onTestFinished }) => {
		const artifactRoot = mkdtempSync(join(tmpdir(), "cloud-smoke-env-test-"));
		onTestFinished(() => {
			vi.unstubAllEnvs();
			rmSync(artifactRoot, { recursive: true, force: true });
		});
		vi.stubEnv("PI_CURSOR_CLOUD_REPO", "ambient/repo");
		vi.stubEnv("PI_CURSOR_CLOUD_DIRECT_PUSH", "1");
		vi.stubEnv("PI_CURSOR_CLOUD_AUTO_CREATE_PR", "1");
		vi.stubEnv("PI_CURSOR_CLOUD_SKIP_REVIEWER_REQUEST", "1");
		vi.stubEnv("PI_CURSOR_CLOUD_ENV", "SECRET");
		vi.stubEnv("PI_CURSOR_CLOUD_ENV_TYPE", "pool");
		vi.stubEnv("PI_CURSOR_CLOUD_ENV_NAME", "ambient-pool");
		vi.stubEnv("CURSOR_CLOUD_SMOKE_ENV_TYPE", "machine");
		vi.stubEnv("CURSOR_CLOUD_SMOKE_ENV_NAME", "smoke-machine");

		const env = buildCloudSmokeEnv(artifactRoot);
		const workspace = buildCloudSmokeWorkspace(artifactRoot);
		const agentDir = env["PI_CODING_AGENT_DIR"];

		expect(agentDir).toBe(join(artifactRoot, "agent"));
		expect(agentDir !== undefined && existsSync(agentDir)).toBe(true);
		expect(workspace).toBe(join(artifactRoot, "workspace"));
		expect(existsSync(workspace)).toBe(true);
		expect(env["PI_CURSOR_RUNTIME"]).toBe("cloud");
		expect(env["PI_CURSOR_SETTING_SOURCES"]).toBe("none");
		expect(env["PI_CURSOR_CLOUD_CONTEXT"]).toBe("fresh");
		expect(env["PI_CURSOR_CLOUD_REPO"]).toBeUndefined();
		expect(env["PI_CURSOR_CLOUD_DIRECT_PUSH"]).toBeUndefined();
		expect(env["PI_CURSOR_CLOUD_AUTO_CREATE_PR"]).toBeUndefined();
		expect(env["PI_CURSOR_CLOUD_SKIP_REVIEWER_REQUEST"]).toBeUndefined();
		expect(env["PI_CURSOR_CLOUD_ENV"]).toBeUndefined();
		expect(env["PI_CURSOR_CLOUD_ENV_TYPE"]).toBe("machine");
		expect(env["PI_CURSOR_CLOUD_ENV_NAME"]).toBe("smoke-machine");

		expect(buildCloudSmokeEnv(artifactRoot, { contextHandoff: "bootstrap" })["PI_CURSOR_CLOUD_CONTEXT"]).toBe(
			"bootstrap",
		);
		const repoEnv = buildCloudSmokeEnv(artifactRoot, {
			repoUrl: "https://github.com/example/throwaway.git",
			startingRef: "starting-ref",
			directPush: true,
		});
		expect(repoEnv["PI_CURSOR_CLOUD_REPO"]).toBe("https://github.com/example/throwaway.git");
		expect(repoEnv["PI_CURSOR_CLOUD_BRANCH"]).toBe("starting-ref");
		expect(repoEnv["PI_CURSOR_CLOUD_DIRECT_PUSH"]).toBe("1");
		expect(repoEnv["PI_CURSOR_CLOUD_ENV_TYPE"]).toBeUndefined();
	});

	it("forces local runtime and isolates ambient cloud env for local resume smoke", ({ onTestFinished }) => {
		const artifactRoot = mkdtempSync(join(tmpdir(), "local-resume-smoke-env-test-"));
		onTestFinished(() => rmSync(artifactRoot, { recursive: true, force: true }));

		const env = buildLocalResumeSmokeEnv(artifactRoot, {
			baseEnv: {
				...process.env,
				PI_CURSOR_RUNTIME: "cloud",
				PI_CURSOR_CLOUD_ACK: "1",
				PI_CURSOR_CLOUD_REPO: "ambient/repo",
				PI_CURSOR_CLOUD_AUTO_CREATE_PR: "1",
				PI_CURSOR_CLOUD_SKIP_REVIEWER_REQUEST: "1",
				PI_CURSOR_CLOUD_ENV: "SECRET",
			},
		});

		expect(env["PI_CURSOR_RUNTIME"]).toBe("local");
		expect(env["PI_CURSOR_LOCAL_RESUME"]).toBe("1");
		expect(env["PI_CURSOR_CLOUD_ACK"]).toBeUndefined();
		expect(env["PI_CURSOR_CLOUD_REPO"]).toBeUndefined();
		expect(env["PI_CURSOR_CLOUD_AUTO_CREATE_PR"]).toBeUndefined();
		expect(env["PI_CURSOR_CLOUD_SKIP_REVIEWER_REQUEST"]).toBeUndefined();
		expect(env["PI_CURSOR_CLOUD_ENV"]).toBeUndefined();
		expect(env["PI_CURSOR_PI_TOOL_BRIDGE"]).toBe("0");
		expect(env["PI_CURSOR_EXPOSE_BUILTIN_TOOLS"]).toBe("0");
		expect(env["PI_CODING_AGENT_DIR"]).toBe(join(artifactRoot, "agent"));
		expect(env["PI_CODING_AGENT_DIR"] !== undefined && existsSync(env["PI_CODING_AGENT_DIR"])).toBe(true);

		const unsetEnv = buildLocalResumeSmokeEnv(artifactRoot, {
			localResumeEnv: "unset",
			baseEnv: { ...process.env, PI_CURSOR_LOCAL_RESUME: "1" },
		});
		expect(unsetEnv["PI_CURSOR_LOCAL_RESUME"]).toBeUndefined();

		const optOutEnv = buildLocalResumeSmokeEnv(artifactRoot, {
			localResumeEnv: "off",
			baseEnv: { ...process.env, PI_CURSOR_LOCAL_RESUME: "1" },
		});
		expect(optOutEnv["PI_CURSOR_LOCAL_RESUME"]).toBe("0");

		const bridgeEnv = buildLocalResumeSmokeEnv(artifactRoot, { bridge: true, exposeBuiltinTools: true });
		expect(bridgeEnv["PI_CURSOR_PI_TOOL_BRIDGE"]).toBe("1");
		expect(bridgeEnv["PI_CURSOR_EXPOSE_BUILTIN_TOOLS"]).toBe("1");
	});

	it("passes live prompts through Pi's interactive initial-message contract", () => {
		const prompt = "first line\nsecond line: ' \\\" & | ; $() <> `";
		const parsed = parsePiArgs([
			"--approve",
			"--cursor-no-fast",
			"--cursor-mode",
			"agent",
			"--model",
			"cursor/grok-4.6",
			"--session-dir",
			"C:\\smoke sessions",
			"--session-id",
			"platform-test",
			prompt,
		]);
		expect(parsed.unknownFlags.get("cursor-no-fast")).toBe(true);
		expect(parsed.unknownFlags.get("cursor-mode")).toBe("agent");
		expect(buildInitialMessage({ parsed }).initialMessage).toBe(prompt);
		expect(parsed.messages).toEqual([]);
	});

	it("keeps assistant final markers out of rendered live prompts", () => {
		for (const scenario of Object.values(SCENARIOS)) {
			if (
				typeof scenario.finalMarker !== "string" ||
				scenario.finalMarker.length === 0 ||
				typeof scenario.promptTemplate !== "string" ||
				scenario.promptTemplate.length === 0
			) {
				continue;
			}
			const promptScenario = { ...scenario, promptTemplate: scenario.promptTemplate };
			expect(renderPrompt(promptScenario)).not.toContain(scenario.finalMarker);
		}
	});

	it("preserves captured OSC-8 read labels and content across xterm rendering and HTML fallback", async ({
		onTestFinished,
	}) => {
		const captures = readHyperlinkCaptures();
		for (const { lane, ansi } of captures) {
			const term = new Terminal({ cols: 150, rows: 45, allowProposedApi: true });
			try {
				const split = ansi.indexOf("\x1b\\") + 1;
				await writeTerm(term, ansi.slice(0, split));
				await writeTerm(term, ansi.slice(split));
				const visible = required(term.buffer.active.getLine(0)).translateToString(true);
				expect(stripVTControlCharacters(ansi).trim()).toBe(visible.trim());
				const requiredCards = lane === "native" ? ["read"] : ["read", "bridge-read-success"];
				expect(assertRequiredCards(".", detectCards([visible]), requiredCards).every((check) => check.ok)).toBe(true);

				term.reset();
				await writeTerm(term, ansi.replaceAll("\x1b\\", "\x07"));
				expect(required(term.buffer.active.getLine(0)).translateToString(true)).toBe(visible);
			} finally {
				term.dispose();
			}
		}

		const firstCapture = required(captures[0]);
		const secondCapture = required(captures[1]);
		const content = `${firstCapture.ansi}  "name": "pi-cursor-sdk"\r\n${secondCapture.ansi}ENOENT: no such file\r\n`;
		expect(stripVTControlCharacters(content)).toContain('"name": "pi-cursor-sdk"');
		const term = new Terminal({ cols: 150, rows: 45, allowProposedApi: true });
		try {
			await writeTerm(term, content);
			const lines = Array.from(
				{ length: term.buffer.active.length },
				(_, index) => term.buffer.active.getLine(index)?.translateToString(true) ?? "",
			);
			expect(lines.some((line) => line.includes('"name": "pi-cursor-sdk"'))).toBe(true);
			expect(
				assertRequiredCards(".", detectCards(lines), ["read", "bridge-read-success", "bridge-read-failure"]).every(
					(check) => check.ok,
				),
			).toBe(true);
		} finally {
			term.dispose();
		}

		const root = mkdtempSync(join(tmpdir(), "platform-osc8-capture-"));
		onTestFinished(() => rmSync(root, { recursive: true, force: true }));
		const rawPath = join(root, "terminal.ansi");
		const htmlPath = join(root, "terminal.html");
		writeFileSync(rawPath, firstCapture.ansi);
		await renderHTML(rawPath, htmlPath);
		const html = readFileSync(htmlPath, "utf8");
		const fallbackMatch = /const fallbackText = (.*);/.exec(html);
		const fallback: unknown = JSON.parse(required(fallbackMatch?.[1], "Expected fallbackText JSON in HTML"));
		expect(fallback).toBe(stripVTControlCharacters(firstCapture.ansi));
	});

	it("keeps card and bundle evidence checks strict against prompt and path false positives", () => {
		expect(detectCards(["1. call pi__read on ./package.json", "2. grep ./README.md", "read ./other.json"])).toEqual([]);

		const rendered = detectCards([
			"read /workspace/pi-cursor-sdk/package.json",
			"grep /pi-cursor-sdk/ in C:/workspace/README.md",
			"bridge visual smoke",
			"ENOENT: no such file or directory",
			"cursor:local · fast:off · http1",
			"grok-4.6",
		]);
		expect(
			assertRequiredCards(".", rendered, [
				"bridge-read-success",
				"grep",
				"bridge-shell-success",
				"bridge-read-failure",
				"http1-status",
				"footer-status",
			]).every((check) => check.ok),
		).toBe(true);

		for (const wrappedLines of [
			["read /workspace/very-long-test-workspace/package.js", "on"],
			["read /workspace/very-long-test-workspace/package.j", "son"],
		]) {
			expect(
				assertRequiredCards(".", detectCards(wrappedLines), ["bridge-read-success"]).every((check) => check.ok),
			).toBe(true);
		}
		expect(
			assertRequiredCards(".", detectCards(["read package.json · local file preview"]), ["read"]).every(
				(check) => check.ok,
			),
		).toBe(true);

		expect(isSafePlatformBundlePath("/tmp/platform-smoke-suite", "../outside.txt")).toBe(false);
		expect(isSafePlatformBundlePath("/tmp/platform-smoke-suite", "/tmp/outside.txt")).toBe(false);
		expect(isSafePlatformBundlePath("/tmp/platform-smoke-suite", "artifacts/terminal.txt")).toBe(true);
	});

	it("prunes old platform smoke run artifacts without touching recent or non-run directories", ({ onTestFinished }) => {
		const root = mkdtempSync(join(tmpdir(), "platform-smoke-prune-test-"));
		onTestFinished(() => rmSync(root, { recursive: true, force: true }));
		const nowMs = 2_000_000_000_000;
		const hourMs = 60 * 60 * 1000;
		const runDir = (ageHours: number, suffix: string) => {
			const dir = join(root, `run-${nowMs - ageHours * hourMs}-${suffix}`);
			mkdirSync(dir, { recursive: true });
			return dir;
		};
		const staleByAge = runDir(24 * 20, "staleage");
		const staleByCount = runDir(24 * 5, "stalecount");
		const keepOlder = runDir(24 * 4, "keepolder");
		const keepNewest = runDir(24 * 3, "keepnewest");
		const keepRecent = runDir(1, "keeprecent");
		const ignored = join(root, "manual-notes");
		mkdirSync(ignored);

		const pruned = prunePlatformSmokeArtifacts(
			root,
			{ maxRunDirs: 3, maxAgeDays: 14, preserveRecentHours: 24 },
			{ nowMs },
		);
		expect(pruned.removed.map((entry) => basename(entry))).toEqual(
			expect.arrayContaining([basename(staleByAge), basename(staleByCount)]),
		);
		expect(existsSync(staleByAge)).toBe(false);
		expect(existsSync(staleByCount)).toBe(false);
		expect(existsSync(keepOlder)).toBe(true);
		expect(existsSync(keepNewest)).toBe(true);
		expect(existsSync(keepRecent)).toBe(true);
		expect(existsSync(ignored)).toBe(true);
	});

	it("writes an agent-readable latest platform smoke artifact index", ({ onTestFinished }) => {
		const root = mkdtempSync(join(tmpdir(), "platform-smoke-latest-test-"));
		onTestFinished(() => rmSync(root, { recursive: true, force: true }));
		const suiteDir = join(root, "run-2000-abc123", "macos", "cursor-native-visual-matrix");
		mkdirSync(join(suiteDir, "artifacts"), { recursive: true });
		mkdirSync(join(suiteDir, "cursor-sdk-events", "sessions", "s1"), { recursive: true });
		mkdirSync(join(suiteDir, "local-resume-evidence"), { recursive: true });
		writeFileSync(join(suiteDir, "target.json"), JSON.stringify({ targetName: "macos", runId: "run-2000-abc123" }));
		writeFileSync(join(suiteDir, "suite.json"), JSON.stringify({ suiteName: "cursor-native-visual-matrix" }));
		writeFileSync(
			join(suiteDir, "summary.json"),
			JSON.stringify({ ok: false, target: "macos", suite: "cursor-native-visual-matrix" }),
		);
		writeFileSync(join(suiteDir, "assertions.json"), JSON.stringify({ ok: false }));
		writeFileSync(join(suiteDir, "failures.md"), "failed\n");
		writeFileSync(join(suiteDir, "artifact-manifest.json"), "{}\n");
		writeFileSync(join(suiteDir, "artifacts", "terminal.html"), "<html></html>");
		writeFileSync(join(suiteDir, "artifacts", "terminal.full.png"), "png");
		writeFileSync(join(suiteDir, "artifacts", "visual-evidence.json"), "{}\n");
		writeFileSync(join(suiteDir, "artifacts", "session.jsonl"), "{}\n");
		writeFileSync(join(suiteDir, "cursor-sdk-events", "sessions", "s1", "session.json"), "{}\n");
		writeFileSync(join(suiteDir, "local-resume-evidence.json"), "{}\n");
		writeFileSync(join(suiteDir, "local-resume-evidence", "runtime-launches.jsonl"), "{}\n");

		const latest = writeLatestPlatformSmokeIndex(
			{ artifactRoot: root },
			[{ targetName: "macos", result: { ok: false, results: [{ ok: false, suiteDir }] } }],
			{
				startedAt: "start",
				finishedAt: "finish",
				command: { targets: ["macos"], suites: ["cursor-native-visual-matrix"] },
			},
		);
		expect(latest.path.endsWith("latest.json")).toBe(true);
		expect(latest.index.runId).toBe("run-2000-abc123");
		expect(latest.index.startedAt).toBe("start");
		expect(latest.index.finishedAt).toBe("finish");
		const suitePaths = required(latest.index.targets[0]?.suites[0]?.paths);
		expect(suitePaths.terminalHtml?.endsWith("terminal.html")).toBe(true);
		expect(suitePaths.providerDebugArtifacts).toHaveLength(1);
		expect(suitePaths.providerDebugArtifactCount).toBe(1);
		expect(suitePaths.localResumeEvidence?.endsWith("local-resume-evidence.json")).toBe(true);
		expect(suitePaths.localResumeRuntimeLaunches?.endsWith("runtime-launches.jsonl")).toBe(true);

		const evidence = required(platformSmokeSuiteEvidence({ ok: false, suiteDir }, root));
		expect(evidence.paths.failures?.endsWith("failures.md")).toBe(true);

		const errorLatest = writeLatestPlatformSmokeIndex(
			{ artifactRoot: root },
			[{ targetName: "ubuntu", result: { ok: false, error: "boom" } }],
			{},
		);
		expect(errorLatest.index.targets[0]?.error).toBe("boom");
	});

	it("fails suite artifacts when required manifests are missing", ({ onTestFinished }) => {
		const root = mkdtempSync(join(tmpdir(), "platform-smoke-manifest-test-"));
		onTestFinished(() => rmSync(root, { recursive: true, force: true }));
		const suiteDir = join(root, "suite");
		mkdirSync(suiteDir, { recursive: true });
		writeFileSync(join(suiteDir, "present.txt"), "ok");

		const finalized = finalizeSuiteArtifacts(
			suiteDir,
			[{ id: "base-ok", fn: () => true }],
			{ target: "unit", suite: "manifest", exitCode: 0, elapsedMs: 1 },
			["summary.json", "assertions.json", "present.txt", "missing.txt"],
		);
		expect(finalized.assertions.ok).toBe(false);
		expect(finalized.manifest.missing).toContain("missing.txt");
	});

	it("requires platform final markers in the last non-empty assistant text part", () => {
		const content = [
			{ type: "text", text: "LIVE TEST PASS only appeared in progress\n" },
			{ type: "thinking", thinking: "tool metadata" },
			{ type: "text", text: "   \n" },
			{ type: "text", text: "actual final report" },
		];
		const raw = `${JSON.stringify({ message: { role: "assistant", content } })}\n`;
		const abortRaw = `${JSON.stringify({
			message: {
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "wait for the tool to complete" },
					{ type: "text", text: "aborting now" },
				],
			},
		})}\n`;

		expect(extractContentText(content)).toContain("LIVE TEST PASS");
		expect(extractFinalTextContent(content)).toBe("actual final report");
		expect(jsonlHasAssistantFinalTextMarker(raw, "LIVE TEST PASS")).toBe(false);
		expect(hasAbortSuccessClaim(abortRaw)).toBe(false);
	});

	it("asserts rendered visual evidence patterns from output lines rather than prompt text", () => {
		const positive = findVisualEvidenceItems(
			["read ./package.json", "native shell failure"],
			[
				{ id: "read", pattern: "^\\s*read \\./package\\.json" },
				{ id: "failure", pattern: "^\\s*native shell failure\\s*$" },
			],
		);
		expect(positive.every((item) => item.ok)).toBe(true);

		const promptOnly = findVisualEvidenceItems(
			["1. call pi__read on ./package.json"],
			[{ id: "read", pattern: "^\\s*read \\./package\\.json" }],
		);
		expect(promptOnly[0]?.ok).toBe(false);

		const wrapped = findVisualEvidenceItems(
			["read /workspace/very-long-test-workspace/package.j", "son"],
			[
				{
					id: "read",
					pattern: "^\\s*read \\./package\\.json",
					wrappedPattern: "^\\s*read\\s+.*[\\\\/]package\\.(?:json|js\\s+on|j\\s*son)\\s*$",
				},
			],
		);
		expect(wrapped[0]?.ok).toBe(true);

		const nativeScenario = required(getScenario("cursor-native-visual-matrix"));
		const nativeReadSpec = required(
			nativeScenario.visualEvidence?.find((item) => item["id"] === "native-read-package"),
		);
		const localPreview = findVisualEvidenceItems(["read package.json · local file preview"], [nativeReadSpec]);
		expect(localPreview[0]?.ok).toBe(true);
	});

	it("classifies every Cursor tool presentation surface in the documented platform visual matrix", () => {
		const doc = readFileSync("docs/platform-smoke-implementation.md", "utf8");
		const section = doc.slice(
			doc.indexOf("## Registry visual classification"),
			doc.indexOf("## Platform command rendering"),
		);
		const lists = section.split(
			/^(?:Required deterministic cards|Excluded from release visual matrix with required rationale):$/m,
		);
		expect(lists).toHaveLength(3);
		const bullets = (list = "") => list.match(/^- .+$/gm) ?? [];
		const requiredNames = bullets(lists[1]).map((line) => /`(\w+)`/.exec(line)?.[1]);
		const excludedNames = bullets(lists[2]).map((line) => /^- `(\w+)`: \S/.exec(line)?.[1]);
		expect(new Set([...requiredNames, ...excludedNames])).toEqual(new Set(CURSOR_REPLAY_SOURCE_TOOL_NAMES));
	});
});
