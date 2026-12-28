import type {
	CursorDebugProviderEventsArgs,
	CursorDebugProviderEventsRunSummary,
} from "../scripts/debug-provider-events.d.mts";
import type { CursorDebugSdkEventsArgs } from "../scripts/debug-sdk-events.d.mts";
import { CURSOR_SDK_STARTUP_NOISE_PATTERNS } from "../scripts/lib/cursor-sdk-output-filter.mjs";

// @ts-expect-error: startup noise patterns are string literals, not regular expressions
const _invalidStartupNoisePatternType: readonly RegExp[] = CURSOR_SDK_STARTUP_NOISE_PATTERNS;

const _invalidProviderArgs = {
	cwd: "/tmp/work",
	model: "cursor/composer-2.5",
	// @ts-expect-error: parsed probe args always include help
} satisfies CursorDebugProviderEventsArgs;

const _invalidSdkArgs = {
	cwd: "/tmp/work",
	model: "composer-2.5",
	includeConversation: false,
	// @ts-expect-error: parsed probe args always include help
} satisfies CursorDebugSdkEventsArgs;

const _invalidProviderSettingSources = {
	cwd: "/tmp/work",
	model: "cursor/composer-2.5",
	help: false,
	// @ts-expect-error: settingSources is parsed as string[] | undefined
	settingSources: "all",
} satisfies CursorDebugProviderEventsArgs;

const _invalidRunSummary = {
	artifactDir: "/tmp/out",
	artifacts: { summary: "/tmp/out/summary.json" },
	counts: { errors: 0 },
	elapsedMs: 100,
	model: "cursor/composer-2.5",
	cwd: "/repo",
	sessionDir: "/tmp/out/session",
	extensionVersion: "0.1.20",
	sdkVersion: "1.0.0",
	// @ts-expect-error: run summary is projected, not the raw capture summary
	piSessionSnapshot: { copied: false },
} satisfies CursorDebugProviderEventsRunSummary;

export {
	_invalidStartupNoisePatternType,
	_invalidProviderArgs,
	_invalidSdkArgs,
	_invalidProviderSettingSources,
	_invalidRunSummary,
};
