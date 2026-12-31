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
	it("suppresses late LocalCursorRulesService load completion after turn release and watcher disposal", async () => {
		const modules = await installedCursorModules();
		const source = modules.factorySource("./src/agent/local-executor.ts");
		const ast = ts.createSourceFile("local-executor.js", `(${source})`, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
		const localMatches = descendants(ast, ts.isClassDeclaration).filter((node) =>
			node.members.some(
				(member) =>
					ts.isConstructorDeclaration(member) && member.getText(ast).includes("LocalCursorRulesService load completed"),
			),
		);
		expect(localMatches).toHaveLength(1);
		const local = localMatches[0];
		if (!local) {
			throw new Error("Expected LocalCursorRulesService class declaration");
		}
		const ctor = local.members.find(ts.isConstructorDeclaration);
		const dispose = local.members.find((member) => member.name?.getText(ast) === "dispose");
		if (!ctor || !dispose) {
			throw new Error("Expected LocalCursorRulesService constructor and dispose method");
		}

		// Execute the installed constructor/disposer unchanged with the installed SDK printer
		// to prove late completion survives watcher disposal and is muted by the process filter.
		const loggerAccess = descendants(
			ctor,
			(n): n is ts.PropertyAccessExpression => ts.isPropertyAccessExpression(n) && n.name.text === "info",
		)[0];
		const homeAccess = descendants(
			ctor,
			(n): n is ts.PropertyAccessExpression => ts.isPropertyAccessExpression(n) && n.name.text === "homedir",
		)[0];
		const nestedAssignment = descendants(
			ctor,
			(n): n is ts.BinaryExpression =>
				ts.isBinaryExpression(n) && n.left.getText(ast) === "this.nestedExtensibilityService",
		)[0];
		if (!loggerAccess || !homeAccess || !nestedAssignment || !ts.isNewExpression(nestedAssignment.right)) {
			throw new Error("Expected LocalCursorRulesService constructor dependencies");
		}
		const bindSdk = await prepareInstalledBootstrapEmitters();
		const output = collectOutput();
		let releaseTurn: (() => void) | undefined;
		try {
			const sdk = await bindSdk(false);
			const completed: string[] = [];
			function EmptyNestedModule() {}
			const rawLocalRules: unknown = runInNewContext(`(class { ${ctor.getText(ast)} ${dispose.getText(ast)} })`, {
				process,
				performance,
				[loggerAccess.expression.getText(ast)]: {
					info: (_ctx: unknown, message: string) => {
						completed.push(message);
						sdk.completion(message);
					},
				},
				[homeAccess.expression.getText(ast)]: { homedir: () => "/unused" },
				[nestedAssignment.right.expression.getText(ast)]: EmptyNestedModule,
			});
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
			let subscribed = 0;
			let unsubscribed = 0;
			const watcher = {
				subscribe: () => {
					subscribed += 1;
					return () => {
						unsubscribed += 1;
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
			await rules["_rules"];
			expect(completed).toEqual(["LocalCursorRulesService load completed"]);
			expect(output.stdout).toEqual([]);
		} finally {
			releaseTurn?.();
			__testUtils.resetProcessOutputFilter();
			output.restore();
		}
	}, 30_000);
});
