import { expectTypeOf } from "vitest";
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

expectTypeOf<CursorReplayNativeEditDetails["variant"]>().toEqualTypeOf<"nativeEdit">();
expectTypeOf<CursorReplayNativeWriteDetails["variant"]>().toEqualTypeOf<"nativeWrite">();
expectTypeOf<CursorReplayGenerateImageDetails["variant"]>().toEqualTypeOf<"generateImage">();
expectTypeOf<CursorReplayActivityDetails["variant"]>().toEqualTypeOf<"activity">();
expectTypeOf<CursorReplayGenericFallbackDetails["variant"]>().toEqualTypeOf<"genericFallback">();
expectTypeOf<"generateImage">().not.toExtend<CursorReplayActivitySourceToolName>();
expectTypeOf<"mcp">().toExtend<CursorReplayActivitySourceToolName>();
expectTypeOf<"edit">().toExtend<CursorReplayActivitySourceToolName>();
expectTypeOf<"write">().toExtend<CursorReplayActivitySourceToolName>();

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
