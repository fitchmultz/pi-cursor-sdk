#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const tsc = join(root, "node_modules", "typescript", "bin", "tsc");

if (!existsSync(join(root, "dist", "index.js"))) {
	throw new Error("dist/index.js is missing; run npm run build before check:packed-consumer");
}

/**
 * @param {readonly string[]} args
 * @returns {void}
 */
function runNpm(args) {
	const npmExecPath = process.env["npm_execpath"];
	if (npmExecPath !== undefined && npmExecPath.endsWith(".js")) {
		execFileSync(process.execPath, [npmExecPath, ...args], {
			cwd: root,
			stdio: ["ignore", "ignore", "inherit"],
		});
		return;
	}
	const command = process.platform === "win32" ? "npm.cmd" : "npm";
	execFileSync(command, [...args], {
		cwd: root,
		stdio: ["ignore", "ignore", "inherit"],
	});
}

/**
 * @param {string} consumer
 * @param {string} entry
 * @param {string} source
 * @param {boolean} skipLibCheck
 * @returns {void}
 */
function checkConsumer(consumer, entry, source, skipLibCheck) {
	writeFileSync(join(consumer, entry), source);
	writeFileSync(
		join(consumer, "tsconfig.json"),
		JSON.stringify({
			compilerOptions: {
				target: "ES2024",
				module: "NodeNext",
				strict: true,
				exactOptionalPropertyTypes: true,
				skipLibCheck,
				types: skipLibCheck ? ["node"] : [],
			},
			files: [entry],
		}),
	);
	execFileSync(process.execPath, [tsc, "--noEmit"], { cwd: consumer, stdio: "inherit" });
}

const tempRoot = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-packed-consumer-"));
try {
	runNpm(["pack", "--ignore-scripts", "--offline", "--pack-destination", tempRoot]);
	const archives = readdirSync(tempRoot).filter((name) => name.endsWith(".tgz"));
	const [archive] = archives;
	if (archive === undefined || archives.length !== 1) {
		throw new Error(`Expected exactly one npm pack tarball, found ${archives.length}`);
	}

	const consumer = join(tempRoot, "consumer");
	const modules = join(consumer, "node_modules");
	const extension = join(modules, "pi-cursor-sdk");
	mkdirSync(extension, { recursive: true });
	execFileSync("tar", ["-xzf", join(tempRoot, archive), "-C", extension, "--strip-components=1"], {
		stdio: "inherit",
	});

	checkConsumer(
		consumer,
		"standalone.mts",
		`import { scrubSensitiveText } from "pi-cursor-sdk/shared/cursor-sensitive-text.mjs";
export const scrubbed: string = scrubSensitiveText("packed consumer");
`,
		false,
	);
	console.log("Packed standalone declarations passed with skipLibCheck: false.");

	for (const dependency of ["@earendil-works", "@cursor", "typebox", "@types", "zod"]) {
		symlinkSync(join(root, "node_modules", dependency), join(modules, dependency), "junction");
	}

	// The SDK declarations still fail TS2420; see ts-skip-lib-check in the standards record.
	checkConsumer(
		consumer,
		"extension.mts",
		`import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import registerCursorSdkProvider from "pi-cursor-sdk/dist/index.js";
import { getCursorModelSelectionIdentities } from "pi-cursor-sdk/shared/cursor-model-selection-identities.mjs";

declare const pi: ExtensionAPI;
export const registration: Promise<void> = registerCursorSdkProvider(pi);
export const modelIds: string[] = getCursorModelSelectionIdentities([]).map((identity) => identity.selectionModelId);
`,
		true,
	);
	console.log("Packed extension declarations passed in a strict external consumer.");
} finally {
	rmSync(tempRoot, { recursive: true, force: true });
}
