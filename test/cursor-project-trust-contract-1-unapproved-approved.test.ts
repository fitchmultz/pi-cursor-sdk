import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe } from "vitest";
import { trustModes } from "./helpers/project-trust-contract-fixture.js";
import { trustTest as test } from "./helpers/project-trust-test-context.js";

describe("non-interactive project trust CLI/provider contract", () => {
	for (const [name, approved, runtime, runtimeSource] of [
		["ignores project cloud runtime under --no-approve in %s mode", false, "local", "builtin"],
		["excludes project cloud acknowledgement in approved %s mode", true, "cloud", "project"],
	] as const) {
		test.for(trustModes)(
			name,
			{ timeout: 90_000 },
			async ([mode, hasUI], { expect, trustRun: { projectDir, runPi } }) => {
				writeFileSync(join(projectDir, ".pi", "settings.json"), "{}\n");
				const { output, events } = await runPi(mode, { approved });

				expect(events).toContainEqual({ event: "session_start", mode, hasUI, trusted: approved });
				expect(events).toContainEqual({
					event: "provider_config",
					runtime,
					runtimeSource,
					acknowledged: false,
					acknowledgementSource: "builtin",
				});
				expect(events.some((event) => event.event === "ui_confirm")).toBe(false);
				expect(output).toContain("Cursor SDK runs require a Cursor SDK API key");
				expect(output).not.toContain("Cursor cloud runtime requires first-use acknowledgement");
			},
		);
	}
});
