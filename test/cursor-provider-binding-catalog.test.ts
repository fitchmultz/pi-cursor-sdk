import { InMemoryCredentialStore, createAssistantMessageEventStream, type Provider } from "@earendil-works/pi-ai";
import { ModelRegistry, ModelRuntime, type ProviderConfig } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type * as Discovery from "../src/model-discovery.js";
import type { CursorModelCatalogProvenance } from "../src/model-discovery.js";
import { fingerprintApiKey } from "../src/model-list-cache.js";
import type { CursorServedCatalog } from "../src/cursor-provider-binding.js";
import { createPiHarness, createExtensionTestContext } from "./helpers/pi-harness.js";
import { required } from "./helpers/required.js";

const liveCatalog = { source: "live", keyFingerprint: fingerprintApiKey("live-key") } as const;
type RefreshOptions = Parameters<NonNullable<Provider["refreshModels"]>>[0];

function refreshProvider(provider: Provider, options: Partial<RefreshOptions> = {}) {
	if (!provider.refreshModels) {
		throw new Error("Missing provider refreshModels");
	}
	return provider.refreshModels({
		allowNetwork: true,
		force: true,
		signal: new AbortController().signal,
		publish: async (publication) => {
			publication.update?.();
			return true;
		},
		...options,
	});
}

async function createRegistry(overrides: Partial<ModelRegistry>) {
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		allowModelNetwork: false,
		modelsPath: null,
	});
	return Object.assign(new ModelRegistry(runtime), overrides);
}

describe("provider catalog binding", () => {
	it("reports the serving provider's catalog provenance, including through a composed wrapper, until shutdown or dispose", async () => {
		const missingKey: CursorModelCatalogProvenance = {
			source: "bundled",
			issue: { reason: "missing-api-key", message: "bootstrap had no key" },
		};
		let next: CursorModelCatalogProvenance = missingKey;
		const fastMetadata = {
			piModelId: "live-fast-model",
			baseModelId: "live-fast-model",
			selectionModelId: "live-fast-model",
			displayName: "Live",
			defaultParams: [],
			contextWindow: 1,
			supportsFast: true,
			defaultFast: false,
			supportsReasoning: false,
			parameterIds: {
				context: false,
				reasoning: false,
				effort: false,
				thinking: false,
				reasoning_effort: false,
				fast: true,
			},
		};
		vi.doMock("../src/model-discovery.js", async () => {
			const actual = await vi.importActual<typeof Discovery>("../src/model-discovery.js");
			return {
				...actual,
				discoverModels: vi.fn<typeof Discovery.discoverModels>(async (options = {}) => {
					await options.publish?.([], next, () => {
						actual.replaceCursorModelMetadata(next.issue ? [] : [fastMetadata], next);
					});
					return [];
				}),
			};
		});
		try {
			const load = async () => {
				vi.resetModules();
				return {
					binding: await import("../src/cursor-provider-binding.js"),
					discovery: await import("../src/model-discovery.js"),
				};
			};
			const bootstrap = createPiHarness();
			(await load()).binding.registerCursorProviderBinding(bootstrap)([], () => {});
			const provider = required(bootstrap._registered[0]?.provider);
			const refresh = () => refreshProvider(provider);
			await refresh();
			const session = createPiHarness();
			const seen: CursorServedCatalog[] = [];
			onTestFinished(async () => {
				await session.runSessionShutdown({ reason: "quit" });
			});
			const sessionMods = await load();
			sessionMods.binding.registerCursorProviderBinding(session)([], (provenance) => {
				seen.push(provenance);
			});
			next = liveCatalog;
			const wrapped = {
				...provider,
				streamSimple: () => {
					throw new Error("composed stream");
				},
			};
			const modelRegistry = await createRegistry({
				getProvider: () => wrapped,
				getRegisteredNativeProvider: () => provider,
				refresh: async () => {
					await refresh();
					return { aborted: false, errors: new Map() };
				},
			});
			await session.invokeEventWithContext(
				"session_start",
				{ type: "session_start", reason: "startup" },
				createExtensionTestContext({ modelRegistry }),
			);
			expect(seen).toEqual([missingKey, liveCatalog]);
			expect(sessionMods.discovery.getCursorModelMetadata("live-fast-model")?.supportsFast).toBe(true);
			sessionMods.discovery.invalidateCursorModelMetadataForCredential(fingerprintApiKey("other-key"));
			expect(sessionMods.discovery.getCursorModelMetadata("live-fast-model")).toBeUndefined();
			await session.runSessionShutdown({ reason: "quit" });
			next = { source: "bundled", issue: { reason: "cache-only", message: "after shutdown" } };
			await refresh();
			expect(seen).toHaveLength(2);
			const disposedSession = createPiHarness();
			const disposedSeen: CursorServedCatalog[] = [];
			onTestFinished(async () => {
				await disposedSession.runSessionShutdown({ reason: "quit" });
			});
			let disposeProbe = false;
			Object.assign(disposedSession, {
				getSessionName: () => {
					if (disposeProbe) {
						throw new Error("This extension ctx is stale after session replacement or reload.");
					}
					return "disposed";
				},
			});
			(await load()).binding.registerCursorProviderBinding(disposedSession)([], (provenance) => {
				disposedSeen.push(provenance);
			});
			next = liveCatalog;
			await disposedSession.invokeEventWithContext(
				"session_start",
				{ type: "session_start", reason: "startup" },
				createExtensionTestContext({ modelRegistry }),
			);
			const beforeDispose = disposedSeen.length;
			disposeProbe = true;
			next = { source: "bundled", issue: { reason: "cache-only", message: "after dispose" } };
			await refresh();
			expect(disposedSeen).toHaveLength(beforeDispose);
		} finally {
			vi.doUnmock("../src/model-discovery.js");
			vi.resetModules();
		}
	});

	it("follows a native provider that replaces the registration after session_start", async () => {
		const ownStartup: CursorModelCatalogProvenance = {
			source: "bundled",
			issue: { reason: "missing-api-key", message: "own startup" },
		};
		let next: CursorModelCatalogProvenance = ownStartup;
		vi.doMock("../src/model-discovery.js", async () => {
			const actual = await vi.importActual<typeof Discovery>("../src/model-discovery.js");
			return {
				...actual,
				discoverModels: vi.fn<typeof Discovery.discoverModels>(async (options = {}) => {
					await options.publish?.([], next, () => {});
					return [];
				}),
			};
		});
		try {
			const load = async () => {
				vi.resetModules();
				return await import("../src/cursor-provider-binding.js");
			};
			const slot: { provider: ReturnType<typeof createPiHarness>["_registered"][number]["provider"] } = {
				provider: undefined,
			};
			const refreshCurrent = () => refreshProvider(required(slot.provider));
			const modelRegistry = await createRegistry({
				getProvider: () =>
					slot.provider && { ...slot.provider, streamSimple: () => createAssistantMessageEventStream() },
				getRegisteredNativeProvider: () => slot.provider,
				refresh: async () => ({ aborted: false, errors: new Map() }),
			});
			const started = createPiHarness();
			const seen: CursorServedCatalog[] = [];
			onTestFinished(async () => {
				await started.runSessionShutdown({ reason: "quit" });
			});
			(await load()).registerCursorProviderBinding(started)([], (provenance) => {
				seen.push(provenance);
			});
			slot.provider = required(started._registered[0]).provider;
			await refreshCurrent();
			await started.invokeEventWithContext(
				"session_start",
				{ type: "session_start", reason: "startup" },
				createExtensionTestContext({ modelRegistry }),
			);
			expect(seen).toEqual([ownStartup]);
			const replacement = createPiHarness();
			(await load()).registerCursorProviderBinding(replacement)([], () => {});
			slot.provider = required(replacement._registered[0]).provider;
			next = liveCatalog;
			await refreshCurrent();
			expect(seen).toEqual([ownStartup, liveCatalog]);
		} finally {
			vi.doUnmock("../src/model-discovery.js");
			vi.resetModules();
		}
	});

	it("hands provider registration and its published catalog to a live shared-runtime sibling on shutdown without touching independent runtimes", async () => {
		const makeDef = (id: string) => ({
			id,
			name: id,
			reasoning: false,
			input: ["text"] satisfies ("text" | "image")[],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128000,
			maxTokens: 16384,
		});
		const makeMeta = (piModelId: string, baseModelId = piModelId, selectionModelId = piModelId) => ({
			piModelId,
			baseModelId,
			selectionModelId,
			displayName: piModelId,
			defaultParams: [],
			contextWindow: 128000,
			supportsFast: false,
			defaultFast: false,
			supportsReasoning: false,
			parameterIds: {
				context: false,
				reasoning: false,
				effort: false,
				thinking: false,
				reasoning_effort: false,
				fast: false,
			},
		});
		let nextDefs = [makeDef("b-model"), makeDef("b-alias")];
		let nextMeta = [makeMeta("b-model"), makeMeta("b-alias", "b-model", "b-model:fast")];
		let next: CursorModelCatalogProvenance = liveCatalog;
		vi.doMock("../src/model-discovery.js", async () => {
			const actual = await vi.importActual<typeof Discovery>("../src/model-discovery.js");
			return {
				...actual,
				discoverModels: vi.fn<typeof Discovery.discoverModels>(async (options = {}) => {
					await options.publish?.(nextDefs, next, () => {}, nextMeta);
					return nextDefs;
				}),
			};
		});
		try {
			const load = async () => {
				vi.resetModules();
				return await import("../src/cursor-provider-binding.js");
			};
			const sharedSlot: { provider: ReturnType<typeof createPiHarness>["_registered"][number]["provider"] } = {
				provider: undefined,
			};
			const independentSlot: { provider: ReturnType<typeof createPiHarness>["_registered"][number]["provider"] } = {
				provider: undefined,
			};
			const makeRegistry = (slot: typeof sharedSlot) =>
				createRegistry({
					getProviderAuth: async () => undefined,
					getRegisteredNativeProvider: () => slot.provider,
					refresh: async () => ({ aborted: false, errors: new Map() }),
				});
			const wireRegistration = (harness: ReturnType<typeof createPiHarness>, slot: typeof sharedSlot) => {
				const original = harness.registerProvider.bind(harness);
				harness.registerProvider = (provider: Provider | string, config?: ProviderConfig) => {
					if (typeof provider === "string") {
						original(provider, required(config));
					} else {
						original(provider);
					}
					slot.provider = harness._registered.at(-1)?.provider;
				};
			};
			const survivor = createPiHarness();
			const survivorSeen: CursorServedCatalog[] = [];
			wireRegistration(survivor, sharedSlot);
			onTestFinished(async () => {
				await survivor.runSessionShutdown({ reason: "quit" });
			});
			(await load()).registerCursorProviderBinding(survivor)(
				[makeDef("a-model")],
				(provenance) => {
					survivorSeen.push(provenance);
				},
				[makeMeta("a-model")],
			);
			const survivorProvider = required(sharedSlot.provider);
			await survivor.invokeEventWithContext(
				"session_start",
				{ type: "session_start", reason: "startup" },
				createExtensionTestContext({ modelRegistry: await makeRegistry(sharedSlot) }),
			);

			const independent = createPiHarness();
			wireRegistration(independent, independentSlot);
			onTestFinished(async () => {
				await independent.runSessionShutdown({ reason: "quit" });
			});
			(await load()).registerCursorProviderBinding(independent)([makeDef("independent-model")], () => {});
			const independentRegistrations = independent._registered.length;
			await independent.invokeEventWithContext(
				"session_start",
				{ type: "session_start", reason: "startup" },
				createExtensionTestContext({ modelRegistry: await makeRegistry(independentSlot) }),
			);

			const closing = createPiHarness();
			onTestFinished(() => closing.runSessionShutdown({ reason: "quit" }));
			wireRegistration(closing, sharedSlot);
			(await load()).registerCursorProviderBinding(closing)([makeDef("b-initial")], () => {});
			await closing.invokeEventWithContext(
				"session_start",
				{ type: "session_start", reason: "startup" },
				createExtensionTestContext({ modelRegistry: await makeRegistry(sharedSlot) }),
			);
			expect(sharedSlot.provider).not.toBe(survivorProvider);
			await refreshProvider(required(sharedSlot.provider));
			expect(
				required(sharedSlot.provider)
					.getModels()
					.map((m) => m.id),
			).toContain("b-model");

			// Immediately after B shuts down (before any new refresh), A takes over
			// with B's last published models and alias filter intact.
			await closing.runSessionShutdown({ reason: "quit" });
			expect(sharedSlot.provider).toBe(survivorProvider);
			expect(independent._registered).toHaveLength(independentRegistrations);
			const handedOffProvider = required(sharedSlot.provider);
			const handedOffRows = handedOffProvider.getModels();
			if (!handedOffProvider.filterModels) {
				throw new Error("Missing provider filterModels");
			}
			expect(handedOffRows.map((m) => m.id)).toContain("b-model");
			expect(handedOffRows.map((m) => m.id)).toContain("b-alias");
			expect(handedOffRows.map((m) => m.id)).not.toContain("a-model");
			expect(handedOffProvider.filterModels(handedOffRows, undefined).map((m) => m.id)).toContain("b-model");
			expect(handedOffProvider.filterModels(handedOffRows, undefined).map((m) => m.id)).not.toContain("b-alias");

			nextDefs = [makeDef("after-handoff")];
			nextMeta = [makeMeta("after-handoff")];
			next = { source: "cache", keyFingerprint: liveCatalog.keyFingerprint };
			await refreshProvider(required(sharedSlot.provider));
			expect(
				required(sharedSlot.provider)
					.getModels()
					.map((m) => m.id),
			).toContain("after-handoff");
			expect(survivorSeen.at(-1)).toEqual(next);
		} finally {
			vi.doUnmock("../src/model-discovery.js");
			vi.resetModules();
		}
	});

	it.each(["live", "cache"] as const)(
		"keeps a published %s catalog when an unstarted provider is refreshed offline without a key",
		async (source) => {
			vi.stubEnv("CURSOR_API_KEY", undefined);
			const { keyFingerprint } = liveCatalog;
			const discover = vi.fn<typeof Discovery.discoverModels>(async (options = {}) => {
				await options.publish?.(
					[],
					options.allowNetwork === false
						? { source: "bundled", issue: { reason: "missing-api-key", message: "no key" } }
						: { source, keyFingerprint },
					() => {},
				);
				return [];
			});
			vi.doMock("../src/model-discovery.js", async () => {
				const actual = await vi.importActual<typeof Discovery>("../src/model-discovery.js");
				return { ...actual, discoverModels: discover };
			});
			try {
				vi.resetModules();
				const { registerCursorProviderBinding: register } = await import("../src/cursor-provider-binding.js");
				const bootstrap = createPiHarness();
				const seen: CursorServedCatalog[] = [];
				register(bootstrap)([], (provenance) => {
					seen.push(provenance);
				});
				const provider = required(bootstrap._registered[0]?.provider);
				// A forced refresh fetches live; an ordinary one can serve the fresh matching cache.
				await refreshProvider(provider, {
					force: source === "live",
					credential: { type: "api_key", key: "live-key" },
				});
				await refreshProvider(provider, { allowNetwork: false });
				expect(discover).toHaveBeenCalledTimes(1);
				// The kept catalog is republished, not fetched again.
				expect(seen).toEqual([
					{ source, keyFingerprint },
					{ source: "cache", keyFingerprint },
				]);
				vi.stubEnv("PI_CURSOR_TEAM_ID", "42");
				await refreshProvider(provider, { allowNetwork: false });
				expect(discover).toHaveBeenCalledTimes(2);
				expect(discover.mock.calls.at(-1)?.[0]).toHaveProperty("teamId", 42);
				expect(seen.at(-1)?.source).toBe("bundled");
			} finally {
				vi.unstubAllEnvs();
				vi.doUnmock("../src/model-discovery.js");
				vi.resetModules();
			}
		},
	);
});
