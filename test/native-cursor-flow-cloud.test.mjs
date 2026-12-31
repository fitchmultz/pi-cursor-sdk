import assert from "node:assert/strict";
import test from "node:test";
import { concurrentFixture, setupNativeCursorHarness, state } from "./helpers/native-cursor-harness.mjs";
import { cloudJournal, deferred, required, sessionFile } from "./helpers/native-cursor-flow-support.mjs";
import { CLOUD_LIFECYCLE_ENTRY_TYPE } from "../shared/cursor-cloud-lifecycle-constants.mjs";

/** @typedef {import("@earendil-works/pi-coding-agent").SessionManager} Manager */

setupNativeCursorHarness();

/** @type {Promise<void>[]} */
const pending = [];

const offlineCloudAgent = "bc-00000000-0000-0000-0000-000000000234";
/** @param {Manager} manager */
function appendCloudRecord(manager) {
	return manager.appendCustomEntry(CLOUD_LIFECYCLE_ENTRY_TYPE, {
		action: "record",
		runtime: "cloud",
		agentId: offlineCloudAgent,
		timestamp: new Date().toISOString(),
	});
}

pending.push(
	test(
		"owning public manager cannot acquire Cloud delete authority by switching branches during auth",
		{ timeout: 60000 },
		async (t) => {
			await concurrentFixture(t, async ({ create }) => {
				const a = await create("cloud-auth");
				await a.session.prompt("persist original branch");
				const originalLeaf = required(a.manager.getLeafId());
				const targetLeaf = appendCloudRecord(a.manager);
				a.manager.branch(originalLeaf);
				const entered = deferred();
				/** @type {PromiseWithResolvers<string>} */
				const auth = Promise.withResolvers();
				const registry = a.session.extensionRunner.getModelRegistry();
				registry.getApiKeyForProvider = () => {
					entered.resolve();
					return auth.promise;
				};
				const before = state.cloudMutations.length;
				const command = a.session.prompt(`/cursor-cloud delete ${offlineCloudAgent} --yes`);
				try {
					await entered.promise;
					a.manager.branch(targetLeaf);
				} finally {
					auth.resolve("offline-fixture-only");
					await command;
				}
				assert.equal(
					state.cloudMutations.length,
					before,
					"unrecorded originating branch cannot borrow the newly selected branch's authority",
				);
				assert.deepEqual(await cloudJournal(a.manager), [], "no destructive intent after authority changed");
			});
		},
	),
);

for (const transition of ["branch", "reload", "shutdown"]) {
	pending.push(
		test(
			`Cloud SDK completion survives owning ${transition} in the original durable journal`,
			{ timeout: 60000 },
			async (t) => {
				await concurrentFixture(t, async ({ create }) => {
					const a = await create(`cloud-${transition}`);
					await a.session.prompt("persist cloud command owner");
					const originalLeaf = required(a.manager.getLeafId());
					const recordLeaf = appendCloudRecord(a.manager);
					const entered = deferred();
					const release = deferred();
					state.cloudMutationWait = { entered, release };
					const before = state.cloudMutations.length;
					const command = a.session.prompt(`/cursor-cloud delete ${offlineCloudAgent} --yes`);
					let postStartLeaf;
					let selectedLeaf;
					try {
						await entered.promise;
						postStartLeaf = a.manager.getLeafId();
						const intent = required((await cloudJournal(a.manager)).at(-1));
						assert.equal(intent["action"], "delete_intent");
						assert.equal(intent["anchorEntryId"], recordLeaf);
						if (transition === "branch") {
							a.manager.branch(originalLeaf);
						} else if (transition === "reload") {
							await a.session.reload();
						} else {
							await a.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
						}
						selectedLeaf = a.manager.getLeafId();
					} finally {
						release.resolve();
						await command;
					}
					const journal = await cloudJournal(a.manager);
					assert.deepEqual(
						journal.map((e) => e["action"]),
						["delete_intent", "delete"],
					);
					assert.equal(
						required(journal.at(-1))["anchorEntryId"],
						postStartLeaf,
						"completion retains its original post-start anchor",
					);
					assert.ok(journal.every((e) => e["sessionFile"] === sessionFile(a.manager)));
					assert.equal(state.cloudMutations.length, before + 1);
					assert.equal(a.manager.getLeafId(), selectedLeaf, "no mirror into the replacement/current branch");
				});
			},
		),
	);
}

await Promise.all(pending);
