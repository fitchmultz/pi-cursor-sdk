import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	decodeCanonicalBase64,
	MAX_COMPRESSED_BUNDLE_BYTES,
	PLATFORM_ARTIFACT_BUNDLE_END,
	PLATFORM_ARTIFACT_BUNDLE_FILE_MARKER,
	PLATFORM_ARTIFACT_BUNDLE_PATH,
	PLATFORM_ARTIFACT_BUNDLE_START,
} from "./artifact-bundle-contract.mjs";
import { isStructuredArtifactViolation, redactSecrets } from "./artifact-secrets.mjs";
import { scanArtifacts, writeCommand, writeExitCode, writeManifest, writeSummary } from "./artifacts.mjs";
import { runAssertions } from "./assertions.mjs";
import { runOnLease, stopLease, warmupLease } from "./crabbox-runner.mjs";

import { isRecord, parseJson } from "./jsonl-text.mjs";
/** @import {CommandResult,CrabboxConfig,RunOptions} from "./crabbox-runner.mjs" */
/** @typedef {{leaseId:string,livePrepDir?:string,sync?:boolean,runId?:string}} LeaseSession */
/**
 * @param {string} id
 * @param {ReturnType<typeof import("./artifacts.mjs").extractPlatformArtifactBundle>} bundle
 */
export function bundleExtractedCheck(id, bundle) {
	const structuredViolations =
		bundle.extraction === "committed"
			? bundle.violations.filter(({ violation }) => isStructuredArtifactViolation(violation)).length
			: 0;
	const detail =
		structuredViolations > 0
			? ` (${structuredViolations} structured artifact violation${structuredViolations === 1 ? "" : "s"})`
			: "";
	return {
		id,
		fn: () => bundle.ok,
		error: `extraction ${bundle.extraction}${detail}`,
	};
}

/**
 * @param {string} suiteDir
 * @param {import("./assertions.mjs").Check[]} checks
 * @param {object} summaryData
 * @param {string[]} expectedFiles
 */
export function finalizeSuiteArtifacts(suiteDir, checks, summaryData, expectedFiles) {
	const malformed = scanArtifacts(suiteDir).filter(({ violation }) => isStructuredArtifactViolation(violation));
	const allChecks = [
		...checks,
		{
			id: "structured-artifacts-parseable",
			fn: () => malformed.length === 0,
			error: malformed.map(({ file, violation }) => `${file}: ${violation}`).join("; "),
		},
	];
	const assertions = runAssertions(suiteDir, allChecks);
	writeSummary(suiteDir, { ...summaryData, ok: assertions.ok });
	const expected = assertions.ok ? expectedFiles : [...expectedFiles, "failures.md"];
	const manifest = writeManifest(suiteDir, expected);
	if (manifest.missing.length === 0) {
		return { assertions, manifest };
	}

	const finalAssertions = runAssertions(suiteDir, [
		...allChecks,
		{
			id: "artifact-manifest-complete",
			fn: () => false,
			error: `missing required artifact(s): ${manifest.missing.join(", ")}`,
		},
	]);
	writeSummary(suiteDir, { ...summaryData, ok: false });
	const finalManifest = writeManifest(suiteDir, [...expectedFiles, "failures.md"]);
	return { assertions: finalAssertions, manifest: finalManifest };
}

/**
 * @param {string} path
 * @param {unknown} content
 */
export function writeRedactedFile(path, content) {
	writeFileSync(path, redactSecrets(content ?? ""));
}

/** Writes a suite run's redacted stdout and stderr, its timing and its exit code to suiteDir, in that order. */
/**
 * @param {string} suiteDir
 * @param {CommandResult} result
 * @param {number} startedAt
 * @param {number} elapsed
 */
export function writeSuiteRunArtifacts(suiteDir, result, startedAt, elapsed) {
	writeRedactedFile(resolve(suiteDir, "crabbox.stdout.txt"), result.stdout);
	writeRedactedFile(resolve(suiteDir, "crabbox.stderr.txt"), result.stderr);
	writeFileSync(
		resolve(suiteDir, "crabbox.timing.json"),
		JSON.stringify(
			{
				startedAt: new Date(startedAt).toISOString(),
				elapsedMs: elapsed,
				code: result.code,
				signal: result.signal,
			},
			null,
			2,
		),
	);
	writeExitCode(suiteDir, result.code, result.signal);
}

/**
 * @param {string} suiteDir
 * @param {CommandResult} stopResult
 */
export function writeStopLeaseArtifacts(suiteDir, stopResult) {
	writeRedactedFile(resolve(suiteDir, "crabbox.stop.stdout.txt"), stopResult.stdout);
	writeRedactedFile(resolve(suiteDir, "crabbox.stop.stderr.txt"), stopResult.stderr);
	writeFileSync(
		resolve(suiteDir, "crabbox.stop.exit-code.txt"),
		`code=${stopResult.code}\nsignal=${stopResult.signal ?? "none"}\n`,
	);
}

/** @param {CommandResult|undefined} stopResult */
export function stopLeaseCheck(stopResult) {
	return {
		id: "lease-stop",
		fn: () => stopResult?.code === 0,
		error: `Crabbox stop failed (exit ${stopResult?.code ?? "unknown"}); check crabbox.stop.stderr.txt`,
	};
}

/** @param {unknown} error */
function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Stops an owned lease once and records the stop result with `record`. If recording throws, the
 * thrown error gives the stop's exit code and signal, with the write error as its cause.
 * Returns the stop result.
 */
/**
 * @param {string} targetName
 * @param {string} leaseId
 * @param {CrabboxConfig} config
 * @param {(result:CommandResult)=>void} record
 */
export async function stopOwnedLease(targetName, leaseId, config, record) {
	console.log(`  stopping lease ${leaseId}...`);
	const stopResult = await stopLease(targetName, leaseId, config);
	try {
		record(stopResult);
	} catch (writeError) {
		const stopped = `Crabbox stop exited ${stopResult.code} (signal ${stopResult.signal ?? "none"})`;
		throw new Error(`${stopped} but writing its stop artifacts failed: ${errorMessage(writeError)}`, {
			cause: writeError,
		});
	}
	return stopResult;
}

/**
 * Stops an owned lease with `stop` after its suite threw, and returns the error to throw: the suite
 * error unchanged, or a SuppressedError carrying the cleanup failure (`error`) and the suite error
 * (`suppressed`) when the stop fails or recording it throws.
 */
/**
 * @param {unknown} suiteError
 * @param {string} leaseId
 * @param {()=>Promise<CommandResult>} stop
 */
export async function stopAfterSuiteError(suiteError, leaseId, stop) {
	try {
		const stopResult = await stop();
		if (stopResult.code === 0) {
			return suiteError;
		}
		throw new Error(stopLeaseCheck(stopResult).error);
	} catch (cleanupError) {
		const message = `${errorMessage(suiteError)}; lease ${leaseId} cleanup or evidence capture also failed: ${errorMessage(cleanupError)}`;
		return new SuppressedError(cleanupError, suiteError, message);
	}
}

/**
 * Runs a suite's lease-bound work. A caller's lease session is borrowed; its owner stops it.
 * Otherwise this warms an owned lease and stops it once `useLease` returns or throws, writing
 * the stop artifacts to suiteDir (see stopOwnedLease and stopAfterSuiteError for failures).
 * Returns `{ ok: false, warmupFailure }` (a failed suite result) or `{ ok: true, value, stopResult }`;
 * only an owned lease has a stopResult.
 */
/**
 * @template T
 * @param {{config:CrabboxConfig,targetName:string,suiteName:string,suiteDir:string,slug:string,leaseSession?:LeaseSession|undefined}} options
 * @param {(lease:LeaseSession)=>Promise<T>} useLease
 * @returns {Promise<{ok:false,warmupFailure:ReturnType<typeof failWarmup>} | {ok:true,value:T,stopResult?:CommandResult}>}
 */
export async function withTargetLease({ config, targetName, suiteName, suiteDir, slug, leaseSession }, useLease) {
	if (leaseSession) {
		return { ok: true, value: await useLease(leaseSession) };
	}
	console.log(`  warmup ${targetName}...`);
	const lease = await warmupLease(targetName, slug, config);
	if (!lease.ok) {
		return { ok: false, warmupFailure: failWarmup(suiteDir, targetName, suiteName, lease) };
	}
	const stop = () =>
		stopOwnedLease(targetName, lease.leaseId, config, (stopResult) => writeStopLeaseArtifacts(suiteDir, stopResult));
	/** @type {T} */
	let value;
	try {
		config.signal?.throwIfAborted();
		value = await useLease(lease);
	} catch (suiteError) {
		const failure = await stopAfterSuiteError(suiteError, lease.leaseId, stop);
		if (failure instanceof SuppressedError) {
			throw failure;
		}
		throw suiteError;
	}
	return { ok: true, value, stopResult: await stop() };
}

/**
 * @param {AbortSignal|undefined} signal
 * @returns {Promise<void>}
 */
async function waitForRetry(signal) {
	signal?.throwIfAborted();
	/** @type {Promise<void>} */
	const wait = new Promise((finish) => {
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", abort);
			finish();
		}, 10_000);
		function abort() {
			clearTimeout(timer);
			finish();
		}
		signal?.addEventListener("abort", abort, { once: true });
	});
	await wait;
	signal?.throwIfAborted();
}

/** Runs a suite command with Crabbox's full-stdout capture under suiteDir, retrying one transient SSH failure without sync. */
/**
 * @param {string} suiteDir
 * @param {string} targetName
 * @param {string} leaseId
 * @param {string|string[]} command
 * @param {RunOptions} options
 */
export async function runOnLeaseWithTransientRetry(suiteDir, targetName, leaseId, command, options, run = runOnLease) {
	const captured = { ...options, captureStdoutPath: resolve(suiteDir, ".crabbox.remote.stdout.raw") };
	const first = await run(targetName, leaseId, command, captured);
	if (!isTransientCrabboxSshFailure(first)) {
		return first;
	}
	writeRedactedFile(resolve(suiteDir, "crabbox.retry1.stdout.txt"), first.stdout);
	writeRedactedFile(resolve(suiteDir, "crabbox.retry1.stderr.txt"), first.stderr);
	await waitForRetry(options.config?.signal);
	return await run(targetName, leaseId, command, { ...captured, sync: false });
}

/**
 * @param {string} stdout
 * @param {number} offset
 * @param {number} size
 * @param {number} length
 */
function parseChunk(stdout, offset, size, length) {
	const chunkLine = stdout.split(/\r?\n/).find((line) => line.startsWith("PLATFORM_BUNDLE_CHUNK_JSON="));
	try {
		const chunk = parseJson(chunkLine?.slice("PLATFORM_BUNDLE_CHUNK_JSON=".length) ?? "");
		if (!isRecord(chunk) || chunk["offset"] !== offset || chunk["total"] !== size || chunk["bytes"] !== length) {
			return { error: `artifact chunk ${offset} failed validation` };
		}
		const content = decodeCanonicalBase64(chunk["contentBase64"], length);
		if (!content) {
			return { error: `artifact chunk ${offset} failed validation` };
		}
		return { content };
	} catch {
		return { error: `artifact chunk ${offset} was malformed` };
	}
}
const ARTIFACT_CHUNK_BYTES = 32 * 1024;

/**
 * @param {unknown} metadata
 * @returns {metadata is {path:string,size:number,sha256:string}}
 */
function validMetadata(metadata) {
	return !(
		!isRecord(metadata) ||
		metadata["encoding"] !== "gzip" ||
		metadata["path"] !== PLATFORM_ARTIFACT_BUNDLE_PATH ||
		typeof metadata["size"] !== "number" ||
		!Number.isSafeInteger(metadata["size"]) ||
		metadata["size"] < 1 ||
		metadata["size"] > MAX_COMPRESSED_BUNDLE_BYTES ||
		typeof metadata["sha256"] !== "string" ||
		!/^[0-9a-f]{64}$/i.test(metadata["sha256"])
	);
}
/**
 * @param {string} targetName
 * @param {string} leaseId
 * @param {string} stdout
 * @param {CrabboxConfig} config
 * @returns {Promise<{ok:true,stdout:string}|{ok:false,stdout:string,error:string}>}
 */
export async function fetchPlatformArtifactBundle(targetName, leaseId, stdout, config, run = runOnLease) {
	const markerLine = stdout.split(/\r?\n/).find((line) => line.startsWith(PLATFORM_ARTIFACT_BUNDLE_FILE_MARKER));
	if (markerLine === undefined) {
		return { ok: true, stdout };
	}
	/** @type {unknown} */
	let metadata;
	try {
		metadata = parseJson(markerLine.slice(PLATFORM_ARTIFACT_BUNDLE_FILE_MARKER.length));
	} catch {
		return { ok: false, stdout, error: "invalid platform artifact bundle file marker" };
	}
	if (!validMetadata(metadata)) {
		return { ok: false, stdout, error: "unsafe platform artifact bundle file metadata" };
	}
	/** @type {Buffer[]} */
	const chunks = [];
	for (let offset = 0; offset < metadata.size; offset += ARTIFACT_CHUNK_BYTES) {
		const length = Math.min(ARTIFACT_CHUNK_BYTES, metadata.size - offset);
		const result = await run(
			targetName,
			leaseId,
			[
				"node",
				"scripts/platform-smoke/artifact-bundle-chunk.mjs",
				"--path",
				metadata.path,
				"--offset",
				String(offset),
				"--length",
				String(length),
			],
			{ timeout: 120_000, sync: false, config },
		);
		if (result.code !== 0) {
			return {
				ok: false,
				stdout,
				error: `artifact chunk ${offset} failed: ${result.stderr.length > 0 ? result.stderr : result.stdout}`,
			};
		}
		const chunk = parseChunk(result.stdout, offset, metadata.size, length);
		if ("error" in chunk) {
			return { ok: false, stdout, error: chunk.error };
		}
		chunks.push(chunk.content);
	}
	const compressed = Buffer.concat(chunks);
	if (createHash("sha256").update(compressed).digest("hex") !== metadata.sha256) {
		return { ok: false, stdout, error: "platform artifact bundle checksum mismatch" };
	}
	const envelope = {
		encoding: "gzip-base64",
		size: compressed.length,
		sha256: metadata.sha256,
		contentBase64: compressed.toString("base64"),
	};
	return {
		ok: true,
		stdout: `${PLATFORM_ARTIFACT_BUNDLE_START}\n${JSON.stringify(envelope)}\n${PLATFORM_ARTIFACT_BUNDLE_END}\n`,
	};
}

/** @param {CommandResult} result */
function isTransientCrabboxSshFailure(result) {
	const text = `${result.stdout}\n${result.stderr}`;
	return result.code === 255 && /ssh: connect to host .*\b(Operation timed out|Connection timed out)\b/i.test(text);
}

/**
 * @param {string} suiteDir
 * @param {string} targetName
 * @param {string} suiteName
 * @param {string} message
 */
export function failSuite(suiteDir, targetName, suiteName, message) {
	const safeMessage = redactSecrets(message);
	console.log(`  FAIL ${suiteName} on ${targetName}: ${safeMessage}`);

	writeCommand(suiteDir, `# ${suiteName} — ${safeMessage}`);
	writeExitCode(suiteDir, 1, null);

	const checks = [{ id: "execution", fn: () => false, error: safeMessage }];
	const { assertions } = finalizeSuiteArtifacts(
		suiteDir,
		checks,
		{ target: targetName, suite: suiteName, exitCode: 1, error: safeMessage },
		["summary.json", "target.json", "suite.json", "command.txt", "exit-code.txt", "assertions.json"],
	);

	return { ok: false, suiteDir, assertions };
}

/** Fails a suite after a failed Crabbox warmup: keeps its redacted output in suiteDir and reports its exit code and stderr tail. */
/**
 * @param {string} suiteDir
 * @param {string} targetName
 * @param {string} suiteName
 * @param {CommandResult} warmup
 */
export function failWarmup(suiteDir, targetName, suiteName, warmup) {
	writeExitCode(suiteDir, warmup.code, warmup.signal);
	writeRedactedFile(resolve(suiteDir, "crabbox.warmup.stdout.txt"), warmup.stdout);
	writeRedactedFile(resolve(suiteDir, "crabbox.warmup.stderr.txt"), warmup.stderr);
	return failSuite(
		suiteDir,
		targetName,
		suiteName,
		`Crabbox warmup failed (exit ${warmup.code}): ${warmup.stderr.slice(-500)}`,
	);
}
