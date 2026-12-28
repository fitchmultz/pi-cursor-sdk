import type { CursorPiToolDisplay } from "./cursor-transcript-utils.js";
import { asRecord, firstNonEmptyString, getString } from "./cursor-record-utils.js";
import { truncateCursorDisplayLine } from "./cursor-display-text.js";

function getCursorReplayResultText(display: CursorPiToolDisplay): string | undefined {
	for (const content of display.result.content) {
		const text = truncateCursorDisplayLine(content.text);
		if (text !== "") {
			return text;
		}
	}
	return undefined;
}

/** Unified inactive native-replay fallback: `title: summary` in thinking trace. */
export function formatInactiveCursorReplayTrace(display: CursorPiToolDisplay): string {
	const details = asRecord(display.result.details);
	const args = asRecord(display.args);
	const title =
		firstNonEmptyString(getString(details, "title"), getString(args, "activityTitle")) ?? `Cursor ${display.toolName}`;
	const summary =
		firstNonEmptyString(getString(details, "summary"), getString(args, "activitySummary")) ??
		getCursorReplayResultText(display) ??
		"completed";
	return `${truncateCursorDisplayLine(title)}: ${truncateCursorDisplayLine(summary)}\n`;
}
