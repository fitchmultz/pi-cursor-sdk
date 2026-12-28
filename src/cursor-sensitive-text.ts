import { asRecord } from "./cursor-record-utils.js";
import type { CursorPiToolDisplay } from "./cursor-transcript-utils.js";
/** Provider-facing wrapper; canonical scrubbing lives in shared/cursor-sensitive-text.mjs. */
import { scrubSensitiveText as scrubSensitiveTextJs } from "../shared/cursor-sensitive-text.mjs";

export function scrubSensitiveText(text: string, apiKey?: string): string {
	return scrubSensitiveTextJs(text, apiKey);
}

function scrubDisplayValue(value: unknown, apiKey?: string): unknown {
	if (typeof value === "string") {
		return scrubSensitiveText(value, apiKey);
	}
	if (Array.isArray(value)) {
		return value.map((entry) => scrubDisplayValue(entry, apiKey));
	}
	const record = asRecord(value);
	if (!record) {
		return value;
	}
	return Object.fromEntries(Object.entries(record).map(([key, entry]) => [key, scrubDisplayValue(entry, apiKey)]));
}

function scrubDisplayRecord(record: Record<string, unknown>, apiKey?: string): Record<string, unknown> {
	return Object.fromEntries(Object.entries(record).map(([key, entry]) => [key, scrubDisplayValue(entry, apiKey)]));
}

function scrubContentItem(
	item: CursorPiToolDisplay["result"]["content"][number],
	apiKey?: string,
): CursorPiToolDisplay["result"]["content"][number] {
	const extraEntries = Object.entries(item)
		.filter(([key]) => key !== "type" && key !== "text")
		.map(([key, entry]) => [key, scrubDisplayValue(entry, apiKey)] as const);
	return {
		...Object.fromEntries(extraEntries),
		type: "text",
		text: scrubSensitiveText(item.text, apiKey),
	};
}

function scrubDisplayResult(result: CursorPiToolDisplay["result"], apiKey?: string): CursorPiToolDisplay["result"] {
	const extraEntries = Object.entries(result)
		.filter(([key]) => key !== "content" && key !== "details")
		.map(([key, entry]) => [key, scrubDisplayValue(entry, apiKey)] as const);
	const scrubbed: CursorPiToolDisplay["result"] = {
		...Object.fromEntries(extraEntries),
		content: result.content.map((item) => scrubContentItem(item, apiKey)),
	};
	if ("details" in result) {
		scrubbed.details = scrubDisplayValue(result.details, apiKey);
	}
	return scrubbed;
}

export function scrubPiToolDisplay(display: CursorPiToolDisplay, apiKey?: string): CursorPiToolDisplay {
	return {
		...display,
		args: scrubDisplayRecord(display.args, apiKey),
		result: scrubDisplayResult(display.result, apiKey),
	};
}
