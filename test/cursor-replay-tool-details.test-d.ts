import {
	assembleCursorReplayActivityDetails,
	assembleCursorReplayGenerateImageDetails,
	type CursorReplayActivitySourceToolName,
	type CursorReplayNativeEditDetails,
	type CursorReplayGenerateImageDetails,
	type CursorReplayGenericFallbackDetails,
	type CursorReplayActivityDetails,
	type CursorReplayNativeWriteDetails,
} from "../src/cursor-replay-tool-details.js";

type Expect<T extends true> = T;
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- QX-001: Conditional type equality check requires separate generic callbacks.
type Equal<X, Y> = (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;
type NotExtends<A, B> = A extends B ? false : true;

export type _variantNativeEdit = Expect<Equal<CursorReplayNativeEditDetails["variant"], "nativeEdit">>;
export type _variantNativeWrite = Expect<Equal<CursorReplayNativeWriteDetails["variant"], "nativeWrite">>;
export type _variantGenerateImage = Expect<Equal<CursorReplayGenerateImageDetails["variant"], "generateImage">>;
export type _variantActivity = Expect<Equal<CursorReplayActivityDetails["variant"], "activity">>;
export type _variantGenericFallback = Expect<Equal<CursorReplayGenericFallbackDetails["variant"], "genericFallback">>;
export type _generateImageNotActivity = Expect<NotExtends<"generateImage", CursorReplayActivitySourceToolName>>;
export type _mcpIsActivity = Expect<Equal<"mcp" extends CursorReplayActivitySourceToolName ? true : false, true>>;
export type _editIsActivity = Expect<Equal<"edit" extends CursorReplayActivitySourceToolName ? true : false, true>>;
export type _writeIsActivity = Expect<Equal<"write" extends CursorReplayActivitySourceToolName ? true : false, true>>;

// Compile-time regression: generateImage must use the dedicated generateImage variant.
const _rejectGenerateImageOnActivity: CursorReplayActivityDetails = {
	variant: "activity",
	// @ts-expect-error generateImage uses the dedicated generateImage variant
	sourceToolName: "generateImage",
	title: "Cursor image generation",
};

const _rejectEditOnGenericFallback: CursorReplayGenericFallbackDetails = {
	variant: "genericFallback",
	// @ts-expect-error native edit disposition uses the dedicated nativeEdit variant
	sourceToolName: "edit",
};

const _rejectWriteOnGenericFallback: CursorReplayGenericFallbackDetails = {
	variant: "genericFallback",
	// @ts-expect-error native write disposition uses the dedicated nativeWrite variant
	sourceToolName: "write",
};

const _rejectGenerateImageOnGenericFallback: CursorReplayGenericFallbackDetails = {
	variant: "genericFallback",
	// @ts-expect-error structured generateImage names use the dedicated generateImage variant
	sourceToolName: "generateImage",
};

const _rejectImageFieldsOnActivityDetails = assembleCursorReplayActivityDetails(
	"mcp",
	"Cursor MCP",
	{
		// @ts-expect-error image fields belong to assembleCursorReplayGenerateImageDetails
		imagePath: "/tmp/image.png",
	},
	"",
	false,
	undefined,
);

const _acceptGenerateImageDetails = assembleCursorReplayGenerateImageDetails(
	{ imagePath: "/tmp/image.png", imageMimeType: "image/png" },
	"",
	false,
	undefined,
);

const _acceptEditOnActivityDetails = assembleCursorReplayActivityDetails(
	"edit",
	"Cursor edit",
	{},
	"",
	false,
	undefined,
);

export {
	_acceptEditOnActivityDetails,
	_acceptGenerateImageDetails,
	_rejectGenerateImageOnActivity,
	_rejectEditOnGenericFallback,
	_rejectWriteOnGenericFallback,
	_rejectGenerateImageOnGenericFallback,
	_rejectImageFieldsOnActivityDetails,
};
