import { readFileSync, readdirSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runInThisContext } from "node:vm";
import ts from "@typescript/typescript6";
import { resolveInstalledPackageRoot } from "./installed-package.js";

// Test-only execution of installed SDK factories. No replacement SDK code is
// shipped; a missing module/loader seam fails the contract rather than guessing.
let installedFactories: ReturnType<typeof discoverInstalledCursorModules> | undefined;

export function installedCursorModuleDeclarations(source: string) {
	const ast = ts.createSourceFile(
		"installed-module.js",
		`({${source}})`,
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.JS,
	);
	const statement = ast.statements[0];
	if (
		!statement ||
		!ts.isExpressionStatement(statement) ||
		!ts.isParenthesizedExpression(statement.expression) ||
		!ts.isObjectLiteralExpression(statement.expression.expression)
	) {
		throw new Error("Installed module factory changed");
	}
	const factory = statement.expression.expression.properties[0];
	if (!factory || !ts.isMethodDeclaration(factory) || !factory.body) {
		throw new Error("Installed module factory body changed");
	}
	const declarations = new Map<string, ts.FunctionDeclaration | ts.ClassDeclaration>();
	for (const node of factory.body.statements) {
		if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) {
			declarations.set(node.name.text, node);
		}
	}
	return {
		declarations,
		execute<T>(declaration: ts.FunctionDeclaration | ts.ClassDeclaration): T {
			const selected = new Set<string>();
			const snippets: string[] = [];
			function include(node: ts.FunctionDeclaration | ts.ClassDeclaration) {
				const name = node.name!.text;
				if (selected.has(name)) {
					return;
				}
				selected.add(name);
				function references(child: ts.Node) {
					const expression =
						ts.isCallExpression(child) ||
						ts.isNewExpression(child) ||
						(ts.isExpressionWithTypeArguments(child) && ts.isHeritageClause(child.parent))
							? child.expression
							: undefined;
					if (expression && ts.isIdentifier(expression)) {
						const dependency = declarations.get(expression.text);
						if (dependency) {
							include(dependency);
						}
					}
					ts.forEachChild(child, references);
				}
				references(node);
				snippets.push(node.getText(ast));
			}
			include(declaration);
			// Only the installed declarations run; VM coordinates are harness-relative.
			return runInThisContext(`(() => { ${snippets.join("\n")}; return ${declaration.name!.text}; })()`, {
				filename: join(resolveInstalledPackageRoot("@cursor/sdk"), "dist/esm/index.js"),
			}) as T;
		},
	};
}

/**
 * The installed entry binds its own file path at module scope
 * (`fileURLToPath(import.meta.url)`) and module factories read that binding
 * lexically. Discover its minified name so a test-only evaluation can supply
 * the path explicitly instead of leaving the factories with a free variable.
 */
export function installedCursorEntryPathBinding(entrySource: string): string {
	const match = /^import\{fileURLToPath as ([\w$]+)\}from"node:url";var ([\w$]+)=\1\(import\.meta\.url\);/.exec(
		entrySource,
	);
	if (!match) {
		throw new Error("Installed SDK entry path binding changed");
	}
	return match[2]!;
}

export async function installedCursorModules() {
	if (!installedFactories) {
		installedFactories = discoverInstalledCursorModules();
	}
	return (await installedFactories)();
}

async function discoverInstalledCursorModules() {
	const root = resolveInstalledPackageRoot("@cursor/sdk");
	const entry = join(root, "dist/esm/index.js");
	const source = readFileSync(entry, "utf8");
	const ast = ts.createSourceFile(entry, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
	const entryPathBinding = installedCursorEntryPathBinding(source);
	// Evaluate installed text with the entry's own path bound, as in the real module.
	const evaluateInEntryScope = <T>(expression: string): T =>
		(runInThisContext(`((${entryPathBinding}) => (${expression}))`, { filename: entry }) as (path: string) => T)(entry);
	let table: Record<string, any> | undefined;
	function visit(node: ts.Node): void {
		if (
			ts.isObjectLiteralExpression(node) &&
			node.properties.some(
				(property) =>
					property.name &&
					ts.isStringLiteral(property.name) &&
					property.name.text === "./src/agent/store/sdk-state-root.ts",
			)
		) {
			table = evaluateInEntryScope(node.getText(ast));
			return;
		}
		if (!table) {
			ts.forEachChild(node, visit);
		}
	}
	visit(ast);
	if (!table) {
		throw new Error("Installed SDK module table changed");
	}
	// Discover chunks by their exported module tables, never numeric bundle IDs.
	for (const name of readdirSync(join(root, "dist/esm")).filter(
		(name) => name.endsWith(".js") && name !== "index.js",
	)) {
		if (!readFileSync(join(root, "dist/esm", name), "utf8").includes("__webpack_esm_modules__")) {
			continue;
		}
		const chunk = await import(pathToFileURL(join(root, "dist/esm", name)).href);
		Object.assign(table, chunk.__webpack_esm_modules__);
	}
	const require = createRequire(entry);
	const externals: Record<string, unknown> = {};
	// ESM factories can use both named and default Node imports. Preserve the
	// real namespace instead of presenting CommonJS require() as an ESM module.
	for (const name of new Set(
		Object.keys(table)
			.map((name) => name.replace(/\?.*$/, ""))
			.filter(isBuiltin),
	)) {
		externals[name] = await import(name);
	}
	// Reuse only unbound installed factories. Every caller gets fresh exports:
	// logger evaluation captures console methods and color environment state.
	return () => {
		const cache: Record<string, any> = {};
		const load = Object.assign(
			(name: string): any => {
				let resolvedName = name;
				if (resolvedName.startsWith("/")) {
					const matches = Object.keys(table!).filter((key) => key.endsWith(resolvedName));
					if (matches.length !== 1) {
						throw new Error(`Installed SDK module suffix is ambiguous or absent: ${resolvedName}`);
					}
					resolvedName = matches[0]!;
				}
				if (!resolvedName.startsWith(".")) {
					const external = resolvedName.replace(/\?.*$/, "");
					return externals[external] ?? require(external);
				}
				if (cache[resolvedName]) {
					return cache[resolvedName];
				}
				const factory = table![resolvedName];
				if (!factory) {
					throw new Error(`Installed SDK module missing: ${resolvedName}`);
				}
				const module = { exports: {} };
				cache[resolvedName] = module.exports;
				factory(module, module.exports, load);
				cache[resolvedName] = module.exports;
				return module.exports;
			},
			{
				r: (target: object) => Object.defineProperty(target, "__esModule", { value: true }),
				d: (target: object, getters: Record<string, () => unknown>) => {
					for (const [key, get] of Object.entries(getters)) {
						Object.defineProperty(target, key, { enumerable: true, get });
					}
				},
				n: (value: any) => (value?.__esModule ? () => value.default : () => value),
				o: (target: object, key: string) => Object.hasOwn(target, key),
				// Observe one discovered lexical binding in a fresh test-only factory.
				// Its installed body runs unchanged; no SDK file or production export changes.
				observeFactoryBinding: <T>(name: string, binding: string): T => {
					if (!/^[A-Za-z_$][\w$]*$/.test(binding)) {
						throw new Error("Invalid installed binding name");
					}
					const factory = table![name];
					if (!factory) {
						throw new Error(`Installed SDK module missing: ${name}`);
					}
					const source = factory.toString();
					if (!source.endsWith("}")) {
						throw new Error("Installed SDK factory changed");
					}
					const observed = evaluateInEntryScope<Record<string, (...args: unknown[]) => T>>(
						`{${source.slice(0, -1)}; return ${binding}; }}`,
					);
					const module = { exports: {} };
					cache[name] = module.exports;
					const observe = observed[name];
					if (!observe) {
						throw new Error(`Installed SDK factory missing: ${name}`);
					}
					return observe(module, module.exports, load);
				},
				factorySource: (name: string): string => {
					const factory = table![name];
					if (!factory) {
						throw new Error(`Installed SDK module missing: ${name}`);
					}
					return factory.toString();
				},
			},
		);
		return load;
	};
}

export function installedCursorConnect(modules: Awaited<ReturnType<typeof installedCursorModules>>) {
	const [ConnectError] = Object.values(modules("/@connectrpc/connect/dist/esm/connect-error.js"));
	const [Code] = Object.values(modules("/@connectrpc/connect/dist/esm/code.js"));
	return {
		ConnectError: ConnectError as typeof import("@connectrpc/connect").ConnectError,
		Code: Code as typeof import("@connectrpc/connect").Code,
	};
}
