import type { ModelListItem } from "@cursor/sdk";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discoverModels, type CursorModelFallbackIssue } from "../src/model-discovery.js";

type WireModelListItem = Omit<ModelListItem, "displayName"> & { displayName?: string };
const { mockedList } = vi.hoisted(() => ({
	mockedList: vi.fn<() => Promise<WireModelListItem[]>>(),
}));
vi.mock("@cursor/sdk", () => ({ Cursor: { models: { list: mockedList } } }));

describe("discoverModels", () => {
	let root: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "pi-cursor-discovery-"));
		vi.stubEnv("PI_CODING_AGENT_DIR", root);
		vi.stubEnv("PI_CURSOR_SDK_DISABLE_MODEL_CACHE", undefined);
		mockedList.mockReset();
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(root, { recursive: true, force: true });
	});

	it.each([undefined, "   "])(
		"uses bundled fallback for %s without borrowing unrelated credentials",
		async (apiKey) => {
			vi.stubEnv("CURSOR_API_KEY", "unrelated-ambient-key");
			writeFileSync(
				join(root, "auth.json"),
				JSON.stringify({ cursor: { type: "api_key", key: "unrelated-default-key" } }),
			);
			const argv = process.argv;
			process.argv = ["node", "pi", "--model", "cursor/composer-2.5", "--api-key", "unrelated-cli-key"];
			const issues: CursorModelFallbackIssue[] = [];
			try {
				const models = await discoverModels({
					apiKey,
					onCatalog: ({ issue }) => {
						if (issue !== undefined) {
							issues.push(issue);
						}
					},
				});
				expect(models.map(({ id }) => id)).toContain("composer-2.5");
				expect(issues).toHaveLength(1);
				expect(issues[0]?.reason).toBe("missing-api-key");
				expect(issues[0]?.message).toMatch(/CURSOR_API_KEY.*\/login.*\/cursor-refresh-models/);
				expect(mockedList).not.toHaveBeenCalled();
			} finally {
				process.argv = argv;
			}
		},
	);

	it("uses only the explicit provider key and names a live row by ID if its display name is missing", async () => {
		mockedList.mockResolvedValueOnce([{ id: "raw-id" }]);
		const models = await discoverModels({ apiKey: " explicit-key " });
		expect(mockedList).toHaveBeenCalledExactlyOnceWith({ apiKey: "explicit-key" });
		expect(models).toEqual([expect.objectContaining({ id: "raw-id", name: "raw-id" })]);
	});
});
