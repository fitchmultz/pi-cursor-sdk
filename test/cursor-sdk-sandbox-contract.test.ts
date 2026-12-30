import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { resolveCursorSdkConfig } from "../src/cursor-config.js";
import { buildCursorLocalAgentOptions } from "../src/cursor-session-agent.js";
import {
	installedCursorModuleDeclarations,
	installedCursorModules,
	requireFunction,
	requireRecord,
} from "./helpers/cursor-sdk-installed-modules.js";

it("inherits the SDK's per-user policy unless the operator explicitly opts out", async () => {
	const modules = await installedCursorModules();
	const executor = "./src/agent/local-executor.ts";
	const { declarations } = installedCursorModuleDeclarations(modules.factorySource(executor));
	const initializers = [...declarations].filter(([, node]) =>
		node.getText().includes("Local SDK sandboxing was requested"),
	);
	const initializer = initializers[0];
	if (initializers.length !== 1 || !initializer) {
		throw new Error("Installed SDK sandbox initializer changed");
	}
	const initialize = requireFunction(modules.observeFactoryBinding(executor, initializer[0]));
	const cwd = tmpdir();
	const off = { local: { sandboxOptions: { enabled: false } } };
	const options = (config: Parameters<typeof resolveCursorSdkConfig>[0]) => {
		const sandboxEnabled = resolveCursorSdkConfig({ env: {}, ...config }).local.sandboxEnabled.value;
		return buildCursorLocalAgentOptions({ cwd, localSafety: { sandboxEnabled } }).sandboxOptions;
	};
	// Stop at the SDK's policy read, before it can start the native helper on this host.
	const consulted = new Error("SDK checked the ambient policy");
	const perUserSandboxPolicy = {
		get type(): string {
			throw consulted;
		},
	};
	for (const sandboxOptions of [options({}), options({ project: off }), options({ env: { PI_CURSOR_SANDBOX: "" } })]) {
		await expect(Promise.resolve(initialize({ cwd, perUserSandboxPolicy, sandboxOptions }))).rejects.toBe(consulted);
	}
	for (const sandboxOptions of [options({ user: off }), options({ env: { PI_CURSOR_SANDBOX: "0" } })]) {
		const result = requireRecord(await Promise.resolve(initialize({ cwd, perUserSandboxPolicy, sandboxOptions })));
		expect(requireRecord(result["defaultSandboxPolicy"])["type"]).toBe("insecure_none");
	}
}, 30_000);
