import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Api, Context, Model, Provider, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { processState } from "../shared/cursor-process-state.mjs";
import { isCursorRouterVariantId } from "../shared/cursor-model-selection-identities.mjs";
import { cursorApiKeyAuth, normalizeCursorApiKey, resolveCursorCredentialApiKey } from "./cursor-api-key.js";
import { tryResolveCursorTeam } from "./cursor-config-file.js";
import { parseEnvBoolean } from "./cursor-env-boolean.js";
import {
	discoverModels,
	getBundledCursorRouterModels,
	replaceCursorModelMetadata,
	snapshotCursorModelMetadata,
	unavailableCursorRouterMode,
	type CursorModelCatalogProvenance,
	type CursorModelFallbackIssue,
	type CursorModelMetadata,
} from "./model-discovery.js";
import { clearModelListCache, isModelCacheDisabled } from "./model-list-cache.js";
import { captureCursorCloudLifecycleRecorder } from "./cursor-cloud-lifecycle.js";
import { captureCursorUsageRecorder } from "./cursor-usage-ledger.js";
import { getCursorNativeToolDisplayState } from "./cursor-native-tool-display-state.js";
import { getRegisteredCursorPiToolBridge } from "./cursor-pi-tool-bridge.js";
import { createCursorLazyStream } from "./cursor-provider-lazy.js";
import {
	getCursorSessionScopeSnapshot,
	isCursorExtensionDisposed,
	isOnlyLiveCursorSession,
	liveCursorSessions,
} from "./cursor-session-scope.js";
import {
	captureCursorRequestProjection,
	resolveCursorRequestProvenance,
	type CursorRequestProvenance,
} from "./cursor-request-provenance.js";
import type { CursorSdkOutputNoticeHandler } from "./cursor-sdk-output-filter.js";

/** A call that arrived without a native session receipt: neither this session's stream nor a sibling's. */
const RECEIPTLESS_OWNERSHIP_ERROR =
	"Cursor provider ownership is unavailable: this call has no native session request receipt. For a local side call, use fresh headers and a sessionId that identifies one live session. Otherwise use the owning AgentSession's stream path or an independent child AgentSession.";
type BindingExtension = Pick<ExtensionAPI, "on" | "registerProvider" | "appendEntry" | "getSessionName">;
type ProviderBindingState = "registered" | "active" | "closed";
interface SharedProviderBinding {
	get active(): boolean;
	set active(active: false);
	get closed(): boolean;
	set closed(closed: true);
}
/**
 * Registered until its session starts, active until shutdown or observed disposal, then closed.
 * Receipts and catalog subscribers share bindings with other extension graph copies, including
 * other package releases, under the v1 keys: every copy reads `active`/`closed` and closes a
 * binding it may not own by assigning `active = false`, then `closed = true`. Only that `closed`
 * assignment changes this binding's state.
 */
class ProviderBinding implements SharedProviderBinding {
	#state: ProviderBindingState = "registered";
	get state(): ProviderBindingState {
		return this.#state;
	}
	activate(): boolean {
		if (this.#state === "closed") {
			return false;
		}
		this.#state = "active";
		return true;
	}
	get active(): boolean {
		return this.#state === "active";
	}
	set active(_active: false) {
		// Closed provider bindings remain permanently inactive.
	}
	get closed(): boolean {
		return this.#state === "closed";
	}
	set closed(_closed: true) {
		this.#state = "closed";
	}
}
type CatalogListener = (catalog: CursorServedCatalog) => void;
interface RequestReceipt {
	binding: SharedProviderBinding;
	pi: BindingExtension;
	serve: ReturnType<typeof createCursorLazyStream>;
}
// Pi evaluates each extension instance with its own module graph. Hosts that share one
// ModelRuntime can dispatch through a sibling's provider, so receipts must be visible process-wide.
const requestOwners = processState(
	"pi-cursor-sdk.provider-request-receipts.v1",
	() => new WeakMap<object, RequestReceipt>(),
	(value): value is WeakMap<object, RequestReceipt> => value instanceof WeakMap,
);
// Remember native headers at both ends: an older copy can issue or consume a receipt
// without marking it. A pending receipt always takes precedence over this replay check.
const receiptHeaders = processState(
	"pi-cursor-sdk.provider-consumed-request-headers.v1",
	() => new WeakSet<object>(),
	(value): value is WeakSet<object> => value instanceof WeakSet,
);
interface ReceiptlessSessionServe {
	readonly sessionId: string;
	readonly serve: () => RequestReceipt["serve"];
}
// Share routes across extension graphs without keeping a session's closure alive when
// AgentSession.dispose() skips session_shutdown. The weak live scopes own enumeration.
const receiptlessServes = processState(
	"pi-cursor-sdk.receiptless-session-serves.v3",
	() => new WeakMap<object, ReceiptlessSessionServe>(),
	(value): value is WeakMap<object, ReceiptlessSessionServe> => value instanceof WeakMap,
);

/** A named call must have exactly one live owner, even when only one session is open. */
function receiptlessServeFor(sessionId: string): RequestReceipt["serve"] {
	let owner: ReceiptlessSessionServe | undefined;
	for (const pi of liveCursorSessions()) {
		const entry = receiptlessServes.get(pi);
		// Older sessions publish liveness but keep their ID private, so they could match too.
		if (!entry) {
			throw new Error(
				"Cursor cannot verify this side call's owner because a live session has not shared its ID. Update and reload pi-cursor-sdk in older sessions or close them, then retry.",
			);
		}
		if (entry.sessionId !== sessionId) {
			continue;
		}
		if (owner) {
			throw new Error(RECEIPTLESS_OWNERSHIP_ERROR);
		}
		owner = entry;
	}
	if (!owner) {
		throw new Error(RECEIPTLESS_OWNERSHIP_ERROR);
	}
	return owner.serve();
}

// The v1 channel originally carried only issue and metadata. Source reporting
// came later, before live and cached catalogs included a credential fingerprint.
type CatalogWireProvenance =
	| CursorModelCatalogProvenance
	| { source: "live" | "cache"; issue?: CursorModelFallbackIssue | undefined; keyFingerprint?: never; teamId?: never };
export type CursorServedCatalog =
	| CatalogWireProvenance
	| { source: "unknown"; issue?: CursorModelFallbackIssue | undefined };
type CatalogWireListener = (
	issue: CursorModelFallbackIssue | undefined,
	metadata?: readonly CursorModelMetadata[],
	provenance?: CatalogWireProvenance,
) => void;
interface CatalogChannel {
	published: boolean;
	issue?: CursorModelFallbackIssue | undefined;
	metadata?: readonly CursorModelMetadata[] | undefined;
	provenance?: CatalogWireProvenance | undefined;
}
interface CatalogHandoff {
	catalog: ReturnType<typeof providerCatalog>;
	aliasModelIds: ReadonlySet<string>;
	channel: CatalogChannel;
}
interface CatalogSubscriber {
	stream: object;
	binding: SharedProviderBinding;
	pi: BindingExtension;
	listener: CatalogWireListener;
	servingStream: () => object | undefined;
	reregister?: (handoff?: CatalogHandoff) => void;
}
// Sessions served by another instance's provider learn its catalog provenance here.
// The channel is keyed by the raw native stream. Subscribers resolve that stream through
// ModelRegistry.getRegisteredNativeProvider so composed and virtual-model wrappers still match,
// including when a sibling registration replaces the provider after session_start.
const catalogChannels = processState(
	"pi-cursor-sdk.provider-catalog-channels.v1",
	() => new WeakMap<object, CatalogChannel>(),
	(value): value is WeakMap<object, CatalogChannel> => value instanceof WeakMap,
);
const catalogSubscribers = processState(
	"pi-cursor-sdk.provider-catalog-subscribers.v1",
	() => new Set<WeakRef<CatalogSubscriber>>(),
	(value): value is Set<WeakRef<CatalogSubscriber>> => value instanceof Set,
);
function catalogChannelFor(stream: object): CatalogChannel {
	let channel = catalogChannels.get(stream);
	if (!channel) {
		catalogChannels.set(stream, (channel = { published: false }));
	}
	return channel;
}
type ProviderRefreshContext = Parameters<NonNullable<Provider<"cursor-sdk">["refreshModels"]>>[0];

function collectStoredRouterModels(
	storedModels: NonNullable<ProviderRefreshContext["stored"]>["models"] | undefined,
	cacheEnabled: boolean,
): Model<"cursor-sdk">[] {
	return (cacheEnabled ? (storedModels ?? []) : []).filter(
		(model): model is Model<"cursor-sdk"> =>
			model.provider === "cursor" &&
			model.api === "cursor-sdk" &&
			typeof model.id === "string" &&
			isCursorRouterVariantId(model.id),
	);
}

async function resolveBindingRefreshApiKey(
	hasRegistry: boolean,
	resolvedApiKey: string | undefined,
	credential: ProviderRefreshContext["credential"],
): Promise<string | undefined> {
	if (hasRegistry) {
		return normalizeCursorApiKey(resolvedApiKey);
	}
	if (credential && credential.type !== "api_key") {
		return undefined;
	}
	return resolveCursorCredentialApiKey(credential, async () => process.env["CURSOR_API_KEY"]);
}

function resolveReusablePreviousCatalog(input: {
	hasTeamError: boolean;
	hasRegistry: boolean;
	allowNetwork: boolean;
	hasApiKey: boolean;
	published: boolean;
	previous: CatalogWireProvenance | undefined;
	teamId: number | undefined;
}): CursorModelCatalogProvenance | undefined {
	const { hasTeamError, hasRegistry, allowNetwork, hasApiKey, published, previous, teamId } = input;
	if (
		hasTeamError ||
		hasRegistry ||
		allowNetwork ||
		hasApiKey ||
		!published ||
		previous === undefined ||
		(previous.source !== "live" && previous.source !== "cache") ||
		previous.keyFingerprint === undefined ||
		previous.keyFingerprint.length === 0 ||
		previous.issue !== undefined ||
		previous.teamId !== teamId
	) {
		return undefined;
	}
	return {
		source: "cache",
		keyFingerprint: previous.keyFingerprint,
		...(previous.teamId !== undefined ? { teamId: previous.teamId } : {}),
	};
}
function closeBinding(binding: SharedProviderBinding): void {
	binding.active = false;
	binding.closed = true;
}
function collectAliasModelIds(metadata: readonly CursorModelMetadata[] = []): ReadonlySet<string> {
	const ids = new Set<string>();
	for (const entry of metadata) {
		if (entry.selectionModelId !== entry.baseModelId) {
			ids.add(entry.piModelId);
		}
	}
	return ids;
}

type ModelDefinitions = Awaited<ReturnType<typeof discoverModels>>;
function toNative(definitions: ModelDefinitions): Model<"cursor-sdk">[] {
	return definitions.map(
		({
			compat: _compat,
			thinkingLevelMap,
			promptCache,
			samplingParams,
			samplingParamsByThinkingLevel,
			inputLimits,
			...definition
		}) => ({
			...(thinkingLevelMap !== undefined ? { thinkingLevelMap } : {}),
			...(promptCache !== undefined ? { promptCache } : {}),
			...(samplingParams !== undefined ? { samplingParams } : {}),
			...(samplingParamsByThinkingLevel !== undefined ? { samplingParamsByThinkingLevel } : {}),
			...(inputLimits !== undefined ? { inputLimits } : {}),
			...definition,
			provider: "cursor",
			api: "cursor-sdk",
			baseUrl: "https://cursor.com",
		}),
	);
}

// Pi resolves saved defaults against getModels(), silently choosing another
// model on a miss. Keep known Router IDs addressable, but never available
// or backed by selection metadata when the serving catalog omits them.
function providerCatalog(definitions: ModelDefinitions, known: readonly Model<"cursor-sdk">[]) {
	const rows = toNative(definitions);
	const router = new Map(known.map((model) => [model.id, model]));
	const advertised = new Set<string>();
	for (const model of rows) {
		if (!isCursorRouterVariantId(model.id)) {
			continue;
		}
		router.set(model.id, model);
		advertised.add(model.id);
	}
	for (const model of router.values()) {
		if (!advertised.has(model.id)) {
			rows.push({ ...model, name: `${model.name} (unavailable)` });
		}
	}
	const isUnavailable = (id: string) => isCursorRouterVariantId(id) && !advertised.has(id);
	return { rows, isUnavailable, router: [...router.values()] };
}

/** One closure per ExtensionAPI, including direct compaction/tree/bug-report streams. */
export function registerCursorProviderBinding(
	pi: BindingExtension,
): (
	models: ModelDefinitions,
	catalogListener: CatalogListener,
	initialMetadata?: readonly CursorModelMetadata[],
) => void {
	const binding = new ProviderBinding();
	let current: ReturnType<typeof providerCatalog>;
	let aliasModelIds: ReadonlySet<string> = new Set();
	let registry: ExtensionContext["modelRegistry"] | undefined;
	// The session's own context, re-captured on every start. A receipt-less side call has none
	// of its own, so it borrows this one for scope and usage accounting.
	let liveContext: ExtensionContext | undefined;
	let sideCallCount = 0;
	const operations = new WeakMap<AbortSignal, CursorRequestProvenance["purpose"]>();
	const inactiveError = () =>
		new Error(
			"Cursor provider binding is not active. Bind this session's extensions, or reload the session after shutdown.",
		);
	pi.on("session_before_compact", (event) => {
		operations.set(event.signal, "compaction");
	});
	pi.on("session_before_tree", (event) => {
		operations.set(event.signal, "tree");
	});
	pi.on("before_provider_headers", (event, ctx) => {
		const notices = new Set<string>();
		// Pi's SDK supplies this session-owned callback for ordinary and auxiliary
		// streams. ModelRuntime forwards the same real headers object to the provider.
		const scope = getCursorSessionScopeSnapshot(pi);
		// Snapshot the native tool boundary here, before comparing it to the
		// hook-transformed messages dispatched through this exact receipt.
		const projection = captureCursorRequestProjection(ctx.sessionManager);
		const usageRecorder = captureCursorUsageRecorder(pi, ctx);
		const reportSdkNotice: CursorSdkOutputNoticeHandler = (kind, message) => {
			if (binding.state !== "active") {
				return false;
			}
			if (notices.has(kind)) {
				return;
			}
			pi.appendEntry("pi-cursor-sdk:capability-notice", { kind, message });
			if (ctx.hasUI) {
				ctx.ui.notify(message, "warning");
			} else {
				console.warn(message);
			}
			notices.add(kind);
			return;
		};
		const operationPurpose = (signal: AbortSignal | undefined) => signal && operations.get(signal);
		// serve closes over this module's streamCursor, agent pool, settings and lifecycle.
		// A shared runtime delegates here instead of executing in the registrant's graph.
		const serve = createCursorLazyStream((model, context, options) => {
			if (binding.state !== "active") {
				throw inactiveError();
			}
			return {
				request: resolveCursorRequestProvenance(
					projection,
					model,
					context,
					operationPurpose(options?.signal) ?? "normal",
				),
				usageRecorder,
				scope,
				bridge: getRegisteredCursorPiToolBridge(pi),
				nativeDisplay: getCursorNativeToolDisplayState(pi),
				recordCloudLifecycle: captureCursorCloudLifecycleRecorder(pi),
				reportSdkNotice,
			};
		});
		requestOwners.set(event.headers, { binding, pi, serve });
		receiptHeaders.add(event.headers);
	});

	/**
	 * Serves a call that arrived without a receipt, such as Pi's compaction or another
	 * extension's side call. Only unnamed calls can use the sole live Cursor session.
	 *
	 * The turn is marked receiptless and the provider prepares it as a summary turn: no
	 * tools, a throwaway store, no pooled agent and no live run. That is what makes it safe
	 * to serve from a session that is itself waiting on the call — a conversation turn would
	 * resume the caller's pooled agent, and a pooled agent per call would leak one per call.
	 *
	 * The queue key is unique per call so the side call does not queue behind, and deadlock
	 * on, the turn that invoked it. It is not a settings key: settings still resolve through
	 * the session, or runtime and fast would fall back to a fresh record's defaults.
	 */
	const sideCallServe = (attributed = false): RequestReceipt["serve"] => {
		if (binding.state !== "active" || binding.closed) {
			throw inactiveError();
		}
		const ctx = liveContext;
		if (!ctx || isCursorExtensionDisposed(pi)) {
			throw new Error(RECEIPTLESS_OWNERSHIP_ERROR);
		}
		// A call that named this session says which one it is; anything else has to be the only
		// live session to be attributable at all.
		if (!attributed && !isOnlyLiveCursorSession(pi)) {
			throw new Error(RECEIPTLESS_OWNERSHIP_ERROR);
		}
		return createCursorLazyStream((_model, _context, options) => {
			sideCallCount += 1;
			const sessionScope = getCursorSessionScopeSnapshot(pi);
			return {
				// No occupancy floor and no native source roles: none of that is about this
				// request. The purpose is not invented either — a compaction or tree signal that
				// reached this call still says which Pi operation asked.
				request: Object.freeze({
					purpose: (options?.signal ? operations.get(options.signal) : undefined) ?? "normal",
					receiptless: true as const,
				}),
				usageRecorder: captureCursorUsageRecorder(pi, ctx),
				scope: Object.freeze({
					...sessionScope,
					scopeKey: `${sessionScope.scopeKey}\0side-call:${sideCallCount}`,
					settingsScopeKey: sessionScope.scopeKey,
				}),
				recordCloudLifecycle: captureCursorCloudLifecycleRecorder(pi),
			};
		});
	};
	const trimSessionId = (id: string | undefined): string | undefined => {
		const trimmed = id?.trim();
		return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
	};
	const resolveOwnerServe = (owner: RequestReceipt): RequestReceipt["serve"] => {
		// A shared runtime can retain a sibling's registration even after it shuts down.
		// Only the session that issued the receipt owns this turn.
		if (!owner.binding.active || owner.binding.closed) {
			throw inactiveError();
		}
		return owner.serve;
	};
	const resolveUnownedServe = (
		headers: SimpleStreamOptions["headers"],
		rawSessionId: string | undefined,
	): RequestReceipt["serve"] => {
		const sessionId = trimSessionId(rawSessionId);
		if (binding.state === "closed" || (binding.state === "registered" && sessionId === undefined)) {
			throw inactiveError();
		}
		if (headers && receiptHeaders.has(headers)) {
			throw new Error(RECEIPTLESS_OWNERSHIP_ERROR);
		}
		// A bootstrap provider can delegate by id. Unnamed calls require its own active session.
		return sessionId !== undefined && rawSessionId !== undefined ? receiptlessServeFor(rawSessionId) : sideCallServe();
	};
	const stream = (model: Model<Api>, context: Context, options?: SimpleStreamOptions) => {
		let serve: RequestReceipt["serve"] | undefined;
		try {
			const headers = options?.headers;
			const owner = headers && requestOwners.get(headers);
			if (headers && owner) {
				requestOwners.delete(headers);
				receiptHeaders.add(headers);
			}
			if (owner && isCursorExtensionDisposed(owner.pi)) {
				closeBinding(owner.binding);
			}
			if (current.isUnavailable(model.id)) {
				throw unavailableCursorRouterMode(model.id);
			}
			serve = owner ? resolveOwnerServe(owner) : resolveUnownedServe(headers, options?.sessionId);
		} catch (error) {
			return createCursorLazyStream(() => {
				throw error;
			})(model, context, options);
		}
		return serve(model, context, options);
	};
	const ownCatalog = catalogChannelFor(stream);
	let onCatalog: CatalogListener | undefined;
	const receiveCatalog: CatalogWireListener = (issue, metadata, provenance) => {
		let effectiveProvenance = provenance;
		// Before team selection, an unkeyed live response covered only the default team.
		if (
			effectiveProvenance?.source === "live" &&
			(effectiveProvenance.keyFingerprint === undefined || effectiveProvenance.keyFingerprint.length === 0)
		) {
			const team = tryResolveCursorTeam();
			if (team.teamId !== undefined || (team.teamError !== undefined && team.teamError.length > 0)) {
				effectiveProvenance = undefined;
			}
		}
		onCatalog?.(effectiveProvenance ?? { source: "unknown", issue });
		if (
			metadata &&
			effectiveProvenance &&
			(effectiveProvenance.source === "bundled" ||
				(effectiveProvenance.keyFingerprint !== undefined && effectiveProvenance.keyFingerprint.length > 0))
		) {
			replaceCursorModelMetadata(metadata, effectiveProvenance);
		}
	};
	let registeredProvider: Provider<"cursor-sdk"> | undefined;
	// strongAnchor is intentionally unread: this session closure keeps the weakly registered subscriber alive.
	let subscriber: { strongAnchor: CatalogSubscriber; reference: WeakRef<CatalogSubscriber> } | undefined;
	const unsubscribeServingCatalog = () => {
		if (subscriber) {
			catalogSubscribers.delete(subscriber.reference);
		}
		subscriber = undefined;
	};
	const emitCatalog = (provenance: CursorModelCatalogProvenance, metadata: readonly CursorModelMetadata[]) => {
		if (binding.state === "closed") {
			return;
		}
		ownCatalog.published = true;
		ownCatalog.issue = provenance.issue;
		ownCatalog.metadata = metadata;
		ownCatalog.provenance = provenance;
		receiveCatalog(provenance.issue, metadata, provenance);
		for (const reference of catalogSubscribers) {
			const candidate = reference.deref();
			if (!candidate) {
				catalogSubscribers.delete(reference);
				continue;
			}
			if (candidate.binding.closed || isCursorExtensionDisposed(candidate.pi)) {
				closeBinding(candidate.binding);
				catalogSubscribers.delete(reference);
				continue;
			}
			if (candidate.stream === stream) {
				continue;
			}
			if (candidate.servingStream() === stream) {
				candidate.listener(provenance.issue, metadata, provenance);
			}
		}
	};
	pi.on("session_start", async (_event, ctx) => {
		if (!binding.activate()) {
			return;
		}
		registry = ctx.modelRegistry;
		liveContext = ctx;
		// Re-registered on every start: a session can be replaced under the same extension.
		receiptlessServes.set(pi, { sessionId: ctx.sessionManager.getSessionId(), serve: () => sideCallServe(true) });
		unsubscribeServingCatalog();
		const nextSubscriber: CatalogSubscriber = {
			stream,
			binding,
			pi,
			listener: receiveCatalog,
			servingStream: () => {
				const native = registry?.getRegisteredNativeProvider("cursor");
				if (!native) {
					return;
				}
				const streamSimple: unknown = Reflect.get(native, "streamSimple");
				return typeof streamSimple === "function" || (typeof streamSimple === "object" && streamSimple !== null)
					? streamSimple
					: undefined;
			},
			reregister: (handoff) => {
				if (binding.state !== "active" || isCursorExtensionDisposed(pi) || !registeredProvider) {
					return;
				}
				if (handoff) {
					current = handoff.catalog;
					aliasModelIds = new Set(handoff.aliasModelIds);
					if (handoff.channel.published) {
						ownCatalog.published = true;
						ownCatalog.issue = handoff.channel.issue;
						ownCatalog.metadata = handoff.channel.metadata;
						ownCatalog.provenance = handoff.channel.provenance;
					}
				}
				pi.registerProvider(registeredProvider);
			},
		};
		subscriber = { strongAnchor: nextSubscriber, reference: new WeakRef(nextSubscriber) };
		catalogSubscribers.add(subscriber.reference);
		const serving = nextSubscriber.servingStream();
		if (serving && serving !== stream) {
			const servingCatalog = catalogChannelFor(serving);
			const team = tryResolveCursorTeam();
			if (
				(team.teamError === undefined || team.teamError.length === 0) &&
				servingCatalog.published &&
				servingCatalog.provenance?.teamId === team.teamId
			) {
				nextSubscriber.listener(servingCatalog.issue, servingCatalog.metadata, servingCatalog.provenance);
			}
		}
		// The genuine extension context supplies composed config auth; startup
		// selection already has the known baseline, without reading a default store.
		await registry.refresh({ providers: ["cursor"], allowNetwork: false });
	});
	pi.on("session_shutdown", () => {
		binding.closed = true;
		registry = undefined;
		liveContext = undefined;
		receiptlessServes.delete(pi);
		unsubscribeServingCatalog();
		// Hand the shared runtime's registration (and its last published catalog) to
		// a surviving live sibling so models, refreshes and auth keep working without reload.
		const handoff: CatalogHandoff | undefined = ownCatalog.published
			? { catalog: current, aliasModelIds: new Set(aliasModelIds), channel: { ...ownCatalog } }
			: undefined;
		for (const reference of [...catalogSubscribers].reverse()) {
			const candidate = reference.deref();
			if (!candidate) {
				catalogSubscribers.delete(reference);
				continue;
			}
			if (candidate.binding.closed || isCursorExtensionDisposed(candidate.pi)) {
				closeBinding(candidate.binding);
				catalogSubscribers.delete(reference);
				continue;
			}
			if (candidate.stream === stream || candidate.servingStream() !== stream) {
				continue;
			}
			try {
				candidate.reregister?.(handoff);
			} catch {
				continue;
			}
			if (candidate.servingStream() === candidate.stream) {
				break;
			}
		}
	});
	return (
		models: ModelDefinitions,
		catalogListener: CatalogListener,
		initialMetadata: readonly CursorModelMetadata[] = [],
	) => {
		if (binding.state === "closed") {
			return;
		}
		onCatalog = catalogListener;
		current = providerCatalog(models, toNative(getBundledCursorRouterModels()));
		aliasModelIds = collectAliasModelIds(initialMetadata);
		const provider: Provider<"cursor-sdk"> = {
			id: "cursor",
			name: "Cursor",
			baseUrl: "https://cursor.com",
			auth: { apiKey: cursorApiKeyAuth() },
			getModels: () => current.rows,
			filterModels: (available) => {
				const aliases = parseEnvBoolean(process.env["PI_CURSOR_MODEL_ALIASES"], false);
				return available.filter(({ id }) => !current.isUnavailable(id) && (aliases || !aliasModelIds.has(id)));
			},
			stream: stream,
			streamSimple: stream,
			async refreshModels(context) {
				if (binding.state === "closed") {
					return;
				}
				const resolved = await registry?.getProviderAuth("cursor");
				context.signal.throwIfAborted();
				const team = tryResolveCursorTeam();
				const hasTeamError = team.teamError !== undefined && team.teamError.length > 0;
				const apiKey = await resolveBindingRefreshApiKey(
					registry !== undefined,
					resolved?.auth.apiKey,
					context.credential,
				);
				const hasApiKey = apiKey !== undefined && apiKey.length > 0;
				// The bootstrap never receives session_start, so a cache-only refresh cannot see composed
				// models.json auth. Keep a published live or cached catalog without a fallback issue instead
				// of publishing a missing key; republishing it is not a new live response.
				const cachedProvenance = resolveReusablePreviousCatalog({
					hasTeamError,
					hasRegistry: registry !== undefined,
					allowNetwork: context.allowNetwork,
					hasApiKey,
					published: ownCatalog.published,
					previous: ownCatalog.provenance,
					teamId: team.teamId,
				});
				if (cachedProvenance !== undefined) {
					const metadata = ownCatalog.metadata ?? snapshotCursorModelMetadata();
					await context.publish({
						update: () => {
							emitCatalog(cachedProvenance, metadata);
						},
					});
					return;
				}
				// Remember new Router IDs across restarts, even after the live and
				// bundled catalogs both stop advertising a previously saved mode.
				const cacheEnabled = !isModelCacheDisabled();
				const stored = collectStoredRouterModels(context.stored?.models, cacheEnabled);
				await discoverModels({
					apiKey,
					...team,
					allowNetwork: context.allowNetwork,
					forceRefresh: context.force,
					signal: context.signal,
					publish: (definitions, provenance, update, metadata) => {
						const next = providerCatalog(definitions, [...stored, ...current.router]);
						const remember = cacheEnabled && provenance.source !== "bundled" && next.router.length > stored.length;
						return context.publish({
							...(remember ? { persist: { models: next.router } } : {}),
							update: () => {
								if (binding.state === "closed") {
									return;
								}
								update();
								current = next;
								const resolvedMetadata = metadata ?? snapshotCursorModelMetadata();
								aliasModelIds = collectAliasModelIds(resolvedMetadata);
								// Do not infer logout before native composed auth is reachable.
								if (registry && !hasApiKey && !hasTeamError) {
									clearModelListCache();
								}
								emitCatalog(provenance, resolvedMetadata);
							},
						});
					},
				});
			},
		};
		registeredProvider = provider;
		pi.registerProvider(provider);
	};
}
