import assert from "node:assert/strict";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
	concurrentFixture,
	createAgentSessionRuntime,
	retainNativeEvidence,
	SessionManager,
	setupNativeCursorHarness,
	state,
} from "./helpers/native-cursor-harness.mjs";

setupNativeCursorHarness();

/** @type {Array<Promise<void>>} */
const registeredTests = [];

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return value !== null && typeof value === "object";
}

/**
 * @param {string | undefined} value
 * @param {string} label
 * @returns {string}
 */
function requireString(value, label) {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error(`Expected non-empty ${label}`);
	}
	return value;
}

/**
 * @template T
 * @param {T | undefined} value
 * @param {string} label
 * @returns {T}
 */
function requireDefined(value, label) {
	if (value === undefined) {
		throw new Error(`Expected ${label}`);
	}
	return value;
}

function lastRecordedSend() {
	return requireDefined(state.sends.at(-1), "recorded send");
}

function createdAgentForLastSend() {
	const send = lastRecordedSend();
	return requireDefined(
		state.created.find((entry) => entry.agentId === send.agentId),
		`created agent for ${send.agentId}`,
	);
}

/**
 * @param {ReturnType<typeof createdAgentForLastSend>} agent
 * @param {string} id
 * @returns {unknown}
 */
function modelParamValue(agent, id) {
	const model = agent.options.model;
	if (!isRecord(model) || !Array.isArray(model["params"])) {
		throw new Error("Expected model.params array on created agent");
	}
	/** @type {unknown} */
	const param = model["params"].find((entry) => isRecord(entry) && entry["id"] === id);
	return isRecord(param) ? param["value"] : undefined;
}

/**
 * @param {{ messages: ReadonlyArray<unknown> }} session
 */
function assertLastAssistantStopped(session) {
	const last = session.messages.at(-1);
	if (!isRecord(last) || last["role"] !== "assistant") {
		throw new Error("Expected trailing assistant message");
	}
	assert.equal(last["stopReason"], "stop", typeof last["errorMessage"] === "string" ? last["errorMessage"] : undefined);
}

/**
 * @param {{ modelRuntime: { getProvider: (name: string) => unknown } }} session
 * @returns {unknown}
 */
function getCursorStreamSimpleRef(session) {
	const provider = session.modelRuntime.getProvider("cursor");
	/** @type {unknown} */
	const value = isRecord(provider) ? Object.getOwnPropertyDescriptor(provider, "streamSimple")?.value : undefined;
	return value;
}

registeredTests.push(
	test(
		"a failed journal append keeps saved global fast and HTTP authority owned by that session",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				/** @type {Array<[string, unknown]>} */
				const preferences = [
					["cursor-fast-state", { modelId: "fixture", fast: true }],
					["cursor-http1-state", { enabled: true }],
				];
				const a = await create("authority-A", { preferences });
				const b = await create("authority-B", { preferences });
				await a.session.prompt("A journal exists before the failed append");
				const journal = requireString(a.manager.getSessionFile(), "session journal file");
				// A directory at the journal path makes Pi's real appendEntry fail after the user config write.
				await rename(journal, `${journal}.held`);
				await mkdir(journal);
				try {
					await a.session.prompt("/cursor-fast");
					await a.session.prompt("/cursor-http off");
				} finally {
					await rm(journal, { recursive: true });
					await rename(`${journal}.held`, journal);
				}
				const agentDir = requireString(process.env["PI_CODING_AGENT_DIR"], "PI_CODING_AGENT_DIR");
				assert.deepEqual(JSON.parse(await readFile(join(agentDir, "cursor-sdk.json"), "utf8")), {
					fastDefaults: { fixture: false },
					local: { useHttp1ForAgent: false },
				});
				assert.doesNotMatch(await readFile(journal, "utf8"), /"fast":false|"enabled":false/);
				const lastSend = () => ({
					fast: modelParamValue(createdAgentForLastSend(), "fast"),
					transport: state.configured.at(-1),
				});
				await b.session.prompt("B keeps its own branch preferences");
				const sibling = lastSend();
				await create("authority-C");
				const firstUserEntry = requireDefined(
					a.manager.getEntries().find((entry) => entry.type === "message" && entry.message.role === "user"),
					"first user entry",
				);
				await a.session.navigateTree(firstUserEntry.id, { summarize: false });
				await a.session.prompt("A keeps its saved global preferences after branch restore");
				assertLastAssistantStopped(a.session);
				assert.deepEqual(
					{ sibling, owner: lastSend() },
					{
						sibling: { fast: "true", transport: { local: { useHttp1ForAgent: true } } },
						owner: { fast: "false", transport: { local: { useHttp1ForAgent: false } } },
					},
				);
				await retainNativeEvidence("preference-authority-owner", a.manager, a.cwd);
			});
		},
	),
);

registeredTests.push(
	test(
		"native sibling CLI flags stay owned by their run across sibling binds and reload",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create, copyExtension }) => {
				const a = await create("cli-A", {
					flags: {
						"cursor-runtime": "local",
						"cursor-mode": "plan",
						"cursor-fast": true,
						"cursor-local-force": true,
					},
				});
				const b = await create("cli-B", {
					flags: {
						"cursor-runtime": "cloud",
						"cursor-cloud-env": "CLI_B_ENV",
						"cursor-cloud-env-type": "poll",
						"cursor-cloud-env-name": "B environment",
						"cursor-mode": "agent",
						"cursor-no-fast": true,
					},
				});
				const beforeB = b.manager.getEntries();
				await a.session.prompt("A CLI remains owned after cloud B binds");
				assertLastAssistantStopped(a.session);
				const agent = createdAgentForLastSend();
				assert.equal(agent.options.local?.cwd, a.cwd);
				assert.equal(agent.options.mode, "plan");
				assert.equal(modelParamValue(agent, "fast"), "true");
				assert.equal(lastRecordedSend().force, true);
				assert.deepEqual(b.manager.getEntries(), beforeB);
				const c = await create("cli-C", { flags: { "cursor-runtime": "local", "cursor-local-force": true } });
				await a.session.prompt("A force was already consumed");
				assert.equal(lastRecordedSend().force, undefined);
				assert.equal(lastRecordedSend().mode, "plan");
				await c.session.prompt("C has its own first force");
				assert.equal(lastRecordedSend().force, true);
				await c.session.prompt("C force only once");
				assert.equal(lastRecordedSend().force, undefined);
				await a.session.bindExtensions({ mode: "rpc" });
				const beforeReloadStream = getCursorStreamSimpleRef(a.session);
				await a.session.reload();
				assert.notEqual(
					getCursorStreamSimpleRef(a.session),
					beforeReloadStream,
					"reload replaces the provider closure",
				);
				await a.session.prompt("A rebinding/reload does not reset its run's force");
				assertLastAssistantStopped(a.session);
				assert.equal(lastRecordedSend().force, undefined);
				assert.equal(lastRecordedSend().mode, "plan");
				try {
					process.env["PI_CURSOR_LOCAL_FORCE"] = "1";
					await a.session.prompt("environment local force fires once");
					assert.equal(lastRecordedSend().force, true);
					await a.session.reload();
					await a.session.prompt("reload does not rearm consumed environment force");
					assert.equal(lastRecordedSend().force, undefined);
					const reevaluatedA = await create("cli-A-copy", {
						cwd: a.cwd,
						manager: a.manager,
						extensionPath: await copyExtension("cli-A-copy"),
						flags: { "cursor-runtime": "local", "cursor-mode": "agent", "cursor-local-force": true },
					});
					const sendsBeforeA = state.sends.length;
					await a.session.prompt("A keeps plan mode after separate extension copy binds agent mode on same manager");
					assertLastAssistantStopped(a.session);
					assert.equal(state.sends.length, sendsBeforeA + 1);
					assert.equal(lastRecordedSend().mode, "plan");
					assert.equal(lastRecordedSend().force, undefined);
					await a.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
					const sendsBeforeCopy = state.sends.length;
					await reevaluatedA.session.prompt("separate module graph does not rearm consumed CLI or environment force");
					assertLastAssistantStopped(reevaluatedA.session);
					assert.equal(state.sends.length, sendsBeforeCopy + 1);
					assert.equal(lastRecordedSend().mode, "agent");
					assert.equal(lastRecordedSend().force, undefined);
					const d1 = await create("cli-D-1", {
						extensionPath: await copyExtension("cli-D-1"),
						flags: { "cursor-runtime": "local", "cursor-local-force": true },
					});
					const d2 = await create("cli-D-2", {
						cwd: d1.cwd,
						manager: d1.manager,
						extensionPath: await copyExtension("cli-D-2"),
						flags: { "cursor-runtime": "local", "cursor-local-force": true },
					});
					await d1.session.prompt("pre-bound D1 consumes shared manager force once");
					assertLastAssistantStopped(d1.session);
					assert.equal(lastRecordedSend().force, true);
					await d1.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
					await d2.session.prompt("pre-bound D2 observes consumed manager force without rebinding");
					assertLastAssistantStopped(d2.session);
					assert.equal(lastRecordedSend().force, undefined);
				} finally {
					/** @type {unknown} */
					const envForce = Reflect.get(globalThis, Symbol.for("pi-cursor-sdk.env-local-force.v1"));
					if (isRecord(envForce)) {
						envForce["consumed"] = false;
					}
				}
			});
		},
	),
);

registeredTests.push(
	test(
		"native CLI flags stay owned by their run across persisted new, resume and fork",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ root, create }) => {
				const name = "cli-persisted";
				const cwd = join(root, name);
				const agentDir = requireString(process.env["PI_CODING_AGENT_DIR"], "PI_CODING_AGENT_DIR");
				await mkdir(cwd);
				const flags = { "cursor-runtime": "local", "cursor-local-force": true };
				const newManager = () => SessionManager.create(cwd, join(root, "sessions"));
				/**
				 * @param {ReturnType<typeof SessionManager.create>} manager
				 * @param {{ value: boolean }} [failNext]
				 */
				const launch = (manager, failNext = { value: false }) =>
					createAgentSessionRuntime(
						async ({ cwd: runtimeCwd, agentDir: runtimeAgentDir, sessionManager, sessionStartEvent }) => {
							if (failNext.value) {
								failNext.value = false;
								throw new Error("simulated replacement failure");
							}
							const { session } = await create(name, {
								cwd: runtimeCwd,
								manager: sessionManager,
								flags,
								...(sessionStartEvent !== undefined ? { sessionStartEvent } : {}),
							});
							return {
								session,
								extensionsResult: session.resourceLoader.getExtensions(),
								services: {
									cwd: runtimeCwd,
									agentDir: runtimeAgentDir,
									modelRuntime: session.modelRuntime,
									settingsManager: session.settingsManager,
									resourceLoader: session.resourceLoader,
									diagnostics: [],
								},
								diagnostics: [],
							};
						},
						{ cwd, agentDir, sessionManager: manager },
					);
				/**
				 * @param {Awaited<ReturnType<typeof launch>>} runtime
				 * @param {string} prompt
				 * @param {boolean | undefined} force
				 */
				const send = async (runtime, prompt, force) => {
					const before = state.sends.length;
					await runtime.session.prompt(prompt);
					assertLastAssistantStopped(runtime.session);
					assert.equal(state.sends.length, before + 1);
					assert.equal(lastRecordedSend().force, force, `${name}: ${prompt}`);
				};

				const original = newManager();
				const runtime = await launch(original);
				const originalFile = requireString(original.getSessionFile(), "original session file");
				await send(runtime, "First send consumes force", true);
				assert.deepEqual(await runtime.newSession(), { cancelled: false });
				assert.notEqual(runtime.session.sessionManager, original);
				await send(runtime, "New does not rearm force", undefined);
				assert.deepEqual(await runtime.switchSession(originalFile), { cancelled: false });
				assert.notEqual(runtime.session.sessionManager, original);
				await send(runtime, "Resuming the original session does not rearm force", undefined);
				const userEntry = requireDefined(
					runtime.session.sessionManager
						.getEntries()
						.findLast((entry) => entry.type === "message" && entry.message.role === "user"),
					"last user entry",
				);
				assert.equal((await runtime.fork(userEntry.id, { position: "at" })).cancelled, false);
				await send(runtime, "Fork does not rearm force", undefined);

				const failNext = { value: false };
				const failing = await launch(newManager(), failNext);
				await send(failing, "Consumed before failed replacement", true);
				failNext.value = true;
				await assert.rejects(() => failing.newSession(), /simulated replacement failure/);

				// Orphaned handoff from a failed persisted /resume must not consume an unconsumed runtime's same F -> T resume.
				const resumeTarget = newManager();
				const resumeTargetRuntime = await launch(resumeTarget);
				const resumeTargetFile = requireString(resumeTarget.getSessionFile(), "resume target session file");
				await send(resumeTargetRuntime, "Seed resume target", true);
				const failingResume = await launch(SessionManager.open(originalFile), failNext);
				await send(failingResume, "Consumed before failed resume", true);
				failNext.value = true;
				await assert.rejects(() => failingResume.switchSession(resumeTargetFile), /simulated replacement failure/);

				const armedOnSameSource = await launch(SessionManager.open(originalFile));
				assert.deepEqual(await armedOnSameSource.switchSession(resumeTargetFile), { cancelled: false });
				await send(armedOnSameSource, "Armed runtime retains force after prior failed resume on same F -> T", true);

				// In-memory (--no-session) -> persisted /resume must not rearm consumed CLI force.
				const inMemory = await launch(SessionManager.inMemory(cwd));
				await send(inMemory, "In-memory first send consumes force", true);
				assert.deepEqual(await inMemory.switchSession(originalFile), { cancelled: false });
				await send(inMemory, "In-memory -> persisted resume does not rearm force", undefined);

				const armed = await launch(newManager());
				assert.deepEqual(await armed.newSession(), { cancelled: false });
				assert.deepEqual(await armed.switchSession(originalFile), { cancelled: false });
				await send(armed, "First send still consumes force after unrelated failed replacement", true);
				await send(armed, "Second send does not force", undefined);
			});
		},
	),
);

registeredTests.push(
	test(
		"branch runtime, plan, fast and HTTP preferences remain owned by A after differently configured B binds",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				/** @type {Array<[string, unknown]>} */
				const prefsA = [
					["cursor-runtime-state", { runtime: "local" }],
					["cursor-mode-state", { mode: "plan" }],
					["cursor-fast-state", { modelId: "fixture", fast: true }],
					["cursor-http1-state", { enabled: true }],
				];
				/** @type {Array<[string, unknown]>} */
				const prefsB = [
					["cursor-runtime-state", { runtime: "cloud", cloudAcknowledged: true }],
					["cursor-mode-state", { mode: "agent" }],
					["cursor-fast-state", { modelId: "fixture", fast: false }],
					["cursor-http1-state", { enabled: false }],
				];
				const a = await create("settings-A", { preferences: prefsA });
				const b = await create("settings-B", { preferences: prefsB });
				const beforeB = b.manager.getEntries();
				await a.session.prompt("A owned configuration");
				assertLastAssistantStopped(a.session);
				const agent = createdAgentForLastSend();
				assert.equal(agent.options.local?.cwd, a.cwd);
				assert.equal(agent.options.mode, "plan");
				assert.equal(lastRecordedSend().mode, "plan");
				assert.equal(modelParamValue(agent, "fast"), "true");
				assert.deepEqual(state.configured.at(-1), { local: { useHttp1ForAgent: true } });
				assert.deepEqual(b.manager.getEntries(), beforeB);
			});
		},
	),
);

await Promise.all(registeredTests);
