import * as fs from "node:fs/promises";
import * as path from "node:path";
import { runInNewContext } from "node:vm";
import ts from "@typescript/typescript6";
import { installedCursorModules, requireFunction, requireRecord } from "./cursor-sdk-installed-modules.js";
import { required } from "./required.js";

export interface InstalledBootstrapEmitters {
	inventory: () => unknown;
	plugins: (home: string) => unknown;
	readerCalls: () => number;
	parserWarning: string;
	completions: string[];
	hookNotices: string[];
	claudeEventNotices: (events: Record<string, unknown>) => string[];
	completion: (message: string) => unknown;
}

/** Execute the installed printer and the actual confinement branch, not Agent/send. */
export async function prepareInstalledBootstrapEmitters(): Promise<
	(useColors: boolean) => Promise<InstalledBootstrapEmitters>
> {
	const modules = await installedCursorModules();
	const source = modules.factorySource("./src/agent/local-executor.ts");
	const ast = ts.createSourceFile("local-executor.js", `(${source})`, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
	function find<T extends ts.Node>(guard: (node: ts.Node) => node is T, marker: string): T {
		const found: T[] = [];
		function visit(node: ts.Node): void {
			if (guard(node) && node.getText(ast).includes(marker)) {
				found.push(node);
			}
			ts.forEachChild(node, visit);
		}
		visit(ast);
		found.sort((a, b) => a.getWidth(ast) - b.getWidth(ast));
		return required(found.at(0), `Installed bootstrap contract changed: ${marker}`);
	}
	function firstDescendant<T extends ts.Node>(
		node: ts.Node,
		guard: (candidate: ts.Node) => candidate is T,
		label: string,
	): T {
		const found: T[] = [];
		function visit(current: ts.Node): void {
			if (guard(current)) {
				found.push(current);
			}
			ts.forEachChild(current, visit);
		}
		visit(node);
		return required(found.at(0), `Installed bootstrap contract changed: ${label}`);
	}
	function callName(node: ts.Node, property: string): string {
		const call = firstDescendant(
			node,
			(candidate): candidate is ts.PropertyAccessExpression =>
				ts.isPropertyAccessExpression(candidate) && candidate.name.text === property,
			`call ${property}`,
		);
		if (!ts.isIdentifier(call.expression)) {
			throw new Error(`Installed call contract changed: ${property}`);
		}
		return call.expression.text;
	}
	const inventory = find(ts.isFunctionExpression, '"managed_skills.startup_inventory"');
	const load = find(ts.isFunctionExpression, '"loadUserLocalPlugins: no home directory available, skipping"');
	const pluginLogger = find(ts.isObjectLiteralExpression, '"[local-plugins-bootstrap]"');
	// SDK40 moved the console facade into the installed local-runtime logger.
	// Discover its actual import and evaluate that module, not a replacement sink.
	const warn = firstDescendant(
		pluginLogger,
		(candidate): candidate is ts.PropertyAccessExpression =>
			ts.isPropertyAccessExpression(candidate) && candidate.name.text === "warn",
		"plugin logger warn",
	);
	if (!ts.isPropertyAccessExpression(warn.expression) || !ts.isIdentifier(warn.expression.expression)) {
		throw new Error("Installed plugin logger namespace changed");
	}
	const facadeNamespace = warn.expression.expression.text;
	const facadeImport = find(ts.isVariableDeclaration, `${facadeNamespace}=`).initializer;
	const firstArg = facadeImport && ts.isCallExpression(facadeImport) ? facadeImport.arguments.at(0) : undefined;
	if (
		!facadeImport ||
		!ts.isCallExpression(facadeImport) ||
		facadeImport.arguments.length !== 1 ||
		!firstArg ||
		!ts.isStringLiteral(firstArg)
	) {
		throw new Error("Installed plugin logger import changed");
	}
	const facadeModule = firstArg.text;
	const guardCall = firstDescendant(
		load,
		(candidate): candidate is ts.CallExpression =>
			ts.isCallExpression(candidate) &&
			ts.isIdentifier(candidate.expression) &&
			candidate.arguments.length === 2 &&
			ts.isExpressionStatement(candidate.parent),
		"plugin guard call",
	);
	if (!ts.isIdentifier(guardCall.expression)) {
		throw new Error("Installed plugin guard expression changed");
	}
	const guard = find(ts.isFunctionDeclaration, `function ${guardCall.expression.text}(`);
	const readerDecl = firstDescendant(
		load,
		(candidate): candidate is ts.VariableDeclaration =>
			ts.isVariableDeclaration(candidate) &&
			ts.isObjectBindingPattern(candidate.name) &&
			candidate.initializer !== undefined &&
			ts.isAwaitExpression(candidate.initializer),
		"plugin reader declaration",
	);
	if (
		!readerDecl.initializer ||
		!ts.isAwaitExpression(readerDecl.initializer) ||
		!ts.isCallExpression(readerDecl.initializer.expression)
	) {
		throw new Error("Installed plugin reader call changed");
	}
	const reader = readerDecl.initializer.expression;
	const paths = firstDescendant(
		load,
		(candidate): candidate is ts.PropertyAccessExpression =>
			ts.isPropertyAccessExpression(candidate) && candidate.name.text === "join",
		"path.join",
	);
	const pathNamespace = firstDescendant(paths.expression, ts.isIdentifier, "path namespace");
	const readDir = firstDescendant(
		load,
		(candidate): candidate is ts.PropertyAccessExpression =>
			ts.isPropertyAccessExpression(candidate) && candidate.name.text === "readdir",
		"fs.readdir",
	);
	const fsNamespace = firstDescendant(readDir.expression, ts.isIdentifier, "fs namespace");
	const pluginSource = `${guard.getText(ast)}
		({ load: (${load.getText(ast)}), logger: (${pluginLogger.getText(ast)}) })`;
	const inventoryLogger = callName(inventory, "info");
	const inventorySource = `(${inventory.getText(ast)})`;
	const completions = [
		"LocalCursorRulesService load completed",
		"AgentSkillsCursorRulesService load completed",
		"CursorPluginsAgentSkillsService load completed",
	].map((message) => {
		const literal = find(ts.isStringLiteral, message);
		const call = literal.parent;
		if (
			!ts.isCallExpression(call) ||
			!ts.isPropertyAccessExpression(call.expression) ||
			call.expression.name.text !== "info" ||
			call.arguments[1] !== literal
		) {
			throw new Error(`Installed completion logger contract changed: ${message}`);
		}
		return literal.text;
	});
	// Execute the actual conversion and warning formatter without constructing
	// hook services. Dependencies are the installed literal tables/functions.
	const hooks = find(ts.isFunctionDeclaration, "trigger matcher");
	const toolMap = find(ts.isVariableDeclaration, "Glob:null");
	const unsupported = find(ts.isVariableDeclaration, '=["Glob"]');
	const hookDefinition = find(ts.isFunctionDeclaration, "loop_limit:null");
	const hookLoggerDefault = required(hooks.parameters.at(2)?.initializer, "Installed hook logger parameter changed");
	const defaultLogger = find(ts.isVariableDeclaration, `${hookLoggerDefault.getText(ast)}=`);
	const hookFormat = find(ts.isTemplateExpression, "[hooks] ${");
	const formatParameter = required(hookFormat.templateSpans.at(0), "Installed hook format changed").expression.getText(
		ast,
	);
	const hookFormatSource = `(${formatParameter}) => ${hookFormat.getText(ast)}`;
	const eventHooks = find(ts.isFunctionDeclaration, "Unknown Claude Code event");
	const eventMap = find(ts.isVariableDeclaration, "Notification:null");
	const eventNames = find(ts.isVariableDeclaration, 'beforeShellExecution:"beforeShellExecution"');
	const unsupportedEvents = find(ts.isVariableDeclaration, '=["Notification","PermissionRequest"]');
	const ownEvent = find(
		ts.isFunctionDeclaration,
		`Object.prototype.hasOwnProperty.call(${eventMap.name.getText(ast)},`,
	);
	const hooksName = required(hooks.name, "Installed hooks function name changed").text;
	const eventHooksName = required(eventHooks.name, "Installed eventHooks function name changed").text;
	const hookSource = `const ${eventNames.getText(ast)}, ${eventMap.getText(ast)}, ${unsupportedEvents.getText(ast)},
		${toolMap.getText(ast)}, ${unsupported.getText(ast)}, ${defaultLogger.getText(ast)};
		${ownEvent.getText(ast)}; ${hookDefinition.getText(ast)}; ${hooks.getText(ast)}; ${eventHooks.getText(ast)};
		({ convertHook: ${hooksName}, convertEvents: ${eventHooksName} })`;
	const parserWarning = /"(shell-parser: tree-sitter natives are unavailable[^"]+)"/.exec(
		modules.factorySource("../shell-exec/dist/api/shell-parser.js"),
	)?.[1];
	if (parserWarning === undefined || parserWarning === "") {
		throw new Error("Installed shell-parser warning changed");
	}
	const pathNamespaceName = pathNamespace.text,
		fsNamespaceName = fsNamespace.text;
	if (!ts.isIdentifier(reader.expression)) {
		throw new Error("Installed plugin reader expression changed");
	}
	const readerName = reader.expression.text;

	// Discovery is complete before any process-output capture. Binding always
	// evaluates fresh exports/VM contexts, including the retained-console case.
	return async (useColors: boolean): Promise<InstalledBootstrapEmitters> => {
		const freshModules = await installedCursorModules();
		const previous = { force: process.env["FORCE_COLOR"], no: process.env["NO_COLOR"], term: process.env["TERM"] };
		delete process.env["NO_COLOR"];
		// The installed logger gives TERM=dumb precedence over FORCE_COLOR.
		process.env["TERM"] = "xterm-256color";
		process.env["FORCE_COLOR"] = useColors ? "1" : "0";
		let core: Record<string, unknown>;
		let logger: Record<string, unknown>;
		try {
			core = freshModules("../context/dist/core.js");
			logger = freshModules("../context/dist/logger.js");
		} finally {
			if (previous.force === undefined) {
				delete process.env["FORCE_COLOR"];
			} else {
				process.env["FORCE_COLOR"] = previous.force;
			}
			if (previous.no === undefined) {
				delete process.env["NO_COLOR"];
			} else {
				process.env["NO_COLOR"] = previous.no;
			}
			if (previous.term === undefined) {
				delete process.env["TERM"];
			} else {
				process.env["TERM"] = previous.term;
			}
		}
		const contextFactories = Object.values(core).filter(
			(value): value is () => unknown => typeof value === "function" && value.length === 0,
		);
		const loggerFactories = Object.values(logger).filter((value): value is (name: string) => unknown => {
			if (typeof value !== "function" || value.length !== 1) {
				return false;
			}
			const probe = requireFunction(value)("probe");
			return probe !== null && typeof probe === "object" && "info" in probe && typeof probe.info === "function";
		});
		const contextFactory = contextFactories.at(0);
		const loggerFactory = loggerFactories.at(0);
		if (contextFactories.length !== 1 || loggerFactories.length !== 1 || !contextFactory || !loggerFactory) {
			throw new Error("Installed context/logger exports changed");
		}
		let readerCalls = 0;
		const plugin = requireRecord(
			runInNewContext(pluginSource, {
				console,
				process,
				performance,
				[facadeNamespace]: freshModules(facadeModule),
				[pathNamespaceName]: path,
				[fsNamespaceName]: fs,
				[readerName]: () => {
					readerCalls++;
					throw new Error("Outside guard reached plugin reader");
				},
			}),
		);
		const pluginLoad = requireFunction(plugin["load"]);
		const emitInventory = requireFunction(
			runInNewContext(inventorySource, {
				[pathNamespaceName]: path,
				[inventoryLogger]: loggerFactory("builtin-skills-sync"),
			}),
		);
		const formatHook = requireFunction(runInNewContext(hookFormatSource));
		const formatHookMessage = (message: string): string => {
			const formatted = formatHook(message);
			if (typeof formatted !== "string") {
				throw new Error("Installed hook formatter did not return a string");
			}
			return formatted;
		};
		const hookExports = requireRecord(runInNewContext(hookSource));
		const convertHook = requireFunction(hookExports["convertHook"]);
		const convertEvents = requireFunction(hookExports["convertEvents"]);
		const hookNotices: string[] = [];
		for (const [event, matchers] of [
			["SessionStart", ["startup", "resume", "clear", "compact"]],
			["PreCompact", ["manual", "auto"]],
			["PreToolUse", ["Glob"]],
		] as const) {
			for (const matcher of matchers) {
				const warnings: string[] = [];
				convertHook({ matcher, hooks: [{ type: "command", command: "true" }] }, event, {
					warn: (message: string) => warnings.push(formatHookMessage(message)),
				});
				const firstWarning = warnings.at(0);
				// Glob also emits a meaningful all-tools-skipped warning: do not filter it.
				if (firstWarning === undefined || firstWarning === "") {
					throw new Error(`Installed hook warning changed: ${event}/${matcher}`);
				}
				hookNotices.push(firstWarning);
			}
		}
		const createNamedContext = (name: string): unknown => {
			const context = requireRecord(contextFactory());
			return requireFunction(context["withName"])(name);
		};
		const cursorRulesLogger = requireRecord(loggerFactory("cursor-rules"));
		const logInfo = requireFunction(cursorRulesLogger["info"]);
		return {
			inventory: () => emitInventory(createNamedContext("syncBuiltinSkills"), "/unused", [], { skills: {} }),
			plugins: (home: string) => pluginLoad({ userHomeDir: home, log: plugin["logger"] }),
			readerCalls: () => readerCalls,
			parserWarning,
			completions: [...completions],
			hookNotices,
			claudeEventNotices(events: Record<string, unknown>): string[] {
				const warnings: string[] = [];
				convertEvents(events, { warn: (message: string) => warnings.push(formatHookMessage(message)) });
				return warnings;
			},
			completion: (message: string) => logInfo(createNamedContext("loadRules"), message),
		};
	};
}
