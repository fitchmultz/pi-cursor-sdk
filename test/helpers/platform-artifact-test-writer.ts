import { spawnSync, type SpawnSyncReturns } from "node:child_process";

const artifactsUrl = new URL("../../scripts/platform-smoke/artifacts.mjs", import.meta.url).href;

export function runPlatformArtifactWriter(cwd: string, prefix = "", exitCode = 0): SpawnSyncReturns<string> {
	const script = `
const { writePlatformArtifactBundle } = await import(${JSON.stringify(artifactsUrl)});
process.exitCode = Number(process.argv[2]);
writePlatformArtifactBundle(".", process.argv[1]);
`;
	return spawnSync(process.execPath, ["--input-type=module", "-e", script, prefix, String(exitCode)], {
		cwd,
		env: { ...process.env, CURSOR_API_KEY: undefined },
		encoding: "utf8",
		timeout: 20_000,
	});
}
