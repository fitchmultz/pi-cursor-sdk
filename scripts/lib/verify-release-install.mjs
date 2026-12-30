import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {value is (...args: unknown[]) => unknown}
 */
function isCallable(value) {
	return typeof value === "function";
}

/**
 * @param {unknown} target
 * @param {string} name
 * @param {string} label
 * @returns {(...args: unknown[]) => unknown}
 */
function requireMethod(target, name, label) {
	assert.ok(isRecord(target), `Expected object for ${label}`);
	const candidate = target[name];
	assert.ok(isCallable(candidate), `Expected function ${label}.${name}`);
	return (...args) => candidate.apply(target, args);
}

/**
 * @param {unknown} actual
 * @param {string} expected
 * @param {string} [message]
 * @returns {void}
 */
function assertStringEqual(actual, expected, message) {
	assert.equal(actual, expected, message);
}

/**
 * @param {string} path
 * @returns {Record<string, unknown>}
 */
function readJsonRecord(path) {
	/** @type {unknown} */
	const parsed = JSON.parse(readFileSync(path, "utf8"));
	assert.ok(isRecord(parsed), `Expected JSON object in ${path}`);
	return parsed;
}

/**
 * @param {string} path
 * @returns {{ name: string, version: string, dependencies: Record<string, string> }}
 */
function readManifest(path) {
	const parsed = readJsonRecord(path);
	const name = parsed["name"];
	const version = parsed["version"];
	assert.ok(typeof name === "string", `Expected string name in ${path}`);
	assert.ok(typeof version === "string", `Expected string version in ${path}`);
	/** @type {Record<string, string>} */
	const dependencies = {};
	if (isRecord(parsed["dependencies"])) {
		for (const [depName, depVersion] of Object.entries(parsed["dependencies"])) {
			if (typeof depVersion === "string") {
				dependencies[depName] = depVersion;
			}
		}
	}
	return { name, version, dependencies };
}

/**
 * @param {string} entry
 * @param {string} name
 * @returns {string}
 */
function packageRoot(entry, name) {
	let directory = dirname(realpathSync(entry));
	while (true) {
		const manifest = join(directory, "package.json");
		if (existsSync(manifest) && readJsonRecord(manifest)["name"] === name) {
			return directory;
		}
		const parent = dirname(directory);
		assert.notEqual(parent, directory, `Could not find ${name} for ${entry}`);
		directory = parent;
	}
}

/**
 * @param {string} entry
 * @param {string} name
 * @returns {string}
 */
function versionFor(entry, name) {
	return readManifest(join(packageRoot(entry, name), "package.json")).version;
}

/**
 * @param {string} directory
 * @param {readonly string[]} specifiers
 * @returns {Record<string, string>}
 */
function importFrom(directory, specifiers) {
	const code = `
const entries = {};
for (const name of JSON.parse(process.argv[1])) {
	const entry = import.meta.resolve(name);
	const module = await import(name);
	if (!Object.keys(module).length) throw new Error(\`\${name} has no exports\`);
	entries[name] = entry;
}
console.log(JSON.stringify(entries));`;
	const result = spawnSync(process.execPath, ["--input-type=module", "--eval", code, JSON.stringify(specifiers)], {
		cwd: directory,
		encoding: "utf8",
	});
	if (result.error) {
		throw result.error;
	}
	assert.equal(result.status, 0, `ESM imports from ${directory} failed: ${result.stderr}`);
	/** @type {unknown} */
	const parsed = JSON.parse(result.stdout);
	assert.ok(isRecord(parsed), `Expected resolved specifier map from ${directory}`);
	/** @type {Record<string, string>} */
	const entries = {};
	for (const [specifier, url] of Object.entries(parsed)) {
		assert.ok(typeof url === "string", `Expected string URL for ${specifier}`);
		entries[specifier] = url;
	}
	return entries;
}

/**
 * @param {unknown} result
 * @returns {{ success: boolean, issueCodes: unknown[] }}
 */
function parseSafeParseOutcome(result) {
	assert.ok(isRecord(result) && typeof result["success"] === "boolean", "Expected Zod safeParse result");
	if (result["error"] === undefined) {
		return { success: result["success"], issueCodes: [] };
	}
	assert.ok(isRecord(result["error"]) && Array.isArray(result["error"]["issues"]), "Expected Zod error issues array");
	/** @type {unknown[]} */
	const issueCodes = [];
	for (const issue of result["error"]["issues"]) {
		issueCodes.push(isRecord(issue) ? issue["code"] : undefined);
	}
	return { success: result["success"], issueCodes };
}

/**
 * @param {unknown} candidateModule
 * @returns {void}
 */
function checkBounded(candidateModule) {
	const arrayFn = requireMethod(candidateModule, "array", "zod");
	const setFn = requireMethod(candidateModule, "set", "zod");
	const mapFn = requireMethod(candidateModule, "map", "zod");
	const numberFn = requireMethod(candidateModule, "number", "zod");
	const stringFn = requireMethod(candidateModule, "string", "zod");
	const maxLengthFn = requireMethod(candidateModule, "maxLength", "zod");
	const maxSizeFn = requireMethod(candidateModule, "maxSize", "zod");

	/** @type {unknown[]} */
	const oversizedSetItems = [1, "a", "b"];
	/** @type {unknown[]} */
	const invalidSetItems = [1, "a"];
	/** @type {Array<[string, unknown]>} */
	const oversizedMapEntries = [
		["a", 1],
		["b", "x"],
		["c", "y"],
	];
	/** @type {Array<[string, unknown]>} */
	const invalidMapEntries = [
		["a", 1],
		["b", "x"],
	];

	/** @type {Array<[unknown, unknown, unknown, unknown, unknown]>} */
	const cases = [
		[arrayFn(numberFn()), maxLengthFn(2), [1, "a", "b"], [1, 2], [1, "a"]],
		[setFn(numberFn()), maxSizeFn(2), new Set(oversizedSetItems), new Set([1, 2]), new Set(invalidSetItems)],
		[
			mapFn(stringFn(), numberFn()),
			maxSizeFn(2),
			new Map(oversizedMapEntries),
			new Map([
				["a", 1],
				["b", 2],
			]),
			new Map(invalidMapEntries),
		],
	];
	for (const [unbounded, limit, oversized, valid, invalid] of cases) {
		const unboundedCheck = requireMethod(unbounded, "check", "zod schema");
		const unboundedSafeParse = requireMethod(unbounded, "safeParse", "zod schema");
		const bounded = unboundedCheck(limit);
		const boundedSafeParse = requireMethod(bounded, "safeParse", "bounded zod schema");

		assert.deepEqual(parseSafeParseOutcome(boundedSafeParse(oversized)).issueCodes, ["too_big"]);
		assert.equal(parseSafeParseOutcome(boundedSafeParse(valid)).success, true);
		assert.equal(parseSafeParseOutcome(boundedSafeParse(invalid)).issueCodes[0], "invalid_type");
		assert.ok(parseSafeParseOutcome(unboundedSafeParse(oversized)).issueCodes.includes("invalid_type"));
	}
}

/**
 * @param {unknown} value
 * @returns {value is { Bun?: unknown }}
 */
function hasBunGlobal(value) {
	return typeof value === "object" && value !== null && "Bun" in value;
}

/** @type {unknown} */
const globalObject = globalThis;

const [installedPath, candidatePath] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(
	installedPath !== undefined && installedPath.length > 0 && candidatePath !== undefined && candidatePath.length > 0,
	"Expected the installed package and extracted candidate paths",
);
const installed = readManifest(join(installedPath, "package.json"));
const candidate = readManifest(join(candidatePath, "package.json"));
assertStringEqual(installed.name, candidate.name);
assertStringEqual(installed.version, candidate.version);
const extensionRequire = createRequire(join(realpathSync(installedPath), "package.json"));
const sdkRoot = packageRoot(extensionRequire.resolve("@cursor/sdk"), "@cursor/sdk");
const sdk = readManifest(join(sdkRoot, "package.json"));
const sdkRequire = createRequire(join(sdkRoot, "package.json"));
const expectedSdkVersion = candidate.dependencies["@cursor/sdk"];
assert.ok(typeof expectedSdkVersion === "string", "Candidate package.json is missing @cursor/sdk dependency");
assertStringEqual(sdk.version, expectedSdkVersion);
/** @type {Record<string, { entry: string, version: string }>} */
const resolved = {};
const zodImports = importFrom(sdkRoot, ["zod", "zod/v3", "zod/v4", "zod/v4-mini"]);
const expectedZodVersion = candidate.dependencies["zod"];
assert.ok(typeof expectedZodVersion === "string", "Candidate package.json is missing zod dependency");
for (const [specifier, url] of Object.entries(zodImports)) {
	const entry = fileURLToPath(url);
	assertStringEqual(packageRoot(entry, "zod"), packageRoot(sdkRequire.resolve(specifier), "zod"));
	const version = versionFor(entry, "zod");
	assertStringEqual(version, expectedZodVersion, `SDK resolved the wrong ${specifier}`);
	/** @type {unknown} */
	const mod = await import(url);
	if (specifier === "zod/v4" || specifier === "zod/v4-mini") {
		checkBounded(mod);
	}
	resolved[specifier] = { entry, version };
}
for (const name of ["@modelcontextprotocol/server", "@modelcontextprotocol/core"]) {
	const root = packageRoot(extensionRequire.resolve(name), name);
	const url = importFrom(root, ["zod/v4"])["zod/v4"];
	assert.ok(typeof url === "string", `${name} did not resolve zod/v4`);
	const entry = fileURLToPath(url);
	assertStringEqual(
		packageRoot(entry, "zod"),
		realpathSync(join(root, "node_modules/zod")),
		`${name} did not resolve its bundled Zod`,
	);
	const version = versionFor(entry, "zod");
	const expected = readManifest(join(candidatePath, "node_modules", name, "node_modules/zod/package.json")).version;
	assertStringEqual(version, expected, `${name} resolved the wrong bundled Zod`);
	checkBounded(await import(url));
	resolved[name] = { entry, version };
}
const runtime = hasBunGlobal(globalObject) && globalObject.Bun !== undefined ? "bun" : "import";
const exports = ["@cursor/sdk", "@cursor/sdk/agent", "@cursor/sdk/sqlite"];
if (runtime === "bun") {
	exports.push("@cursor/sdk/bundled", "@cursor/sdk/bundled/sqlite");
}
for (const url of Object.values(importFrom(realpathSync(installedPath), exports))) {
	assertStringEqual(packageRoot(fileURLToPath(url), "@cursor/sdk"), sdkRoot);
}
console.log(JSON.stringify({ runtime, installed: installed.version, sdk: sdk.version, resolved }, null, 2));
