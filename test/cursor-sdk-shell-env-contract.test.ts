import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getShellConfig } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { applyPiShellToCursorProcess } from "../src/cursor-shell-env.js";
import { installedCursorModules, requireFunction, requireRecord } from "./helpers/cursor-sdk-installed-modules.js";

it("keeps Cursor's Windows shell when Pi finds Git Bash outside PATH", async () => {
	const modules = await installedCursorModules();
	const shellApi = modules("../shell-exec/dist/api/index.js");
	const pickShell = requireFunction(shellApi["G6"]);
	const createExecutor = requireFunction(shellApi["Fn"]);
	const root = mkdtempSync(join(tmpdir(), "cursor-shell-"));
	try {
		const programFiles = join(root, "Program Files");
		const bash = `${programFiles}\\Git\\bin\\bash.exe`;
		mkdirSync(dirname(bash), { recursive: true });
		writeFileSync(bash, "", { mode: 0o755 });
		writeFileSync(join(root, "powershell.exe"), "", { mode: 0o755 });
		vi.stubEnv("ProgramFiles", programFiles);
		vi.stubEnv("PATH", root);
		vi.stubEnv("MSYSTEM", undefined);
		vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
		expect(getShellConfig(undefined).shell).toBe(bash);

		// SHELL selects Bash, but the SDK then looks up its executable independently.
		vi.stubEnv("SHELL", bash);
		expect(pickShell()).toBe("bash");
		const executor = requireRecord(createExecutor());
		if (typeof executor["getCwd"] !== "function") {
			throw new Error("Expected executor.getCwd to be a function");
		}
		await expect(Promise.resolve(Reflect.apply(executor["getCwd"], executor, []))).rejects.toThrow("Can't find Bash");

		vi.stubEnv("SHELL", undefined);
		applyPiShellToCursorProcess(undefined);
		expect(pickShell()).toBe("powershell");
		vi.stubEnv("SHELL", "pwsh.exe");
		applyPiShellToCursorProcess(bash);
		expect(process.env["SHELL"]).toBe("pwsh.exe");
	} finally {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		rmSync(root, { recursive: true, force: true });
	}
}, 30_000);
