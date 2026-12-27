#!/usr/bin/env node
import assert from "node:assert/strict";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { spawnSync } from "cross-spawn";
import { scrubSensitiveText } from "../shared/cursor-sensitive-text.mjs";
import { CATALOG_STALE_EXIT_CODE } from "./lib/cursor-catalog-status.mjs";
import { sealedNodePath } from "./lib/cursor-smoke-env.mjs";
import {
	captureReleaseScope,
	catalogIdentity,
	repositoryRoot,
	requireCleanCheckout,
} from "./lib/release-review-evidence.mjs";
import { digest } from "./lib/release-review-hash.mjs";
import { writeJson } from "./lib/release-review-io.mjs";

function safeText(text) {
	return [process.env.CURSOR_API_KEY, process.env.GH_TOKEN]
		.filter(Boolean)
		.reduce((value, secret) => scrubSensitiveText(value, secret), scrubSensitiveText(String(text)));
}

function catalogEnv(directory) {
	const home = join(directory, "home");
	const temp = join(directory, "tmp");
	mkdirSync(home, { recursive: true });
	mkdirSync(temp, { recursive: true });
	return {
		PATH: sealedNodePath(),
		HOME: home,
		TMPDIR: temp,
		PI_CODING_AGENT_DIR: join(directory, "agent"),
		CURSOR_API_KEY: process.env.CURSOR_API_KEY,
	};
}

function runCatalog(root, receipt, directory) {
	assert.match(process.env.GITHUB_RUN_ID ?? "", /^\d+$/, "Catalog check needs a GitHub run ID");
	assert.match(process.env.GITHUB_RUN_ATTEMPT ?? "", /^\d+$/, "Catalog check needs a GitHub run attempt");
	assert.ok(process.env.CURSOR_API_KEY?.trim(), "CURSOR_API_KEY is required for the authenticated catalog check");
	requireCleanCheckout(root);
	const before = catalogIdentity(root);
	const outputPath = join(directory, "catalog.log");
	const outputFd = openSync(outputPath, "w");
	let result;
	try {
		result = spawnSync("npm", ["run", "check:cursor-snapshots"], {
			cwd: root,
			stdio: ["ignore", outputFd, outputFd],
			env: catalogEnv(directory),
		});
	} finally {
		closeSync(outputFd);
	}
	const output = safeText(readFileSync(outputPath, "utf8"));
	writeFileSync(`${receipt}.log`, output);
	process.stdout.write(output);
	if (result.error) {
		throw result.error;
	}
	assert.ok(
		result.status === 0 || result.status === CATALOG_STALE_EXIT_CODE,
		"The authenticated Cursor catalog check failed",
	);
	const status = result.status === CATALOG_STALE_EXIT_CODE ? "stale" : "passed";
	requireCleanCheckout(root);
	assert.deepEqual(catalogIdentity(root), before, "Catalog inputs changed during the check");
	writeJson(receipt, { ...before, status, outputSha256: digest(output) });
	if (status === "stale") {
		console.log(
			"::warning file=src/cursor-fallback-models.generated.ts,title=Cursor fallback catalog is stale::Bundled Cursor fallback catalog differs from Cursor's live catalog; continuing release with warning. Refresh with: npm run refresh:cursor-snapshots -- --write",
		);
	}
	return status;
}

async function main() {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: {
			receipt: { type: "string" },
			source: { type: "string" },
			"release-source": { type: "string" },
			artifact: { type: "string" },
			"catalog-receipt": { type: "string" },
			evidence: { type: "string" },
		},
	});
	const [mode] = positionals;
	assert.ok(
		positionals.length === 1 && ["catalog", "release-prepare"].includes(mode),
		"Choose catalog or release-prepare",
	);
	const root = repositoryRoot();
	if (mode === "release-prepare") {
		assert.ok(
			values.evidence && values.source && values["release-source"] && values.artifact && values["catalog-receipt"],
			"Use --source SHA --release-source SHA --artifact DIR --catalog-receipt PATH --evidence DIR",
		);
		const evidence = resolve(values.evidence);
		mkdirSync(evidence);
		const scope = await captureReleaseScope(
			root,
			{
				source: values.source,
				releaseSource: values["release-source"],
				artifact: values.artifact,
				catalogReceipt: values["catalog-receipt"],
			},
			evidence,
		);
		writeJson(join(evidence, "scope.json"), scope);
		console.log(`Release scope prepared: ${evidence}`);
		return;
	}
	assert.ok(values.receipt, "--receipt is required");
	const receipt = resolve(values.receipt);
	mkdirSync(dirname(receipt), { recursive: true });
	writeJson(receipt, { status: "pending", mode });
	const directory = mkdtempSync(join(tmpdir(), "cursor-catalog-"));
	try {
		const status = runCatalog(root, receipt, directory);
		console.log(`Catalog check ${status}: ${receipt}`);
	} catch (error) {
		writeJson(receipt, { status: "failed", error: safeText(error instanceof Error ? error.message : String(error)) });
		throw error;
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

main().catch((error) => {
	console.error(safeText(error instanceof Error ? (error.stack ?? error.message) : String(error)));
	process.exitCode = 1;
});
