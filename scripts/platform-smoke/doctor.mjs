/**
 * Platform smoke doctor — preflight checks before any Cursor token spend.
 *
 * Implements doctor checks from docs/platform-smoke.md:
 * env vars, Crabbox, providers, Docker, SSH, Node, tools,
 * artifacts, git status, forbidden files, Cursor auth, node-pty.
 */

import { execSync, execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, writeFileSync, unlinkSync, rmSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { ensureUbuntuContainerImage } from "./crabbox-runner.mjs";
import { renderAll } from "./render-ansi.mjs";

import { isRecord, isList, parseJson } from "./jsonl-text.mjs";
/** @import {CrabboxConfig} from "./crabbox-runner.mjs" */

/**
 * @param {string|null|undefined} value
 * @returns {value is string}
 */
function hasText(value) {
	return value !== undefined && value !== null && value.length > 0;
}
let failures = 0;

/** @param {string} label */
function ok(label) {
	console.log(`  \u2713 ${label}`);
}
/** @param {string} label */
function warn(label) {
	console.error(`  \u26a0 ${label}`);
}
/** @param {string} label */
function fail(label) {
	console.error(`  \u2717 ${label}`);
	failures++;
}
/**
 * @param {string} name
 * @param {string} [fallback=""]
 */
function env(name, fallback = "") {
	const value = process.env[name];
	return hasText(value) ? value : fallback;
}

/**
 * @param {string} actual
 * @param {string} minimum
 */
function versionAtLeast(actual, minimum) {
	const actualParts = actual.split(".").map((part) => Number.parseInt(part, 10));
	const minimumParts = minimum.split(".").map((part) => Number.parseInt(part, 10));
	for (let index = 0; index < Math.max(actualParts.length, minimumParts.length); index++) {
		const actualPart = Number.isFinite(actualParts[index]) ? (actualParts[index] ?? 0) : 0;
		const minimumPart = Number.isFinite(minimumParts[index]) ? (minimumParts[index] ?? 0) : 0;
		if (actualPart > minimumPart) {
			return true;
		}
		if (actualPart < minimumPart) {
			return false;
		}
	}
	return true;
}

/** @param {NodeJS.ProcessEnv} [extra] */
function safeChildEnv(extra = {}) {
	const childEnv = { ...process.env, ...extra };
	delete childEnv["CURSOR_API_KEY"];
	return childEnv;
}

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {import("node:child_process").ExecFileSyncOptions} [opts]
 */
function silent(cmd, args, opts = {}) {
	try {
		return execFileSync(cmd, args, { timeout: 15_000, stdio: "pipe", ...opts, env: safeChildEnv(opts.env) })
			.toString()
			.trim();
	} catch {
		return null;
	}
}

/**
 * @param {string} cmd
 * @param {import("node:child_process").ExecSyncOptions} [opts]
 */
function shell(cmd, opts = {}) {
	try {
		return execSync(cmd, { timeout: 15_000, stdio: "pipe", ...opts, env: safeChildEnv(opts.env) })
			.toString()
			.trim();
	} catch {
		return null;
	}
}

/** @param {string} command */
function commandPath(command) {
	return silent("sh", ["-c", 'command -v -- "$1"', "--", command]);
}

/** @param {string} artifactRoot */
async function runRenderProbe(artifactRoot) {
	const probeDir = resolve(artifactRoot, `.doctor-render-${process.pid}-${Date.now()}`);
	try {
		mkdirSync(probeDir, { recursive: true });
		const ansiPath = resolve(probeDir, "terminal.ansi");
		writeFileSync(ansiPath, "\u001b[32mplatform smoke render probe\u001b[0m\n");
		const rendered = await renderAll(ansiPath, probeDir, {
			label: "doctor-render-probe",
			model: "doctor",
			mode: "doctor",
			cwd: process.cwd(),
			sessionId: "doctor-render-probe",
			width: 80,
			height: 10,
			historyLines: 100,
		});
		const pngPath = resolve(probeDir, "terminal.full.png");
		const pngOk = rendered.pngOk && existsSync(pngPath) && statSync(pngPath).size > 100;
		if (!pngOk) {
			return {
				ok: false,
				message: `host-side xterm/Playwright render probe did not produce a PNG at ${pngPath}. Run: npx playwright install chromium`,
			};
		}
		return { ok: true, message: pngPath };
	} catch (error) {
		return {
			ok: false,
			message: `host-side xterm/Playwright render probe failed: ${error instanceof Error ? error.message : String(error)}. Run npm install, then: npx playwright install chromium`,
		};
	} finally {
		rmSync(probeDir, { recursive: true, force: true });
	}
}

/** @param {string} startPath */
function findGitRoot(startPath) {
	let dir = startPath;
	for (let i = 0; i < 8; i++) {
		if (existsSync(resolve(dir, ".git"))) {
			return dir;
		}
		const parent = dirname(dir);
		if (parent === dir) {
			return null;
		}
		dir = parent;
	}
	return null;
}

function checkEnvironment() {
	// ── Phase 1: environment variables ──
	console.log("\n── Environment variables ──");

	const optionalVars = [
		"PLATFORM_SMOKE_CRABBOX",
		"PLATFORM_SMOKE_MAC_HOST",
		"PLATFORM_SMOKE_MAC_USER",
		"PLATFORM_SMOKE_MAC_WORK_ROOT",
		"PLATFORM_SMOKE_UBUNTU_IMAGE",
	];
	if (env("CURSOR_API_KEY").length > 0) {
		ok("CURSOR_API_KEY = (present, redacted)");
	} else {
		fail("CURSOR_API_KEY missing");
	}
	for (const name of optionalVars) {
		const v = env(name);
		ok(`${name} = ${v.length > 0 ? v : "(default)"}`);
	}
}
/** @param {CrabboxConfig} config */
function checkCrabbox(config) {
	// ── Phase 2: Crabbox binary ──
	console.log("\n── Crabbox binary ──");
	const cbox = env("PLATFORM_SMOKE_CRABBOX", "crabbox");
	const cboxPath = env("PLATFORM_SMOKE_CRABBOX").length > 0 ? cbox : commandPath("crabbox");
	if (!hasText(cboxPath)) {
		fail(
			`crabbox not found on PATH; install with ${config.requiredCrabbox?.install ?? "Homebrew"} or set PLATFORM_SMOKE_CRABBOX`,
		);
	} else {
		if (env("PLATFORM_SMOKE_CRABBOX").length > 0) {
			try {
				accessSync(cboxPath, constants.X_OK);
				ok(`binary: ${cboxPath} (env override)`);
			} catch {
				fail(`${cboxPath} not executable`);
			}
		} else {
			ok(`binary: ${cboxPath} (PATH)`);
		}
		checkVersion(cbox, cboxPath, config);
	}

	return { cbox, cboxPath };
}
/**
 * @param {string} cbox
 * @param {string} cboxPath
 * @param {CrabboxConfig} config
 */
function checkVersion(cbox, cboxPath, config) {
	const ver = silent(cbox, ["--version"]);
	const actualVersion = ver?.split("\n")[0]?.trim();
	if (hasText(actualVersion)) {
		ok(`version: ${actualVersion}`);
	}
	const { version, minVersion, commit: requiredCommit } = config.requiredCrabbox ?? {};
	if (hasText(version)) {
		if (!hasText(actualVersion)) {
			fail(`could not verify Crabbox version for ${cbox}`);
		} else if (actualVersion !== version) {
			fail(`Crabbox version mismatch: expected ${version}, got ${actualVersion}`);
		} else {
			ok(`required version: ${actualVersion}`);
		}
	} else if (hasText(minVersion)) {
		if (!hasText(actualVersion)) {
			fail(`could not verify Crabbox version for ${cbox}`);
		} else if (!versionAtLeast(actualVersion, minVersion)) {
			fail(`Crabbox version ${actualVersion} is below required minimum ${minVersion}`);
		} else {
			ok(`minimum version: ${actualVersion} >= ${minVersion}`);
		}
	} else if (hasText(requiredCommit)) {
		const gitRoot = findGitRoot(dirname(cboxPath));
		const actualCommit = gitRoot !== null ? silent("git", ["-C", gitRoot, "rev-parse", "HEAD"]) : null;
		if (!hasText(actualCommit)) {
			fail(`could not verify Crabbox source commit for ${cboxPath}`);
		} else if (actualCommit !== requiredCommit) {
			fail(`Crabbox commit mismatch: expected ${requiredCommit}, got ${actualCommit}`);
		} else {
			ok(`commit: ${actualCommit}`);
		}
	}
}
/**
 * @param {CrabboxConfig} config
 * @param {string} cbox
 * @param {string|null} cboxPath
 */
function checkProviders(config, cbox, cboxPath) {
	// ── Phase 3: Crabbox providers ──
	console.log("\n── Crabbox providers ──");
	if (hasText(cboxPath)) {
		const providerList = silent(cbox, ["providers"]);
		if (hasText(providerList)) {
			for (const provider of ["ssh", "local-container"]) {
				if (providerList.split(/\r?\n/).includes(provider)) {
					ok(`provider listed: ${provider}`);
				} else {
					fail(`crabbox providers missing required provider: ${provider}`);
				}
			}
		} else {
			fail("crabbox providers failed");
		}
		/** @type {string|undefined} */
		let ubuntuImage;
		try {
			ubuntuImage = ensureUbuntuContainerImage(config);
			ok(`Ubuntu container image ready: ${ubuntuImage}`);
		} catch (error) {
			fail(`could not prepare Ubuntu container image: ${error instanceof Error ? error.message : String(error)}`);
		}
		if (hasText(ubuntuImage)) {
			checkContainer(cbox, ubuntuImage);
		}
		checkSshProvider(cbox);
	}
}
/**
 * @param {string} cbox
 * @param {string} ubuntuImage
 */
function checkContainer(cbox, ubuntuImage) {
	const lcDoc = silent(cbox, [
		"doctor",
		"--provider",
		"local-container",
		"--target",
		"linux",
		"--local-container-image",
		ubuntuImage,
		"--json",
	]);
	if (hasText(lcDoc)) {
		try {
			const d = parseJson(lcDoc);
			if (isRecord(d) && d["ok"] === true) {
				ok("local-container provider OK");
			} else {
				fail(`local-container: ${isRecord(d) && typeof d["error"] === "string" ? d["error"] : "not ok"}`);
			}
		} catch {
			fail("could not parse crabbox doctor --json for local-container");
		}
	} else {
		fail("crabbox doctor --provider local-container --json failed");
	}
}
/** @param {string} cbox */
function checkSshProvider(cbox) {
	const sshHost = env("PLATFORM_SMOKE_MAC_HOST", "localhost");
	const sshUser = env("PLATFORM_SMOKE_MAC_USER", env("USER"));
	const sshRoot = env("PLATFORM_SMOKE_MAC_WORK_ROOT", `/Users/${env("USER")}/crabbox/pi-cursor-sdk`);
	const sshDoc = silent(cbox, [
		"doctor",
		"--provider",
		"ssh",
		"--target",
		"macos",
		"--static-host",
		sshHost,
		"--static-user",
		sshUser,
		"--static-port",
		"22",
		"--static-work-root",
		sshRoot,
		"--doctor-probe-ssh",
		"--json",
	]);
	if (hasText(sshDoc)) {
		try {
			const d = parseJson(sshDoc);
			if (isRecord(d) && d["ok"] === true) {
				ok("ssh (static) provider OK");
			} else {
				const checks = isRecord(d) && isList(d["checks"]) ? d["checks"] : [];
				const check = checks.filter(isRecord).find((c) => c["status"] !== "ok")?.["check"];
				fail(`ssh doctor: ${typeof check === "string" ? check : "some checks not ok"}`);
			}
		} catch {
			fail("could not parse crabbox ssh doctor JSON");
		}
	} else {
		fail("crabbox doctor --provider ssh --target macos --json failed");
	}
}
function checkHost() {
	// ── Phase 4: Docker ──
	console.log("\n── Docker ──");
	const dockerVer = shell("docker info --format '{{.ServerVersion}}'");
	if (hasText(dockerVer)) {
		ok(`Docker ${dockerVer}`);
	} else {
		fail("Docker not running or not available");
	}

	// ── Phase 5: macOS SSH ──
	console.log("\n── macOS SSH ──");
	const host = env("PLATFORM_SMOKE_MAC_HOST", "localhost");
	const user = env("PLATFORM_SMOKE_MAC_USER", env("USER"));
	const sshOut = silent("ssh", [
		"-o",
		"BatchMode=yes",
		"-o",
		"ConnectTimeout=5",
		"-o",
		"StrictHostKeyChecking=no",
		`${user}@${host}`,
		"whoami && node --version && npm --version && git --version && rsync --version | head -1 && tar --version | head -1",
	]);
	if (hasText(sshOut)) {
		const lines = sshOut.trim().split("\n");
		ok(`SSH to ${host}: ${lines[0] ?? ""}`);
		if (hasText(lines[1])) {
			ok(`remote Node ${lines[1]}`);
		} else {
			fail("remote node probe missing output");
		}
		if (hasText(lines[2])) {
			ok(`remote npm ${lines[2]}`);
		} else {
			fail("remote npm probe missing output");
		}
		if (hasText(lines[3])) {
			ok(`remote ${lines[3]}`);
		} else {
			fail("remote git probe missing output");
		}
		if (hasText(lines[4])) {
			ok(`remote ${lines[4]}`);
		} else {
			fail("remote rsync probe missing output");
		}
		if (hasText(lines[5])) {
			ok(`remote ${lines[5]}`);
		} else {
			fail("remote tar probe missing output");
		}
	} else {
		fail(`SSH to ${host} failed`);
	}
}
/** @param {CrabboxConfig} config */
function checkNode(config) {
	// ── Phase 6: Node.js ──
	console.log("\n── Node.js ──");
	const nv = shell("node --version");
	if (hasText(nv)) {
		const major = Number.parseInt(nv.replace("v", ""), 10);
		const floor = config.nodeValidationMajor ?? 26;
		if (major >= floor) {
			ok(`Node ${nv} (>= ${floor})`);
		} else {
			fail(`Node ${nv} — need ${floor}+`);
		}
	} else {
		fail("node not found");
	}

	// ── Phase 7: Tools ──
	console.log("\n── Tools ──");
	/** @type {[string,string][]} */
	const commands = [
		["npm", "npm --version"],
		["git", "git --version"],
		["rsync", "rsync --version"],
		["tar", "tar --version"],
		["C compiler", "cc --version"],
	];
	for (const [name, command] of commands) {
		const out = shell(command);
		if (hasText(out)) {
			ok(`${name}: ${out.split("\n")[0] ?? ""}`);
		} else {
			fail(`${name} not found`);
		}
	}
}
/** @param {CrabboxConfig} config */
async function checkArtifacts(config) {
	// ── Phase 8: Artifact root ──
	console.log("\n── Artifact root ──");
	const artRoot = resolve(process.cwd(), config.artifactRoot ?? ".artifacts/platform-smoke");
	try {
		mkdirSync(artRoot, { recursive: true });
		const tf = resolve(artRoot, ".doctor-write-test");
		writeFileSync(tf, "doctor-test");
		unlinkSync(tf);
		ok(`writable: ${artRoot}`);
	} catch (e) {
		fail(`cannot write to ${artRoot}: ${e instanceof Error ? e.message : String(e)}`);
	}

	// ── Phase 9: Host-side visual render probe ──
	console.log("\n── Host-side visual render probe ──");
	const renderProbe = await runRenderProbe(artRoot);
	if (renderProbe.ok) {
		ok("xterm/Playwright Chromium render probe wrote a PNG");
	} else {
		fail(renderProbe.message);
	}
}
function checkGit() {
	// ── Phase 10: Git status ──
	console.log("\n── Git status ──");
	const branch = shell("git branch --show-current");
	if (hasText(branch)) {
		ok(`branch: ${branch}`);
	} else {
		warn("could not determine branch");
	}
	const st = shell("git status --short");
	if (hasText(st)) {
		const changed = st.trim().split("\n").length;
		warn(`${changed} uncommitted change(s)`);
	} else {
		ok("clean worktree");
	}

	// ── Phase 11: Forbidden files ──
	console.log("\n── Forbidden files ──");
	let anyForbidden = false;
	for (const pat of [".env", "*.tgz"]) {
		const found = silent("find", [".", "-maxdepth", "2", "-name", pat], { stdio: ["ignore", "pipe", "ignore"] });
		if (hasText(found)) {
			fail(`found: ${found.trim()}`);
			anyForbidden = true;
		}
	}
	if (!anyForbidden) {
		ok("no .env, .tgz");
	}

	// Check for tracked .env.*
	for (const f of [".env.production", ".env.local"]) {
		if (existsSync(resolve(process.cwd(), f))) {
			fail(`tracked forbidden: ${f}`);
		}
	}
	ok("no tracked .env.*");
}
function checkLiveDependencies() {
	// ── Phase 12: Cursor auth ──
	console.log("\n── Cursor auth ──");
	const key = env("CURSOR_API_KEY");
	if (key.length > 10) {
		ok(`CURSOR_API_KEY present (${key.length} chars, redacted)`);
	} else if (key.length > 0) {
		fail("CURSOR_API_KEY too short (likely invalid)");
	} else {
		fail("CURSOR_API_KEY missing — live Cursor suites will not run");
	}

	// ── Phase 13: node-pty self-test ──
	console.log("\n── node-pty self-test ──");
	const ptyPath = resolve(process.cwd(), "node_modules", "node-pty");
	if (existsSync(ptyPath)) {
		try {
			// node-pty can hang with mismatched Node ABI; use timeout
			const ptyResult = shell(
				"node -e \"try { require('node-pty'); console.log('node-pty ok') } catch(e) { console.error(e.message); process.exit(1) }\"",
				{ timeout: 15_000 },
			);
			if (hasText(ptyResult) && ptyResult.includes("node-pty ok")) {
				ok("node-pty loads successfully");
			} else {
				fail(
					`node-pty not functional: ${hasText(ptyResult) ? ptyResult.slice(0, 200) : "null"}. This blocks live PTY suites but not platform-build.`,
				);
			}
		} catch (e) {
			fail(
				`node-pty self-test error: ${e instanceof Error ? e.message : String(e)}. This blocks live PTY suites but not platform-build.`,
			);
		}
	} else {
		warn("node-pty not installed — live PTY suites will not run. Run: npm ci");
	}
}
/** @param {CrabboxConfig} config */
export async function runDoctor(config) {
	checkEnvironment();
	const { cbox, cboxPath } = checkCrabbox(config);
	checkProviders(config, cbox, cboxPath);
	checkHost();
	checkNode(config);
	await checkArtifacts(config);
	checkGit();
	checkLiveDependencies();
	// ── Phase 14: Summary ──
	console.log(`\n=== Results: ${failures} failure(s) ===`);
	if (failures > 0) {
		console.log("Fix failures above before running live Cursor suites.");
		console.log("Use `npm run smoke:platform:doctor` to re-validate.");
		process.exitCode = 1;
	} else {
		console.log("All checks passed. Ready for platform smoke.");
	}
}
