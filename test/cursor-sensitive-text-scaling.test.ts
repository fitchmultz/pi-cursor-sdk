import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { scrubSensitiveText } from "../shared/cursor-sensitive-text.mjs";
import { redactSecrets, scanForSecrets } from "../scripts/platform-smoke/artifact-secrets.mjs";

const url = "potential credential-bearing URL";
const scp = "potential credential-bearing SCP URL";

describe("credential userinfo scanning", () => {
	it.each(["artifact", "shared"])(
		"bounds %s processing of long noncredential text without changing content",
		(owner) => {
			// A child deadline catches quadratic suffix matching without hanging Vitest's worker.
			const script = `
			import assert from "node:assert/strict";
			import { scrubSensitiveText } from "./shared/cursor-sensitive-text.mjs";
			import { redactSecrets, scanForSecrets } from "./scripts/platform-smoke/artifact-secrets.mjs";
			const long = "a-".repeat(128 * 1024);
			for (const text of [long, long + ":", long + "@"]) {
				if (process.argv[1] === "shared") assert.equal(scrubSensitiveText(text), text);
				else {
					assert.deepEqual(scanForSecrets(text), []);
					assert.equal(redactSecrets(text), text);
				}
			}
		`;
			const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, owner], {
				encoding: "utf8",
				timeout: 4_000,
				killSignal: "SIGKILL",
				env: { ...process.env, CURSOR_API_KEY: "" },
			});
			expect(child.error?.message, child.stderr).toBeUndefined();
			expect(child.status, child.stderr).toBe(0);
		},
		10_000,
	);

	it.each([
		["https://username@example.com/repo", "https://[redacted]@example.com/repo", [url]],
		["git+ssh://user:password@example.com/repo", "git+ssh://[redacted]@example.com/repo", [url, scp]],
		["repo-user:repo-p@ss@example.com:org/repo.git", "[redacted]@example.com:org/repo.git", [scp]],
		[
			"before https://repo-user:repo-p@ss@example.com/repo after",
			"before https://[redacted]@example.com/repo after",
			[url, scp],
		],
		...["email@example.com", "@scope/pkg", "https://example.com/repo"].map((text) => [text, text, []] as const),
	] as const)("scans and redacts userinfo without damaging surrounding text: %s", (input, expected, findings) => {
		vi.stubEnv("CURSOR_API_KEY", "");
		try {
			expect(scanForSecrets(input)).toEqual(findings);
			expect(scrubSensitiveText(input)).toBe(expected);
			expect(redactSecrets(input)).toBe(expected);
		} finally {
			vi.unstubAllEnvs();
		}
	});
});
