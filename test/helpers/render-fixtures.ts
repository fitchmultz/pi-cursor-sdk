import { Theme } from "@earendil-works/pi-coding-agent";
import type { RegisteredTool } from "./pi-harness-types.js";

type ToolRenderCall = NonNullable<RegisteredTool["renderCall"]>;
type ToolRenderResult = NonNullable<RegisteredTool["renderResult"]>;

export type HarnessRenderTheme = Parameters<ToolRenderCall>[1];
export type HarnessRenderContext = Parameters<ToolRenderCall>[2];
type HarnessRenderContextWithObjectArgs = Omit<HarnessRenderContext, "args"> & {
	args: object;
	durationMs: number | undefined;
	outputPad: number;
};
export type HarnessRenderResultOptions = Parameters<ToolRenderResult>[1];

const EMPTY_FG_COLORS: ConstructorParameters<typeof Theme>[0] = {
	accent: "",
	border: "",
	borderAccent: "",
	borderMuted: "",
	success: "",
	error: "",
	warning: "",
	muted: "",
	dim: "",
	text: "",
	thinkingText: "",
	userMessageText: "",
	customMessageText: "",
	customMessageLabel: "",
	toolTitle: "",
	toolOutput: "",
	mdHeading: "",
	mdLink: "",
	mdLinkUrl: "",
	mdCode: "",
	mdCodeBlock: "",
	mdCodeBlockBorder: "",
	mdQuote: "",
	mdQuoteBorder: "",
	mdHr: "",
	mdListBullet: "",
	toolDiffAdded: "",
	toolDiffRemoved: "",
	toolDiffContext: "",
	syntaxComment: "",
	syntaxKeyword: "",
	syntaxFunction: "",
	syntaxVariable: "",
	syntaxString: "",
	syntaxNumber: "",
	syntaxType: "",
	syntaxOperator: "",
	syntaxPunctuation: "",
	thinkingOff: "",
	thinkingMinimal: "",
	thinkingLow: "",
	thinkingMedium: "",
	thinkingHigh: "",
	thinkingXhigh: "",
	bashMode: "",
};

const EMPTY_BG_COLORS: ConstructorParameters<typeof Theme>[1] = {
	selectedBg: "",
	userMessageBg: "",
	customMessageBg: "",
	toolPendingBg: "",
	toolSuccessBg: "",
	toolErrorBg: "",
};

export function createRenderTheme(overrides: Partial<HarnessRenderTheme> = {}): HarnessRenderTheme {
	const theme = new Theme(EMPTY_FG_COLORS, EMPTY_BG_COLORS, "truecolor");
	theme.fg = (_style, text) => text;
	theme.bold = (text) => text;
	Object.assign(theme, overrides);
	return theme;
}

export function createRenderOptions(overrides: Partial<HarnessRenderResultOptions> = {}): HarnessRenderResultOptions {
	return {
		expanded: false,
		isPartial: false,
		...overrides,
	};
}

export function createRenderContext(
	overrides: Partial<HarnessRenderContextWithObjectArgs> = {},
): HarnessRenderContextWithObjectArgs {
	return {
		args: {},
		toolCallId: "test-tool-call",
		invalidate: () => {},
		lastComponent: undefined,
		state: undefined,
		cwd: process.cwd(),
		executionStarted: true,
		argsComplete: true,
		isPartial: false,
		expanded: false,
		showImages: false,
		isError: false,
		durationMs: undefined,
		outputPad: 1,
		keyText: (keybinding) => keybinding,
		keyHint: (_keybinding, description) => description,
		...overrides,
	};
}
