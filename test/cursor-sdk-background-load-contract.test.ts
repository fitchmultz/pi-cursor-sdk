import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "@typescript/typescript6";
import { describe, expect, it } from "vitest";
import {
	__testUtils,
	installCursorSdkOutputFilter,
	installCursorSdkProcessOutputFilter,
} from "../src/cursor-sdk-output-filter.js";
import { prepareInstalledBootstrapEmitters } from "./helpers/cursor-sdk-bootstrap.js";
import { installedCursorModules, requireRecord } from "./helpers/cursor-sdk-installed-modules.js";
import { resolveInstalledPackageRoot } from "./helpers/installed-package.js";
import { collectOutput } from "./helpers/process-output.js";

function descendants<T extends ts.Node>(node: ts.Node, predicate: (node: ts.Node) => node is T): T[];
function descendants(node: ts.Node, predicate: (node: ts.Node) => boolean): ts.Node[];
function descendants(node: ts.Node, predicate: (node: ts.Node) => boolean): ts.Node[] {
	const found: ts.Node[] = [];
	function visit(child: ts.Node) {
		if (predicate(child)) {
			found.push(child);
		}
		ts.forEachChild(child, visit);
	}
	visit(node);
	return found;
}

describe("installed SDK background rules/skills lifecycle contract", () => {
	it("starts detached completion work, registers watchers and does not join loads on disposal", async () => {
		const modules = await installedCursorModules();
		const source = modules.factorySource("./src/agent/local-executor.ts");
		const ast = ts.createSourceFile("local-executor.js", `(${source})`, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
		const classes = descendants(ast, ts.isClassDeclaration);
		const service = (message: string): ts.ClassDeclaration => {
			const found = classes.filter((node) =>
				node.members.some((member) => ts.isConstructorDeclaration(member) && member.getText(ast).includes(message)),
			);
			expect(found).toHaveLength(1);
			const match = found[0];
			if (!match) {
				throw new Error(`Expected service class for ${message}`);
			}
			return match;
		};
		const local = service("LocalCursorRulesService load completed");
		const skills = service("AgentSkillsCursorRulesService load completed");
		const plugins = service("CursorPluginsAgentSkillsService load completed");
		const constructor = (node: ts.ClassDeclaration): ts.ConstructorDeclaration => {
			const ctorNode = node.members.find(ts.isConstructorDeclaration);
			if (!ctorNode) {
				throw new Error("Expected constructor declaration");
			}
			return ctorNode;
		};
		const method = (node: ts.ClassDeclaration, name: string): ts.ClassElement => {
			const memberNode = node.members.find((member) => member.name?.getText(ast) === name);
			if (!memberNode) {
				throw new Error(`Expected class member ${name}`);
			}
			return memberNode;
		};
		// All three completion callbacks are scheduled by synchronous constructors;
		// their disposers do not join the pending loads. Watchers are service-owned.
		for (const node of [local, skills, plugins]) {
			expect(descendants(constructor(node), ts.isAwaitExpression)).toHaveLength(0);
			expect(method(node, "dispose").getText(ast)).not.toMatch(/await|_rules|_loaded|_agentSkills/);
		}
		expect(constructor(skills).getText(ast)).toMatch(/this\.startLoadAll\([\w$,]+\),[\w$]+=[\w$]+\.full\.then\(/);
		expect(constructor(plugins).getText(ast)).toContain("this.startLoad(");
		expect(method(plugins, "startLoad").getText(ast)).toMatch(/this\.loadAll\([\w$,]+\)\.catch\(/);
		expect(constructor(local).getText(ast)).toContain(".subscribe(");
		expect(method(skills, "setupWatchers").getText(ast)).toContain(".subscribe(");
		expect(method(local, "dispose").getText(ast)).toContain("this.unsubscribeWatcher()");
		expect(method(skills, "dispose").getText(ast)).toContain("this.watchersByFolder.clear()");
		const types = readFileSync(join(resolveInstalledPackageRoot("@cursor/sdk"), "dist/esm/agent.d.ts"), "utf8");
		expect(types).toContain("reload(): Promise<void>;");

		// Execute the installed local constructor/disposer unchanged. Only I/O and
		// prerequisite nested-service construction are injected; logging uses the
		// installed SDK printer. This proves late success survives watcher disposal.
		const ctor = constructor(local);
		const loggerAccess = descendants(
			ctor,
			(n): n is ts.PropertyAccessExpression => ts.isPropertyAccessExpression(n) && n.name.text === "info",
		)[0];
		if (!loggerAccess) {
			throw new Error("Expected logger.info access");
		}
		const logger = loggerAccess.expression.getText(ast);
		const homeAccess = descendants(
			ctor,
			(n): n is ts.PropertyAccessExpression => ts.isPropertyAccessExpression(n) && n.name.text === "homedir",
		)[0];
		if (!homeAccess) {
			throw new Error("Expected homedir access");
		}
		const home = homeAccess.expression.getText(ast);
		const nestedAssignment = descendants(
			ctor,
			(n): n is ts.BinaryExpression =>
				ts.isBinaryExpression(n) && n.left.getText(ast) === "this.nestedExtensibilityService",
		)[0];
		if (!nestedAssignment || !ts.isNewExpression(nestedAssignment.right)) {
			throw new Error("Expected nestedExtensibilityService new expression");
		}
		const nested = nestedAssignment.right.expression.getText(ast);
		const bindSdk = await prepareInstalledBootstrapEmitters();
		const output = collectOutput();
		let releaseTurn: (() => void) | undefined;
		try {
			const sdk = await bindSdk(false);
			const completed: string[] = [];
			function EmptyNestedModule() {}
			const rawLocalRules: unknown = runInNewContext(
				`(class { ${ctor.getText(ast)} ${method(local, "dispose").getText(ast)} })`,
				{
					process,
					performance,
					[logger]: {
						info: (_ctx: unknown, message: string) => {
							completed.push(message);
							sdk.completion(message);
						},
					},
					[home]: { homedir: () => "/unused" },
					[nested]: EmptyNestedModule,
				},
			);
			if (typeof rawLocalRules !== "function") {
				throw new Error("Expected LocalRules class constructor");
			}
			let resolveLoad!: (rules: unknown[]) => void;
			const loaded = new Promise<unknown[]>((resolve) => {
				resolveLoad = resolve;
			});
			const rawPrototype: unknown = Reflect.get(rawLocalRules, "prototype");
			if (typeof rawPrototype !== "object" || rawPrototype === null) {
				throw new Error("Expected LocalRules prototype");
			}
			Object.assign(rawPrototype, { load: () => loaded });
			let subscribed = 0,
				unsubscribed = 0;
			const watcher = {
				subscribe: () => {
					subscribed++;
					return () => {
						unsubscribed++;
					};
				},
			};
			installCursorSdkProcessOutputFilter();
			releaseTurn = installCursorSdkOutputFilter();
			const rules = requireRecord(
				Reflect.construct(rawLocalRules, [{}, {}, "/unused", false, () => true, watcher, {}]),
			);
			const pendingRules = rules["_rules"];
			if (
				typeof rules["dispose"] !== "function" ||
				typeof pendingRules !== "object" ||
				pendingRules === null ||
				!("then" in pendingRules) ||
				typeof pendingRules.then !== "function"
			) {
				throw new Error("Expected LocalRules instance with dispose() and _rules Promise");
			}
			expect(subscribed).toBe(1);
			releaseTurn();
			Reflect.apply(rules["dispose"], rules, []);
			expect(unsubscribed).toBe(1);
			expect(output.stdout).toEqual([]);
			expect(completed).toEqual([]);
			resolveLoad([]);
			await rules["_rules"]; // actual installed callback emits after turn/disposal
			expect(completed).toEqual(["LocalCursorRulesService load completed"]);
			expect(output.stdout).toEqual([]);
		} finally {
			releaseTurn?.();
			__testUtils.resetProcessOutputFilter();
			output.restore();
		}
	}, 30_000);
});
