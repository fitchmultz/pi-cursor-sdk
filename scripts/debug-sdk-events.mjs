#!/usr/bin/env node
/** @import { SDKAgent, SettingSource } from "@cursor/sdk" */
/** @import {
	CursorDebugSdkEventsArgs,
	CursorSdkEventDebugSummary,
	CursorSdkEventJsonlSink,
	CursorSdkEventTimingSnapshot,
} from "./debug-sdk-events.d.mts" */
/**
 * Maintainer-only Cursor SDK event capture probe.
 * Captures timestamped run.stream(), onDelta, and onStep surfaces for one run.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	apiKeySecretsFromProcess,
	commonProbeFlags,
	defaultApiKeyFromEnv,
	defaultSettingSourcesFromEnv,
	defaultTimestampedDir,
	parseArgv,
	requireApiKey,
} from "./lib/cursor-cli-args.mjs";
import { createScriptFail } from "./lib/cursor-script-fail.mjs";
import { installCursorSdkOutputFilter, suppressCursorSdkOutput } from "./lib/cursor-sdk-output-filter.mjs";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));

const ARTIFACTS = {
	metadata: "metadata.json",
	streamEvents: "stream-events.jsonl",
	onDelta: "on-delta.jsonl",
	onStep: "on-step.jsonl",
	waitResult: "wait-result.json",
	conversation: "conversation.json",
	summary: "summary.json",
};

const DEFAULT_MODEL = "grok-4.6";
const RAW_ARTIFACT_WARNING =
	"Raw artifact files may contain local paths, project text, tool args/results, or secrets from the workspace. Do not commit or share them.";
/** @type {ReadonlySet<string>} */
const VALID_SETTING_SOURCES = new Set(["project", "user", "team", "mdm", "plugins", "all"]);

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {string} packagePath
 * @returns {string}
 */
function readPackageVersion(packagePath) {
	/** @type {unknown} */
	const parsed = JSON.parse(readFileSync(packagePath, "utf8"));
	return isRecord(parsed) && typeof parsed["version"] === "string" ? parsed["version"] : "unknown";
}

const packageVersion = readPackageVersion(join(root, "package.json"));

/**
 * @returns {string}
 */
function readSdkVersion() {
	try {
		const sdkEntry = require.resolve("@cursor/sdk");
		const sdkPackagePath = join(dirname(sdkEntry), "../../package.json");
		return readPackageVersion(sdkPackagePath);
	} catch {
		return "unknown";
	}
}

/**
 * @param {string} artifactDir
 * @param {keyof typeof ARTIFACTS} name
 * @returns {string}
 */
function artifactPath(artifactDir, name) {
	return join(artifactDir, ARTIFACTS[name]);
}

function printHelp() {
	console.log(`Capture timestamped Cursor SDK event timelines for one local run.

Usage:
  CURSOR_API_KEY=... npm run debug:sdk-events -- [options]
  node scripts/debug-sdk-events.mjs [options]

Options:
  --cwd <path>                 Agent working directory. Default: process.cwd().
  --model <id>                 Cursor model id. Default: ${DEFAULT_MODEL}.
  --prompt <text>              Required user prompt for the run.
  --out <dir>                  Artifact directory. Default: /tmp/pi-cursor-sdk-sdk-events-<timestamp>.
  --setting-sources <value>    Comma-separated Cursor setting sources, or all/none.
                               Default: PI_CURSOR_SETTING_SOURCES env, otherwise all.
  --include-conversation       Also capture run.conversation() when supported.
  --api-key <key>              Cursor API key. Prefer CURSOR_API_KEY to avoid shell history.
  -h, --help                   Show this help.

Stdout:
  Prints artifact paths and summary counts only. Raw payloads stay on disk under:
  ${ARTIFACTS.streamEvents} (run.stream()), ${ARTIFACTS.onDelta} (onDelta), ${ARTIFACTS.onStep} (onStep).

Exit codes:
  0  capture completed
  1  invalid arguments, missing auth, or Cursor SDK failure

Safety:
  - Never prints CURSOR_API_KEY or --api-key values.
  - Default artifact root is outside the repo (/tmp/...).
  - ${RAW_ARTIFACT_WARNING}
  - Verify Cursor SDK behavior against the installed @cursor/sdk package and/or
    https://cursor.com/docs/sdk/typescript before drawing integration conclusions.`);
}

/** @type {(message: string, secrets?: string | string[]) => never} */
const fail = createScriptFail("debug-sdk-events");

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {CursorDebugSdkEventsArgs}
 */
export function parseDebugSdkEventsArgs(argv, env = process.env) {
	const includeConversation = argv.includes("--include-conversation");
	const filteredArgv = argv.filter((arg) => arg !== "--include-conversation");
	/** @type {Omit<CursorDebugSdkEventsArgs, "help">} */
	const defaults = {
		cwd: process.cwd(),
		model: DEFAULT_MODEL,
		settingSources: defaultSettingSourcesFromEnv(env),
		includeConversation,
	};
	const apiKey = defaultApiKeyFromEnv(env);
	if (apiKey !== undefined) {
		defaults.apiKey = apiKey;
	}
	return parseArgv(filteredArgv, {
		defaults,
		flags: {
			cwd: commonProbeFlags.cwd,
			model: commonProbeFlags.model,
			prompt: commonProbeFlags.prompt,
			out: commonProbeFlags.out,
			apiKey: commonProbeFlags.apiKey,
			settingSources: commonProbeFlags.settingSources,
		},
		fail,
	});
}

/**
 * @returns {string}
 */
function defaultOutDir() {
	return defaultTimestampedDir("pi-cursor-sdk-sdk-events");
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function eventType(value) {
	if (isRecord(value) && typeof value["type"] === "string") {
		return value["type"];
	}
	return "unknown";
}

/**
 * @param {string} value
 * @returns {value is SettingSource}
 */
function isSettingSource(value) {
	return VALID_SETTING_SOURCES.has(value);
}

/**
 * @param {readonly string[] | undefined} values
 * @returns {SettingSource[] | undefined}
 */
function toSettingSources(values) {
	if (values === undefined) {
		return;
	}
	return values.filter(isSettingSource);
}

/**
 * @returns {{
 *   eventCount: number;
 *   firstMs?: number | undefined;
 *   lastMs?: number | undefined;
 *   maxGapMs?: number | undefined;
 *   record: (elapsedMs: number) => void;
 *   snapshot: () => CursorSdkEventTimingSnapshot;
 * }}
 */
export function createTimingTracker() {
	return {
		eventCount: 0,
		/** @type {number | undefined} */
		firstMs: undefined,
		/** @type {number | undefined} */
		lastMs: undefined,
		/** @type {number | undefined} */
		maxGapMs: undefined,
		record(elapsedMs) {
			if (this.eventCount === 0) {
				this.firstMs = elapsedMs;
			} else {
				this.maxGapMs = Math.max(this.maxGapMs ?? 0, elapsedMs - (this.lastMs ?? elapsedMs));
			}
			this.eventCount += 1;
			this.lastMs = elapsedMs;
		},
		snapshot() {
			/** @type {CursorSdkEventTimingSnapshot} */
			const snapshot = { eventCount: this.eventCount };
			if (this.firstMs !== undefined) {
				snapshot.firstMs = this.firstMs;
			}
			if (this.lastMs !== undefined) {
				snapshot.lastMs = this.lastMs;
			}
			if (this.maxGapMs !== undefined) {
				snapshot.maxGapMs = this.maxGapMs;
			}
			return snapshot;
		},
	};
}

/**
 * @param {string} artifactDir
 * @param {number} startedAt
 * @returns {CursorSdkEventJsonlSink}
 */
export function createEventJsonlSink(artifactDir, startedAt) {
	const paths = {
		streamEvents: artifactPath(artifactDir, "streamEvents"),
		onDelta: artifactPath(artifactDir, "onDelta"),
		onStep: artifactPath(artifactDir, "onStep"),
	};
	for (const path of Object.values(paths)) {
		writeFileSync(path, "");
	}
	/** @type {{ stream: Record<string, number>; onDelta: Record<string, number>; onStep: Record<string, number> }} */
	const counts = {
		stream: {},
		onDelta: {},
		onStep: {},
	};
	const timing = {
		stream: createTimingTracker(),
		onDelta: createTimingTracker(),
		onStep: createTimingTracker(),
	};

	/**
	 * @param {"streamEvents" | "onDelta" | "onStep"} pathKey
	 * @param {"stream" | "onDelta" | "onStep"} countKey
	 * @param {"event" | "update" | "step"} recordKey
	 * @param {unknown} value
	 * @returns {Record<string, unknown>}
	 */
	function append(pathKey, countKey, recordKey, value) {
		const elapsedMs = Date.now() - startedAt;
		/** @type {Record<string, unknown>} */
		const record = {
			ts: new Date().toISOString(),
			elapsedMs,
			[recordKey]: value,
		};
		appendFileSync(paths[pathKey], `${JSON.stringify(record)}\n`);
		const type = eventType(value);
		counts[countKey][type] = (counts[countKey][type] ?? 0) + 1;
		timing[countKey].record(elapsedMs);
		return record;
	}

	return {
		appendStream: (event) => append("streamEvents", "stream", "event", event),
		appendDelta: (update) => append("onDelta", "onDelta", "update", update),
		appendStep: (step) => append("onStep", "onStep", "step", step),
		getSummaryState() {
			return {
				counts: {
					stream: { ...counts.stream },
					onDelta: { ...counts.onDelta },
					onStep: { ...counts.onStep },
				},
				timing: {
					stream: timing.stream.snapshot(),
					onDelta: timing.onDelta.snapshot(),
					onStep: timing.onStep.snapshot(),
				},
			};
		},
		close() {
			return Promise.resolve();
		},
	};
}

/**
 * @param {unknown} conversation
 * @returns {{ turnCount: number } | Record<string, unknown> | string | undefined}
 */
function summarizeConversation(conversation) {
	if (conversation === undefined || conversation === null) {
		return;
	}
	if (Array.isArray(conversation)) {
		return { turnCount: conversation.length };
	}
	if (isRecord(conversation) || (typeof conversation === "string" && conversation.length > 0)) {
		return conversation;
	}
	return;
}

/**
 * @param {{
 *   artifactDir: string;
 *   counts: CursorSdkEventDebugSummary["counts"];
 *   timing: CursorSdkEventDebugSummary["timing"];
 *   waitResult?: { status: string; durationMs: number; result?: string | undefined } | undefined;
 *   conversation?: unknown;
 *   includeConversation: boolean;
 * }} input
 * @returns {CursorSdkEventDebugSummary}
 */
export function buildSummary({ artifactDir, counts, timing, waitResult, conversation, includeConversation }) {
	/** @type {CursorSdkEventDebugSummary["files"]} */
	const files = {
		metadata: artifactPath(artifactDir, "metadata"),
		streamEvents: artifactPath(artifactDir, "streamEvents"),
		onDelta: artifactPath(artifactDir, "onDelta"),
		onStep: artifactPath(artifactDir, "onStep"),
		waitResult: artifactPath(artifactDir, "waitResult"),
	};
	if (includeConversation) {
		files.conversation = artifactPath(artifactDir, "conversation");
	}
	/** @type {CursorSdkEventDebugSummary} */
	const summary = {
		artifactDir,
		files,
		counts,
		timing,
		warnings: [RAW_ARTIFACT_WARNING],
	};
	if (waitResult !== undefined) {
		summary.wait = {
			status: waitResult.status,
			durationMs: waitResult.durationMs,
			hasResultText: waitResult.result !== undefined && waitResult.result.trim() !== "",
		};
	}
	const summarizedConversation = summarizeConversation(conversation);
	if (summarizedConversation !== undefined) {
		summary.conversation = summarizedConversation;
	}
	return summary;
}

/**
 * @param {CursorSdkEventDebugSummary} summary
 * @returns {void}
 */
function printStdoutSummary(summary) {
	console.log(JSON.stringify(summary, null, 2));
}

/**
 * @param {CursorDebugSdkEventsArgs} args
 * @param {string} prompt
 * @param {string} apiKey
 * @returns {Promise<void>}
 */
async function captureEvents(args, prompt, apiKey) {
	const artifactDir = args.out ?? defaultOutDir();
	mkdirSync(artifactDir, { recursive: true });
	const startedAt = Date.now();
	const metadata = {
		capturedAt: new Date(startedAt).toISOString(),
		cwd: args.cwd,
		model: args.model,
		settingSources: args.settingSources ?? null,
		prompt,
		packageVersion,
		sdkVersion: readSdkVersion(),
		includeConversation: args.includeConversation,
		warnings: [RAW_ARTIFACT_WARNING],
	};
	writeFileSync(artifactPath(artifactDir, "metadata"), `${JSON.stringify(metadata, null, 2)}\n`);

	const restoreOutputFilter = installCursorSdkOutputFilter();
	const eventSink = createEventJsonlSink(artifactDir, startedAt);
	/** @type {SDKAgent | undefined} */
	let agent;
	try {
		const { Agent } = await suppressCursorSdkOutput(() => import("@cursor/sdk"));
		const settingSources = toSettingSources(args.settingSources);
		agent = await suppressCursorSdkOutput(() =>
			Agent.create({
				apiKey,
				model: { id: args.model },
				local: settingSources !== undefined ? { cwd: args.cwd, settingSources } : { cwd: args.cwd },
			}),
		);
		const activeAgent = agent;

		const run = await suppressCursorSdkOutput(() =>
			activeAgent.send(
				{ text: prompt },
				{
					onDelta: ({ update }) => {
						eventSink.appendDelta(update);
					},
					onStep: ({ step }) => {
						eventSink.appendStep(step);
					},
				},
			),
		);

		await suppressCursorSdkOutput(async () => {
			for await (const event of run.stream()) {
				eventSink.appendStream(event);
			}
		});

		const waitResult = await suppressCursorSdkOutput(() => run.wait());
		writeFileSync(artifactPath(artifactDir, "waitResult"), `${JSON.stringify(waitResult, null, 2)}\n`);

		/** @type {unknown} */
		let conversation;
		if (args.includeConversation) {
			if (run.supports("conversation")) {
				conversation = await suppressCursorSdkOutput(() => run.conversation());
			} else {
				conversation = {
					skipped: true,
					reason: run.unsupportedReason("conversation") ?? "conversation unsupported",
				};
			}
			writeFileSync(artifactPath(artifactDir, "conversation"), `${JSON.stringify(conversation, null, 2)}\n`);
		}

		const summary = buildSummary({
			artifactDir,
			...eventSink.getSummaryState(),
			waitResult: {
				status: waitResult.status,
				durationMs: waitResult.durationMs ?? Date.now() - startedAt,
				...(waitResult.result !== undefined ? { result: waitResult.result } : {}),
			},
			conversation,
			includeConversation: args.includeConversation,
		});
		writeFileSync(artifactPath(artifactDir, "summary"), `${JSON.stringify(summary, null, 2)}\n`);
		printStdoutSummary(summary);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		fail(message, [apiKey]);
	} finally {
		await eventSink.close().catch(() => undefined);
		try {
			agent?.close();
		} finally {
			restoreOutputFilter();
		}
	}
}

/**
 * @param {string[]} [argv]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<void>}
 */
async function main(argv = process.argv.slice(2), env = process.env) {
	const args = parseDebugSdkEventsArgs(argv, env);
	if (args.help) {
		printHelp();
		process.exit(0);
	}
	const prompt = args.prompt;
	if (prompt === undefined || prompt.trim() === "") {
		fail("--prompt is required");
	}
	const apiKey = requireApiKey(args, env, fail);
	args.apiKey = apiKey;
	await captureEvents(args, prompt, apiKey);
}

if (import.meta.main) {
	main().catch((/** @type {unknown} */ error) => {
		const message = error instanceof Error ? error.message : String(error);
		fail(
			message,
			apiKeySecretsFromProcess().filter((secret) => secret !== undefined),
		);
	});
}
