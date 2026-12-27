import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { OPENAI_CODEX_MODELS } from "@earendil-works/pi-ai/providers/openai-codex.models";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { FALLBACK_MODEL_ITEMS } from "../src/cursor-fallback-models.generated.js";
import { resolveInstalledPackageRoot } from "./helpers/installed-package.js";

const require = createRequire(import.meta.url);
const packageJson = require("../package.json") as {
	version: string;
	files: string[];
	dependencies: Record<string, string>;
	devDependencies: Record<string, string>;
	peerDependencies: Record<string, string>;
	bundledDependencies?: string[];
	overrides?: Record<string, string | Record<string, string>>;
};
const packageLock = require("../package-lock.json") as {
	version: string;
	packages: Record<
		string,
		{
			version?: string;
			resolved?: string;
			dev?: boolean;
			dependencies?: Record<string, string>;
			bundleDependencies?: boolean | string[];
		}
	>;
};

const PI_PACKAGES = ["@earendil-works/pi-ai", "@earendil-works/pi-coding-agent", "@earendil-works/pi-tui"] as const;

const BUNDLED_MCP_HONO_CLOSURE = [
	"@hono/node-server",
	"@modelcontextprotocol/hono",
	"@modelcontextprotocol/server",
	"hono",
] as const;

function lockPackageVersion(packageName: string): string | undefined {
	return packageLock.packages[`node_modules/${packageName}`]?.version;
}

function isPathWithin(root: string, target: string): boolean {
	const pathFromRoot = relative(root, target);
	return (
		pathFromRoot === "" || (pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot))
	);
}

function packageIdentitiesFromTarListing(listing: string): Set<string> {
	const identities = new Set<string>();
	for (const line of listing.split(/\r?\n/)) {
		const match = line.match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\/package\.json$/);
		if (match?.[1]) {
			identities.add(match[1]);
		}
	}
	return identities;
}

function npmPack(args: string[], cwd: string): string {
	const npmCli = process.env.npm_execpath;
	return npmCli
		? execFileSync(process.execPath, [npmCli, ...args], {
				cwd,
				encoding: "utf8",
				stdio: ["ignore", "pipe", "pipe"],
			})
		: execFileSync("npm", args, {
				cwd,
				encoding: "utf8",
				stdio: ["ignore", "pipe", "pipe"],
			});
}

describe("package metadata cutover baselines", () => {
	it("keeps package, lockfile, and changelog release versions aligned", () => {
		const changelogVersion = readFileSync(join(process.cwd(), "CHANGELOG.md"), "utf8").match(
			/^## (\d+\.\d+\.\d+)(?:\s|$)/m,
		)?.[1];

		expect(packageLock.version).toBe(packageJson.version);
		expect(packageLock.packages[""]?.version).toBe(packageJson.version);
		expect(changelogVersion).toBe(packageJson.version);
	});

	it("calls shared CI/release workflows at @main and resolves automation checkouts dynamically", () => {
		type Invocation = { uses?: string; with?: Record<string, string> };
		const workflowDir = join(process.cwd(), ".github", "workflows");
		let sharedCalls = 0;
		let automationCheckouts = 0;
		for (const file of readdirSync(workflowDir).filter((file) => /\.ya?ml$/.test(file))) {
			const workflow = parse(readFileSync(join(workflowDir, file), "utf8")) as {
				jobs: Record<string, Invocation & { steps?: Invocation[] }>;
			};
			for (const job of Object.values(workflow.jobs)) {
				for (const invocation of [job, ...(job.steps ?? [])]) {
					if (invocation.uses?.startsWith("fitchmultz/.github/")) {
						sharedCalls += 1;
						expect(invocation.uses.split("@")[1], `${file}: shared workflow should track @main`).toBe("main");
						if (invocation.with?.["automation-ref"] !== undefined) {
							expect(invocation.with["automation-ref"], file).toMatch(
								/^\$\{\{\s*(needs\.plan\.outputs|inputs)\.automation-ref\s*\}\}$/,
							);
						}
					}
					if (invocation.with?.repository === "fitchmultz/.github") {
						automationCheckouts += 1;
						expect(invocation.with.ref, `${file}: automation checkout should use a resolved automation-ref`).toMatch(
							/^\$\{\{\s*(needs\.(resolve|plan)\.outputs|inputs)\.automation-ref\s*\}\}$/,
						);
					}
				}
			}
		}
		expect(sharedCalls).toBeGreaterThan(0);
		expect(automationCheckouts).toBeGreaterThan(0);
	});

	it("pins SDK, MCP/Hono, Pi, and TypeBox validation dependencies", () => {
		const version = packageJson.dependencies["@cursor/sdk"];
		expect(version).toMatch(/^\d+\.\d+\.\d+$/);
		expect(lockPackageVersion("@cursor/sdk")).toBe(version);
		for (const packageName of BUNDLED_MCP_HONO_CLOSURE) {
			expect(packageJson.dependencies[packageName]).toMatch(/^\d+\.\d+\.\d+$/);
			expect(lockPackageVersion(packageName)).toBe(packageJson.dependencies[packageName]);
		}
		expect(packageJson.dependencies["@modelcontextprotocol/sdk"]).toBeUndefined();
		expect(packageJson.bundledDependencies).toEqual([...BUNDLED_MCP_HONO_CLOSURE]);
		const baseline = packageJson.devDependencies["@earendil-works/pi-coding-agent"];
		expect(baseline).toMatch(/^\d+\.\d+\.\d+$/);
		for (const packageName of PI_PACKAGES) {
			expect(packageJson.devDependencies[packageName]).toBe(baseline);
			expect(lockPackageVersion(packageName)).toBe(baseline);
		}
		expect(packageJson.devDependencies.typebox).toMatch(/^\d+\.\d+\.\d+$/);
		expect(lockPackageVersion("typebox")).toBe(packageJson.devDependencies.typebox);
	});

	it("supplies the SDK's required Zod peer without peer auto-installation", () => {
		const sdkRoot = resolveInstalledPackageRoot("@cursor/sdk");
		const sdk = JSON.parse(readFileSync(join(sdkRoot, "package.json"), "utf8")) as {
			peerDependencies?: Record<string, string>;
			peerDependenciesMeta?: Record<string, { optional?: boolean }>;
		};
		expect(sdk.peerDependencies?.zod).toBe("^3.25.0 || ^4.0.0");
		expect(sdk.peerDependenciesMeta?.zod?.optional).not.toBe(true);
		// The patched SDK peer must stay external to the bridge's newer bundle.
		expect(packageJson.dependencies.zod).toBe("4.6.6");
		expect(packageLock.packages[""]?.dependencies?.zod).toBe(packageJson.dependencies.zod);
		expect(lockPackageVersion("zod")).toBe(packageJson.dependencies.zod);
		const sdkRequire = createRequire(join(sdkRoot, "package.json"));
		for (const specifier of ["zod", "zod/v3", "zod/v4", "zod/v4-mini"]) {
			expect(sdkRequire.resolve(specifier)).toBe(require.resolve(specifier));
		}
	});

	it.each([
		["@cursor/sdk", "zod/v4"],
		["@cursor/sdk", "zod/v4-mini"],
		["@modelcontextprotocol/server", "zod/v4"],
		["@modelcontextprotocol/core", "zod/v4"],
	])("%s's %s rejects oversized bounded arrays before parsing elements", async (packageName, specifier) => {
		const packageRoot = resolveInstalledPackageRoot(packageName);
		const zodEntry = createRequire(join(packageRoot, "package.json")).resolve(specifier);
		// Both entrypoints expose this functional API.
		const z = (await import(pathToFileURL(zodEntry).href)) as typeof import("zod/v4-mini");
		const unbounded = z.array(z.number());
		const bounded = z.array(z.number()).check(z.maxLength(2));
		expect(bounded.safeParse([1, "a", "b", "c"]).error?.issues.map((issue) => issue.code)).toEqual(["too_big"]);
		expect(bounded.safeParse([1, 2]).success).toBe(true);
		expect(bounded.safeParse([1, "a"]).error?.issues.map((issue) => issue.code)).toEqual(["invalid_type"]);
		expect(unbounded.safeParse([1, "a", "b", "c"]).error?.issues.map((issue) => issue.code)).toEqual([
			"invalid_type",
			"invalid_type",
			"invalid_type",
		]);
	});

	it("keeps registry dependencies public", () => {
		for (const entry of Object.values(packageLock.packages)) {
			if (!entry.resolved) {
				continue;
			}
			const url = new URL(entry.resolved);
			expect(url.protocol).toBe("https:");
			expect(url.host).toBe("registry.npmjs.org");
		}
	});

	it("keeps local agent ID policy aligned with the installed public string contract", () => {
		const sdkOptions = readFileSync(join(process.cwd(), "node_modules/@cursor/sdk/dist/esm/options.d.ts"), "utf8");

		expect(sdkOptions).toMatch(/export interface AgentOptions[\s\S]*?\bagentId\?: string;/);
	});

	it("keeps the SDK-vendored Node transport out of the external dependency tree", () => {
		expect(
			packageLock.packages["node_modules/@cursor/sdk"]?.dependencies?.["@connectrpc/connect-node"],
		).toBeUndefined();
		expect(packageJson.dependencies["@connectrpc/connect-node"]).toBeUndefined();
		expect(lockPackageVersion("@connectrpc/connect-node")).toBeUndefined();
	});

	it("packs an isolated MCP/Hono closure that beats a hostile host @hono/node-server", () => {
		const tempRoot = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-hono-bundle-"));
		try {
			const packOutput = npmPack(["pack", "--ignore-scripts", "--pack-destination", tempRoot], process.cwd());
			const tarballName = packOutput.trim().split(/\r?\n/).at(-1)?.trim();
			expect(tarballName).toMatch(/^pi-cursor-sdk-.*\.tgz$/);

			const listing = execFileSync("tar", ["-tzf", tarballName!], { cwd: tempRoot, encoding: "utf8" });
			expect(listing).toContain("package/package.json");
			const packedIdentities = packageIdentitiesFromTarListing(listing);
			for (const packageName of BUNDLED_MCP_HONO_CLOSURE) {
				expect(packedIdentities.has(packageName)).toBe(true);
			}
			expect(packedIdentities.has("@modelcontextprotocol/sdk")).toBe(false);
			expect(packedIdentities.has("@modelcontextprotocol/client")).toBe(false);
			expect(packedIdentities.has("@cursor/sdk")).toBe(false);
			expect(packedIdentities.has("undici")).toBe(false);
			// Pi's managed npm installs omit peers, so the hoisted SDK can only use a non-bundled Zod.
			expect(listing).not.toContain("package/node_modules/zod/package.json");

			const hostRoot = join(tempRoot, "host");
			const hostNodeModules = join(hostRoot, "node_modules");
			const packageDir = join(hostNodeModules, "pi-cursor-sdk");
			mkdirSync(hostNodeModules, { recursive: true });
			execFileSync("tar", ["-xzf", tarballName!, "-C", "host/node_modules"], { cwd: tempRoot });
			renameSync(join(hostNodeModules, "package"), packageDir);
			const paths = new Set(
				listing
					.trim()
					.split(/\r?\n/)
					.map((path) => path.replace(/^package\//, "")),
			);
			for (const path of paths) {
				if (!path.endsWith(".mjs")) {
					continue;
				}
				const declarationPath = path.replace(/\.mjs$/, ".d.mts");
				if (existsSync(declarationPath)) {
					expect(paths.has(declarationPath)).toBe(true);
				}
			}
			expect(paths.has("shared/cursor-setting-sources.mjs")).toBe(true);
			expect(paths.has("shared/cursor-setting-sources.d.mts")).toBe(true);
			expect(paths.has("shared/cursor-process-state.mjs")).toBe(true);
			expect(paths.has("shared/cursor-process-state.d.mts")).toBe(true);
			expect(paths.has("shared/cursor-sensitive-text.mjs")).toBe(true);
			expect(paths.has("shared/cursor-sensitive-text.d.mts")).toBe(true);
			expect(paths.has("shared/cursor-sdk-event-debug-env.mjs")).toBe(true);
			expect(paths.has("shared/cursor-sdk-event-debug-env.d.mts")).toBe(true);
			expect(paths.has("dist/index.js")).toBe(true);
			expect(paths.has("src/index.ts")).toBe(true);
			// pi silently drops manifest entries whose file is missing; assert the
			// manifest target exists inside the actual published tarball.
			const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as {
				pi?: { extensions?: string[] };
			};
			for (const entry of manifest.pi?.extensions ?? []) {
				expect(paths.has(entry.replace(/^\.\//, "")), `pi.extensions entry missing from package: ${entry}`).toBe(true);
			}
			const declaredDirectoryPrefixes = ["node_modules/"];
			const declaredScalarFiles = new Set(["package.json"]);
			for (const entry of packageJson.files) {
				const normalized = entry.replace(/^\.\//, "").replace(/\/+$/, "");
				if (statSync(join(process.cwd(), normalized)).isDirectory()) {
					declaredDirectoryPrefixes.push(`${normalized}/`);
				} else {
					declaredScalarFiles.add(normalized);
				}
			}
			for (const requiredFile of declaredScalarFiles) {
				expect(paths.has(requiredFile), `missing published file: ${requiredFile}`).toBe(true);
			}
			expect(
				[...paths].filter(
					(path) =>
						path !== "" &&
						!path.endsWith("/") &&
						!declaredScalarFiles.has(path) &&
						!declaredDirectoryPrefixes.some((prefix) => path.startsWith(prefix)),
				),
			).toEqual([]);
			expect(
				[...paths].some(
					(path) =>
						(path.startsWith("scripts/") && path !== "scripts/build.mjs" && path !== "scripts/prepare.mjs") ||
						path === "platform-smoke.config.mjs",
				),
			).toBe(false);
			for (const path of paths) {
				if (path.startsWith("node_modules/") || !path.endsWith(".md")) {
					continue;
				}
				const markdown = readFileSync(join(packageDir, path), "utf8");
				for (const match of markdown.matchAll(/\]\((?!https?:\/\/|mailto:|#)([^)\s#]+\.md)(?:#[^)\s]*)?\)/g)) {
					const target = resolve(dirname(join(packageDir, path)), match[1]!);
					expect(isPathWithin(packageDir, target) && existsSync(target), `${path} -> ${match[1]}`).toBe(true);
				}
			}

			const packedPackageJson = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as {
				name: string;
				bundledDependencies?: string[];
				dependencies?: Record<string, string>;
			};
			expect(packedPackageJson.name).toBe("pi-cursor-sdk");
			expect(packedPackageJson.bundledDependencies).toEqual([...BUNDLED_MCP_HONO_CLOSURE]);
			for (const packageName of BUNDLED_MCP_HONO_CLOSURE) {
				expect(packedPackageJson.dependencies?.[packageName]).toBe(packageJson.dependencies[packageName]);
			}

			const hostileDir = join(hostNodeModules, "@hono", "node-server");
			mkdirSync(hostileDir, { recursive: true });
			writeFileSync(
				join(hostileDir, "package.json"),
				`${JSON.stringify({ name: "@hono/node-server", version: "1.19.14", main: "index.js" }, null, 2)}\n`,
			);
			writeFileSync(join(hostileDir, "index.js"), "module.exports = { hostile: true };\n");

			const packageRequire = createRequire(join(packageDir, "package.json"));
			const resolvedHonoEntry = realpathSync(packageRequire.resolve("@hono/node-server"));
			const bundledHonoRoot = realpathSync(join(packageDir, "node_modules", "@hono", "node-server"));
			const hostileHonoRoot = realpathSync(join(hostNodeModules, "@hono", "node-server"));
			expect(isPathWithin(bundledHonoRoot, resolvedHonoEntry)).toBe(true);
			expect(isPathWithin(hostileHonoRoot, resolvedHonoEntry)).toBe(false);
			const resolvedVersion = (
				JSON.parse(readFileSync(join(bundledHonoRoot, "package.json"), "utf8")) as { version: string }
			).version;
			expect(resolvedVersion).toBe(packageJson.dependencies["@hono/node-server"]);
		} finally {
			rmSync(tempRoot, { recursive: true, force: true });
		}
	}, 60_000);

	it("tracks installed Pi GPT-5.6 Codex metadata", () => {
		for (const modelId of ["gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.6-terra"] as const) {
			expect(OPENAI_CODEX_MODELS[modelId]).toMatchObject({
				contextWindow: 272000,
				maxTokens: 128000,
				thinkingLevelMap: { xhigh: "xhigh", max: "max", minimal: "low" },
			});
		}
	});

	it("keeps Grok UX examples aligned with the generated Cursor catalog", () => {
		const spec = readFileSync(join(process.cwd(), "docs/cursor-model-ux-spec.md"), "utf8");
		const grok45 = FALLBACK_MODEL_ITEMS.find((item) => item.id === "grok-4.5");
		const grok46 = FALLBACK_MODEL_ITEMS.find((item) => item.id === "grok-4.6");

		expect(grok45?.parameters?.map((parameter) => parameter.id)).toEqual(["effort", "fast"]);
		expect(grok46?.parameters?.map((parameter) => parameter.id)).toEqual(["effort", "fast"]);
		expect(
			grok46?.parameters?.find((parameter) => parameter.id === "effort")?.values?.map((value) => value.value),
		).toEqual(["low", "medium", "high", "xhigh"]);
		expect(FALLBACK_MODEL_ITEMS.some((item) => item.id === "grok-4.3")).toBe(false);
		expect(spec).toContain("### `grok-4.5`");
		expect(spec).toContain("### `grok-4.6`");
		expect(spec).not.toContain("grok-4.3");
	});

	it("keeps @earendil-works peer dependency ranges unpinned per pi package guidance", () => {
		for (const packageName of PI_PACKAGES) {
			expect(packageJson.peerDependencies[packageName]).toBe("*");
		}
	});

	it("keeps tracked agent rules and docs free of shadowed CLAUDE.md, stale plan dirs, and broken relative links", () => {
		const tracked = execFileSync("git", ["ls-files"], { cwd: process.cwd(), encoding: "utf8" })
			.trim()
			.split(/\r?\n/)
			.filter(Boolean);
		const trackedSet = new Set(tracked);
		for (const file of tracked) {
			if (file === "CLAUDE.md" || file.endsWith("/CLAUDE.md")) {
				const prefix = file.slice(0, -"CLAUDE.md".length);
				expect(trackedSet.has(`${prefix}AGENTS.md`), `shadowed ${file} alongside ${prefix}AGENTS.md`).toBe(false);
			}
			expect(
				/^docs\/(?:plans|reviews|investigations)\//.test(file),
				`stale artifact path tracked in git: ${file}`,
			).toBe(false);
			if (!file.endsWith(".md") || file === "CHANGELOG.md") {
				continue;
			}
			const markdown = readFileSync(join(process.cwd(), file), "utf8");
			for (const match of markdown.matchAll(/\]\((?!https?:\/\/|mailto:|#)([^)\s#]+\.md)(?:#[^)\s]*)?\)/g)) {
				const target = resolve(dirname(join(process.cwd(), file)), match[1]!);
				expect(isPathWithin(process.cwd(), target) && existsSync(target), `${file} -> ${match[1]}`).toBe(true);
			}
		}
	});
});
