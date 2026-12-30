import type { SpawnSyncReturns } from "node:child_process";

export type SelectedArtifactCompiler = { compiler: string; isClang: boolean; supportsFunctionSanitizer: boolean };

export function selectArtifactCompiler(): SelectedArtifactCompiler | undefined;

export function compileArtifactExtractor(
	args: readonly string[],
	selected?: SelectedArtifactCompiler,
): SpawnSyncReturns<string> | undefined;

type AnchoredArtifactFile = {
	path: string;
	content: Uint8Array;
};

type ArtifactExtractionOutcome = "committed" | "rejected" | "rolled-back" | "rollback-incomplete" | "unknown";

export function writeExtractedFilesAnchored(
	outputDir: string,
	files: readonly AnchoredArtifactFile[],
	expectedRoot: { dev: number | bigint; ino: number | bigint },
): ArtifactExtractionOutcome;
