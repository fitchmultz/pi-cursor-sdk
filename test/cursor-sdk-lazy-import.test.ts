import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, toNamespacedPath } from "node:path";
import ts from "@typescript/typescript6";
import { afterEach, describe, expect, it } from "vitest";
import { resolveCursorSdkPlatformPackageDirectory } from "../src/cursor-ripgrep-path.js";
import { resolveInstalledPackageRoot } from "./helpers/installed-package.js";

// Public Node APIs only: no SDK substitution, bundle IDs, or private factory execution.
const firstSendProbe = `
import { registerHooks, syncBuiltinESMExports } from "node:module";
import net from "node:net";
import tls from "node:tls";
import http from "node:http";
import https from "node:https";
import http2 from "node:http2";
import dns from "node:dns";
import dgram from "node:dgram";
import childProcess from "node:child_process";
import workers from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { relative, isAbsolute, sep } from "node:path";
const [sdkUrl, sdkRoot, denyLazyImport, sdkNativeVendorRoot] = process.argv.slice(1);
const evidence = { created: false, sent: false, disposed: false, blocked: [], denied: false, nativeAddons: [] };
const networkError = "SDK_CONTRACT_NETWORK_BLOCKED";
const block = (api) => (...args) => {
	evidence.blocked.push({ api, afterCreate: evidence.created, url: api === "fetch" ? String(args[0]) : undefined });
	throw new Error(networkError);
};
// Guard before SDK evaluation, including named builtin imports and socket fallbacks.
net.Socket.prototype.connect = block("socket");
net.connect = net.createConnection = block("net");
tls.connect = block("tls");
http.request = http.get = block("http");
https.request = https.get = block("https");
http2.connect = block("http2");
globalThis.fetch = block("fetch");
dgram.createSocket = block("dgram");
dgram.Socket.prototype.send = dgram.Socket.prototype.connect = block("dgram");
for (const target of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
	for (const name of Object.getOwnPropertyNames(target)) {
		if (name === "lookup" || name === "lookupService" || name.startsWith("resolve") || name === "reverse") {
			target[name] = block("dns");
		}
	}
}
// No subprocess, worker, or native-addon escape to an unguarded network stack.
const denyEscape = () => { throw new Error("SDK_CONTRACT_PROCESS_BLOCKED"); };
for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
	childProcess[name] = denyEscape;
}
workers.Worker = denyEscape;
// The SDK finds its platform package from its own module directory and loads the vendored
// tree-sitter parsers on first send. Only those files may load; any other addon is an escape.
const loadNativeAddon = process.dlopen;
process.dlopen = function (module, filename, ...rest) {
	const path = relative(sdkNativeVendorRoot, filename);
	if (!path || path === ".." || path.startsWith(".." + sep) || isAbsolute(path)) denyEscape();
	evidence.nativeAddons.push(path);
	return loadNativeAddon.call(this, module, filename, ...rest);
};
syncBuiltinESMExports();
let agent, run, hook;
const watchdog = setTimeout(() => process.exit(124), 10_000);
try {
	const { Agent, JsonlLocalAgentStore } = await import(sdkUrl);
	agent = await Agent.create({
		model: { id: "offline-contract" }, tools: [],
		local: { cwd: process.cwd(), settingSources: [], enableAgentRetries: false,
			store: new JsonlLocalAgentStore(process.cwd() + "/store") },
	});
	evidence.created = true;
	if (denyLazyImport === "true") {
		hook = registerHooks({ resolve(specifier, context, nextResolve) {
			const result = nextResolve(specifier, context);
			if (result.url.startsWith("file:")) {
				const path = relative(sdkRoot, fileURLToPath(result.url));
				if (path && path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path)) {
					evidence.denied = true;
					throw Object.assign(new Error("SDK_CONTRACT_LAZY_MODULE_MISSING"), { code: "ERR_MODULE_NOT_FOUND" });
				}
			}
			return result;
		} });
	}
	run = await agent.send("Credential-free first-send import contract");
	evidence.sent = true;
	evidence.outcome = await run.wait();
} catch (error) {
	evidence.failure = { name: error.name, message: error.message };
} finally {
	hook?.deregister();
	try {
		if (run?.status === "running") await run.cancel();
		if (agent) {
			await agent[Symbol.asyncDispose]();
			evidence.disposed = true;
		}
	} catch (error) {
		evidence.cleanupError = error.message;
		process.exitCode = 1;
	}
	clearTimeout(watchdog);
	console.log("SDK_FIRST_SEND_CONTRACT=" + JSON.stringify(evidence));
}
`;

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((entry) => {
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) {
			return sourceFiles(path);
		}
		return /\.(?:[mc]?ts|tsx)$/.test(path) && !/\.d\.(?:[mc]?ts|tsx)$/.test(path) ? [path] : [];
	});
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

// Both architecture scans read the same immutable sources and one-write fixtures.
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

type RuntimeModuleInfo = {
	path: string;
	relativePath: string;
	runtimeHostPeers: string[];
	staticRelativeSpecifiers: string[];
	dynamicImports: Array<{ line: number; specifier: string | undefined }>;
	nativeHostPeerSpecifiers: Array<{ line: number; specifier: string }>;
	nativeLoaderOffenses: Array<{ line: number; message: string }>;
	runtimeImportEquals: Array<{ line: number; specifier: string }>;
	unsupportedRuntimeReason: string | undefined;
};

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

function getUnsupportedRuntimeReason(path: string): string | undefined {
	if (path.endsWith(".cts")) {
		return "CommonJS .cts source is unsupported by the host-peer guard";
	}
	if (path.endsWith(".cjs")) {
		return "CommonJS .cjs shared runtime is unsupported by the host-peer guard";
	}
	return undefined;
}

interface HostPeerModuleInfo {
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

function recordStaticEdge(specifier: string | undefined, info: HostPeerModuleInfo): void {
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
	info: HostPeerModuleInfo,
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
	info: HostPeerModuleInfo,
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
	info: HostPeerModuleInfo,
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

function readRecordField(value: unknown, key: string): unknown {
	if (typeof value !== "object" || value === null || !(key in value)) {
		return undefined;
	}
	return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function isErrorWithMessage(value: unknown, substring: string): boolean {
	const message = readRecordField(value, "message");
	return typeof message === "string" && message.includes(substring);
}

function readOutcomeErrorMessage(value: unknown): string | undefined {
	if (readRecordField(value, "status") !== "error") {
		return undefined;
	}
	const message = readRecordField(readRecordField(value, "error"), "message");
	return typeof message === "string" ? message : undefined;
}

describe("Cursor SDK lazy runtime imports", () => {
	let tmpAgentDir: string | undefined;

	afterEach(() => {
		if (tmpAgentDir !== undefined) {
			rmSync(tmpAgentDir, { recursive: true, force: true });
		}
		tmpAgentDir = undefined;
	});

	it("limits heavy SDK value imports to Pi packaging entrypoints", () => {
		expect(collectRuntimeSdkEdges()).toEqual([]);
	});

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

	it("rejects static SDK subpaths and template SDK imports outside the runtime loaders", () => {
		tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-sdk-edge-"));
		const fixturePath = join(tmpAgentDir, "sdk-edge.ts");
		writeFileSync(
			fixturePath,
			[
				'import { open } from "@cursor/sdk/sqlite";',
				'import { type Run } from "@cursor/sdk/inline-import";',
				'export { type Run } from "@cursor/sdk/inline-export";',
				'import type { Run } from "@cursor/sdk/erased-import";',
				'export type { Run } from "@cursor/sdk/erased-export";',
				"void import(`@cursor/sdk/experimental`);",
			].join("\n"),
		);

		const findings = collectRuntimeSdkEdges([fixturePath]).join("\n");
		expect(findings).toContain("runtime import @cursor/sdk/sqlite");
		expect(findings).toContain("runtime import @cursor/sdk/inline-import");
		expect(findings).toContain("runtime export @cursor/sdk/inline-export");
		expect(findings).not.toContain("@cursor/sdk/erased-");
		expect(findings).toContain("dynamic import @cursor/sdk/experimental outside runtime loader");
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

	it("scans ESM and TSX sources and rejects CommonJS TypeScript", () => {
		tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-source-extensions-"));
		const srcDir = join(tmpAgentDir, "src");
		mkdirSync(srcDir);
		writeFileSync(join(srcDir, "entry.mts"), 'void import("./target.mjs");\n');
		writeFileSync(join(srcDir, "target.mts"), 'import "@earendil-works/pi-mts";\n');
		writeFileSync(join(srcDir, "edge.tsx"), 'void import("@earendil-works/pi-tsx");\n');
		writeFileSync(join(srcDir, "edge.cts"), 'require("@earendil-works/pi-cts");\n');

		const findings = collectUnsafeHostPeerLoads(sourceFiles(srcDir)).join("\n");
		expect(findings).toContain("./target.mjs reaches");
		expect(findings).toContain("@earendil-works/pi-mts");
		expect(findings).toContain("native host-peer specifier @earendil-works/pi-tsx");
		expect(findings).toContain("CommonJS .cts source is unsupported by the host-peer guard");
	});

	it("scans shared JavaScript and rejects shared CommonJS", () => {
		tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-shared-extensions-"));
		const srcDir = join(tmpAgentDir, "src");
		const sharedDir = join(tmpAgentDir, "shared");
		mkdirSync(srcDir);
		mkdirSync(sharedDir);
		writeFileSync(join(srcDir, "entry.ts"), 'import "../shared/edge.cjs";\n');
		writeFileSync(join(sharedDir, "edge.js"), 'void import("@earendil-works/pi-shared-js");\n');
		writeFileSync(join(sharedDir, "edge.cjs"), 'require("@earendil-works/pi-shared-cjs");\n');

		const findings = collectUnsafeHostPeerLoads(runtimeModuleFiles(srcDir, sharedDir)).join("\n");
		expect(findings).toContain("native host-peer specifier @earendil-works/pi-shared-js");
		expect(findings).toContain("native host-peer specifier @earendil-works/pi-shared-cjs");
		expect(findings).toContain("CommonJS .cjs shared runtime is unsupported by the host-peer guard");
	});

	it("keeps native loaders away from Pi host peers", () => {
		expect(collectUnsafeHostPeerLoads()).toEqual([]);
	});

	it.each([false, true])(
		"exercises real installed SDK first-send linking offline (deny lazy module: %s)",
		(denyLazyImport) => {
			tmpAgentDir = realpathSync(mkdtempSync(join(tmpdir(), "pi-cursor-sdk-first-send-")));
			const sdkRoot = resolveInstalledPackageRoot("@cursor/sdk");
			const sdkPlatformPackage = resolveCursorSdkPlatformPackageDirectory();
			expect(sdkPlatformPackage).toBeDefined();
			if (sdkPlatformPackage === undefined) {
				throw new Error("Expected installed Cursor SDK platform package directory");
			}
			const sdkNativeVendorRoot = join(sdkPlatformPackage, "vendor");
			const env: NodeJS.ProcessEnv = {
				HOME: tmpAgentDir,
				XDG_CONFIG_HOME: tmpAgentDir,
				XDG_DATA_HOME: tmpAgentDir,
				XDG_CACHE_HOME: tmpAgentDir,
				TMPDIR: tmpAgentDir,
				TMP: tmpAgentDir,
				TEMP: tmpAgentDir,
				PATH: "",
			};
			const child = spawnSync(
				process.execPath,
				[
					"--input-type=module",
					"--eval",
					firstSendProbe,
					import.meta.resolve("@cursor/sdk"),
					sdkRoot,
					String(denyLazyImport),
					sdkNativeVendorRoot,
				],
				{
					cwd: tmpAgentDir,
					env,
					encoding: "utf8",
					timeout: 15_000,
					killSignal: "SIGKILL",
					maxBuffer: 256 * 1024,
				},
			);
			expect(child.error, child.stderr).toBeUndefined();
			expect(child.status, child.stderr).toBe(0);
			const receipt = child.stdout.split(/\r?\n/).find((line) => line.startsWith("SDK_FIRST_SEND_CONTRACT="));
			expect(receipt, child.stdout).toBeDefined();
			if (receipt === undefined) {
				throw new Error("Expected SDK_FIRST_SEND_CONTRACT receipt line");
			}
			const rawEvidence: unknown = JSON.parse(receipt.slice("SDK_FIRST_SEND_CONTRACT=".length));
			if (typeof rawEvidence !== "object" || rawEvidence === null) {
				throw new Error("Expected JSON object in SDK_FIRST_SEND_CONTRACT receipt");
			}
			const evidence: Record<string, unknown> = Object.fromEntries(Object.entries(rawEvidence));
			expect(evidence).toMatchObject({ created: true, disposed: true, denied: denyLazyImport });
			expect(evidence["cleanupError"]).toBeUndefined();
			expect(evidence["sent"]).toBe(!denyLazyImport);
			expect(evidence["nativeAddons"]).toEqual(
				denyLazyImport ? [] : ["tree-sitter/binding.node", "tree-sitter-bash/binding.node"],
			);
			expect(evidence["blocked"]).toEqual(
				denyLazyImport
					? []
					: [
							{
								api: "fetch",
								afterCreate: true,
								url: "https://api2.cursor.sh/auth/exchange_user_api_key",
							},
						],
			);
			const failureMatches = denyLazyImport
				? isErrorWithMessage(evidence["failure"], "SDK_CONTRACT_LAZY_MODULE_MISSING")
				: evidence["failure"] === undefined;
			expect(failureMatches, JSON.stringify(evidence["failure"])).toBe(true);
			const outcomeError = readOutcomeErrorMessage(evidence["outcome"]);
			const outcomeMatches = denyLazyImport || outcomeError?.includes("SDK_CONTRACT_NETWORK_BLOCKED") === true;
			expect(outcomeMatches, JSON.stringify(evidence["outcome"])).toBe(true);
		},
		20_000,
	);

	it("allows type-only import-equals for both Node module spellings", () => {
		tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-type-import-equals-"));
		const fixturePath = join(tmpAgentDir, "type-import-equals.ts");
		writeFileSync(
			fixturePath,
			[
				'import type NodeModule = require("node:module");',
				'import type LegacyModule = require("module");',
				'import type LegacyPi = require("@earendil-works/pi-ai");',
				'type LoaderLiteral = "module";',
				'type PeerLiteral = "@earendil-works/pi-ai";',
			].join("\n"),
		);

		expect(collectUnsafeHostPeerLoads([fixturePath])).toEqual([]);
	});

	it.each([
		{
			label: "direct require calls",
			uses: [
				'class NamedLoader extends require("../shared/helper.mjs").default {}',
				'class DirectLoader extends createRequire(import.meta.url)("../shared/helper.mjs").default {}',
			],
			messages: [
				"require created by createRequire may only be used via require.resolve",
				"createRequire may only initialize a named resolve-only loader",
			],
		},
		{
			label: "aliases",
			uses: ["const alias = require;", 'alias("../shared/helper.mjs");'],
			messages: ["require created by createRequire may only be used via require.resolve"],
		},
	])("rejects $label in the canonical resolve-only loader", ({ uses, messages }) => {
		tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-native-require-"));
		const srcDir = join(tmpAgentDir, "src");
		const sharedDir = join(tmpAgentDir, "shared");
		mkdirSync(srcDir);
		mkdirSync(sharedDir);
		const entryPath = join(srcDir, "cursor-ripgrep-path.ts");
		writeFileSync(
			entryPath,
			['import { createRequire } from "node:module";', "const require = createRequire(import.meta.url);", ...uses].join(
				"\n",
			),
		);
		writeFileSync(
			join(sharedDir, "helper.mjs"),
			'import {} from "@earendil-works/pi-tui";\nexport default class Helper {}\n',
		);

		const findings = collectUnsafeHostPeerLoads(runtimeModuleFiles(srcDir, sharedDir), entryPath).join("\n");
		for (const message of messages) {
			expect(findings).toContain(message);
		}
	});

	it("allows canonical loader names in erased type queries", () => {
		tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-native-loader-types-"));
		const entryPath = join(tmpAgentDir, "cursor-ripgrep-path.ts");
		writeFileSync(
			entryPath,
			[
				'import { createRequire } from "node:module";',
				"const require = createRequire(import.meta.url);",
				"type Factory = typeof createRequire;",
				"type NativeRequire = typeof require;",
				'require.resolve("@cursor/sdk");',
			].join("\n"),
		);

		expect(collectUnsafeHostPeerLoads([entryPath], entryPath)).toEqual([]);
	});

	it("rejects noncanonical imports in the canonical native loader", () => {
		tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-native-import-attributes-"));
		const entryPath = join(tmpAgentDir, "cursor-ripgrep-path.ts");
		writeFileSync(
			entryPath,
			[
				'import { createRequire } from "node:module" with {};',
				"const require = createRequire(import.meta.url);",
				'require.resolve("@cursor/sdk");',
			].join("\n"),
		);

		const findings = collectUnsafeHostPeerLoads([entryPath], entryPath).join("\n");
		expect(findings).toContain('must use import { createRequire } from "node:module"');

		const aliasPath = join(tmpAgentDir, "cursor-ripgrep-alias.ts");
		writeFileSync(
			aliasPath,
			[
				'import { createRequire as makeRequire } from "node:module";',
				"const require = makeRequire(import.meta.url);",
				'require.resolve("@cursor/sdk");',
			].join("\n"),
		);
		const aliasFindings = collectUnsafeHostPeerLoads([aliasPath], aliasPath).join("\n");
		expect(aliasFindings).toContain('must use import { createRequire } from "node:module"');
	});

	it("ignores declaration files and ambient module names", () => {
		tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-declarations-"));
		const srcDir = join(tmpAgentDir, "src");
		mkdirSync(srcDir);
		const ambientPath = join(srcDir, "ambient.ts");
		writeFileSync(
			ambientPath,
			['declare module "module" {}', 'declare module "@earendil-works/pi-ambient" {}'].join("\n"),
		);
		writeFileSync(join(srcDir, "types.d.ts"), 'import Runtime = require("node:module");\n');
		writeFileSync(join(srcDir, "types.d.mts"), 'import Runtime from "@earendil-works/pi-ai";\n');
		writeFileSync(join(srcDir, "types.d.cts"), 'import Runtime = require("module");\n');

		expect(sourceFiles(srcDir)).toEqual([ambientPath]);
		expect(collectUnsafeHostPeerLoads(sourceFiles(srcDir))).toEqual([]);
	});

	it("fails closed for Pi package prefixes, CommonJS loaders, nested shared modules, and unresolved edges", () => {
		tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-import-graph-"));
		const srcDir = join(tmpAgentDir, "src");
		const sharedDir = join(tmpAgentDir, "shared");
		const nestedSharedDir = join(sharedDir, "nested");
		mkdirSync(srcDir);
		mkdirSync(nestedSharedDir, { recursive: true });
		const entryPath = join(srcDir, "entry.ts");
		writeFileSync(
			entryPath,
			[
				'import Module from "node:module";',
				'import LegacyModule from "module";',
				'import ImportEqualsHelper = require("../shared/import-equals-helper.mjs");',
				"const runtimeRequire = Module.createRequire(import.meta.url);",
				'runtimeRequire.resolve("@earendil-works/pi-default-create-require");',
				'const indirectPeer = "@earendil-works/pi-indirect-require";',
				"runtimeRequire(indirectPeer);",
				'void import("@earendil-works/pi-ai/compat");',
				'void import("@earendil-works/pi-tui/components");',
				'void import("@earendil-works/pi-future/runtime");',
				'void import("typebox");',
				'void import("@sinclair/typebox/value");',
				"void import(`../shared/peer.mjs`);",
				'void import("../shared/broken.mjs");',
				'void import("../shared/empty-import.mjs");',
				'void import("../shared/empty-export.mjs");',
				'void import("./empty-import.js");',
				'void import("./empty-export.js");',
				'const computed = "./safe.js";',
				"void import(computed);",
				'void import("./missing.js");',
			].join("\n"),
		);
		writeFileSync(join(sharedDir, "peer.mjs"), 'export { Text } from "./nested/host.mjs";\n');
		writeFileSync(
			join(nestedSharedDir, "host.mjs"),
			'import { Text } from "@earendil-works/pi-tui/components";\nexport { Text };\n',
		);
		writeFileSync(join(sharedDir, "broken.mjs"), 'export { missing } from "./missing.mjs";\n');
		writeFileSync(join(sharedDir, "empty-import.mjs"), 'import {} from "@earendil-works/pi-empty-import";\n');
		writeFileSync(join(sharedDir, "empty-export.mjs"), 'export {} from "@earendil-works/pi-empty-export";\n');
		writeFileSync(
			join(sharedDir, "import-equals-helper.mjs"),
			'import {} from "@earendil-works/pi-import-equals-helper";\n',
		);
		writeFileSync(join(srcDir, "empty-import.ts"), 'import {} from "@earendil-works/pi-empty-ts-import";\n');
		writeFileSync(join(srcDir, "empty-export.ts"), 'export {} from "@earendil-works/pi-empty-ts-export";\n');

		const findings = collectUnsafeHostPeerLoads(runtimeModuleFiles(srcDir, sharedDir)).join("\n");
		expect(findings).toContain("native module loader node:module outside src/cursor-ripgrep-path.ts");
		expect(findings).toContain("native module loader module outside src/cursor-ripgrep-path.ts");
		expect(findings).toContain("runtime import-equals ../shared/import-equals-helper.mjs");
		expect(findings).toContain("native host-peer specifier @earendil-works/pi-default-create-require");
		expect(findings).toContain("native host-peer specifier @earendil-works/pi-indirect-require");
		expect(findings).toContain("native host-peer specifier @earendil-works/pi-ai/compat");
		expect(findings).toContain("native host-peer specifier @earendil-works/pi-tui/components");
		expect(findings).toContain("native host-peer specifier @earendil-works/pi-future/runtime");
		expect(findings).toContain("native host-peer specifier typebox");
		expect(findings).toContain("native host-peer specifier @sinclair/typebox/value");
		expect(findings).toContain("../shared/peer.mjs reaches");
		expect(findings).toContain("@earendil-works/pi-tui/components");
		expect(findings).toContain("../shared/broken.mjs reaches");
		expect(findings).toContain("unresolved static import ./missing.mjs");
		expect(findings).toContain("../shared/empty-import.mjs reaches");
		expect(findings).toContain("@earendil-works/pi-empty-import");
		expect(findings).toContain("../shared/empty-export.mjs reaches");
		expect(findings).toContain("@earendil-works/pi-empty-export");
		expect(findings).toContain("@earendil-works/pi-empty-ts-import");
		expect(findings).toContain("@earendil-works/pi-empty-ts-export");
		expect(findings).toContain("non-literal dynamic import");
		expect(findings).toContain("unresolved relative dynamic import ./missing.js");
	});

	it("returns null for a missing agent checkpoint using installed SDK SQLite under an owned temporary root", async () => {
		tmpAgentDir = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-checkpoint-contract-"));
		const stateRoot = toNamespacedPath(join(tmpAgentDir, "state"));
		const { loadCursorSdk } = await import("../src/cursor-sdk-runtime.js");
		const { createAgentPlatform } = await loadCursorSdk();
		const { SqliteLocalAgentStore } = await import("@cursor/sdk/sqlite");
		const localStore = await SqliteLocalAgentStore.open({ workspaceRef: tmpAgentDir, stateRoot });

		try {
			const platform = await createAgentPlatform({
				workspaceRef: tmpAgentDir,
				scopedWorkspaceRef: tmpAgentDir,
				localStore,
			});
			const checkpoint = await platform.checkpointStore.loadLatest("pi-cursor-sdk-checkpoint-contract-test");
			expect(checkpoint).toBeNull();
			expect(statSync(join(stateRoot, "index.db")).isFile()).toBe(true);
		} finally {
			await localStore.dispose();
		}
	});
});
