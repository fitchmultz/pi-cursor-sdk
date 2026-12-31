#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, globSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import metadata from "../package.json" with { type: "json" };

const root = resolve(import.meta.dirname, "..");
const tsc = join(root, "node_modules", "typescript", "bin", "tsc");

if (!existsSync(join(root, "dist", "index.js"))) {
	throw new Error("dist/index.js is missing; run npm run build before check:packed-consumer");
}

/**
 * @param {string} cwd
 * @param {readonly string[]} args
 * @returns {void}
 */
function runNpm(cwd, args) {
	const npmExecPath = process.env["npm_execpath"];
	if (npmExecPath !== undefined && npmExecPath.endsWith(".js")) {
		execFileSync(process.execPath, [npmExecPath, ...args], {
			cwd,
			stdio: ["ignore", "ignore", "inherit"],
		});
		return;
	}
	const command = process.platform === "win32" ? "npm.cmd" : "npm";
	execFileSync(command, [...args], {
		cwd,
		stdio: ["ignore", "ignore", "inherit"],
	});
}

const tempRoot = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-packed-consumer-"));
try {
	runNpm(root, ["pack", "--ignore-scripts", "--offline", "--pack-destination", tempRoot]);
	const archives = readdirSync(tempRoot).filter((name) => name.endsWith(".tgz"));
	const [archive] = archives;
	if (archive === undefined || archives.length !== 1) {
		throw new Error(`Expected exactly one npm pack tarball, found ${archives.length}`);
	}

	const consumer = join(tempRoot, "consumer");
	mkdirSync(consumer);
	writeFileSync(join(consumer, "package.json"), JSON.stringify({ private: true }));
	const hostTypes = Object.entries(metadata.devDependencies)
		.filter(([name]) => name === "@types/node" || Object.hasOwn(metadata.peerDependencies, name))
		.map(([name, version]) => `${name}@${version}`);
	runNpm(consumer, [
		"install",
		"--ignore-scripts",
		"--prefer-offline",
		"--no-audit",
		"--no-fund",
		"--no-package-lock",
		join(tempRoot, archive),
		...hostTypes,
	]);

	const extension = join("node_modules", metadata.name);
	const declarations = globSync("**/*.d.{ts,mts,cts}", {
		cwd: join(consumer, extension),
		exclude: ["node_modules/**"],
	})
		.sort((a, b) => a.localeCompare(b))
		.map((file) => join(extension, file));
	for (const file of globSync("shared/**/*.d.mts", { cwd: root })) {
		if (!declarations.includes(join(extension, file))) {
			throw new Error(`Installed pi-cursor-sdk tarball is missing ${file}`);
		}
	}

	writeFileSync(
		join(consumer, "consumer.mts"),
		`import { getCursorModelSelectionIdentities } from "pi-cursor-sdk/shared/cursor-model-selection-identities.mjs";
import { scrubSensitiveText } from "pi-cursor-sdk/shared/cursor-sensitive-text.mjs";

const identities = getCursorModelSelectionIdentities([{ id: "example", displayName: "Example" }]);
export const modelIds: string[] = identities.map((identity) => identity.selectionModelId);
export const scrubbed: string = scrubSensitiveText("packed consumer");
`,
	);
	writeFileSync(
		join(consumer, "tsconfig.json"),
		JSON.stringify({
			compilerOptions: {
				target: "ES2024",
				module: "NodeNext",
				lib: ["ES2025", "ESNext.Disposable"],
				strict: true,
				exactOptionalPropertyTypes: true,
				skipLibCheck: false,
				types: ["node"],
				noEmit: true,
			},
			files: ["consumer.mts", ...declarations],
		}),
	);
	execFileSync(process.execPath, [tsc, "--pretty", "false"], { cwd: consumer, stdio: "inherit" });
	console.log(`Checked ${declarations.length} packed declaration files in a strict external consumer.`);
} finally {
	rmSync(tempRoot, { recursive: true, force: true });
}
