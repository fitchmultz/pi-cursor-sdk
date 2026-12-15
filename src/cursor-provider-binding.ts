import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Api, Context, Model, Provider, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { processState } from "../shared/cursor-process-state.mjs";
import { isCursorRouterVariantId } from "../shared/cursor-model-selection-identities.mjs";
import { cursorApiKeyAuth, normalizeCursorApiKey, resolveCursorCredentialApiKey } from "./cursor-api-key.js";
import { tryResolveCursorTeam } from "./cursor-config.js";
import { parseEnvBoolean } from "./cursor-env-boolean.js";
import {
	discoverModels,
	getBundledCursorRouterModels,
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
import { getCursorSessionScopeSnapshot, isCursorExtensionDisposed, isOnlyLiveCursorSession } from "./cursor-session-scope.js";
import { captureCursorRequestProjection, resolveCursorRequestProvenance, type CursorRequestProvenance } from "./cursor-request-provenance.js";
import type { CursorSdkOutputNoticeHandler } from "./cursor-sdk-output-filter.js";

export const CURSOR_PROVIDER_OWNERSHIP_ERROR = "Cursor provider ownership is unavailable: this request does not belong to the active Cursor registration. Reload this session's extensions to restore its Cursor registration; use independent ModelRuntime instances for sibling sessions.";
/** A call that arrived without a native session receipt: neither this session's stream nor a sibling's. */
const RECEIPTLESS_OWNERSHIP_ERROR = "Cursor provider ownership is unavailable: this call has no native session request receipt. Bare modelRegistry.streamSimple calls are unsupported for Cursor; use the owning AgentSession's stream path or an independent child AgentSession.";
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
	get state(): ProviderBindingState { return this.#state; }
	activate(): boolean {
		if (this.#state === "closed") return false;
		this.#state = "active";
		return true;
	}
	get active(): boolean { return this.#state === "active"; }
	set active(_active: false) {}
	get closed(): boolean { return this.#state === "closed"; }
	set closed(closed: true) { if (closed) this.#state = "closed"; }
}
type CatalogListener = (provenance: CursorModelCatalogProvenance, metadata?: readonly CursorModelMetadata[]) => void;
interface RequestReceipt {
	binding: SharedProviderBinding;
	pi: BindingExtension;
	serve: ReturnType<typeof createCursorLazyStream>;
}
// Pi evaluates each extension instance with its own module graph. Hosts that share one
// ModelRuntime keep the first instance's provider, so receipts must be visible process-wide.
const requestOwners = processState("pi-cursor-sdk.provider-request-receipts.v1", () => new WeakMap<object, RequestReceipt>());
// Header objects a stream call already spent. A second call on one of these replays a consumed
// receipt, so it keeps failing closed rather than being treated as a side call.
//
// The set holds object identity, so this catches a caller that reuses the receipt's own
// headers. A caller that builds fresh headers every time is served as a side call, which is
// intended: only the receipts this binding handed out can be replayed.
const consumedRequestHeaders = processState("pi-cursor-sdk.provider-consumed-request-headers.v1", () => new WeakSet<object>());
// A receipt-less side call can name its session (StreamOptions.sessionId). Those serves must be
// visible process-wide for the same reason receipts are: the naming session may be in another
// extension graph. Each entry runs that session's own receipt-less turn.
interface ReceiptlessSessionServe {
	readonly pi: BindingExtension;
	readonly serve: () => RequestReceipt["serve"];
}
// Two runtimes can open the same persisted session, so an id maps to every binding that
// claims it and a named call is served only while exactly one of them is live.
const receiptlessServes = processState("pi-cursor-sdk.receiptless-session-serves.v2", () => new Map<string, ReceiptlessSessionServe[]>());

function forgetReceiptlessServe(pi: object): void {
	for (const [sessionId, entries] of receiptlessServes) {
		const kept = entries.filter((entry) => entry.pi !== pi);
		if (kept.length > 0) receiptlessServes.set(sessionId, kept);
		else receiptlessServes.delete(sessionId);
	}
}

function registerReceiptlessServe(sessionId: string, entry: ReceiptlessSessionServe): void {
	// A re-registered session replaces its own entry, never a sibling's claim on the same id.
	const entries = (receiptlessServes.get(sessionId) ?? []).filter((existing) => existing.pi !== entry.pi);
	receiptlessServes.set(sessionId, [...entries, entry]);
}

/**
 * The receipt-less serve claiming `sessionId`. Two live bindings for one id are ambiguous, so
 * they resolve to nothing and the call falls back to the sole-live-session rule, which fails
 * closed rather than spending another runtime's settings and usage ledger.
 */
function receiptlessServeFor(sessionId: string): (() => RequestReceipt["serve"]) | undefined {
	const entries = receiptlessServes.get(sessionId);
	if (!entries) return undefined;
	const live = entries.filter((entry) => !isCursorExtensionDisposed(entry.pi));
	if (live.length === 0) {
		receiptlessServes.delete(sessionId);
		return undefined;
	}
	const [only] = live;
	return live.length === 1 && only ? only.serve : undefined;
}

// Keep the argument order used by other loaded copies of this extension.
type CatalogWireListener = (issue: CursorModelFallbackIssue | undefined, metadata: readonly CursorModelMetadata[], provenance: CursorModelCatalogProvenance) => void;
interface CatalogChannel { published: boolean; issue?: CursorModelFallbackIssue; metadata?: readonly CursorModelMetadata[]; provenance?: CursorModelCatalogProvenance }
interface CatalogSubscriber {
	stream: object;
	binding: SharedProviderBinding;
	pi: BindingExtension;
	listener: CatalogWireListener;
	servingStream(): object | undefined;
}
// Sessions served by another instance's provider learn its catalog provenance here.
// The channel is keyed by the raw native stream. Subscribers resolve that stream through
// ModelRegistry.getRegisteredNativeProvider so composed and virtual-model wrappers still match,
// including when a sibling registration replaces the provider after session_start.
const catalogChannels = processState("pi-cursor-sdk.provider-catalog-channels.v1", () => new WeakMap<object, CatalogChannel>());
const catalogSubscribers = processState("pi-cursor-sdk.provider-catalog-subscribers.v1", () => new Set<WeakRef<CatalogSubscriber>>());
function catalogChannelFor(stream: object): CatalogChannel {
	let channel = catalogChannels.get(stream);
	if (!channel) catalogChannels.set(stream, channel = { published: false });
	return channel;
}
function closeBinding(binding: SharedProviderBinding): void {
	binding.active = false;
	binding.closed = true;
}
function collectAliasModelIds(metadata: readonly CursorModelMetadata[] = []): ReadonlySet<string> {
	const ids = new Set<string>();
	for (const entry of metadata) {
		if (entry.selectionModelId !== entry.baseModelId) ids.add(entry.piModelId);
	}
	return ids;
}

type ModelDefinitions = Awaited<ReturnType<typeof discoverModels>>;
function toNative(definitions: ModelDefinitions): Model<"cursor-sdk">[] {
	return definitions.map(({ compat: _compat, ...definition }) => ({
		...definition, provider: "cursor", api: "cursor-sdk", baseUrl: "https://cursor.com",
	}));
}

// Pi resolves saved defaults against getModels(), silently choosing another
// model on a miss. Keep known Router IDs addressable, but never available
// or backed by selection metadata when the serving catalog omits them.
function providerCatalog(definitions: ModelDefinitions, known: readonly Model<"cursor-sdk">[]) {
	const rows = toNative(definitions);
	const router = new Map(known.map(model => [model.id, model]));
	const advertised = new Set<string>();
	for (const model of rows) {
		if (!isCursorRouterVariantId(model.id)) continue;
		router.set(model.id, model);
		advertised.add(model.id);
	}
	for (const model of router.values()) {
		if (!advertised.has(model.id)) rows.push({ ...model, name: `${model.name} (unavailable)` });
	}
	const isUnavailable = (id: string) => isCursorRouterVariantId(id) && !advertised.has(id);
	return { rows, isUnavailable, router: [...router.values()] };
}

/** One closure per ExtensionAPI, including direct compaction/tree/bug-report streams. */
export function registerCursorProviderBinding(
	pi: BindingExtension,
) {
	const binding = new ProviderBinding();
	let current: ReturnType<typeof providerCatalog>;
	let registry: ExtensionContext["modelRegistry"] | undefined;
	// The session's own context, re-captured on every start. A receipt-less side call has none
	// of its own, so it borrows this one for scope and usage accounting.
	let liveContext: ExtensionContext | undefined;
	let sideCallCount = 0;
	const operations = new WeakMap<AbortSignal, CursorRequestProvenance["purpose"]>();
	const inactiveError = () => new Error("Cursor provider binding is not active. Bind this session's extensions, or reload the session after shutdown.");
	pi.on("session_before_compact", (event) => { operations.set(event.signal, "compaction"); });
	pi.on("session_before_tree", (event) => { operations.set(event.signal, "tree"); });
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
			if (binding.state !== "active") return false;
			if (notices.has(kind)) return;
			pi.appendEntry("pi-cursor-sdk:capability-notice", { kind, message });
			if (ctx.hasUI) ctx.ui.notify(message, "warning");
			else console.warn(message);
			notices.add(kind);
		};
		const operationPurpose = (signal: AbortSignal | undefined) => signal && operations.get(signal);
		// serve closes over this module's streamCursor, agent pool, settings and lifecycle.
		// A shared-runtime bootstrap delegates here instead of executing in its own graph.
		const serve = createCursorLazyStream((model, context, options) => {
			if (binding.state !== "active") throw inactiveError();
			return {
				request: resolveCursorRequestProvenance(projection, model, context, operationPurpose(options?.signal) || "normal"),
				usageRecorder,
				scope,
				bridge: getRegisteredCursorPiToolBridge(pi),
				nativeDisplay: getCursorNativeToolDisplayState(pi),
				recordCloudLifecycle: captureCursorCloudLifecycleRecorder(pi),
				reportSdkNotice,
			};
		});
		requestOwners.set(event.headers, { binding, pi, serve });
	});

	/**
	 * Serves a call that arrived without a receipt, such as Pi's compaction or another
	 * extension's side call. It is attributable when the caller named this session
	 * (`StreamOptions.sessionId`) or when this is the only live Cursor session, so it can only
	 * have come from this session.
	 *
	 * The turn is marked receiptless and the provider prepares it as a summary turn: no
	 * tools, a throwaway store, no pooled agent and no live run. That is what makes it safe
	 * to serve from a session that is itself waiting on the call — a conversation turn would
	 * resume the caller's pooled agent, and a pooled agent per call would leak one per call.
	 *
	 * The queue key is unique per call so the side call does not queue behind, and deadlock
	 * on, the turn that invoked it. It is not a settings key: settings still resolve through
	 * the session, or mode and fast would fall back to a fresh record's defaults.
	 */
	const sideCallServe = (attributed = false): RequestReceipt["serve"] => {
		if (binding.state !== "active" || binding.closed) throw inactiveError();
		const ctx = liveContext;
		if (!ctx || isCursorExtensionDisposed(pi)) throw new Error(RECEIPTLESS_OWNERSHIP_ERROR);
		// A call that named this session says which one it is; anything else has to be the only
		// live session to be attributable at all.
		if (!attributed && !isOnlyLiveCursorSession(pi)) throw new Error(RECEIPTLESS_OWNERSHIP_ERROR);
		return createCursorLazyStream((_model, _context, options) => {
			sideCallCount += 1;
			const sessionScope = getCursorSessionScopeSnapshot(pi);
			return {
				// No occupancy floor and no native source roles: none of that is about this
				// request. The purpose is not invented either — a compaction or tree signal that
				// reached this call still says which Pi operation asked.
				request: Object.freeze({
					purpose: (options?.signal && operations.get(options.signal)) || "normal",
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
	const stream = (model: Model<Api>, context: Context, options?: SimpleStreamOptions) => {
		let serve: RequestReceipt["serve"] | undefined;
		try {
			const headers = options?.headers;
			const owner = headers && requestOwners.get(headers);
			// Only a receipt is one-shot. Headers that never carried one belong to a
			// side call bringing its own, and marking them spent would make that call
			// look like a replay of itself.
			if (headers && owner) {
				requestOwners.delete(headers);
				consumedRequestHeaders.add(headers);
			}
			if (owner && isCursorExtensionDisposed(owner.pi)) closeBinding(owner.binding);
			if (binding.state === "closed" || (binding.state === "registered" && !owner)) throw inactiveError();
			if (current.isUnavailable(model.id)) throw unavailableCursorRouterMode(model.id);
			if (!owner) {
				// A replayed receipt keeps failing closed. Headers that were never a
				// receipt cannot be in this set, which is what lets a side call's own
				// headers through.
				if (headers && consumedRequestHeaders.has(headers)) throw new Error(RECEIPTLESS_OWNERSHIP_ERROR);
				// A side call that named its session is served by that session even when several are
				// live. Nothing else can pick one, so it keeps the sole-live-session rule.
				const named = options?.sessionId;
				const namedServe = named === undefined ? undefined : receiptlessServeFor(named);
				serve = namedServe ? namedServe() : sideCallServe();
			} else {
				// A registrant that never started is a shared-runtime host's bootstrap instance
				// (e.g. PI WEB). It delegates to the module that issued the receipt.
				if (owner.binding !== binding && binding.state === "active") throw new Error(CURSOR_PROVIDER_OWNERSHIP_ERROR);
				if (!owner.binding.active || owner.binding.closed) throw inactiveError();
				serve = owner.serve;
			}
		} catch (error) {
			return createCursorLazyStream(() => { throw error; })(model, context, options);
		}
		return serve(model, context, options);
	};
	const ownCatalog = catalogChannelFor(stream);
	let onCatalog: CatalogListener | undefined;
	// strongAnchor is intentionally unread: this session closure keeps the weakly registered subscriber alive.
	let subscriber: { strongAnchor: CatalogSubscriber; reference: WeakRef<CatalogSubscriber> } | undefined;
	const unsubscribeServingCatalog = () => {
		if (subscriber) catalogSubscribers.delete(subscriber.reference);
		subscriber = undefined;
	};
	const emitCatalog = (provenance: CursorModelCatalogProvenance, metadata: readonly CursorModelMetadata[]) => {
		if (binding.state === "closed") return;
		ownCatalog.published = true;
		ownCatalog.issue = provenance.issue;
		ownCatalog.metadata = metadata;
		ownCatalog.provenance = provenance;
		onCatalog?.(provenance, metadata);
		for (const reference of [...catalogSubscribers]) {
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
			if (candidate.stream === stream) continue;
			if (candidate.servingStream() === stream) candidate.listener(provenance.issue, metadata, provenance);
		}
	};
	pi.on("session_start", async (_event, ctx) => {
		if (!binding.activate()) return;
		registry = ctx.modelRegistry;
		liveContext = ctx;
		// Re-registered on every start: a session can be replaced under the same extension.
		forgetReceiptlessServe(pi);
		const sessionId = ctx.sessionManager.getSessionId();
		if (sessionId) registerReceiptlessServe(sessionId, { pi, serve: () => sideCallServe(true) });
		unsubscribeServingCatalog();
		const nextSubscriber: CatalogSubscriber = {
			stream,
			binding,
			pi,
			listener: (_issue, metadata, provenance) => onCatalog?.(provenance, metadata),
			servingStream: () => registry?.getRegisteredNativeProvider("cursor")?.streamSimple,
		};
		subscriber = { strongAnchor: nextSubscriber, reference: new WeakRef(nextSubscriber) };
		catalogSubscribers.add(subscriber.reference);
		const serving = nextSubscriber.servingStream();
		if (serving && serving !== stream) {
			const servingCatalog = catalogChannelFor(serving);
			const team = tryResolveCursorTeam();
			if (!team.teamError && servingCatalog.provenance && servingCatalog.metadata && servingCatalog.provenance.teamId === team.teamId) {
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
		forgetReceiptlessServe(pi);
		unsubscribeServingCatalog();
	});
	return (
		models: ModelDefinitions,
		catalogListener: CatalogListener,
		initialMetadata: readonly CursorModelMetadata[] = [],
	) => {
		if (binding.state === "closed") return;
		onCatalog = catalogListener;
		current = providerCatalog(models, toNative(getBundledCursorRouterModels()));
		let aliasModelIds = collectAliasModelIds(initialMetadata);
		const provider: Provider<"cursor-sdk"> = {
			id: "cursor", name: "Cursor", baseUrl: "https://cursor.com",
			auth: { apiKey: cursorApiKeyAuth() },
			getModels: () => current.rows,
			filterModels: (available) => {
				const aliases = parseEnvBoolean(process.env.PI_CURSOR_MODEL_ALIASES, false);
				return available.filter(({ id }) => !current.isUnavailable(id) && (aliases || !aliasModelIds.has(id)));
			},
			stream: stream,
			streamSimple: stream,
			async refreshModels(context) {
				if (binding.state === "closed") return;
				const resolved = await registry?.getProviderAuth("cursor");
				context.signal.throwIfAborted();
				const team = tryResolveCursorTeam();
				const credential = context.credential;
				const apiKey = registry
					? normalizeCursorApiKey(resolved?.auth.apiKey)
					: credential && credential.type !== "api_key" ? undefined
						: await resolveCursorCredentialApiKey(credential, async () => process.env.CURSOR_API_KEY);
				// The bootstrap never receives session_start, so a cache-only refresh cannot see composed
				// models.json auth. Keep a published live or cached catalog without a fallback issue instead
				// of publishing a missing key; republishing it is not a new live response.
				const previous = ownCatalog.provenance;
				if (!team.teamError && !registry && context.allowNetwork === false && !apiKey &&
					ownCatalog.published && previous && previous.issue === undefined && previous.teamId === team.teamId) {
					const metadata = ownCatalog.metadata ?? snapshotCursorModelMetadata();
					await context.publish({ update: () => { emitCatalog({ ...previous, source: "cache" }, metadata); } });
					return;
				}
				// Remember new Router IDs across restarts, even after the live and
				// bundled catalogs both stop advertising a previously saved mode.
				const cacheEnabled = !isModelCacheDisabled();
				const stored = (cacheEnabled ? context.stored?.models ?? [] : []).filter(
					(model): model is Model<"cursor-sdk"> => model.provider === "cursor" && model.api === "cursor-sdk" &&
						typeof model.id === "string" && isCursorRouterVariantId(model.id),
				);
				await discoverModels({
					apiKey, ...team, allowNetwork: context.allowNetwork, forceRefresh: context.force, signal: context.signal,
					publish: (definitions, provenance, update, metadata) => {
						const next = providerCatalog(definitions, [...stored, ...current.router]);
						const remember = cacheEnabled && provenance.source !== "bundled" && next.router.length > stored.length;
						return context.publish({
							...(remember ? { persist: { models: next.router } } : {}),
							update: () => {
								if (binding.state === "closed") return;
								update();
								current = next;
								const resolvedMetadata = metadata ?? snapshotCursorModelMetadata();
								aliasModelIds = collectAliasModelIds(resolvedMetadata);
								// Do not infer logout before native composed auth is reachable.
								if (registry && !apiKey && !team.teamError) clearModelListCache();
								emitCatalog(provenance, resolvedMetadata);
							},
						});
					},
				});
			},
		};
		pi.registerProvider(provider);
	};
}
