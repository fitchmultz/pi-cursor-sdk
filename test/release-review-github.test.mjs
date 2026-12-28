import assert from "node:assert/strict";
import test from "node:test";
import { latestPublishedRelease } from "../scripts/lib/release-review-github.mjs";

await test("latest published release propagates a GitHub service failure", async (t) => {
	t.mock.method(globalThis, "fetch", async () => new Response("Bad Gateway", { status: 502 }));
	await assert.rejects(
		latestPublishedRelease("fitchmultz/pi-cursor-sdk", "captured-contract-token"),
		/GitHub release request failed: 502 \/repos\/fitchmultz\/pi-cursor-sdk\/releases\/latest/,
	);
});
