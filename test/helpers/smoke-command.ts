import { spawnSync, type SpawnSyncReturns } from "node:child_process";

export function run(
	command: string,
	args: string[],
	env: NodeJS.ProcessEnv = process.env,
	cwd = process.cwd(),
): SpawnSyncReturns<string> {
	return spawnSync(command, args, { cwd, encoding: "utf8", env });
}
