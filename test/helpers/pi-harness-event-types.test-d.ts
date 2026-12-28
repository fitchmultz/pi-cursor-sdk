import type { HarnessEventInvokeResult, HarnessEventMap } from "./pi-harness.js";

// Negative compile tests: invalid harness payloads must not type-check.
// @ts-expect-error: session_start requires type and reason
const _invalidSessionStart = {} satisfies HarnessEventMap["session_start"];

const _invalidModelSelect = {
	type: "model_select",
	// @ts-expect-error: model_select requires a concrete model
	model: undefined,
	previousModel: undefined,
	source: "set",
} satisfies HarnessEventMap["model_select"];

const _validBeforeAgentStartInvoke: HarnessEventInvokeResult<"before_agent_start"> = {
	messages: [
		{
			customType: "notice",
			content: [{ type: "text", text: "hello" }],
			display: false,
		},
	],
	systemPrompt: "updated",
};

const _invalidBeforeAgentStartInvoke = {
	// @ts-expect-error: invoke combines handler message into messages[], not message
	message: {
		customType: "notice",
		content: [{ type: "text", text: "hello" }],
		display: false,
	},
} satisfies HarnessEventInvokeResult<"before_agent_start">;

export { _invalidSessionStart, _invalidModelSelect, _validBeforeAgentStartInvoke, _invalidBeforeAgentStartInvoke };
