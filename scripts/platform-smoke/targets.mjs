/**
 * Target runner — real suite execution, artifact writing, and fail-through.
 *
 * Each target session: warmup → run suites → artifacts → stop.
 * Live suites execute real Cursor-backed PTY runs and fail through with artifacts.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { scanArtifactSecrets } from "./artifact-secrets.mjs";
import { resolve } from "node:path";

import {
	createSuiteDir,
	extractPlatformArtifactBundle,
	writeCommand,
	writeExitCode,
	scanArtifacts,
	scanForSecrets,
} from "./artifacts.mjs";

import { getScenario } from "./scenarios.mjs";
import { warmupLease } from "./crabbox-runner.mjs";
import { renderAll } from "./render-ansi.mjs";
import { assertRequiredCards } from "./card-detect.mjs";
import { collectVisualEvidence } from "./visual-evidence.mjs";
/** @import {SmokeConfig,CommandResult} from "./crabbox-runner.mjs" */
/** @import {LeaseSession} from "./target-runtime.mjs" */
/** @typedef {NonNullable<ReturnType<typeof getScenario>>} Scenario */
import {
	collectJsonlToolResults,
	matchesJsonlResult,
	extractFinalTextContent,
	isList,
	isRecord,
	jsonlMessages,
	jsonlRecords,
	loadJsonRecord,
	nonEmpty,
} from "./jsonl-text.mjs";
import { executeLocalResumeSuite } from "./local-resume-runner.mjs";
import { LOCAL_RESUME_SUITE_BY_NAME } from "./local-resume-suites.mjs";
import { executePlatformBuild } from "./platform-build-suite.mjs";
import {
	bundleExtractedCheck,
	failSuite,
	failWarmup,
	fetchPlatformArtifactBundle,
	finalizeSuiteArtifacts,
	runOnLeaseWithTransientRetry,
	stopAfterSuiteError,
	stopLeaseCheck,
	stopOwnedLease,
	withTargetLease,
	writeStopLeaseArtifacts,
	writeSuiteRunArtifacts,
} from "./target-runtime.mjs";

function makeRunId() {
	return `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * @param {SmokeConfig} config
 * @param {string} targetName
 * @param {string} leaseId
 * @param {CommandResult} stopResult
 */
export function createLeaseCleanupResult(config, targetName, leaseId, stopResult, runId = makeRunId()) {
	const suiteName = "lease-cleanup";
	const suiteDir = createSuiteDir(config.artifactRoot, runId, targetName, suiteName);
	writeFileSync(
		resolve(suiteDir, "target.json"),
		JSON.stringify(
			{
				targetName,
				platform: "posix",
				slug: `${config.packageName ?? "pi-cursor-sdk"}-${targetName}`,
				runId,
				writtenAt: new Date().toISOString(),
			},
			null,
			2,
		),
	);
	writeFileSync(
		resolve(suiteDir, "suite.json"),
		JSON.stringify(
			{
				suiteName,
				leaseId,
				writtenAt: new Date().toISOString(),
			},
			null,
			2,
		),
	);
	writeCommand(suiteDir, `crabbox stop ${targetName} --id ${leaseId}`);
	writeExitCode(suiteDir, stopResult.code, stopResult.signal);
	writeStopLeaseArtifacts(suiteDir, stopResult);
	const { assertions } = finalizeSuiteArtifacts(
		suiteDir,
		[stopLeaseCheck(stopResult)],
		{ target: targetName, suite: suiteName, exitCode: stopResult.code, signal: stopResult.signal, elapsedMs: 0 },
		[
			"summary.json",
			"target.json",
			"suite.json",
			"command.txt",
			"exit-code.txt",
			"crabbox.stop.stdout.txt",
			"crabbox.stop.stderr.txt",
			"crabbox.stop.exit-code.txt",
			"assertions.json",
		],
	);
	return { ok: assertions.ok, suiteDir, assertions };
}

/**
 * Execute a single suite on a target.
 * Returns { ok, suiteDir, assertions }.
 * Unexpected command or artifact errors propagate after owned-lease cleanup.
 */
/**
 * @param {SmokeConfig} config
 * @param {string} targetName
 * @param {string} suiteName
 * @param {LeaseSession} [leaseSession]
 */
export async function runTargetSuite(config, targetName, suiteName, leaseSession) {
	const scenario = getScenario(suiteName);
	const runId = leaseSession?.runId ?? makeRunId();
	const suiteDir = createSuiteDir(config.artifactRoot, runId, targetName, suiteName);
	const slug = `${config.packageName ?? "pi-cursor-sdk"}-${targetName}`;

	console.log(`\n── [${targetName}] ${suiteName} ──`);
	console.log(`  runId: ${runId}`);
	console.log(`  suiteDir: ${suiteDir}`);

	// Write metadata
	writeFileSync(
		resolve(suiteDir, "target.json"),
		JSON.stringify(
			{
				targetName,
				platform: "posix",
				slug,
				runId,
				writtenAt: new Date().toISOString(),
			},
			null,
			2,
		),
	);

	writeFileSync(
		resolve(suiteDir, "suite.json"),
		JSON.stringify(
			{
				suiteName,
				cursorCalls: scenario?.cursorCalls ?? 0,
				writtenAt: new Date().toISOString(),
			},
			null,
			2,
		),
	);

	if (!scenario) {
		const result = failSuite(suiteDir, targetName, suiteName, `unknown suite: ${suiteName}`);
		result.ok = false;
		return result;
	}

	if (LOCAL_RESUME_SUITE_BY_NAME.has(suiteName)) {
		return await executeLocalResumeSuite(config, targetName, suiteName, suiteDir, slug, leaseSession);
	}

	// Route to suite-specific executor
	switch (suiteName) {
		case "platform-build":
			return await executePlatformBuild(config, targetName, suiteDir, slug, leaseSession);
		case "cursor-native-visual-matrix":
		case "cursor-http1-live":
		case "cursor-bridge-visual-matrix":
		case "cursor-abort-cleanup":
			return await executeLiveSuite(config, targetName, suiteName, suiteDir, slug, leaseSession);
		default:
			return failSuite(suiteDir, targetName, suiteName, `unknown suite: ${suiteName}`);
	}
}

/**
 * Execute a target session: warm once, sync once, run suites fail-fast, stop once.
 * Focused checks select one suite; this path owns the optional comprehensive run.
 * The stop is recorded in a lease-cleanup result, also when a suite throws; the suite error then
 * propagates, combined with any stop or recording failure (see stopAfterSuiteError).
 */
/**
 * @param {SmokeConfig} config
 * @param {string} targetName
 * @param {string[]} suiteNames
 */
export async function runTargetSuites(config, targetName, suiteNames) {
	const slug = `${config.packageName ?? "pi-cursor-sdk"}-${targetName}`;
	const runId = makeRunId();
	console.log(`  targetRunId: ${runId}`);
	console.log(`  warmup ${targetName}...`);
	const warmup = await warmupLease(targetName, slug, config);
	if (!warmup.ok) {
		const suiteName = suiteNames[0] ?? "platform-build";
		const suiteDir = createSuiteDir(config.artifactRoot, runId, targetName, suiteName);
		writeFileSync(
			resolve(suiteDir, "target.json"),
			JSON.stringify(
				{
					targetName,
					platform: "posix",
					slug,
					runId,
					writtenAt: new Date().toISOString(),
				},
				null,
				2,
			),
		);
		writeFileSync(
			resolve(suiteDir, "suite.json"),
			JSON.stringify(
				{
					suiteName,
					writtenAt: new Date().toISOString(),
				},
				null,
				2,
			),
		);
		return { ok: false, results: [failWarmup(suiteDir, targetName, suiteName, warmup)] };
	}

	/** @type {ReturnType<typeof failSuite>[]} */
	const results = [];
	let sync = true;
	const livePrepDir = `.platform-smoke-runs/live-prep-${Date.now()}-${targetName}`;
	const stop = () =>
		stopOwnedLease(targetName, warmup.leaseId, config, (stopResult) => {
			results.push(createLeaseCleanupResult(config, targetName, warmup.leaseId, stopResult, runId));
		});
	try {
		for (const suiteName of suiteNames) {
			config.signal?.throwIfAborted();
			console.log(`  Suite: ${suiteName}`);
			const result = await runTargetSuite(config, targetName, suiteName, { ...warmup, sync, livePrepDir, runId });
			results.push(result);
			sync = false;
			if (!result.ok) {
				break;
			}
		}
	} catch (suiteError) {
		const failure = await stopAfterSuiteError(suiteError, warmup.leaseId, stop);
		if (failure instanceof SuppressedError) {
			throw failure;
		}
		throw suiteError;
	}
	await stop();
	return { ok: results.every((result) => result.ok), results };
}

/**
 * @param {SmokeConfig} config
 * @param {string} targetName
 * @param {string} suiteName
 * @param {string} suiteDir
 * @param {string} slug
 * @param {LeaseSession} [leaseSession]
 */
async function executeLiveSuite(config, targetName, suiteName, suiteDir, slug, leaseSession) {
	const scenario = getScenario(suiteName);
	if (!scenario) {
		return failSuite(suiteDir, targetName, suiteName, `unknown suite: ${suiteName}`);
	}
	const startedAt = Date.now();
	const command = buildLiveSuiteCommand(config, targetName, suiteName, leaseSession?.livePrepDir);
	writeCommand(suiteDir, command);
	const leased = await withTargetLease(
		{ config, targetName, suiteName, suiteDir, slug, leaseSession },
		async (lease) => {
			console.log(`  executing live suite on ${targetName}...`);
			const result = await runOnLeaseWithTransientRetry(suiteDir, targetName, lease.leaseId, command, {
				shell: true,
				timeout: 900_000,
				allowEnv: ["CURSOR_API_KEY"],
				sync: leaseSession?.sync,
				config,
			});
			const bundleTransport = await fetchPlatformArtifactBundle(targetName, lease.leaseId, result.stdout, config);
			if (!bundleTransport.ok) {
				result.stderr = `${result.stderr}\n[platform-smoke] ${bundleTransport.error}`.trim();
			}
			const elapsed = Date.now() - startedAt;
			writeSuiteRunArtifacts(suiteDir, result, startedAt, elapsed);
			return { result, bundleTransport, elapsed };
		},
	);
	if (!leased.ok) {
		return leased.warmupFailure;
	}
	const {
		value: { result, bundleTransport, elapsed },
		stopResult,
	} = leased;

	const bundle = extractPlatformArtifactBundle(suiteDir, bundleTransport.stdout);
	const liveArtifactDir = resolve(suiteDir, "artifacts");
	mkdirSync(liveArtifactDir, { recursive: true });
	const { terminalAnsi, terminalText, jsonlPath, jsonlRaw, renderResult, status, commandArgs } = await liveInputs(
		liveArtifactDir,
		targetName,
		suiteName,
		config,
	);
	const jsonlToolNames = collectJsonlToolNames(jsonlRaw);
	const jsonlResults = collectJsonlToolResults(jsonlRaw);
	const usageChecks = collectUsageChecks(jsonlRaw);
	writeFileSync(resolve(liveArtifactDir, "jsonl-tool-names.json"), JSON.stringify([...jsonlToolNames].sort(), null, 2));
	writeFileSync(resolve(liveArtifactDir, "jsonl-tool-results.json"), JSON.stringify(jsonlResults, null, 2));
	const sessionChecks = jsonlChecks(scenario, jsonlToolNames, jsonlResults);
	const bridgeDiagnostics = [
		...collectBridgeDiagnostics(terminalText),
		...collectBridgeDiagnosticFile(resolve(liveArtifactDir, "bridge-diagnostics.jsonl")),
	];
	writeFileSync(resolve(liveArtifactDir, "bridge-diagnostics.json"), JSON.stringify(bridgeDiagnostics, null, 2));
	const bridgeDiagnosticChecks = bridgeChecks(bridgeDiagnostics, scenario.requiredBridgeDiagnostics);
	const { visualEvidence, cardChecks, visualEvidenceResultChecks } = await visualChecks(
		scenario,
		liveArtifactDir,
		jsonlResults,
	);
	const violations = [
		...scanForSecrets(result.stdout + result.stderr + terminalText).map((violation) => ({
			file: "process-output",
			violation,
		})),
		...scanArtifactSecrets(jsonlPath, jsonlRaw).map((violation) => ({ file: "artifacts/session.jsonl", violation })),
		...bundle.violations,
		...scanArtifacts(suiteDir),
	];
	if (violations.length > 0) {
		writeFileSync(resolve(suiteDir, "redaction-violations.json"), JSON.stringify(violations, null, 2));
	}
	const providerDebugFiles = findFiles(resolve(suiteDir, "cursor-sdk-events"));

	/** @type {import("./assertions.mjs").Check[]} */
	const checks = [
		{ id: "live-exit-zero", fn: () => result.code === 0 },
		bundleExtractedCheck("bundle-extracted", bundle),
		{ id: "live-status-ok", fn: () => status?.["ok"] === true },
		{
			id: "cursor-no-fast",
			fn: () => commandArgs.includes("--cursor-no-fast"),
		},
		{
			id: "cursor-model",
			fn: () => commandArgs.includes(config.cursorModel),
		},
		{ id: "terminal-ansi", fn: () => existsSync(terminalAnsi) && readFileSync(terminalAnsi).length > 0 },
		{ id: "terminal-text", fn: () => terminalText.length > 0 },
		{ id: "terminal-html", fn: () => existsSync(resolve(liveArtifactDir, "terminal.html")) },
		{
			id: "terminal-png",
			fn: () => renderResult.pngOk && existsSync(resolve(liveArtifactDir, "terminal.final-viewport.png")),
		},
		{ id: "session-jsonl", fn: () => jsonlRaw.length > 0 },
		{
			id: "provider-debug-artifacts",
			fn: () => providerDebugFiles.some((file) => file.endsWith("session.json")) && providerDebugFiles.length > 1,
		},
		...(suiteName !== "cursor-abort-cleanup"
			? [{ id: "jsonl-usage-non-negative", fn: () => usageChecks.seen && usageChecks.nonNegative }]
			: []),
		{
			id: "final-marker",
			fn: () =>
				nonEmpty(scenario.finalMarker) ? status?.["observation"] === "evidence-observed" : status?.["ok"] === true,
			error: `live-status.json observation: ${nonEmpty(status?.["observation"]) ? status["observation"] : "not recorded"}`,
		},
		{
			id: "pi-exit",
			fn: () => isRecord(status?.["ptyExit"]) && status["ptyExit"]["kind"] === "exited",
			error: `live-status.json ptyExit: ${JSON.stringify(status?.["ptyExit"] ?? null)}`,
		},
		...(suiteName === "cursor-abort-cleanup"
			? [{ id: "abort-no-successful-answer", fn: () => !hasAbortSuccessClaim(jsonlRaw) }]
			: []),
		{ id: "no-secrets", fn: () => violations.length === 0 },
		...cardChecks.map((check) => ({ id: check.id, fn: () => check.ok })),
		...sessionChecks,
		...bridgeDiagnosticChecks,
		...visualEvidence.checks.map((check) => ({
			id: check.id,
			fn: () => check.ok,
			error: check.error,
		})),
		...visualEvidenceResultChecks,
	];
	if (stopResult) {
		checks.push(stopLeaseCheck(stopResult));
	}
	const expectedFiles = [
		"summary.json",
		"target.json",
		"suite.json",
		"command.txt",
		"exit-code.txt",
		"crabbox.stdout.txt",
		"crabbox.stderr.txt",
		"crabbox.timing.json",
		"assertions.json",
		"artifacts/terminal.ansi",
		"artifacts/terminal.txt",
		"artifacts/terminal.html",
		"artifacts/terminal.full.png",
		"artifacts/terminal.final-viewport.png",
		"artifacts/session.jsonl",
		"artifacts/live-status.json",
		"artifacts/cards/cards.json",
		"artifacts/cards/index.html",
		"artifacts/visual-evidence.json",
		"artifacts/jsonl-tool-results.json",
		"artifacts/bridge-diagnostics.json",
		"artifacts/bridge-diagnostics.jsonl",
	];
	if (suiteName === "cursor-abort-cleanup") {
		expectedFiles.push(
			"artifacts/abort-started.txt",
			"logs/process-before.stdout.txt",
			"logs/process-after.stdout.txt",
			"logs/leftover-process-check.stdout.txt",
		);
	}
	if (stopResult) {
		expectedFiles.push("crabbox.stop.stdout.txt", "crabbox.stop.stderr.txt", "crabbox.stop.exit-code.txt");
	}
	const { assertions } = finalizeSuiteArtifacts(
		suiteDir,
		checks,
		{
			target: targetName,
			suite: suiteName,
			exitCode: result.code,
			signal: result.signal,
			elapsedMs: elapsed,
		},
		expectedFiles,
	);
	console.log(`  ${assertions.ok ? "PASS" : "FAIL"} ${suiteName} on ${targetName} (${elapsed}ms)`);
	return { ok: assertions.ok, suiteDir, assertions };
}

/**
 * @param {string} liveArtifactDir
 * @param {string} targetName
 * @param {string} suiteName
 * @param {SmokeConfig} config
 */
async function liveInputs(liveArtifactDir, targetName, suiteName, config) {
	const terminalAnsi = resolve(liveArtifactDir, "terminal.ansi");
	const terminalTxt = resolve(liveArtifactDir, "terminal.txt");
	let renderResult = { pngOk: false };
	if (existsSync(terminalAnsi)) {
		renderResult = await renderAll(terminalAnsi, liveArtifactDir, {
			label: `${targetName}-${suiteName}`,
			model: config.cursorModel ?? "cursor/grok-4.6",
			mode: "agent",
			sessionId: `${targetName}-${suiteName}`,
		});
	}

	const statusPath = resolve(liveArtifactDir, "live-status.json");
	const status = loadJsonRecord(statusPath);
	const args = loadJsonRecord(resolve(liveArtifactDir, "pi-command.json"))?.["args"];
	const commandArgs = isList(args) ? args : [];
	const terminalText = existsSync(terminalTxt) ? readFileSync(terminalTxt, "utf8") : "";
	const jsonlPath = resolve(liveArtifactDir, "session.jsonl");
	const jsonlRaw = existsSync(jsonlPath) ? readFileSync(jsonlPath, "utf8") : "";
	return { terminalAnsi, terminalText, jsonlPath, jsonlRaw, renderResult, status, commandArgs };
}

/**
 * @param {SmokeConfig} config
 * @param {string} targetName
 * @param {string} suiteName
 * @param {string} [prepDir]
 */
function buildLiveSuiteCommand(config, targetName, suiteName, prepDir) {
	const model = config.cursorModel ?? "cursor/grok-4.6";
	const packageName = config.packageName ?? "pi-cursor-sdk";
	const prepArgs = prepDir !== undefined && prepDir.length > 0 ? ` --prep-dir ${shellQuote(prepDir)}` : "";

	return `node scripts/platform-smoke/live-suite-runner.mjs --suite ${shellQuote(suiteName)} --target ${shellQuote(targetName)} --model ${shellQuote(model)} --package-name ${shellQuote(packageName)}${prepArgs}`;
}

/**
 * @param {Record<string,unknown>[]} events
 * @param {Scenario["requiredBridgeDiagnostics"]} required
 */
function bridgeChecks(events, required) {
	if (required !== true && required !== "abort") {
		return [];
	}
	const checks = [
		{ id: "bridge-diagnostic-run-created", fn: () => events.some((event) => event["event"] === "run_created") },
		{ id: "bridge-diagnostic-tools-exposed", fn: () => events.some((event) => event["event"] === "tools_exposed") },
	];
	if (required === "abort") {
		checks.push(
			{
				id: "bridge-diagnostic-request-queued",
				fn: () => events.some((event) => event["event"] === "request_queued" && event["piToolName"] === "bash"),
			},
			{ id: "bridge-diagnostic-run-cancelled", fn: () => events.some((event) => event["event"] === "run_cancelled") },
			{
				id: "bridge-diagnostic-request-rejected",
				fn: () =>
					events.some(
						(event) =>
							event["event"] === "request_rejected" &&
							event["piToolName"] === "bash" &&
							event["rejectionKind"] === "cancelled",
					),
			},
		);
	} else {
		checks.push({
			id: "bridge-diagnostic-request-resolved",
			fn: () => events.some((event) => event["event"] === "request_resolved"),
		});
	}
	return checks;
}

/**
 * @param {Scenario} scenario
 * @param {Set<string>} jsonlToolNames
 * @param {ReturnType<typeof collectJsonlToolResults>} jsonlResults
 */
function jsonlChecks(scenario, jsonlToolNames, jsonlResults) {
	const jsonlToolChecks = (scenario.requiredJSONLTools ?? []).map(({ name }) => ({
		id: `jsonl-tool-${name}`,
		fn: () => jsonlToolNames.has(name),
	}));
	const jsonlResultChecks = (scenario.requiredJSONLResults ?? []).map((requirement) => ({
		id: `jsonl-result-${String(requirement["id"])}`,
		fn: () => jsonlResults.some((result) => matchesJsonlResult(result, requirement)),
	}));
	const expectedJSONLResultToolOrder = scenario.expectedJSONLResultToolOrder;
	const jsonlResultOrderChecks = Array.isArray(expectedJSONLResultToolOrder)
		? [
				{
					id: "jsonl-result-tool-order",
					fn: () =>
						jsonlResults.map((result) => result.toolName).join("\n") === expectedJSONLResultToolOrder.join("\n"),
				},
			]
		: [];
	return [...jsonlToolChecks, ...jsonlResultChecks, ...jsonlResultOrderChecks];
}

/**
 * @param {Scenario} scenario
 * @param {string} liveArtifactDir
 * @param {ReturnType<typeof collectJsonlToolResults>} jsonlResults
 */
async function visualChecks(scenario, liveArtifactDir, jsonlResults) {
	const visualEvidenceSpecs = scenario.visualEvidence ?? [];
	const visualEvidence = await collectVisualEvidence({
		htmlPath: resolve(liveArtifactDir, "terminal.html"),
		pngPath: resolve(liveArtifactDir, "terminal.full.png"),
		outDir: liveArtifactDir,
		specs: visualEvidenceSpecs,
	});
	const cardChecks = assertRequiredCards(liveArtifactDir, visualEvidence.cards, scenario.requiredCards ?? []);
	const visualEvidenceResultChecks = visualEvidenceSpecs
		.filter((spec) => Boolean(spec["jsonlResultId"]))
		.map((spec) => ({
			id: `visual-jsonl-state-${String(spec["id"])}`,
			fn: () => {
				const visualItem = visualEvidence.items.find((item) => item.id === spec["id"]);
				const resultRequirement = scenario.requiredJSONLResults?.find(
					(requirement) => requirement["id"] === spec["jsonlResultId"],
				);
				return (
					visualItem?.ok === true &&
					Boolean(resultRequirement && jsonlResults.some((result) => matchesJsonlResult(result, resultRequirement)))
				);
			},
		}));
	return { visualEvidence, cardChecks, visualEvidenceResultChecks };
}

/** @param {string} root */
function findFiles(root) {
	/** @type {string[]} */
	const files = [];
	/** @param {string} dir */
	function visit(dir) {
		/** @type {import("node:fs").Dirent[]} */
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const path = resolve(dir, entry.name);
			if (entry.isDirectory()) {
				visit(path);
			} else if (entry.isFile()) {
				files.push(path);
			}
		}
	}
	visit(root);
	return files;
}

/** @param {string} path */
function collectBridgeDiagnosticFile(path) {
	/** @type {string} */
	let raw;
	try {
		raw = readFileSync(path, "utf8");
	} catch {
		return [];
	}
	return [...jsonlRecords(raw)];
}

/** @param {string} terminalText */
function collectBridgeDiagnostics(terminalText) {
	const prefix = "[pi-cursor-sdk:bridge] ";
	/** @type {Record<string,unknown>[]} */
	const events = [];
	for (const line of terminalText.split(/\r?\n/)) {
		const index = line.indexOf(prefix);
		if (index === -1) {
			continue;
		}
		const jsonText = line.slice(index + prefix.length).trim();
		events.push(...jsonlRecords(jsonText));
	}
	return events;
}

/** @param {string} jsonlRaw */
function collectUsageChecks(jsonlRaw) {
	let seen = false;
	let nonNegative = true;
	for (const message of jsonlMessages(jsonlRaw)) {
		const usage = message["usage"];
		if (!isRecord(usage)) {
			continue;
		}
		seen = true;
		for (const value of Object.values(usage)) {
			if (typeof value === "number" && value < 0) {
				nonNegative = false;
			}
		}
	}
	return { seen, nonNegative };
}

/** @param {string} jsonlRaw */
export function hasAbortSuccessClaim(jsonlRaw) {
	for (const message of jsonlMessages(jsonlRaw)) {
		if (message["role"] !== "assistant") {
			continue;
		}
		const text = extractFinalTextContent(message["content"]);
		if (/\b(?:done|complete|completed|success|succeeded|finished)\b/i.test(text)) {
			return true;
		}
	}
	return false;
}

/** @param {string} jsonlRaw */
function collectJsonlToolNames(jsonlRaw) {
	/** @type {Set<string>} */
	const names = new Set();
	for (const message of jsonlMessages(jsonlRaw)) {
		if (typeof message["toolName"] === "string") {
			names.add(message["toolName"]);
		}
		for (const block of isList(message["content"]) ? message["content"] : []) {
			if (!isRecord(block)) {
				continue;
			}
			if (typeof block["name"] === "string") {
				names.add(block["name"]);
			}
			addSourceTool(names, block);
		}
		addSourceTool(names, message);
	}
	return names;
}

/**
 * @param {Set<string>} names
 * @param {Record<string,unknown>} entry
 */
function addSourceTool(names, entry) {
	if (isRecord(entry["details"]) && typeof entry["details"]["sourceToolName"] === "string") {
		names.add(entry["details"]["sourceToolName"]);
	}
}

/** @param {string} value */
function shellQuote(value) {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}
