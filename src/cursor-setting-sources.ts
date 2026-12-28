import type { SettingSource } from "@cursor/sdk";
import { CURSOR_SETTING_SOURCES_ENV, resolveCursorSettingSources } from "../shared/cursor-setting-sources.mjs";

export {
	CURSOR_SETTING_SOURCES_ENV,
	DEFAULT_CURSOR_SETTING_SOURCES,
	resolveCursorSettingSources,
} from "../shared/cursor-setting-sources.mjs";

export function getEffectiveCursorSettingSources(
	raw: string | undefined = process.env[CURSOR_SETTING_SOURCES_ENV],
): SettingSource[] | undefined {
	return resolveCursorSettingSources(raw);
}

export function cursorSettingSourcesIncludes(
	settingSources: SettingSource[] | undefined,
	source: Extract<SettingSource, "user" | "project">,
): boolean {
	if (settingSources === undefined || settingSources.length === 0) {
		return false;
	}
	return settingSources.includes("all") || settingSources.includes(source);
}
