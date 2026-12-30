import { asRecord } from "../src/cursor-record-utils.js";
import { required } from "./helpers/required.js";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, afterEach, beforeEach, expect, it, vi } from "vitest";
import { type Api, type Model, InMemoryCredentialStore, InMemoryModelsStore } from "@earendil-works/pi-ai";
import {
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	ModelRegistry,
	resolveCliModel,
	resolveModelScopeWithDiagnostics,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createExtensionRegistrationPi } from "./helpers/pi-harness.js";
import { processState } from "../shared/cursor-process-state.mjs";
import extension from "../src/index.js";
import { __testUtils as outputFilterTestUtils } from "../src/cursor-sdk-output-filter.js";
import * as sdkRuntime from "../src/cursor-sdk-runtime.js";
import {
	buildCursorModelSelection,
	getCursorModelMetadata,
	invalidateCursorModelMetadataForCredential,
	type CursorModelFallbackIssue,
	type CursorModelMetadata,
} from "../src/model-discovery.js";
import { fingerprintApiKey, saveModelListCache } from "../src/model-list-cache.js";

// Only external Cursor catalog data is substituted. Auth, composition,
// publication and the actual extension factory execute their real owners.
import type { Cursor } from "@cursor/sdk";
const list = vi.hoisted(() => vi.fn<typeof Cursor.models.list>());
vi.mock("@cursor/sdk", () => ({ Cursor: { models: { list } } }));
const item = (id: string) => ({ id, displayName: id });
const login = (runtime: ModelRuntime, key: string) =>
	runtime.login("cursor", "api_key", { prompt: async () => key, notify() {} });

let root: string;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "cursor-native-auth-"));
	vi.stubEnv("PI_CODING_AGENT_DIR", root);
	vi.stubEnv("CURSOR_API_KEY", undefined);
	vi.stubEnv("PI_CURSOR_SDK_DISABLE_MODEL_CACHE", undefined);
	vi.stubEnv("PI_CURSOR_HIDE_MODELS_WHEN_LOGGED_OUT", "1");
	vi.stubEnv("PI_CURSOR_MODEL_ALIASES", undefined);
	list.mockReset();
});
afterEach(() => {
	outputFilterTestUtils.resetProcessOutputFilter();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

async function fixture(
	configKey?: string,
	startSession = true,
	credentials = new InMemoryCredentialStore(),
	modelsStore?: InMemoryModelsStore,
) {
	const modelsPath = join(root, "models.json");
	if (configKey !== undefined && configKey !== "") {
		writeFileSync(modelsPath, JSON.stringify({ providers: { cursor: { apiKey: configKey } } }));
	}
	// Keep auth/catalog cases independent of the host's file-backed refresh admission.
	const runtime = await ModelRuntime.create({
		credentials,
		...(modelsStore && { modelsStore }),
		modelsPath: configKey !== undefined && configKey !== "" ? modelsPath : null,
		refreshOnCreate: false,
		allowModelNetwork: false,
	});
	const registry = new ModelRegistry(runtime);
	const pi = createExtensionRegistrationPi();
	pi.registerProvider = registry.registerProvider.bind(registry);
	await extension(pi);
	const notify = vi.fn<(message: string, type?: "info" | "warning" | "error") => void>();
	if (startSession) {
		await pi.runSessionStart({ modelRegistry: registry, hasUI: true, ui: { notify } });
	}
	return { runtime, registry, credentials, pi, notify, modelsPath };
}

it("hides only unauthenticated availability, retaining known CLI selection and native login", async () => {
	const { runtime, pi } = await fixture();
	try {
		expect(await runtime.getAvailable("cursor")).toEqual([]);
		expect(resolveCliModel({ cliProvider: "cursor", cliModel: "grok-4.6", modelRuntime: runtime }).model?.id).toBe(
			"grok-4.6",
		);
		expect(typeof runtime.getProvider("cursor")?.auth.apiKey?.login).toBe("function");
		await runtime.setRuntimeApiKey("cursor", "synthetic-runtime");
		expect((await runtime.getAvailable("cursor")).length).toBeGreaterThan(0);
	} finally {
		await pi.runSessionShutdown();
	}
});

it("real same-session login/rotation/logout updates cached metadata with zero catalog calls", async () => {
	const { runtime, pi, credentials, registry } = await fixture();
	const load = vi.spyOn(sdkRuntime, "loadCursorSdk");
	saveModelListCache(fingerprintApiKey("synthetic-login"), [
		{
			...item("native-cached"),
			aliases: ["native-alias"],
			variants: [{ displayName: "default", params: [{ id: "opaque", value: "retained" }] }],
		},
	]);
	const expired = required(asRecord(JSON.parse(readFileSync(join(root, "cursor-sdk-model-list.json"), "utf8"))));
	expired["fetchedAt"] = 1;
	writeFileSync(join(root, "cursor-sdk-model-list.json"), JSON.stringify(expired));
	try {
		await login(runtime, "synthetic-login");
		await registry.refresh({ providers: ["cursor"], allowNetwork: false, force: true });
		expect(runtime.getModel("cursor", "native-alias")?.id).toBe("native-alias");
		expect((await runtime.getAvailable("cursor")).map((m) => m.id)).toEqual(["native-cached"]);
		expect(buildCursorModelSelection("native-alias", "off")).toEqual({
			id: "native-alias",
			params: [{ id: "opaque", value: "retained" }],
		});
		expect(await credentials.read("cursor")).toMatchObject({ type: "api_key", key: "synthetic-login" });
		await login(runtime, "synthetic-rotated");
		expect(runtime.getModels("cursor").some((m) => m.id === "grok-4.6")).toBe(true);
		expect(getCursorModelMetadata("native-alias")).toBeUndefined();
		await runtime.logout("cursor");
		expect(await credentials.read("cursor")).toBeUndefined();
		expect(await runtime.getAvailable("cursor")).toEqual([]);
		expect(existsSync(join(root, "cursor-sdk-model-list.json"))).toBe(false);
		expect(load).not.toHaveBeenCalled();
		expect(list).not.toHaveBeenCalled();
	} finally {
		await pi.runSessionShutdown();
	}
});

it("keeps Pi usable on invalid billing settings without reading the default catalog or calling Cursor", async () => {
	const apiKey = "synthetic-shared";
	vi.stubEnv("CURSOR_API_KEY", apiKey);
	vi.stubEnv("PI_CURSOR_TEAM_ID", "bad");
	saveModelListCache(fingerprintApiKey(apiKey), [item("default-team")]);
	const { registry, pi, runtime, notify } = await fixture();
	try {
		expect(runtime.getModels("cursor").some((model) => model.id === "grok-4.6")).toBe(true);
		expect(getCursorModelMetadata("default-team")).toBeUndefined();
		await pi.runCommand("cursor-refresh-models", "", { modelRegistry: registry, hasUI: true, ui: { notify } });
		expect(notify).toHaveBeenCalledWith(expect.stringMatching(/PI_CURSOR_TEAM_ID.*positive safe integer/), "warning");
		expect(list).not.toHaveBeenCalled();
		vi.stubEnv("PI_CURSOR_TEAM_ID", "42");
		list.mockResolvedValueOnce([item("fixed-team")]);
		await registry.refresh({ providers: ["cursor"], allowNetwork: true, force: true });
		expect(list.mock.calls).toStrictEqual([[{ apiKey, teamId: 42 }]]);
		expect(getCursorModelMetadata("fixed-team")).toBeDefined();
	} finally {
		await pi.runSessionShutdown();
	}
});

it("scopes startup, cache-only and live catalogs to the personal team with the same key", async () => {
	const apiKey = "synthetic-shared";
	vi.stubEnv("CURSOR_API_KEY", apiKey);
	writeFileSync(join(root, "cursor-sdk.json"), JSON.stringify({ teamId: 41 }));
	saveModelListCache(fingerprintApiKey(apiKey, 41), [item("first-team")]);
	const { registry, pi, runtime } = await fixture(undefined, false);
	try {
		expect(getCursorModelMetadata("first-team")).toBeDefined();
		await pi.runSessionStart({ modelRegistry: registry });
		vi.stubEnv("PI_CURSOR_TEAM_ID", "42");
		await registry.refresh({ providers: ["cursor"], allowNetwork: false });
		expect(runtime.getModels("cursor").some((model) => model.id === "first-team")).toBe(false);
		expect(getCursorModelMetadata("first-team")).toBeUndefined();
		expect(list).not.toHaveBeenCalled();
		list.mockResolvedValueOnce([item("second-team")]);
		await registry.refresh({ providers: ["cursor"], allowNetwork: true, force: true });
		expect(list.mock.calls).toStrictEqual([[{ apiKey, teamId: 42 }]]);
		invalidateCursorModelMetadataForCredential(fingerprintApiKey(apiKey, 42), 42);
		expect(getCursorModelMetadata("second-team")).toBeDefined();
		invalidateCursorModelMetadataForCredential(fingerprintApiKey("another-key", 42), 42);
		expect(getCursorModelMetadata("second-team")).toBeUndefined();
	} finally {
		await pi.runSessionShutdown();
	}
});

it("publishes the authenticated startup cache before warning about the initial fallback", async () => {
	const credentials = new InMemoryCredentialStore();
	await credentials.modify("cursor", async () => ({ type: "api_key", key: "synthetic-startup" }));
	saveModelListCache(fingerprintApiKey("synthetic-startup"), [item("startup-cached")]);
	const { registry, pi, notify, runtime } = await fixture(undefined, false, credentials);
	try {
		await pi.runSessionStart({ modelRegistry: registry, hasUI: true, ui: { notify } });
		expect((await runtime.getAvailable("cursor")).map((model) => model.id)).toEqual(["startup-cached"]);
		expect(notify).not.toHaveBeenCalled();
		expect(list).not.toHaveBeenCalled();
	} finally {
		await pi.runSessionShutdown();
	}
});

it("default no-auth fallback remains available and unresolved stored placeholders do not fake opt-in auth", async () => {
	vi.stubEnv("PI_CURSOR_HIDE_MODELS_WHEN_LOGGED_OUT", undefined);
	const { runtime, pi, credentials, registry } = await fixture();
	try {
		expect((await runtime.getAvailable("cursor")).length).toBeGreaterThan(0);
		vi.stubEnv("PI_CURSOR_HIDE_MODELS_WHEN_LOGGED_OUT", "1");
		await credentials.modify("cursor", async () => ({
			type: "api_key",
			key: "pi-cursor-sdk-cursor-api-key-placeholder",
		}));
		await registry.refresh({ providers: ["cursor"], allowNetwork: false });
		expect(await runtime.getAvailable("cursor")).toEqual([]);
		expect(await registry.getProviderAuth("cursor")).toBeUndefined();
	} finally {
		await pi.runSessionShutdown();
	}
});

it.each([false, true])(
	"credential key/provider env/ambient precedence reaches catalog before native registry capture=%s",
	async (beforeSessionStart) => {
		vi.stubEnv("CURSOR_API_KEY", "synthetic-ambient");
		const { runtime, registry, credentials, pi } = await fixture(undefined, !beforeSessionStart);
		try {
			for (const [key, providerEnv, expected] of [
				["synthetic-stored", "synthetic-provider-env", "synthetic-stored"],
				["pi-cursor-sdk-cursor-api-key-placeholder", "synthetic-provider-env", "synthetic-provider-env"],
				[undefined, "synthetic-provider-env", "synthetic-provider-env"],
				[undefined, "$CURSOR_API_KEY", "synthetic-ambient"],
			] as const) {
				await credentials.modify("cursor", async () => ({
					type: "api_key",
					...(key !== undefined && { key }),
					env: { CURSOR_API_KEY: providerEnv },
				}));
				await registry.refresh({ providers: ["cursor"], allowNetwork: false });
				expect((await registry.getProviderAuth("cursor"))?.auth.apiKey).toBe(expected);
				expect((await runtime.getAvailable("cursor")).length).toBeGreaterThan(0);
				expect(list).not.toHaveBeenCalled();
				list.mockResolvedValueOnce([item("precedence-catalog")]);
				await registry.refresh({ providers: ["cursor"], allowNetwork: true, force: true });
				expect(list).toHaveBeenCalledExactlyOnceWith({ apiKey: expected });
				expect((await runtime.getAvailable("cursor")).map((m) => m.id)).toEqual(["precedence-catalog"]);
				list.mockClear();
			}
		} finally {
			await pi.runSessionShutdown();
		}
	},
);

it.each(["ambient", "config", "runtime"] as const)(
	"stored removal preserves surviving effective %s auth and matching cache",
	async (source) => {
		const key = `synthetic-${source}`;
		if (source === "ambient") {
			vi.stubEnv("CURSOR_API_KEY", key);
		}
		const load = vi.spyOn(sdkRuntime, "loadCursorSdk");
		const { runtime, registry, pi, credentials } = await fixture(source === "config" ? key : undefined);
		try {
			await login(runtime, "synthetic-stored");
			if (source === "runtime") {
				await runtime.setRuntimeApiKey("cursor", key);
			}
			saveModelListCache(fingerprintApiKey(key), [item("surviving-catalog")]);
			const bytes = readFileSync(join(root, "cursor-sdk-model-list.json"));
			// Native logout also removes runtime overrides. A backing-store removal
			// does not: refresh must respect the still-effective runtime overlay.
			if (source === "runtime") {
				await credentials.delete("cursor");
				await registry.refresh({ providers: ["cursor"], allowNetwork: false });
			} else {
				await runtime.logout("cursor");
			}
			expect((await registry.getProviderAuth("cursor"))?.auth.apiKey).toBe(key);
			expect((await runtime.getAvailable("cursor")).map((m) => m.id)).toEqual(["surviving-catalog"]);
			expect(readFileSync(join(root, "cursor-sdk-model-list.json"))).toEqual(bytes);
			expect(load).not.toHaveBeenCalled();
			expect(list).not.toHaveBeenCalled();
		} finally {
			await pi.runSessionShutdown();
		}
	},
);

it("composed config precedes ambient; runtime removal restores stored; same-session config/env changes refresh cache-only", async () => {
	vi.stubEnv("CURSOR_API_KEY", "synthetic-ambient");
	const { runtime, registry, pi, modelsPath } = await fixture("synthetic-config");
	try {
		expect((await registry.getProviderAuth("cursor"))?.auth.apiKey).toBe("synthetic-config");
		await login(runtime, "synthetic-stored");
		await runtime.setRuntimeApiKey("cursor", "synthetic-runtime");
		expect((await registry.getProviderAuth("cursor"))?.auth.apiKey).toBe("synthetic-runtime");
		await runtime.removeRuntimeApiKey("cursor");
		expect((await registry.getProviderAuth("cursor"))?.auth.apiKey).toBe("synthetic-stored");
		await runtime.setRuntimeApiKey("cursor", "synthetic-runtime-logout");
		await runtime.logout("cursor");
		expect((await registry.getProviderAuth("cursor"))?.auth.apiKey).toBe("synthetic-config");
		writeFileSync(modelsPath, JSON.stringify({ providers: { cursor: { apiKey: "synthetic-new-config" } } }));
		saveModelListCache(fingerprintApiKey("synthetic-new-config"), [item("new-config")]);
		await registry.refresh({ providers: ["cursor"], allowNetwork: false });
		expect((await runtime.getAvailable("cursor")).map((m) => m.id)).toEqual(["new-config"]);
		writeFileSync(modelsPath, JSON.stringify({ providers: {} }));
		vi.stubEnv("CURSOR_API_KEY", "synthetic-new-env");
		saveModelListCache(fingerprintApiKey("synthetic-new-env"), [item("new-env")]);
		await registry.refresh({ providers: ["cursor"], allowNetwork: false });
		expect((await runtime.getAvailable("cursor")).map((m) => m.id)).toEqual(["new-env"]);
		expect(list).not.toHaveBeenCalled();
	} finally {
		await pi.runSessionShutdown();
	}
});

it.each(["cancel", "rotation", "superseded", "shutdown"] as const)(
	"%s prevents cancellation-ignorant late catalog from mutating models/metadata/cache/warning or being reported as live",
	async (cause) => {
		const { runtime, registry, pi, notify } = await fixture();
		try {
			await login(runtime, "synthetic-current");
			list.mockResolvedValueOnce([item("current")]);
			await registry.refresh({ providers: ["cursor"], allowNetwork: true, force: true });
			const entered = Promise.withResolvers<undefined>();
			const gate = Promise.withResolvers<undefined>();
			list.mockImplementationOnce(async () => {
				entered.resolve(undefined);
				await gate.promise;
				return [item("deliberately-late")];
			});
			const controller = new AbortController();
			const reported = vi.fn<(message: string, type?: "info" | "warning" | "error") => void>();
			const pending = pi.runCommand("cursor-refresh-models", "", {
				modelRegistry: registry,
				hasUI: true,
				ui: { notify: reported },
				signal: controller.signal,
			});
			await entered.promise;
			if (cause === "rotation") {
				await login(runtime, "synthetic-replacement");
			}
			// Same key: a sibling session start, credential sync or provider registration republishes the matching cache.
			else if (cause === "superseded") {
				await registry.refresh({ providers: ["cursor"], allowNetwork: false });
			} else if (cause === "shutdown") {
				await pi.runSessionShutdown();
			} else {
				controller.abort();
			}
			const ids = runtime.getModels("cursor").map((m) => m.id);
			const bytes = readFileSync(join(root, "cursor-sdk-model-list.json"));
			notify.mockClear();
			gate.resolve(undefined);
			await pending;
			// Rotation's cache-only fallback can publish before or after the command reads the catalog.
			const onRotation: unknown = expect.stringMatching(
				/^Cursor model catalog refresh did not (use|confirm) a live catalog/,
			);
			const stale =
				cause === "rotation"
					? onRotation
					: "Cursor model catalog refresh did not confirm a live catalog. Run /cursor-refresh-models to retry.";
			expect(reported).toHaveBeenCalledExactlyOnceWith(
				cause === "cancel" ? "Cursor model catalog refresh was cancelled." : stale,
				"warning",
			);
			await new Promise<void>((resolve) => {
				setImmediate(resolve);
			});
			expect(runtime.getModels("cursor").map((m) => m.id)).toEqual(ids);
			expect(getCursorModelMetadata("deliberately-late")).toBeUndefined();
			expect(readFileSync(join(root, "cursor-sdk-model-list.json"))).toEqual(bytes);
			if (cause !== "shutdown") {
				await pi.runTurnStart({ modelRegistry: registry, hasUI: true, ui: { notify } });
			}
			if (cause !== "rotation") {
				assert.strictEqual(notify.mock.calls.length, 0);
			}
		} finally {
			await pi.runSessionShutdown();
		}
	},
);

it.each([undefined, "42"])(
	"older v1 publications replace live status without importing unkeyed metadata (team %s)",
	async (team) => {
		vi.stubEnv("PI_CURSOR_TEAM_ID", team);
		const { registry, pi, notify } = await fixture("synthetic-current");
		try {
			const ctx = { modelRegistry: registry, hasUI: true, ui: { notify } };
			const refresh = () => pi.runCommand("cursor-refresh-models", "", ctx);
			list.mockResolvedValueOnce([item("current")]);
			await refresh();
			expect(notify).toHaveBeenCalledWith("Cursor model catalog refreshed with 1 model.", "info");
			notify.mockClear();

			// v0.5.31 delivers (issue, metadata) to subscribers following its raw native stream.
			type Subscriber = {
				servingStream: () => object | undefined;
				listener: (
					issue: CursorModelFallbackIssue | undefined,
					metadata: CursorModelMetadata[],
					provenance?: { source: "live" },
				) => void;
			};
			const subscribers = processState(
				"pi-cursor-sdk.provider-catalog-subscribers.v1",
				() => new Set<WeakRef<Subscriber>>(),
				(value): value is Set<WeakRef<Subscriber>> => value instanceof Set,
			);
			const provider = required(registry.getRegisteredNativeProvider("cursor"));
			const streamSimple = provider.streamSimple.bind(provider);
			const metadata = [{ ...required(getCursorModelMetadata("current")), piModelId: "unkeyed" }];
			const publication: { issue?: CursorModelFallbackIssue } = {};
			let reportsLive = false;
			const registrationRefresh = Promise.withResolvers<undefined>();
			registry.registerProvider({
				...provider,
				streamSimple,
				async refreshModels(context) {
					if (!context.allowNetwork) {
						registrationRefresh.resolve(undefined);
						return;
					}
					await context.publish({
						update: () => {
							for (const reference of subscribers) {
								const candidate = reference.deref();
								if (candidate?.servingStream() !== streamSimple) {
									continue;
								}
								if (reportsLive) {
									candidate.listener(undefined, metadata, { source: "live" });
								} else {
									candidate.listener(publication.issue, metadata);
								}
							}
						},
					});
				},
			});
			await registrationRefresh.promise;
			await refresh();
			expect(notify).toHaveBeenCalledExactlyOnceWith(
				expect.stringMatching(/freshness.*unknown.*update.*reload/i),
				"warning",
			);
			expect(getCursorModelMetadata("unkeyed")).toBeUndefined();
			expect(getCursorModelMetadata("current")).toBeDefined();
			invalidateCursorModelMetadataForCredential(fingerprintApiKey("rotated"));
			expect(getCursorModelMetadata("current")).toBeUndefined();
			notify.mockClear();
			publication.issue = { reason: "discovery-failed", message: "The serving host could not reach Cursor." };
			await refresh();
			expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(publication.issue.message), "warning");
			// v0.5.62 reports live results but only fetches the default team's catalog.
			notify.mockClear();
			reportsLive = true;
			await refresh();
			const unknownFreshness: unknown = expect.stringMatching(/freshness.*unknown.*update.*reload/i);
			expect(notify.mock.calls).toEqual(
				team === undefined
					? [["Cursor model catalog refreshed with 1 model.", "info"]]
					: [[unknownFreshness, "warning"]],
			);
			expect(getCursorModelMetadata("unkeyed")).toBeUndefined();
			expect(list).toHaveBeenCalledTimes(1);
		} finally {
			await pi.runSessionShutdown();
		}
	},
);

it("does not report a prior live catalog as freshly refreshed when a later refresh finishes without publishing", async () => {
	const { runtime, registry, pi, notify } = await fixture();
	try {
		await login(runtime, "synthetic-current");
		notify.mockClear();
		const ctx = { modelRegistry: registry, hasUI: true, ui: { notify } };
		list.mockResolvedValueOnce([item("current")]);
		await pi.runCommand("cursor-refresh-models", "", ctx);
		expect(notify).toHaveBeenCalledExactlyOnceWith("Cursor model catalog refreshed with 1 model.", "info");
		notify.mockClear();

		const provider = required(registry.getRegisteredNativeProvider("cursor"));
		const registrationRefresh = Promise.withResolvers<undefined>();
		const enteredNetworkRefresh = Promise.withResolvers<undefined>();
		registry.registerProvider({
			...provider,
			async refreshModels(context) {
				if (!context.allowNetwork) {
					registrationRefresh.resolve(undefined);
					return;
				}
				// Simulate a refresh superseded by a concurrent cache-only pass before it can publish.
				enteredNetworkRefresh.resolve(undefined);
				await new Promise<void>((resolve) => {
					context.signal.addEventListener("abort", () => resolve(), { once: true });
				});
			},
		});
		await registrationRefresh.promise;

		const pending = pi.runCommand("cursor-refresh-models", "", ctx);
		await enteredNetworkRefresh.promise;
		await registry.refresh({ providers: ["cursor"], allowNetwork: false });
		await pending;
		expect(notify).toHaveBeenCalledExactlyOnceWith(
			"Cursor model catalog refresh did not confirm a live catalog. Run /cursor-refresh-models to retry.",
			"warning",
		);
	} finally {
		await pi.runSessionShutdown();
	}
});

it.each([
	{
		issue: { reason: "cache-only", message: "Host is using its offline catalog." },
		provenance: undefined,
		expected: /offline catalog/,
	},
	{ issue: undefined, provenance: undefined, expected: /freshness.*unknown.*update.*reload/i },
	{ issue: undefined, provenance: { source: "cache" }, expected: /did not confirm a live catalog/ },
])(
	"reads a published v1 startup channel without prompting to update on startup: $expected",
	async ({ issue, provenance, expected }) => {
		const { registry, pi, notify } = await fixture(undefined, false);
		try {
			const provider = required(registry.getRegisteredNativeProvider("cursor"));
			const streamSimple = provider.streamSimple.bind(provider);
			const channels = processState(
				"pi-cursor-sdk.provider-catalog-channels.v1",
				() => new WeakMap<object, object>(),
				(value): value is WeakMap<object, object> => value instanceof WeakMap,
			);
			const model = required(provider.getModels()[0]);
			const metadata = [{ ...required(getCursorModelMetadata(model.id)), piModelId: "unkeyed" }];
			channels.set(streamSimple, { published: true, issue, metadata, provenance });
			registry.registerProvider({ ...provider, streamSimple, async refreshModels() {} });
			const ctx = { modelRegistry: registry, model, hasUI: true, ui: { notify } };
			await pi.runSessionStart(ctx);
			expect(notify.mock.calls).toEqual(issue ? [[issue.message, "warning"]] : []);
			expect(getCursorModelMetadata("unkeyed")).toBeUndefined();
			notify.mockClear();
			await pi.runCommand("cursor-refresh-models", "", ctx);
			expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(expected), "warning");
			expect(list).not.toHaveBeenCalled();
		} finally {
			await pi.runSessionShutdown();
		}
	},
);

it("accepted recovery replaces warning state and logout cleanup leaves user-managed links intact", async () => {
	const { runtime, registry, pi, notify } = await fixture();
	try {
		await login(runtime, "synthetic-recovery");
		list.mockResolvedValueOnce([item("recovered")]);
		await pi.runCommand("cursor-refresh-models", "", { modelRegistry: registry, hasUI: true, ui: { notify } });
		expect(notify).toHaveBeenCalledWith("Cursor model catalog refreshed with 1 model.", "info");
		notify.mockClear();
		await pi.runTurnStart({ modelRegistry: registry, hasUI: true, ui: { notify } });
		expect(notify).not.toHaveBeenCalled();
		const owned = join(root, "cursor-sdk-model-list.json");
		const userFile = join(root, "user-catalog.json");
		writeFileSync(userFile, readFileSync(owned));
		rmSync(owned);
		symlinkSync(userFile, owned);
		await runtime.logout("cursor");
		expect(existsSync(userFile)).toBe(true);
		expect(existsSync(owned)).toBe(true);
	} finally {
		await pi.runSessionShutdown();
	}
});

async function disposeSession(session: { dispose: () => void | Promise<void> }): Promise<void> {
	await session.dispose();
}
async function openSession(runtime: ModelRuntime, sessionManager: SessionManager, settingsManager: SettingsManager) {
	const resourceLoader = new DefaultResourceLoader({
		cwd: root,
		agentDir: root,
		settingsManager,
		noExtensions: true,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await resourceLoader.reload();
	return createAgentSession({
		cwd: root,
		agentDir: root,
		modelRuntime: runtime,
		resourceLoader,
		settingsManager,
		sessionManager,
		tools: [],
	});
}

it("keeps unavailable Router defaults exact but hidden until the active catalog restores them", async () => {
	const key = "synthetic-router";
	const router = (...values: string[]) => ({
		id: "auto-smart",
		displayName: "Auto",
		parameters: [{ id: "optimize_for", values: values.map((value) => ({ value })) }],
		variants: [{ displayName: "Auto Balance", isDefault: true, params: [{ id: "optimize_for", value: "balanced" }] }],
	});
	vi.stubEnv("CURSOR_API_KEY", key);
	vi.stubEnv("PI_CURSOR_MODEL_ALIASES", "1");
	saveModelListCache(fingerprintApiKey(key), [router("balanced", "new-mode")]);
	const store = new InMemoryModelsStore();
	const { runtime, registry, pi } = await fixture(undefined, true, undefined, store);
	try {
		const cost = "auto-smart@cost";
		expect((await runtime.getAvailable("cursor")).map((m) => m.id)).toEqual([
			"auto-smart",
			"auto-smart@balanced",
			"auto-smart@new-mode",
		]);
		expect(resolveCliModel({ cliModel: `cursor/${cost}`, modelRuntime: runtime }).model?.id).toBe(cost);
		const settings = SettingsManager.inMemory({ defaultProvider: "cursor", defaultModel: cost });
		const { session } = await openSession(runtime, SessionManager.inMemory(root), settings);
		try {
			expect(session.model?.id).toBe(cost);
			expect(() => buildCursorModelSelection(required(session.model).id, "off")).toThrow(
				/auto-smart@cost.*unavailable.*\/model/,
			);
			const selected = required(session.model);
			const hasApi = (model: typeof selected): model is Model<Api> => typeof model.api === "string";
			assert.isOk(hasApi(selected));
			const failed = await runtime.streamSimple(selected, { messages: [] }).result();
			expect(failed.stopReason).toBe("error");
			expect(failed.errorMessage).toMatch(/auto-smart@cost.*unavailable.*\/model/);
			expect(list).not.toHaveBeenCalled();
		} finally {
			await disposeSession(session);
		}

		list.mockResolvedValueOnce([router("cost", "balanced")]);
		await registry.refresh({ providers: ["cursor"], allowNetwork: true, force: true });
		expect((await runtime.getAvailable("cursor")).map((m) => m.id)).toEqual([
			"auto-smart",
			cost,
			"auto-smart@balanced",
		]);
		expect(buildCursorModelSelection(cost, "off")).toEqual({
			id: "auto-smart",
			params: [{ id: "optimize_for", value: "cost" }],
		});
		expect(runtime.getModel("cursor", "auto-smart@new-mode")?.id).toBe("auto-smart@new-mode");
		expect(() => buildCursorModelSelection("auto-smart@new-mode", "off")).toThrow(/unavailable/);
	} finally {
		await pi.runSessionShutdown();
	}

	const restarted = await fixture(undefined, true, undefined, store);
	try {
		expect(restarted.runtime.getModel("cursor", "auto-smart@new-mode")?.id).toBe("auto-smart@new-mode");
		expect((await restarted.runtime.getAvailable("cursor")).map((m) => m.id)).not.toContain("auto-smart@new-mode");
		expect(() => buildCursorModelSelection("auto-smart@new-mode", "off")).toThrow(/unavailable/);
	} finally {
		await restarted.pi.runSessionShutdown();
	}
});

it("filters SDK alias rows from getAvailable by default while keeping CLI and persisted session alias selection working", async () => {
	const { runtime, registry, pi } = await fixture();
	try {
		saveModelListCache(fingerprintApiKey("synthetic-alias-filter"), [
			{
				id: "native-canonical",
				displayName: "Native Canonical",
				aliases: ["native-zalias"],
				parameters: [
					{ id: "context", displayName: "Context", values: [{ value: "1m", displayName: "1M" }] },
					{
						id: "fast",
						displayName: "Fast",
						values: [
							{ value: "true", displayName: "True" },
							{ value: "false", displayName: "False" },
						],
					},
				],
				variants: [
					{
						displayName: "default",
						isDefault: true,
						params: [
							{ id: "context", value: "1m" },
							{ id: "fast", value: "false" },
						],
					},
				],
			},
		]);
		await login(runtime, "synthetic-alias-filter");
		await registry.refresh({ providers: ["cursor"], allowNetwork: false, force: true });

		expect((await runtime.getAvailable("cursor")).map((m) => m.id)).toEqual([
			"native-canonical@1m",
			"native-canonical@1m:fast",
			"native-canonical@1m:slow",
		]);
		expect(
			registry
				.getAvailable()
				.filter((m) => m.provider === "cursor")
				.map((m) => m.id),
		).toEqual(["native-canonical@1m", "native-canonical@1m:fast", "native-canonical@1m:slow"]);
		expect(
			(await resolveModelScopeWithDiagnostics(["cursor/*"], runtime)).scopedModels.map((entry) => entry.model.id),
		).toEqual(["native-canonical@1m", "native-canonical@1m:fast", "native-canonical@1m:slow"]);
		expect(
			resolveCliModel({ cliProvider: "cursor", cliModel: "native-zalias@1m", modelRuntime: runtime }).model?.id,
		).toBe("native-zalias@1m");

		const sessionManager = SessionManager.inMemory(root);
		sessionManager.appendMessage({ role: "user", content: "Saved alias session", timestamp: 1 });
		sessionManager.appendModelChange("cursor", "native-zalias@1m");
		const { session, modelFallbackMessage } = await openSession(runtime, sessionManager, SettingsManager.inMemory());
		expect(modelFallbackMessage).toBeUndefined();
		expect(session.model?.id).toBe("native-zalias@1m");
		await disposeSession(session);

		vi.stubEnv("PI_CURSOR_MODEL_ALIASES", "1");
		await registry.refresh({ providers: ["cursor"], allowNetwork: false });
		const ranks = (await runtime.getAvailable("cursor")).map(({ id, rank }) => [id, rank ?? 0]);
		expect(ranks).toEqual([
			["native-canonical@1m", 0],
			["native-canonical@1m:fast", 0],
			["native-canonical@1m:slow", 0],
			["native-zalias@1m", 1],
			["native-zalias@1m:fast", 1],
			["native-zalias@1m:slow", 1],
		]);
		expect(resolveCliModel({ cliProvider: "cursor", cliModel: "native-", modelRuntime: runtime }).model?.id).toMatch(
			/^native-canonical@1m/,
		);
		expect(
			(await resolveModelScopeWithDiagnostics(["cursor/native-zalias@1m"], runtime)).scopedModels.map(
				(entry) => entry.model.id,
			),
		).toEqual(["native-zalias@1m"]);
	} finally {
		await pi.runSessionShutdown();
	}
});
