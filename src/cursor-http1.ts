import type { CursorSdkModule } from "./cursor-sdk-runtime.js";
import type { CursorResolvedSetting } from "./cursor-config.js";
import { processState } from "../shared/cursor-process-state.mjs";
import { asRecord } from "./cursor-record-utils.js";
import { getCursorSessionSettings } from "./cursor-session-settings.js";

export const CURSOR_HTTP1_ENTRY_TYPE = "cursor-http1-state";

export interface CursorHttp1EntryData {
	enabled: boolean;
}

type CursorHttp1Sdk = {
	Cursor: Pick<CursorSdkModule["Cursor"], "configure">;
};

type Http1Configuration = { cursor?: CursorHttp1Sdk["Cursor"] | undefined };
// `cursor` is the SDK handle holding an extension-set `useHttp1ForAgent`; absent means the SDK default.
// Every module copy, including released 0.5.11+ copies, shares this record so the last live session's
// shutdown can reset it from any copy. Keep its key and shape, and mutate it in place: each copy keeps the
// object it first read. Store only the handle. Released copies do not record the HTTP/1.1 preference
// in this object, and each turn reapplies its resolved setting.
const configuration = processState<Http1Configuration>(
	"pi-cursor-sdk.http1-configuration.v1",
	() => ({}),
	(value): value is Http1Configuration =>
		typeof value === "object" &&
		value !== null &&
		(!("cursor" in value) ||
			value.cursor === undefined ||
			((typeof value.cursor === "object" || typeof value.cursor === "function") &&
				value.cursor !== null &&
				"configure" in value.cursor &&
				typeof value.cursor.configure === "function")),
);

export function isCursorHttp1EntryData(value: unknown): value is CursorHttp1EntryData {
	return typeof asRecord(value)?.["enabled"] === "boolean";
}

export function getStoredCursorHttp1Enabled(scopeKey?: string): boolean | undefined {
	return getCursorSessionSettings(scopeKey).http1;
}

export function setStoredCursorHttp1Enabled(enabled: boolean | undefined, scopeKey?: string): void {
	getCursorSessionSettings(scopeKey).http1 = enabled;
}

export function getResolvedSessionCursorHttp1Enabled(scopeKey?: string): boolean | undefined {
	return getCursorSessionSettings(scopeKey).http1GlobalOnly ? undefined : getStoredCursorHttp1Enabled(scopeKey);
}

export function setCursorHttp1GlobalPreferenceAuthoritative(authoritative: boolean, scopeKey?: string): void {
	getCursorSessionSettings(scopeKey).http1GlobalOnly = authoritative;
}

export function clearCursorSdkHttp1(): void {
	if (configuration.cursor === undefined) {
		return;
	}
	configuration.cursor.configure({ local: { useHttp1ForAgent: null } });
	configuration.cursor = undefined;
}

export function configureCursorSdkHttp1(
	sdk: CursorHttp1Sdk,
	setting: CursorResolvedSetting<boolean>,
): boolean | undefined {
	if (setting.source !== "builtin") {
		sdk.Cursor.configure({ local: { useHttp1ForAgent: setting.value } });
		configuration.cursor = sdk.Cursor;
		return setting.value;
	}
	if (configuration.cursor === sdk.Cursor) {
		clearCursorSdkHttp1();
	}
	return undefined;
}

export const __testUtils = {
	reset(): void {
		setStoredCursorHttp1Enabled(undefined);
		setCursorHttp1GlobalPreferenceAuthoritative(false);
		configuration.cursor = undefined;
	},
};
