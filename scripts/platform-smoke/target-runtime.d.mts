import type { ExtractedPlatformArtifactBundle } from "./artifacts.mjs";
import type { AssertionsReport, Check } from "./assertions.mjs";
import type { CommandResult, CrabboxConfig, RunOptions, runOnLease } from "./crabbox-runner.mjs";

export type LeaseSession = {
	leaseId: string;
	livePrepDir?: string;
	sync?: boolean;
	runId?: string;
};

export type FailedSuiteResult = {
	ok: boolean;
	suiteDir: string;
	assertions: AssertionsReport;
};

export declare function bundleExtractedCheck(
	id: string,
	bundle: ExtractedPlatformArtifactBundle,
): {
	id: string;
	fn: () => boolean;
	error: string;
};

export declare function finalizeSuiteArtifacts(
	suiteDir: string,
	checks: Check[],
	summaryData: object,
	expectedFiles: string[],
): {
	assertions: AssertionsReport;
	manifest: {
		expected: string[];
		present: string[];
		missing: string[];
		writtenAt: string;
	};
};

export declare function writeRedactedFile(path: string, content: unknown): void;
export declare function writeSuiteRunArtifacts(
	suiteDir: string,
	result: CommandResult,
	startedAt: number,
	elapsed: number,
): void;
export declare function writeStopLeaseArtifacts(suiteDir: string, stopResult: CommandResult): void;
export declare function stopLeaseCheck(stopResult: CommandResult | undefined): {
	id: string;
	fn: () => boolean;
	error: string;
};
export declare function stopOwnedLease(
	targetName: string,
	leaseId: string,
	config: CrabboxConfig,
	record: (result: CommandResult) => void,
): Promise<CommandResult>;
export declare function stopAfterSuiteError(
	suiteError: unknown,
	leaseId: string,
	stop: () => Promise<CommandResult>,
): Promise<unknown>;
export declare function withTargetLease<T>(
	options: {
		config: CrabboxConfig;
		targetName: string;
		suiteName: string;
		suiteDir: string;
		slug: string;
		leaseSession?: LeaseSession | undefined;
	},
	useLease: (lease: LeaseSession) => Promise<T>,
): Promise<
	| {
			ok: false;
			warmupFailure: FailedSuiteResult;
	  }
	| {
			ok: true;
			value: T;
			stopResult?: CommandResult;
	  }
>;
export declare function runOnLeaseWithTransientRetry(
	suiteDir: string,
	targetName: string,
	leaseId: string,
	command: string | string[],
	options: RunOptions,
	run?: typeof runOnLease,
): Promise<CommandResult>;
export declare function fetchPlatformArtifactBundle(
	targetName: string,
	leaseId: string,
	stdout: string,
	config: CrabboxConfig,
	run?: typeof runOnLease,
): Promise<
	| {
			ok: true;
			stdout: string;
	  }
	| {
			ok: false;
			stdout: string;
			error: string;
	  }
>;
export declare function failSuite(
	suiteDir: string,
	targetName: string,
	suiteName: string,
	message: string,
): FailedSuiteResult;
export declare function failWarmup(
	suiteDir: string,
	targetName: string,
	suiteName: string,
	warmup: CommandResult,
): FailedSuiteResult;
