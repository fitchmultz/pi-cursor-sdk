export function buildLocalResumeSmokeEnv(
	artifactDir: string,
	options?: {
		baseEnv?: NodeJS.ProcessEnv;
		bridge?: boolean;
		exposeBuiltinTools?: boolean;
		localResumeEnv?: boolean | "on" | "unset" | "off";
	},
): NodeJS.ProcessEnv;
