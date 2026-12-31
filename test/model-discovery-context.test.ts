import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveCachedContextWindow } from "../src/context-window-cache.js";
import { __testUtils } from "../src/model-discovery.js";

const register = __testUtils.registerModelItems;

describe("Cursor model context windows", () => {
	let tmpAgentDir: string;
	beforeEach(() => {
		tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-context-window-"));
		vi.stubEnv("PI_CODING_AGENT_DIR", tmpAgentDir);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(tmpAgentDir, { recursive: true, force: true });
	});

	it("uses the bundled base-model window for aliases without context params", () => {
		const models = register([
			{
				id: "gpt-5-mini",
				displayName: "GPT-5 Mini",
				aliases: ["gpt-mini-latest"],
				variants: [{ params: [], displayName: "GPT-5 Mini", isDefault: true }],
			},
		]);

		expect(models.map((model) => [model.id, model.contextWindow])).toEqual([
			["gpt-5-mini", 272000],
			["gpt-mini-latest", 272000],
		]);
	});

	it("uses bundled SDK-derived context windows for models without context params", () => {
		const models = register([
			{
				id: "gpt-5-mini",
				displayName: "GPT-5 Mini",
				parameters: [{ id: "fast", displayName: "Fast", values: [{ value: "false" }, { value: "true" }] }],
				variants: [{ params: [{ id: "fast", value: "true" }], displayName: "Composer 2", isDefault: true }],
			},
			{
				id: "new-sdk-model",
				displayName: "New SDK Model",
				variants: [{ params: [], displayName: "New SDK Model", isDefault: true }],
			},
		]);

		expect(models.find(({ id }) => id === "new-sdk-model")).toMatchObject({
			reasoning: false,
			input: ["text", "image"],
		});
		expect(models.find(({ id }) => id === "new-sdk-model")?.thinkingLevelMap).toBeUndefined();
		expect(models.map((model) => [model.id, model.contextWindow])).toEqual([
			["gpt-5-mini", 272000],
			["gpt-5-mini:fast", 272000],
			["gpt-5-mini:slow", 272000],
			["new-sdk-model", 200000],
		]);
	});

	it("lets user cache override context-qualified model IDs", () => {
		saveCachedContextWindow("gpt-5.5@1m", 950000);

		const models = register([
			{
				id: "gpt-5.5",
				displayName: "GPT-5.5",
				parameters: [{ id: "context", displayName: "Context", values: [{ value: "1m" }, { value: "272k" }] }],
				variants: [{ params: [{ id: "context", value: "1m" }], displayName: "GPT-5.5", isDefault: true }],
			},
		]);

		expect(models.map((model) => [model.id, model.contextWindow])).toEqual([
			["gpt-5.5@1m", 950000],
			["gpt-5.5@272k", 272000],
		]);
	});

	it("inherits base context and fast evidence for aliases without exact observations", () => {
		saveCachedContextWindow("base-context-model@1m", 300000);
		saveCachedContextWindow("base-context-model@1m:fast", 320000);
		saveCachedContextWindow("observed-alias@1m", 310000);
		const windowsById = Object.fromEntries(
			register([
				{
					id: "base-context-model",
					displayName: "Base Context Model",
					aliases: ["observed-alias", "unobserved-alias"],
					parameters: [
						{ id: "context", displayName: "Context", values: [{ value: "1m" }] },
						{ id: "fast", displayName: "Fast", values: [{ value: "false" }, { value: "true" }] },
					],
					variants: [
						{
							displayName: "Default",
							isDefault: true,
							params: [
								{ id: "context", value: "1m" },
								{ id: "fast", value: "false" },
							],
						},
					],
				},
			]).map(({ id, contextWindow }) => [id, contextWindow]),
		);

		expect(windowsById["observed-alias@1m"]).toBe(310000);
		expect(windowsById["unobserved-alias@1m"]).toBe(300000);
		expect(windowsById["unobserved-alias@1m:slow"]).toBe(300000);
		expect(windowsById["unobserved-alias@1m:fast"]).toBe(320000);
	});

	it("replaces corrupt context cache with a private file that overrides bundled windows", () => {
		const cachePath = join(tmpAgentDir, "cursor-sdk-context-windows.json");
		writeFileSync(cachePath, "{ malformed JSON");
		saveCachedContextWindow("composer-2", 201000);
		expect(statSync(cachePath).mode & 0o777).toBe(0o600);

		const models = register([
			{
				id: "composer-2",
				displayName: "Composer 2",
				parameters: [{ id: "fast", displayName: "Fast", values: [{ value: "false" }, { value: "true" }] }],
				variants: [{ params: [{ id: "fast", value: "true" }], displayName: "Composer 2", isDefault: true }],
			},
		]);

		expect(models.map((model) => [model.id, model.contextWindow])).toEqual([
			["composer-2", 201000],
			["composer-2:fast", 201000],
			["composer-2:slow", 201000],
		]);
	});

	it("ignores malformed context-window cache values", () => {
		writeFileSync(
			join(tmpAgentDir, "cursor-sdk-context-windows.json"),
			JSON.stringify({ contextWindows: { "composer-2": "201000" } }),
		);

		const models = register([
			{
				id: "composer-2",
				displayName: "Composer 2",
				variants: [{ params: [], displayName: "Composer 2", isDefault: true }],
			},
		]);

		expect(models.find((model) => model.id === "composer-2")?.contextWindow).toBe(200000);
	});
});
