import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, inject, it } from "vitest";
import { inspectNativeTrust, makeRunPi } from "./project-trust-contract-fixture.js";

export const trustTest = it.extend("trustRun", ({ onTestFinished }) => {
	const { fixtureRoot, packedPackageRoot, probeExtensionPath } = inject("trustFixture");
	const runRoot = mkdtempSync(join(fixtureRoot, "run-"));
	onTestFinished(() => rmSync(runRoot, { recursive: true, force: true }));
	const projectDir = join(runRoot, "project");
	const agentDir = join(runRoot, "agent");
	const homeDir = join(runRoot, "home");
	const markerPath = join(runRoot, "events.jsonl");
	mkdirSync(homeDir);
	mkdirSync(join(projectDir, ".pi"), { recursive: true });
	mkdirSync(agentDir);
	writeFileSync(
		join(projectDir, ".pi", "cursor-sdk.json"),
		JSON.stringify({ runtime: "cloud", cloud: { acknowledged: true } }),
	);
	// Standalone extension config is not a Pi trust resource. Ancestor skills
	// or inherited decisions must not silently change the scenario under test.
	expect(inspectNativeTrust(projectDir, homeDir, agentDir)).toEqual({ requiresTrust: false, decision: null });
	return {
		runRoot,
		projectDir,
		agentDir,
		homeDir,
		packedPackageRoot,
		runPi: makeRunPi({ projectDir, agentDir, homeDir, markerPath, probeExtensionPath }),
	};
});
