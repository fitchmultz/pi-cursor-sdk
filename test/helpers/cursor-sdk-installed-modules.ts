import { readFileSync, readdirSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runInThisContext } from "node:vm";
import { Code, type ConnectError } from "@connectrpc/connect";
import ts from "@typescript/typescript6";
import { resolveInstalledPackageRoot } from "./installed-package.js";

// Test-only execution of installed SDK factories. No replacement SDK code is
// shipped; a missing module/loader seam fails the contract rather than guessing.
let installedFactories: ReturnType<typeof discoverInstalledCursorModules> | undefined;

type Declaration = ts.FunctionDeclaration | ts.ClassDeclaration;
type InstalledFunction = (...args: unknown[]) => unknown;
type Exports = Record<string, unknown>;

export function requireFunction(value: unknown): InstalledFunction {
	if (typeof value !== "function") {
		throw new Error("Expected a callable installed SDK binding");
	}
	return (...args) => {
		const result: unknown = Reflect.apply(value, undefined, args);
		return result;
	};
}

export function requireRecord(value: unknown): Exports {
	if (!isRecord(value)) {
		throw new Error("Expected an object in installed SDK output");
	}
	return value;
}

function isRecord(value: unknown): value is Exports {
	return value !== null && typeof value === "object";
}

interface InstalledModules {
	(name: string): Exports;
	factorySource: (name: string) => string;
	observeFactoryBinding: (name: string, binding: string) => unknown;
}

function declarationName(node: Declaration): string {
	if (!node.name) {
		throw new Error("Expected a named installed declaration");
	}
	return node.name.text;
}

export function installedCursorModuleDeclarations(source: string): {
	declarations: Map<string, Declaration>;
	execute: (node: Declaration) => unknown;
} {
	const ast = ts.createSourceFile(
		"installed-module.js",
		`({${source}})`,
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.JS,
	);
	const statement = ast.statements.at(0);
	if (
		!statement ||
		!ts.isExpressionStatement(statement) ||
		!ts.isParenthesizedExpression(statement.expression) ||
		!ts.isObjectLiteralExpression(statement.expression.expression)
	) {
		throw new Error("Installed module factory changed");
	}
	const factory = statement.expression.expression.properties.at(0);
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
		execute(declaration: Declaration): unknown {
			const selected = new Set<string>();
			const snippets: string[] = [];
			function include(node: ts.FunctionDeclaration | ts.ClassDeclaration) {
				const name = declarationName(node);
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
			return runInThisContext(`(() => { ${snippets.join("\n")}; return ${declarationName(declaration)}; })()`, {
				filename: join(resolveInstalledPackageRoot("@cursor/sdk"), "dist/esm/index.js"),
			});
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
	if (match?.[2] === undefined || match[2] === "") {
		throw new Error("Installed SDK entry path binding changed");
	}
	return match[2];
}

export async function installedCursorModules(): Promise<InstalledModules> {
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
	const evaluateInEntryScope = (expression: string): Exports =>
		requireRecord(
			requireFunction(runInThisContext(`((${entryPathBinding}) => (${expression}))`, { filename: entry }))(entry),
		);
	let discovered: Exports | undefined;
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
			discovered = evaluateInEntryScope(node.getText(ast));
			return;
		}
		if (!discovered) {
			ts.forEachChild(node, visit);
		}
	}
	visit(ast);
	const table = discovered;
	if (!table) {
		throw new Error("Installed SDK module table changed");
	}
	// Discover chunks by their exported module tables, never numeric bundle IDs.
	for (const name of readdirSync(join(root, "dist/esm")).filter(
		(file) => file.endsWith(".js") && file !== "index.js",
	)) {
		if (!readFileSync(join(root, "dist/esm", name), "utf8").includes("__webpack_esm_modules__")) {
			continue;
		}
		const chunk = requireRecord(await import(pathToFileURL(join(root, "dist/esm", name)).href));
		if (chunk["__webpack_esm_modules__"] !== undefined) {
			Object.assign(table, requireRecord(chunk["__webpack_esm_modules__"]));
		}
	}
	const require = createRequire(entry);
	const externals: Record<string, unknown> = {};
	// ESM factories can use both named and default Node imports. Preserve the
	// real namespace instead of presenting CommonJS require() as an ESM module.
	for (const name of new Set(
		Object.keys(table)
			.map((key) => key.replace(/\?.*$/, ""))
			.filter(isBuiltin),
	)) {
		externals[name] = await import(name);
	}
	// Reuse only unbound installed factories. Every caller gets fresh exports:
	// logger evaluation captures console methods and color environment state.
	return () => {
		const cache = new Map<string, unknown>();
		const load = Object.assign(
			(name: string): unknown => {
				let resolvedName = name;
				if (resolvedName.startsWith("/")) {
					const matches = Object.keys(table).filter((key) => key.endsWith(resolvedName));
					const firstMatch = matches.at(0);
					if (matches.length !== 1 || firstMatch === undefined) {
						throw new Error(`Installed SDK module suffix is ambiguous or absent: ${resolvedName}`);
					}
					resolvedName = firstMatch;
				}
				if (!resolvedName.startsWith(".")) {
					const external = resolvedName.replace(/\?.*$/, "");
					return externals[external] ?? require(external);
				}
				if (cache.has(resolvedName)) {
					return cache.get(resolvedName);
				}
				const factory = table[resolvedName];
				if (typeof factory !== "function") {
					throw new Error(`Installed SDK module missing: ${resolvedName}`);
				}
				const module = { exports: {} };
				cache.set(resolvedName, module.exports);
				requireFunction(factory)(module, module.exports, load);
				cache.set(resolvedName, module.exports);
				return module.exports;
			},
			{
				r: (target: object) => Object.defineProperty(target, "__esModule", { value: true }),
				d: (target: object, getters: Record<string, () => unknown>) => {
					for (const [key, get] of Object.entries(getters)) {
						Object.defineProperty(target, key, { enumerable: true, get });
					}
				},
				n: (value: unknown) => (isRecord(value) && value["__esModule"] === true ? () => value["default"] : () => value),
				o: (target: object, key: string) => Object.hasOwn(target, key),
				// Observe one discovered lexical binding in a fresh test-only factory.
				// Its installed body runs unchanged; no SDK file or production export changes.
				observeFactoryBinding: (name: string, binding: string): unknown => {
					if (!/^[A-Za-z_$][\w$]*$/.test(binding)) {
						throw new Error("Invalid installed binding name");
					}
					const factory = table[name];
					if (typeof factory !== "function") {
						throw new Error(`Installed SDK module missing: ${name}`);
					}
					const body = factory.toString();
					if (!body.endsWith("}")) {
						throw new Error("Installed SDK factory changed");
					}
					const observed = evaluateInEntryScope(`{${body.slice(0, -1)}; return ${binding}; }}`);
					const module = { exports: {} };
					cache.set(name, module.exports);
					const observe = observed[name];
					if (typeof observe !== "function") {
						throw new Error(`Installed SDK factory missing: ${name}`);
					}
					return requireFunction(observe)(module, module.exports, load);
				},
				factorySource: (name: string): string => {
					const factory = table[name];
					if (typeof factory !== "function") {
						throw new Error(`Installed SDK module missing: ${name}`);
					}
					return factory.toString();
				},
			},
		);
		return Object.assign((name: string) => requireRecord(load(name)), {
			factorySource: load.factorySource,
			observeFactoryBinding: load.observeFactoryBinding,
		});
	};
}

function isConnectErrorConstructor(value: unknown): value is typeof ConnectError {
	if (typeof value !== "function") {
		return false;
	}
	const sample: unknown = Reflect.construct(value, ["probe", Code.Unavailable]);
	return (
		sample instanceof Error &&
		"code" in sample &&
		sample.code === Code.Unavailable &&
		"rawMessage" in sample &&
		sample.rawMessage === "probe"
	);
}

export function installedCursorConnect(modules: InstalledModules): {
	ConnectError: typeof ConnectError;
	Code: Pick<typeof Code, "Unauthenticated" | "Unavailable">;
} {
	const [ctor] = Object.values(modules("/@connectrpc/connect/dist/esm/connect-error.js"));
	const [codes] = Object.values(modules("/@connectrpc/connect/dist/esm/code.js"));
	const { Unauthenticated, Unavailable } = requireRecord(codes);
	if (
		!isConnectErrorConstructor(ctor) ||
		Unauthenticated !== Code.Unauthenticated ||
		Unavailable !== Code.Unavailable
	) {
		throw new Error("Installed Connect contract changed");
	}
	return { ConnectError: ctor, Code: { Unauthenticated, Unavailable } };
}
