import { describe, expect, it } from "vitest";
import { installedCursorModules } from "./helpers/cursor-sdk-installed-modules.js";

describe("installed Cursor SDK attribution wiring", () => {
	it("loads CLI attribution from user settings and gates the commit and PR fields", async () => {
		// Cursor SDK 1.5.0 release notes describe the behavior; check the wiring
		// in the installed local executor without sending a prompt or making a commit.
		const source = (await installedCursorModules()).factorySource("./src/agent/local-executor.ts");
		const userSettings = /attributionConfigProvider:([\w$]+)\([\w$]+,"user"\)\?\{get\(\)\{/.exec(source);
		const userSettingsGate = userSettings?.[1];
		if (!userSettings || userSettingsGate === undefined) {
			throw new Error("Installed user settings gate changed");
		}
		expect(source).toMatch(
			new RegExp(
				String.raw`function ${userSettingsGate.replaceAll("$", "\\$")}\(([\w$]+),([\w$]+)\)\{return \1\[\2\]\}`,
			),
		);
		const sourceExpansion = /const ([\w$]+)=\["project","user","team","mdm","plugins"\]/.exec(source);
		const sourceExpansionVar = sourceExpansion?.[1];
		if (!sourceExpansion || sourceExpansionVar === undefined) {
			throw new Error("Installed setting sources changed");
		}
		expect(source.slice(sourceExpansion.index, sourceExpansion.index + 600)).toContain(
			`(${sourceExpansionVar}),all:!0`,
		);
		const cliConfig = source.slice(
			userSettings.index,
			source.indexOf("isAttributionDisabledByAdmin:", userSettings.index),
		);
		expect(cliConfig).toContain('"cli-config.json"');
		expect(cliConfig).toContain(".pick({attribution:!0}).loose().parse(");

		const fields =
			/([\w$]+)=this\.attributionConfigProvider\?\.get\(\),([\w$]+)=!([\w$]+)&&\(\1\?\.attribution\?\.attributeCommitsToAgent\?\?!0\),([\w$]+)=!\3&&\(\1\?\.attribution\?\.attributePRsToAgent\?\?!0\)/.exec(
				source,
			);
		const commitField = fields?.[2];
		const prField = fields?.[4];
		if (!fields || commitField === undefined || prField === undefined) {
			throw new Error("Installed attribution fields changed");
		}
		expect(source).toContain(
			`commitAttributionMessage:${commitField}?"enabled":void 0,prAttributionMessage:${prField}?"enabled":void 0`,
		);
		expect(source).toMatch(/"attribution",this\.isAttributionDisabledByAdmin\?this\.isAttributionDisabledByAdmin\(\)/);
	});
});
