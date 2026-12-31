// Public catalog data must be usable without loading the SDK's agent declarations.
// The catalog test checks this shape against the installed SDK in both directions.
interface ModelListItem {
	id: string;
	displayName: string;
	description?: string;
	aliases?: string[];
	parameters?: {
		id: string;
		displayName?: string;
		values: { value: string; displayName?: string }[];
	}[];
	variants?: {
		params: { id: string; value: string }[];
		displayName: string;
		description?: string;
		isDefault?: boolean;
		isMaxMode?: boolean;
	}[];
}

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
