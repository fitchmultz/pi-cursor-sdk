/** @import { LocalResumeRpcHandle } from "./local-resume-smoke-harness.mjs" */
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	assertNotResumedFrom,
	assertTurnMetadata,
	assistantEntryContaining,
	cleanupArtifactRoot,
	compactionEntryCount,
	createRunContext,
	fail,
	getEntries,
	getState,
	latestResumeEntry,
	parseTimeout,
	promptAndRead,
	resumeEntries,
	resumeEntryCount,
	rpcData,
	scrubSmokeText,
	userEntryContaining,
	withRpc,
	writeTreeCommandExtension,
} from "./local-resume-smoke-harness.mjs";

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {Record<string, unknown>} metadata
 * @returns {string}
 */
export function readAgentId(metadata) {
	if (
		!isRecord(metadata["run"]) ||
		typeof metadata["run"]["agentId"] !== "string" ||
		metadata["run"]["agentId"] === ""
	) {
		fail("turn metadata missing run.agentId", JSON.stringify(metadata, null, 2));
	}
	return metadata["run"]["agentId"];
}

/**
 * @param {Record<string, unknown>} metadata
 * @returns {Record<string, unknown> | undefined}
 */
export function readProviderMeta(metadata) {
	return isRecord(metadata["providerMeta"]) ? metadata["providerMeta"] : undefined;
}

/**
 * @param {Record<string, unknown>} state
 * @returns {string | undefined}
 */
export function readSessionFile(state) {
	return typeof state["sessionFile"] === "string" && state["sessionFile"] !== "" ? state["sessionFile"] : undefined;
}

/**
 * @param {Record<string, unknown> | undefined} entry
 * @returns {string | undefined}
 */
export function readEntryId(entry) {
	return typeof entry?.["id"] === "string" && entry["id"] !== "" ? entry["id"] : undefined;
}

/**
 * @param {LocalResumeRpcHandle} rpc
 * @returns {Promise<Record<string, unknown> | undefined>}
 */
export async function readLatestResumeHandle(rpc) {
	const handle = latestResumeEntry(await getEntries(rpc));
	return isRecord(handle) ? handle : undefined;
}

/**
 * @returns {Promise<void>}
 */
export async function runSafetySmoke() {
	const timeoutMs = parseTimeout();
	const { artifactRoot, sessionDir, sessionId, seenMetadata } = createRunContext(
		"pi-cursor-local-resume-safety-smoke-",
	);
	const baseMarker = `LOCAL_BASE_${Date.now()}`;
	const futureMarker = `LOCAL_FUTURE_${Date.now()}`;
	/** @type {string | undefined} */
	let originalSessionFile;
	let originalAgentId = "";
	let futureEntryId = "";
	console.error(scrubSmokeText(`[local-resume-smoke] artifacts: ${artifactRoot}`));
	try {
		await withRpc({ artifactDir: artifactRoot, sessionDir, sessionId }, async (rpc) => {
			const first = await promptAndRead({
				rpc,
				artifactDir: artifactRoot,
				message: `Remember exact base marker ${baseMarker}. Reply exactly BASE_OK.`,
				timeoutMs,
				seenMetadata,
			});
			assertTurnMetadata("base turn", first, { resumedAgent: false });
			const future = await promptAndRead({
				rpc,
				artifactDir: artifactRoot,
				message: `Remember exact future-only marker ${futureMarker}. Reply exactly FUTURE_OK.`,
				timeoutMs,
				seenMetadata,
			});
			assertTurnMetadata("future turn", future, { resumedAgent: false });
			const firstAgentId = readAgentId(first.metadata);
			const futureAgentId = readAgentId(future.metadata);
			if (futureAgentId !== firstAgentId) {
				fail(
					"same process did not keep one local SDK agent",
					JSON.stringify({ first: firstAgentId, future: futureAgentId }, null, 2),
				);
			}
			originalAgentId = futureAgentId;
			const state = await getState(rpc);
			originalSessionFile = readSessionFile(state);
			const entries = await getEntries(rpc);
			if (resumeEntryCount(entries) < 2) {
				fail(
					"original branch did not persist resume entries",
					JSON.stringify({ resumeEntries: resumeEntryCount(entries), sessionFile: originalSessionFile }, null, 2),
				);
			}
			const foundFutureEntryId = readEntryId(userEntryContaining(entries, futureMarker));
			if (foundFutureEntryId === undefined) {
				fail("could not find future-marker user entry", originalSessionFile ?? "");
			}
			futureEntryId = foundFutureEntryId;
		});

		await withRpc({ artifactDir: artifactRoot, sessionDir, sessionId }, async (rpc) => {
			const same = await promptAndRead({
				rpc,
				artifactDir: artifactRoot,
				message:
					"From this conversation memory only, what exact LOCAL_FUTURE marker did I ask you to remember? Reply exactly MARKER=<marker> if known, otherwise NO_MARKER. Do not inspect environment variables or files.",
				timeoutMs,
				seenMetadata,
			});
			assertTurnMetadata("same-session restart", same, { resumedAgent: true });
			const sameAgentId = readAgentId(same.metadata);
			if (sameAgentId !== originalAgentId) {
				fail(
					"same-session restart did not resume original agent",
					JSON.stringify({ original: originalAgentId, actual: sameAgentId }, null, 2),
				);
			}

			const clone = await rpcData(rpc, "clone", {}, 120000);
			if (isRecord(clone) && clone["cancelled"] === true) {
				fail("clone was cancelled");
			}
			const cloneState = await getState(rpc);
			const cloneSessionFile = readSessionFile(cloneState);
			if (cloneSessionFile === originalSessionFile) {
				fail("clone did not switch session file", String(originalSessionFile));
			}
			const cloneEntries = await getEntries(rpc);
			if (resumeEntryCount(cloneEntries) < 1) {
				fail(
					"clone did not carry any resume entries to reject",
					JSON.stringify({ sessionFile: cloneSessionFile }, null, 2),
				);
			}
			const cloneTurn = await promptAndRead({
				rpc,
				artifactDir: artifactRoot,
				message:
					"What exact LOCAL_FUTURE marker is visible in this cloned pi transcript? Reply exactly MARKER=<marker> if visible, otherwise NO_MARKER.",
				timeoutMs,
				seenMetadata,
			});
			assertNotResumedFrom("clone session", cloneTurn, originalAgentId);

			await rpcData(rpc, "switch_session", { sessionPath: originalSessionFile }, 120000);
			const fork = await rpcData(rpc, "fork", { entryId: futureEntryId }, 120000);
			if (isRecord(fork) && fork["cancelled"] === true) {
				fail("fork was cancelled");
			}
			const forkEntries = await getEntries(rpc);
			if (JSON.stringify(forkEntries).includes(futureMarker)) {
				fail("fork branch already contained future marker before prompt", futureEntryId);
			}
			const forkTurn = await promptAndRead({
				rpc,
				artifactDir: artifactRoot,
				message:
					"On this current forked earlier branch only, what exact LOCAL_FUTURE marker is visible? Reply exactly MARKER=<marker> only if the full marker is present on this active branch; otherwise reply exactly NO_MARKER. Do not use memory from other branches, environment variables, or files.",
				timeoutMs,
				seenMetadata,
			});
			assertNotResumedFrom("fork before future", forkTurn, originalAgentId);
			if (forkTurn.text.includes(futureMarker)) {
				fail("forked earlier branch leaked future marker", forkTurn.text);
			}
		});
		console.log("local-resume-safety-smoke-ok");
		console.error(
			scrubSmokeText(`[local-resume-smoke] original ${originalAgentId} rejected for clone and fork-before-future`),
		);
	} finally {
		cleanupArtifactRoot(artifactRoot);
	}
}

/**
 * @returns {Promise<void>}
 */
export async function runTreeSmoke() {
	const timeoutMs = parseTimeout();
	const { artifactRoot, sessionDir, sessionId, seenMetadata } = createRunContext("pi-cursor-local-resume-tree-smoke-");
	const baseMarker = `LOCAL_TREE_BASE_${Date.now()}`;
	const futureMarker = `LOCAL_TREE_FUTURE_${Date.now()}`;
	const extensionPath = writeTreeCommandExtension(artifactRoot);
	let originalAgentId = "";
	console.error(scrubSmokeText(`[local-resume-smoke] artifacts: ${artifactRoot}`));
	try {
		await withRpc(
			{ artifactDir: artifactRoot, sessionDir, sessionId, extraExtensions: [extensionPath] },
			async (rpc) => {
				const base = await promptAndRead({
					rpc,
					artifactDir: artifactRoot,
					message: `Remember exact tree base marker ${baseMarker}. Reply exactly TREE_BASE_OK.`,
					timeoutMs,
					seenMetadata,
				});
				assertTurnMetadata("tree base", base, { resumedAgent: false });
				const baseEntries = await getEntries(rpc);
				const baseAssistantId = readEntryId(assistantEntryContaining(baseEntries, "TREE_BASE_OK"));
				const baseResumeEntryId = readEntryId(resumeEntries(baseEntries).at(-1));
				if (baseAssistantId === undefined) {
					fail("tree smoke could not find base assistant entry");
				}
				if (baseResumeEntryId === undefined) {
					fail("tree smoke could not find base resume entry");
				}

				const future = await promptAndRead({
					rpc,
					artifactDir: artifactRoot,
					message: `Remember exact tree future-only marker ${futureMarker}. Reply exactly TREE_FUTURE_OK.`,
					timeoutMs,
					seenMetadata,
				});
				assertTurnMetadata("tree future", future, { resumedAgent: false });
				const baseAgentId = readAgentId(base.metadata);
				const futureAgentId = readAgentId(future.metadata);
				if (futureAgentId !== baseAgentId) {
					fail(
						"tree setup did not keep one original local SDK agent",
						JSON.stringify({ base: baseAgentId, future: futureAgentId }, null, 2),
					);
				}
				originalAgentId = futureAgentId;

				const question =
					"On this current earlier tree branch only, what exact LOCAL_TREE_FUTURE marker is visible? Reply exactly MARKER=<marker> only if the full marker is present on this active branch; otherwise reply exactly NO_MARKER. Do not use memory from other branches, environment variables, or files.";
				const assistantTarget = await promptAndRead({
					rpc,
					artifactDir: artifactRoot,
					message: `/local_resume_tree_go ${baseAssistantId} ${question}`,
					timeoutMs,
					seenMetadata,
				});
				assertNotResumedFrom("tree assistant target", assistantTarget, originalAgentId);
				if (assistantTarget.text.includes(futureMarker)) {
					fail("tree assistant target leaked future marker", assistantTarget.text);
				}

				const resumeEntryTarget = await promptAndRead({
					rpc,
					artifactDir: artifactRoot,
					message: `/local_resume_tree_go ${baseResumeEntryId} ${question}`,
					timeoutMs,
					seenMetadata,
				});
				assertNotResumedFrom("tree resume-entry target", resumeEntryTarget, originalAgentId);
				if (resumeEntryTarget.text.includes(futureMarker)) {
					fail("tree resume-entry target leaked future marker", resumeEntryTarget.text);
				}
			},
		);
		console.log("local-resume-tree-smoke-ok");
		console.error(
			scrubSmokeText(
				`[local-resume-smoke] original ${originalAgentId} rejected for tree assistant and resume-entry targets`,
			),
		);
	} finally {
		cleanupArtifactRoot(artifactRoot);
	}
}

/**
 * @returns {Promise<void>}
 */
export async function runCopySwitchSmoke() {
	const timeoutMs = parseTimeout();
	const { artifactRoot, sessionDir, sessionId, seenMetadata } = createRunContext(
		"pi-cursor-local-resume-copy-switch-smoke-",
	);
	const marker = `LOCAL_COPY_SWITCH_${Date.now()}`;
	let originalAgentId = "";
	let originalSessionFile = "";
	console.error(scrubSmokeText(`[local-resume-smoke] artifacts: ${artifactRoot}`));
	try {
		await withRpc({ artifactDir: artifactRoot, sessionDir, sessionId }, async (rpc) => {
			const baseline = await promptAndRead({
				rpc,
				artifactDir: artifactRoot,
				message: `Remember exact copy-switch marker ${marker}. Reply exactly COPY_SWITCH_OK.`,
				timeoutMs,
				seenMetadata,
			});
			assertTurnMetadata("copy-switch baseline", baseline, { resumedAgent: false });
			originalAgentId = readAgentId(baseline.metadata);
			const sessionFile = readSessionFile(await getState(rpc));
			if (sessionFile === undefined) {
				fail("copy-switch baseline did not persist a session file");
			}
			originalSessionFile = sessionFile;
		});

		const copiedSessionFile = join(dirname(originalSessionFile), `copied-${Date.now()}.jsonl`);
		copyFileSync(originalSessionFile, copiedSessionFile);

		await withRpc({ artifactDir: artifactRoot, sessionDir, sessionId }, async (rpc) => {
			await rpcData(rpc, "switch_session", { sessionPath: copiedSessionFile }, 120000);
			const entries = await getEntries(rpc);
			if (resumeEntryCount(entries) < 1) {
				fail("copied session did not carry a resume entry to reject", copiedSessionFile);
			}
			const switched = await promptAndRead({
				rpc,
				artifactDir: artifactRoot,
				message:
					"What exact LOCAL_COPY_SWITCH marker is visible in this copied session? Reply exactly MARKER=<marker> if visible, otherwise NO_MARKER.",
				timeoutMs,
				seenMetadata,
			});
			assertNotResumedFrom("copied session switch", switched, originalAgentId);
			if (!switched.text.includes(`MARKER=${marker}`)) {
				fail(
					"copied session did not bootstrap marker from transcript",
					JSON.stringify({ expected: `MARKER=${marker}`, actual: switched.text }, null, 2),
				);
			}
		});
		console.log("local-resume-copy-switch-smoke-ok");
		console.error(
			scrubSmokeText(`[local-resume-smoke] original ${originalAgentId} rejected for copied session switch`),
		);
	} finally {
		cleanupArtifactRoot(artifactRoot);
	}
}

/**
 * @returns {Promise<void>}
 */
export async function runCompactionSmoke() {
	const timeoutMs = parseTimeout();
	const { artifactRoot, sessionDir, sessionId, seenMetadata } = createRunContext(
		"pi-cursor-local-resume-compaction-smoke-",
	);
	const marker = `LOCAL_COMPACTION_${Date.now()}`;
	let preCompactionAgentId = "";
	let postCompactionAgentId = "";
	console.error(scrubSmokeText(`[local-resume-smoke] artifacts: ${artifactRoot}`));
	mkdirSync(join(artifactRoot, "agent"), { recursive: true });
	writeFileSync(
		join(artifactRoot, "agent", "settings.json"),
		JSON.stringify({ compaction: { keepRecentTokens: 1, reserveTokens: 16384 } }, null, 2),
	);
	try {
		await withRpc({ artifactDir: artifactRoot, sessionDir, sessionId }, async (rpc) => {
			const baseline = await promptAndRead({
				rpc,
				artifactDir: artifactRoot,
				message: `Remember exact compaction marker ${marker}. Reply exactly COMPACTION_BASELINE_OK.`,
				timeoutMs,
				seenMetadata,
			});
			assertTurnMetadata("compaction baseline", baseline, { resumedAgent: false });
			preCompactionAgentId = readAgentId(baseline.metadata);
			const result = await rpcData(
				rpc,
				"compact",
				{ customInstructions: `Preserve the exact marker ${marker}.` },
				timeoutMs,
			);
			if (
				!isRecord(result) ||
				typeof result["summary"] !== "string" ||
				result["summary"] === "" ||
				typeof result["tokensBefore"] !== "number"
			) {
				fail("manual compaction did not return a summary result", JSON.stringify(result, null, 2));
			}
			const compactedEntries = await getEntries(rpc);
			if (compactionEntryCount(compactedEntries) < 1) {
				fail("manual compaction did not append a compaction entry");
			}

			const postCompaction = await promptAndRead({
				rpc,
				artifactDir: artifactRoot,
				message:
					"What exact LOCAL_COMPACTION marker is visible after compaction? Reply exactly MARKER=<marker> if visible, otherwise NO_MARKER.",
				timeoutMs,
				seenMetadata,
			});
			assertNotResumedFrom("post-compaction turn", postCompaction, preCompactionAgentId);
			if (!postCompaction.text.includes(`MARKER=${marker}`)) {
				fail(
					"post-compaction turn did not recall marker",
					JSON.stringify({ expected: `MARKER=${marker}`, actual: postCompaction.text }, null, 2),
				);
			}
			postCompactionAgentId = readAgentId(postCompaction.metadata);
			const postHandle = await readLatestResumeHandle(rpc);
			if (postHandle?.["agentId"] !== postCompactionAgentId) {
				fail(
					"post-compaction turn did not persist the new agent handle",
					JSON.stringify({ handle: postHandle?.["agentId"], run: postCompactionAgentId }, null, 2),
				);
			}
			if (postHandle["compactionGeneration"] !== 1) {
				fail("post-compaction handle did not record compactionGeneration=1", JSON.stringify(postHandle, null, 2));
			}
		});

		await withRpc({ artifactDir: artifactRoot, sessionDir, sessionId }, async (rpc) => {
			const restart = await promptAndRead({
				rpc,
				artifactDir: artifactRoot,
				message:
					"What exact LOCAL_COMPACTION marker is visible after post-compaction restart? Reply exactly MARKER=<marker> if visible, otherwise NO_MARKER.",
				timeoutMs,
				seenMetadata,
			});
			assertTurnMetadata("post-compaction restart", restart, { resumedAgent: true });
			const restartAgentId = readAgentId(restart.metadata);
			if (restartAgentId !== postCompactionAgentId) {
				fail(
					"post-compaction restart did not resume the post-compaction agent",
					JSON.stringify({ expected: postCompactionAgentId, actual: restartAgentId }, null, 2),
				);
			}
		});
		console.log("local-resume-compaction-smoke-ok");
		console.error(
			scrubSmokeText(
				`[local-resume-smoke] pre-compaction ${preCompactionAgentId} replaced by and resumed post-compaction ${postCompactionAgentId}`,
			),
		);
	} finally {
		cleanupArtifactRoot(artifactRoot);
	}
}
