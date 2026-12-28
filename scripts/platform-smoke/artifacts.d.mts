export {
	MAX_BUNDLE_AGGREGATE_BYTES,
	MAX_BUNDLE_FILE_BYTES,
	MAX_BUNDLE_FILE_COUNT,
	MAX_BUNDLE_PATH_BYTES,
	MAX_BUNDLE_PATH_COMPONENTS,
	MAX_COMPRESSED_BUNDLE_BYTES,
	MAX_INFLATED_BUNDLE_JSON_BYTES,
	PLATFORM_ARTIFACT_BUNDLE_END,
	PLATFORM_ARTIFACT_BUNDLE_FILE_MARKER,
	PLATFORM_ARTIFACT_BUNDLE_PATH,
	PLATFORM_ARTIFACT_BUNDLE_START,
	isCanonicalPlatformBundlePath,
} from "./artifact-bundle-contract.mjs";
export { openRegularFileNoFollow } from "./artifact-fs-safety.mjs";
export { isBinaryArtifactContent, redactSecrets, scanForSecrets } from "./artifact-secrets.mjs";

export type RunDir = {
	name: string;
	path: string;
	timestampMs: number;
};

export type Retention = {
	enabled?: boolean;
	maxRunDirs?: number;
	maxAgeDays?: number;
	preserveRecentHours?: number;
};

export type Finding = {
	file: string;
	violation: string;
};

export type BundleFile = {
	path: string;
	size: number;
	contentBase64: string;
};

export type PlatformArtifactBundle = {
	files: BundleFile[];
};

export type ExtractedPlatformArtifactBundle = {
	ok: boolean;
	violations: Finding[];
	extraction: string;
};

export type SuiteResult = {
	ok: boolean;
	suiteDir?: string;
	error?: string;
};

export type TargetResult = SuiteResult & {
	results?: SuiteResult[];
};

export type RunResult = {
	targetName: string;
	result: TargetResult;
};

export type PlatformSmokeSuitePaths = {
	providerDebugRoot?: string;
	providerDebugArtifactCount?: number;
	providerDebugArtifacts?: string[];
	providerDebugArtifactsTruncated?: boolean;
	artifactManifest: string | undefined;
	summary: string | undefined;
	assertions: string | undefined;
	failures: string | undefined;
	terminalHtml: string | undefined;
	terminalFullPng: string | undefined;
	terminalFinalViewportPng: string | undefined;
	visualEvidence: string | undefined;
	sessionJsonl: string | undefined;
	jsonlToolResults: string | undefined;
	localResumeEvidence: string | undefined;
	localResumeEvidenceRoot: string | undefined;
	localResumeRuntimeLaunches: string | undefined;
};

export type PlatformSmokeLatestIndex = {
	schemaVersion: number;
	kind: string;
	runId: string | undefined;
	runIds: string[];
	artifactRoot: string;
	startedAt: string | undefined;
	finishedAt: string | undefined;
	command: unknown;
	pid: number;
	ok: boolean;
	targets: Array<{
		target: string;
		ok: boolean;
		error?: string;
		runId: string | undefined;
		runIds: string[];
		suites: Array<{
			target: string | undefined;
			suite: string | undefined;
			runId: string | undefined;
			ok: boolean;
			artifactDir: string;
			paths: PlatformSmokeSuitePaths;
		}>;
	}>;
};

export type LatestIndexMetadata = {
	startedAt?: string;
	finishedAt?: string;
	command?: unknown;
};

export declare function prunePlatformSmokeArtifacts(
	artifactRoot: string,
	retention?: Retention,
	options?: {
		nowMs?: number;
	},
): {
	root: string;
	enabled: boolean;
	removed: string[];
	kept: string[];
	ignored: string[];
};

export declare function createSuiteDir(
	artifactRoot: string,
	runId: string,
	targetName: string,
	suiteName: string,
): string;

export declare function writeManifest(
	dir: string,
	expectedFiles?: string[],
): {
	expected: string[];
	present: string[];
	missing: string[];
	writtenAt: string;
};

export declare function scanArtifacts(dir: string): Finding[];
export declare function writeSummary(dir: string, data: object): void;
export declare function buildPlatformArtifactBundle(root: string, pathPrefix?: string): PlatformArtifactBundle;
export declare function formatPlatformArtifactBundle(bundle: unknown): string;
export declare function writePlatformArtifactBundle(root: string, pathPrefix?: string): PlatformArtifactBundle;
export declare function isSafePlatformBundlePath(outputDir: string, bundlePath: unknown): boolean;
export declare function extractPlatformArtifactBundle(
	outputDir: string,
	stdout: string,
): ExtractedPlatformArtifactBundle;

export declare function buildLatestPlatformSmokeIndex(
	config: { artifactRoot?: string } | undefined,
	runResults: RunResult[],
	metadata?: LatestIndexMetadata,
): PlatformSmokeLatestIndex;

export declare function writeLatestPlatformSmokeIndex(
	config: { artifactRoot?: string } | undefined,
	runResults: RunResult[],
	metadata?: LatestIndexMetadata,
): {
	index: PlatformSmokeLatestIndex;
	path: string;
};

export declare function platformSmokeSuiteEvidence(
	result: SuiteResult,
	artifactRoot?: string,
):
	| {
			suite: string | undefined;
			artifactDir: string;
			paths: PlatformSmokeSuitePaths;
	  }
	| undefined;

export declare function writeCommand(dir: string, cmd: string | string[]): void;
export declare function writeExitCode(dir: string, code: number | null, signal?: string | number | null): void;
