import type { SpawnOptionsWithoutStdio } from "node:child_process";

export type RequiredCrabboxConfig = {
	install?: string;
	version?: string;
	minVersion?: string;
	commit?: string;
};

export type SmokeConfig = {
	packageName?: string;
	cursorModel?: string;
	artifactRoot: string;
	artifactRetention?: {
		enabled?: boolean;
		maxRunDirs?: number;
		maxAgeDays?: number;
		preserveRecentHours?: number;
	};
	requiredTargets?: string[];
	requiredSuites?: string[];
	requiredCrabbox?: RequiredCrabboxConfig;
	ubuntuContainerImage?: string;
	ubuntuContainerBaseImage?: string;
	ubuntuContainerNodeImage?: string;
	nodeValidationMajor?: number;
	signal?: AbortSignal;
};

export type CrabboxConfig = Omit<Partial<SmokeConfig>, "requiredCrabbox"> & {
	requiredCrabbox?: RequiredCrabboxConfig;
};

export type CommandResult = {
	stdout: string;
	stderr: string;
	code: number;
	signal: NodeJS.Signals | null;
};

export type WarmupResult = CommandResult & {
	ok: boolean;
	leaseId: string;
};

export type ExecOptions = {
	env?: NodeJS.ProcessEnv | undefined;
	allowEnv?: string[] | undefined;
	signal?: AbortSignal | undefined;
	timeout?: number;
	spawnOpts?: SpawnOptionsWithoutStdio;
};

export type RunOptions = ExecOptions & {
	config?: CrabboxConfig;
	shell?: boolean;
	sync?: boolean | undefined;
	freshSync?: boolean;
	captureStdoutPath?: string;
};

export declare function ensureUbuntuContainerImage(config?: CrabboxConfig): string;
export declare function execCrabbox(args: string[], opts?: ExecOptions): Promise<CommandResult>;
export declare function buildTargetBaseArgs(targetName: string, config?: CrabboxConfig): string[];
export declare function leaseIdFor(targetName: string): string;
export declare function warmupLease(targetName: string, slug: string, config?: CrabboxConfig): Promise<WarmupResult>;
export declare function runOnLease(
	targetName: string,
	leaseId: string,
	command: string | string[],
	opts?: RunOptions,
): Promise<CommandResult>;
export declare function stopLease(targetName: string, leaseId: string, config?: CrabboxConfig): Promise<CommandResult>;
export declare function runOneShot(
	targetName: string,
	command: string | string[],
	opts?: RunOptions,
): Promise<CommandResult>;
