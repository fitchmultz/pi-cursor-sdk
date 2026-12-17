import type { ModelListItem } from "@cursor/sdk";

export declare const CURSOR_ROUTER_MODEL_ID: "auto-smart";
export declare function isCursorRouterVariantId(id: string): boolean;

export interface CursorModelSelectionIdentity {
	model: ModelListItem;
	selectionModelId: string;
	optimizeFor?: string;
	context?: string;
	fastOverride?: boolean;
	piModelId: string;
	contextWindowKey: string;
	baseContextWindowKey: string;
}

export declare function getCursorModelSelectionIdentities(
	models: readonly ModelListItem[],
): CursorModelSelectionIdentity[];

export declare function normalizeCursorContextWindowEntries(
	models: readonly ModelListItem[],
	entries: ReadonlyMap<string, number>,
	source?: string,
): Map<string, number>;
