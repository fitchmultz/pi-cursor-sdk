import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
	installCursorSdkOutputFilter,
	withCursorSdkOutputNoticeHandler,
	suppressCursorSdkOutput,
} from "../src/cursor-sdk-output-filter.js";
import { installCursorSdkOutputFilter as installScriptFilter } from "../scripts/lib/cursor-sdk-output-filter.mjs";
import { prepareInstalledBootstrapEmitters } from "./helpers/cursor-sdk-bootstrap.js";
import { writeRawTestEvidence } from "./helpers/raw-test-evidence.mjs";
import { collectOutput } from "./helpers/process-output.js";

// Bun's native console bypasses process writes. Keep its arguments separate
// from captured stream bytes so formatting and ordering are observable.
function installBypassConsole() {
	const { stdout, stderr, restore: restoreOutput } = collectOutput();
	const { log, info, warn, error } = console;
	const native = {
		log: vi.fn<(...args: unknown[]) => void>(),
		info: vi.fn<(...args: unknown[]) => void>(),
		warn: vi.fn<(...args: unknown[]) => void>(),
		error: vi.fn<(...args: unknown[]) => void>(),
	};
	Object.assign(console, native);
	vi.stubGlobal("process", Object.create(process, { versions: { value: { ...process.versions, bun: "test" } } }));
	const restore = installCursorSdkOutputFilter();
	function cleanup() {
		try {
			restore();
		} finally {
			Object.assign(console, { log, info, warn, error });
			vi.unstubAllGlobals();
			restoreOutput();
		}
	}
	return { stdout, stderr, native, restore, cleanup };
}

function isIterable(value: unknown): value is Iterable<unknown> {
	return (
		typeof value === "object" &&
		value !== null &&
		Symbol.iterator in value &&
		typeof Reflect.get(value, Symbol.iterator) === "function"
	);
}

function asIterable(value: unknown): Iterable<unknown> {
	if (!isIterable(value)) {
		throw new Error("Expected iterable result from sdk.plugins");
	}
	return value;
}

// Dependency execution owns signature drift/confinement; sink replay owns byte
// framing/restoration, not the timing of real Agent/backend emissions.
describe("Cursor SDK presentation boundary", () => {
	let installedBootstrapEmitters: Awaited<ReturnType<typeof prepareInstalledBootstrapEmitters>>;
	beforeAll(async () => {
		installedBootstrapEmitters = await prepareInstalledBootstrapEmitters();
	}, 30_000);

	it.each([false, true])("frames installed printer/guard/completion/hook bytes with colors=%s", async (colors) => {
		const output = collectOutput();
		const root = mkdtempSync(join(tmpdir(), "cursor-output-contract-"));
		const home = join(root, "home");
		mkdirSync(join(home, ".cursor/plugins/local"), { recursive: true });
		mkdirSync(join(root, "outside-é"));
		symlinkSync(join(root, "outside-é"), join(home, ".cursor/plugins/local/outside"));
		let restore: (() => void) | undefined;
		const previousTerm = process.env["TERM"];
		process.env["TERM"] = "dumb"; // adversarial ambient input must not defeat either selected color mode
		try {
			const sdk = await installedBootstrapEmitters(colors); // bind before interception
			expect(process.env["TERM"]).toBe("dumb");
			await sdk.inventory();
			expect(Array.from(asIterable(await sdk.plugins(home)))).toEqual([]);
			expect(sdk.readerCalls()).toBe(0);
			const inventory = Buffer.concat(output.stdout),
				plugin = Buffer.concat(output.stderr);
			expect(inventory.toString()).toMatch(/INFO.*managed_skills.startup_inventory/);
			expect(plugin.toString()).toContain("rejected: symlink target");
			expect(inventory.includes(Buffer.from("\x1b["))).toBe(colors);
			expect(sdk.hookNotices).toEqual([
				...["startup", "resume", "clear", "compact"].map(
					(matcher) =>
						`[hooks] SessionStart trigger matcher "${matcher}" is not supported in Cursor, hooks will fire for all triggers`,
				),
				...["manual", "auto"].map(
					(matcher) =>
						`[hooks] PreCompact trigger matcher "${matcher}" is not supported in Cursor, hooks will fire for all triggers`,
				),
				'[hooks] Tool "Glob" is not supported in Cursor and will be ignored',
			]);
			output.stdout.length = 0;
			for (const message of sdk.completions) {
				sdk.completion(message);
			}
			const completions = [...output.stdout];
			expect(completions).toHaveLength(3);
			for (let i = 0; i < completions.length; i++) {
				const completionBytes = completions[i];
				if (!completionBytes) {
					throw new Error(`Expected completion bytes at index ${i}`);
				}
				expect(completionBytes.toString()).toContain(sdk.completions[i]);
			}
			const proof = process.env["PI_CURSOR_BOOTSTRAP_PROOF_DIR"];
			if (proof !== undefined && proof.length > 0) {
				writeRawTestEvidence(
					proof,
					`sdk-capture-${colors ? "ansi" : "plain"}.json`,
					JSON.stringify(
						{
							inventory: inventory.toString(),
							plugin: plugin.toString(),
							parserWarning: sdk.parserWarning,
							completions: completions.map((bytes) => bytes.toString()),
							hookNotices: sdk.hookNotices,
							readerCalls: sdk.readerCalls(),
						},
						null,
						2,
					),
				);
			}
			output.stdout.length = 0;
			output.stderr.length = 0;
			restore = installCursorSdkOutputFilter();
			let callbacks = 0;
			for (const byte of inventory) {
				process.stdout.write(Buffer.from([byte]), () => callbacks++);
				process.stderr.write(Buffer.from([byte]), () => callbacks++);
			}
			process.stdout.write(Buffer.concat([Buffer.from("before\r\n"), inventory, Buffer.from("after🙂\n")]));
			process.stdout.write("\x1b[0mcursor:local · fast:off");
			for (const byte of inventory) {
				process.stdout.write(Buffer.from([byte]));
			}
			for (const bytes of [...completions, ...sdk.hookNotices.map((message) => Buffer.from(message + "\r\n"))]) {
				for (const byte of bytes) {
					process.stdout.write(Buffer.from([byte]));
				}
				process.stderr.write(Buffer.concat([bytes, Buffer.from("VISIBLE adjacent\n")]));
			}
			await new Promise<void>((resolve) => {
				setImmediate(resolve);
			});
			expect(callbacks).toBe(inventory.length * 2);
			expect(Buffer.concat(output.stderr).toString()).toBe("VISIBLE adjacent\n".repeat(10));
			expect(Buffer.concat(output.stdout)).toEqual(Buffer.from("before\r\nafter🙂\n\x1b[0mcursor:local · fast:off"));
			output.stderr.length = 0;
			for (const byte of plugin) {
				process.stderr.write(Buffer.from([byte]));
			}
			expect(Buffer.concat(output.stderr)).toEqual(plugin); // unowned diagnostic stays visible
			await sdk.inventory();
			await sdk.plugins(home);
			expect(sdk.readerCalls()).toBe(0);
			output.stderr.length = 0;
			const notices: string[] = [];
			await withCursorSdkOutputNoticeHandler(
				(kind, message) => {
					notices.push(kind);
					expect(message.length).toBeLessThan(200);
					expect(message).not.toContain(root);
					expect(message).toMatch(
						kind === "outsidePlugin" ? /Install it inside that directory/ : /Check the native parser installation/,
					);
				},
				async () => {
					await sdk.plugins(home);
					process.stderr.write(sdk.parserWarning + "\r\n");
				},
			);
			expect(notices).toEqual(["outsidePlugin", "parserUnavailable"]);
			expect(output.stderr).toEqual([]);
			await withCursorSdkOutputNoticeHandler(
				(_kind, message) => {
					console.warn(message);
				},
				() => suppressCursorSdkOutput(() => sdk.plugins(home)),
			);
			expect(Buffer.concat(output.stderr).toString()).toMatch(
				/^Cursor skipped a local plugin.*Install it inside that directory/,
			);
			expect(Buffer.concat(output.stderr).toString()).not.toContain(root);
			output.stderr.length = 0;
			const boundWhileInstalled = await installedBootstrapEmitters(colors);
			restore();
			restore = undefined;
			expect(Array.from(asIterable(await boundWhileInstalled.plugins(home)))).toEqual([]);
			expect(boundWhileInstalled.readerCalls()).toBe(0);
			expect(Buffer.concat(output.stderr)).toEqual(plugin);
			await sdk.inventory();
			expect(Buffer.concat(output.stdout).toString()).toContain("managed_skills.startup_inventory");
		} finally {
			if (previousTerm === undefined) {
				delete process.env["TERM"];
			} else {
				process.env["TERM"] = previousTerm;
			}
			restore?.();
			output.restore();
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("matches installed unsupported/unknown Claude event templates without enumerating future names", async () => {
		const sdk = await installedBootstrapEmitters(false);
		const names = ["InstructionsLoaded", "ConfigChange", "WorktreeCreate", "FutureClaudeEvent42"];
		const notices = sdk.claudeEventNotices(
			Object.fromEntries(["Notification", "PermissionRequest", ...names].map((name) => [name, []])),
		);
		expect(notices).toEqual([
			...["Notification", "PermissionRequest"].map(
				(name) => `[hooks] Claude Code event "${name}" is not supported in Cursor and will be ignored`,
			),
			...names.map((name) => `[hooks] Unknown Claude Code event "${name}", skipping`),
		]);
		// Future additions to the SDK's unsupported-event table use the same family.
		const recognized = [
			...notices,
			'[hooks] Claude Code event "FutureUnsupportedEvent42" is not supported in Cursor and will be ignored',
		];
		const invalidValue = sdk.claudeEventNotices({ SessionStart: "invalid" });
		expect(invalidValue).toEqual([
			'[hooks] Claude Code event "SessionStart" has invalid value (expected array), skipping',
		]);
		const visible = [
			...invalidValue,
			'[hooks] Unknown Claude Code event "Future" failed to load: permission denied',
			'[hooks] Claude Code event "Future" is not supported in Cursor and will be ignored: failure',
			'[hooks] Unknown Claude Code event "", skipping',
			'[hooks] Unknown Claude Code event "bad"quote", skipping',
			"[hooks] Refusing to load user config via symlink path: /unsafe",
		];
		const output = collectOutput(),
			restore = installCursorSdkOutputFilter();
		try {
			for (const message of [...recognized, ...visible]) {
				const frame = Buffer.from(`\x1b[33m${message}\x1b[0m\r\n`);
				for (let split = 0; split <= frame.length; split++) {
					process.stdout.write(frame.subarray(0, split));
					process.stdout.write(frame.subarray(split));
					process.stderr.write(frame.subarray(0, split));
					process.stderr.write(frame.subarray(split));
				}
				const expected = recognized.includes(message)
					? Buffer.alloc(0)
					: Buffer.concat(Array.from({ length: frame.length + 1 }, () => frame));
				expect(Buffer.concat(output.stdout)).toEqual(expected);
				expect(Buffer.concat(output.stderr)).toEqual(expected);
				output.stdout.length = 0;
				output.stderr.length = 0;
			}
		} finally {
			restore();
			output.restore();
		}
	});

	it("attributes split frames to the owner and mute at their start and preserves warnings when native reporting fails", async () => {
		const output = collectOutput(),
			restore = installCursorSdkOutputFilter();
		try {
			const warning =
				"[local-plugins-bootstrap] loadUserLocalPlugin outside rejected: symlink target /outside is outside /root {}\n";
			const owners: string[] = [];
			withCursorSdkOutputNoticeHandler(
				() => {
					owners.push("first");
				},
				() => process.stderr.write(warning.slice(0, 20)),
			);
			withCursorSdkOutputNoticeHandler(
				() => {
					owners.push("second");
				},
				() => process.stderr.write(warning.slice(20)),
			);
			expect(owners).toEqual(["first"]);
			expect(output.stderr).toEqual([]);
			let echoes = 0;
			withCursorSdkOutputNoticeHandler(
				() => {
					if (++echoes === 1) {
						console.warn(warning.trimEnd());
					}
				},
				() => suppressCursorSdkOutput(() => process.stderr.write(warning)),
			);
			expect(echoes).toBe(1);
			expect(Buffer.concat(output.stderr)).toEqual(Buffer.from(warning));
			output.stderr.length = 0;
			suppressCursorSdkOutput(() => process.stdout.write("18:05:"));
			process.stdout.write("57.959 INFO  started muted\n");
			process.stdout.write("18:05:");
			suppressCursorSdkOutput(() => process.stdout.write("57.959 INFO  started visible\n"));
			expect(Buffer.concat(output.stdout)).toEqual(Buffer.from("18:05:57.959 INFO  started visible\n"));
			output.stdout.length = 0;
			withCursorSdkOutputNoticeHandler(
				() => {
					throw new Error("native reporter failed");
				},
				() => process.stderr.write(warning),
			);
			expect(Buffer.concat(output.stderr)).toEqual(Buffer.from(warning));
			let callbacks = 0;
			process.stdout.write('[hooks] Tool "Glob" is not supported in Cursor and will be ignored\n', () => callbacks++);
			process.stdout.write("18:05:", () => callbacks++);
			await new Promise<void>((resolve) => {
				setImmediate(resolve);
			});
			expect(callbacks).toBe(2);
			restore();
			expect(Buffer.concat(output.stdout)).toEqual(Buffer.from("18:05:"));
		} finally {
			restore();
			output.restore();
		}
	});

	it("filters bypassing console frames and leaves native formatting and stream order intact", () => {
		const { stdout, stderr, native, cleanup } = installBypassConsole();
		try {
			const noise = "18:05:57.959 INFO  CursorPluginsAgentSkillsService load completed ctx=loadRules";
			for (const method of ["log", "info", "warn", "error"] as const) {
				console[method](noise);
				suppressCursorSdkOutput(() => {
					console[method]("creation only");
					console[method]("creation %o", { hidden: true });
				});
				expect(native[method]).not.toHaveBeenCalled();
			}
			process.stdout.write("18:05:");
			console.log(noise + "\n");
			expect(native.log).not.toHaveBeenCalled();
			expect(Buffer.concat(stdout).toString()).toBe("18:05:");
			stdout.length = 0;
			process.stdout.write("18:05:");
			process.stderr.write("[hooks] ");
			const detail = { message: "visible" };
			native.info.mockImplementation(() => stdout.push(Buffer.from("info")));
			native.error.mockImplementation(() => stderr.push(Buffer.from("error")));
			console.info("%o", detail);
			expect(Buffer.concat(stdout).toString()).toBe("18:05:info");
			expect(stderr).toEqual([]);
			console.error(noise, detail);
			expect(Buffer.concat(stderr).toString()).toBe("[hooks] error");
			expect(native.info.mock.calls).toEqual([["%o", detail]]);
			expect(native.error.mock.calls).toEqual([[noise, detail]]);
			console.log(`${noise} failed`);
			console.warn(detail);
			expect(native.log.mock.calls).toEqual([[`${noise} failed`]]);
			expect(native.warn.mock.calls[0]?.[0]).toBe(detail);
		} finally {
			cleanup();
		}
	});

	it("reports bypassing console warnings once and keeps echoes and failed notices visible during creation", () => {
		const { native, cleanup } = installBypassConsole();
		try {
			const warning =
				"[local-plugins-bootstrap] loadUserLocalPlugin outside rejected: symlink target /outside is outside /root {}";
			const notices: string[] = [];
			suppressCursorSdkOutput(() => {
				withCursorSdkOutputNoticeHandler(
					(kind, message) => {
						notices.push(kind);
						if (notices.length === 1) {
							console.warn(warning);
							console.info(message);
						}
					},
					() => console.error(warning),
				);
				withCursorSdkOutputNoticeHandler(
					() => false,
					() => console.warn(warning),
				);
				withCursorSdkOutputNoticeHandler(
					() => {
						throw new Error("reporting failed");
					},
					() => console.warn(warning),
				);
			});
			expect(notices).toEqual(["outsidePlugin"]);
			expect(native.info).toHaveBeenCalledWith(expect.stringContaining("Cursor skipped a local plugin"));
			expect(native.error).not.toHaveBeenCalled();
			expect(native.warn.mock.calls).toEqual([[warning], [warning], [warning]]);
		} finally {
			cleanup();
		}
	});

	it("shares console leases and transparently releases retained wrappers without replacing later owners", () => {
		const { native, restore, cleanup } = installBypassConsole();
		const retained = console.log;
		const release = installScriptFilter();
		try {
			restore();
			expect(console.log).toBe(retained);
			const later = (...args: unknown[]) => retained(...args);
			console.log = later;
			const frame = '[hooks] Unknown Claude Code event "Future", skipping';
			console.log(frame);
			expect(native.log).not.toHaveBeenCalled();
			release();
			expect(console.log).toBe(later);
			expect(console.info).toBe(native.info);
			expect(console.warn).toBe(native.warn);
			expect(console.error).toBe(native.error);
			suppressCursorSdkOutput(() => console.log(frame));
			expect(native.log.mock.calls).toEqual([[frame]]);
		} finally {
			release();
			cleanup();
		}
	});

	it("preserves synthetic failures/quoted controls, prompt bytes, invalid UTF-8, encodings and tails", () => {
		const output = collectOutput(true),
			restore = installCursorSdkOutputFilter();
		try {
			const controls = Buffer.from(
				[
					"[local-plugins-bootstrap] loadUserLocalPlugin example failed: permission denied",
					"[local-plugins-bootstrap] Unexpected plugin exception: Error: denied",
					"[hooks] Refusing to load user config via symlink path: /unsafe",
					'[hooks] All tools in matcher "Glob" are unsupported, skipping hooks',
					"shell-parser: unexpected native parser exception",
					"Error initializing ignore mapping for /workspace: permission denied",
					"Ripgrep path not configured. Call configureRipgrepPath() at startup.",
					'"18:05:57.959 INFO  managed_skills.removed ctx=syncBuiltinSkills"',
					"prefix 18:05:57.959 INFO  managed_skills.removed ctx=syncBuiltinSkills",
					"18:05:57.959 WARN  managed_skills.removed ctx=syncBuiltinSkills",
					"99:99:99.999 INFO  managed_skills.removed ctx=syncBuiltinSkills",
					"18:05:57.959 INFO  managed_skills.startup_inventory_failed ctx=syncBuiltinSkills",
					"\x1b[?25l18:05:57.959 INFO  managed_skills.removed ctx=syncBuiltinSkills",
				].join("\n") + "\n",
			);
			let done = 0;
			expect(process.stdout.write(controls, () => done++)).toBe(false);
			expect(done).toBe(1);
			const prompt = Buffer.from("\x1b[?25lPrompt: λ");
			expect(process.stdout.write(prompt)).toBe(false);
			process.stdout.write(Buffer.from([0xff, 0xc3, 0x28, 0x0a]));
			const invalidFrame = Buffer.concat([
				Buffer.from('18:05:57.959 INFO  managed_skills.removed meta={skill_id: "'),
				Buffer.from([0xff]),
				Buffer.from('"}\n'),
			]);
			expect(process.stdout.write(invalidFrame)).toBe(false);
			process.stdout.write("é", "latin1");
			// The forwarded partial character must not reach the next frame's decoder.
			process.stdout.write("18:05:57.959 INFO  managed_skills.removed ctx=syncBuiltinSkills\n");
			process.stderr.write("18:05:");
			expect(output.stderr).toEqual([]);
			restore();
			expect(Buffer.concat(output.stderr)).toEqual(Buffer.from("18:05:"));
			expect(Buffer.concat(output.stdout)).toEqual(
				Buffer.concat([controls, prompt, Buffer.from([0xff, 0xc3, 0x28, 0x0a]), invalidFrame, Buffer.from([0xe9])]),
			);
		} finally {
			restore();
			output.restore();
		}
	});

	it("does not remove wrappers installed by another owner and deactivates retained filter methods", () => {
		const output = collectOutput(),
			restore = installCursorSdkOutputFilter();
		const filteredStdout: unknown = Object.getOwnPropertyDescriptor(process.stdout, "write")?.value;
		const filteredStderr: unknown = Object.getOwnPropertyDescriptor(process.stderr, "write")?.value;
		if (typeof filteredStdout !== "function" || typeof filteredStderr !== "function") {
			throw new Error("Expected filtered stdout/stderr write functions");
		}
		const laterStdout: typeof process.stdout.write = function (...args) {
			return Reflect.apply(filteredStdout, process.stdout, args) === true;
		};
		const laterStderr: typeof process.stderr.write = function (...args) {
			return Reflect.apply(filteredStderr, process.stderr, args) === true;
		};
		process.stdout.write = laterStdout;
		process.stderr.write = laterStderr;
		try {
			process.stdout.write("18:05:");
			restore();
			expect(Object.getOwnPropertyDescriptor(process.stdout, "write")?.value).toBe(laterStdout);
			expect(Object.getOwnPropertyDescriptor(process.stderr, "write")?.value).toBe(laterStderr);
			const frame = '[hooks] Unknown Claude Code event "Future", skipping\n';
			process.stdout.write(frame);
			process.stderr.write(frame);
			expect(Buffer.concat(output.stdout).toString()).toBe("18:05:" + frame);
			expect(Buffer.concat(output.stderr).toString()).toBe(frame);
			const reinstall = installCursorSdkOutputFilter();
			process.stdout.write(frame);
			reinstall();
			expect(Object.getOwnPropertyDescriptor(process.stdout, "write")?.value).toBe(laterStdout);
			expect(Buffer.concat(output.stdout).toString()).toBe("18:05:" + frame);
		} finally {
			restore();
			output.restore();
		}
	});

	it("shares nesting/restoration with scripts, bounds candidates and keeps retained methods live", () => {
		const output = collectOutput();
		const stdoutWrite: unknown = Object.getOwnPropertyDescriptor(process.stdout, "write")?.value;
		const consoleWarn: unknown = Object.getOwnPropertyDescriptor(console, "warn")?.value;
		const first = installCursorSdkOutputFilter();
		const filtered: unknown = Object.getOwnPropertyDescriptor(process.stdout, "write")?.value;
		const retainedWarn = console.warn.bind(console);
		const second = installScriptFilter();
		try {
			expect(Object.getOwnPropertyDescriptor(console, "warn")?.value).toBe(consoleWarn); // Node already routes console through process writes.
			first();
			expect(Object.getOwnPropertyDescriptor(process.stdout, "write")?.value).toBe(filtered);
			const oversized = "[local-plugins-bootstrap] loadUserLocalPlugin " + "x".repeat(32_768);
			process.stdout.write(oversized);
			expect(Buffer.concat(output.stdout)).toEqual(Buffer.from(oversized));
			second();
			expect(Object.getOwnPropertyDescriptor(process.stdout, "write")?.value).toBe(stdoutWrite);
			expect(Object.getOwnPropertyDescriptor(console, "warn")?.value).toBe(consoleWarn);
			retainedWarn("VISIBLE retained console");
			expect(Buffer.concat(output.stderr)).toEqual(Buffer.from("VISIBLE retained console\n"));
		} finally {
			first();
			second();
			output.restore();
		}
	});
});
