#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "yaml";

const repoRoot = resolve(import.meta.dirname, "..");
const workflowDir = process.argv[2] !== undefined ? resolve(process.argv[2]) : join(repoRoot, ".github", "workflows");
const actionSha = /@[0-9a-f]{40}$/u;
const imageDigest = /^[^\s@]+@sha256:[0-9a-f]{64}$/u;
// first-party-reusable-workflows-main in .fitchhub/standards-record.json
const waivedWorkflow = /^fitchmultz\/\.github\/\.github\/workflows\/[^/@]+\.ya?ml@main$/u;
const localWorkflow = /^\.\/\.github\/(?!.*(?:^|\/)\.\.(?:\/|$))[^\s]+$/u;
const matrixReference = /^\$\{\{\s*matrix\.([A-Za-z_][A-Za-z0-9_-]*)\s*\}\}$/u;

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
 * @param {Record<string, unknown>} job
 * @param {string} key
 * @returns {unknown[]}
 */
function collectMatrixValues(job, key) {
	const strategy = job["strategy"];
	if (!isRecord(strategy) || !isRecord(strategy["matrix"])) {
		return [];
	}
	const matrix = strategy["matrix"];
	/** @type {unknown[]} */
	const values = [];
	const direct = matrix[key];
	if (isUnknownArray(direct)) {
		values.push(...direct);
	}
	const include = matrix["include"];
	if (isUnknownArray(include)) {
		for (const item of include) {
			if (isRecord(item) && key in item) {
				values.push(item[key]);
			}
		}
	}
	return values;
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
		const staticLabels = runsOn.filter(
			/** @returns {entry is string} */
			(entry) => typeof entry === "string" && !entry.includes("${{"),
		);
		for (const entry of runsOn) {
			if (typeof entry !== "string") {
				continue;
			}
			const match = matrixReference.exec(entry.trim());
			const key = match?.[1];
			if (key === undefined) {
				continue;
			}
			for (const value of collectMatrixValues(job, key)) {
				const expanded = isUnknownArray(value) ? [...staticLabels, ...value] : [...staticLabels, value];
				checkRunsOnLabelSet(expanded, `${location} (matrix.${key})`);
			}
		}
		return;
	}
	if (typeof runsOn === "string") {
		const match = matrixReference.exec(runsOn.trim());
		const key = match?.[1];
		if (key === undefined) {
			return;
		}
		for (const value of collectMatrixValues(job, key)) {
			if (isUnknownArray(value)) {
				checkRunsOnLabelSet(value, `${location} (matrix.${key})`);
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
 * @param {boolean} reusableWorkflow
 * @returns {void}
 */
function checkUses(reference, location, reusableWorkflow = false) {
	if (
		typeof reference === "string" &&
		(localWorkflow.test(reference) || actionSha.test(reference) || (reusableWorkflow && waivedWorkflow.test(reference)))
	) {
		return;
	}
	console.error(`${location}: expected a 40-character lowercase commit SHA in uses, got ${JSON.stringify(reference)}`);
	process.exitCode = 1;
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

/**
 * @param {Record<string, unknown>} job
 * @param {string} location
 * @returns {void}
 */
function checkJob(job, location) {
	if ("runs-on" in job) {
		checkRunsOn(job["runs-on"], job, `${location}.runs-on`);
	}
	if ("uses" in job) {
		checkUses(job["uses"], `${location}.uses`, true);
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
				checkUses(step["uses"], `${location}.steps[${index}].uses`);
			}
		}
	}
}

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
				checkJob(job, `${path}: jobs.${jobId}`);
			}
		}
	} catch (error) {
		console.error(`${path}: ${error instanceof Error ? error.message : String(error)}`);
		process.exitCode = 1;
	}
}
