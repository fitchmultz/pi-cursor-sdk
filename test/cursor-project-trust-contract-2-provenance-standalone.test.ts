import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { describe } from "vitest";
import { trustModes } from "./helpers/project-trust-contract-fixture.js";
import { trustTest as test } from "./helpers/project-trust-test-context.js";

describe("non-interactive project trust CLI/provider contract", () => {
	test.for(trustModes)(
		"retains Pi project-trust event provenance in %s mode",
		{ timeout: 90_000 },
		async ([mode, hasUI], { expect, trustRun: { agentDir, projectDir, runPi } }) => {
			writeFileSync(join(projectDir, ".pi", "settings.json"), "{}\n");
			new ProjectTrustStore(agentDir).set(projectDir, true);
			const { output, events } = await runPi(mode);

			expect(events.some((event) => event.event === "project_trust")).toBe(true);
			expect(events).toContainEqual({ event: "session_start", mode, hasUI, trusted: true });
			expect(events).toContainEqual({
				event: "provider_config",
				runtime: "cloud",
				runtimeSource: "project",
				acknowledged: false,
				acknowledgementSource: "builtin",
			});
			expect(events.some((event) => event.event === "ui_confirm")).toBe(false);
			expect(output).toContain("Cursor SDK runs require a Cursor SDK API key");
		},
	);

	test.for(trustModes)(
		"honors explicit approval for standalone project config in %s mode",
		{ timeout: 90_000 },
		async ([mode, hasUI], { expect, trustRun: { agentDir, runPi } }) => {
			writeFileSync(join(agentDir, "cursor-sdk.json"), JSON.stringify({ cloud: { acknowledged: true } }));
			const { output, events } = await runPi(mode, { approved: true });

			expect(events).toContainEqual({ event: "session_start", mode, hasUI, trusted: true });
			expect(events).toContainEqual({
				event: "provider_config",
				runtime: "cloud",
				runtimeSource: "project",
				acknowledged: true,
				acknowledgementSource: "user",
			});
			expect(events.some((event) => event.event === "ui_confirm")).toBe(false);
			expect(output).toContain("Cursor SDK runs require a Cursor SDK API key");
		},
	);
});
