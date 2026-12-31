import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";

const reportSchema = z.object({
	diagnostics: z.array(z.object({ filename: z.string(), message: z.string(), code: z.string().optional() })),
});

function lint(files: Record<string, string>) {
	const dir = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-compiler-comments-"));
	try {
		const paths = Object.entries(files).map(([name, content]) => {
			const path = join(dir, name);
			writeFileSync(path, content);
			return path;
		});
		const result = spawnSync(
			process.execPath,
			[resolve("node_modules/oxlint/bin/oxlint"), "-c", resolve(".oxlintrc.json"), "--format=json", ...paths],
			{ encoding: "utf8" },
		);
		if (result.error !== undefined) {
			throw result.error;
		}
		const { diagnostics } = reportSchema.parse(JSON.parse(result.stdout));
		return { status: result.status, stderr: result.stderr, diagnostics };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

it("checks compiler comments across languages and rejects undocumented and self-disabling directives", () => {
	const cases = {
		"triple.ts": "/// @ts-nocheck",
		"case.ts": "// @TS-NOCHECK",
		"kelvin.ts": "// @TS-NOCHECKK\nexport const value: string = 1;",
		"carriage.ts": "/* text\r * @ts-ignore */\nexport const value: string = 1;",
		"separator.ts": "/* text\u2028 * @ts-ignore */\nexport const value: string = 1;",
		"paragraph.ts": "/* text\u2029 * @ts-ignore */\nexport const value: string = 1;",
		"block.ts": "/** @ts-nocheck */",
		"suffix.mjs": "// @ts-ignoreSuffix",
		"inline.ts": "export const sample = `value ${/* @ts-ignore */ 1}`;",
		"js.js": "// @ts-expect-error checked js",
		"cjs.cjs": "/* @TS-IGNORE */",
		"bom.test-d.ts": "// \ufeff@ts-expect-error: native rule misses the prefix",
		"legacy.ts": "export const x = 1; // eslint-disable-line",
		"range.ts": "/* oxlint-disable no-var -- range */",
		"same-line.ts": "export var x = 1; // oxlint-disable-line no-var -- same line",
		"undocumented.ts": "// oxlint-disable-next-line no-var\nexport var x = 1;",
	};
	const result = lint({
		...cases,
		"blanket.ts": "/* oxlint-disable */",
		"native.ts": "// oxlint-disable-next-line typescript/ban-ts-comment -- bypass\n// @ts-ignore",
		"plugin.ts": "// oxlint-disable-next-line compiler-comments/ban-ts-comment -- bypass\n// @ts-ignore",
		"short.test-d.ts": "// @ts-expect-error: short\nexport const x: number = false;",
	});
	expect(result.status, result.stderr).toBe(1);
	const forFile = (name: string) => result.diagnostics.filter(({ filename }) => basename(filename) === name);
	for (const filename of Object.keys(cases)) {
		expect(forFile(filename), filename).toContainEqual(
			expect.objectContaining({ code: "compiler-comments(ban-ts-comment)" }),
		);
	}
	for (const filename of ["blanket.ts", "native.ts", "plugin.ts"]) {
		expect(
			forFile(filename).some(({ message }) => message.includes("Disabling")),
			filename,
		).toBe(true);
	}
	expect(forFile("short.test-d.ts")).toContainEqual(expect.objectContaining({ code: "typescript(ban-ts-comment)" }));
});

it("allows literals, described negative tests, and documented single-operation directives", () => {
	const result = lint({
		"literals.ts": 'export const s = ["// @ts-ignore", /@ts-nocheck/, `/* eslint-disable */`];',
		"prose.ts": "// Explaining why @ts-ignore is unsafe.\nexport const x = 1;",
		"valid.test-d.ts": "// @ts-expect-error: boolean is not a number\nexport const x: number = false;",
		"local.ts":
			"// oxlint-disable-next-line no-var -- verify a documented single-operation disable\nvar x = 1;\nexport const y = x;",
	});
	expect(result.status, result.stderr).toBe(0);
	expect(result.diagnostics).toEqual([]);
});
