import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import ts from "@typescript/typescript6";
import { describe, expect, it } from "vitest";

const CODE_DIRS = ["src", "shared", "scripts", "test", "tools"] as const;
const CODE_EXTENSIONS = new Set([".ts", ".mts", ".cts", ".tsx", ".js", ".mjs", ".cjs", ".jsx"]);
const SKIPPED_SEGMENTS = new Set(["node_modules", "dist"]);

// Covers the comment-directive gap missed by Oxlint's stock ban-ts-comment rule:
// triple-slash and case-variant TS suppression directives, checked JS/MJS/CJS files,
// and legacy ESLint disable directives in real source comments.
const FORBIDDEN_COMMENT_DIRECTIVES: ReadonlyArray<{ label: string; pattern: RegExp; allowInTypeTests?: boolean }> = [
	{ label: "ts-ignore comment directive", pattern: /@ts-ignore\b/i },
	{ label: "ts-nocheck comment directive", pattern: /@ts-nocheck\b/i },
	{ label: "ts-expect-error outside type tests", pattern: /@ts-expect-error\b/i, allowInTypeTests: true },
	{ label: "legacy eslint-disable directive", pattern: /\beslint-disable\b/i },
];

const TYPE_TEST_FILE_RE = /\.(?:test|spec)-d\.[cm]?tsx?$/;

interface CommentViolation {
	filePath: string;
	line: number;
	label: string;
	snippet: string;
}

function listCodeFilesInDir(dir: string): string[] {
	if (!existsSync(dir)) {
		return [];
	}
	const files: string[] = [];
	for (const entry of readdirSync(dir)) {
		if (SKIPPED_SEGMENTS.has(entry)) {
			continue;
		}
		const path = join(dir, entry);
		const stats = statSync(path);
		if (stats.isDirectory()) {
			files.push(...listCodeFilesInDir(path));
		} else if (CODE_EXTENSIONS.has(extname(path))) {
			files.push(path);
		}
	}
	return files;
}

function listRepositoryCodeFiles(): string[] {
	const rootFiles = readdirSync(".")
		.filter((entry) => CODE_EXTENSIONS.has(extname(entry)) && statSync(entry).isFile())
		.sort((a, b) => a.localeCompare(b));
	const dirFiles = CODE_DIRS.flatMap((dir) => listCodeFilesInDir(dir)).sort((a, b) => a.localeCompare(b));
	return [...rootFiles, ...dirFiles];
}

const CANDIDATE_DIRECTIVE_RE = /@ts-(?:ignore|nocheck|expect-error)\b|\beslint-disable\b/i;

function scanCommentDirectives(filePath: string, text: string): CommentViolation[] {
	if (!CANDIDATE_DIRECTIVE_RE.test(text)) {
		return [];
	}
	const isTypeTest = TYPE_TEST_FILE_RE.test(filePath);
	const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, false);
	const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard);
	const violations: CommentViolation[] = [];

	function scanTrivia(start: number, end: number): void {
		if (end <= start) {
			return;
		}
		scanner.setText(text, start, end - start);
		let token = scanner.scan();
		while (token !== ts.SyntaxKind.EndOfFileToken) {
			if (token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia) {
				const commentText = scanner.getTokenText();
				const commentPos = scanner.getTokenStart();
				for (const { label, pattern, allowInTypeTests } of FORBIDDEN_COMMENT_DIRECTIVES) {
					if (allowInTypeTests === true && isTypeTest) {
						continue;
					}
					const match = pattern.exec(commentText);
					if (match !== null) {
						const { line } = sourceFile.getLineAndCharacterOfPosition(commentPos + match.index);
						violations.push({
							filePath,
							line: line + 1,
							label,
							snippet: commentText.trim().split(/\r?\n/, 1)[0] ?? commentText.trim(),
						});
					}
				}
			}
			token = scanner.scan();
		}
	}

	let lastEnd = 0;
	function visit(node: ts.Node): void {
		if (ts.isJSDoc(node)) {
			return;
		}
		const children = node.getChildren(sourceFile);
		if (children.length === 0) {
			if (node.kind === ts.SyntaxKind.SyntaxList) {
				return;
			}
			const tokenStart = node.kind === ts.SyntaxKind.EndOfFileToken ? node.end : node.getStart(sourceFile, false);
			scanTrivia(lastEnd, tokenStart);
			lastEnd = node.end;
			return;
		}
		for (const child of children) {
			visit(child);
		}
	}

	visit(sourceFile);
	scanTrivia(lastEnd, text.length);
	return violations;
}

describe("comment-directive typing safety", () => {
	it("forbids ts-ignore, ts-nocheck, and legacy eslint-disable comments across all code files", () => {
		const violations: string[] = [];
		for (const file of listRepositoryCodeFiles()) {
			const text = readFileSync(file, "utf8");
			for (const violation of scanCommentDirectives(file, text)) {
				violations.push(`${violation.filePath}:${violation.line}: ${violation.label}: ${violation.snippet}`);
			}
		}

		expect(violations).toEqual([]);
	});

	it("catches triple-slash, case-variant, JS/MJS/CJS, and JSDoc directives while ignoring literals", () => {
		const tsSample = [
			"#!/usr/bin/env node",
			"/// @ts-nocheck",
			"// @TS-NOCHECK",
			"const s = '// @ts-ignore';",
			"const r = /\\/\\/ @ts-nocheck/;",
			"const t = `/* eslint-disable */`;",
			"const u = `value ${/* @ts-ignore */ 1 /* eslint-disable-next-line */}`;",
			"/** @ts-nocheck */",
			"export const ok = u + s + String(r) + t;",
		].join("\n");

		expect(scanCommentDirectives("sample.ts", tsSample).map((v) => `${v.line}:${v.label}`)).toEqual([
			"2:ts-nocheck comment directive",
			"3:ts-nocheck comment directive",
			"7:ts-ignore comment directive",
			"7:legacy eslint-disable directive",
			"8:ts-nocheck comment directive",
		]);

		expect(
			scanCommentDirectives(
				"sample.mjs",
				"// @ts-nocheck\n// @ts-expect-error checked js\nexport const x = 1; // eslint-disable-line\n",
			).map((v) => `${v.line}:${v.label}`),
		).toEqual([
			"1:ts-nocheck comment directive",
			"2:ts-expect-error outside type tests",
			"3:legacy eslint-disable directive",
		]);

		expect(
			scanCommentDirectives("sample.test-d.ts", "// @ts-expect-error negative compile test\nexport const x = 1;\n"),
		).toEqual([]);

		expect(
			scanCommentDirectives("sample.cjs", "/* @TS-IGNORE */\nmodule.exports = {};\n").map(
				(v) => `${v.line}:${v.label}`,
			),
		).toEqual(["1:ts-ignore comment directive"]);
	});
});
