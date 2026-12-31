import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "@typescript/typescript6";
import { describe, expect, it } from "vitest";

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((entry) => {
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) {
			return sourceFiles(path);
		}
		return /\.(?:[mc]?ts|tsx)$/.test(path) && !/\.d\.(?:[mc]?ts|tsx)$/.test(path) ? [path] : [];
	});
}

function sharedRuntimeFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((entry) => {
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) {
			return sharedRuntimeFiles(path);
		}
		return /\.[cm]?js$/.test(path) ? [path] : [];
	});
}

function runtimeModuleFiles(
	srcDir: string = join(process.cwd(), "src"),
	sharedDir: string = join(process.cwd(), "shared"),
): string[] {
	return [...sourceFiles(srcDir), ...sharedRuntimeFiles(sharedDir)];
}

function scriptKind(path: string): ts.ScriptKind {
	if (path.endsWith(".tsx")) {
		return ts.ScriptKind.TSX;
	}
	if (/\.[mc]?ts$/.test(path)) {
		return ts.ScriptKind.TS;
	}
	return ts.ScriptKind.JS;
}

const parsedSources = new Map<string, ts.SourceFile>();
function sourceFile(path: string): ts.SourceFile {
	let source = parsedSources.get(path);
	if (!source) {
		source = ts.createSourceFile(path, readFileSync(path, "utf-8"), ts.ScriptTarget.Latest, true, scriptKind(path));
		parsedSources.set(path, source);
	}
	return source;
}

function moduleText(node: ts.ImportDeclaration | ts.ExportDeclaration): string | undefined {
	return node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : undefined;
}

const PI_HOST_PEER_PREFIXES = ["@earendil-works/pi-"] as const;
const PI_HOST_PEER_ROOTS = ["@sinclair/typebox", "typebox"] as const;

function isPiHostPeer(specifier: string): boolean {
	return (
		PI_HOST_PEER_PREFIXES.some((prefix) => specifier.startsWith(prefix)) ||
		PI_HOST_PEER_ROOTS.some((root) => specifier === root || specifier.startsWith(`${root}/`))
	);
}

// With verbatimModuleSyntax, inline type specifiers still emit an empty import or export.
function isRuntimeImport(node: ts.ImportDeclaration): boolean {
	return node.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword;
}

function isCursorSdkSpecifier(specifier: string): boolean {
	return specifier === "@cursor/sdk" || specifier.startsWith("@cursor/sdk/");
}

function isAllowedCursorSdkStaticImport(relativePath: string, specifier: string): boolean {
	// Compiled Bun Pi omits bare deps reached only via runtime dynamic import (#228);
	// the relative bootstrap keeps @cursor/sdk statically reachable while loading lazily.
	return relativePath.endsWith("src/cursor-sdk-bootstrap.ts") && specifier === "@cursor/sdk";
}

function isAllowedBridgeRunStaticImport(relativePath: string): boolean {
	return relativePath.endsWith("src/cursor-pi-tool-bridge-server.ts");
}

function isAllowedCursorSdkDynamicImport(relativePath: string, specifier: string): boolean {
	return relativePath.endsWith("src/cursor-session-store.ts") && specifier === "@cursor/sdk/sqlite";
}

function isMcpRuntimeSpecifier(specifier: string): boolean {
	return specifier.startsWith("@modelcontextprotocol/") || specifier === "@hono/node-server";
}

function isAllowedMcpRuntimeImport(relativePath: string, specifier: string): boolean {
	return (
		(relativePath.endsWith("src/cursor-pi-tool-bridge-run.ts") && specifier === "@modelcontextprotocol/server") ||
		(relativePath.endsWith("src/cursor-pi-tool-bridge-server.ts") &&
			(specifier === "@modelcontextprotocol/hono" || specifier === "@hono/node-server"))
	);
}

function checkRuntimeImportNode(
	node: ts.ImportDeclaration,
	relativePath: string,
	source: ts.SourceFile,
	offenders: string[],
): void {
	if (!isRuntimeImport(node)) {
		return;
	}
	const specifier = moduleText(node);
	if (specifier === undefined) {
		return;
	}
	const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
	if (isCursorSdkSpecifier(specifier) && !isAllowedCursorSdkStaticImport(relativePath, specifier)) {
		offenders.push(`${relativePath}:${line}: runtime import ${specifier}`);
	}
	if (isMcpRuntimeSpecifier(specifier) && !isAllowedMcpRuntimeImport(relativePath, specifier)) {
		offenders.push(`${relativePath}:${line}: runtime import ${specifier}`);
	}
	if (specifier === "./cursor-pi-tool-bridge-run.js" && !isAllowedBridgeRunStaticImport(relativePath)) {
		offenders.push(`${relativePath}:${line}: runtime import bridge run implementation`);
	}
}

function checkRuntimeExportNode(
	node: ts.ExportDeclaration,
	relativePath: string,
	source: ts.SourceFile,
	offenders: string[],
): void {
	if (node.isTypeOnly) {
		return;
	}
	const specifier = moduleText(node);
	if (specifier === undefined) {
		return;
	}
	const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
	if (isCursorSdkSpecifier(specifier) || isMcpRuntimeSpecifier(specifier)) {
		offenders.push(`${relativePath}:${line}: runtime export ${specifier}`);
	}
}

function collectRuntimeSdkEdges(paths: string[] = sourceFiles(join(process.cwd(), "src"))): string[] {
	const offenders: string[] = [];
	for (const path of paths) {
		const relativePath = relative(process.cwd(), path).replace(/\\/g, "/");
		const source = sourceFile(path);
		const visit = (node: ts.Node): void => {
			if (ts.isImportDeclaration(node)) {
				checkRuntimeImportNode(node, relativePath, source, offenders);
			}
			if (ts.isExportDeclaration(node)) {
				checkRuntimeExportNode(node, relativePath, source, offenders);
			}
			if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
				const argument = node.arguments[0];
				if (argument && ts.isStringLiteralLike(argument)) {
					const specifier = argument.text;
					if (isCursorSdkSpecifier(specifier) && !isAllowedCursorSdkDynamicImport(relativePath, specifier)) {
						offenders.push(
							`${relativePath}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: dynamic import ${specifier} outside runtime loader`,
						);
					}
					if (isMcpRuntimeSpecifier(specifier) && !isAllowedMcpRuntimeImport(relativePath, specifier)) {
						offenders.push(
							`${relativePath}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: dynamic import ${specifier} outside bridge runtime`,
						);
					}
				}
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	return offenders;
}

interface RuntimeModuleInfo {
	path: string;
	relativePath: string;
	runtimeHostPeers: string[];
	staticRelativeSpecifiers: string[];
	dynamicImports: Array<{ line: number; specifier: string | undefined }>;
	nativeHostPeerSpecifiers: Array<{ line: number; specifier: string }>;
	nativeLoaderOffenses: Array<{ line: number; message: string }>;
	runtimeImportEquals: Array<{ line: number; specifier: string }>;
	unsupportedRuntimeReason: string | undefined;
}

function resolveSourceSpecifier(
	importerPath: string,
	specifier: string,
	sourcePaths: ReadonlySet<string>,
): string | undefined {
	if (!specifier.startsWith(".")) {
		return undefined;
	}
	const resolved = resolve(dirname(importerPath), specifier);
	let emittedSource: string[] = [];
	if (resolved.endsWith(".mjs")) {
		emittedSource = [resolved.replace(/\.mjs$/, ".mts")];
	} else if (resolved.endsWith(".cjs")) {
		emittedSource = [resolved.replace(/\.cjs$/, ".cts")];
	} else if (resolved.endsWith(".js")) {
		emittedSource = [resolved.replace(/\.js$/, ".ts"), resolved.replace(/\.js$/, ".tsx")];
	}
	const candidates = [
		...emittedSource,
		resolved,
		...[".ts", ".tsx", ".mts", ".cts"].map((extension) => `${resolved}${extension}`),
		...["index.ts", "index.tsx", "index.mts", "index.cts"].map((entry) => join(resolved, entry)),
	];
	return candidates.find((candidate) => sourcePaths.has(candidate));
}

function isErasedStringLiteral(node: ts.StringLiteralLike): boolean {
	const parent = node.parent;
	return (
		(ts.isImportDeclaration(parent) && parent.moduleSpecifier === node && !isRuntimeImport(parent)) ||
		(ts.isExportDeclaration(parent) && parent.moduleSpecifier === node && parent.isTypeOnly) ||
		ts.isLiteralTypeNode(parent) ||
		(ts.isExternalModuleReference(parent) && ts.isImportEqualsDeclaration(parent.parent) && parent.parent.isTypeOnly)
	);
}

function isInTypeQuery(node: ts.Node): boolean {
	return Boolean(ts.findAncestor(node.parent, ts.isTypeQueryNode));
}

function isAmbientModuleName(node: ts.StringLiteralLike): boolean {
	const parent = node.parent;
	return (
		ts.isModuleDeclaration(parent) &&
		parent.name === node &&
		Boolean(parent.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword))
	);
}

function isStaticOrErasedModuleSpecifier(node: ts.StringLiteralLike): boolean {
	const parent = node.parent;
	return (
		isErasedStringLiteral(node) ||
		(ts.isImportDeclaration(parent) && parent.moduleSpecifier === node) ||
		(ts.isExportDeclaration(parent) && parent.moduleSpecifier === node)
	);
}

function isCanonicalCreateRequireImport(node: ts.StringLiteralLike): boolean {
	const parent = node.parent;
	if (!ts.isImportDeclaration(parent) || parent.moduleSpecifier !== node || node.text !== "node:module") {
		return false;
	}
	const clause = parent.importClause;
	const bindings = clause?.namedBindings;
	return Boolean(
		clause &&
		clause.phaseModifier !== ts.SyntaxKind.TypeKeyword &&
		!clause.name &&
		!parent.attributes &&
		bindings &&
		ts.isNamedImports(bindings) &&
		bindings.elements.length === 1 &&
		bindings.elements[0] &&
		!bindings.elements[0].isTypeOnly &&
		!bindings.elements[0].propertyName &&
		bindings.elements[0].name.text === "createRequire",
	);
}

function getUnsupportedRuntimeReason(path: string): string | undefined {
	if (path.endsWith(".cts")) {
		return "CommonJS .cts source is unsupported by the host-peer guard";
	}
	if (path.endsWith(".cjs")) {
		return "CommonJS .cjs shared runtime is unsupported by the host-peer guard";
	}
	return undefined;
}

function recordStaticEdge(specifier: string | undefined, info: RuntimeModuleInfo): void {
	if (specifier === undefined) {
		return;
	}
	if (isPiHostPeer(specifier)) {
		info.runtimeHostPeers.push(specifier);
	}
	if (specifier.startsWith(".")) {
		info.staticRelativeSpecifiers.push(specifier);
	}
}

function inspectCanonicalNativeIdentifier(
	node: ts.Identifier,
	source: ts.SourceFile,
	nativeRequireNames: ReadonlySet<string>,
	info: RuntimeModuleInfo,
): void {
	if (isInTypeQuery(node)) {
		return;
	}
	const parent = node.parent;
	if (nativeRequireNames.has(node.text)) {
		const isDeclaration = ts.isVariableDeclaration(parent) && parent.name === node;
		const isResolveReceiver =
			ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text === "resolve";
		if (!isDeclaration && !isResolveReceiver) {
			info.nativeLoaderOffenses.push({
				line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
				message: `${node.text} created by createRequire may only be used via ${node.text}.resolve`,
			});
		}
	}
	if (node.text === "createRequire") {
		const call = ts.isCallExpression(parent) && parent.expression === node ? parent : undefined;
		const declaration = call?.parent;
		const isImportBinding = ts.isImportSpecifier(parent);
		const initializesNamedLoader =
			declaration !== undefined &&
			ts.isVariableDeclaration(declaration) &&
			declaration.initializer === call &&
			ts.isIdentifier(declaration.name);
		if (!isImportBinding && !initializesNamedLoader) {
			info.nativeLoaderOffenses.push({
				line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
				message: "createRequire may only initialize a named resolve-only loader",
			});
		}
	}
}

function inspectHostPeerStringLiteral(
	node: ts.StringLiteralLike,
	source: ts.SourceFile,
	isCanonicalNativeModule: boolean,
	info: RuntimeModuleInfo,
): void {
	if (isPiHostPeer(node.text) && !isStaticOrErasedModuleSpecifier(node) && !isAmbientModuleName(node)) {
		info.nativeHostPeerSpecifiers.push({
			line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
			specifier: node.text,
		});
	}
	if (
		(node.text === "node:module" || node.text === "module") &&
		!isErasedStringLiteral(node) &&
		!isAmbientModuleName(node)
	) {
		let message: string | undefined;
		if (!isCanonicalNativeModule) {
			message = `native module loader ${node.text} outside src/cursor-ripgrep-path.ts`;
		} else if (!isCanonicalCreateRequireImport(node)) {
			message = 'src/cursor-ripgrep-path.ts must use import { createRequire } from "node:module"';
		}
		if (message !== undefined) {
			info.nativeLoaderOffenses.push({
				line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
				message,
			});
		}
	}
}

function inspectHostPeerNode(
	node: ts.Node,
	source: ts.SourceFile,
	isCanonicalNativeModule: boolean,
	nativeRequireNames: ReadonlySet<string>,
	info: RuntimeModuleInfo,
): void {
	if (ts.isImportDeclaration(node) && isRuntimeImport(node)) {
		recordStaticEdge(moduleText(node), info);
	}
	if (ts.isExportDeclaration(node) && !node.isTypeOnly) {
		recordStaticEdge(moduleText(node), info);
	}
	if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
		const argument = node.arguments[0];
		info.dynamicImports.push({
			line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
			specifier: argument && ts.isStringLiteralLike(argument) ? argument.text : undefined,
		});
	}
	if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)) {
		const expression = node.moduleReference.expression;
		info.runtimeImportEquals.push({
			line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
			specifier: ts.isStringLiteralLike(expression) ? expression.text : "<non-literal>",
		});
	}
	if (ts.isStringLiteralLike(node)) {
		inspectHostPeerStringLiteral(node, source, isCanonicalNativeModule, info);
	}
	if (isCanonicalNativeModule && ts.isIdentifier(node)) {
		inspectCanonicalNativeIdentifier(node, source, nativeRequireNames, info);
	}
}

function collectUnsafeHostPeerLoads(
	paths: string[] = runtimeModuleFiles(),
	nativeModuleLoaderPath: string = join(process.cwd(), "src", "cursor-ripgrep-path.ts"),
): string[] {
	const sourcePaths = new Set(paths);
	const modules = new Map<string, RuntimeModuleInfo>();
	const canonicalNativeModulePath = resolve(nativeModuleLoaderPath);

	for (const path of paths) {
		const isCanonicalNativeModule = resolve(path) === canonicalNativeModulePath;
		const source = sourceFile(path);
		const nativeRequireNames = new Set<string>();
		if (isCanonicalNativeModule) {
			const collectNativeRequireNames = (node: ts.Node): void => {
				if (
					ts.isVariableDeclaration(node) &&
					ts.isIdentifier(node.name) &&
					node.initializer &&
					ts.isCallExpression(node.initializer) &&
					ts.isIdentifier(node.initializer.expression) &&
					node.initializer.expression.text === "createRequire"
				) {
					nativeRequireNames.add(node.name.text);
				}
				ts.forEachChild(node, collectNativeRequireNames);
			};
			collectNativeRequireNames(source);
		}
		const info: RuntimeModuleInfo = {
			path,
			relativePath: relative(process.cwd(), path).replace(/\\/g, "/"),
			runtimeHostPeers: [],
			staticRelativeSpecifiers: [],
			dynamicImports: [],
			nativeHostPeerSpecifiers: [],
			nativeLoaderOffenses: [],
			runtimeImportEquals: [],
			unsupportedRuntimeReason: getUnsupportedRuntimeReason(path),
		};
		const visit = (node: ts.Node): void => {
			inspectHostPeerNode(node, source, isCanonicalNativeModule, nativeRequireNames, info);
			ts.forEachChild(node, visit);
		};
		visit(source);
		modules.set(path, info);
	}

	const findHostPeer = (startPath: string): string | undefined => {
		const pending = [startPath];
		const visited = new Set<string>();
		while (pending.length > 0) {
			const path = pending.pop();
			if (path === undefined || visited.has(path)) {
				continue;
			}
			visited.add(path);
			const info = modules.get(path);
			if (!info) {
				continue;
			}
			const firstHostPeer = info.runtimeHostPeers[0];
			if (firstHostPeer !== undefined) {
				return `${info.relativePath} -> ${firstHostPeer}`;
			}
			for (const specifier of info.staticRelativeSpecifiers) {
				const target = resolveSourceSpecifier(path, specifier, sourcePaths);
				if (target === undefined) {
					return `${info.relativePath} -> unresolved static import ${specifier}`;
				}
				pending.push(target);
			}
		}
		return undefined;
	};

	const offenders: string[] = [];
	for (const info of modules.values()) {
		if (info.unsupportedRuntimeReason !== undefined) {
			offenders.push(`${info.relativePath}:1: ${info.unsupportedRuntimeReason}`);
		}
		for (const load of info.nativeHostPeerSpecifiers) {
			offenders.push(`${info.relativePath}:${load.line}: native host-peer specifier ${load.specifier}`);
		}
		for (const load of info.nativeLoaderOffenses) {
			offenders.push(`${info.relativePath}:${load.line}: ${load.message}`);
		}
		for (const load of info.runtimeImportEquals) {
			offenders.push(`${info.relativePath}:${load.line}: runtime import-equals ${load.specifier}`);
		}
		for (const dynamicImport of info.dynamicImports) {
			if (dynamicImport.specifier === undefined || dynamicImport.specifier.length === 0) {
				offenders.push(`${info.relativePath}:${dynamicImport.line}: non-literal dynamic import`);
				continue;
			}
			const target = resolveSourceSpecifier(info.path, dynamicImport.specifier, sourcePaths);
			if (target === undefined) {
				if (dynamicImport.specifier.startsWith(".")) {
					offenders.push(
						`${info.relativePath}:${dynamicImport.line}: unresolved relative dynamic import ${dynamicImport.specifier}`,
					);
				}
				continue;
			}
			const hostPeer = findHostPeer(target);
			if (hostPeer !== undefined) {
				offenders.push(`${info.relativePath}:${dynamicImport.line}: ${dynamicImport.specifier} reaches ${hostPeer}`);
			}
		}
	}
	return offenders.sort();
}

describe("Cursor SDK lazy import graph", () => {
	it("limits heavy SDK value imports to Pi packaging entrypoints", () => {
		expect(collectRuntimeSdkEdges()).toEqual([]);
	}, 15_000);

	it("requires static @cursor/sdk and bridge-run imports for compiled Bun Pi packaging (#228)", () => {
		for (const [file, specifier] of [
			["src/cursor-sdk-bootstrap.ts", "@cursor/sdk"],
			["src/cursor-pi-tool-bridge-server.ts", "./cursor-pi-tool-bridge-run.js"],
		] as const) {
			const source = sourceFile(join(process.cwd(), file));
			expect(
				source.statements
					.filter(ts.isImportDeclaration)
					.some((node) => moduleText(node) === specifier && isRuntimeImport(node)),
				file,
			).toBe(true);
			const dynamicImports: string[] = [];
			function visit(node: ts.Node): void {
				if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
					const argument = node.arguments[0];
					if (argument && ts.isStringLiteralLike(argument)) {
						dynamicImports.push(argument.text);
					}
				}
				ts.forEachChild(node, visit);
			}
			visit(source);
			expect(dynamicImports, file).not.toContain(specifier);
		}
		const runtimeSource = sourceFile(join(process.cwd(), "src/cursor-sdk-runtime.ts"));
		expect(
			runtimeSource.statements
				.filter(ts.isImportDeclaration)
				.some((node) => moduleText(node) === "@cursor/sdk" && isRuntimeImport(node)),
		).toBe(false);
	});

	it("pins verbatim module syntax for the runtime import graph", () => {
		const config = ts.getParsedCommandLineOfConfigFile(
			join(process.cwd(), "tsconfig.build.json"),
			{},
			{
				...ts.sys,
				onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
					throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
				},
			},
		);
		expect(config).toBeDefined();
		expect(config?.options.verbatimModuleSyntax).toBe(true);
	});

	it("keeps native loaders away from Pi host peers", () => {
		expect(collectUnsafeHostPeerLoads()).toEqual([]);
	}, 15_000);
});
