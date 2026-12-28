import type { ModelListItem, ModelParameterDefinition, ModelParameterValue, ModelSelection } from "@cursor/sdk";
import type { ProviderModelConfig as PiProviderModelConfig } from "@earendil-works/pi-coding-agent";
import type { ModelThinkingLevel, ThinkingLevelMap } from "@earendil-works/pi-ai";
import {
	CURSOR_ROUTER_MODEL_ID,
	getCursorModelSelectionIdentities,
	isCursorRouterVariantId,
	type CursorModelSelectionIdentity,
} from "../shared/cursor-model-selection-identities.mjs";
import { BUNDLED_CONTEXT_WINDOWS } from "./bundled-context-windows.js";
import { loadContextWindowCache } from "./context-window-cache.js";
import { loadCursorSdk } from "./cursor-sdk-runtime.js";
import { cursorTeamOptions } from "./cursor-config.js";
import { normalizeCursorApiKey } from "./cursor-api-key.js";
import { sanitizeCursorProviderError } from "./cursor-provider-errors.js";
import {
	fingerprintApiKey,
	loadAnyCachedModelCatalog,
	loadFreshCachedModels,
	saveModelListCache,
} from "./model-list-cache.js";

type ProviderModelConfig = Extract<PiProviderModelConfig, { reasoning: boolean }>;

const FALLBACK_CONTEXT_WINDOW = 128000;
const FALLBACK_MAX_TOKENS = 16384;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const TEXT_AND_IMAGE_INPUT: ProviderModelConfig["input"] = ["text", "image"];
const AUTH_SETUP_HINT =
	"/login (Use an API key -> Cursor) or CURSOR_API_KEY; startup discovery does not parse Pi CLI arguments, and Cursor Agent CLI/Desktop login is not reused";
const CATALOG_REFRESH_HINT =
	"After adding auth to an already-started pi session, run /cursor-refresh-models to refresh the full live Cursor model catalog without restarting pi.";

export type CursorModelFallbackReason =
	| "missing-api-key"
	| "cache-only"
	| "discovery-failed"
	| "empty-model-list"
	| "cached-after-error";

export interface CursorModelFallbackIssue {
	reason: CursorModelFallbackReason;
	message: string;
	errorMessage?: string;
}

/**
 * Where an applied catalog came from: `live` is a Cursor response fetched for that publication,
 * `cache` a previously fetched catalog, and `bundled` the generated fallback.
 */
export type CursorModelCatalogProvenance = { teamId?: number } & (
	| { source: "live"; keyFingerprint: string; issue?: undefined }
	| { source: "cache"; keyFingerprint: string; issue?: CursorModelFallbackIssue | undefined }
	| { source: "bundled"; keyFingerprint?: never; issue: CursorModelFallbackIssue }
);

export interface DiscoverModelsOptions {
	/** Receives the provenance and selection metadata of each catalog this call applies. */
	onCatalog?: (provenance: CursorModelCatalogProvenance, metadata?: readonly CursorModelMetadata[]) => void;
	apiKey?: string | undefined;
	teamId?: number;
	teamError?: string;
	allowNetwork?: boolean;
	signal?: AbortSignal;
	/** Native publication owns models, metadata, cache and provenance changes together. */
	publish?: (
		models: ProviderModelConfig[],
		provenance: CursorModelCatalogProvenance,
		update: () => void,
		metadata?: readonly CursorModelMetadata[],
	) => Promise<boolean>;
	// Bypass cache reads only when network is allowed; cache-only phases
	// still prefer the matching catalog, even when forced.
	forceRefresh?: boolean | undefined;
}

export interface CursorModelMetadata {
	piModelId: string;
	baseModelId: string;
	selectionModelId: string;
	displayName: string;
	defaultParams: ModelParameterValue[];
	catalogDefaultContext?: string | undefined;
	context?: string | undefined;
	contextWindow: number;
	supportsFast: boolean;
	defaultFast: boolean;
	fastOverride?: boolean | undefined;
	supportsReasoning: boolean;
	thinkingLevelMap?: ThinkingLevelMap | undefined;
	parameterIds: {
		context: boolean;
		reasoning: boolean;
		effort: boolean;
		thinking: boolean;
		reasoning_effort: boolean;
		fast: boolean;
	};
}

const metadataByPiModelId = new Map<string, CursorModelMetadata>();
let metadataCatalog: CursorModelCatalogProvenance | undefined;

function cloneParams(params: ModelParameterValue[]): ModelParameterValue[] {
	return params.map((param) => ({ ...param }));
}

function getParameter(item: ModelListItem, id: string): ModelParameterDefinition | undefined {
	return item.parameters?.find((parameter) => parameter.id === id);
}

function hasBooleanValues(parameter: ModelParameterDefinition | undefined): boolean {
	const values = new Set((parameter?.values ?? []).map((value) => value.value.toLowerCase()));
	return values.has("false") && values.has("true");
}

function getParameterValue(parameter: ModelParameterDefinition | undefined, lowerValue: string): string | null {
	const value = parameter?.values.find((candidate) => candidate.value.toLowerCase() === lowerValue);
	return value?.value ?? null;
}

function getPreferredParameterValue(
	parameter: ModelParameterDefinition | undefined,
	lowerValues: string[],
): string | null {
	for (const value of lowerValues) {
		const candidate = getParameterValue(parameter, value);
		if (candidate !== null) {
			return candidate;
		}
	}
	return null;
}

function mapComparableLevel(
	parameter: ModelParameterDefinition | undefined,
	level: Exclude<ModelThinkingLevel, "off">,
): string | null {
	if (level === "xhigh") {
		return getPreferredParameterValue(parameter, ["xhigh", "extra-high"]);
	}
	return getParameterValue(parameter, level);
}

function getThinkingLevelMap(item: ModelListItem): ThinkingLevelMap | undefined {
	const reasoningParameter = getParameter(item, "reasoning");
	const effortParameter = getParameter(item, "effort") ?? getParameter(item, "reasoning_effort");
	const thinkingParameter = getParameter(item, "thinking");
	const valueParameter = effortParameter ?? reasoningParameter ?? thinkingParameter;
	if (!valueParameter) {
		return undefined;
	}

	if (valueParameter.id === "thinking" && hasBooleanValues(valueParameter)) {
		return {
			off: getParameterValue(valueParameter, "false"),
			minimal: null,
			low: null,
			medium: null,
			high: getParameterValue(valueParameter, "true"),
			xhigh: null,
			max: null,
		};
	}

	return {
		off:
			getParameterValue(reasoningParameter, "none") ??
			getParameterValue(reasoningParameter, "off") ??
			getParameterValue(thinkingParameter, "false"),
		minimal: mapComparableLevel(valueParameter, "minimal"),
		low: mapComparableLevel(valueParameter, "low"),
		medium: mapComparableLevel(valueParameter, "medium"),
		high: mapComparableLevel(valueParameter, "high"),
		xhigh: mapComparableLevel(valueParameter, "xhigh"),
		max: mapComparableLevel(valueParameter, "max"),
	};
}

function parseContextWindow(value: string): number | undefined {
	const match = /^(\d+(?:\.\d+)?)([km])$/i.exec(value.trim());
	if (!match) {
		return undefined;
	}
	const amount = Number(match[1]);
	const unit = match[2]?.toLowerCase();
	if (!Number.isFinite(amount)) {
		return undefined;
	}
	return Math.round(amount * (unit === "m" ? 1000000 : 1000));
}

function getDefaultParams(item: ModelListItem): ModelParameterValue[] {
	const variants = item.variants ?? [];
	if (variants.length === 0) {
		return [];
	}
	const defaultVariant = variants.find((variant) => variant.isDefault === true) ?? variants[0];
	return cloneParams(defaultVariant?.params ?? []);
}

function getParamValue(params: ModelParameterValue[], id: string): string | undefined {
	return params.find((param) => param.id === id)?.value;
}

function getDisplayName(item: ModelListItem, optimizeFor?: string): string {
	const displayName = typeof item.displayName === "string" && item.displayName.length > 0 ? item.displayName : item.id;
	if (optimizeFor === undefined || optimizeFor.length === 0) {
		return displayName;
	}
	const variant = item.variants?.find(({ params }) => getParamValue(params, "optimize_for") === optimizeFor);
	const mode = getParameter(item, "optimize_for")?.values.find(({ value }) => value === optimizeFor);
	const modeLabel =
		typeof mode?.displayName === "string" && mode.displayName.length > 0 ? mode.displayName : optimizeFor;
	return typeof variant?.displayName === "string" && variant.displayName.length > 0
		? variant.displayName
		: `${displayName} ${modeLabel}`;
}

function getModelName({ displayName, context, fastOverride }: CursorModelMetadata, alias?: string): string {
	const qualifiers: string[] = [];
	if (alias !== undefined && alias.length > 0) {
		qualifiers.push(alias);
	}
	if (fastOverride === true) {
		qualifiers.push("fast");
	}
	if (fastOverride === false) {
		qualifiers.push("slow");
	}
	const baseName = qualifiers.length > 0 ? `${displayName} (${qualifiers.join(", ")})` : displayName;
	return context !== undefined && context.length > 0 ? `${baseName} @ ${context}` : baseName;
}

function getContextWindow(
	contextWindowCache: Map<string, number>,
	selectionKeys: readonly string[],
	context?: string,
	baseModelId?: string,
): number {
	for (const key of new Set(selectionKeys)) {
		const contextWindow = contextWindowCache.get(key);
		if (contextWindow !== undefined) {
			return contextWindow;
		}
	}
	return (
		(context !== undefined && context.length > 0 ? parseContextWindow(context) : undefined) ??
		(baseModelId !== undefined && baseModelId.length > 0 ? contextWindowCache.get(baseModelId) : undefined) ??
		contextWindowCache.get("default") ??
		FALLBACK_CONTEXT_WINDOW
	);
}

function toMetadata(
	{
		model: item,
		piModelId,
		selectionModelId,
		optimizeFor,
		context,
		fastOverride,
		contextWindowKey,
		baseContextWindowKey,
	}: CursorModelSelectionIdentity,
	contextWindowCache: Map<string, number>,
): CursorModelMetadata {
	const defaultParams = getDefaultParams(item);
	const catalogDefaultContext = getParamValue(defaultParams, "context");
	if (optimizeFor !== undefined && optimizeFor.length > 0) {
		setParam(defaultParams, "optimize_for", optimizeFor);
	}
	if (context !== undefined && context.length > 0) {
		setParam(defaultParams, "context", context);
	}
	if (fastOverride !== undefined) {
		setParam(defaultParams, "fast", String(fastOverride));
	}
	const thinkingLevelMap = getThinkingLevelMap(item);
	const fastValue = getParamValue(defaultParams, "fast")?.toLowerCase();
	return {
		piModelId,
		baseModelId: item.id,
		selectionModelId,
		displayName: getDisplayName(item, optimizeFor),
		defaultParams,
		catalogDefaultContext,
		...(context !== undefined && context.length > 0 ? { context } : {}),
		contextWindow: getContextWindow(
			contextWindowCache,
			[piModelId, contextWindowKey, baseContextWindowKey],
			context,
			item.id,
		),
		supportsFast: getParameter(item, "fast") !== undefined,
		defaultFast: fastValue === "true",
		...(fastOverride !== undefined ? { fastOverride } : {}),
		supportsReasoning: thinkingLevelMap !== undefined,
		...(thinkingLevelMap ? { thinkingLevelMap } : {}),
		parameterIds: {
			context: getParameter(item, "context") !== undefined,
			reasoning: getParameter(item, "reasoning") !== undefined,
			effort: getParameter(item, "effort") !== undefined,
			thinking: getParameter(item, "thinking") !== undefined,
			reasoning_effort: getParameter(item, "reasoning_effort") !== undefined,
			fast: getParameter(item, "fast") !== undefined,
		},
	};
}

function toModelConfig(
	metadata: Pick<CursorModelMetadata, "piModelId" | "supportsReasoning" | "thinkingLevelMap" | "contextWindow">,
	name: string,
): ProviderModelConfig {
	return {
		id: metadata.piModelId,
		name,
		reasoning: metadata.supportsReasoning,
		...(metadata.thinkingLevelMap ? { thinkingLevelMap: metadata.thinkingLevelMap } : {}),
		input: [...TEXT_AND_IMAGE_INPUT],
		cost: { ...ZERO_COST },
		contextWindow: metadata.contextWindow,
		maxTokens: FALLBACK_MAX_TOKENS,
	};
}

function registerModelItems(items: ModelListItem[], metadataMap = metadataByPiModelId): ProviderModelConfig[] {
	metadataMap.clear();
	const contextWindowCache = loadContextWindowCache();
	return getCursorModelSelectionIdentities(items).map((identity) => {
		const metadata = toMetadata(identity, contextWindowCache);
		metadataMap.set(metadata.piModelId, metadata);
		const alias = metadata.selectionModelId === metadata.baseModelId ? undefined : metadata.selectionModelId;
		const model = toModelConfig(metadata, getModelName(metadata, alias));
		// Pi sorts lower ranks first; canonical rows default to rank 0.
		if (alias === undefined) {
			return model;
		}
		model.rank = 1;
		return model;
	});
}

export function getCursorModelMetadata(modelId: string): CursorModelMetadata | undefined {
	return metadataByPiModelId.get(modelId);
}

// Snapshot-tested against the generated catalog so warm startup need not load it.
const BUNDLED_ROUTER_MODES = { cost: "Auto Cost", balanced: "Auto Balance", intelligence: "Auto Intelligence" };

/** For exact lookup only. Never install bundled parameters over the serving catalog. */
export function getBundledCursorRouterModels(): ProviderModelConfig[] {
	return Object.entries(BUNDLED_ROUTER_MODES).map(([value, name]) =>
		toModelConfig(
			{
				piModelId: `${CURSOR_ROUTER_MODEL_ID}@${value}`,
				supportsReasoning: false,
				contextWindow: BUNDLED_CONTEXT_WINDOWS[CURSOR_ROUTER_MODEL_ID],
			},
			name,
		),
	);
}

/** Plain snapshot so another extension copy can install the serving catalog's capabilities. */
export function snapshotCursorModelMetadata(): CursorModelMetadata[] {
	return [...metadataByPiModelId.values()].map((entry) => structuredClone(entry));
}

export function invalidateCursorModelMetadataForCredential(keyFingerprint: string, teamId?: number): void {
	if (!metadataCatalog || metadataCatalog.source === "bundled") {
		return;
	}
	if (metadataCatalog.teamId === teamId && metadataCatalog.keyFingerprint === keyFingerprint) {
		return;
	}
	metadataCatalog = undefined;
	metadataByPiModelId.clear();
}

export function replaceCursorModelMetadata(
	entries: readonly CursorModelMetadata[],
	provenance: CursorModelCatalogProvenance,
): void {
	metadataCatalog = provenance;
	metadataByPiModelId.clear();
	for (const entry of entries) {
		metadataByPiModelId.set(entry.piModelId, structuredClone(entry));
	}
}

function setParam(params: ModelParameterValue[], id: string, value: string): void {
	const existing = params.find((param) => param.id === id);
	if (existing) {
		existing.value = value;
	} else {
		params.push({ id, value });
	}
}

function deleteParam(params: ModelParameterValue[], id: string): void {
	const index = params.findIndex((param) => param.id === id);
	if (index >= 0) {
		params.splice(index, 1);
	}
}

function applyThinkingLevel(
	metadata: CursorModelMetadata,
	params: ModelParameterValue[],
	level: ModelThinkingLevel,
): void {
	const mapped = metadata.thinkingLevelMap?.[level];
	if (mapped === undefined || mapped === null) {
		return;
	}
	let effortId: "effort" | "reasoning_effort" | undefined;
	if (metadata.parameterIds.effort) {
		effortId = "effort";
	} else if (metadata.parameterIds.reasoning_effort) {
		effortId = "reasoning_effort";
	}

	if (level === "off") {
		if (metadata.parameterIds.thinking && mapped === "false") {
			setParam(params, "thinking", mapped);
			if (effortId !== undefined) {
				deleteParam(params, effortId);
			}
			return;
		}
		if (metadata.parameterIds.reasoning) {
			setParam(params, "reasoning", mapped);
		}
		return;
	}

	if (effortId !== undefined) {
		if (metadata.parameterIds.thinking) {
			setParam(params, "thinking", "true");
		}
		setParam(params, effortId, mapped);
		return;
	}

	if (metadata.parameterIds.reasoning) {
		setParam(params, "reasoning", mapped);
		return;
	}

	if (metadata.parameterIds.thinking) {
		setParam(params, "thinking", mapped);
	}
}

export function unavailableCursorRouterMode(modelId: string): Error {
	return new Error(
		`Cursor Router mode cursor/${modelId} is unavailable in the current catalog. Run /cursor-refresh-models or choose an available model with /model.`,
	);
}

export function buildCursorModelSelection(
	modelId: string,
	thinkingLevel: ModelThinkingLevel,
	fastEnabled?: boolean,
): ModelSelection {
	const metadata = getCursorModelMetadata(modelId);
	if (!metadata && isCursorRouterVariantId(modelId)) {
		throw unavailableCursorRouterMode(modelId);
	}
	if (!metadata) {
		return { id: modelId };
	}

	const params = cloneParams(metadata.defaultParams);
	applyThinkingLevel(metadata, params, thinkingLevel);

	if (metadata.supportsFast && fastEnabled !== undefined) {
		setParam(params, "fast", fastEnabled ? "true" : "false");
	}

	// Grok 4.7 rejects its explicit catalog-default context. Keep the selected
	// variant's metadata intact and leave effort, fast and other contexts explicit.
	if (
		metadata.baseModelId === "grok-4.7" &&
		metadata.catalogDefaultContext !== undefined &&
		getParamValue(params, "context") === metadata.catalogDefaultContext
	) {
		deleteParam(params, "context");
	}

	return params.length > 0 ? { id: metadata.selectionModelId, params } : { id: metadata.selectionModelId };
}

async function useFallbackModels(
	options: DiscoverModelsOptions,
	issue: CursorModelFallbackIssue,
): Promise<ProviderModelConfig[]> {
	const { FALLBACK_MODEL_ITEMS } = await import("./cursor-fallback-models.generated.js");
	return publishModelItems(FALLBACK_MODEL_ITEMS, options, { source: "bundled", issue });
}

async function publishModelItems(
	items: ModelListItem[],
	options: DiscoverModelsOptions,
	provenance: CursorModelCatalogProvenance,
): Promise<ProviderModelConfig[]> {
	options.signal?.throwIfAborted();
	const metadata = new Map<string, CursorModelMetadata>();
	const models = registerModelItems(items, metadata);
	const snapshot = [...metadata.values()];
	const catalog = { ...provenance, ...cursorTeamOptions(options.teamId) };
	const update = () => {
		metadataCatalog = catalog;
		metadataByPiModelId.clear();
		for (const [id, value] of metadata) {
			metadataByPiModelId.set(id, value);
		}
		if (catalog.source === "live") {
			saveModelListCache(catalog.keyFingerprint, items);
		}
		options.onCatalog?.(catalog, snapshot);
	};
	if (options.publish) {
		await options.publish(models, catalog, update, snapshot);
	} else {
		update();
	}
	return models;
}

async function discoverCachedFallbackModels(
	options: DiscoverModelsOptions,
	keyFingerprint: string,
): Promise<ProviderModelConfig[] | undefined> {
	if (options.forceRefresh === true && options.allowNetwork !== false) {
		return undefined;
	}
	const cachedModels =
		options.allowNetwork === false
			? loadAnyCachedModelCatalog(keyFingerprint)?.models
			: loadFreshCachedModels(keyFingerprint);
	if (cachedModels !== undefined && cachedModels.length > 0) {
		return publishModelItems(cachedModels, options, { source: "cache", keyFingerprint });
	}
	return undefined;
}

async function fetchAndPublishLiveModels(
	options: DiscoverModelsOptions,
	apiKey: string,
	keyFingerprint: string,
): Promise<ProviderModelConfig[]> {
	try {
		const { Cursor } = await loadCursorSdk();
		options.signal?.throwIfAborted();
		// SDK 1.0.37 CursorRequestOptions has no caller signal. A late response
		// still cannot publish outside the native generation that requested it.
		const models = await Cursor.models.list({ apiKey, ...cursorTeamOptions(options.teamId) });
		options.signal?.throwIfAborted();
		if (models.length > 0) {
			return await publishModelItems(models, options, { source: "live", keyFingerprint });
		}
		return await useFallbackModels(options, {
			reason: "empty-model-list",
			message: `Cursor model discovery returned no models. Using fallback Cursor models; verify ${AUTH_SETUP_HINT}. ${CATALOG_REFRESH_HINT}`,
		});
	} catch (error) {
		options.signal?.throwIfAborted();
		const errorMessage = sanitizeCursorProviderError(error, apiKey);
		// Prefer a previously cached catalog over the generic bundled fallback when
		// a live refresh fails (e.g. transient network/auth errors), but keep the
		// provenance visible so refresh commands do not claim a live refresh worked.
		const cachedCatalog = loadAnyCachedModelCatalog(keyFingerprint);
		if (cachedCatalog && cachedCatalog.models.length > 0) {
			return publishModelItems(cachedCatalog.models, options, {
				source: "cache",
				keyFingerprint,
				issue: {
					reason: "cached-after-error",
					message: `Cursor model discovery failed; using cached Cursor model catalog from ${new Date(cachedCatalog.fetchedAt).toISOString()}. ${errorMessage}`,
					errorMessage,
				},
			});
		}
		return useFallbackModels(options, {
			reason: "discovery-failed",
			message: `Cursor model discovery failed: ${errorMessage} Using fallback Cursor models; run /cursor-refresh-models to retry discovery.`,
			errorMessage,
		});
	}
}

export async function discoverModels(options: DiscoverModelsOptions = {}): Promise<ProviderModelConfig[]> {
	options.signal?.throwIfAborted();
	if (options.teamError !== undefined && options.teamError.length > 0) {
		return useFallbackModels(options, { reason: "discovery-failed", message: options.teamError });
	}
	const apiKey = normalizeCursorApiKey(options.apiKey);
	if (apiKey === undefined || apiKey.length === 0) {
		return useFallbackModels(options, {
			reason: "missing-api-key",
			message: `Cursor model discovery needs an API key from ${AUTH_SETUP_HINT}. Using fallback Cursor models so /login and model selection still work; fallback models can run once auth exists. ${CATALOG_REFRESH_HINT}`,
		});
	}

	const keyFingerprint = fingerprintApiKey(apiKey, options.teamId);
	const cachedResult = await discoverCachedFallbackModels(options, keyFingerprint);
	if (cachedResult !== undefined) {
		return cachedResult;
	}

	if (options.allowNetwork === false) {
		return useFallbackModels(options, {
			reason: "cache-only",
			message: `Using fallback Cursor models until a live catalog is requested. ${CATALOG_REFRESH_HINT}`,
		});
	}

	return fetchAndPublishLiveModels(options, apiKey, keyFingerprint);
}

export const __testUtils = {
	registerModelItems,
};
