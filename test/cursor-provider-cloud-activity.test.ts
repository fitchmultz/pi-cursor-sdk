// Install the external SDK transport mock before the static provider dependency graph evaluates.
import {
	asMockCursorRun,
	collectEvents,
	collectTextDeltas,
	collectThinkingDeltas,
	createBuiltinToolInfo,
	getDoneEvent,
	getCreatedAgentOptions,
	isCursorToolStreamEvent,
	isToolCallBlock,
	makeContext,
	makeModel,
	mockCreatedAgent,
	registerBridgeForProviderTest,
	resetCursorProviderTestState,
} from "./helpers/cursor-provider-harness.js";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Run, RunResult, SendOptions } from "@cursor/sdk";
import { AssistantMessageComponent, initTheme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
const RENDER_WIDTH = 80;

interface CapturedCallbackFixture {
	normalizedAgentId: string;
	normalizedRunId: string;
	callbacks: Array<
		| { channel: "onDelta"; args: Parameters<NonNullable<SendOptions["onDelta"]>>[0] }
		| { channel: "onStep"; args: Parameters<NonNullable<SendOptions["onStep"]>>[0] }
	>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isReadToolCall(value: Record<string, unknown>, requireResult: boolean): boolean {
	if (value["type"] !== "read" || !isRecord(value["args"]) || typeof value["args"]["path"] !== "string") {
		return false;
	}
	if (!requireResult) {
		return true;
	}
	return (
		isRecord(value["result"]) &&
		value["result"]["status"] === "success" &&
		isRecord(value["result"]["value"]) &&
		typeof value["result"]["value"]["content"] === "string" &&
		typeof value["result"]["value"]["totalLines"] === "number" &&
		typeof value["result"]["value"]["fileSize"] === "number"
	);
}

function isShellToolCall(value: Record<string, unknown>, requireResult: boolean): boolean {
	if (value["type"] !== "shell" || !isRecord(value["args"]) || typeof value["args"]["command"] !== "string") {
		return false;
	}
	if (!requireResult) {
		return true;
	}
	return (
		isRecord(value["result"]) &&
		value["result"]["status"] === "success" &&
		isRecord(value["result"]["value"]) &&
		typeof value["result"]["value"]["stdout"] === "string" &&
		typeof value["result"]["value"]["stderr"] === "string" &&
		typeof value["result"]["value"]["exitCode"] === "number"
	);
}

function isTaskToolCall(value: Record<string, unknown>, requireResult: boolean): boolean {
	if (value["type"] !== "task" || !isRecord(value["args"]) || typeof value["args"]["description"] !== "string") {
		return false;
	}
	if (!requireResult) {
		return true;
	}
	return (
		isRecord(value["result"]) &&
		value["result"]["status"] === "success" &&
		isRecord(value["result"]["value"]) &&
		typeof value["result"]["value"]["description"] === "string" &&
		typeof value["result"]["value"]["result"] === "string"
	);
}

function isToolCallShape(value: unknown, requireResult: boolean): boolean {
	if (!isRecord(value)) {
		return false;
	}
	return (
		isReadToolCall(value, requireResult) ||
		isShellToolCall(value, requireResult) ||
		isTaskToolCall(value, requireResult)
	);
}

function isOnDeltaArgs(value: unknown): value is Parameters<NonNullable<SendOptions["onDelta"]>>[0] {
	if (!isRecord(value) || !isRecord(value["update"])) {
		return false;
	}
	const { type } = value["update"];
	if (type === "text-delta") {
		return typeof value["update"]["text"] === "string";
	}
	if (type === "tool-call-started") {
		return typeof value["update"]["callId"] === "string" && isToolCallShape(value["update"]["toolCall"], false);
	}
	if (type === "tool-call-completed") {
		return typeof value["update"]["callId"] === "string" && isToolCallShape(value["update"]["toolCall"], true);
	}
	return false;
}

function isOnStepArgs(value: unknown): value is Parameters<NonNullable<SendOptions["onStep"]>>[0] {
	return (
		isRecord(value) &&
		isRecord(value["step"]) &&
		value["step"]["type"] === "toolCall" &&
		isToolCallShape(value["step"]["message"], true)
	);
}

function parseCapturedCallbackFixture(raw: unknown): CapturedCallbackFixture {
	if (!isRecord(raw)) {
		throw new Error("Expected captured callback fixture object");
	}
	const { normalizedAgentId, normalizedRunId, callbacks } = raw;
	if (typeof normalizedAgentId !== "string" || typeof normalizedRunId !== "string" || !Array.isArray(callbacks)) {
		throw new Error("Captured callback fixture missing required fields");
	}
	const parsedCallbacks: CapturedCallbackFixture["callbacks"] = [];
	for (const entry of callbacks) {
		if (!isRecord(entry)) {
			throw new Error("Expected callback fixture entry object");
		}
		if (entry["channel"] === "onDelta" && isOnDeltaArgs(entry["args"])) {
			parsedCallbacks.push({ channel: "onDelta", args: entry["args"] });
		} else if (entry["channel"] === "onStep" && isOnStepArgs(entry["args"])) {
			parsedCallbacks.push({ channel: "onStep", args: entry["args"] });
		} else {
			throw new Error(`Unexpected callback fixture entry: ${String(entry["channel"])}`);
		}
	}
	return {
		normalizedAgentId,
		normalizedRunId,
		callbacks: parsedCallbacks,
	};
}

const fixture = parseCapturedCallbackFixture(
	JSON.parse(
		readFileSync(new URL("./fixtures/cursor-cloud-activity-callbacks-2026-07-19.json", import.meta.url), "utf8"),
	),
);

describe("cloud provider captured activity callbacks", () => {
	beforeEach(async () => {
		await resetCursorProviderTestState();
		vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
	});
	afterEach(async () => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		await resetCursorProviderTestState();
		vi.unstubAllGlobals();
	});

	it("routes normalized captured onDelta/onStep activity through the cloud coordinator without local replay or bridge leakage", async () => {
		vi.stubEnv("PI_CURSOR_RUNTIME", "cloud");
		vi.stubEnv("PI_CURSOR_CLOUD_ACK", "1");
		vi.stubEnv("PI_CURSOR_CLOUD_ALLOW_LOCAL_STATE", "1");
		vi.stubEnv("PI_CURSOR_NATIVE_TOOL_DISPLAY", "1");
		vi.stubEnv("PI_CURSOR_REGISTER_NATIVE_TOOLS", "1");
		vi.stubEnv("PI_CURSOR_PI_TOOL_BRIDGE", "1");
		vi.stubEnv("PI_CURSOR_EXPOSE_BUILTIN_TOOLS", "1");
		registerBridgeForProviderTest({ active: ["read"], tools: [createBuiltinToolInfo("read")] });

		let observedSendOptions: SendOptions | undefined;
		const send = vi.fn<(_message: unknown, options?: SendOptions) => Promise<Run>>(
			async (_message: unknown, options: SendOptions = {}) => {
				observedSendOptions = options;
				for (const callback of fixture.callbacks) {
					if (callback.channel === "onDelta") {
						await options.onDelta?.(callback.args);
					} else {
						await options.onStep?.(callback.args);
					}
				}
				return asMockCursorRun({
					id: fixture.normalizedRunId,
					agentId: fixture.normalizedAgentId,
					status: "finished",
					wait: vi.fn<() => Promise<RunResult>>().mockResolvedValue({
						id: fixture.normalizedRunId,
						status: "finished",
						result: "CLOUD_ACTIVITY_FIXTURE_OK",
						git: { branches: [] },
					}),
				});
			},
		);
		mockCreatedAgent({
			agentId: fixture.normalizedAgentId,
			send,
			listArtifacts: vi.fn<() => Promise<never[]>>().mockResolvedValue([]),
		});

		const events = await collectEvents(streamCursor(makeModel("composer-2-5"), makeContext(), { apiKey: "test-key" }));
		const trace = collectThinkingDeltas(events);
		const done = getDoneEvent(events);
		const createOptions = getCreatedAgentOptions();

		expect(createOptions).toMatchObject({ cloud: {}, mode: "agent" });
		expect(createOptions).not.toHaveProperty("local");
		expect(createOptions).not.toHaveProperty("mcpServers");
		expect(createOptions).not.toHaveProperty("customTools");
		expect(createOptions).not.toHaveProperty("settingSources");
		expect(observedSendOptions).toMatchObject({ mode: "agent" });
		expect(observedSendOptions).not.toHaveProperty("local");
		expect(observedSendOptions).not.toHaveProperty("mcpServers");
		expect(observedSendOptions).not.toHaveProperty("cloud");

		expect(trace).toContain("read README.md");
		expect(trace).toContain("# normalized cloud fixture");
		expect(trace).toContain("$ printf cloud-shell-ok");
		expect(trace).toContain("cloud-shell-ok");
		expect(trace).toContain("Inspect normalized cloud activity");
		expect(collectTextDeltas(events)).toBe("CLOUD_ACTIVITY_FIXTURE_OK");
		expect(trace.length).toBeLessThan(2_000);
		expect(trace).not.toContain("pi__");
		expect(events.length).toBeLessThan(40);
		expect(events.filter(isCursorToolStreamEvent)).toHaveLength(0);
		expect(done.reason).toBe("stop");
		expect(done.message.content.some(isToolCallBlock)).toBe(false);

		initTheme("dark", false);
		const renderedLines = new AssistantMessageComponent(done.message).render(RENDER_WIDTH);
		expect(renderedLines.length).toBeGreaterThan(0);
		expect(renderedLines.length).toBeLessThan(40);
		for (const line of renderedLines) {
			expect(visibleWidth(line)).toBeLessThanOrEqual(RENDER_WIDTH);
		}
		const renderedText = renderedLines.join("\n");
		expect(renderedText).toContain("read README.md");
		expect(renderedText).toMatch(/normalized cloud fixture/);
		expect(renderedText).toContain("$ printf cloud-shell-ok");
		expect(renderedText).toContain("cloud-shell-ok");
		expect(renderedText).toContain("Inspect normalized cloud activity");
		expect(renderedText).toContain("CLOUD_ACTIVITY_FIXTURE_OK");
		expect(renderedText).not.toContain("pi__");
		expect(renderedText).not.toMatch(/native.?replay|toolCall|toolUse/i);
	});
});
