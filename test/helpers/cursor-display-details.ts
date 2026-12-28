import type { CursorPiToolDisplay } from "../../src/cursor-transcript-utils.js";

export function getCursorDisplayDetailSummary(display: CursorPiToolDisplay): string | undefined {
	const details = display.result.details;
	if (details === null || details === undefined || typeof details !== "object" || !("summary" in details)) {
		return undefined;
	}
	return typeof details.summary === "string" ? details.summary : undefined;
}
