/**
 * @typedef {import("@cursor/sdk").ModelListItem} ModelListItem
 * @typedef {import("./cursor-model-selection-identities.d.mts").CursorModelSelectionIdentity} CursorModelSelectionIdentity
 */

/**
 * @param {ModelListItem} model
 * @param {string} id
 */
function getParameter(model, id) {
	return (model.parameters ?? []).find((parameter) => parameter.id === id);
}

export const CURSOR_ROUTER_MODEL_ID = "auto-smart";

/**
 * @param {string} id
 * @returns {boolean}
 */
export function isCursorRouterVariantId(id) {
	return id.startsWith(`${CURSOR_ROUTER_MODEL_ID}@`);
}

/**
 * @param {ModelListItem} model
 * @param {string} id
 * @returns {string | undefined}
 */
function getDefaultParam(model, id) {
	const variant = (model.variants ?? []).find((candidate) => candidate.isDefault === true) ?? model.variants?.[0];
	return Array.isArray(variant?.params)
		? variant.params.find((param) => param.id === id)?.value.toLowerCase()
		: undefined;
}

/**
 * @param {readonly ModelListItem[]} models
 * @returns {Set<string>}
 */
function getAmbiguousAliases(models) {
	/** @type {Map<string, Set<string>>} */
	const ownersByAlias = new Map();
	for (const model of models) {
		for (const rawAlias of model.aliases ?? []) {
			const alias = rawAlias.trim();
			if (alias.length === 0 || alias === model.id) {
				continue;
			}
			const owners = ownersByAlias.get(alias) ?? new Set();
			owners.add(model.id);
			ownersByAlias.set(alias, owners);
		}
	}
	return new Set([...ownersByAlias].filter(([, owners]) => owners.size > 1).map(([alias]) => alias));
}

/**
 * @param {ModelListItem} model
 * @param {ReadonlySet<string>} reservedIds
 * @param {ReadonlySet<string>} ambiguousAliases
 * @returns {Generator<{ selectionModelId: string; optimizeFor?: string }>}
 */
function* getSelections(model, reservedIds, ambiguousAliases) {
	const ids = [model.id];
	for (const rawAlias of model.aliases ?? []) {
		const alias = rawAlias.trim();
		if (
			alias.length === 0 ||
			alias === model.id ||
			ids.includes(alias) ||
			reservedIds.has(alias) ||
			ambiguousAliases.has(alias)
		) {
			continue;
		}
		ids.push(alias);
	}
	const modes = model.id === CURSOR_ROUTER_MODEL_ID ? (getParameter(model, "optimize_for")?.values ?? []) : [];
	for (const selectionModelId of ids) {
		// The qualified Router namespace belongs to Pi, never a raw SDK id or alias.
		if (isCursorRouterVariantId(selectionModelId)) {
			continue;
		}
		yield { selectionModelId };
		for (const { value } of modes) {
			yield { selectionModelId, optimizeFor: value };
		}
	}
}

/**
 * @param {string} modelId
 * @param {string | null | undefined} optimizeFor
 * @param {string | undefined} context
 * @param {boolean} [fastOverride]
 * @returns {string}
 */
function encodePiModelId(modelId, optimizeFor, context, fastOverride) {
	const routed =
		optimizeFor !== undefined && optimizeFor !== null && optimizeFor.length > 0 ? `${modelId}@${optimizeFor}` : modelId;
	const contextQualified = typeof context === "string" && context.length > 0 ? `${routed}@${context}` : routed;
	if (fastOverride === true) {
		return `${contextQualified}:fast`;
	}
	if (fastOverride === false) {
		return `${contextQualified}:slow`;
	}
	return contextQualified;
}

/**
 * @param {{
 *   identities: CursorModelSelectionIdentity[];
 *   usedPiModelIds: Set<string>;
 *   model: ModelListItem;
 *   selectionModelId: string;
 *   optimizeFor: string | null | undefined;
 *   context: string | undefined;
 *   fastOverrides: readonly (boolean | undefined)[];
 *   defaultFast: string | undefined;
 * }} input
 */
function appendContextIdentities({
	identities,
	usedPiModelIds,
	model,
	selectionModelId,
	optimizeFor,
	context,
	fastOverrides,
	defaultFast,
}) {
	for (const fastOverride of fastOverrides) {
		const piModelId = encodePiModelId(selectionModelId, optimizeFor, context, fastOverride);
		if (usedPiModelIds.has(piModelId)) {
			continue;
		}
		usedPiModelIds.add(piModelId);
		const defaultEquivalent =
			(fastOverride === true && defaultFast === "true") || (fastOverride === false && defaultFast === "false");
		identities.push({
			model,
			selectionModelId,
			...(optimizeFor !== undefined && optimizeFor !== null && optimizeFor.length > 0 ? { optimizeFor } : {}),
			...(typeof context === "string" && context.length > 0 ? { context } : {}),
			...(fastOverride !== undefined ? { fastOverride } : {}),
			piModelId,
			contextWindowKey: defaultEquivalent ? encodePiModelId(selectionModelId, optimizeFor, context) : piModelId,
			baseContextWindowKey: encodePiModelId(
				model.id,
				optimizeFor,
				context,
				defaultEquivalent ? undefined : fastOverride,
			),
		});
	}
}

/**
 * @param {readonly ModelListItem[]} models
 * @returns {CursorModelSelectionIdentity[]}
 */
export function getCursorModelSelectionIdentities(models) {
	const sortedModels = [...models].sort((a, b) => a.id.localeCompare(b.id));
	const reservedIds = new Set(models.map((model) => model.id));
	const ambiguousAliases = getAmbiguousAliases(models);
	/** @type {Set<string>} */
	const usedPiModelIds = new Set();
	/** @type {CursorModelSelectionIdentity[]} */
	const identities = [];

	for (const model of sortedModels) {
		const contextParam = getParameter(model, "context");
		const contextValues = Array.isArray(contextParam?.values) ? contextParam.values.map(({ value }) => value) : [];
		const contexts = contextValues.length > 0 ? contextValues : [undefined];
		const hasFast = getParameter(model, "fast") !== undefined;
		const fastOverrides = hasFast ? [undefined, true, false] : [undefined];
		const defaultFast = getDefaultParam(model, "fast");

		for (const { selectionModelId, optimizeFor } of getSelections(model, reservedIds, ambiguousAliases)) {
			for (const context of contexts) {
				appendContextIdentities({
					identities,
					usedPiModelIds,
					model,
					selectionModelId,
					optimizeFor,
					context,
					fastOverrides,
					defaultFast,
				});
			}
		}
	}

	return identities;
}

/**
 * @param {readonly ModelListItem[]} models
 * @param {ReadonlyMap<string, number>} entries
 * @param {string} [source]
 * @returns {Map<string, number>}
 */
export function normalizeCursorContextWindowEntries(models, entries, source = "context windows") {
	const canonicalBySelectableId = new Map(
		getCursorModelSelectionIdentities(models).map(({ piModelId, contextWindowKey }) => [piModelId, contextWindowKey]),
	);
	/** @type {Map<string, number>} */
	const normalized = new Map();
	for (const [modelId, contextWindow] of entries) {
		const canonicalId = modelId === "default" ? modelId : canonicalBySelectableId.get(modelId);
		if (canonicalId === undefined || canonicalId.length === 0) {
			continue;
		}
		const existing = normalized.get(canonicalId);
		if (existing !== undefined && existing !== contextWindow) {
			throw new Error(
				`${source} assigns conflicting windows to equivalent selection ${canonicalId}: ${existing} and ${contextWindow}`,
			);
		}
		normalized.set(canonicalId, contextWindow);
	}
	return normalized;
}
