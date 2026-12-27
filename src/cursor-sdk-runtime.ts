import type * as CursorSdk from "@cursor/sdk";

export type CursorSdkModule = typeof CursorSdk;

let cursorSdkPromise: Promise<CursorSdkModule> | undefined;

/**
 * Load the Cursor SDK module on first use.
 *
 * The relative bootstrap module statically imports vendor-env and @cursor/sdk so
 * Pi's compiled-Bun extension graph keeps @cursor/sdk reachable (#228), while the
 * extension entrypoint avoids paying SDK evaluation until discovery or a turn needs it.
 */
export async function loadCursorSdk(): Promise<CursorSdkModule> {
	cursorSdkPromise ??= import("./cursor-sdk-bootstrap.js").then((module) => module.default);
	return cursorSdkPromise;
}
