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
import { CLOUD_AGENT_ID_PATTERN } from "../shared/cursor-cloud-lifecycle-constants.mjs";
import { streamCursor } from "./helpers/cursor-provider-ownership.js";
const CLOUD_RUN_ID_PATTERN = /^run-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RENDER_WIDTH = 80;

interface CapturedCallbackFixture {
	fixtureKind: string;
	sdkVersion: string;
	sourceCapture: {
		agentId: string;
		runId: string;
		onDeltaCount: number;
		onStepCount: number;
		terminalStatus: "finished";
		cleanup: {
			archived: true;
			deleted: true;
			getNotFound: true;
			listExcluded: true;
		};
	};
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

function parseSourceCapture(raw: unknown): CapturedCallbackFixture["sourceCapture"] {
	if (
		!isRecord(raw) ||
		typeof raw["agentId"] !== "string" ||
		typeof raw["runId"] !== "string" ||
		typeof raw["onDeltaCount"] !== "number" ||
		typeof raw["onStepCount"] !== "number" ||
		raw["terminalStatus"] !== "finished" ||
		!isRecord(raw["cleanup"]) ||
		raw["cleanup"]["archived"] !== true ||
		raw["cleanup"]["deleted"] !== true ||
		raw["cleanup"]["getNotFound"] !== true ||
		raw["cleanup"]["listExcluded"] !== true
	) {
		throw new Error("Captured callback fixture sourceCapture missing required fields");
	}
	return {
		agentId: raw["agentId"],
		runId: raw["runId"],
		onDeltaCount: raw["onDeltaCount"],
		onStepCount: raw["onStepCount"],
		terminalStatus: raw["terminalStatus"],
		cleanup: {
			archived: true,
			deleted: true,
			getNotFound: true,
			listExcluded: true,
		},
	};
}

function parseCapturedCallbackFixture(raw: unknown): CapturedCallbackFixture {
	if (!isRecord(raw)) {
		throw new Error("Expected captured callback fixture object");
	}
	const { fixtureKind, sdkVersion, sourceCapture, normalizedAgentId, normalizedRunId, callbacks } = raw;
	if (
		typeof fixtureKind !== "string" ||
		typeof sdkVersion !== "string" ||
		typeof normalizedAgentId !== "string" ||
		typeof normalizedRunId !== "string" ||
		!Array.isArray(callbacks)
	) {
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
		fixtureKind,
		sdkVersion,
		sourceCapture: parseSourceCapture(sourceCapture),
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
		await resetCursorProviderTestState();
	});

	it("routes normalized captured onDelta/onStep activity through the cloud coordinator without local replay or bridge leakage", async () => {
		expect(fixture.sdkVersion).toBe("1.0.23");
		expect(fixture.sourceCapture.agentId).toMatch(CLOUD_AGENT_ID_PATTERN);
		expect(fixture.sourceCapture.runId).toMatch(CLOUD_RUN_ID_PATTERN);
		expect(fixture.sourceCapture.terminalStatus).toBe("finished");
		expect(fixture.sourceCapture.cleanup).toEqual({
			archived: true,
			deleted: true,
			getNotFound: true,
			listExcluded: true,
		});
		const retainedDeltaCount = fixture.callbacks.filter((callback) => callback.channel === "onDelta").length;
		const retainedStepCount = fixture.callbacks.filter((callback) => callback.channel === "onStep").length;
		expect(fixture.sourceCapture.onDeltaCount).toBeGreaterThan(retainedDeltaCount);
		expect(fixture.sourceCapture.onStepCount).toBeGreaterThan(retainedStepCount);

		process.env["PI_CURSOR_RUNTIME"] = "cloud";
		process.env["PI_CURSOR_CLOUD_ACK"] = "1";
		process.env["PI_CURSOR_CLOUD_ALLOW_LOCAL_STATE"] = "1";
		process.env["PI_CURSOR_NATIVE_TOOL_DISPLAY"] = "1";
		process.env["PI_CURSOR_REGISTER_NATIVE_TOOLS"] = "1";
		process.env["PI_CURSOR_PI_TOOL_BRIDGE"] = "1";
		process.env["PI_CURSOR_EXPOSE_BUILTIN_TOOLS"] = "1";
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

		expect(fixture.fixtureKind).toContain("normalized-captured");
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
		expect(done.message.content.map((block) => block.type)).not.toContain("toolCall");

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
