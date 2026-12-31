import { describe, expect, it } from "vitest";
import { formatShellPathProbe, parseShellPathEvidence } from "../scripts/shell-path-smoke.mjs";

describe("shell-path smoke evidence", () => {
	it("round-trips explicit and unset probe values and ignores malformed lines", () => {
		const explicitLine = formatShellPathProbe("/tmp/fixture/bash", "/tmp/fixture/bash");
		expect(parseShellPathEvidence(["noise", explicitLine])).toEqual({
			shell: "/tmp/fixture/bash",
			shellPath: "/tmp/fixture/bash",
		});

		const unsetLine = formatShellPathProbe(undefined, undefined);
		expect(parseShellPathEvidence([unsetLine])).toEqual({ shell: null, shellPath: null });

		expect(
			parseShellPathEvidence([
				'SHELL="/bin/bash" shellPath=undefined',
				"pi-cursor-shell-path {truncated",
				'pi-cursor-shell-path {"shell":"/bin/bash"}',
			]),
		).toBeUndefined();
	});
});
