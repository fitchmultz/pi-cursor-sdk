import { randomUUID as nodeRandomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_COMMAND_TIMEOUT_MS = 120_000;
const GITHUB_CLI_PATTERN = /^[A-Za-z0-9_./-]+$/;
export const CLOUD_SMOKE_REPO_NAME_PREFIX = "pi-cursor-cloud-smoke-";
export const CLOUD_SMOKE_OWNERSHIP_TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OWNED_REPO_NAME_PATTERN =
	/^[^/]+\/pi-cursor-cloud-smoke-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/**
 * @typedef {{
 *   fullName: string,
 *   repoUrl: string,
 *   seedDir: string,
 *   ownershipToken: string,
 *   description: string,
 * }} CloudSmokeOwnedRepository
 */

/**
 * @typedef {{
 *   fullName: string,
 *   ownershipToken: string,
 *   description: string,
 *   repoUrl: string,
 *   seedDir?: string | undefined,
 * }} CloudSmokeOwnedRepositoryHandle
 */

/**
 * @typedef {(
 *   command: string,
 *   args: readonly string[],
 *   options: import("node:child_process").SpawnSyncOptionsWithStringEncoding,
 * ) => Pick<import("node:child_process").SpawnSyncReturns<string>, "status" | "stdout" | "stderr" | "error">} CloudSmokeSpawnSync
 */

/**
 * @typedef {(
 *   commandName: string,
 *   commandArgs: readonly string[],
 *   options?: {
 *     cwd?: string | undefined,
 *     env?: NodeJS.ProcessEnv | undefined,
 *     label?: string | undefined,
 *     maxBuffer?: number | undefined,
 *     timeoutMs?: number | undefined,
 *   },
 * ) => string} CloudSmokeCommandRunner
 */

/**
 * @typedef {{
 *   cwd?: string | undefined,
 *   githubCli?: string | undefined,
 *   env?: NodeJS.ProcessEnv | undefined,
 *   timeoutMs?: number | undefined,
 *   verificationAttempts?: number | undefined,
 *   verificationDelayMs?: number | undefined,
 *   sleep?: ((milliseconds: number) => unknown) | undefined,
 *   runCommand?: CloudSmokeCommandRunner | undefined,
 *   spawnSync?: CloudSmokeSpawnSync | undefined,
 * }} CloudSmokeGitHubOptions
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function errorDetails(error) {
	if (isRecord(error) && typeof error["details"] === "string") {
		return error["details"];
	}
	return "";
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function errorMessageAndDetails(error) {
	const parts = [error instanceof Error ? error.message : String(error), errorDetails(error)].filter(
		(part) => part.length > 0,
	);
	return parts.join("\n");
}

/**
 * @param {unknown} error
 * @param {string} fallbackMessage
 * @returns {Error}
 */
function toError(error, fallbackMessage) {
	return error instanceof Error ? error : new Error(fallbackMessage, { cause: error });
}

/**
 * @param {number} ms
 * @returns {void}
 */
function defaultSleep(ms) {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * @param {string} message
 * @param {string} [details]
 * @returns {never}
 */
function fail(message, details = "") {
	const error = Object.assign(new Error(message), { details });
	throw error;
}

/**
 * @param {{ githubCli?: string | undefined }} [options]
 * @returns {string}
 */
function githubCli(options = {}) {
	const command = (options.githubCli ?? process.env["CURSOR_CLOUD_SMOKE_GH_CLI"] ?? "gh").trim();
	if (!GITHUB_CLI_PATTERN.test(command)) {
		fail("Cursor cloud smoke GitHub CLI must be one executable path without spaces");
	}
	return command;
}

/**
 * @param {string} ownershipToken
 * @returns {string}
 */
export function cloudSmokeRepositoryDescription(ownershipToken) {
	const token = ownershipToken.toLowerCase();
	if (!CLOUD_SMOKE_OWNERSHIP_TOKEN_PATTERN.test(token)) {
		fail("cloud smoke ownership token must be a lowercase UUID");
	}
	return `pi-cursor-sdk throwaway cloud smoke; ownership=${token}; safe to delete`;
}

/**
 * @param {unknown} repo
 * @returns {CloudSmokeOwnedRepositoryHandle}
 */
export function assertOwnedThrowawayRepositoryHandle(repo) {
	if (!isRecord(repo)) {
		fail("throwaway repository handle must be an object");
	}
	const ownershipToken = typeof repo["ownershipToken"] === "string" ? repo["ownershipToken"].toLowerCase() : "";
	if (!CLOUD_SMOKE_OWNERSHIP_TOKEN_PATTERN.test(ownershipToken)) {
		fail("throwaway repository handle missing exact ownership token");
	}
	const fullName = typeof repo["fullName"] === "string" ? repo["fullName"].toLowerCase() : "";
	const match = OWNED_REPO_NAME_PATTERN.exec(fullName);
	if (!match || match[1] !== ownershipToken) {
		fail("throwaway repository handle fullName must match pi-cursor-cloud-smoke-<ownership-token>");
	}
	const expectedDescription = cloudSmokeRepositoryDescription(ownershipToken);
	if (repo["description"] !== expectedDescription) {
		fail("throwaway repository handle description must include exact ownership marker");
	}
	return {
		fullName,
		ownershipToken,
		description: expectedDescription,
		repoUrl: typeof repo["repoUrl"] === "string" ? repo["repoUrl"] : `https://github.com/${fullName}.git`,
		seedDir: typeof repo["seedDir"] === "string" ? repo["seedDir"] : undefined,
	};
}

/**
 * @param {string} commandName
 * @param {readonly string[]} commandArgs
 * @param {{
 *   cwd?: string | undefined,
 *   env?: NodeJS.ProcessEnv | undefined,
 *   label?: string | undefined,
 *   maxBuffer?: number | undefined,
 *   timeoutMs?: number | undefined,
 *   spawnSync?: CloudSmokeSpawnSync | undefined,
 * }} [options]
 * @returns {string}
 */
export function runTimedCommand(commandName, commandArgs, options = {}) {
	const run = options.spawnSync ?? spawnSync;
	const result = run(commandName, commandArgs, {
		...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
		env: options.env ?? process.env,
		encoding: "utf8",
		maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
		timeout: options.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
	});
	if (result.error || result.status !== 0) {
		const details = [result.error?.message, result.stderr, result.stdout]
			.filter((part) => typeof part === "string" && part.length > 0)
			.join("\n");
		fail(
			`${options.label ?? commandName} failed${result.status === null ? "" : ` with exit ${result.status}`}`,
			details,
		);
	}
	return (typeof result.stdout === "string" ? result.stdout : "").trim();
}

/**
 * @param {CloudSmokeGitHubOptions} options
 * @returns {CloudSmokeCommandRunner}
 */
function resolveCommandRunner(options) {
	return (
		options.runCommand ??
		((name, args, opts = {}) => runTimedCommand(name, args, { ...opts, spawnSync: options.spawnSync }))
	);
}

/**
 * @param {readonly string[]} commandArgs
 * @returns {string[]}
 */
export function authenticatedGitArgs(commandArgs) {
	return ["-c", "credential.helper=", "-c", `credential.helper=!${githubCli()} auth git-credential`, ...commandArgs];
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isTransientCommandFailure(error) {
	const text = `${error instanceof Error ? error.message : String(error)}\n${errorDetails(error)}`;
	return /HTTP\s*5\d\d|Service Unavailable|timed?\s*out|ECONNRESET|EAI_AGAIN/i.test(text);
}

/**
 * @param {CloudSmokeCommandRunner} command
 * @param {string} commandName
 * @param {readonly string[]} commandArgs
 * @param {{ cwd?: string | undefined, label?: string | undefined }} commandOptions
 * @param {CloudSmokeGitHubOptions} [options]
 * @returns {string}
 */
function runRetryableCommand(command, commandName, commandArgs, commandOptions, options = {}) {
	const sleep = options.sleep ?? defaultSleep;
	const attempts = options.verificationAttempts ?? 5;
	/** @type {unknown} */
	let lastError;
	for (let attempt = 1; attempt <= attempts; attempt += 1) {
		try {
			return command(commandName, commandArgs, commandOptions);
		} catch (error) {
			lastError = error;
			if (!isTransientCommandFailure(error) || attempt === attempts) {
				throw error;
			}
			sleep(options.verificationDelayMs ?? 500);
		}
	}
	throw toError(lastError, `${commandName} failed after ${attempts} attempts`);
}

/**
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function normalizeCloudSmokeGitHubRepo(value) {
	if (typeof value !== "string" || value.trim().length === 0) {
		return;
	}
	/** @type {URL} */
	let url;
	try {
		url = new URL(value.includes("://") ? value : `https://${value}`);
	} catch {
		return;
	}
	if (
		url.protocol !== "https:" ||
		url.hostname !== "github.com" ||
		url.port.length > 0 ||
		url.username.length > 0 ||
		url.password.length > 0 ||
		url.search.length > 0 ||
		url.hash.length > 0
	) {
		return;
	}
	const segments = url.pathname
		.replace(/\.git$/, "")
		.split("/")
		.filter((segment) => segment.length > 0);
	const [owner, repo] = segments;
	if (segments.length !== 2 || owner === undefined || repo === undefined) {
		return;
	}
	return `${owner}/${repo}`.toLowerCase();
}

/**
 * @param {string | null | undefined} stdout
 * @returns {string | undefined}
 */
function explicitHttpStatus(stdout) {
	const firstLine = (stdout ?? "").split(/\r?\n/, 1)[0]?.trim() ?? "";
	return /^HTTP\/\S+\s+(\d{3})(?:\s|$)/i.exec(firstLine)?.[1];
}

/**
 * @param {string} stdout
 * @param {string} fullName
 * @returns {{ exists: true, isPrivate: boolean, description: string }}
 */
function parseOwnershipProbeJson(stdout, fullName) {
	const bodyStart = stdout.indexOf("{");
	/** @type {unknown} */
	let parsed;
	try {
		parsed = JSON.parse(stdout.slice(bodyStart));
	} catch (error) {
		fail(
			`probe throwaway repository ownership returned invalid JSON for ${fullName}`,
			error instanceof Error ? error.message : String(error),
		);
	}
	if (!isRecord(parsed)) {
		fail(`probe throwaway repository ownership returned non-object JSON for ${fullName}`);
	}
	return {
		exists: true,
		isPrivate: parsed["private"] === true,
		description: typeof parsed["description"] === "string" ? parsed["description"] : "",
	};
}

/**
 * @param {string} fullName
 * @param {CloudSmokeGitHubOptions} [options]
 * @returns {{ exists: boolean, isPrivate: boolean, description: string }}
 */
function readRepositoryOwnership(fullName, options = {}) {
	const run = options.spawnSync ?? spawnSync;
	const probe = run(githubCli(options), ["api", "-i", `repos/${fullName}`], {
		...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
		env: options.env ?? process.env,
		encoding: "utf8",
		maxBuffer: 1024 * 1024,
		timeout: options.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
	});
	const output = [probe.error?.message, probe.stdout, probe.stderr]
		.filter((part) => typeof part === "string" && part.length > 0)
		.join("\n");
	if (probe.error) {
		fail(`probe throwaway repository ownership transport failed for ${fullName}`, output);
	}
	const stdout = typeof probe.stdout === "string" ? probe.stdout : "";
	const status = explicitHttpStatus(stdout);
	if (status === "404" && probe.status !== 0) {
		return { exists: false, isPrivate: false, description: "" };
	}
	if (probe.status !== 0 || status !== "200") {
		fail(`probe throwaway repository ownership did not return explicit HTTP 200/404 for ${fullName}`, output);
	}
	return parseOwnershipProbeJson(stdout, fullName);
}

/**
 * @param {string} fullName
 * @param {CloudSmokeGitHubOptions} [options]
 * @returns {{ exists: boolean, isPrivate: boolean, description: string }}
 */
function probeRepositoryOwnership(fullName, options = {}) {
	const sleep = options.sleep ?? defaultSleep;
	const attempts = options.verificationAttempts ?? 5;
	let lastResult = { exists: false, isPrivate: false, description: "" };
	/** @type {unknown} */
	let lastError;
	for (let attempt = 1; attempt <= attempts; attempt += 1) {
		try {
			lastResult = readRepositoryOwnership(fullName, options);
			lastError = undefined;
			if (lastResult.exists) {
				return lastResult;
			}
		} catch (error) {
			lastError = error;
		}
		if (attempt < attempts) {
			sleep(options.verificationDelayMs ?? 500);
		}
	}
	if (lastError !== undefined) {
		throw toError(lastError, `probe throwaway repository ownership failed for ${fullName}`);
	}
	return lastResult;
}

/**
 * @param {unknown} repo
 * @param {CloudSmokeGitHubOptions} [options]
 * @returns {CloudSmokeOwnedRepositoryHandle}
 */
function verifyOwnedRepository(repo, options = {}) {
	const owned = assertOwnedThrowawayRepositoryHandle(repo);
	const command = resolveCommandRunner(options);
	/** @type {unknown} */
	const view = JSON.parse(
		runRetryableCommand(
			command,
			githubCli(options),
			["repo", "view", owned.fullName, "--json", "isPrivate,description"],
			{
				cwd: options.cwd,
				label: "verify throwaway repository ownership marker",
			},
			options,
		),
	);
	if (!isRecord(view) || view["isPrivate"] !== true) {
		fail("throwaway repository is not private");
	}
	if (view["description"] !== owned.description) {
		fail("throwaway repository description does not match ownership marker");
	}
	return owned;
}

/**
 * @param {CloudSmokeCommandRunner} command
 * @param {string} gh
 * @param {CloudSmokeOwnedRepository} repo
 * @param {((repo: CloudSmokeOwnedRepository) => void) | undefined} onOwned
 * @param {CloudSmokeGitHubOptions} options
 * @returns {void}
 */
function createRepositoryWithRetry(command, gh, repo, onOwned, options) {
	const sleep = options.sleep ?? defaultSleep;
	const attempts = options.verificationAttempts ?? 5;
	/** @type {unknown} */
	let createError;
	for (let attempt = 1; attempt <= attempts; attempt += 1) {
		try {
			command(gh, ["repo", "create", repo.fullName, "--private", "--description", repo.description], {
				cwd: options.cwd,
				label: "create private throwaway repository",
			});
			createError = undefined;
			break;
		} catch (error) {
			createError = error;
			const probe = probeRepositoryOwnership(repo.fullName, options);
			if (probe.exists && probe.description === repo.description && probe.isPrivate) {
				// Creation was ambiguous but the exact ownership marker is present: expose cleanup only now.
				onOwned?.(repo);
				fail("throwaway repository create failed after ownership marker was observed", errorMessageAndDetails(error));
			}
			if (probe.exists) {
				const residual = Object.assign(
					new Error(`throwaway repository name exists without ownership marker; refusing cleanup: ${repo.fullName}`),
					{
						residualRepositoryName: repo.fullName,
						details: errorMessageAndDetails(error),
					},
				);
				throw residual;
			}
			if (!isTransientCommandFailure(error) || attempt === attempts) {
				throw error;
			}
			sleep(options.verificationDelayMs ?? 500);
		}
	}
	if (createError !== undefined) {
		throw toError(createError, `failed to create throwaway repository ${repo.fullName}`);
	}
}

/**
 * @param {CloudSmokeCommandRunner} command
 * @param {typeof import("node:fs").writeFileSync} writeFile
 * @param {string} gh
 * @param {CloudSmokeOwnedRepository} repo
 * @param {CloudSmokeGitHubOptions} options
 * @returns {void}
 */
function seedThrowawayRepository(command, writeFile, gh, repo, options) {
	const { fullName, seedDir } = repo;
	const cwd = options.cwd;
	command(gh, ["repo", "clone", fullName, seedDir], { cwd, label: "clone throwaway repository" });
	command("git", ["config", "user.name", "pi-cursor-sdk cloud smoke"], { cwd: seedDir });
	command("git", ["config", "user.email", "pi-cursor-sdk-cloud-smoke@invalid.example"], { cwd: seedDir });
	command("git", ["switch", "-c", "main"], { cwd: seedDir });
	writeFile(join(seedDir, "README.md"), "# pi-cursor-sdk cloud smoke\n");
	command("git", ["add", "README.md"], { cwd: seedDir });
	command("git", ["commit", "-m", "seed main"], { cwd: seedDir });
	command("git", authenticatedGitArgs(["push", "-u", "origin", "main"]), { cwd: seedDir });
	runRetryableCommand(
		command,
		gh,
		["repo", "edit", fullName, "--default-branch", "main"],
		{ cwd, label: "set throwaway default branch" },
		options,
	);
	for (const branch of ["starting-ref", "direct-push"]) {
		command("git", ["switch", "-c", branch, "main"], { cwd: seedDir });
		writeFile(join(seedDir, `${branch}.txt`), `${branch} seed\n`);
		command("git", ["add", `${branch}.txt`], { cwd: seedDir });
		command("git", ["commit", "-m", `seed ${branch}`], { cwd: seedDir });
		command("git", authenticatedGitArgs(["push", "-u", "origin", branch]), { cwd: seedDir });
	}
	if (command("git", ["status", "--porcelain"], { cwd: seedDir }).length > 0) {
		fail("throwaway seed repository is not clean");
	}
	const remoteRefs = command("git", authenticatedGitArgs(["ls-remote", "--heads", repo.repoUrl]), {
		cwd,
		label: "verify seeded throwaway branches",
	});
	for (const branch of ["main", "starting-ref", "direct-push"]) {
		if (!remoteRefs.includes(`refs/heads/${branch}`)) {
			fail(`throwaway repository is missing seeded ${branch} branch`);
		}
	}
}

/**
 * @param {string} artifactRoot
 * @param {(repo: CloudSmokeOwnedRepository) => void} [onOwned]
 * @param {CloudSmokeGitHubOptions & {
 *   randomUUID?: (() => string) | undefined,
 *   writeFileSync?: typeof import("node:fs").writeFileSync | undefined,
 * }} [options]
 * @returns {CloudSmokeOwnedRepository}
 */
export function createThrowawayRepository(artifactRoot, onOwned, options = {}) {
	const command = resolveCommandRunner(options);
	const writeFile = options.writeFileSync ?? writeFileSync;
	const randomUUID = options.randomUUID ?? nodeRandomUUID;
	const ownershipToken = randomUUID().toLowerCase();
	if (!CLOUD_SMOKE_OWNERSHIP_TOKEN_PATTERN.test(ownershipToken)) {
		fail("cloud smoke ownership token must be a lowercase UUID");
	}
	const cwd = options.cwd;
	const gh = githubCli(options);

	command(gh, ["auth", "status"], { cwd, label: "gh auth status" });
	const owner = command(gh, ["api", "user", "--jq", ".login"], { cwd, label: "read gh user" });
	if (owner.length === 0) {
		fail("gh auth did not return a GitHub login");
	}
	const name = `${CLOUD_SMOKE_REPO_NAME_PREFIX}${ownershipToken}`;
	const fullName = `${owner}/${name}`.toLowerCase();
	const description = cloudSmokeRepositoryDescription(ownershipToken);
	const seedDir = join(artifactRoot, "repo-seed");
	const repo = {
		fullName,
		repoUrl: `https://github.com/${fullName}.git`,
		seedDir,
		ownershipToken,
		description,
	};

	createRepositoryWithRetry(command, gh, repo, onOwned, options);

	// A successful create establishes ownership; expose cleanup before later verification/seeding can fail.
	onOwned?.(repo);
	verifyOwnedRepository(repo, options);
	seedThrowawayRepository(command, writeFile, gh, repo, options);
	return repo;
}

/**
 * @param {CloudSmokeCommandRunner} command
 * @param {string} gh
 * @param {CloudSmokeOwnedRepositoryHandle} owned
 * @param {CloudSmokeGitHubOptions} options
 * @returns {{ deleted: true, httpStatus: 404 } | undefined}
 */
function deleteRepositoryWithRetry(command, gh, owned, options) {
	const sleep = options.sleep ?? defaultSleep;
	const attempts = options.verificationAttempts ?? 5;
	/** @type {unknown} */
	let deleteError;
	for (let attempt = 1; attempt <= attempts; attempt += 1) {
		try {
			command(gh, ["repo", "delete", owned.fullName, "--yes"], {
				cwd: options.cwd,
				label: "delete throwaway repository",
			});
			deleteError = undefined;
			break;
		} catch (error) {
			deleteError = error;
			const probe = probeRepositoryOwnership(owned.fullName, options);
			if (!probe.exists) {
				return { deleted: true, httpStatus: 404 };
			}
			if (!probe.isPrivate || probe.description !== owned.description) {
				fail(
					"throwaway repository ownership changed after delete failed; refusing another delete",
					errorDetails(error),
				);
			}
			if (attempt < attempts) {
				sleep(options.verificationDelayMs ?? 500);
			}
		}
	}
	if (deleteError !== undefined) {
		throw toError(deleteError, `failed to delete throwaway repository ${owned.fullName}`);
	}
	return;
}

/**
 * @param {CloudSmokeSpawnSync} run
 * @param {string} gh
 * @param {CloudSmokeOwnedRepositoryHandle} owned
 * @param {CloudSmokeGitHubOptions} options
 * @returns {{ deleted: true, httpStatus: 404 }}
 */
function verifyRepositoryDeleted404(run, gh, owned, options) {
	const sleep = options.sleep ?? defaultSleep;
	const attempts = options.verificationAttempts ?? 5;
	let output = "";
	for (let attempt = 1; attempt <= attempts; attempt += 1) {
		const probe = run(gh, ["api", "-i", `repos/${owned.fullName}`], {
			...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
			env: options.env ?? process.env,
			encoding: "utf8",
			maxBuffer: 1024 * 1024,
			timeout: options.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
		});
		output = [probe.error?.message, probe.stdout, probe.stderr]
			.filter((part) => typeof part === "string" && part.length > 0)
			.join("\n");
		if (!probe.error && probe.status !== 0 && explicitHttpStatus(probe.stdout) === "404") {
			return { deleted: true, httpStatus: 404 };
		}
		if (attempt < attempts) {
			sleep(options.verificationDelayMs ?? 500);
		}
	}
	fail("throwaway repository deletion was not independently verified as HTTP 404", output);
}

/**
 * @param {CloudSmokeOwnedRepository | CloudSmokeOwnedRepositoryHandle | {
 *   fullName: string,
 *   ownershipToken: string,
 *   description: string,
 *   repoUrl?: string | undefined,
 *   seedDir?: string | undefined,
 * }} repo
 * @param {CloudSmokeGitHubOptions} [options]
 * @returns {{ deleted: true, httpStatus: 404 }}
 */
export function deleteThrowawayRepository(repo, options = {}) {
	const owned = assertOwnedThrowawayRepositoryHandle(repo);
	const command = resolveCommandRunner(options);
	const run = options.spawnSync ?? spawnSync;
	const gh = githubCli(options);

	// Re-check remote ownership marker before any destructive delete.
	verifyOwnedRepository(owned, options);
	const alreadyAbsent = deleteRepositoryWithRetry(command, gh, owned, options);
	if (alreadyAbsent) {
		return alreadyAbsent;
	}
	return verifyRepositoryDeleted404(run, gh, owned, options);
}

/**
 * @param {URL} url
 * @param {string} fullName
 * @returns {boolean}
 */
function isPrUrlInRepository(url, fullName) {
	return (
		url.protocol === "https:" &&
		url.username.length === 0 &&
		url.password.length === 0 &&
		url.search.length === 0 &&
		url.hash.length === 0 &&
		url.hostname === "github.com" &&
		url.pathname.startsWith(`/${fullName}/pull/`)
	);
}

/**
 * @param {{ fullName: string }} repo
 * @param {string} prUrl
 * @param {{
 *   cwd?: string | undefined,
 *   githubCli?: string | undefined,
 *   runCommand?: CloudSmokeCommandRunner | undefined,
 *   spawnSync?: CloudSmokeSpawnSync | undefined,
 * }} [options]
 * @returns {Record<string, unknown> & { url: string, state: string }}
 */
export function validatePrUrl(repo, prUrl, options = {}) {
	const fullName = repo.fullName.toLowerCase();
	if (!fullName.includes("/")) {
		fail("throwaway repository fullName is required to validate PR URLs");
	}
	const command = resolveCommandRunner(options);
	/** @type {URL} */
	let url;
	try {
		url = new URL(prUrl);
	} catch {
		fail("cloud report returned an invalid PR URL", prUrl);
	}
	if (!isPrUrlInRepository(url, fullName)) {
		fail("cloud report returned a PR URL outside the throwaway repository", prUrl);
	}
	/** @type {unknown} */
	const result = JSON.parse(
		command(githubCli(options), ["pr", "view", prUrl, "--json", "url,state"], {
			cwd: options.cwd,
			label: "validate reported PR URL",
		}),
	);
	if (!isRecord(result) || result["url"] !== prUrl || typeof result["state"] !== "string") {
		fail("gh could not validate reported PR URL", prUrl);
	}
	return { ...result, url: result["url"], state: result["state"] };
}
