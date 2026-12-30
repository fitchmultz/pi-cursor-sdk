import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect } from "vitest";
import { attachJsonlLineReader } from "../../node_modules/@earendil-works/pi-coding-agent/dist/modes/rpc/jsonl.js";
import { requireRecord } from "./cursor-sdk-installed-modules.js";
import { required } from "./required.js";

// Only the packed probe is shared. Each CLI run has its own project, HOME and agent directory.

const packageRoot = process.cwd();
const piPackageRoot = resolve("node_modules/@earendil-works/pi-coding-agent");
const piPackage = requireRecord(JSON.parse(readFileSync(join(piPackageRoot, "package.json"), "utf8")));
const piBin = requireRecord(piPackage["bin"]);
if (typeof piBin["pi"] !== "string") {
	throw new Error("Installed Pi package.json is missing bin.pi");
}
export const piCli = join(piPackageRoot, piBin["pi"]);
const trustManagerUrl = pathToFileURL(join(piPackageRoot, "dist/core/trust-manager.js")).href;
const rpcFramingText = "RPC framing: x\u2028y\u2029z \uD83D\uDC08";
const OS_ENV_KEYS = new Set(["PATH", "TMPDIR", "TMP", "TEMP"]);

// Packed-fixture creation and recursive teardown share this filesystem I/O budget.
export const PROJECT_TRUST_FIXTURE_SETUP_TIMEOUT_MS = 180_000;

export type PiMode = "print" | "json" | "rpc";
type MarkerEvent = {
	event: string;
	mode?: string;
	hasUI?: boolean;
	trusted?: boolean;
	runtime?: string;
	runtimeSource?: string;
	acknowledged?: boolean;
	acknowledgementSource?: string;
};

/** Offline Pi child environment: OS essentials only, with a fresh HOME and agent directory. */
export function isolatedPiEnv(homeDir: string, agentDir: string): NodeJS.ProcessEnv {
	return {
		...Object.fromEntries(Object.entries(process.env).filter(([name]) => OS_ENV_KEYS.has(name.toUpperCase()))),
		HOME: homeDir,
		XDG_CONFIG_HOME: join(homeDir, ".config"),
		XDG_CACHE_HOME: join(homeDir, ".cache"),
		PI_CODING_AGENT_DIR: agentDir,
		PI_OFFLINE: "1",
		PI_SKIP_VERSION_CHECK: "1",
	};
}

function isMarkerEvent(value: unknown): value is MarkerEvent {
	return value !== null && typeof value === "object" && "event" in value && typeof value.event === "string";
}

function runNativeProbe(source: string, env: NodeJS.ProcessEnv): unknown {
	const result = spawnSync(process.execPath, ["--input-type=module", "-e", source], {
		cwd: packageRoot,
		env,
		encoding: "utf8",
		timeout: 10_000,
	});
	expect(result.error).toBeUndefined();
	expect(result.status, result.stderr).toBe(0);
	return JSON.parse(result.stdout);
}

export function inspectNativeTrust(
	cwd: string,
	homeDir: string,
	agentDir: string,
): { requiresTrust: boolean; decision: boolean | null } {
	const snapshot = requireRecord(
		runNativeProbe(
			`
const { hasTrustRequiringProjectResources, ProjectTrustStore } = await import(${JSON.stringify(trustManagerUrl)});
console.log(JSON.stringify({
	requiresTrust: hasTrustRequiringProjectResources(${JSON.stringify(cwd)}),
	decision: new ProjectTrustStore(process.env.PI_CODING_AGENT_DIR).get(${JSON.stringify(cwd)}),
}));
`,
			isolatedPiEnv(homeDir, agentDir),
		),
	);
	if (
		typeof snapshot["requiresTrust"] !== "boolean" ||
		(snapshot["decision"] !== null && typeof snapshot["decision"] !== "boolean")
	) {
		throw new Error("Native trust probe returned invalid snapshot");
	}
	return { requiresTrust: snapshot["requiresTrust"], decision: snapshot["decision"] };
}

function createTrustIsolatedFixtureRoot(): string {
	// Pi scans .agents/skills through every cwd ancestor, except the current HOME's
	// user skills. A redirected TMPDIR under the real home is therefore NOT isolated
	// when the child has a synthetic HOME. Verify with the native child contract,
	// falling back to Node's OS-default temp root without TMPDIR/TMP/TEMP overrides.
	const systemTempEnv = Object.fromEntries(
		Object.entries(process.env).filter(
			([name]) => OS_ENV_KEYS.has(name.toUpperCase()) && !["TMPDIR", "TMP", "TEMP"].includes(name.toUpperCase()),
		),
	);
	const systemTemp = runNativeProbe(
		'import { tmpdir } from "node:os"; console.log(JSON.stringify(tmpdir()));',
		systemTempEnv,
	);
	if (typeof systemTemp !== "string") {
		throw new Error("Native temp probe did not return a string");
	}
	for (const base of new Set([tmpdir(), systemTemp])) {
		const root = mkdtempSync(join(base, "pi-cursor-project-trust-package-"));
		let accepted = false;
		try {
			const snapshot = inspectNativeTrust(root, join(root, "home"), join(root, "agent"));
			accepted = !snapshot.requiresTrust && snapshot.decision === null;
			if (accepted) {
				return root;
			}
		} finally {
			if (!accepted) {
				rmSync(root, { recursive: true, force: true });
			}
		}
	}
	throw new Error("Trust fixture requires a writable temp root without ancestor .agents/skills resources.");
}

function preparePackedProbeExtension(fixtureRoot: string): { packedPackageRoot: string; probeExtensionPath: string } {
	const packDir = join(fixtureRoot, "pack");
	const extractDir = join(fixtureRoot, "extract");
	mkdirSync(packDir);
	mkdirSync(extractDir);
	const npmCli = process.env["npm_execpath"];
	// The probe loads packaged src through Pi's TypeScript loader, not dist.
	const packArgs = ["pack", "--ignore-scripts", "--silent", "--pack-destination", packDir];
	const pack =
		npmCli !== undefined && npmCli !== ""
			? spawnSync(process.execPath, [npmCli, ...packArgs], {
					cwd: packageRoot,
					encoding: "utf8",
					timeout: 60_000,
				})
			: spawnSync("npm", packArgs, {
					cwd: packageRoot,
					encoding: "utf8",
					timeout: 60_000,
				});
	expect(pack.error).toBeUndefined();
	expect(pack.status, pack.stderr).toBe(0);
	const tarballName = pack.stdout
		.trim()
		.split(/\r?\n/)
		.findLast((line) => line.length > 0);
	expect(tarballName).toBeTruthy();
	const requiredTarballName = required(tarballName, "Expected npm pack tarball name");
	const extract = spawnSync("tar", ["-xzf", `pack/${requiredTarballName}`, "-C", "extract"], {
		cwd: fixtureRoot,
		encoding: "utf8",
		timeout: 60_000,
	});
	expect(extract.error).toBeUndefined();
	expect(extract.status, extract.stderr).toBe(0);
	const packedPackageRoot = join(extractDir, "package");
	// Make source-only loading explicit: a stale build cannot satisfy this probe.
	rmSync(join(packedPackageRoot, "dist"), { recursive: true, force: true });
	// The tarball intentionally leaves @cursor/sdk unbundled; supply its installed
	// runtime dependency even though this trust probe never sends a Cursor turn.
	const cursorScope = join(packedPackageRoot, "node_modules", "@cursor");
	mkdirSync(cursorScope, { recursive: true });
	symlinkSync(join(packageRoot, "node_modules", "@cursor", "sdk"), join(cursorScope, "sdk"));
	expect(existsSync(join(packedPackageRoot, "src", "index.ts"))).toBe(true);
	const probeExtensionPath = join(packedPackageRoot, "src", "project-trust-contract-probe.ts");
	writeFileSync(
		probeExtensionPath,
		`
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext, ProjectTrustEvent } from "@earendil-works/pi-coding-agent";
import cursorExtension from "./index.js";
import { resolveCursorProviderTurnConfig } from "./cursor-provider-turn-prepare.js";
const mark = (event: unknown) => {
	const markerPath = process.env.PI_CURSOR_CONTRACT_MARKER;
	if (markerPath === undefined || markerPath.length === 0) {
		throw new Error("PI_CURSOR_CONTRACT_MARKER is required");
	}
	appendFileSync(markerPath, JSON.stringify(event) + "\\n");
};
export default async function (pi: ExtensionAPI) {
	pi.on("project_trust", (event: ProjectTrustEvent) => {
		mark({ event: "project_trust", cwd: event.cwd });
		return { trusted: "undecided" };
	});
	pi.on("session_start", (_event: unknown, ctx: ExtensionContext) => {
		if (process.env.PI_CURSOR_CONTRACT_ADD_TRUST_RESOURCE_AT_SESSION_START === "1") {
			mkdirSync(join(ctx.cwd, ".pi"), { recursive: true });
			writeFileSync(join(ctx.cwd, ".pi", "settings.json"), "{}\\n");
		}
		mark({ event: "session_start", mode: ctx.mode, hasUI: ctx.hasUI, trusted: ctx.isProjectTrusted?.() === true });
		if (ctx.mode === "rpc") ctx.ui.notify(${JSON.stringify(rpcFramingText)}, "info");
		ctx.ui.confirm = async (title: string) => {
			mark({ event: "ui_confirm", title });
			return false;
		};
	});
	await cursorExtension(pi);
	pi.on("before_agent_start", () => {
		const config = resolveCursorProviderTurnConfig(process.cwd());
		mark({
			event: "provider_config",
			runtime: config.runtime.value,
			runtimeSource: config.runtime.source,
			acknowledged: config.cloud.acknowledged.value,
			acknowledgementSource: config.cloud.acknowledged.source,
		});
	});
}
`,
	);
	const packageJsonPath = join(packedPackageRoot, "package.json");
	const packageJson = requireRecord(JSON.parse(readFileSync(packageJsonPath, "utf8")));
	const existingPi = packageJson["pi"] === undefined ? {} : requireRecord(packageJson["pi"]);
	packageJson["pi"] = { ...existingPi, extensions: ["./src/project-trust-contract-probe.ts"] };
	writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`);
	return { packedPackageRoot, probeExtensionPath };
}

export function createTrustIsolatedRunRoot(fixtureRoot: string): {
	runRoot: string;
	projectDir: string;
	agentDir: string;
	homeDir: string;
	markerPath: string;
} {
	const runRoot = mkdtempSync(join(fixtureRoot, "run-"));
	const projectDir = join(runRoot, "project");
	const agentDir = join(runRoot, "agent");
	const homeDir = join(runRoot, "home");
	mkdirSync(homeDir);
	const markerPath = join(runRoot, "events.jsonl");
	mkdirSync(join(projectDir, ".pi"), { recursive: true });
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(
		join(projectDir, ".pi", "cursor-sdk.json"),
		JSON.stringify({ runtime: "cloud", cloud: { acknowledged: true } }),
	);
	return { runRoot, projectDir, agentDir, homeDir, markerPath };
}

export function createTrustIsolatedPackedFixture(): {
	fixtureRoot: string;
	packedPackageRoot: string;
	probeExtensionPath: string;
} {
	const fixtureRoot = createTrustIsolatedFixtureRoot();
	try {
		const { packedPackageRoot, probeExtensionPath } = preparePackedProbeExtension(fixtureRoot);
		return { fixtureRoot, packedPackageRoot, probeExtensionPath };
	} catch (error) {
		rmSync(fixtureRoot, { recursive: true, force: true });
		throw error;
	}
}

interface ProjectTrustRunContext {
	runRoot: string;
	projectDir: string;
	agentDir: string;
	homeDir: string;
	markerPath: string;
	probeExtensionPath: string;
}

export function makeRunPi(
	readContext: () => ProjectTrustRunContext,
): (
	mode: PiMode,
	trusted?: boolean,
	addTrustResourceAtSessionStart?: boolean,
	projectLocalPackage?: boolean,
) => Promise<{ output: string; events: MarkerEvent[] }> {
	return async function runPi(
		mode: PiMode,
		trusted?: boolean,
		addTrustResourceAtSessionStart = false,
		projectLocalPackage = false,
	): Promise<{ output: string; events: MarkerEvent[] }> {
		const { homeDir, agentDir, markerPath, projectDir, probeExtensionPath } = readContext();
		const env = isolatedPiEnv(homeDir, agentDir);
		Object.assign(env, {
			PI_CURSOR_CONTRACT_MARKER: markerPath,
			...(addTrustResourceAtSessionStart ? { PI_CURSOR_CONTRACT_ADD_TRUST_RESOURCE_AT_SESSION_START: "1" } : {}),
			PI_CURSOR_NATIVE_TOOL_DISPLAY: "0",
			PI_CURSOR_PI_TOOL_BRIDGE: "0",
			PI_CURSOR_SETTING_SOURCES: "none",
		});
		const args = [
			piCli,
			...(trusted === undefined ? [] : [trusted ? "--approve" : "--no-approve"]),
			...(projectLocalPackage ? [] : ["-e", probeExtensionPath]),
			"--model",
			"cursor/composer-2-5",
			"--cursor-no-fast",
			"--no-tools",
			"--no-session",
			"--no-skills",
			"--no-prompt-templates",
			"--no-context-files",
			...(projectLocalPackage ? [] : ["--no-extensions"]),
			"--offline",
		];
		let input: string | undefined;
		if (mode === "rpc") {
			args.push("--mode", "rpc");
			input = `${JSON.stringify({ id: "contract-prompt", type: "prompt", message: "contract probe" })}\n`;
		} else {
			if (mode === "json") {
				args.push("--mode", "json");
			}
			args.push("-p", "contract probe");
		}
		const options = {
			cwd: projectDir,
			encoding: "utf8" as const,
			env,
			timeout: 60_000,
			maxBuffer: 2 * 1024 * 1024,
		};
		let settled = false;
		const result =
			mode === "rpc"
				? await new Promise<{
						error: Error | undefined;
						signal: NodeJS.Signals | null;
						status: number | null;
						stdout: string;
						stderr: string;
					}>((resolveResult) => {
						let protocolError: Error | undefined;
						const child = execFile(
							process.execPath,
							args,
							{ ...options, killSignal: "SIGKILL" },
							(error, stdout, stderr) => {
								stopReading();
								let status: number | null = 0;
								if (error) {
									status = typeof error.code === "number" ? error.code : null;
								}
								resolveResult({
									error: protocolError ?? error ?? undefined,
									signal: error?.signal ?? null,
									status,
									stdout,
									stderr,
								});
							},
						);
						const stdout = required(child.stdout, "Expected RPC child stdout pipe");
						const stdin = required(child.stdin, "Expected RPC child stdin pipe");
						const stopReading = attachJsonlLineReader(stdout, (line) => {
							try {
								const parsed: unknown = JSON.parse(line);
								if (
									parsed !== null &&
									typeof parsed === "object" &&
									"type" in parsed &&
									parsed.type === "agent_settled"
								) {
									settled = true;
									stdin.end();
								}
							} catch (error) {
								protocolError = error instanceof Error ? error : new Error(String(error));
								child.kill("SIGKILL");
							}
						});
						stdin.on("error", (error) => {
							protocolError = error;
							child.kill("SIGKILL");
						});
						// EOF disposes active RPC work: subscribe first and keep stdin open until settlement.
						stdin.write(input);
					})
				: spawnSync(process.execPath, args, { ...options, input });
		expect(result.error).toBeUndefined();
		expect(result.signal).toBeNull();
		expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(mode === "print" ? 1 : 0);
		if (mode === "rpc") {
			expect(settled).toBe(true);
			expect(result.stdout).toContain(JSON.stringify(rpcFramingText));
		}
		const events = readFileSync(markerPath, "utf8")
			.trim()
			.split("\n")
			.filter(Boolean)
			.map((line) => {
				const parsed: unknown = JSON.parse(line);
				if (!isMarkerEvent(parsed)) {
					throw new Error(`Invalid marker event: ${line}`);
				}
				return parsed;
			});
		return { output: `${result.stdout}\n${result.stderr}`, events };
	};
}
