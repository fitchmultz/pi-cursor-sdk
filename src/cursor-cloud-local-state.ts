import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { devNull } from "node:os";
import { dirname, join, resolve } from "node:path";

export type CursorCloudLocalStateUnknownReason =
	| { code: "bare_repo" }
	| { code: "repository_detection_failed" }
	| { code: "status_failed" }
	| { code: "index_failed" }
	| { code: "hidden_index_state" }
	| { code: "history_probe_failed" }
	| { code: "history_overrides" }
	| { code: "head_unavailable" }
	| { code: "unverified_target" }
	| { code: "target_probe_failed" }
	| { code: "comparison_failed" };

export type CursorCloudLocalStateUnknownReasons = [
	CursorCloudLocalStateUnknownReason,
	...CursorCloudLocalStateUnknownReason[],
];

export type CursorCloudLocalState =
	| { insideGitRepo: false }
	| { insideGitRepo: true; dirty: boolean; comparison: "contains_head" | "unpushed" }
	| {
			insideGitRepo: true | "unknown";
			dirty: boolean | "unknown";
			comparison: "unknown";
			reasons: CursorCloudLocalStateUnknownReasons;
	  };

export type CursorCloudStartingRef =
	| { kind: "absent" }
	| { kind: "branch" | "commit"; value: string }
	| { kind: "unsupported" };

export type CursorCloudGitRunner = (cwd: string, args: string[], signal?: AbortSignal) => Promise<string | undefined>;

type ComparisonRefResult = { kind: "found"; ref: string } | { kind: "unverified" } | { kind: "failed" };

type RemoteResult = { kind: "found"; remote: string } | { kind: "unverified" } | { kind: "failed" };

function isValidCursorCloudBranchName(branch: string): boolean {
	if (branch === "" || branch === "HEAD") {
		return false;
	}
	if (
		branch.startsWith("-") ||
		branch.endsWith(".") ||
		branch.endsWith("/") ||
		branch.includes("..") ||
		branch.includes("@{")
	) {
		return false;
	}
	if (/[\x00-\x20\x7f~^:?*[\\]/.test(branch)) {
		return false;
	}
	const components = branch.split("/");
	return components.every(
		(component) => component.length > 0 && !component.startsWith(".") && !component.endsWith(".lock"),
	);
}

export function normalizeCursorCloudStartingRef(value: string | undefined): CursorCloudStartingRef {
	const ref = value?.trim();
	if (ref === undefined || ref === "") {
		return { kind: "absent" };
	}
	if (ref.startsWith("refs/heads/")) {
		const branch = ref.slice("refs/heads/".length);
		return isValidCursorCloudBranchName(branch) ? { kind: "branch", value: branch } : { kind: "unsupported" };
	}
	if (ref.startsWith("refs/")) {
		return { kind: "unsupported" };
	}
	if (/^[0-9a-fA-F]{40}$/.test(ref)) {
		return { kind: "commit", value: ref };
	}
	return isValidCursorCloudBranchName(ref) ? { kind: "branch", value: ref } : { kind: "unsupported" };
}

function buildCursorCloudGitEnvironment(source: NodeJS.ProcessEnv, isolateConfig: boolean): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const [name, value] of Object.entries(source)) {
		if (name.toUpperCase().startsWith("GIT_")) {
			continue;
		}
		env[name] = value;
	}
	if (isolateConfig) {
		env["GIT_CONFIG_GLOBAL"] = devNull;
		env["GIT_CONFIG_SYSTEM"] = devNull;
		env["GIT_CONFIG_NOSYSTEM"] = "1";
	}
	env["GIT_NO_REPLACE_OBJECTS"] = "1";
	return env;
}

export function sanitizeCursorCloudGitEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	return buildCursorCloudGitEnvironment(source, true);
}

async function runGitWithEnvironment(
	cwd: string,
	args: string[],
	env: NodeJS.ProcessEnv,
	signal?: AbortSignal,
): Promise<string | undefined> {
	signal?.throwIfAborted();
	const result = await new Promise<string | undefined>((complete) => {
		const windows = process.platform === "win32";
		const child = spawn("git", args, {
			cwd,
			env,
			detached: !windows,
			windowsHide: true,
			stdio: ["ignore", "pipe", "ignore"],
		});
		const chunks: Buffer[] = [];
		let bytes = 0;
		let settled = false;
		const finish = (output?: string) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timeout);
			signal?.removeEventListener("abort", stop);
			complete(output);
		};
		const killChild = () => {
			try {
				child.kill("SIGKILL");
			} catch {
				/* already exited */
			}
		};
		const stop = () => {
			if (settled) {
				return;
			}
			if (child.pid !== undefined) {
				if (windows) {
					const taskkill = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "taskkill.exe");
					execFile(taskkill, ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, (error) => {
						if (error) {
							killChild();
						}
					});
				} else {
					try {
						process.kill(-child.pid, "SIGKILL");
					} catch {
						killChild();
					}
				}
			}
			child.stdout.destroy();
			finish();
		};
		const timeout = setTimeout(stop, 30_000);
		child.once("error", () => finish());
		child.once("close", (code) => {
			if (settled || code !== 0) {
				finish();
				return;
			}
			const stdout = Buffer.concat(chunks, bytes).toString("utf8");
			finish(stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout);
		});
		child.stdout.on("data", (chunk: Buffer) => {
			bytes += chunk.length;
			if (bytes > 64 * 1024 * 1024) {
				stop();
			} else {
				chunks.push(chunk);
			}
		});
		signal?.addEventListener("abort", stop, { once: true });
	});
	signal?.throwIfAborted();
	return result;
}

export function runCursorCloudGit(cwd: string, args: string[], signal?: AbortSignal): Promise<string | undefined> {
	return runGitWithEnvironment(cwd, args, sanitizeCursorCloudGitEnvironment(), signal);
}

function runCursorCloudGitWithUserConfig(
	cwd: string,
	args: string[],
	signal?: AbortSignal,
): Promise<string | undefined> {
	return runGitWithEnvironment(cwd, args, buildCursorCloudGitEnvironment(process.env, false), signal);
}

function hasPlausibleGitMetadata(cwd: string): boolean {
	let current = cwd;
	while (true) {
		if (existsSync(join(current, ".git"))) {
			return true;
		}
		if (["HEAD", "config", "objects", "refs"].every((name) => existsSync(join(current, name)))) {
			return true;
		}
		const parent = dirname(current);
		if (parent === current) {
			return false;
		}
		current = parent;
	}
}

const HTTPS_REPOSITORY_PROTOCOLS = new Set(["https:"]);
const LOCAL_REPOSITORY_PROTOCOLS = new Set(["https:", "ssh:"]);

function parseRepositoryTransportUrl(value: string, protocols: ReadonlySet<string>): URL | undefined {
	if (value !== value.trim() || /[\s\\\x00-\x1f\x7f]/.test(value)) {
		return undefined;
	}
	const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(value);
	if (scheme?.[1] === undefined) {
		return undefined;
	}
	const protocol = `${scheme[1].toLowerCase()}:`;
	if (!protocols.has(protocol)) {
		return undefined;
	}
	const authorityAndPath = value.slice(scheme[0].length);
	const pathSeparator = authorityAndPath.indexOf("/");
	if (pathSeparator <= 0) {
		return undefined;
	}
	const authority = authorityAndPath.slice(0, pathSeparator);
	const rawPath = authorityAndPath.slice(pathSeparator);
	if (protocol === "https:" && authority.includes("@")) {
		return undefined;
	}
	if (protocol === "ssh:" && authority.includes("@")) {
		const userinfo = authority.slice(0, authority.lastIndexOf("@"));
		if (userinfo === "" || userinfo.includes(":")) {
			return undefined;
		}
	}
	return isValidRepositoryPath(rawPath) ? parseRepositoryUrl(value) : undefined;
}

function isValidRepositoryPath(rawPath: string): boolean {
	if (rawPath.replace(/\/+$/, "") === "") {
		return false;
	}
	for (const part of rawPath.split("/")) {
		let decoded: string;
		try {
			decoded = decodeURIComponent(part);
		} catch {
			return false;
		}
		if (decoded === "." || decoded === ".." || /[/\\\s\x00-\x1f\x7f]/.test(decoded)) {
			return false;
		}
	}

	return true;
}

function parseRepositoryUrl(value: string): URL | undefined {
	try {
		const url = new URL(value);
		return url.search !== "" || url.hash !== "" || url.password !== "" || url.hostname === "" || url.pathname === "/"
			? undefined
			: url;
	} catch {
		return undefined;
	}
}

export function parseCursorCloudRepositoryUrl(value: string | undefined): string | undefined {
	if (value === undefined || value !== value.trim()) {
		return undefined;
	}
	const url = parseRepositoryTransportUrl(value, HTTPS_REPOSITORY_PROTOCOLS);
	return url?.username === "" ? value : undefined;
}

function normalizeRepositoryIdentity(value: string): string | undefined {
	if (value !== value.trim() || /[\s\\\x00-\x1f\x7f]/.test(value)) {
		return undefined;
	}
	const url = parseRepositoryTransportUrl(value, LOCAL_REPOSITORY_PROTOCOLS);
	let transport: string;
	let host: string;
	let pathname: string;
	if (url) {
		transport = url.protocol;
		host = url.host.toLowerCase();
		pathname = url.pathname;
	} else {
		if (value.includes("://") || /^[A-Za-z]:/.test(value)) {
			return undefined;
		}
		const match = /^(?:[^@/:]+@)?([^@/:]+):([^?#]+)$/.exec(value);
		if (match?.[1] === undefined || match[2] === undefined) {
			return undefined;
		}
		transport = "scp:";
		host = match[1].toLowerCase();
		pathname = `/${match[2]}`;
	}
	pathname = pathname.replace(/\/+$/, "");
	return host === "github.com"
		? `${host}${pathname.replace(/\.git$/, "").toLowerCase()}`
		: `${transport}//${host}${pathname}`;
}

async function verifiedGitOutput(
	cwd: string,
	args: string[],
	runGit: CursorCloudGitRunner,
	verifyGit: CursorCloudGitRunner,
): Promise<string | undefined> {
	const output = await runGit(cwd, args);
	if (output === undefined || verifyGit === runGit) {
		return output;
	}
	return (await verifyGit(cwd, args)) === output ? output : undefined;
}

interface GitConfigRecord {
	key: string;
	value: string;
	raw: string;
}

function parseNullGitConfigRecords(output: string): GitConfigRecord[] | undefined {
	const records = output.split("\0");
	if (records.pop() !== "" || records.some((record) => record === "")) {
		return undefined;
	}
	const parsed: GitConfigRecord[] = [];
	for (const raw of records) {
		const separator = raw.indexOf("\n");
		if (separator <= 0) {
			return undefined;
		}
		parsed.push({ key: raw.slice(0, separator), value: raw.slice(separator + 1), raw });
	}
	return parsed;
}

interface ConfiguredRemoteUrls {
	fetch: string[];
	push: string[];
}

async function readConfiguredRemoteUrls(
	cwd: string,
	remote: string,
	runGit: CursorCloudGitRunner,
	verifyGit: CursorCloudGitRunner,
): Promise<ConfiguredRemoteUrls | null | undefined> {
	const escapedRemote = remote.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const output = await verifiedGitOutput(
		cwd,
		["config", "--null", "--get-regexp", `^remote\\.${escapedRemote}\\.(url|pushurl)$`],
		runGit,
		verifyGit,
	);
	if (output === undefined) {
		return undefined;
	}
	const records = parseNullGitConfigRecords(output);
	if (!records || records.length === 0) {
		return undefined;
	}
	const fetch = records.filter(({ key }) => key.toLowerCase().endsWith(".url")).map(({ value }) => value);
	const push = records.filter(({ key }) => key.toLowerCase().endsWith(".pushurl")).map(({ value }) => value);
	return fetch.length > 0 && [...fetch, ...push].every((url) => normalizeRepositoryIdentity(url) !== undefined)
		? { fetch, push }
		: null;
}

interface UrlRewriteRule {
	kind: "fetch" | "push";
	prefix: string;
	raw: string;
}

async function readUrlRewriteRules(cwd: string, runGit: CursorCloudGitRunner): Promise<UrlRewriteRule[] | undefined> {
	const output = await runGit(cwd, ["config", "--null", "--list"]);
	if (output === undefined) {
		return undefined;
	}
	const records = parseNullGitConfigRecords(output);
	if (!records) {
		return undefined;
	}
	const rules: UrlRewriteRule[] = [];
	for (const { key, value, raw } of records) {
		const normalizedKey = key.toLowerCase();
		if (!normalizedKey.startsWith("url.")) {
			continue;
		}
		if (normalizedKey.endsWith(".insteadof")) {
			rules.push({ kind: "fetch", prefix: value, raw });
		} else if (normalizedKey.endsWith(".pushinsteadof")) {
			rules.push({ kind: "push", prefix: value, raw });
		}
	}
	return rules;
}

function selectedUrlRewriteRules(rules: UrlRewriteRule[], kind: UrlRewriteRule["kind"], url: string): string[] {
	const matches = rules.filter((rule) => rule.kind === kind && url.startsWith(rule.prefix));
	const longest = matches.reduce((length, rule) => Math.max(length, rule.prefix.length), 0);
	return matches
		.filter((rule) => rule.prefix.length === longest)
		.map(({ raw }) => raw)
		.sort();
}

function urlRewriteSignature(rules: UrlRewriteRule[], urls: ConfiguredRemoteUrls): string {
	const selected: string[] = [];
	for (const url of urls.fetch) {
		selected.push("fetch", ...selectedUrlRewriteRules(rules, "fetch", url));
	}
	if (urls.push.length > 0) {
		for (const url of urls.push) {
			selected.push("push", ...selectedUrlRewriteRules(rules, "fetch", url));
		}
	} else {
		for (const url of urls.fetch) {
			const pushRules = selectedUrlRewriteRules(rules, "push", url);
			selected.push("push", ...(pushRules.length > 0 ? pushRules : selectedUrlRewriteRules(rules, "fetch", url)));
		}
	}
	return selected.join("\0");
}

async function urlRewriteConfigAgrees(
	cwd: string,
	urls: ConfiguredRemoteUrls,
	runGit: CursorCloudGitRunner,
	verifyGit: CursorCloudGitRunner,
): Promise<boolean> {
	if (verifyGit === runGit) {
		return true;
	}
	const primary = await readUrlRewriteRules(cwd, runGit);
	const ordinary = await readUrlRewriteRules(cwd, verifyGit);
	return (
		primary !== undefined &&
		ordinary !== undefined &&
		urlRewriteSignature(primary, urls) === urlRewriteSignature(ordinary, urls)
	);
}

async function listRemotes(
	cwd: string,
	runGit: CursorCloudGitRunner,
	verifyGit: CursorCloudGitRunner,
): Promise<string[] | undefined> {
	const output = await verifiedGitOutput(cwd, ["remote"], runGit, verifyGit);
	return output === undefined ? undefined : output.split("\n").filter(Boolean);
}

async function resolveRemoteRepository(
	cwd: string,
	remote: string,
	runGit: CursorCloudGitRunner,
	verifyGit: CursorCloudGitRunner,
): Promise<string | null | undefined> {
	const configuredUrls = await readConfiguredRemoteUrls(cwd, remote, runGit, verifyGit);
	if (configuredUrls === undefined) {
		return undefined;
	}
	if (configuredUrls === null) {
		return null;
	}
	if (!(await urlRewriteConfigAgrees(cwd, configuredUrls, runGit, verifyGit))) {
		return undefined;
	}
	const fetchUrls = await verifiedGitOutput(cwd, ["remote", "get-url", "--all", remote], runGit, verifyGit);
	const pushUrls = await verifiedGitOutput(cwd, ["remote", "get-url", "--push", "--all", remote], runGit, verifyGit);
	if (fetchUrls === undefined || pushUrls === undefined) {
		return undefined;
	}
	const records = `${fetchUrls}\n${pushUrls}`.split("\n");
	if (records.some((record) => record === "")) {
		return null;
	}
	const urls = records.map(normalizeRepositoryIdentity);
	const repository = urls[0];
	return repository !== undefined && urls.every((url) => url === repository) ? repository : null;
}

async function findMatchingRemote(
	cwd: string,
	repo: string,
	runGit: CursorCloudGitRunner,
	verifyGit: CursorCloudGitRunner,
): Promise<RemoteResult> {
	const target = normalizeRepositoryIdentity(repo);
	if (target === undefined) {
		return { kind: "unverified" };
	}
	const remotes = await listRemotes(cwd, runGit, verifyGit);
	if (!remotes) {
		return { kind: "failed" };
	}
	const matches: string[] = [];
	for (const remote of remotes) {
		const repository = await resolveRemoteRepository(cwd, remote, runGit, verifyGit);
		if (repository === undefined) {
			return { kind: "failed" };
		}
		if (repository === target) {
			matches.push(remote);
		}
	}
	return matches.length === 1 && matches[0] !== undefined
		? { kind: "found", remote: matches[0] }
		: { kind: "unverified" };
}

function matchRefPattern(pattern: string, ref: string): string | undefined {
	const wildcard = pattern.indexOf("*");
	if (wildcard === -1) {
		return pattern === ref ? "" : undefined;
	}
	if (pattern.indexOf("*", wildcard + 1) !== -1) {
		return undefined;
	}
	const prefix = pattern.slice(0, wildcard);
	const suffix = pattern.slice(wildcard + 1);
	if (ref.length < prefix.length + suffix.length || !ref.startsWith(prefix) || !ref.endsWith(suffix)) {
		return undefined;
	}
	return ref.slice(prefix.length, ref.length - suffix.length);
}

function wildcardCount(pattern: string): number {
	return pattern.split("*").length - 1;
}

function isValidFetchRefspecShape(refspec: string): boolean {
	if (refspec.startsWith("^")) {
		const source = refspec.slice(1);
		return source.startsWith("refs/") && !source.includes(":") && wildcardCount(source) <= 1;
	}
	const positive = refspec.startsWith("+") ? refspec.slice(1) : refspec;
	if (positive.startsWith("^")) {
		return false;
	}
	return isValidPositiveRefspec(positive);
}

function isValidPositiveRefspec(positive: string): boolean {
	const separator = positive.indexOf(":");
	const source = separator === -1 ? positive : positive.slice(0, separator);
	const destination = separator === -1 ? undefined : positive.slice(separator + 1);
	if (
		source === "" ||
		(separator !== -1 && positive.indexOf(":", separator + 1) !== -1) ||
		(!source.startsWith("refs/") && !/^[0-9a-fA-F]{40}$/.test(source)) ||
		(destination !== undefined && destination !== "" && !destination.startsWith("refs/"))
	) {
		return false;
	}
	const sourceWildcards = wildcardCount(source);
	const destinationWildcards = wildcardCount(destination ?? "");
	return sourceWildcards <= 1 && sourceWildcards === destinationWildcards;
}

async function parseFetchRefspecs(
	cwd: string,
	runGit: CursorCloudGitRunner,
	verifyGit: CursorCloudGitRunner,
): Promise<Map<string, string[]> | undefined> {
	const output = await verifiedGitOutput(cwd, ["config", "--get-regexp", "^remote\\..*\\.fetch$"], runGit, verifyGit);
	if (output === undefined) {
		return undefined;
	}
	const remotes = new Map<string, string[]>();
	for (const line of output.split("\n")) {
		const match = /^remote\.(.+)\.fetch\s+(.+)$/.exec(line);
		if (match?.[1] === undefined || match[2] === undefined || !isValidFetchRefspecShape(match[2])) {
			return undefined;
		}
		remotes.set(match[1], [...(remotes.get(match[1]) ?? []), match[2]]);
	}
	return remotes;
}

function sourceForDestination(refspec: string, destination: string): string | undefined {
	const positive = refspec.startsWith("+") ? refspec.slice(1) : refspec;
	if (positive.startsWith("^")) {
		return undefined;
	}
	const separator = positive.indexOf(":");
	if (separator === -1) {
		return undefined;
	}
	const sourcePattern = positive.slice(0, separator);
	const matched = matchRefPattern(positive.slice(separator + 1), destination);
	if (matched === undefined) {
		return undefined;
	}
	if (sourcePattern.includes("*")) {
		return sourcePattern.replace("*", matched);
	}
	return matched === "" ? sourcePattern : undefined;
}

async function remoteTracksBranch(
	cwd: string,
	remote: string,
	branch: string,
	runGit: CursorCloudGitRunner,
	verifyGit: CursorCloudGitRunner,
): Promise<boolean> {
	const allRefspecs = await parseFetchRefspecs(cwd, runGit, verifyGit);
	if (!allRefspecs) {
		return false;
	}
	const source = `refs/heads/${branch}`;
	const destination = `refs/remotes/${remote}/${branch}`;
	const selectedRefspecs = allRefspecs.get(remote) ?? [];
	if (
		selectedRefspecs.some(
			(refspec) => refspec.startsWith("^") && matchRefPattern(refspec.slice(1), source) !== undefined,
		)
	) {
		return false;
	}
	const writers = new Set<string>();
	for (const [writerRemote, refspecs] of allRefspecs) {
		for (const refspec of refspecs) {
			const writerSource = sourceForDestination(refspec, destination);
			if (writerSource !== undefined && writerSource !== "") {
				writers.add(`${writerRemote}\0${writerSource}`);
			}
		}
	}
	return writers.size === 1 && writers.has(`${remote}\0${source}`);
}

async function resolveRemoteTrackingRef(
	cwd: string,
	remote: string,
	branch: string,
	runGit: CursorCloudGitRunner,
	verifyGit: CursorCloudGitRunner,
): Promise<ComparisonRefResult> {
	if (!(await remoteTracksBranch(cwd, remote, branch, runGit, verifyGit))) {
		return { kind: "unverified" };
	}
	const ref = `refs/remotes/${remote}/${branch}`;
	return (await runGit(cwd, ["for-each-ref", "--format=%(objecttype)%09%(symref)", ref])) === "commit\t"
		? { kind: "found", ref }
		: { kind: "unverified" };
}

async function hasHistoryOverrides(cwd: string, runGit: CursorCloudGitRunner): Promise<boolean | undefined> {
	const replacements = await runGit(cwd, ["for-each-ref", "--format=%(refname)", "refs/replace"]);
	const graftsPath = await runGit(cwd, ["rev-parse", "--git-path", "info/grafts"]);
	if (replacements === undefined || graftsPath === undefined) {
		return undefined;
	}
	return replacements.length > 0 || existsSync(resolve(cwd, graftsPath));
}

async function resolveComparisonRef(
	cwd: string,
	target: { repo?: string | undefined; branch?: string | undefined },
	runGit: CursorCloudGitRunner,
	verifyGit: CursorCloudGitRunner,
): Promise<ComparisonRefResult> {
	if (target.repo === undefined || target.repo === "") {
		const upstream = await verifiedGitOutput(
			cwd,
			["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
			runGit,
			verifyGit,
		);
		if (upstream === undefined || upstream === "") {
			return { kind: "unverified" };
		}
		const remotes = await listRemotes(cwd, runGit, verifyGit);
		if (!remotes) {
			return { kind: "failed" };
		}
		const matches = remotes.filter((remote) => upstream.startsWith(`${remote}/`));
		const [remote] = matches;
		if (matches.length !== 1 || remote === undefined) {
			return { kind: "unverified" };
		}
		const repository = await resolveRemoteRepository(cwd, remote, runGit, verifyGit);
		if (repository === undefined) {
			return { kind: "failed" };
		}
		if (repository === null) {
			return { kind: "unverified" };
		}
		return await resolveRemoteTrackingRef(cwd, remote, upstream.slice(remote.length + 1), runGit, verifyGit);
	}
	const ref = normalizeCursorCloudStartingRef(target.branch);
	if (ref.kind !== "branch") {
		return { kind: "unverified" };
	}
	const remote = await findMatchingRemote(cwd, target.repo, runGit, verifyGit);
	return remote.kind === "found"
		? await resolveRemoteTrackingRef(cwd, remote.remote, ref.value, runGit, verifyGit)
		: remote;
}

async function inspectIndexAndHistory(
	cwd: string,
	runGit: CursorCloudGitRunner,
): Promise<CursorCloudLocalStateUnknownReason[]> {
	const indexFlags = await runGit(cwd, ["ls-files", "-v", "--", ":/"]);
	const reasons: CursorCloudLocalStateUnknownReason[] = [];

	if (indexFlags === undefined) {
		reasons.push({ code: "index_failed" });
	} else if (indexFlags.split("\n").some((line) => /^[a-zS] /.test(line))) {
		reasons.push({ code: "hidden_index_state" });
	}
	const historyOverrides = await hasHistoryOverrides(cwd, runGit);
	if (historyOverrides === undefined) {
		reasons.push({ code: "history_probe_failed" });
	} else if (historyOverrides) {
		reasons.push({ code: "history_overrides" });
	}

	return reasons;
}

async function inspectHead(
	cwd: string,
	target: Parameters<typeof resolveComparisonRef>[1],
	runGit: CursorCloudGitRunner,
	verifyGit: CursorCloudGitRunner,
	reasons: CursorCloudLocalStateUnknownReason[],
): Promise<number> {
	const hasHead = (await runGit(cwd, ["rev-parse", "--verify", "HEAD"])) !== undefined;
	if (!hasHead) {
		reasons.push({ code: "head_unavailable" });
	}
	const comparisonRef = await resolveComparisonRef(cwd, target, runGit, verifyGit);
	if (comparisonRef.kind === "failed") {
		reasons.push({ code: "target_probe_failed" });
	} else if (comparisonRef.kind === "unverified") {
		reasons.push({ code: "unverified_target" });
	}
	const ahead =
		hasHead && comparisonRef.kind === "found"
			? await runGit(cwd, ["rev-list", "--count", `${comparisonRef.ref}..HEAD`])
			: undefined;
	const aheadCount = ahead !== undefined && /^\d+$/.test(ahead) ? Number(ahead) : Number.NaN;
	if (hasHead && comparisonRef.kind === "found" && !Number.isFinite(aheadCount)) {
		reasons.push({ code: "comparison_failed" });
	}

	return aheadCount;
}

export async function inspectCursorCloudLocalState(
	cwd: string,
	target: { repo?: string | undefined; branch?: string | undefined; signal?: AbortSignal | undefined } = {},
	runner: CursorCloudGitRunner = runCursorCloudGit,
): Promise<CursorCloudLocalState> {
	const signal = target.signal;
	const withSignal =
		(probe: CursorCloudGitRunner): CursorCloudGitRunner =>
		async (directory, args) => {
			signal?.throwIfAborted();
			const output = await probe(directory, args, signal);
			signal?.throwIfAborted();
			return output;
		};
	const runGit = withSignal(runner);
	const verifyGit = runner === runCursorCloudGit ? withSignal(runCursorCloudGitWithUserConfig) : runGit;
	const insideWorkTree = await runGit(cwd, ["rev-parse", "--is-inside-work-tree"]);
	if (insideWorkTree !== "true") {
		const bareRepository = await runGit(cwd, ["rev-parse", "--is-bare-repository"]);
		if (bareRepository === "true") {
			return { insideGitRepo: true, dirty: "unknown", comparison: "unknown", reasons: [{ code: "bare_repo" }] };
		}
		const gitAlive = (await runGit(cwd, ["--version"])) !== undefined;
		if (gitAlive && !hasPlausibleGitMetadata(cwd)) {
			return { insideGitRepo: false };
		}
		return {
			insideGitRepo: "unknown",
			dirty: "unknown",
			comparison: "unknown",
			reasons: [{ code: "repository_detection_failed" }],
		};
	}
	const status = await runGit(cwd, [
		"-c",
		"core.fileMode=true",
		"-c",
		"core.fsmonitor=false",
		"--no-optional-locks",
		"status",
		"--porcelain=v1",
		"--untracked-files=normal",
		"--ignore-submodules=none",
	]);
	const reasons = await inspectIndexAndHistory(cwd, runGit);
	const aheadCount = await inspectHead(cwd, target, runGit, verifyGit, reasons);
	if (status === undefined) {
		return {
			insideGitRepo: true,
			dirty: "unknown",
			comparison: "unknown",
			reasons: [{ code: "status_failed" }, ...reasons],
		};
	}
	const dirty = status.length > 0;
	const [firstReason, ...remainingReasons] = reasons;
	if (firstReason) {
		return {
			insideGitRepo: true,
			dirty,
			comparison: "unknown",
			reasons: [firstReason, ...remainingReasons],
		};
	}
	return { insideGitRepo: true, dirty, comparison: aheadCount > 0 ? "unpushed" : "contains_head" };
}
