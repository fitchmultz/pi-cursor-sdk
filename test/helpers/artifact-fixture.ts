import {
	compileArtifactExtractor,
	selectArtifactCompiler,
} from "../../scripts/platform-smoke/artifact-anchored-extract.mjs";

export function buildArtifactFixture(source: string, executable: string, flags: readonly string[]): void {
	const selected = selectArtifactCompiler();
	if (!selected) {
		throw new Error("Artifact extraction requires an ISO C23 compiler on PATH");
	}
	const result = compileArtifactExtractor(
		[
			...flags,
			"-fsanitize=address,undefined,vptr,float-divide-by-zero",
			"-fno-sanitize-recover=all",
			"-fno-omit-frame-pointer",
			...(selected.supportsFunctionSanitizer ? ["-fsanitize=function"] : []),
			source,
			"-o",
			executable,
		],
		selected,
	);
	if (result?.status !== 0) {
		throw new Error(result?.stderr ?? `Could not compile ${source}`, { cause: result?.error });
	}
}
