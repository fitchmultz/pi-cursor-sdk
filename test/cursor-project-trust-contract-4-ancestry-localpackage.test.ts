import type { SDKAgent } from "@cursor/sdk";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, vi } from "vitest";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import {
	collectEvents,
	getErrorEvent,
	makeContext,
	makeModel,
	mockCreatedAgent,
	mockedCreate,
	mockedResume,
	resetCursorProviderTestState,
} from "./helpers/cursor-provider-harness.js";
import { inspectNativeTrust, trustModes } from "./helpers/project-trust-contract-fixture.js";
import { trustTest as test } from "./helpers/project-trust-test-context.js";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
import { __testUtils as cursorSessionScopeTestUtils } from "../src/cursor-session-scope.js";

describe("non-interactive project trust CLI/provider contract", () => {
	test.for(trustModes)(
		"requires trust for ancestor Agent Skills even with --no-skills in %s mode",
		{ timeout: 90_000 },
		async ([mode, hasUI], { expect, trustRun: { runRoot, projectDir, homeDir, agentDir, runPi } }) => {
			// Reproduce the original contamination intentionally, inside this test's
			// own ancestry. Disabling skill loading does not bypass Pi's trust gate.
			mkdirSync(join(runRoot, ".agents", "skills"), { recursive: true });
			expect(inspectNativeTrust(projectDir, homeDir, agentDir)).toEqual({ requiresTrust: true, decision: null });
			const { output, events } = await runPi(mode);

			expect(events.some((event) => event.event === "project_trust")).toBe(true);
			expect(events).toContainEqual({ event: "session_start", mode, hasUI, trusted: false });
			expect(events).toContainEqual({
				event: "provider_config",
				runtime: "local",
				runtimeSource: "builtin",
				acknowledged: false,
				acknowledgementSource: "builtin",
			});
			expect(events.some((event) => event.event === "ui_confirm")).toBe(false);
			expect(output).toContain("Cursor SDK runs require a Cursor SDK API key");
		},
	);

	test.for([
		[undefined, "local", "builtin"],
		[true, "cloud", "project"],
	] as const)(
		"requires explicit --approve=%s for project-local package config",
		{ timeout: 90_000 },
		async (
			[approved, runtime, runtimeSource],
			{ expect, trustRun: { projectDir, agentDir, packedPackageRoot, runPi } },
		) => {
			writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ packages: [packedPackageRoot] }));
			new ProjectTrustStore(agentDir).set(projectDir, true);

			const { events } = await runPi("print", { approved, projectLocalPackage: true });

			expect(events.some((event) => event.event === "project_trust")).toBe(false);
			expect(events).toContainEqual({ event: "session_start", mode: "print", hasUI: false, trusted: true });
			expect(events).toContainEqual(
				expect.objectContaining({
					event: "provider_config",
					runtime,
					runtimeSource,
				}),
			);
		},
	);

	test("fails cloud preflight before SDK create or send when project acknowledgement is the only acknowledgement", async ({
		expect,
		onTestFinished,
		trustRun: { projectDir, runRoot },
	}) => {
		await resetCursorProviderTestState();
		onTestFinished(() => cursorSessionScopeTestUtils.reset());
		writeFileSync(join(projectDir, ".pi", "settings.json"), "{}\n");
		cursorSessionScopeTestUtils.set(projectDir, join(runRoot, "session.jsonl"), "contract-session", true);
		const send = vi.fn<SDKAgent["send"]>();
		mockCreatedAgent({ send });

		const events = await collectEvents(streamCursor(makeModel("composer-2.5"), makeContext(), { apiKey: "test-key" }));

		expect(getErrorEvent(events).error.errorMessage).toContain(
			"Cursor cloud runtime requires first-use acknowledgement",
		);
		expect(mockedCreate).not.toHaveBeenCalled();
		expect(mockedResume).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});
});
