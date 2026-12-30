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

/**
 * @param {unknown} text
 * @returns {string}
 */
function safeText(text) {
	/** @type {string[]} */
	const secrets = [];
	if (process.env["CURSOR_API_KEY"] !== undefined && process.env["CURSOR_API_KEY"] !== "") {
		secrets.push(process.env["CURSOR_API_KEY"]);
	}
	if (process.env["GH_TOKEN"] !== undefined && process.env["GH_TOKEN"] !== "") {
		secrets.push(process.env["GH_TOKEN"]);
	}
	return secrets.reduce((value, secret) => scrubSensitiveText(value, secret), scrubSensitiveText(String(text)));
}

/**
 * @param {string} directory
 * @returns {NodeJS.ProcessEnv}
 */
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
		CURSOR_API_KEY: process.env["CURSOR_API_KEY"],
	};
}

/**
 * @param {string} root
 * @param {string} receipt
 * @param {string} directory
 * @returns {"passed" | "stale"}
 */
function runCatalog(root, receipt, directory) {
	assert.match(process.env["GITHUB_RUN_ID"] ?? "", /^\d+$/, "Catalog check needs a GitHub run ID");
	assert.match(process.env["GITHUB_RUN_ATTEMPT"] ?? "", /^\d+$/, "Catalog check needs a GitHub run attempt");
	assert.ok(
		process.env["CURSOR_API_KEY"] !== undefined && process.env["CURSOR_API_KEY"].trim() !== "",
		"CURSOR_API_KEY is required for the authenticated catalog check",
	);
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
	/** @type {unknown} */
	const after = catalogIdentity(root);
	assert.deepEqual(after, before, "Catalog inputs changed during the check");
	writeJson(receipt, { ...before, status, outputSha256: digest(output) });
	if (status === "stale") {
		console.log(
			"::warning file=src/cursor-fallback-models.generated.ts,title=Cursor fallback catalog is stale::Bundled Cursor fallback catalog differs from Cursor's live catalog; continuing release with warning. Refresh with: npm run refresh:cursor-snapshots -- --write",
		);
	}
	return status;
}

/**
 * @param {string} root
 * @param {Record<string, string | undefined>} values
 * @returns {Promise<void>}
 */
async function runReleasePrepare(root, values) {
	const evidenceValue = values["evidence"];
	const source = values["source"];
	const releaseSource = values["release-source"];
	const artifact = values["artifact"];
	const catalogReceipt = values["catalog-receipt"];
	assert.ok(
		evidenceValue !== undefined &&
			evidenceValue !== "" &&
			source !== undefined &&
			source !== "" &&
			releaseSource !== undefined &&
			releaseSource !== "" &&
			artifact !== undefined &&
			artifact !== "" &&
			catalogReceipt !== undefined &&
			catalogReceipt !== "",
		"Use --source SHA --release-source SHA --artifact DIR --catalog-receipt PATH --evidence DIR",
	);
	const evidence = resolve(evidenceValue);
	mkdirSync(evidence);
	const scope = await captureReleaseScope(root, { source, releaseSource, artifact, catalogReceipt }, evidence);
	writeJson(join(evidence, "scope.json"), scope);
	console.log(`Release scope prepared: ${evidence}`);
}

/**
 * @returns {Promise<void>}
 */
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
		positionals.length === 1 && (mode === "catalog" || mode === "release-prepare"),
		"Choose catalog or release-prepare",
	);
	const root = repositoryRoot();
	if (mode === "release-prepare") {
		await runReleasePrepare(root, values);
		return;
	}
	assert.ok(values.receipt !== undefined && values.receipt !== "", "--receipt is required");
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

main().catch((/** @type {unknown} */ error) => {
	console.error(safeText(error instanceof Error ? (error.stack ?? error.message) : String(error)));
	process.exitCode = 1;
});
