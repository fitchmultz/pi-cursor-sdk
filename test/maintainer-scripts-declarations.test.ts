import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { assert, describe, expect, it } from "vitest";

function listMaintainerDeclarations(): string[] {
	const declarations = new Set<string>();
	for (const entry of ["shared", "scripts"]) {
		if (existsSync(entry) && statSync(entry).isDirectory()) {
			for (const file of listDeclarationsInDirectory(entry)) {
				declarations.add(file);
			}
		}
	}
	return [...declarations].sort();
}

function listDeclarationsInDirectory(directory: string): string[] {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) {
			return listDeclarationsInDirectory(path);
		}
		if (!entry.isFile() || !path.endsWith(".d.mts")) {
			return [];
		}
		const runtimePath = path.replace(/\.d\.mts$/, ".mjs");
		expect(existsSync(runtimePath), `${path} must have a runtime .mjs sibling`).toBe(true);
		return [path.split(sep).join("/")];
	});
}

function readDeclarationValueExports(path: string): string[] {
	const source = readFileSync(path, "utf8");
	const names = new Set<string>();
	for (const match of source.matchAll(/export\s+(?:declare\s+)?(?:function|const)\s+([A-Za-z0-9_]+)/g)) {
		assert.isDefined(match[1]);
		names.add(match[1]);
	}
	for (const match of source.matchAll(/export\s*\{([^}]+)\}\s*from/g)) {
		assert.isDefined(match[1]);
		for (const rawName of match[1].split(",")) {
			const name = rawName.trim().split(/\s+as\s+/)[1] ?? rawName.trim().split(/\s+as\s+/)[0];
			if (name !== undefined && name.length > 0) {
				names.add(name);
			}
		}
	}
	return [...names].sort();
}

async function readRuntimeExports(declarationPath: string): Promise<string[]> {
	const runtimePath = declarationPath.replace(/\.d\.mts$/, ".mjs");
	const module: unknown = await import(pathToFileURL(join(process.cwd(), runtimePath)).href);
	if (typeof module !== "object" || module === null) {
		return [];
	}
	return Object.keys(module)
		.filter((name) => name !== "default")
		.sort();
}

describe("maintainer script declaration contracts", () => {
	it("matches every shared and maintainer script .d.mts value export against its runtime .mjs exports", async () => {
		const declarations = listMaintainerDeclarations();
		expect(declarations.length).toBeGreaterThan(0);
		const entries = await Promise.all(
			declarations.map(async (declaration) => ({
				declaration,
				declared: readDeclarationValueExports(declaration),
				runtime: await readRuntimeExports(declaration),
			})),
		);
		for (const { declaration, declared, runtime } of entries) {
			expect(runtime, `${declaration} runtime exports`).toEqual(declared);
		}
	}, 30_000);
});
