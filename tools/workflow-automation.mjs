const sharedRepository = "fitchmultz/.github";
const planRef = "${{ needs.plan.outputs.automation-ref }}";
const inputRef = "${{ inputs.automation-ref }}";
const resolvedRef = "${{ needs.resolve.outputs.automation-ref }}";
const resolvedCheckoutRef = /^\$\{\{\s*(?:needs\.(?:resolve|plan)\.outputs|inputs)\.automation-ref\s*\}\}$/u;

const localCallRefs = new Map([
	["./.github/workflows/release-qualification.yml", [planRef]],
	["./.github/workflows/pi-compatibility-check.yml", [inputRef]],
]);
const sharedCallRefs = new Map([
	["npm-release-plan.yml", []],
	["npm-release-bump.yml", []],
	["npm-release-coverage.yml", [planRef]],
	["npm-release-prepare.yml", [planRef]],
	["npm-release-qualified.yml", [planRef]],
	["resolve-hosts.yml", [inputRef]],
	["macos-run.yml", []],
	["macos-worker.yml", []],
]);
const checkoutRefs = new Map([
	["npm-release.yml", planRef],
	["release-qualification.yml", inputRef],
	["pi-compatibility-check.yml", resolvedRef],
]);

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * GitHub matches input names under `with` case-insensitively. Keep all matches
 * so another spelling cannot hide an automation override.
 * @param {unknown} owner
 * @param {"repository" | "ref" | "automation-ref"} name
 * @returns {unknown[]}
 */
export function withInputValues(owner, name) {
	if (!isRecord(owner) || !isRecord(owner["with"])) {
		return [];
	}
	return Object.entries(owner["with"])
		.filter(([key]) => key.toLowerCase() === name)
		.map(([, value]) => value);
}

/** @param {unknown} step */
export function sharedCheckoutRefs(step) {
	if (
		isRecord(step) &&
		"uses" in step &&
		withInputValues(step, "repository").some(
			(value) => typeof value === "string" && value.trim().toLowerCase() === sharedRepository,
		)
	) {
		return withInputValues(step, "ref");
	}
	return null;
}

/**
 * @param {unknown} uses
 * @param {string} file
 */
function expectedCallerRefs(uses, file) {
	if (typeof uses !== "string") {
		return;
	}
	if (file === "npm-release.yml" && uses === "./.github/workflows/pi-compatibility.yml") {
		return [planRef];
	}
	const local = localCallRefs.get(uses);
	const workflow = /^([^/]+\/[^/]+)\/\.github\/workflows\/([^/@]+)@/u.exec(uses);
	return workflow?.[1]?.toLowerCase() === sharedRepository && workflow[2] !== undefined
		? sharedCallRefs.get(workflow[2])
		: local;
}

/** @param {Record<string, unknown>} job @param {string} file */
export function automationRefProblems(job, file) {
	const problems = [];
	const callerRefs = expectedCallerRefs(job["uses"], file);
	if (callerRefs !== undefined) {
		const refs = withInputValues(job, "automation-ref");
		const ref = callerRefs[0];
		if (refs.length !== callerRefs.length || refs[0] !== ref) {
			problems.push(
				ref === undefined
					? ".with: shared automation caller must not set automation-ref"
					: `.with: shared automation caller requires automation-ref: ${ref}`,
			);
		}
	}
	const checkoutRef = checkoutRefs.get(file);
	const steps = job["steps"];
	if (Array.isArray(steps)) {
		for (const [index, step] of steps.entries()) {
			const refs = sharedCheckoutRefs(step);
			if (refs === null) {
				continue;
			}
			const ref = refs[0];
			if (
				refs.length !== 1 ||
				typeof ref !== "string" ||
				(checkoutRef === undefined ? !resolvedCheckoutRef.test(ref) : ref !== checkoutRef)
			) {
				problems.push(
					`.steps[${index}]: shared automation checkout requires a resolved automation-ref${checkoutRef === undefined ? "" : `: ${checkoutRef}`}`,
				);
			}
		}
	}
	return problems;
}
