import { afterEach, beforeEach, vi } from "vitest";
import extensionFactory from "../../src/index.js";
import {
	discoverModels,
	type getCursorModelMetadata,
	type replaceCursorModelMetadata,
} from "../../src/model-discovery.js";
import { installCursorSessionStoreMock } from "./cursor-session-store.js";
import { createExtensionPi, resetIndexExtensionTestState } from "./index-extension-test-kit.js";

vi.mock("../../src/model-discovery.js", () => ({
	discoverModels: vi.fn<typeof discoverModels>(),
	getBundledCursorRouterModels: () => [],
	getCursorModelMetadata: vi.fn<typeof getCursorModelMetadata>(),
	replaceCursorModelMetadata: vi.fn<typeof replaceCursorModelMetadata>(),
}));

export const mockedIndexDiscovery = vi.mocked(discoverModels);

export function useOfflineIndexEntrypoint(): void {
	beforeEach(() => {
		// The extension and test kit use process-scoped state; restore inherited env after shutdown.
		for (const name of [
			"PI_CURSOR_NATIVE_TOOL_DISPLAY",
			"PI_CURSOR_REGISTER_NATIVE_TOOLS",
			"PI_CURSOR_PI_TOOL_BRIDGE",
			"PI_CURSOR_ASK_QUESTION",
			"PI_CURSOR_AUTO_REVIEW",
			"PI_CURSOR_SANDBOX",
		]) {
			vi.stubEnv(name, undefined);
		}
		installCursorSessionStoreMock();
		mockedIndexDiscovery.mockReset().mockResolvedValue([]);
	});

	afterEach(async () => {
		try {
			await resetIndexExtensionTestState();
		} finally {
			vi.unstubAllEnvs();
		}
	});
}

export async function registerOfflineIndex(pi = createExtensionPi()): Promise<ReturnType<typeof createExtensionPi>> {
	await extensionFactory(pi);
	return pi;
}
