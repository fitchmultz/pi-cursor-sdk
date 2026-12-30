import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { afterEach, describe, expect, it } from "vitest";
import {
	installedCursorModuleDeclarations,
	installedCursorModules,
	requireFunction,
	requireRecord,
} from "./helpers/cursor-sdk-installed-modules.js";

const roots: string[] = [];
afterEach(() => {
	// Local retained-workspace checks set this existing evidence flag. Do not
	// delete their original hook fixtures or containing directories.
	if (
		process.env["PI_CURSOR_TEST_EVIDENCE_DIR"] === undefined ||
		process.env["PI_CURSOR_TEST_EVIDENCE_DIR"].length === 0
	) {
		for (const root of roots) {
			rmSync(root, { recursive: true, force: true });
		}
	}
	roots.length = 0;
});

async function hookResponse(
	output: Record<string, unknown>,
	exitCode = 0,
): Promise<Record<string, unknown> | undefined> {
	const modules = await installedCursorModules();
	const source = modules.factorySource("./src/agent/local-executor.ts");
	const { declarations } = installedCursorModuleDeclarations(source);
	const factories = [...declarations.values()].filter(
		(node) =>
			ts.isFunctionDeclaration(node) &&
			node.getText().includes("claudeUserConfigPath") &&
			node.getText().includes("createSessionRuntime"),
	);
	expect(factories).toHaveLength(1);
	const factoryDecl = factories[0];
	if (!factoryDecl?.name) {
		throw new Error("Expected named hook runtime factory declaration");
	}
	const factory = requireFunction(
		modules.observeFactoryBinding("./src/agent/local-executor.ts", factoryDecl.name.text),
	);
	const base = process.env["PI_CURSOR_TEST_EVIDENCE_DIR"] ?? tmpdir();
	mkdirSync(base, { recursive: true });
	const root = realpathSync(mkdtempSync(join(base, "sdk-hook-contract-")));
	roots.push(root);
	mkdirSync(join(root, ".claude"));
	const command = "original π";
	const script = join(root, "hook.cjs");
	writeFileSync(
		script,
		[
			'const { readFileSync } = require("node:fs");',
			'const input = JSON.parse(readFileSync(0, "utf8"));',
			`if (input.tool_input.command !== ${JSON.stringify(command)}) throw new Error("Hook stdin was not UTF-8 JSON");`,
			`process.stdout.write(${JSON.stringify(JSON.stringify(output))});`,
			`process.exitCode = ${exitCode};`,
		].join("\n"),
	);
	const hookCommand = `"${process.execPath}" "${script}"`;
	writeFileSync(
		join(root, ".claude", "settings.json"),
		JSON.stringify({
			hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: hookCommand, timeout: 10 }] }] },
		}),
	);
	const runtime = requireRecord(
		await Promise.resolve(
			factory(
				{ workingDirectory: root, projectRoot: root, workspaceRoots: [root] },
				{
					includeUserHooks: false,
					includeEnterpriseHooks: false,
					useCommandHookStdinTransport: true,
				},
			),
		),
	);
	if (typeof runtime["createSessionRuntime"] !== "function" || typeof runtime["dispose"] !== "function") {
		throw new Error("Expected createSessionRuntime and dispose methods on hook runtime");
	}
	const session = requireRecord(Reflect.apply(runtime["createSessionRuntime"], runtime, []));
	const hookExecutor = requireRecord(session["hookExecutor"]);
	if (typeof hookExecutor["executeHookForStep"] !== "function" || typeof session["dispose"] !== "function") {
		throw new Error("Expected executeHookForStep and dispose methods on hook session");
	}
	try {
		const rawResult: unknown = await Promise.resolve(
			Reflect.apply(hookExecutor["executeHookForStep"], hookExecutor, [
				"preToolUse",
				{
					tool_name: "Shell",
					tool_input: { command },
					tool_use_id: "offline-hook-contract",
				},
			]),
		);
		return rawResult === undefined ? undefined : requireRecord(rawResult);
	} finally {
		await Promise.resolve(Reflect.apply(session["dispose"], session, []));
		await Promise.resolve(Reflect.apply(runtime["dispose"], runtime, []));
	}
}

// These execute the installed settings loader, actual command-hook child and
// output normalization, not Agent/send, inference, Pi policy or a startup canary.
// Lexical observation is test-only and never a supported production SDK API.
describe("installed SDK Claude hook output and native exit contract", () => {
	it("loads Claude settings and honors nested PreToolUse denial with UTF-8 stdin", async () => {
		const response = await hookResponse({
			hookSpecificOutput: {
				hookEventName: "PreToolUse",
				permissionDecision: "deny",
				permissionDecisionReason: "offline policy denied",
			},
		});
		expect(response).toMatchObject({ permission: "deny", user_message: "offline policy denied" });
	}, 30_000);

	it("preserves nested command rewriting without executing the rewritten tool", async () => {
		const response = await hookResponse({
			hookSpecificOutput: {
				hookEventName: "PreToolUse",
				permissionDecision: "allow",
				updatedInput: { command: "rewritten command" },
			},
		});
		expect(response).toMatchObject({ permission: "allow", updated_input: { command: "rewritten command" } });
	}, 30_000);

	it("interprets the nested decision even for a mismatched event and preserves an explicit top-level decision", async () => {
		const mismatch = await hookResponse({
			hookSpecificOutput: { hookEventName: "PostToolUse", permissionDecision: "deny" },
		});
		expect(mismatch?.["permission"]).toBe("deny");
		const explicit = await hookResponse({
			permission: "deny",
			hookSpecificOutput: {
				hookEventName: "PreToolUse",
				permissionDecision: "allow",
			},
		});
		expect(explicit?.["permission"]).toBe("deny");
	}, 30_000);

	it("preserves native hook exit 2 as a denial without failClosed configuration", async () => {
		const response = await hookResponse({}, 2);
		expect(response?.["permission"]).toBe("deny");
	}, 30_000);
});
