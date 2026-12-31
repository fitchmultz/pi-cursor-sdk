import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe } from "vitest";
import { inspectNativeTrust, trustModes } from "./helpers/project-trust-contract-fixture.js";
import { trustTest as test } from "./helpers/project-trust-test-context.js";

describe("non-interactive project trust CLI/provider contract", () => {
	test.for(trustModes)(
		"ignores standalone project cloud runtime without a trust decision in %s mode",
		{ timeout: 90_000 },
		async ([mode, hasUI], { expect, trustRun: { agentDir, runPi } }) => {
			writeFileSync(join(agentDir, "cursor-sdk.json"), JSON.stringify({ cloud: { acknowledged: true } }));
			const { output, events } = await runPi(mode);

			// Native Pi auto-trusts a resource-free cwd WITHOUT emitting project_trust;
			// that implicit boolean must not authorize Cursor's standalone cloud config.
			expect(events.some((event) => event.event === "project_trust")).toBe(false);
			expect(events).toContainEqual({ event: "session_start", mode, hasUI, trusted: true });
			expect(events).toContainEqual({
				event: "provider_config",
				runtime: "local",
				runtimeSource: "builtin",
				acknowledged: true,
				acknowledgementSource: "user",
			});
			expect(events.some((event) => event.event === "ui_confirm")).toBe(false);
			expect(output).toContain("Cursor SDK runs require a Cursor SDK API key");
			expect(output).not.toContain("Cursor cloud runtime requires first-use acknowledgement");
		},
	);

	test.for(trustModes)(
		"ignores a trust resource added after Pi trust resolution in %s mode",
		{ timeout: 90_000 },
		async ([mode, hasUI], { expect, trustRun: { projectDir, agentDir, homeDir, runPi } }) => {
			writeFileSync(join(agentDir, "cursor-sdk.json"), JSON.stringify({ cloud: { acknowledged: true } }));
			const { output, events } = await runPi(mode, { addTrustResourceAtSessionStart: true });

			// The settings resource now requires trust, but it was created only inside
			// session_start, after Pi resolved trust. It cannot grant event provenance.
			expect(inspectNativeTrust(projectDir, homeDir, agentDir)).toEqual({ requiresTrust: true, decision: null });
			expect(events.some((event) => event.event === "project_trust")).toBe(false);
			expect(events).toContainEqual({ event: "session_start", mode, hasUI, trusted: true });
			expect(events).toContainEqual({
				event: "provider_config",
				runtime: "local",
				runtimeSource: "builtin",
				acknowledged: true,
				acknowledgementSource: "user",
			});
			expect(events.some((event) => event.event === "ui_confirm")).toBe(false);
			expect(output).toContain("Cursor SDK runs require a Cursor SDK API key");
		},
	);
});
