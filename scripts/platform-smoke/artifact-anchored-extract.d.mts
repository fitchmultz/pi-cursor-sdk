import type { SpawnSyncReturns } from "node:child_process";

export function selectArtifactCompiler(): { compiler: string; isClang: boolean } | undefined;

export function compileArtifactExtractor(args: readonly string[]): SpawnSyncReturns<string> | undefined;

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
