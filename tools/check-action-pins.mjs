#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "yaml";

const repoRoot = resolve(import.meta.dirname, "..");
const workflowDir = join(repoRoot, ".github", "workflows");
const actionSha = /@[0-9a-f]{40}$/u;
const imageDigest = /^[^\s@]+@sha256:[0-9a-f]{64}$/u;
// first-party-reusable-workflows-main in .fitchhub/standards-record.json
const waivedWorkflow = /^fitchmultz\/\.github\/\.github\/workflows\/[^/@]+\.ya?ml@main$/u;
const localWorkflow = /^\.\/\.github\/(?!.*(?:^|\/)\.\.(?:\/|$))[^\s]+$/u;

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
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
