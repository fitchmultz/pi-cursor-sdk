import type { ExtensionHandler, SessionStartEvent } from "@earendil-works/pi-coding-agent";
import { afterAll, afterEach, assert, beforeAll, describe, expect, it, vi } from "vitest";
import { registerCursorShellEnv } from "../src/cursor-shell-env-registration.js";
import { applyPiShellToCursorProcess, cursorShellEnvValue } from "../src/cursor-shell-env.js";
import { createHostBashFixture, type HostBashFixture } from "./helpers/bash-fixture.js";
import { createExtensionTestContext } from "./helpers/pi-harness.js";

type SessionStartHandler = ExtensionHandler<SessionStartEvent>;

const SESSION_START: SessionStartEvent = { type: "session_start", reason: "startup" };
const SESSION_CTX = createExtensionTestContext();

function registerWithSettings(getSettings: () => { shellPath?: string }): SessionStartHandler[] {
	const handlers: SessionStartHandler[] = [];
	registerCursorShellEnv({
		getSettings,
		on(_event: "session_start", handler: SessionStartHandler) {
			handlers.push(handler);
		},
	});
	return handlers;
}

describe("Cursor shell env override", () => {
	let bash: HostBashFixture;

	beforeAll(() => {
		bash = createHostBashFixture();
	});

	afterAll(() => {
		bash.dispose();
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("accepts only bash paths and applies Pi's default bash over zsh", () => {
		expect(cursorShellEnvValue("/opt/homebrew/bin/bash")).toBe("/opt/homebrew/bin/bash");
		expect(cursorShellEnvValue("/bin/zsh")).toBeUndefined();
		expect(cursorShellEnvValue("/bin/sh")).toBeUndefined();

		const env: NodeJS.ProcessEnv = { SHELL: "/bin/zsh" };
		applyPiShellToCursorProcess(undefined, env);
		expect(env["SHELL"]).toBe("/bin/bash");

		applyPiShellToCursorProcess("/bin/zsh", env);
		expect(env["SHELL"]).toBe("/bin/bash");
	});

	it("applies explicit and tilde-prefixed bash shellPath values while declining non-executable bare tilde", () => {
		vi.stubEnv("HOME", bash.home);

		const explicitEnv: NodeJS.ProcessEnv = { SHELL: "/bin/zsh" };
		applyPiShellToCursorProcess(bash.shellPath, explicitEnv);
		expect(explicitEnv["SHELL"]).toBe(bash.shellPath);

		const tildeEnv: NodeJS.ProcessEnv = { SHELL: "/bin/zsh" };
		applyPiShellToCursorProcess(bash.tildePath, tildeEnv);
		expect(tildeEnv["SHELL"]).toBe(bash.shellPath);

		const bareTildeEnv: NodeJS.ProcessEnv = { SHELL: "/bin/zsh" };
		applyPiShellToCursorProcess("~", bareTildeEnv);
		expect(bareTildeEnv["SHELL"]).toBe("/bin/zsh");
	});

	it("defers Pi settings lookup until session_start instead of extension load", async () => {
		const getSettings = vi.fn<() => { shellPath?: string }>(() => ({ shellPath: bash.shellPath }));
		const handlers = registerWithSettings(getSettings);
		expect(getSettings).not.toHaveBeenCalled();

		vi.stubEnv("SHELL", "/bin/zsh");
		assert.isDefined(handlers[0]);
		await handlers[0](SESSION_START, SESSION_CTX);
		expect(getSettings).toHaveBeenCalledTimes(1);
		expect(process.env["SHELL"]).toBe(bash.shellPath);
	});

	it("keeps loading when Pi settings are unreadable", () => {
		const handlers = registerWithSettings(() => {
			throw new Error("Extension runtime not initialized. Action methods cannot be called during extension loading.");
		});
		vi.stubEnv("SHELL", "/bin/zsh");
		assert.isDefined(handlers[0]);
		const handler = handlers[0];
		expect(() => handler(SESSION_START, SESSION_CTX)).not.toThrow();
		expect(process.env["SHELL"]).toBe("/bin/zsh");
	});
});
