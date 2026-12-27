import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { ACCEPTED_CATALOG_STATUSES } from "./cursor-catalog-status.mjs";
import { latestPublishedRelease } from "./release-review-github.mjs";
import { hash, run } from "./release-review-io.mjs";
import { packPublishedPackage } from "./release-review-package.mjs";

const shaPattern = /^[a-f0-9]{40}$/;

function git(root, ...args) {
	return run("git", args, { cwd: root });
}

export function requireCleanCheckout(root) {
	git(root, "diff", "--quiet", "--no-ext-diff", "--no-textconv");
	git(root, "diff", "--cached", "--quiet", "--no-ext-diff", "--no-textconv");
}

function commit(root, ref) {
	const sha = git(root, "rev-parse", "--verify", `${ref}^{commit}`);
	assert.match(sha, shaPattern, `Not a commit: ${ref}`);
	return sha;
}

export function repositoryRoot() {
	return git(process.cwd(), "rev-parse", "--show-toplevel");
}

export function catalogIdentity(root) {
	return {
		source: commit(root, "HEAD"),
		catalogSha256: hash(join(root, "src/cursor-fallback-models.generated.ts")),
		generatorSha256: hash(join(root, "scripts/refresh-cursor-model-snapshots.mjs")),
		runId: process.env.GITHUB_RUN_ID,
		runAttempt: process.env.GITHUB_RUN_ATTEMPT,
	};
}

export async function captureReleaseScope(root, options, directory) {
	requireCleanCheckout(root);
	const source = commit(root, "HEAD");
	assert.equal(source, options.source, "Checkout differs from the planned release source");
	assert.match(options.releaseSource ?? "", shaPattern, "Missing original release source");
	run("git", ["merge-base", "--is-ancestor", options.releaseSource, source], { cwd: root });
	const artifact = resolve(options.artifact);
	const candidateManifest = join(artifact, "release.json");
	const candidate = JSON.parse(readFileSync(candidateManifest, "utf8"));
	const repository = process.env.GITHUB_REPOSITORY;
	assert.equal(candidate.repository, repository, "Candidate repository differs from this run");
	assert.equal(candidate.source, source, "Candidate source differs from the checkout");
	assert.equal(
		candidate.releaseSource ?? candidate.source,
		options.releaseSource,
		"Candidate covers a different original merge",
	);
	assert.equal(basename(candidate.filename), candidate.filename, "Candidate filename is not local to its artifact");
	const tarball = join(artifact, candidate.filename);
	assert.equal(hash(tarball), candidate.sha256, "Candidate tarball SHA-256 differs");
	assert.equal(
		`sha512-${hash(tarball, "sha512", "base64")}`,
		candidate.integrity,
		"Candidate tarball integrity differs",
	);
	const manifest = JSON.parse(git(root, "show", `${source}:package.json`));
	assert.equal(candidate.name, manifest.name);
	assert.equal(candidate.version, manifest.version);
	const notes = join(artifact, "release-notes.md");
	assert.equal(readFileSync(notes, "utf8"), `${candidate.notes}\n`, "Candidate release notes differ from its receipt");
	const catalogReceipt = resolve(options.catalogReceipt);
	const catalogOutput = `${catalogReceipt}.log`;
	const catalog = JSON.parse(readFileSync(catalogReceipt, "utf8"));
	assert.ok(ACCEPTED_CATALOG_STATUSES.has(catalog?.status), "Catalog check did not pass or report drift");
	assert.deepEqual(
		catalog,
		{ ...catalogIdentity(root), status: catalog.status, outputSha256: hash(catalogOutput) },
		"Catalog check did not cover this source, run, and output",
	);
	assert.match(process.env.GITHUB_RUN_ID ?? "", /^\d+$/, "Missing GitHub run ID");
	assert.match(process.env.GITHUB_RUN_ATTEMPT ?? "", /^\d+$/, "Missing GitHub run attempt");

	const release = await latestPublishedRelease(repository, process.env.GH_TOKEN);
	assert.ok(!release.draft && !release.prerelease, "The previous GitHub release is not published and stable");
	const base = commit(root, `refs/tags/${release.tag_name}`);
	const previousManifest = JSON.parse(git(root, "show", `${base}:package.json`));
	assert.equal(previousManifest.name, candidate.name);
	assert.equal(release.tag_name, `v${previousManifest.version}`, "Published tag and manifest version differ");
	const previous = packPublishedPackage(root, previousManifest, directory);
	const patch = join(directory, "source.diff");
	run("git", ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--binary", base, source, "--"], {
		cwd: root,
		output: patch,
	});
	return {
		base,
		baselineTag: release.tag_name,
		head: source,
		releaseSource: options.releaseSource,
		tarball,
		candidateSha256: candidate.sha256,
		candidateManifest,
		candidateManifestSha256: hash(candidateManifest),
		previousTarball: previous.tarball,
		previousTarballSha256: hash(previous.tarball),
		patch,
		diffSha256: hash(patch),
		catalogReceiptSha256: hash(catalogReceipt),
		runId: catalog.runId,
		runAttempt: catalog.runAttempt,
	};
}
