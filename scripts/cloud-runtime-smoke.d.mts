export function buildCloudSmokeEnv(
	artifactDir: string,
	options?: {
		contextHandoff?: "fresh" | "bootstrap" | "never";
		repoUrl?: string;
		startingRef?: string;
		directPush?: boolean;
	},
): NodeJS.ProcessEnv;
export function buildCloudSmokeWorkspace(artifactDir: string): string;
