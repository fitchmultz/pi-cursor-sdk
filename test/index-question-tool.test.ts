import { expect, it, vi } from "vitest";
import { buildCursorPiToolBridgeSnapshot, getRegisteredCursorPiToolBridge } from "../src/cursor-pi-tool-bridge.js";
import { CURSOR_ASK_QUESTION_BLOCKED_EVENT, CURSOR_ASK_QUESTION_TOOL_NAME } from "../src/cursor-question-tool.js";
import { registerOfflineIndex, useOfflineIndexEntrypoint } from "./helpers/index-entrypoint-fixture.js";
import { createExtensionPiWithOptions } from "./helpers/index-extension-test-kit.js";
import { createExtensionTestContext, createTestToolInfo, getHarnessRegisteredTool } from "./helpers/pi-harness.js";

useOfflineIndexEntrypoint();

type Ui = ReturnType<typeof createExtensionTestContext>["ui"];

async function startQuestionTool() {
	vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "0");
	vi.stubEnv("PI_CURSOR_ASK_QUESTION", "1");
	const pi = await registerOfflineIndex();
	await pi.runSessionStart();
	return { pi, tool: getHarnessRegisteredTool(pi._tools, CURSOR_ASK_QUESTION_TOOL_NAME) };
}

it.each([
	{ ask: undefined, bridge: "1", exposed: false },
	{ ask: "0", bridge: "1", exposed: false },
	{ ask: "1", bridge: "1", exposed: true },
	{ ask: "1", bridge: "0", exposed: false },
])("requires opt-in and enabled bridging (ask=$ask, bridge=$bridge)", async ({ ask, bridge, exposed }) => {
	vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "0");
	vi.stubEnv("PI_CURSOR_ASK_QUESTION", ask);
	vi.stubEnv("PI_CURSOR_PI_TOOL_BRIDGE", bridge);
	const pi = await registerOfflineIndex(
		createExtensionPiWithOptions({
			initialTools: [createTestToolInfo("sem_reindex")],
			activeTools: ["sem_reindex"],
		}),
	);
	await pi.runSessionStart();

	expect(pi._tools.some(({ name }) => name === CURSOR_ASK_QUESTION_TOOL_NAME)).toBe(ask === "1");
	expect(pi._activeToolNames()).toEqual(exposed ? ["sem_reindex", CURSOR_ASK_QUESTION_TOOL_NAME] : ["sem_reindex"]);
	expect(getRegisteredCursorPiToolBridge(pi)?.isEnabled()).toBe(bridge === "1");
	const snapshot = bridge === "1" ? buildCursorPiToolBridgeSnapshot(pi) : undefined;
	expect(snapshot?.piToolNameToMcpToolName.get("sem_reindex")).toBe(bridge === "1" ? "pi__sem_reindex" : undefined);
	expect(snapshot?.piToolNameToMcpToolName.get(CURSOR_ASK_QUESTION_TOOL_NAME)).toBe(
		exposed ? "pi__cursor_ask_question" : undefined,
	);
});

it.each([
	{
		options: [
			{ label: "Web app", value: "web" },
			{ label: "CLI", value: "cli" },
		],
		value: "web",
	},
	{ options: ["Web app", "CLI"], value: "Web app" },
])("returns the selection and the configured value $value", async ({ options, value }) => {
	const { tool } = await startQuestionTool();
	const select = vi.fn<Ui["select"]>().mockResolvedValue("Web app");
	const { signal } = new AbortController();
	const question = "What should Cursor build?";
	const input = vi.fn<Ui["input"]>();
	const context = createExtensionTestContext({ ui: { select, input } });
	const result = await tool.execute(
		"question-1",
		{ question, options, allowCustom: false },
		signal,
		undefined,
		context,
	);

	expect(select).toHaveBeenCalledExactlyOnceWith(question, ["Web app", "CLI"], { signal });
	expect(input).not.toHaveBeenCalled();
	expect(result.content).toEqual([{ type: "text", text: "User answered: Web app" }]);
	expect(result.details).toMatchObject({
		uiAvailable: true,
		cancelled: false,
		answers: [{ id: "question_1", question, answer: "Web app", value, wasCustom: false, cancelled: false }],
	});
	expect(tool.executionMode).toBe("sequential");
});

const customLabel = "Type a custom answer";

it.each([
	{ pick: customLabel, answer: customLabel, wasCustom: false },
	{ pick: `${customLabel} (2)`, answer: "Mobile", wasCustom: true },
])("distinguishes the listed option from the custom dialog: $pick", async ({ pick, answer, wasCustom }) => {
	const { tool } = await startQuestionTool();
	const select = vi.fn<Ui["select"]>().mockResolvedValue(pick);
	const input = vi.fn<Ui["input"]>().mockResolvedValue("  Mobile  ");
	const result = await tool.execute(
		"question-custom",
		{ question: "Label?", options: [customLabel, "Other"] },
		undefined,
		undefined,
		createExtensionTestContext({ ui: { select, input } }),
	);

	expect(select.mock.calls[0]?.[1]).toEqual([customLabel, "Other", `${customLabel} (2)`]);
	expect(input).toHaveBeenCalledTimes(wasCustom ? 1 : 0);
	expect(result.details).toMatchObject({
		answers: [{ answer, value: answer, wasCustom, cancelled: false }],
	});
});

it.each(["select", "input", "reject", "answer"] as const)("clears the question block after %s", async (outcome) => {
	const { pi, tool } = await startQuestionTool();
	const question = "Proceed?";
	const select = vi.fn<Ui["select"]>().mockResolvedValue(outcome === "answer" ? "Yes" : undefined);
	if (outcome === "reject") {
		select.mockRejectedValue(new Error("UI failed"));
	}
	const context = createExtensionTestContext({ ui: { select } });
	const params = outcome === "input" ? { question } : { question, options: ["Yes", "No"], allowCustom: false };
	const [result] = await Promise.allSettled([tool.execute("question-block", params, undefined, undefined, context)]);
	const cancelled = outcome !== "answer";
	const reason: unknown = expect.objectContaining({ message: "UI failed" });
	expect(result).toMatchObject(
		outcome === "reject"
			? { status: "rejected", reason }
			: {
					status: "fulfilled",
					value: {
						details: {
							cancelled,
							answers: [{ question, answer: cancelled ? null : "Yes", wasCustom: outcome === "input", cancelled }],
						},
					},
				},
	);
	expect(
		pi._eventsEmitted.filter(({ channel }) => channel === CURSOR_ASK_QUESTION_BLOCKED_EVENT).map(({ data }) => data),
	).toEqual([{ active: true }, { active: false }]);
});
