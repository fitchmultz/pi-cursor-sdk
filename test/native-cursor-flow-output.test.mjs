import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { setImmediate as nextTick } from "node:timers/promises";
import {
	concurrentFixture,
	retainNativeEvidence,
	setupNativeCursorHarness,
	state,
} from "./helpers/native-cursor-harness.mjs";
import {
	bootstrapCapture,
	capabilityNotices,
	captureNativeOutput,
	lastSend,
	sessionFile,
} from "./helpers/native-cursor-flow-support.mjs";

setupNativeCursorHarness();

/** @type {Promise<void>[]} */
const pending = [];

pending.push(
	test(
		"native request receipts route bounded capability notices only to their owning persisted session",
		{ timeout: 30000 },
		async (t) => {
			await captureNativeOutput((retained) =>
				concurrentFixture(t, async ({ create }) => {
					const a = await create("notice-owner"),
						b = await create("notice-sibling");
					const { plugin, parser } = await bootstrapCapture();
					state.outputByCwd.set(a.cwd, [{ stream: "stderr", bytes: plugin + plugin + parser + "\n" }]);
					await Promise.all([a.session.prompt("notice owner request"), b.session.prompt("notice sibling request")]);
					const persisted = await readFile(sessionFile(a.manager), "utf8");
					const notices = capabilityNotices(a.manager);
					assert.deepEqual(
						notices.map((e) => e["kind"]),
						["outsidePlugin", "parserUnavailable"],
					);
					assert.ok(notices.every((e) => typeof e["message"] === "string" && e["message"].length < 200));
					assert.doesNotMatch(
						persisted,
						/symlink target|\/outside|local-root|managed_skills|natives are unavailable in this artifact/,
					);
					assert.doesNotMatch(await readFile(sessionFile(b.manager), "utf8"), /capability-notice/);
					assert.match(retained.join(""), /Cursor skipped a local plugin/);
					assert.match(retained.join(""), /Cursor shell analysis is degraded/);
					assert.doesNotMatch(retained.join(""), /local-plugins-bootstrap|managed_skills|shell-parser:/);
					await a.session.prompt("after notices");
					assert.doesNotMatch(
						lastSend().message.text,
						/Cursor skipped a local plugin|Cursor shell analysis is degraded/,
					);
					await retainNativeEvidence("native-notice-owner", a.manager, a.cwd);
					await retainNativeEvidence("native-notice-sibling", b.manager, b.cwd);
				}),
			);
		},
	),
);

pending.push(
	test(
		"one process sink spans actual Pi reload awaits and keeps post-reload notices request-owned",
		{ timeout: 60000 },
		async (t) => {
			await captureNativeOutput((retained) =>
				concurrentFixture(t, async ({ create }) => {
					const owner = await create("reload-output");
					const loader = owner.session.resourceLoader;
					const reload = loader.reload.bind(loader);
					const successfulReload = t.mock.method(loader, "reload", async () => {
						// AgentSession.reload has shut down/inactivated the old runtime here,
						// but has not constructed or started the replacement extension runtime.
						await nextTick();
						process.stdout.write("12:34:56.789 INFO  LocalCursorRulesService load completed\n");
						return reload();
					});
					try {
						await owner.session.reload();
					} finally {
						successfulReload.mock.restore();
					}
					assert.doesNotMatch(retained.join(""), /LocalCursorRulesService load completed/);
					const { plugin, parser } = await bootstrapCapture();
					state.outputByCwd.set(owner.cwd, [{ stream: "stderr", bytes: plugin + parser + "\n" }]);
					await owner.session.prompt("notices after actual extension reload");
					const notices = capabilityNotices(owner.manager);
					assert.deepEqual(
						notices.map((e) => e["kind"]),
						["outsidePlugin", "parserUnavailable"],
					);
					assert.doesNotMatch(retained.join(""), /local-plugins-bootstrap|shell-parser:/);
					assert.match(retained.join(""), /Cursor skipped a local plugin/);
					const failedReload = t.mock.method(loader, "reload", async () => {
						await nextTick();
						process.stdout.write("12:34:56.789 INFO  AgentSkillsCursorRulesService load completed\n");
						throw new Error("offline reload failure");
					});
					try {
						await assert.rejects(owner.session.reload(), /offline reload failure/);
					} finally {
						failedReload.mock.restore();
					}
					process.stderr.write("[hooks] unrelated reload failure remains visible\n");
					assert.doesNotMatch(retained.join(""), /Service load completed/);
					assert.match(retained.join(""), /unrelated reload failure remains visible/);
				}),
			);
		},
	),
);

await Promise.all(pending);
