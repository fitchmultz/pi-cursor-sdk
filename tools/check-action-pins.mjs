#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";

const repoRoot = resolve(import.meta.dirname, "..");
const workflowDir = process.argv[2] !== undefined ? resolve(process.argv[2]) : join(repoRoot, ".github", "workflows");
const actionSha = /@([0-9a-f]{40})$/u;
const sharedAutomation = /^fitchmultz\/\.github(?:\/|@)/iu;
const imageDigest = /^[^\s@]+@sha256:[0-9a-f]{64}$/u;
const localWorkflow = /^\.\/\.github\/(?!.*(?:^|\/)\.\.(?:\/|$))[^\s]+$/u;
const exactMatrixReference = /^\$\{\{\s*matrix\.([A-Za-z_][A-Za-z0-9_-]*)\s*\}\}$/u;
const inlineMatrixReference = /\$\{\{\s*matrix\.([A-Za-z_][A-Za-z0-9_-]*)\s*\}\}/gu;

/** @type {readonly (readonly ["linux" | "macos" | "windows", RegExp])[]} */
const runnerOsPatterns = [
	["linux", /^(?:ubuntu(?:-[\w.-]+)?|linux(?:-[\w.-]+)?|[\w.-]+-linux(?:-[\w.-]+)?)$/iu],
	["macos", /^(?:macos(?:-[\w.-]+)?|osx(?:-[\w.-]+)?|[\w.-]+-macos(?:-[\w.-]+)?)$/iu],
	["windows", /^(?:windows(?:-[\w.-]+)?|[\w.-]+-windows(?:-[\w.-]+)?)$/iu],
];

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {value is readonly unknown[]}
 */
function isUnknownArray(value) {
	return Array.isArray(value);
}

/**
 * @param {string} label
 * @returns {"linux" | "macos" | "windows" | null}
 */
function detectRunnerOs(label) {
	const trimmed = label.trim();
	if (trimmed.length === 0 || trimmed.includes("${{")) {
		return null;
	}
	for (const [os, pattern] of runnerOsPatterns) {
		if (pattern.test(trimmed)) {
			return os;
		}
	}
	return null;
}

/**
 * @param {readonly unknown[]} labels
 * @param {string} location
 * @returns {void}
 */
function checkRunsOnLabelSet(labels, location) {
	/** @type {Map<"linux" | "macos" | "windows", string>} */
	const detected = new Map();
	for (const entry of labels) {
		if (typeof entry !== "string") {
			continue;
		}
		const os = detectRunnerOs(entry);
		if (os !== null && !detected.has(os)) {
			detected.set(os, entry);
		}
	}
	if (detected.size > 1) {
		const summary = [...detected.entries()].map(([os, label]) => `${os} (${label})`).join(", ");
		console.error(`${location}: conflicting runner OS labels in runs-on: ${summary}`);
		process.exitCode = 1;
	}
}

/**
 * @param {Record<string, unknown>} row
 * @param {Record<string, unknown>} matcher
 * @param {readonly string[]} keys
 * @returns {boolean}
 */
function rowMatchesKeys(row, matcher, keys) {
	return keys.every((key) => key in row && isDeepStrictEqual(row[key], matcher[key]));
}

/**
 * @param {Record<string, unknown>} matrix
 * @returns {{ axisKeys: string[]; rows: Record<string, unknown>[] }}
 */
function buildBaseMatrixRows(matrix) {
	/** @type {string[]} */
	const axisKeys = [];
	/** @type {Record<string, unknown>[]} */
	let rows = [];
	for (const [key, value] of Object.entries(matrix)) {
		if (key === "include" || key === "exclude" || !isUnknownArray(value)) {
			continue;
		}
		axisKeys.push(key);
		if (rows.length === 0) {
			rows = value.map((item) => ({ [key]: item }));
			continue;
		}
		/** @type {Record<string, unknown>[]} */
		const next = [];
		for (const row of rows) {
			for (const item of value) {
				next.push({ ...row, [key]: item });
			}
		}
		rows = next;
	}
	return { axisKeys, rows };
}

/**
 * @param {Record<string, unknown>[]} rows
 * @param {unknown} exclude
 * @returns {Record<string, unknown>[]}
 */
function applyMatrixExcludes(rows, exclude) {
	if (!isUnknownArray(exclude) || rows.length === 0) {
		return rows;
	}
	const excludeRecords = exclude.filter(isRecord);
	return rows.filter((row) => !excludeRecords.some((entry) => rowMatchesKeys(row, entry, Object.keys(entry))));
}

/**
 * @param {Record<string, unknown>[]} originals
 * @param {Record<string, unknown>[]} additions
 * @param {ReadonlySet<string>} axisKeySet
 * @param {Record<string, unknown>} entry
 * @returns {void}
 */
function applyMatrixIncludeEntry(originals, additions, axisKeySet, entry) {
	if (originals.length === 0) {
		additions.push({ ...entry });
		return;
	}
	const sharedAxes = Object.keys(entry).filter((key) => axisKeySet.has(key));
	let matched = false;
	for (let index = 0; index < originals.length; index += 1) {
		const row = originals[index];
		if (row !== undefined && rowMatchesKeys(row, entry, sharedAxes)) {
			originals[index] = { ...row, ...entry };
			matched = true;
		}
	}
	if (!matched) {
		additions.push({ ...entry });
	}
}

/**
 * @param {Record<string, unknown>} job
 * @returns {Record<string, unknown>[]}
 */
function expandMatrixRows(job) {
	const strategy = job["strategy"];
	if (!isRecord(strategy) || !isRecord(strategy["matrix"])) {
		return [];
	}
	const matrix = strategy["matrix"];
	const { axisKeys, rows: baseRows } = buildBaseMatrixRows(matrix);
	const originals = applyMatrixExcludes(baseRows, matrix["exclude"]);
	/** @type {Record<string, unknown>[]} */
	const additions = [];
	const include = matrix["include"];
	if (isUnknownArray(include)) {
		const axisKeySet = new Set(axisKeys);
		for (const entry of include) {
			if (isRecord(entry)) {
				applyMatrixIncludeEntry(originals, additions, axisKeySet, entry);
			}
		}
	}
	return [...originals, ...additions];
}

/**
 * @param {string} template
 * @param {Record<string, unknown>} row
 * @returns {unknown[]}
 */
function resolveLabelTemplate(template, row) {
	const exact = exactMatrixReference.exec(template.trim());
	const exactKey = exact?.[1];
	if (exactKey !== undefined) {
		if (!(exactKey in row)) {
			return [];
		}
		const value = row[exactKey];
		return isUnknownArray(value) ? [...value] : [value];
	}
	if (!template.includes("${{")) {
		return [template];
	}
	const interpolated = template.replace(inlineMatrixReference, (full, key) => {
		if (typeof key !== "string" || !(key in row)) {
			return full;
		}
		const value = row[key];
		if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
			return String(value);
		}
		return full;
	});
	return [interpolated];
}

/**
 * @param {unknown} runsOn
 * @param {Record<string, unknown>} job
 * @param {string} location
 * @returns {void}
 */
function checkRunsOn(runsOn, job, location) {
	if (isUnknownArray(runsOn)) {
		checkRunsOnLabelSet(runsOn, location);
		const hasMatrixExpression = runsOn.some((entry) => typeof entry === "string" && entry.includes("${{"));
		if (!hasMatrixExpression) {
			return;
		}
		const rows = expandMatrixRows(job);
		for (const [index, row] of rows.entries()) {
			/** @type {unknown[]} */
			const resolved = [];
			for (const entry of runsOn) {
				if (typeof entry === "string") {
					resolved.push(...resolveLabelTemplate(entry, row));
				}
			}
			checkRunsOnLabelSet(resolved, `${location} (matrix row ${String(index)})`);
		}
		return;
	}
	if (typeof runsOn === "string") {
		if (!runsOn.includes("${{")) {
			return;
		}
		const rows = expandMatrixRows(job);
		for (const [index, row] of rows.entries()) {
			const resolved = resolveLabelTemplate(runsOn, row);
			if (resolved.length > 1) {
				checkRunsOnLabelSet(resolved, `${location} (matrix row ${String(index)})`);
			}
		}
		return;
	}
	if (isRecord(runsOn) && "labels" in runsOn) {
		checkRunsOn(runsOn["labels"], job, `${location}.labels`);
	}
}

/**
 * @param {unknown} reference
 * @param {string} location
 * @param {Set<string>} sharedPins
 * @returns {void}
 */
function checkUses(reference, location, sharedPins) {
	if (typeof reference === "string" && localWorkflow.test(reference)) {
		return;
	}
	const sha = typeof reference === "string" ? actionSha.exec(reference)?.[1] : undefined;
	if (typeof reference !== "string" || sha === undefined) {
		console.error(
			`${location}: expected a 40-character lowercase commit SHA in uses, got ${JSON.stringify(reference)}`,
		);
		process.exitCode = 1;
		return;
	}
	if (sharedAutomation.test(reference)) {
		sharedPins.add(sha);
		if (sharedPins.size > 1) {
			console.error(`${location}: expected the common SHA for shared automation, found ${[...sharedPins].join(", ")}`);
			process.exitCode = 1;
		}
	}
}

/**
 * @param {unknown} reference
 * @param {string} location
 * @returns {void}
 */
function checkImage(reference, location) {
	const image = isRecord(reference) ? reference["image"] : reference;
	if (typeof image === "string" && imageDigest.test(image)) {
		return;
	}
	console.error(`${location}: expected an image pinned to a sha256 digest, got ${JSON.stringify(image)}`);
	process.exitCode = 1;
}

/** @param {unknown} inputs @param {string} location */
function checkAutomationCheckout(inputs, location) {
	if (
		!isRecord(inputs) ||
		typeof inputs["repository"] !== "string" ||
		inputs["repository"].trim().toLowerCase() !== "fitchmultz/.github"
	) {
		return;
	}
	const ref = inputs["ref"];
	if (
		typeof ref !== "string" ||
		!/^\$\{\{\s*(?:needs\.(?:resolve|plan)\.outputs|inputs)\.automation-ref\s*\}\}$/u.test(ref)
	) {
		console.error(`${location}: shared automation checkout requires a resolved automation-ref`);
		process.exitCode = 1;
	}
}

/**
 * @param {Record<string, unknown>} job
 * @param {string} location
 * @param {Set<string>} sharedPins
 * @returns {void}
 */
function checkJob(job, location, sharedPins) {
	if ("runs-on" in job) {
		checkRunsOn(job["runs-on"], job, `${location}.runs-on`);
	}
	if ("uses" in job) {
		checkUses(job["uses"], `${location}.uses`, sharedPins);
	}
	if ("container" in job) {
		checkImage(job["container"], `${location}.container`);
	}
	const services = job["services"];
	if (isRecord(services)) {
		for (const [name, service] of Object.entries(services)) {
			// GitHub does not start a service with an explicitly empty image.
			if (isRecord(service) && service["image"] === "") {
				continue;
			}
			checkImage(service, `${location}.services.${name}`);
		}
	}
	const steps = job["steps"];
	if (Array.isArray(steps)) {
		for (const [index, step] of steps.entries()) {
			if (isRecord(step) && "uses" in step) {
				const where = `${location}.steps[${index}]`;
				checkUses(step["uses"], `${where}.uses`, sharedPins);
				checkAutomationCheckout(step["with"], where);
			}
		}
	}
}

/** @type {Set<string>} */
const sharedPins = new Set();
for (const name of readdirSync(workflowDir).sort()) {
	if (!/\.ya?ml$/u.test(name)) {
		continue;
	}
	const path = join(workflowDir, name);
	try {
		/** @type {unknown} */
		const workflow = parse(readFileSync(path, "utf8"));
		if (!isRecord(workflow) || !isRecord(workflow["jobs"])) {
			console.error(`${path}: expected a jobs mapping`);
			process.exitCode = 1;
			continue;
		}
		for (const [jobId, job] of Object.entries(workflow["jobs"])) {
			if (isRecord(job)) {
				checkJob(job, `${path}: jobs.${jobId}`, sharedPins);
			}
		}
	} catch (error) {
		console.error(`${path}: ${error instanceof Error ? error.message : String(error)}`);
		process.exitCode = 1;
	}
}
