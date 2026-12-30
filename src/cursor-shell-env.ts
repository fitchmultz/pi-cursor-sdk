import { homedir } from "node:os";
import { join } from "node:path";
import { getShellConfig } from "@earendil-works/pi-coding-agent";

/**
 * Cursor's POSIX shell picker reads `SHELL` and checks zsh before bash. A zsh path
 * selects the executor that kills the process group when `close` is late, and
 * its close-timeout line then has to be filtered out of Pi's input area.
 * Return Pi's own path when it is a bash so the picker chooses that executor,
 * and leave any other Pi choice alone.
 */
export function cursorShellEnvValue(piShellExecutable: string): string | undefined {
	if (piShellExecutable.includes("bash")) {
		return piShellExecutable;
	}
	return undefined;
}

/**
 * The executable to apply, or `undefined` when Pi's `shellPath` cannot name one.
 *
 * Pi accepts a leading `~` in `shellPath`, so accept it here too, the same way
 * its own getter does. Expanding is part of reading the setting, not a special
 * case layered on top of it. An unset `shellPath` still resolves Pi's platform
 * default, which is what Pi itself would run.
 */
function resolvePiShell(shellPath: string | undefined): string | undefined {
	if (shellPath === undefined || shellPath.length === 0) {
		try {
			return getShellConfig(undefined).shell;
		} catch {
			return undefined;
		}
	}
	let expanded = shellPath;
	if (shellPath === "~") {
		expanded = homedir();
	} else if (shellPath.startsWith("~/")) {
		expanded = join(homedir(), shellPath.slice(2));
	}
	try {
		return getShellConfig(expanded).shell;
	} catch {
		return undefined;
	}
}

export function applyPiShellToCursorProcess(shellPath: string | undefined, env: NodeJS.ProcessEnv = process.env): void {
	// On Windows, SHELL can select Bash without telling Cursor where to find it.
	// Pi can find Git Bash outside PATH; leave Cursor's own shell selection intact.
	if (process.platform === "win32") {
		return;
	}
	const next = cursorShellEnvValue(resolvePiShell(shellPath) ?? "");
	if (next !== undefined && next.length > 0) {
		env["SHELL"] = next;
	}
}
