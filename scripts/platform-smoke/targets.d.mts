import type { AssertionsReport } from "./assertions.mjs";
import type { CommandResult, SmokeConfig } from "./crabbox-runner.mjs";
import type { getScenario } from "./scenarios.mjs";
import type { LeaseSession } from "./target-runtime.mjs";

export { isSafePlatformBundlePath as isSafeBundlePath } from "./artifacts.mjs";
export { finalizeSuiteArtifacts } from "./target-runtime.mjs";

export type Scenario = NonNullable<ReturnType<typeof getScenario>>;

export type TargetSuiteResult = {
	ok: boolean;
	suiteDir: string;
	assertions: AssertionsReport;
};

export declare function createLeaseCleanupResult(
	config: SmokeConfig,
	targetName: string,
	leaseId: string,
	stopResult: CommandResult,
	runId?: string,
): TargetSuiteResult;

export declare function runTargetSuite(
	config: SmokeConfig,
	targetName: string,
	suiteName: string,
	leaseSession?: LeaseSession,
): Promise<TargetSuiteResult>;

export declare function runTargetSuites(
	config: SmokeConfig,
	targetName: string,
	suiteNames: string[],
): Promise<{
	ok: boolean;
	results: TargetSuiteResult[];
}>;

export declare function buildPlatformBuildCommand(packageName?: string, nodeValidationMajor?: number): string;
export declare function hasAbortSuccessClaim(jsonlRaw: string): boolean;
