import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, expect, it } from "vitest";
import {
	createAgentSessionFromServices,
	createAgentSessionServices,
	SessionManager,
	SettingsManager,
	type ExtensionFactory,
	type Skill,
} from "@earendil-works/pi-coding-agent";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
	createAssistantMessageEventStream,
	getCurrentSystemPrompt,
	getCurrentTools,
	type AssistantMessage,
	type Context,
	type JsonObject,
} from "@earendil-works/pi-ai";
import {
	CURSOR_ACTIVATE_SKILL_MCP_NAME,
	CURSOR_ACTIVATE_SKILL_TOOL_NAME,
	registerCursorSkillTool,
} from "../src/cursor-skill-tool.js";
import {
	registerCursorPiToolBridge,
	type CursorPiToolBridgeRun,
	type CursorPiBridgeToolRequest,
} from "../src/cursor-pi-tool-bridge.js";
import { computeCursorContextFingerprint } from "../src/context.js";
import { registerCursorAgentsContextDedup } from "../src/cursor-agents-context-registration.js";
import { CURSOR_SETTING_SOURCES_ENV } from "../src/cursor-setting-sources.js";
import { planCursorSessionSend } from "../src/cursor-session-send-policy.js";
import { getCursorPiBridgeMcpUrl, makeAssistantMessage } from "./helpers/pi-harness.js";

async function createSkill(root: string, name: string, instructions: string): Promise<Skill> {
	const baseDir = join(root, name);
	await mkdir(baseDir);
	const filePath = join(baseDir, "SKILL.md");
	await writeFile(filePath, `---\nname: ${name}\ndescription: Proof skill\n---\n${instructions}\n`);
	return {
		name,
		description: `${name} skill`,
		filePath,
		baseDir,
		disableModelInvocation: false,
		sourceInfo: { path: filePath, source: "test", scope: "user", origin: "top-level" },
	};
}

async function createNativeSkillSession(
	root: string,
	skills: Skill[],
	respond: (context: Context) => AssistantMessage["content"] | Promise<AssistantMessage["content"]>,
	extensionFactories: ExtensionFactory[] = [],
) {
	const services = await createAgentSessionServices({
		cwd: root,
		agentDir: join(root, "agent"),
		settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } }),
		resourceLoaderOptions: {
			noExtensions: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			noContextFiles: true,
			extensionFactories: [registerCursorSkillTool, ...extensionFactories],
			skillsOverride: () => ({ skills, diagnostics: [] }),
		},
	});
	services.modelRuntime.registerProvider("cursor", {
		name: "Cursor native contract test",
		baseUrl: "https://example.invalid",
		apiKey: "unused-test-key",
		api: "cursor-sdk",
		models: [
			{
				id: "proof",
				name: "Proof",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 256000,
				maxTokens: 32000,
			},
			{
				id: "alternate",
				name: "Alternate",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 256000,
				maxTokens: 32000,
			},
		],
		streamSimple(model, context) {
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() => {
				const run = async () => {
					const message = { ...makeAssistantMessage(), api: model.api, provider: model.provider, model: model.id };
					try {
						const content = await respond(context);
						const reason = content.some((block) => block.type === "toolCall") ? "toolUse" : "stop";
						const completed: AssistantMessage = { ...message, content, stopReason: reason };
						stream.push({ type: "start", partial: completed });
						stream.push({ type: "done", reason, message: completed });
					} catch (error) {
						stream.push({
							type: "error",
							reason: "error",
							error: { ...message, stopReason: "error", errorMessage: String(error) },
						});
					} finally {
						stream.end();
					}
				};
				run().catch(() => {});
			});
			return stream;
		},
	});
	const model = services.modelRuntime.getModel("cursor", "proof");
	if (!model) {
		throw new Error("Missing registered proof model");
	}
	const { session } = await createAgentSessionFromServices({
		services,
		sessionManager: SessionManager.inMemory(root),
		model,
	});
	await session.bindExtensions({ mode: "json" });
	return { session, services };
}

function readSingleTextToolResult(result: Awaited<ReturnType<Client["callTool"]>> | undefined): string {
	const content = Array.isArray(result?.content) ? result.content : [];
	if (content.length !== 1) {
		throw new Error(`Expected 1 tool content item, got ${content.length}`);
	}
	const item = content[0];
	if (item === undefined || item.type !== "text" || !("text" in item) || typeof item.text !== "string") {
		throw new Error("Expected single text content block");
	}
	expect(content).toEqual([{ type: "text", text: item.text }]);
	return item.text;
}

// Pi prepares and validates the fields, including legacy keys with undefined values.
function isPlainArgumentRecord(value: unknown): value is JsonObject {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return false;
	}
	const prototype: unknown = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function requireJsonObject(value: unknown): JsonObject {
	if (!isPlainArgumentRecord(value)) {
		throw new Error("Expected a plain object for tool arguments");
	}
	return value;
}

it("uses the bridged skill argument and lets Pi prepare legacy names before validation", async () => {
	const root = await mkdtemp(join(tmpdir(), "cursor-skill-bridge-"));
	const skill = await createSkill(root, "alias-skill", "Follow the alias skill instructions.");
	const client = new Client({ name: "cursor-native-skill-test", version: "1.0.0" });
	let bridge: ReturnType<typeof registerCursorPiToolBridge>;
	let run: CursorPiToolBridgeRun | undefined;
	let results: Promise<Awaited<ReturnType<typeof client.callTool>>[]> | undefined;
	const { session } = await createNativeSkillSession(
		root,
		[skill],
		async (context) => {
			if (run) {
				await run.resolveToolResultsFromContext(context);
				return [{ type: "text", text: "OK" }];
			}
			const requests: CursorPiBridgeToolRequest[] = [];
			const batch = Promise.withResolvers<CursorPiBridgeToolRequest[]>();
			run = await bridge.createRun({
				onToolRequest(request) {
					requests.push(request);
					if (requests.length === 3) {
						batch.resolve(requests);
					}
				},
			});
			await client.connect(new StreamableHTTPClientTransport(new URL(getCursorPiBridgeMcpUrl(run))));
			results = Promise.all(
				[{ skill: "alias-skill" }, { name: "alias-skill" }, {}].map((args) =>
					client.callTool({
						name: CURSOR_ACTIVATE_SKILL_MCP_NAME,
						arguments: args,
					}),
				),
			);
			return (
				await Promise.race([
					batch.promise,
					results.then(() => {
						throw new Error("MCP calls did not reach Pi");
					}),
				])
			).map((request) => ({
				type: "toolCall" as const,
				id: request.piToolCallId,
				name: request.piToolName,
				arguments: requireJsonObject(structuredClone(request.args)),
			}));
		},
		[
			(pi) => {
				bridge = registerCursorPiToolBridge(pi);
			},
		],
	);
	try {
		await session.prompt("Use the alias skill.");
		const lastMessage = session.messages.at(-1);
		if (lastMessage?.role === "assistant" && lastMessage.stopReason === "error") {
			throw new Error(lastMessage.errorMessage);
		}
		if (!results) {
			throw new Error("Expected MCP call results");
		}
		const [activation, legacyActivation, invalid] = await results;
		expect(readSingleTextToolResult(activation)).toContain("Follow the alias skill instructions.");
		expect(legacyActivation).toEqual(activation);
		expect(invalid).toMatchObject({ isError: true });
		expect(readSingleTextToolResult(invalid)).toMatch(/validation failed[\s\S]*skill/i);
		const schema = run?.snapshot.tools.find((tool) => tool.piToolName === CURSOR_ACTIVATE_SKILL_TOOL_NAME)?.inputSchema;
		expect(schema).toMatchObject({
			required: ["skill"],
			additionalProperties: false,
			properties: { skill: { type: "string" } },
		});
		expect(Object.keys(schema?.properties ?? {})).toEqual(["skill"]);
	} finally {
		session.dispose();
		await client.close();
		await run?.dispose();
		await rm(root, { recursive: true, force: true });
	}
}, 15000);

it("keeps native Pi prompts stable after lazy skill activation without losing the skill tool", async () => {
	const root = await mkdtemp(join(tmpdir(), "cursor-skill-native-"));
	const skill = await createSkill(root, "proof", "Follow the proof skill instructions.");
	const captured: Context[] = [];
	const { session } = await createNativeSkillSession(root, [skill], (context) => {
		captured.push({ ...context, messages: structuredClone(context.messages) });
		return captured.length === 1
			? [{ type: "toolCall", id: "activate-proof", name: "cursor_activate_skill", arguments: { skill: "proof" } }]
			: [{ type: "text", text: "OK" }];
	});
	try {
		await session.prompt("Use the proof skill.");
		await session.prompt("Follow up.");
		expect(captured, JSON.stringify(session.messages)).toHaveLength(3);
		assert.isDefined(captured[0]);
		assert.isDefined(captured[1]);
		assert.isDefined(captured[2]);
		const activation = captured[1].messages.find((message) => message.role === "toolResult");
		expect(activation).toMatchObject({ toolName: "cursor_activate_skill", isError: false });
		const content = activation?.content
			.filter((block) => block.type === "text")
			.map((block) => block.text)
			.join("\n");
		expect(content).toContain("Follow the proof skill instructions.");
		expect(content).toContain(`Skill directory: ${skill.baseDir}`);
		expect(
			getCurrentTools(captured[0].messages).find((tool) => tool.name === "cursor_activate_skill")?.description,
		).toContain("Load full pi Agent Skill instructions");
		expect(getCurrentSystemPrompt(captured[0].messages)).toContain(
			'call pi__cursor_activate_skill with {"skill":"..."}',
		);
		expect(getCurrentSystemPrompt(captured[2].messages)).toBe(getCurrentSystemPrompt(captured[0].messages));
		expect(
			planCursorSessionSend(
				{
					bootstrapped: true,
					incrementalSendCount: 0,
					contextFingerprint: computeCursorContextFingerprint(captured[0]),
				},
				captured[2],
			),
		).toMatchObject({ mode: "incremental", resetAgent: false });
	} finally {
		session.dispose();
		await rm(root, { recursive: true, force: true });
	}
}, 15000);

it.each(["session_start", "activation", "model_select"] as const)(
	"isolates native skill activation from a sibling's %s",
	async (siblingEvent) => {
		const rootA = await mkdtemp(join(tmpdir(), "cursor-skill-native-a-"));
		const rootB = await mkdtemp(join(tmpdir(), "cursor-skill-native-b-"));
		const skillsA = await Promise.all([
			createSkill(rootA, "proof", "Follow only session A's instructions."),
			createSkill(rootA, "a-only", "Available only to session A."),
		]);
		const skillsB = await Promise.all([
			createSkill(rootB, "proof", "Follow only session B's instructions."),
			createSkill(rootB, "b-only", "Available only to session B."),
		]);
		const enteredA = Promise.withResolvers<undefined>();
		const releaseA = Promise.withResolvers<undefined>();
		function activationCalls(context: Context, ownName: string): AssistantMessage["content"] {
			if (context.messages.at(-1)?.role !== "user") {
				return [{ type: "text", text: "OK" }];
			}
			return ["proof", ownName, "missing"].map((name) => ({
				type: "toolCall" as const,
				id: `activate-${name}`,
				name: "cursor_activate_skill",
				arguments: { name },
			}));
		}
		const { session: a } = await createNativeSkillSession(rootA, skillsA, async (context) => {
			if (context.messages.at(-1)?.role === "user") {
				enteredA.resolve(undefined);
				await releaseA.promise;
			}
			return activationCalls(context, "a-only");
		});
		let b: typeof a | undefined;
		let pendingA: Promise<void> | undefined;
		function expectOwnedActivation(session: typeof a, skills: Skill[], owner: string): void {
			const results = session.messages.filter((message) => message.role === "toolResult").slice(-3);
			expect(results).toHaveLength(3);
			for (const [index, skill] of skills.entries()) {
				expect(results[index]).toMatchObject({
					toolName: "cursor_activate_skill",
					isError: false,
					details: { filePath: skill.filePath, availableSkillNames: skills.map((item) => item.name).sort() },
				});
			}
			const firstResultContent = results[0]?.content;
			const firstText = firstResultContent?.[0]?.type === "text" ? firstResultContent[0].text : "";
			expect(firstResultContent).toEqual([{ type: "text", text: firstText }]);
			expect(firstText).toContain(`Follow only session ${owner}'s instructions.`);
			expect(results[2]).toMatchObject({
				isError: true,
				content: [
					{
						type: "text",
						text: `Skill not available: missing. Available skills: ${skills
							.map((skill) => skill.name)
							.sort()
							.join(", ")}.`,
					},
				],
			});
		}
		try {
			pendingA = a.prompt("Activate my skills and report unavailable names.");
			await enteredA.promise;
			// A's native request already exposes its tool; sibling lifecycle must not change its catalog.
			const sibling = await createNativeSkillSession(rootB, skillsB, (context) => activationCalls(context, "b-only"));
			b = sibling.session;
			if (siblingEvent !== "session_start") {
				await b.prompt("Activate my skills and report unavailable names.");
				expectOwnedActivation(b, skillsB, "B");
			}
			let activeAfterModelSelect: string[] | undefined;
			if (siblingEvent === "model_select") {
				const alternateModel = sibling.services.modelRuntime.getModel("cursor", "alternate");
				if (!alternateModel) {
					throw new Error("Expected cursor/alternate model");
				}
				await b.setModel(alternateModel);
				activeAfterModelSelect = b.getActiveToolNames();
			}
			expect(activeAfterModelSelect?.includes("cursor_activate_skill") ?? false).toBe(false);
			expect(a.getActiveToolNames()).toContain("cursor_activate_skill");
			releaseA.resolve(undefined);
			await pendingA;
			expectOwnedActivation(a, skillsA, "A");
			await b.prompt("Activate my own skills after A finishes.");
			expectOwnedActivation(b, skillsB, "B");
		} finally {
			releaseA.resolve(undefined);
			await pendingA;
			a.dispose();
			b?.dispose();
			await Promise.all([rm(rootA, { recursive: true, force: true }), rm(rootB, { recursive: true, force: true })]);
		}
	},
	15000,
);

it("preserves later extensions' systemPromptOptions.sections alongside Cursor skill and context hooks", async () => {
	const previousSettingSources = process.env[CURSOR_SETTING_SOURCES_ENV];
	process.env[CURSOR_SETTING_SOURCES_ENV] = "all";
	const root = await mkdtemp(join(tmpdir(), "cursor-skill-sections-"));
	const skill = await createSkill(root, "proof", "Follow the proof skill instructions.");
	const captured: Context[] = [];
	const contextFixture: ExtensionFactory = (pi) => {
		pi.on("before_agent_start", (event) => {
			event.systemPromptOptions.contextFiles = [
				{ path: join(root, "AGENTS.md"), content: "OVERLAPPING_PROJECT_AGENTS" },
				{ path: join(root, "NOTES.md"), content: "PRESERVED_PROJECT_NOTES" },
			];
		});
	};
	const laterSectionExtension: ExtensionFactory = (pi) => {
		pi.on("before_agent_start", (event) => {
			event.systemPromptOptions.sections["reply_style"] = "Format replies with status pills.";
		});
	};
	const { session } = await createNativeSkillSession(
		root,
		[skill],
		(context) => {
			captured.push({ ...context, messages: structuredClone(context.messages) });
			return [{ type: "text", text: "OK" }];
		},
		[contextFixture, registerCursorAgentsContextDedup, laterSectionExtension],
	);
	try {
		await session.prompt("Hello.");
		expect(captured).toHaveLength(1);
		assert.isDefined(captured[0]);
		const systemPrompt = getCurrentSystemPrompt(captured[0].messages);
		expect(systemPrompt).toContain("call pi__cursor_activate_skill");
		expect(systemPrompt).toContain("<reply_style>\nFormat replies with status pills.\n</reply_style>");
		expect(systemPrompt).not.toContain("OVERLAPPING_PROJECT_AGENTS");
		expect(systemPrompt).toContain("PRESERVED_PROJECT_NOTES");
	} finally {
		if (previousSettingSources === undefined) {
			delete process.env[CURSOR_SETTING_SOURCES_ENV];
		} else {
			process.env[CURSOR_SETTING_SOURCES_ENV] = previousSettingSources;
		}
		session.dispose();
		await rm(root, { recursive: true, force: true });
	}
}, 15000);
