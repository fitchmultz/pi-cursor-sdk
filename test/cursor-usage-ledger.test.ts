import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { Agent, type AgentUsage, type SDKAgent } from "@cursor/sdk";
import assert from "node:assert/strict";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	captureCursorUsageRecorder,
	readCursorUsageView,
	registerCursorUsageLedger,
	refreshCursorUsageView,
} from "../src/cursor-usage-ledger.js";
import {
	createExtensionCommandContext,
	createExtensionTestContext,
	createPiHarness,
	makeAssistantMessage,
	makeModel,
} from "./helpers/pi-harness.js";
import { registerCursorUsageCommand, renderCursorUsageView } from "../src/cursor-usage-command.js";
import { required } from "./helpers/required.js";
import { asMockSdkAgent } from "./helpers/sdk-fixtures.js";
import { asRecord, getField } from "../src/cursor-record-utils.js";

function parseEntry(line: string) {
	return required(asRecord(JSON.parse(line)));
}
function usageJournal(root: string) {
	return join(root, required(readdirSync(root).find((name) => name.endsWith(".journal"))));
}

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) {
		rmSync(root, { recursive: true, force: true });
	}
});
const cached = { inputTokens: 136, outputTokens: 3, cacheReadTokens: 4096, cacheWriteTokens: 0, totalTokens: 4235 };
const bill = (tokens = cached, chargedCents = 0.2): AgentUsage => ({
	usage: tokens,
	cost: { rawCostCents: 0.3, chargedCents },
	runs: [{ runId: "uuid-a", usage: tokens, cost: { rawCostCents: 0.3, chargedCents } }],
});
function setup(relativeSessionDir = false) {
	const root = mkdtempSync(join(tmpdir(), "cursor-usage-test-"));
	roots.push(root);
	let manager = SessionManager.create(root, relativeSessionDir ? relative(process.cwd(), root) : root);
	manager.appendMessage({ role: "user", content: "not exported", timestamp: 1 });
	manager.appendMessage(makeAssistantMessage());
	const harness = createPiHarness();
	const pi = harness;
	harness.appendEntry.mockImplementation((kind, data) => {
		manager.appendCustomEntry(kind, data);
	});
	registerCursorUsageLedger(pi);
	registerCursorUsageCommand(pi);
	const notify = vi.fn<ReturnType<typeof createExtensionTestContext>["ui"]["notify"]>();
	const ctx = () => {
		const base = createExtensionTestContext({ cwd: root });
		return { ...base, sessionManager: manager, ui: { ...base.ui, notify } };
	};
	const start = (sdkAgent: SDKAgent, options = {}) =>
		captureCursorUsageRecorder(pi, ctx()).start({
			agent: sdkAgent,
			runtime: "local",
			model: makeModel(),
			modelSelection: { id: "test-model" },
			purpose: "normal",
			resumed: false,
			newlyCreated: true,
			...options,
		});
	return {
		root,
		harness,
		pi,
		ctx,
		start,
		notify,
		get manager() {
			return manager;
		},
		replace(next: SessionManager) {
			manager = next;
		},
	};
}
function agent(getUsage: SDKAgent["getUsage"] = async () => bill()): SDKAgent {
	return asMockSdkAgent({ agentId: "agent-test", getUsage });
}
describe("origin usage recorder and supported view", () => {
	it("records an absolute origin when Pi creates a session in a relative directory", async () => {
		const s = setup(true);
		const sessionFile = required(s.manager.getSessionFile());
		expect(isAbsolute(sessionFile)).toBe(false);
		await s.start(agent());

		const view = readCursorUsageView(s.pi, s.ctx());
		expect(view).toMatchObject({
			origin: { sessionFile: resolve(sessionFile) },
			persistenceStatus: "ok",
			records: [{ kind: "start", origin: { sessionFile: resolve(sessionFile) } }],
		});
	});

	it("isolates legacy relative claims without resolving them against cwd or breaking valid branch history", async () => {
		const s = setup();
		const rootLeaf = required(s.manager.getLeafId());
		await s.start(agent());
		const sessionFile = required(s.manager.getSessionFile());
		const lines = readFileSync(sessionFile, "utf8")
			.trimEnd()
			.split("\n")
			.map((line) => {
				const entry = parseEntry(line);
				if (entry["customType"] !== "pi-cursor-sdk:usage-origin-v1") {
					return line;
				}
				required(asRecord(getField(entry["data"], "origin")))["sessionFile"] = relative(process.cwd(), sessionFile);
				return JSON.stringify(entry);
			});
		writeFileSync(sessionFile, `${lines.join("\n")}\n`);
		s.replace(SessionManager.open(sessionFile));

		const legacyView = readCursorUsageView(s.pi, s.ctx());
		expect(legacyView.persistenceStatus).toBe("incomplete");
		expect(legacyView.lineageGaps).toContainEqual(expect.stringContaining("relative sessionFile"));
		expect(legacyView.records).toEqual([]);

		// A valid sibling branch remains readable even with a legacy relative claim off-branch.
		s.manager.branch(rootLeaf);
		await s.start(asMockSdkAgent({ agentId: "agent-valid", getUsage: async () => bill() }));
		const activeView = readCursorUsageView(s.pi, s.ctx());
		expect(activeView.persistenceStatus).toBe("ok");
		expect(activeView.lineageGaps).toEqual([]);
		const data: unknown = expect.objectContaining({ agentId: "agent-valid" });
		expect(activeView.records).toContainEqual(expect.objectContaining({ kind: "start", data }));
	});

	it("preserves an optional Pi image-output rate when reopening the usage journal", async () => {
		const s = setup();
		const model = makeModel();
		const cost = { ...model.cost, imageOutput: 12 };
		await s.start(agent(), { model: { ...model, cost } });

		s.replace(SessionManager.open(required(s.manager.getSessionFile())));
		const view = readCursorUsageView(s.pi, s.ctx());
		expect(view.records.find((record) => record.kind === "start")).toMatchObject({ data: { model: { cost } } });
	});
	it("keeps raw cache correction, reported snapshots, repeated/revised aggregate bills and restart separate", async () => {
		const s = setup();
		const snapshots = vi.fn<SDKAgent["getUsage"]>().mockResolvedValue(bill());
		const turn = await s.start(agent(snapshots));
		turn.observeRawTurn({ inputTokens: 4232, outputTokens: 3, cacheReadTokens: 4096, cacheWriteTokens: 0 });
		await turn.recordRun({ runId: "run-client", requestId: "request-client" });
		await turn.recordTerminal({
			status: "success",
			waitUsage: { ...cached, inputTokens: 4232, totalTokens: 8331 },
			handleUsage: { ...cached, inputTokens: 4232, totalTokens: 8331 },
		});
		await turn.recordSnapshot();
		let view = readCursorUsageView(s.pi, s.ctx());
		expect(view.correctedRawTotal).toEqual(cached);
		expect(view.agents[0]?.wholeAgent?.usage).toEqual(cached);
		expect(view.records.find((record) => record.kind === "terminal")).toMatchObject({
			waitUsage: { totalTokens: 8331 },
		});
		const larger = { ...cached, outputTokens: 500003, totalTokens: 504235 };
		snapshots.mockResolvedValue({
			usage: larger,
			cost: { rawCostCents: 0.1, chargedCents: 0.05 },
			runs: [{ runId: "uuid-a", usage: cached, cost: { rawCostCents: 0.1, chargedCents: 0.05 } }],
		});
		await turn.recordSnapshot();
		view = readCursorUsageView(s.pi, s.ctx());
		expect(view.agents[0]?.wholeAgent?.cost?.chargedCents).toBe(0.05);
		expect(view.agents[0]?.aggregateOnly?.outputTokens).toBe(500000);
		const reopened = SessionManager.open(required(s.manager.getSessionFile()));
		s.replace(reopened);
		const next = await s.start(agent(snapshots), { resumed: true, newlyCreated: false });
		await next.recordSnapshot();
		view = readCursorUsageView(s.pi, s.ctx());
		expect(view.correctedRawTotal.totalTokens).toBe(4235);
		expect(view.agents[0]?.wholeAgent?.usage.totalTokens).toBe(504235);
		expect(view.agents[0]?.unknownHistory).toBe(false);
		expect(JSON.stringify(view)).not.toContain("not exported");
	});
	it("retains unknown inherited history, unavailable then late terminal/billing facts without fiction", async () => {
		const s = setup();
		const fetch = vi.fn<SDKAgent["getUsage"]>().mockRejectedValue(new Error("private credential"));
		const turn = await s.start(agent(fetch), { resumed: true, newlyCreated: false });
		expect(renderCursorUsageView(readCursorUsageView(s.pi, s.ctx()))).toContain(
			"Latest known billed tokens: pending; SDK charged cents: pending; aggregate-only tokens: pending",
		);
		await turn.recordTerminal({ status: "abandon" });
		await turn.recordSnapshot();
		let view = readCursorUsageView(s.pi, s.ctx());
		expect(view.agents[0]).toMatchObject({ billingStatus: "unavailable", unknownHistory: true });
		expect(JSON.stringify(view)).not.toContain("private credential");
		expect(renderCursorUsageView(view)).toContain(
			"Latest known billed tokens: unavailable; SDK charged cents: unavailable; aggregate-only tokens: unavailable",
		);
		expect(renderCursorUsageView(view)).toContain("latest known billed tokens unavailable; charged cents unavailable");
		fetch.mockResolvedValue(bill());
		await turn.recordTerminal({ status: "abort", waitUsage: cached });
		view = readCursorUsageView(s.pi, s.ctx());
		expect(view.records.filter((record) => record.kind === "terminal").map((record) => record.status)).toEqual([
			"abandon",
			"abort",
		]);
		expect(renderCursorUsageView(view)).toContain("unknown historical baseline");
		expect(renderCursorUsageView(view)).toContain("observed-pending-settlement");
		fetch.mockResolvedValue({ usage: cached, runs: [{ runId: "uuid-a", usage: cached }] });
		await turn.recordSnapshot();
		expect(renderCursorUsageView(readCursorUsageView(s.pi, s.ctx()))).toContain(
			"Latest known billed tokens: 4235; SDK charged cents: not reported; aggregate-only tokens: 0",
		);
	});
	it("late completion persists to its original journal without writing a switched session or sibling branch", async () => {
		const s = setup();
		const oldLeaf = required(s.manager.getLeafId());
		let resolveBill!: (value: AgentUsage) => void;
		const turn = await s.start(
			agent(
				() =>
					new Promise((fulfill) => {
						resolveBill = fulfill;
					}),
			),
		);
		const old = s.manager;
		const oldFile = required(old.getSessionFile());
		const pending = turn.recordTerminal({ status: "success" });
		await Promise.resolve();
		await Promise.resolve();
		const next = SessionManager.create(s.root, s.root);
		next.appendMessage(makeAssistantMessage());
		s.replace(next);
		await s.harness.invokeEventWithContext("session_start", { type: "session_start", reason: "resume" }, s.ctx());
		const writes = s.harness.appendEntry.mock.calls.length;
		resolveBill(bill());
		await pending;
		expect(s.harness.appendEntry).toHaveBeenCalledTimes(writes);
		expect(readCursorUsageView(s.pi, s.ctx()).agents).toEqual([]);
		s.replace(SessionManager.open(oldFile));
		await s.harness.invokeEventWithContext("session_start", { type: "session_start", reason: "resume" }, s.ctx());
		expect(readCursorUsageView(s.pi, s.ctx()).agents[0]?.wholeAgent?.usage.totalTokens).toBe(4235);
		s.manager.branch(oldLeaf);
		s.manager.appendMessage({ role: "user", content: "sibling", timestamp: 2 });
		await s.harness.invokeEventWithContext(
			"session_tree",
			{ type: "session_tree", oldLeafId: oldLeaf, newLeafId: required(s.manager.getLeafId()) },
			s.ctx(),
		);
		const before = s.harness.appendEntry.mock.calls.length;
		turn.observeRawTurn({ inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 });
		expect(s.harness.appendEntry).toHaveBeenCalledTimes(before);
		expect(readCursorUsageView(s.pi, s.ctx()).agents).toEqual([]);
	});
	it("failed persistence never advances recognized facts and exposes a guarded warning", async () => {
		const s = setup();
		const turn = await s.start(agent());
		const path = usageJournal(s.root);
		const original = readFileSync(path, "utf8");
		writeFileSync(path, `${original}{"version":1`);
		await expect(turn.recordSnapshot()).rejects.toThrow("incomplete journal frame");
		turn.notePersistenceFailure(new Error("secret"));
		turn.notePersistenceFailure(new Error("secret"));
		expect(s.notify).toHaveBeenCalledTimes(1);
		expect(s.notify.mock.calls[0]?.[0]).not.toContain("secret");
		const view = readCursorUsageView(s.pi, s.ctx());
		expect(view.agents[0]?.wholeAgent).toBeUndefined();
		expect(view.persistenceStatus).toBe("incomplete");
		expect(view.records.filter((record) => record.kind === "billing")).toHaveLength(0);
		expect(view.incompleteJournals).toEqual([s.manager.getSessionId()]);
		const bytes = readFileSync(path);
		const command = required(s.harness._commands.get("cursor-usage"));
		const exported = join(s.root, "torn-export.json");
		await command.handler(`export ${exported}`, {
			...createExtensionCommandContext({ cwd: s.root }),
			sessionManager: s.manager,
		});
		expect(JSON.parse(readFileSync(exported, "utf8"))).toMatchObject({
			persistenceStatus: "incomplete",
			records: [{ kind: "start" }],
		});
		expect(readFileSync(path)).toEqual(bytes);
		await expect(s.start(agent())).rejects.toThrow("incomplete journal frame");
		s.replace(SessionManager.forkFrom(required(s.manager.getSessionFile()), s.root, s.root));
		const recovered = await s.start(agent());
		await recovered.recordSnapshot();
		const recoveryView = readCursorUsageView(s.pi, s.ctx());
		expect(recoveryView.agents[0]?.wholeAgent?.usage).toEqual(cached);
		expect(recoveryView.incompleteJournals).toHaveLength(1);
		expect(readFileSync(path)).toEqual(bytes);
	});
	it("abandon persists a terminal without fetching; the eventual terminal observes billing", async () => {
		const s = setup();
		const fetch = vi.fn<SDKAgent["getUsage"]>(async () => bill());
		const turn = await s.start(agent(fetch));
		expect(await turn.recordTerminal({ status: "abandon" })).toBeUndefined();
		expect(fetch).not.toHaveBeenCalled();
		s.replace(SessionManager.open(required(s.manager.getSessionFile())));
		expect(readCursorUsageView(s.pi, s.ctx()).records.filter((record) => record.kind === "terminal")).toMatchObject([
			{ status: "abandon" },
		]);
		await turn.recordTerminal({ status: "abort" });
		expect(fetch).toHaveBeenCalledTimes(1);
	});
	it("stores growing snapshots linearly in real journals and native mirrors, including row revisions and deletion", async () => {
		const s = setup();
		const fetch = vi.fn<SDKAgent["getUsage"]>();
		const turn = await s.start(agent(fetch));
		const path = usageJournal(s.root);
		const tokens = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 2 };
		const rows: AgentUsage["runs"] = [];
		let halfJournal = 0;
		let halfSession = 0;
		for (let i = 1; i <= 32; i++) {
			rows.push({ runId: `uuid-${i}`, usage: tokens });
			fetch.mockResolvedValue({
				usage: { ...tokens, inputTokens: i, outputTokens: i, totalTokens: i * 2 },
				runs: [...rows],
			});
			await turn.recordSnapshot();
			if (i === 16) {
				halfJournal = readFileSync(path).length;
				halfSession = readFileSync(required(s.manager.getSessionFile())).length;
			}
		}
		expect(readFileSync(path).length).toBeLessThan(halfJournal * 2.4);
		expect(readFileSync(required(s.manager.getSessionFile())).length).toBeLessThan(halfSession * 2.4);
		expect(readCursorUsageView(s.pi, s.ctx()).agents[0]?.wholeAgent?.runs).toHaveLength(32);
		const revised = {
			usage: tokens,
			cost: { rawCostCents: 0.01, chargedCents: 0 },
			runs: [{ runId: "uuid-1", usage: tokens, cost: { rawCostCents: 0.01, chargedCents: 0 } }],
		};
		fetch.mockResolvedValue(revised);
		await turn.recordSnapshot();
		s.replace(SessionManager.open(required(s.manager.getSessionFile())));
		expect(readCursorUsageView(s.pi, s.ctx()).agents[0]?.wholeAgent).toEqual(revised);
		fetch.mockRejectedValue(new Error("unavailable"));
		await turn.recordSnapshot();
		const view = readCursorUsageView(s.pi, s.ctx());
		expect(view.agents[0]).toMatchObject({ billingStatus: "unavailable", wholeAgent: revised });
		expect(renderCursorUsageView(view)).toContain("Latest known billed tokens: 2");
		expect(view.records.filter((record) => record.kind === "billing")).toHaveLength(34);
	});
	it("reloads a cached usage journal when another process appends a frame", async () => {
		const s = setup();
		const turn = await s.start(agent());
		await turn.recordSnapshot();
		const path = usageJournal(s.root);
		expect(readCursorUsageView(s.pi, s.ctx()).records.filter((record) => record.kind === "billing")).toHaveLength(1);
		const frames = readFileSync(path, "utf8").trimEnd().split("\n").map(parseEntry);
		const billing = frames.find((frame) => frame["kind"] === "billing");
		expect(billing).toBeDefined();
		appendFileSync(
			path,
			JSON.stringify({
				...billing,
				id: "external-billing-frame",
				timestamp: "2030-01-01T00:00:00.000Z",
			}) + "\n",
		);
		const view = readCursorUsageView(s.pi, s.ctx());
		expect(view.records.filter((record) => record.kind === "billing")).toHaveLength(2);
	});
	it.each(["date without a time", "duplicate deletions"])("rejects journal records with %s", async (kind) => {
		const s = setup();
		const turn = await s.start(agent());
		await turn.recordSnapshot();
		const path = usageJournal(s.root);
		const frames = readFileSync(path, "utf8").trimEnd().split("\n").map(parseEntry);
		if (kind === "date without a time") {
			required(frames[0])["timestamp"] = "2030-01-01";
		} else {
			required(asRecord(frames[1]?.["observation"]))["deletedRunIds"] = ["old-run", "old-run"];
		}
		writeFileSync(path, frames.map((frame) => JSON.stringify(frame)).join("\n") + "\n");
		expect(() => readCursorUsageView(s.pi, s.ctx())).toThrow("current Cursor usage journal unavailable or invalid");
	});
	it.each(["malformed", "symlink", "directory"])("rejects %s journal safely", async (kind) => {
		const s = setup();
		await s.start(agent());
		const path = usageJournal(s.root);
		if (kind === "directory") {
			rmSync(path);
			mkdirSync(path);
		} else if (kind === "symlink") {
			const target = join(s.root, "target");
			writeFileSync(target, "untouched");
			rmSync(path);
			symlinkSync(target, path);
		} else {
			writeFileSync(path, `${readFileSync(path, "utf8")}{}\n{"torn":`);
		}
		expect(() => readCursorUsageView(s.pi, s.ctx())).toThrow("current Cursor usage journal unavailable or invalid");
		if (kind === "symlink") {
			assert.equal(readFileSync(join(s.root, "target"), "utf8"), "untouched");
		}
	});
	it("forks preserve source lineage and whole-agent facts without attributing shared spend to the new branch", async () => {
		const s = setup();
		const original = await s.start(agent());
		await original.recordSnapshot();
		const sourceFile = required(s.manager.getSessionFile());
		s.replace(SessionManager.forkFrom(sourceFile, s.root, s.root));
		const inherited = await s.start(agent(), { resumed: true, newlyCreated: false });
		await inherited.recordSnapshot();
		const view = readCursorUsageView(s.pi, s.ctx());
		expect(view.agents[0]).toMatchObject({
			sharedAcrossBranches: true,
			unknownHistory: false,
			billingStatus: "ambiguous-shared-lineage",
		});
		expect(view.agents[0]?.wholeAgent).toBeUndefined();
		expect(view.agents[0]?.observationsByOrigin).toHaveLength(2);
		expect(view.agents[0]?.latestAggregate).toBeUndefined();
		expect(view.agents[0]?.observationsByOrigin.map((observation) => observation.latestAggregate?.usage)).toEqual([
			cached,
			cached,
		]);
		expect(new Set(view.records.map((record) => record.origin.sessionId)).size).toBe(2);
		expect(renderCursorUsageView(view)).toContain("not attributable to this branch");
		expect(renderCursorUsageView(view)).toContain(
			"Latest known billed tokens: ambiguous; SDK charged cents: ambiguous; aggregate-only tokens: ambiguous",
		);
	});
	it("keeps journal-only facts on the claimed descendant after mirror failure and reopen, not a sibling", async () => {
		const s = setup();
		const ancestor = required(s.manager.getLeafId());
		s.harness.appendEntry.mockImplementation((kind, data) => {
			if (kind === "pi-cursor-sdk:usage-v1") {
				throw new Error("optional mirror failed");
			}
			s.manager.appendCustomEntry(kind, data);
		});
		const turn = await s.start(agent());
		await turn.recordSnapshot();
		s.manager.appendMessage(makeAssistantMessage());
		s.manager.appendMessage({ role: "user", content: "later", timestamp: 2 });
		s.replace(SessionManager.open(required(s.manager.getSessionFile())));
		expect(readCursorUsageView(s.pi, s.ctx()).agents[0]?.wholeAgent?.usage).toEqual(cached);
		s.manager.branch(ancestor);
		s.manager.appendMessage({ role: "user", content: "sibling", timestamp: 3 });
		const sibling = readCursorUsageView(s.pi, s.ctx());
		expect(sibling.agents).toEqual([]);
		expect(sibling.otherBranchRecords).toHaveLength(2);
		expect(sibling.unclaimedRecords).toEqual([]);
	});
	it("uses append chronology for backward and equal wall-clock snapshot revisions", async () => {
		const s = setup();
		const fetch = vi.fn<SDKAgent["getUsage"]>().mockResolvedValue(bill());
		const turn = await s.start(agent(fetch));
		await turn.recordSnapshot();
		fetch.mockResolvedValue(bill(cached, 0.1));
		await turn.recordSnapshot();
		fetch.mockResolvedValue(bill(cached, 0.05));
		await turn.recordSnapshot();
		const path = usageJournal(s.root);
		const frames = readFileSync(path, "utf8").trim().split("\n").map(parseEntry);
		required(frames[1])["timestamp"] = "2030-01-01T00:00:00Z";
		required(frames[2])["timestamp"] = "1990-01-01T00:00:00Z";
		required(frames[3])["timestamp"] = "1990-01-01T00:00:00Z";
		writeFileSync(path, frames.map((frame) => JSON.stringify(frame)).join("\n") + "\n");
		expect(readCursorUsageView(s.pi, s.ctx()).agents[0]?.wholeAgent?.cost?.chargedCents).toBe(0.05);
	});
	it("preserves unqualified Cloud and invalid LOCAL numeric telemetry without inventing normalization", async () => {
		const s = setup();
		const cloud = await s.start(agent(), { runtime: "cloud" });
		cloud.observeRawTurn(cached);
		const local = await s.start(agent());
		local.observeRawTurn(cached);
		const raw = readCursorUsageView(s.pi, s.ctx()).records.filter((record) => record.kind === "raw");
		expect(raw.map((record) => record.normalization)).toEqual(["cloud-unqualified", "invalid-local-partition"]);
		expect(raw.every((record) => record.corrected === undefined)).toBe(true);
		expect(raw.map((record) => record.reported)).toEqual([cached, cached]);
	});
	it("preserves configured pricing tiers immutably and rejects unknown secret-bearing metadata", async () => {
		const s = setup();
		const model = makeModel();
		const tier = { ...model.cost, inputTokensAbove: 100, input: 7 };
		model.cost = { ...model.cost, tiers: [tier] };
		await s.start(agent(), { model });
		tier.input = 99;
		const start = readCursorUsageView(s.pi, s.ctx()).records.find((record) => record.kind === "start");
		expect(start?.kind === "start" && start.data.model.cost.tiers?.[0]?.input).toBe(7);
		await expect(s.start(agent(), { modelSelection: { id: "model", secret: "not allowed" } })).rejects.toThrow(
			"invalid Cursor model selection",
		);
		await expect(s.start(agent(), { resumed: true, newlyCreated: true })).rejects.toThrow(
			"both resumed and newly created",
		);
	});
	it("rejects nonfinite rates and unsafe tier thresholds before claiming usage", async () => {
		const s = setup();
		const model = makeModel();
		for (const input of [NaN, Infinity]) {
			await expect(s.start(agent(), { model: { ...model, cost: { ...model.cost, input } } })).rejects.toThrow(
				"invalid Cursor model pricing",
			);
		}
		const tiers = [{ ...model.cost, inputTokensAbove: Number.MAX_SAFE_INTEGER + 1 }];
		await expect(s.start(agent(), { model: { ...model, cost: { ...model.cost, tiers } } })).rejects.toThrow(
			"invalid Cursor model pricing",
		);
		expect(s.harness.appendEntry).not.toHaveBeenCalled();
	});
	it("preserves cross-directory fork mirrors and explicitly reports an unavailable inherited journal", async () => {
		const s = setup();
		const turn = await s.start(agent());
		await turn.recordSnapshot();
		const source = required(s.manager.getSessionFile());
		const target = mkdtempSync(join(tmpdir(), "cursor-usage-fork-"));
		roots.push(target);
		s.replace(SessionManager.forkFrom(source, target, target));
		let view = readCursorUsageView(s.pi, s.ctx());
		expect(view.agents[0]?.wholeAgent?.usage).toEqual(cached);
		rmSync(usageJournal(s.root));
		view = readCursorUsageView(s.pi, s.ctx());
		expect(view.agents[0]?.latestAggregate).toEqual({ usage: cached, cost: bill().cost });
		expect(view.lineageGaps).toHaveLength(1);
		expect(view.persistenceStatus).toBe("incomplete");
		expect(view.agents[0]?.wholeAgent).toBeUndefined();
		expect(view.agents[0]?.observationsByOrigin[0]?.wholeAgent).toBeUndefined();
		expect(view.agents[0]?.observationsByOrigin[0]?.incompleteHistory).toBe(true);
		expect(view.agents[0]?.aggregateOnly).toBeUndefined();
		expect(renderCursorUsageView(view)).toContain(
			"Latest known billed tokens: 4235; SDK charged cents: 0.2; aggregate-only tokens: unknown (incomplete run history)",
		);
	});
	it("keeps available aggregate revisions when missing mirrors cannot reconstruct all run history", async () => {
		const s = setup();
		const fetch = vi.fn<SDKAgent["getUsage"]>().mockResolvedValue(bill());
		const turn = await s.start(agent(fetch));
		await turn.recordSnapshot();
		const append = required(s.harness.appendEntry.getMockImplementation());
		s.harness.appendEntry.mockImplementation((kind, data) => {
			if (kind !== "pi-cursor-sdk:usage-v1") {
				append(kind, data);
			}
		});
		const lower = {
			usage: { ...cached, cacheReadTokens: 0, totalTokens: 139 },
			cost: { rawCostCents: 0.15, chargedCents: 0.1 },
			runs: [],
		};
		fetch.mockResolvedValue(lower);
		await turn.recordSnapshot();
		s.harness.appendEntry.mockImplementation(append);
		await turn.recordSnapshot();
		fetch.mockRejectedValue(new Error("unavailable"));
		await turn.recordSnapshot();
		rmSync(usageJournal(s.root));
		const view = readCursorUsageView(s.pi, s.ctx());
		expect(view.persistenceStatus).toBe("incomplete");
		expect(view.agents[0]?.wholeAgent).toBeUndefined();
		expect(view.agents[0]?.lastAttempt).toMatchObject({ status: "unavailable" });
		expect(view.agents[0]?.latestAggregate).toEqual({ usage: lower.usage, cost: lower.cost });
		expect(view.agents[0]?.aggregateOnly).toBeUndefined();
		expect(view.agents[0]?.observationsByOrigin[0]).toMatchObject({
			incompleteHistory: true,
			latestAggregate: { usage: lower.usage, cost: lower.cost },
		});
		expect(view.agents[0]?.observationsByOrigin[0]?.wholeAgent).toBeUndefined();
		expect(view.records.filter((record) => record.kind === "billing")).toHaveLength(3);
		const rendered = renderCursorUsageView(view);
		expect(rendered).toContain(
			"Latest known billed tokens: 139; SDK charged cents: 0.1; aggregate-only tokens: unknown (incomplete run history)",
		);
		expect(rendered).toContain(
			"unavailable; incomplete run history; latest known billed tokens 139; charged cents 0.1",
		);
		const exported = join(s.root, "incomplete-export.json");
		await required(s.harness._commands.get("cursor-usage")).handler(`export ${exported}`, {
			...createExtensionCommandContext({ cwd: s.root }),
			sessionManager: s.manager,
		});
		const agents = parseEntry(readFileSync(exported, "utf8"))["agents"];
		assert.ok(Array.isArray(agents));
		const exportedAgent = required(asRecord(agents[0]));
		expect(exportedAgent["latestAggregate"]).toEqual({ usage: lower.usage, cost: lower.cost });
		expect(exportedAgent).not.toHaveProperty("wholeAgent");
		expect(exportedAgent).not.toHaveProperty("aggregateOnly");
		const observations = exportedAgent["observationsByOrigin"];
		assert.ok(Array.isArray(observations));
		expect(observations[0]).not.toHaveProperty("wholeAgent");
	});
	it("preserves valid other-branch claims copied by a native fork", async () => {
		const s = setup();
		const ancestor = required(s.manager.getLeafId());
		const turn = await s.start(agent());
		await turn.recordSnapshot();
		s.manager.branch(ancestor);
		s.manager.appendMessage({ role: "user", content: "fork from sibling", timestamp: 2 });
		await s.start({ ...agent(), agentId: "agent-sibling" });
		s.replace(SessionManager.forkFrom(required(s.manager.getSessionFile()), s.root, s.root));
		const view = readCursorUsageView(s.pi, s.ctx());
		expect(view.unclaimedRecords).toEqual([]);
		expect(view.otherBranchRecords).toHaveLength(2);
		expect(view.records).toHaveLength(1);
		expect(view.inheritedUnclaimedRecords).toEqual([]);
	});
	it("retains first-turn orphan intent as unclaimed facts when its native claim is lost", async () => {
		const s = setup();
		const beforeClaim = readFileSync(required(s.manager.getSessionFile()), "utf8");
		const turn = await s.start(agent());
		await turn.recordSnapshot();
		const recoveredFile = join(s.root, "recovered-same-native-id.jsonl");
		writeFileSync(recoveredFile, beforeClaim);
		s.replace(SessionManager.open(recoveredFile));
		const view = readCursorUsageView(s.pi, s.ctx());
		expect(view.records).toEqual([]);
		expect(view.agents).toEqual([]);
		expect(view.unclaimedRecords).toHaveLength(2);
		await s.start({ ...agent(), agentId: "agent-sibling" });
		s.replace(SessionManager.forkFrom(required(s.manager.getSessionFile()), s.root, s.root));
		const inherited = readCursorUsageView(s.pi, s.ctx());
		expect(inherited.records).toHaveLength(1);
		expect(inherited.unclaimedRecords).toEqual([]);
		expect(inherited.otherBranchRecords).toEqual([]);
		expect(inherited.inheritedUnclaimedRecords).toHaveLength(2);
	});
	it("fileless one-shot sessions explicitly remain ephemeral without requiring a journal", async () => {
		const s = setup();
		s.replace(SessionManager.inMemory(s.root));
		const turn = await s.start(agent());
		turn.observeRawTurn({ inputTokens: 2, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 });
		await turn.recordTerminal({ status: "success", waitUsage: { invalid: "not stored" } });
		const view = readCursorUsageView(s.pi, s.ctx());
		expect(view.durability).toBe("ephemeral");
		expect(view.correctedRawTotal.totalTokens).toBe(3);
		expect(view.records.find((record) => record.kind === "terminal")).toMatchObject({ invalidReportedUsage: true });
	});
	it("help and missing export arguments are useful in non-UI mode without changing stdout", async () => {
		const s = setup();
		const command = required(s.harness._commands.get("cursor-usage"));
		const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
		const stdout = vi.spyOn(process.stdout, "write");
		try {
			const ctx = { ...createExtensionCommandContext({ cwd: s.root }), sessionManager: s.manager, hasUI: false };
			await command.handler("--help", ctx);
			await command.handler("export", ctx);
			expect(stderr.mock.calls.map((call) => String(call[0])).join("\n")).toContain("16MiB");
			expect(stderr.mock.calls.map((call) => String(call[0])).join("\n")).toContain("export <new-file.json>");
			expect(stdout).not.toHaveBeenCalled();
		} finally {
			stderr.mockRestore();
			stdout.mockRestore();
		}
	});
	it.each([undefined, 47])("refreshes the original team (%s) rather than the newly selected team", async (teamId) => {
		const s = setup();
		await s.start(agent(), { teamId });
		vi.stubEnv("PI_CURSOR_TEAM_ID", "88");
		const usage = vi.spyOn(Agent, "getUsage").mockResolvedValue(bill());
		try {
			const ctx = createExtensionCommandContext({ cwd: s.root });
			vi.spyOn(ctx.modelRegistry, "getApiKeyForProvider").mockResolvedValue("test-key");
			await required(s.harness._commands.get("cursor-usage")).handler("refresh", { ...ctx, sessionManager: s.manager });
			const expected = teamId === undefined ? { apiKey: "test-key" } : { apiKey: "test-key", teamId };
			expect(usage.mock.calls).toStrictEqual([["agent-test", expected]]);
			const view = readCursorUsageView(s.pi, s.ctx());
			expect(view.agents[0]?.teamId).toBe(teamId);
			expect(view.records.at(-1)).toMatchObject({ kind: "refresh", ...(teamId === undefined ? {} : { teamId }) });
		} finally {
			usage.mockRestore();
			vi.unstubAllEnvs();
		}
	});

	it("refreshes retired agents through one public bounded observation and exports without replacing files", async () => {
		const s = setup();
		await s.start(agent());
		const fetch = vi.fn<Parameters<typeof refreshCursorUsageView>[2]>(async () => ({
			status: "observed-pending-settlement" as const,
			snapshot: bill(),
		}));
		const view = await refreshCursorUsageView(s.pi, s.ctx(), fetch);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(view.agents[0]?.wholeAgent?.cost?.chargedCents).toBe(0.2);
		const path = join(s.root, "export.json");
		const command = required(s.harness._commands.get("cursor-usage"));
		const commandCtx = { ...createExtensionCommandContext({ cwd: s.root }), sessionManager: s.manager };
		await command.handler(`export ${path}`, commandCtx);
		const content = readFileSync(path, "utf8");
		expect(parseEntry(content)["records"]).toHaveLength(2);
		expect(content).not.toContain("not exported");
		await command.handler(`export ${path}`, commandCtx);
		expect(readFileSync(path, "utf8")).toBe(content);
	});
});
