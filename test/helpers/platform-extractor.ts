import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";

// Cold native compilation has a 30s cap; keep it outside individual test deadlines.
export async function warmUpExtractor(): Promise<void> {
	const { extractPlatformArtifactBundle, formatPlatformArtifactBundle } =
		await import("../../scripts/platform-smoke/artifacts.mjs");
	const out = mkdtempSync(join(tmpdir(), "platform-extractor-ready-"));
	try {
		const content = Buffer.from("ready");
		expect(
			extractPlatformArtifactBundle(
				out,
				formatPlatformArtifactBundle({
					files: [{ path: "ready.txt", size: content.length, contentBase64: content.toString("base64") }],
				}),
			).ok,
		).toBe(true);
	} finally {
		rmSync(out, { recursive: true, force: true });
	}
}
