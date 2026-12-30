import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import type { BeforeAgentStartEvent, Skill } from "@earendil-works/pi-coding-agent";
import {
	CURSOR_ACTIVATE_SKILL_MCP_NAME,
	CURSOR_ACTIVATE_SKILL_TOOL_NAME,
	formatCursorSkillsForPrompt,
	registerCursorSkillTool,
	resolveCursorSkillSystemPrompt,
} from "../src/cursor-skill-tool.js";
import { buildCursorPiToolBridgeSnapshot } from "../src/cursor-pi-tool-bridge.js";
import { buildCursorPrompt } from "../src/context.js";
import {
	createDefaultSystemPromptOptions,
	createExtensionTestContext,
	createPiHarness,
	getHarnessRegisteredTool,
	makeModel,
} from "./helpers/pi-harness.js";
import { loadInstalledPiBuildSystemPrompt } from "./helpers/pi-system-prompt.js";

afterEach(() => {
	delete process.env["PI_CURSOR_RUNTIME"];
});

function makeSkill(overrides: Partial<Skill> & Pick<Skill, "name" | "filePath">): Skill {
	return {
		description: `${overrides.name} description`,
		baseDir: overrides.filePath.slice(0, overrides.filePath.lastIndexOf("/")),
		sourceInfo: {
			source: "test",
			path: overrides.filePath,
			scope: "user",
			origin: "top-level",
		},
		disableModelInvocation: false,
		...overrides,
	};
}

describe("formatCursorSkillsForPrompt", () => {
	it("builds a Cursor-safe pi skill catalog and excludes explicit-only skills", () => {
		const prompt = formatCursorSkillsForPrompt([
			makeSkill({
				name: "global-skill",
				description: "Use for global work",
				filePath: "/Users/me/.pi/agent/skills/global-skill/SKILL.md",
			}),
			makeSkill({
				name: "manual-only",
				description: "Manual",
				filePath: "/skills/manual-only/SKILL.md",
				disableModelInvocation: true,
			}),
		]);

		expect(prompt).toContain(CURSOR_ACTIVATE_SKILL_MCP_NAME);
		expect(prompt).toContain("<name>global-skill</name>");
		expect(prompt).toContain("/Users/me/.pi/agent/skills/global-skill/SKILL.md");
		expect(prompt).not.toContain("manual-only");
	});
});

describe("resolveCursorSkillSystemPrompt", () => {
	const cursorModel = makeModel("composer-2.5");
	const otherModel = { ...makeModel("claude-sonnet-4-5"), provider: "anthropic", api: "anthropic-messages" };
	const skill = makeSkill({
		name: "global-skill",
		description: "Global pi skill",
		filePath: "/Users/me/.pi/agent/skills/global-skill/SKILL.md",
	});
	const skillsBlock = [
		"<skills>",
		"The following skills provide specialized instructions for specific tasks.",
		"Use the read tool to load a skill's file when the task matches its description.",
		"",
		"<available_skills>",
		"  <skill>",
		"    <name>global-skill</name>",
		"    <description>Global pi skill</description>",
		"    <location>/Users/me/.pi/agent/skills/global-skill/SKILL.md</location>",
		"  </skill>",
		"</available_skills>",
		"</skills>",
	].join("\n");
	const piSkillSection = `System prompt before skills.\n\n${skillsBlock}`;

	it("does not change prompts for non-Cursor models", () => {
		expect(
			resolveCursorSkillSystemPrompt(piSkillSection, otherModel, {
				...createDefaultSystemPromptOptions("/repo"),
				skills: [skill],
			}),
		).toBe(piSkillSection);
	});

	it("strips only the generated Cloud skills block, preserving the quoted header and intervening rules", () => {
		const prefix =
			"<docs>Example wording: The following skills provide specialized instructions for specific tasks.</docs>\n\n<rules>Always preserve these rules.</rules>";
		expect(resolveCursorSkillSystemPrompt(`${prefix}\n\n${skillsBlock}`, cursorModel, undefined, "cloud")).toBe(prefix);
	});

	it("does not cross a premature closing skills tag to complete a malformed catalog", () => {
		const prompt =
			"<skills>\nThe following skills provide specialized instructions for specific tasks.\n</skills>\n<rules>Keep these rules.</rules>\n<available_skills></available_skills>\n</skills>";
		expect(resolveCursorSkillSystemPrompt(prompt, cursorModel, undefined, "cloud")).toBe(prompt);
	});

	it("replaces pi's raw read-based skill wording and preserves the catalog through prompt sanitization", () => {
		const resolved = resolveCursorSkillSystemPrompt(piSkillSection, cursorModel, {
			...createDefaultSystemPromptOptions("/repo"),
			skills: [skill],
		});
		expect(resolved).toContain(CURSOR_ACTIVATE_SKILL_MCP_NAME);
		expect(resolved).toContain("<name>global-skill</name>");
		expect(resolved).not.toContain("Use the read tool to load a skill's file");
		const prompt = buildCursorPrompt({ systemPrompt: resolved, messages: [] });

		expect(prompt.text).toContain(CURSOR_ACTIVATE_SKILL_MCP_NAME);
		expect(prompt.text).toContain("global-skill");
	});
});

describe("registerCursorSkillTool", () => {
	it("adds a bridgeable activation tool for Cursor runs with visible pi skills", async () => {
		const dir = await mkdtemp(join(tmpdir(), "pi-cursor-skill-"));
		onTestFinished(() => rm(dir, { recursive: true, force: true }));
		const skillDir = join(dir, "global-skill");
		const resource = process.platform === "win32" ? "references/a/b.md" : "references/a\\b.md";
		const resourcePath = join(skillDir, resource);
		await mkdir(dirname(resourcePath), { recursive: true });
		const skillPath = join(skillDir, "SKILL.md");
		await writeFile(
			skillPath,
			"---\nname: global-skill\ndescription: Global skill\n---\n# Global Skill\nFollow this skill.",
		);
		await writeFile(resourcePath, "Reference details");
		const skill = makeSkill({ name: "global-skill", description: "Global skill", filePath: skillPath });
		const pi = createPiHarness({ activeTools: ["read"] });
		registerCursorSkillTool(pi);

		const event = {
			type: "before_agent_start",
			messageType: "user",
			prompt: "hello",
			systemPrompt: "System prompt.",
			systemPromptOptions: { ...createDefaultSystemPromptOptions(dir), skills: [skill] },
		} satisfies BeforeAgentStartEvent & { messageType: "user" };
		const result = await pi.invokeEvent("before_agent_start", event, { model: makeModel("composer-2.5"), cwd: dir });

		expect(result).toBeUndefined();
		expect(event.systemPromptOptions.sections["skills"]).toContain(CURSOR_ACTIVATE_SKILL_MCP_NAME);
		expect(pi._activeToolNames()).toContain(CURSOR_ACTIVATE_SKILL_TOOL_NAME);
		const skillBridgeTool = buildCursorPiToolBridgeSnapshot(pi).tools.find(
			(entry) => entry.piToolName === CURSOR_ACTIVATE_SKILL_TOOL_NAME,
		);
		expect(skillBridgeTool).toMatchObject({
			piToolName: CURSOR_ACTIVATE_SKILL_TOOL_NAME,
			mcpToolName: CURSOR_ACTIVATE_SKILL_MCP_NAME,
			inputSchema: { additionalProperties: false },
		});

		const tool = getHarnessRegisteredTool(pi._tools, CURSOR_ACTIVATE_SKILL_TOOL_NAME);
		const args = { skill: "global-skill" };
		expect(tool.prepareArguments?.({ name: "global-skill" })).toEqual(args);
		expect(tool.prepareArguments?.(args)).toBe(args);
		for (const invalid of [null, { name: 123 }, { skill: 123, name: "global-skill" }]) {
			expect(tool.prepareArguments?.(invalid)).toBe(invalid);
		}
		const toolResult = await tool.execute(
			"call-1",
			args,
			undefined,
			undefined,
			createExtensionTestContext({ model: makeModel("composer-2.5"), cwd: dir }),
		);
		const text = toolResult.content[0]?.type === "text" ? toolResult.content[0].text : "";

		expect(toolResult).not.toMatchObject({ isError: true });
		expect(text).toContain('<skill_content name="global-skill">');
		expect(text).toContain("# Global Skill");
		expect(text).toContain(`<file>${resource}</file>`);
	});

	it("keeps the activation tool inactive and omits the catalog in cloud runtime", async () => {
		process.env["PI_CURSOR_RUNTIME"] = "cloud";
		const skill = makeSkill({
			name: "global-skill",
			description: "Global skill",
			filePath: "/repo/global-skill/SKILL.md",
		});
		const pi = createPiHarness({ activeTools: ["read"] });
		registerCursorSkillTool(pi);

		const generatedCatalog = [
			"The following skills provide specialized instructions for specific tasks.",
			"<available_skills><skill><name>global-skill</name><location>/repo/global-skill/SKILL.md</location></skill></available_skills>",
		].join("\n");
		const event = {
			type: "before_agent_start",
			messageType: "user",
			prompt: "hello",
			systemPrompt: `System prompt.\n\n${generatedCatalog}`,
			systemPromptOptions: {
				...createDefaultSystemPromptOptions("/repo"),
				skills: [skill],
				sections: { skills: generatedCatalog },
			},
		} satisfies BeforeAgentStartEvent & { messageType: "user" };
		const result = await pi.invokeEvent("before_agent_start", event, {
			model: makeModel("composer-2.5"),
			cwd: "/repo",
		});

		expect(result).toBeUndefined();
		expect(event.systemPromptOptions.skills).toEqual([]);
		expect(event.systemPromptOptions.sections.skills).toBeUndefined();
		expect(pi._activeToolNames()).not.toContain(CURSOR_ACTIVATE_SKILL_TOOL_NAME);
	});

	it("preserves custom non-catalog skill section overrides from earlier extensions on cloud and local", async () => {
		const skill = makeSkill({
			name: "global-skill",
			description: "Global skill",
			filePath: "/repo/global-skill/SKILL.md",
		});
		const customGuidance = "Use the remote skill service for deployment tasks.";
		const pi = createPiHarness({ activeTools: ["read"] });
		registerCursorSkillTool(pi);

		process.env["PI_CURSOR_RUNTIME"] = "cloud";
		const cloudEvent = {
			type: "before_agent_start",
			messageType: "user",
			prompt: "hello",
			systemPrompt: "System prompt.",
			systemPromptOptions: {
				...createDefaultSystemPromptOptions("/repo"),
				skills: [skill],
				sections: { skills: customGuidance },
			},
		} satisfies BeforeAgentStartEvent & { messageType: "user" };
		await pi.invokeEvent("before_agent_start", cloudEvent, { model: makeModel("composer-2.5"), cwd: "/repo" });
		expect(cloudEvent.systemPromptOptions.skills).toEqual([]);
		expect(cloudEvent.systemPromptOptions.sections.skills).toBe(customGuidance);

		process.env["PI_CURSOR_RUNTIME"] = "local";
		const localEvent = {
			type: "before_agent_start",
			messageType: "user",
			prompt: "hello",
			systemPrompt: "System prompt.",
			systemPromptOptions: {
				...createDefaultSystemPromptOptions("/repo"),
				skills: [skill],
				sections: { skills: customGuidance },
			},
		} satisfies BeforeAgentStartEvent & { messageType: "user" };
		await pi.invokeEvent("before_agent_start", localEvent, { model: makeModel("composer-2.5"), cwd: "/repo" });
		expect(localEvent.systemPromptOptions.sections.skills).toContain(customGuidance);
		expect(localEvent.systemPromptOptions.sections.skills).toContain(CURSOR_ACTIVATE_SKILL_MCP_NAME);
	});

	it("preserves the forced prompt fallback", async () => {
		const pi = createPiHarness({ activeTools: ["read"] });
		registerCursorSkillTool(pi);
		const event = {
			type: "before_agent_start",
			messageType: "user",
			prompt: "hello",
			systemPrompt: "Forced system prompt.",
			systemPromptOptions: {
				...createDefaultSystemPromptOptions("/repo"),
				forceSystemPrompt: "Forced system prompt.",
				skills: [makeSkill({ name: "global-skill", description: "Global skill", filePath: "/repo/SKILL.md" })],
			},
		} satisfies BeforeAgentStartEvent & { messageType: "user" };
		const result = await pi.invokeEvent("before_agent_start", event, {
			model: makeModel("composer-2.5"),
			cwd: "/repo",
		});

		expect(result?.systemPrompt).toContain("Forced system prompt.");
		expect(result?.systemPrompt).toContain(CURSOR_ACTIVATE_SKILL_MCP_NAME);
	});

	it.each(["local", "cloud"])(
		"keeps the %s forced fallback in sync with Pi's structured skill section",
		async (runtime) => {
			process.env["PI_CURSOR_RUNTIME"] = runtime;
			const pi = createPiHarness({ activeTools: ["read"] });
			registerCursorSkillTool(pi);
			const render = loadInstalledPiBuildSystemPrompt();
			const ctx = { model: makeModel("composer-2.5"), cwd: "/repo" };
			const options = {
				...createDefaultSystemPromptOptions(ctx.cwd),
				model: ctx.model,
				selectedTools: ["read"],
				skills: [
					makeSkill({ name: "global-skill", filePath: "/repo/SKILL.md" }),
					makeSkill({ name: "manual-only", filePath: "/repo/manual/SKILL.md", disableModelInvocation: true }),
				],
			};
			const systemPrompt = render(options);
			expect(systemPrompt).toContain("<skills>");
			const event = { type: "before_agent_start", messageType: "user", prompt: "hello", systemPrompt } as const;
			const forced = await pi.invokeEvent(
				"before_agent_start",
				{
					...event,
					systemPromptOptions: { ...options, forceSystemPrompt: systemPrompt },
				},
				ctx,
			);
			const structured = await pi.invokeEvent("before_agent_start", { ...event, systemPromptOptions: options }, ctx);

			expect(structured).toBeUndefined();
			const rendered = render(options);
			expect(forced?.systemPrompt).toBe(rendered);
			expect(rendered).toContain("<model>");
			expect(rendered).toContain("composer-2.5");
			expect(rendered.includes(CURSOR_ACTIVATE_SKILL_MCP_NAME)).toBe(runtime === "local");
		},
	);

	it("ignores invalid Cursor runtime overrides for non-Cursor models", async () => {
		process.env["PI_CURSOR_RUNTIME"] = "remote";
		const pi = createPiHarness({ activeTools: ["read"] });
		registerCursorSkillTool(pi);
		const model = { ...makeModel("claude-sonnet-4-5"), provider: "anthropic", api: "anthropic-messages" };

		const event = {
			type: "before_agent_start",
			messageType: "user",
			prompt: "hello",
			systemPrompt: "System prompt.",
			systemPromptOptions: createDefaultSystemPromptOptions("/repo"),
		} satisfies BeforeAgentStartEvent & { messageType: "user" };
		const result = await pi.invokeEvent("before_agent_start", event, { model, cwd: "/repo" });

		expect(result).toBeUndefined();
		expect(pi._activeToolNames()).not.toContain(CURSOR_ACTIVATE_SKILL_TOOL_NAME);
	});

	it("does not expose the activation tool when no visible skills are available", async () => {
		const pi = createPiHarness({ activeTools: ["read"] });
		registerCursorSkillTool(pi);
		const event = {
			type: "before_agent_start",
			messageType: "user",
			prompt: "hello",
			systemPrompt: "System prompt.",
			systemPromptOptions: createDefaultSystemPromptOptions("/repo"),
		} satisfies BeforeAgentStartEvent & { messageType: "user" };
		await pi.invokeEvent("before_agent_start", event, { model: makeModel("composer-2.5"), cwd: "/repo" });

		expect(pi._activeToolNames()).not.toContain(CURSOR_ACTIVATE_SKILL_TOOL_NAME);
	});
});
