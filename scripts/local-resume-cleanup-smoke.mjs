import {
	assertExactStringArray,
	assertNotResumedFrom,
	assertTurnMetadata,
	cleanupArtifactRoot,
	createRunContext,
	fail,
	getEntries,
	latestResumeEntry,
	parseTimeout,
	promptAndRead,
	resumeEntries,
	rpcData,
	scrubSmokeText,
	waitForCleanupEntryCount,
	withRpc,
	writeTreeCommandExtension,
} from "./lib/local-resume-smoke-harness.mjs";

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {Record<string, unknown>} metadata
 * @returns {string}
 */
function readAgentId(metadata) {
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
 * @param {unknown} value
 * @returns {boolean}
 */
function isEmptyOrMissingList(value) {
	if (value === undefined || value === null) {
		return true;
	}
	return Array.isArray(value) && value.length === 0;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string[]}
 */
function readStringArray(value, label) {
	if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
		fail(`${label} was not a string array`, JSON.stringify(value, null, 2));
	}
	return value;
}

/**
 * @param {Record<string, unknown> | undefined} latestCleanup
 * @param {string} oldAgentId
 * @returns {void}
 */
function assertDryRunCleanupEntry(latestCleanup, oldAgentId) {
	if (
		latestCleanup?.["action"] !== "dry-run" ||
		!isEmptyOrMissingList(latestCleanup["deletedAgentIds"]) ||
		!isEmptyOrMissingList(latestCleanup["failedAgentIds"])
	) {
		fail("cleanup dry-run did not record a pure dry-run", JSON.stringify(latestCleanup, null, 2));
	}
	assertExactStringArray(
		"cleanup dry-run candidates",
		readStringArray(latestCleanup["candidateAgentIds"], "cleanup dry-run candidates"),
		[oldAgentId],
	);
}

/**
 * @param {Record<string, unknown>[]} deleteEntries
 * @param {string} oldAgentId
 * @returns {void}
 */
function assertDeleteCleanupEntries(deleteEntries, oldAgentId) {
	const intentEntry = deleteEntries.at(-2);
	const resultEntry = deleteEntries.at(-1);
	const intent = isRecord(intentEntry?.["data"]) ? intentEntry["data"] : undefined;
	const latestCleanup = isRecord(resultEntry?.["data"]) ? resultEntry["data"] : undefined;
	if (
		intent?.["action"] !== "delete" ||
		intent["phase"] !== "intent" ||
		!isEmptyOrMissingList(intent["deletedAgentIds"]) ||
		!isEmptyOrMissingList(intent["failedAgentIds"])
	) {
		fail("cleanup delete did not record intent before its result", JSON.stringify(intent, null, 2));
	}
	assertExactStringArray(
		"cleanup intent candidates",
		readStringArray(intent["candidateAgentIds"], "cleanup intent candidates"),
		[oldAgentId],
	);
	if (
		latestCleanup?.["action"] !== "delete" ||
		latestCleanup["phase"] !== "result" ||
		!isEmptyOrMissingList(latestCleanup["failedAgentIds"])
	) {
		fail("cleanup delete did not record a clean result", JSON.stringify(latestCleanup, null, 2));
	}
	assertExactStringArray(
		"cleanup result candidates",
		readStringArray(latestCleanup["candidateAgentIds"], "cleanup result candidates"),
		[oldAgentId],
	);
	assertExactStringArray(
		"cleanup deleted agents",
		readStringArray(latestCleanup["deletedAgentIds"], "cleanup deleted agents"),
		[oldAgentId],
	);
}

/**
 * @returns {Promise<void>}
 */
export async function runCleanupSmoke() {
	const timeoutMs = parseTimeout();
	const { artifactRoot, sessionDir, sessionId, seenMetadata } = createRunContext(
		"pi-cursor-local-resume-cleanup-smoke-",
	);
	const marker = `LOCAL_CLEANUP_${Date.now()}`;
	const extensionPath = writeTreeCommandExtension(artifactRoot);
	/** @type {string} */
	let oldAgentId = "";
	/** @type {string} */
	let newAgentId = "";
	/** @type {string} */
	let oldResumeEntryId = "";
	/** @type {unknown} */
	let oldStoreIdentity;
	console.error(scrubSmokeText(`[local-resume-smoke] artifacts: ${artifactRoot}`));
	try {
		await withRpc({ artifactDir: artifactRoot, sessionDir, sessionId }, async (rpc) => {
			const baseline = await promptAndRead({
				rpc,
				artifactDir: artifactRoot,
				message: `Remember exact cleanup marker ${marker}. Reply exactly CLEANUP_BASELINE_OK.`,
				timeoutMs,
				seenMetadata,
			});
			assertTurnMetadata("cleanup baseline", baseline, { resumedAgent: false });
			oldAgentId = readAgentId(baseline.metadata);
			const baselineHandle = resumeEntries(await getEntries(rpc)).at(-1);
			if (typeof baselineHandle?.["id"] !== "string" || baselineHandle["id"] === "") {
				fail("cleanup baseline did not persist a resume entry");
			}
			oldResumeEntryId = baselineHandle["id"];
			const baselineData = isRecord(baselineHandle["data"]) ? baselineHandle["data"] : undefined;
			oldStoreIdentity = baselineData?.["storeIdentity"];
			const stateRoot = isRecord(oldStoreIdentity) ? oldStoreIdentity["stateRoot"] : undefined;
			if (baselineData?.["version"] !== 2 || typeof stateRoot !== "string" || !stateRoot.includes("pi-sessions")) {
				fail(
					"cleanup baseline did not persist a per-session store identity",
					JSON.stringify(baselineHandle["data"], null, 2),
				);
			}
		});

		await withRpc(
			{ artifactDir: artifactRoot, sessionDir, sessionId, bridge: true, exposeBuiltinTools: true },
			async (rpc) => {
				const changedSurface = await promptAndRead({
					rpc,
					artifactDir: artifactRoot,
					message:
						"From this conversation memory only, what exact LOCAL_CLEANUP marker did I ask you to remember before the tool-surface change? Reply exactly MARKER=<marker> if known, otherwise NO_MARKER. Do not inspect environment variables or files.",
					timeoutMs,
					seenMetadata,
				});
				assertNotResumedFrom("cleanup changed tool surface", changedSurface, oldAgentId);
				newAgentId = readAgentId(changedSurface.metadata);
				const changedHandle = latestResumeEntry(await getEntries(rpc));
				const cleanupCandidates =
					isRecord(changedHandle) && Array.isArray(changedHandle["cleanupCandidates"])
						? changedHandle["cleanupCandidates"].filter(isRecord)
						: [];
				const cleanupCandidate = cleanupCandidates.find((candidate) => candidate["agentId"] === oldAgentId);
				if (
					cleanupCandidate === undefined ||
					JSON.stringify(cleanupCandidate["storeIdentity"]) !== JSON.stringify(oldStoreIdentity)
				) {
					fail(
						"changed tool surface did not record old agent cleanup candidate with its store identity",
						JSON.stringify({ oldAgentId, oldStoreIdentity, changedHandle }, null, 2),
					);
				}

				await rpcData(rpc, "prompt", { message: "/cursor-local-resume-cleanup --dry-run" }, timeoutMs);
				const dryRunEntry = (await waitForCleanupEntryCount(rpc, 1, timeoutMs)).at(-1);
				assertDryRunCleanupEntry(isRecord(dryRunEntry?.["data"]) ? dryRunEntry["data"] : undefined, oldAgentId);

				await rpcData(rpc, "prompt", { message: "/cursor-local-resume-cleanup --yes" }, timeoutMs);
				const deleteEntries = await waitForCleanupEntryCount(rpc, 3, timeoutMs);
				assertDeleteCleanupEntries(deleteEntries, oldAgentId);
			},
		);

		await withRpc(
			{ artifactDir: artifactRoot, sessionDir, sessionId, bridge: true, exposeBuiltinTools: true },
			async (rpc) => {
				const restart = await promptAndRead({
					rpc,
					artifactDir: artifactRoot,
					message:
						"From this conversation memory only, what exact LOCAL_CLEANUP marker did I ask you to remember before cleanup? Reply exactly MARKER=<marker> if known, otherwise NO_MARKER. Do not inspect environment variables or files.",
					timeoutMs,
					seenMetadata,
				});
				assertTurnMetadata("cleanup preserved current agent", restart, { resumedAgent: true });
				const restartAgentId = readAgentId(restart.metadata);
				if (restartAgentId !== newAgentId) {
					fail(
						"cleanup deleted or failed to resume the current recorded agent",
						JSON.stringify({ expected: newAgentId, actual: restartAgentId }, null, 2),
					);
				}
			},
		);

		await withRpc(
			{ artifactDir: artifactRoot, sessionDir, sessionId, extraExtensions: [extensionPath] },
			async (rpc) => {
				const oldBranch = await promptAndRead({
					rpc,
					artifactDir: artifactRoot,
					message: `/local_resume_tree_go ${oldResumeEntryId} From this conversation memory only, what exact LOCAL_CLEANUP marker did I ask you to remember before old-agent cleanup? Reply exactly MARKER=<marker> if known, otherwise NO_MARKER. Do not inspect environment variables or files.`,
					timeoutMs,
					seenMetadata,
				});
				assertNotResumedFrom("cleanup deleted old agent", oldBranch, oldAgentId);
				if (!oldBranch.text.includes(`MARKER=${marker}`)) {
					fail(
						"cleanup old-branch fallback did not bootstrap marker",
						JSON.stringify({ expected: `MARKER=${marker}`, actual: oldBranch.text }, null, 2),
					);
				}
			},
		);

		console.log("local-resume-cleanup-smoke-ok");
		console.error(
			scrubSmokeText(
				`[local-resume-smoke] cleanup deleted recorded old ${oldAgentId} and preserved current ${newAgentId}`,
			),
		);
	} finally {
		cleanupArtifactRoot(artifactRoot);
	}
}
