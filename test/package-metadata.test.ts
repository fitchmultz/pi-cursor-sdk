import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	globSync,
	mkdtempSync,
	mkdirSync,
	readFileSync,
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
import { sharedCheckoutRefs, withInputValues } from "../tools/workflow-automation.mjs";
import { resolveInstalledPackageRoot } from "./helpers/installed-package.js";

interface PackageJsonShape {
	version: string;
	files: string[];
	dependencies: Record<string, string>;
	devDependencies: Record<string, string>;
	peerDependencies: Record<string, string>;
	bundledDependencies?: string[];
}

interface PackageLockEntry {
	version?: string;
	resolved?: unknown;
	integrity?: unknown;
	dev?: boolean;
	dependencies?: Record<string, string>;
}

interface PackageLockShape {
	version: string;
	packages: Record<string, PackageLockEntry>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function asStringRecord(value: unknown, label: string): Record<string, string> {
	if (!isRecord(value)) {
		throw new Error(`Expected record for ${label}`);
	}
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(value)) {
		if (typeof v !== "string") {
			throw new Error(`Expected string for ${label}.${k}`);
		}
		out[k] = v;
	}
	return out;
}

function asOptionalStringRecord(value: unknown, label: string): Record<string, string> | undefined {
	return value === undefined ? undefined : asStringRecord(value, label);
}

function asStringArray(value: unknown, label: string): string[] {
	if (!Array.isArray(value) || !value.every((item): item is string => typeof item === "string")) {
		throw new Error(`Expected string array for ${label}`);
	}
	return value;
}

function readJsonRecord(filePath: string): Record<string, unknown> {
	const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
	if (!isRecord(parsed)) {
		throw new Error(`Expected JSON object in ${filePath}`);
	}
	return parsed;
}

function readPackageJson(): PackageJsonShape {
	const raw = readJsonRecord(join(process.cwd(), "package.json"));
	if (typeof raw["version"] !== "string") {
		throw new Error("Expected package.json version string");
	}
	return {
		version: raw["version"],
		files: asStringArray(raw["files"], "package.json files"),
		dependencies: asStringRecord(raw["dependencies"], "package.json dependencies"),
		devDependencies: asStringRecord(raw["devDependencies"], "package.json devDependencies"),
		peerDependencies: asStringRecord(raw["peerDependencies"], "package.json peerDependencies"),
		...(raw["bundledDependencies"] !== undefined
			? { bundledDependencies: asStringArray(raw["bundledDependencies"], "package.json bundledDependencies") }
			: {}),
	};
}

function readPackageLock(): PackageLockShape {
	const raw = readJsonRecord(join(process.cwd(), "package-lock.json"));
	if (typeof raw["version"] !== "string" || !isRecord(raw["packages"])) {
		throw new Error("Expected package-lock.json version and packages");
	}
	const packages: Record<string, PackageLockEntry> = {};
	for (const [key, entry] of Object.entries(raw["packages"])) {
		if (!isRecord(entry)) {
			continue;
		}
		const dependencies = asOptionalStringRecord(entry["dependencies"], `package-lock ${key}.dependencies`);
		packages[key] = {
			...(typeof entry["version"] === "string" ? { version: entry["version"] } : {}),
			resolved: entry["resolved"],
			integrity: entry["integrity"],
			...(typeof entry["dev"] === "boolean" ? { dev: entry["dev"] } : {}),
			...(dependencies !== undefined ? { dependencies } : {}),
		};
	}
	return { version: raw["version"], packages };
}

const require = createRequire(import.meta.url);
const packageJson = readPackageJson();
const packageLock = readPackageLock();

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
		const identity = match?.[1];
		if (identity !== undefined && identity.length > 0) {
			identities.add(identity);
		}
	}
	return identities;
}

function npmPack(args: string[], cwd: string): string {
	const npmCli = process.env["npm_execpath"];
	return npmCli !== undefined && npmCli.length > 0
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

function workflow(file: string): { jobs: Record<string, unknown>; concurrency: unknown } {
	const parsed: unknown = parse(readFileSync(join(process.cwd(), ".github", "workflows", file), "utf8"));
	if (!isRecord(parsed) || !isRecord(parsed["jobs"]) || Array.isArray(parsed["jobs"])) {
		throw new Error(`Expected workflow jobs mapping in ${file}`);
	}
	return { jobs: parsed["jobs"], concurrency: parsed["concurrency"] };
}

function automationCheckoutRefs(job: unknown): unknown[][] {
	const steps: unknown[] = isRecord(job) && Array.isArray(job["steps"]) ? job["steps"] : [];
	return steps.map(sharedCheckoutRefs).filter((refs) => refs !== null);
}

function safeParseIssueCodes(schema: unknown, input: unknown): { success: boolean; codes?: string[] } {
	if (!isRecord(schema) || typeof schema["safeParse"] !== "function") {
		throw new Error("Expected schema with safeParse method");
	}
	const result: unknown = Reflect.apply(schema["safeParse"], schema, [input]);
	if (!isRecord(result) || typeof result["success"] !== "boolean") {
		throw new Error("Expected safeParse result object");
	}
	if (result["success"]) {
		return { success: true };
	}
	const error = isRecord(result["error"]) ? result["error"] : undefined;
	const issues: unknown[] = Array.isArray(error?.["issues"]) ? error["issues"] : [];
	const codes = issues.map((issue) => (isRecord(issue) && typeof issue["code"] === "string" ? issue["code"] : ""));
	return { success: false, codes };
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

	it("carries the resolved automation SHA through candidate and pull request qualification", () => {
		const release = workflow("npm-release.yml").jobs;
		const planRef = "${{ needs.plan.outputs.automation-ref }}";
		const inputRef = "${{ inputs.automation-ref }}";
		const resolvedRef = "${{ needs.resolve.outputs.automation-ref }}";

		expect(withInputValues(release["plan"], "automation-ref")).toEqual([]);
		expect(release["candidate"]).toHaveProperty("uses", "./.github/workflows/release-qualification.yml");
		expect(release["checks"]).toHaveProperty("uses", "./.github/workflows/pi-compatibility.yml");
		for (const job of ["coverage", "checks", "prepare", "candidate", "publish"]) {
			expect(withInputValues(release[job], "automation-ref")).toEqual([planRef]);
		}
		expect(automationCheckoutRefs(release["qualification"])).toEqual([[planRef]]);
		expect(automationCheckoutRefs(workflow("release-qualification.yml").jobs["candidate"])).toEqual([[inputRef]]);
		const checks = workflow("pi-compatibility.yml").jobs["compatibility"];
		expect(checks).toHaveProperty("uses", "./.github/workflows/pi-compatibility-check.yml");
		expect(withInputValues(checks, "automation-ref")).toEqual([inputRef]);

		const compatibility = workflow("pi-compatibility-check.yml").jobs;
		expect(withInputValues(compatibility["resolve"], "automation-ref")).toEqual([inputRef]);
		expect(automationCheckoutRefs(compatibility["linux"])).toEqual([[resolvedRef]]);
		expect(automationCheckoutRefs(compatibility["native-platforms"])).toEqual([[resolvedRef]]);
		const summary = compatibility["compatibility"];
		const steps: unknown[] = isRecord(summary) && Array.isArray(summary["steps"]) ? summary["steps"] : [];
		const receipt = steps.find((step) => isRecord(step) && isRecord(step["env"]) && "AUTOMATION_REF" in step["env"]);
		expect(receipt).toHaveProperty(["env", "AUTOMATION_REF"], resolvedRef);

		const version = workflow("npm-version.yml");
		expect(withInputValues(version.jobs["reconcile"], "automation-ref")).toEqual([]);
		expect(version).toHaveProperty(["concurrency", "queue"], "max");
		expect(version).toHaveProperty(["concurrency", "cancel-in-progress"], false);
	});

	it("checks one immutable shared workflow and action SHA across files", () => {
		const directory = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-action-pins-"));
		try {
			const sha = "a".repeat(40);

			function check(workflowRef: string, actionRef: string) {
				writeFileSync(
					join(directory, "release.yml"),
					`jobs:\n  release:\n    uses: fitchmultz/.github/.github/workflows/npm-release-plan.yml@${workflowRef}\n`,
				);
				writeFileSync(
					join(directory, "check.yml"),
					`jobs:\n  check:\n    steps:\n      - uses: fitchmultz/.github/.github/actions/npm-publish@${actionRef}\n  local:\n    uses: ./.github/workflows/pi-compatibility.yml\n`,
				);
				const result = spawnSync(process.execPath, [resolve("tools/check-action-pins.mjs"), directory], {
					encoding: "utf8",
				});
				if (result.error !== undefined) {
					throw result.error;
				}
				return result;
			}

			const aligned = check(sha, sha);
			expect(aligned.status, aligned.stderr).toBe(0);
			const unpinned = check("main", sha);
			expect(unpinned.status).toBe(1);
			expect(unpinned.stderr).toContain("expected a 40-character lowercase commit SHA");
			const drifted = check(sha, "b".repeat(40));
			expect(drifted.status).toBe(1);
			expect(drifted.stderr).toContain("expected the common SHA");
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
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
		expect(packageJson.devDependencies["typebox"]).toMatch(/^\d+\.\d+\.\d+$/);
		expect(lockPackageVersion("typebox")).toBe(packageJson.devDependencies["typebox"]);
	});

	it("supplies the SDK's required Zod peer without peer auto-installation", () => {
		const sdkRoot = resolveInstalledPackageRoot("@cursor/sdk");
		const sdk = readJsonRecord(join(sdkRoot, "package.json"));
		const peerDeps = isRecord(sdk["peerDependencies"]) ? sdk["peerDependencies"] : undefined;
		const peerDepsMeta = isRecord(sdk["peerDependenciesMeta"]) ? sdk["peerDependenciesMeta"] : undefined;
		const zodMeta = isRecord(peerDepsMeta?.["zod"]) ? peerDepsMeta["zod"] : undefined;
		expect(peerDeps?.["zod"]).toBe("^3.25.0 || ^4.0.0");
		expect(zodMeta?.["optional"]).not.toBe(true);
		// The patched SDK peer must stay external to the bridge's newer bundle.
		expect(packageJson.dependencies["zod"]).toBe("4.6.6");
		expect(packageLock.packages[""]?.dependencies?.["zod"]).toBe(packageJson.dependencies["zod"]);
		expect(lockPackageVersion("zod")).toBe(packageJson.dependencies["zod"]);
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
		const mod: unknown = await import(pathToFileURL(zodEntry).href);
		if (
			!isRecord(mod) ||
			typeof mod["array"] !== "function" ||
			typeof mod["number"] !== "function" ||
			typeof mod["maxLength"] !== "function"
		) {
			throw new Error(`Expected zod array/number/maxLength exports from ${specifier}`);
		}
		const numberSchema: unknown = Reflect.apply(mod["number"], mod, []);
		const unbounded: unknown = Reflect.apply(mod["array"], mod, [numberSchema]);
		const maxLengthCheck: unknown = Reflect.apply(mod["maxLength"], mod, [2]);
		if (!isRecord(unbounded) || typeof unbounded["check"] !== "function") {
			throw new Error(`Expected array schema with check() from ${specifier}`);
		}
		const bounded: unknown = Reflect.apply(unbounded["check"], unbounded, [maxLengthCheck]);
		expect(safeParseIssueCodes(bounded, [1, "a", "b", "c"]).codes).toEqual(["too_big"]);
		expect(safeParseIssueCodes(bounded, [1, 2]).success).toBe(true);
		expect(safeParseIssueCodes(bounded, [1, "a"]).codes).toEqual(["invalid_type"]);
		expect(safeParseIssueCodes(unbounded, [1, "a", "b", "c"]).codes).toEqual([
			"invalid_type",
			"invalid_type",
			"invalid_type",
		]);
	});

	it("pins registry dependencies to public URLs and SHA-512 integrity", () => {
		for (const [path, entry] of Object.entries(packageLock.packages)) {
			if (path === "") {
				continue;
			}
			if (typeof entry.resolved !== "string" || entry.resolved === "") {
				throw new Error(`Expected a resolved registry URL for ${path}`);
			}
			const url = new URL(entry.resolved);
			expect(url.protocol, path).toBe("https:");
			expect(url.host, path).toBe("registry.npmjs.org");
			expect(entry.integrity, path).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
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
			if (tarballName === undefined) {
				throw new Error("Expected packed tarball name");
			}

			const listing = execFileSync("tar", ["-tzf", tarballName], { cwd: tempRoot, encoding: "utf8" });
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
			execFileSync("tar", ["-xzf", tarballName, "-C", "host/node_modules"], { cwd: tempRoot });
			renameSync(join(hostNodeModules, "package"), packageDir);
			const paths = new Set(
				listing
					.trim()
					.split(/\r?\n/)
					.map((path) => path.replace(/^package\//, "")),
			);
			const missingDeclarations = [...paths]
				.filter((path) => path.endsWith(".mjs"))
				.map((path) => path.replace(/\.mjs$/, ".d.mts"))
				.filter((declarationPath) => existsSync(declarationPath) && !paths.has(declarationPath));
			expect(missingDeclarations).toEqual([]);
			expect(paths.has("shared/cursor-setting-sources.mjs")).toBe(true);
			expect(paths.has("shared/cursor-setting-sources.d.mts")).toBe(true);
			expect(paths.has("shared/cursor-process-state.mjs")).toBe(true);
			expect(paths.has("shared/cursor-process-state.d.mts")).toBe(true);
			expect(paths.has("shared/cursor-sensitive-text.mjs")).toBe(true);
			expect(paths.has("shared/cursor-sensitive-text.d.mts")).toBe(true);
			expect(paths.has("shared/cursor-sdk-event-debug-env.mjs")).toBe(true);
			expect(paths.has("shared/cursor-sdk-event-debug-env.d.mts")).toBe(true);
			expect(paths.has("dist/index.js")).toBe(true);
			expect([...paths].filter((path) => path.startsWith("dist/") && path.endsWith(".d.ts"))).toEqual([]);
			expect(paths.has("src/index.ts")).toBe(true);
			// pi silently drops manifest entries whose file is missing; assert the
			// manifest target exists inside the actual published tarball.
			const manifest = readJsonRecord(join(packageDir, "package.json"));
			const piSection = isRecord(manifest["pi"]) ? manifest["pi"] : undefined;
			const manifestExtensions =
				piSection?.["extensions"] === undefined ? [] : asStringArray(piSection["extensions"], "manifest pi.extensions");
			for (const entry of manifestExtensions) {
				expect(paths.has(entry.replace(/^\.\//, "")), `pi.extensions entry missing from package: ${entry}`).toBe(true);
			}
			const declaredDirectoryPrefixes = ["node_modules/"];
			const declaredScalarFiles = new Set(["package.json"]);
			for (const pattern of packageJson.files) {
				const matches = globSync(pattern);
				expect(matches.length, `unmatched package file pattern: ${pattern}`).toBeGreaterThan(0);
				for (const entry of matches) {
					const normalized = entry.split(sep).join("/");
					if (statSync(entry).isDirectory()) {
						declaredDirectoryPrefixes.push(`${normalized}/`);
					} else {
						declaredScalarFiles.add(normalized);
					}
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
					const linkTarget = match[1] ?? "";
					const target = resolve(dirname(join(packageDir, path)), linkTarget);
					expect(isPathWithin(packageDir, target) && existsSync(target), `${path} -> ${linkTarget}`).toBe(true);
				}
			}

			const packedPackageJson = readJsonRecord(join(packageDir, "package.json"));
			const packedDeps = asOptionalStringRecord(packedPackageJson["dependencies"], "packed dependencies");
			expect(packedPackageJson["name"]).toBe("pi-cursor-sdk");
			expect(packedPackageJson["bundledDependencies"]).toEqual([...BUNDLED_MCP_HONO_CLOSURE]);
			for (const packageName of BUNDLED_MCP_HONO_CLOSURE) {
				expect(packedDeps?.[packageName]).toBe(packageJson.dependencies[packageName]);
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
			const resolvedVersion = readJsonRecord(join(bundledHonoRoot, "package.json"))["version"];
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
			grok46?.parameters?.find((parameter) => parameter.id === "effort")?.values.map((value) => value.value),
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
		const shadowedClaude: string[] = [];
		for (const file of tracked) {
			if (file === "CLAUDE.md" || file.endsWith("/CLAUDE.md")) {
				const prefix = file.slice(0, -"CLAUDE.md".length);
				if (trackedSet.has(`${prefix}AGENTS.md`)) {
					shadowedClaude.push(`shadowed ${file} alongside ${prefix}AGENTS.md`);
				}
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
				const linkTarget = match[1] ?? "";
				const target = resolve(dirname(join(process.cwd(), file)), linkTarget);
				expect(isPathWithin(process.cwd(), target) && existsSync(target), `${file} -> ${linkTarget}`).toBe(true);
			}
		}
		expect(shadowedClaude).toEqual([]);
	});
});
