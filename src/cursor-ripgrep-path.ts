import { accessSync, constants } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join } from "node:path";

const RIPGREP_ENV = "CURSOR_RIPGREP_PATH";

export function resolveCursorSdkPlatformPackageDirectory(
	fromModuleUrl: string | URL = import.meta.url,
): string | undefined {
	try {
		const require = createRequire(fromModuleUrl);
		const sdkEntry = require.resolve("@cursor/sdk");
		return dirname(
			require.resolve(`@cursor/sdk-${process.platform}-${process.arch}/package.json`, {
				paths: [dirname(sdkEntry)],
			}),
		);
	} catch {
		return undefined;
	}
}

export function resolveBundledCursorRipgrepPath(fromModuleUrl: string | URL = import.meta.url): string | undefined {
	const packageDirectory = resolveCursorSdkPlatformPackageDirectory(fromModuleUrl);
	if (packageDirectory === undefined || packageDirectory.length === 0) {
		return undefined;
	}
	try {
		const ripgrepPath = join(packageDirectory, "bin", process.platform === "win32" ? "rg.exe" : "rg");
		accessSync(ripgrepPath, constants.X_OK);
		return ripgrepPath;
	} catch {
		return undefined;
	}
}

export function ensureCursorRipgrepPath(): string | undefined {
	const configuredPath = process.env[RIPGREP_ENV];
	if (configuredPath !== undefined && configuredPath.length > 0 && isAbsolute(configuredPath)) {
		return configuredPath;
	}

	const bundledPath = resolveBundledCursorRipgrepPath();
	if (bundledPath !== undefined && bundledPath.length > 0) {
		process.env[RIPGREP_ENV] = bundledPath;
	}
	return bundledPath;
}
