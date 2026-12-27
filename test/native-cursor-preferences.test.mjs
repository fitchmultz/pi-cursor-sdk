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

test(
	"a failed journal append keeps saved global fast and HTTP authority owned by that session",
	{ timeout: 60000 },
	async (t) => {
		await concurrentFixture(t, async ({ create }) => {
			const preferences = [
				["cursor-fast-state", { modelId: "fixture", fast: true }],
				["cursor-http1-state", { enabled: true }],
			];
			const a = await create("authority-A", { preferences });
			const b = await create("authority-B", { preferences });
			await a.session.prompt("A journal exists before the failed append");
			const journal = a.manager.getSessionFile();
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
			assert.deepEqual(JSON.parse(await readFile(join(process.env.PI_CODING_AGENT_DIR, "cursor-sdk.json"), "utf8")), {
				fastDefaults: { fixture: false },
				local: { useHttp1ForAgent: false },
			});
			assert.doesNotMatch(await readFile(journal, "utf8"), /"fast":false|"enabled":false/);
			const lastSend = () => ({
				fast: state.created
					.find((entry) => entry.agentId === state.sends.at(-1).agentId)
					.options.model.params.find((parameter) => parameter.id === "fast").value,
				transport: state.configured.at(-1),
			});
			await b.session.prompt("B keeps its own branch preferences");
			const sibling = lastSend();
			await create("authority-C");
			const firstRequest = a.manager
				.getEntries()
				.find((entry) => entry.type === "message" && entry.message.role === "user").id;
			await a.session.navigateTree(firstRequest, { summarize: false });
			await a.session.prompt("A keeps its saved global preferences after branch restore");
			assert.equal(a.session.messages.at(-1).stopReason, "stop", a.session.messages.at(-1).errorMessage);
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
);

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
			assert.equal(a.session.messages.at(-1).stopReason, "stop", a.session.messages.at(-1).errorMessage);
			const agent = state.created.find((entry) => entry.agentId === state.sends.at(-1).agentId);
			assert.equal(agent.options.local.cwd, a.cwd);
			assert.equal(agent.options.mode, "plan");
			assert.equal(agent.options.model.params.find((parameter) => parameter.id === "fast").value, "true");
			assert.equal(state.sends.at(-1).force, true);
			assert.deepEqual(b.manager.getEntries(), beforeB);
			const c = await create("cli-C", { flags: { "cursor-runtime": "local", "cursor-local-force": true } });
			await a.session.prompt("A force was already consumed");
			assert.equal(state.sends.at(-1).force, undefined);
			assert.equal(state.sends.at(-1).mode, "plan");
			await c.session.prompt("C has its own first force");
			assert.equal(state.sends.at(-1).force, true);
			await c.session.prompt("C force only once");
			assert.equal(state.sends.at(-1).force, undefined);
			await a.session.bindExtensions({ mode: "rpc" });
			const beforeReloadStream = a.session.modelRuntime.getProvider("cursor").streamSimple;
			await a.session.reload();
			assert.notEqual(
				a.session.modelRuntime.getProvider("cursor").streamSimple,
				beforeReloadStream,
				"reload replaces the provider closure",
			);
			await a.session.prompt("A rebinding/reload does not reset its run's force");
			assert.equal(a.session.messages.at(-1).stopReason, "stop", a.session.messages.at(-1).errorMessage);
			assert.equal(state.sends.at(-1).force, undefined);
			assert.equal(state.sends.at(-1).mode, "plan");
			try {
				process.env.PI_CURSOR_LOCAL_FORCE = "1";
				await a.session.prompt("environment local force fires once");
				assert.equal(state.sends.at(-1).force, true);
				await a.session.reload();
				await a.session.prompt("reload does not rearm consumed environment force");
				assert.equal(state.sends.at(-1).force, undefined);
				const reevaluatedA = await create("cli-A-copy", {
					cwd: a.cwd,
					manager: a.manager,
					extensionPath: await copyExtension("cli-A-copy"),
					flags: { "cursor-runtime": "local", "cursor-mode": "agent", "cursor-local-force": true },
				});
				const sendsBeforeA = state.sends.length;
				await a.session.prompt("A keeps plan mode after separate extension copy binds agent mode on same manager");
				assert.equal(a.session.messages.at(-1).stopReason, "stop", a.session.messages.at(-1).errorMessage);
				assert.equal(state.sends.length, sendsBeforeA + 1);
				assert.equal(state.sends.at(-1).mode, "plan");
				assert.equal(state.sends.at(-1).force, undefined);
				await a.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				const sendsBeforeCopy = state.sends.length;
				await reevaluatedA.session.prompt("separate module graph does not rearm consumed CLI or environment force");
				assert.equal(
					reevaluatedA.session.messages.at(-1).stopReason,
					"stop",
					reevaluatedA.session.messages.at(-1).errorMessage,
				);
				assert.equal(state.sends.length, sendsBeforeCopy + 1);
				assert.equal(state.sends.at(-1).mode, "agent");
				assert.equal(state.sends.at(-1).force, undefined);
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
				assert.equal(d1.session.messages.at(-1).stopReason, "stop", d1.session.messages.at(-1).errorMessage);
				assert.equal(state.sends.at(-1).force, true);
				await d1.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				await d2.session.prompt("pre-bound D2 observes consumed manager force without rebinding");
				assert.equal(d2.session.messages.at(-1).stopReason, "stop", d2.session.messages.at(-1).errorMessage);
				assert.equal(state.sends.at(-1).force, undefined);
			} finally {
				const envForce = globalThis[Symbol.for("pi-cursor-sdk.env-local-force.v1")];
				if (envForce) {
					envForce.consumed = false;
				}
			}
		});
	},
);

test(
	"native CLI flags stay owned by their run across persisted new, resume and fork",
	{ timeout: 60000 },
	async (t) => {
		await concurrentFixture(t, async ({ root, create }) => {
			const name = "cli-persisted";
			const cwd = join(root, name);
			const agentDir = process.env.PI_CODING_AGENT_DIR;
			await mkdir(cwd);
			const flags = { "cursor-runtime": "local", "cursor-local-force": true };
			const newManager = () => SessionManager.create(cwd, join(root, "sessions"));
			const launch = (manager, failNext = { value: false }) =>
				createAgentSessionRuntime(
					async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
						if (failNext.value) {
							failNext.value = false;
							throw new Error("simulated replacement failure");
						}
						const { session } = await create(name, { cwd, manager: sessionManager, flags, sessionStartEvent });
						return { session, services: { cwd, agentDir }, diagnostics: [] };
					},
					{ cwd, agentDir, sessionManager: manager },
				);
			const send = async (runtime, prompt, force) => {
				const before = state.sends.length;
				await runtime.session.prompt(prompt);
				const last = runtime.session.messages.at(-1);
				assert.equal(last.stopReason, "stop", last.errorMessage);
				assert.equal(state.sends.length, before + 1);
				assert.equal(state.sends.at(-1).force, force, `${name}: ${prompt}`);
			};

			const original = newManager();
			const runtime = await launch(original);
			const originalFile = original.getSessionFile();
			await send(runtime, "First send consumes force", true);
			assert.deepEqual(await runtime.newSession(), { cancelled: false });
			assert.notEqual(runtime.session.sessionManager, original);
			await send(runtime, "New does not rearm force", undefined);
			assert.deepEqual(await runtime.switchSession(originalFile), { cancelled: false });
			assert.notEqual(runtime.session.sessionManager, original);
			await send(runtime, "Resuming the original session does not rearm force", undefined);
			const userEntry = runtime.session.sessionManager
				.getEntries()
				.findLast((entry) => entry.type === "message" && entry.message.role === "user");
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
			const resumeTargetFile = resumeTarget.getSessionFile();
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
);

test(
	"branch runtime, plan, fast and HTTP preferences remain owned by A after differently configured B binds",
	{ timeout: 60000 },
	async (t) => {
		await concurrentFixture(t, async ({ create }) => {
			const a = await create("settings-A", {
				preferences: [
					["cursor-runtime-state", { runtime: "local" }],
					["cursor-mode-state", { mode: "plan" }],
					["cursor-fast-state", { modelId: "fixture", fast: true }],
					["cursor-http1-state", { enabled: true }],
				],
			});
			const b = await create("settings-B", {
				preferences: [
					["cursor-runtime-state", { runtime: "cloud", cloudAcknowledged: true }],
					["cursor-mode-state", { mode: "agent" }],
					["cursor-fast-state", { modelId: "fixture", fast: false }],
					["cursor-http1-state", { enabled: false }],
				],
			});
			const beforeB = b.manager.getEntries();
			await a.session.prompt("A owned configuration");
			assert.equal(a.session.messages.at(-1).stopReason, "stop");
			const agent = state.created.find((entry) => entry.agentId === state.sends.at(-1).agentId);
			assert.equal(agent.options.local.cwd, a.cwd);
			assert.equal(agent.options.mode, "plan");
			assert.equal(state.sends.at(-1).mode, "plan");
			assert.equal(agent.options.model.params.find((parameter) => parameter.id === "fast").value, "true");
			assert.deepEqual(state.configured.at(-1), { local: { useHttp1ForAgent: true } });
			assert.deepEqual(b.manager.getEntries(), beforeB);
		});
	},
);
