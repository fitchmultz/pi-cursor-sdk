import type { lstatSync, readFileSync, readdirSync } from "node:fs";
import type { CloudSmokeEvidenceProvenance } from "./cloud-smoke-cleanup-evidence.mjs";
import type { CloudSmokeSpawnSync } from "./cloud-smoke-github.mjs";

export function listCloudSmokePackageSourcePaths(options?: {
	root?: string;
	readFileSync?: typeof readFileSync;
	lstatSync?: typeof lstatSync;
	readdirSync?: typeof readdirSync;
}): string[];

export function buildCloudSmokeEvidenceProvenance(options?: {
	root?: string;
	packageSourcePaths?: readonly string[];
	gitRevision?: string;
	readFileSync?: typeof readFileSync;
	lstatSync?: typeof lstatSync;
	readdirSync?: typeof readdirSync;
	spawnSync?: CloudSmokeSpawnSync;
	env?: NodeJS.ProcessEnv;
	timeoutMs?: number;
}): CloudSmokeEvidenceProvenance;
