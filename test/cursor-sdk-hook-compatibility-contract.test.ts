import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
	installedCursorModuleDeclarations,
	installedCursorModules,
	requireFunction,
	requireRecord,
} from "./helpers/cursor-sdk-installed-modules.js";

const roots: string[] = [];
let installedHookRuntimeFactory: ((...args: unknown[]) => unknown) | undefined;

beforeAll(async () => {
	const modules = await installedCursorModules();
	const source = modules.factorySource("./src/agent/local-executor.ts");
	const { declarations } = installedCursorModuleDeclarations(source);
	const factories = [...declarations.values()].filter(
		(node) =>
			ts.isFunctionDeclaration(node) &&
			node.getText().includes("claudeUserConfigPath") &&
			node.getText().includes("createSessionRuntime"),
	);
	const factoryDecl = factories[0];
	if (factories.length !== 1 || !factoryDecl?.name) {
		throw new Error("Expected single named hook runtime factory declaration");
	}
	installedHookRuntimeFactory = requireFunction(
		modules.observeFactoryBinding("./src/agent/local-executor.ts", factoryDecl.name.text),
	);
}, 30_000);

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
	if (!installedHookRuntimeFactory) {
		throw new Error("Hook runtime factory not initialized");
	}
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
			installedHookRuntimeFactory(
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

// Exercises the installed settings loader, real command-hook child, UTF-8 stdin
// transport, and output normalization without Agent/send or inference.
describe("installed SDK Claude hook output and native exit contract", () => {
	it.each([
		{
			label: "nested PreToolUse denial with UTF-8 stdin",
			output: {
				hookSpecificOutput: {
					hookEventName: "PreToolUse",
					permissionDecision: "deny",
					permissionDecisionReason: "offline policy denied",
				},
			},
			exitCode: 0,
			expected: { permission: "deny", user_message: "offline policy denied" },
		},
		{
			label: "nested command rewriting without executing the rewritten tool",
			output: {
				hookSpecificOutput: {
					hookEventName: "PreToolUse",
					permissionDecision: "allow",
					updatedInput: { command: "rewritten command" },
				},
			},
			exitCode: 0,
			expected: { permission: "allow", updated_input: { command: "rewritten command" } },
		},
		{
			label: "nested decision even for a mismatched hookEventName",
			output: { hookSpecificOutput: { hookEventName: "PostToolUse", permissionDecision: "deny" } },
			exitCode: 0,
			expected: { permission: "deny" },
		},
		{
			label: "explicit top-level decision taking precedence over nested allow",
			output: {
				permission: "deny",
				hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" },
			},
			exitCode: 0,
			expected: { permission: "deny" },
		},
		{
			label: "native hook exit 2 as a denial without failClosed",
			output: {},
			exitCode: 2,
			expected: { permission: "deny" },
		},
	])(
		"honors $label",
		async ({ output, exitCode, expected }) => {
			expect(await hookResponse(output, exitCode)).toMatchObject(expected);
		},
		30_000,
	);
});
