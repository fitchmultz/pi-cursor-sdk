// Platform smoke configuration for pi-cursor-sdk.
// Reusable across pi extensions: change package name, model IDs, scenarios, and card matrix only.

import { LOCAL_RESUME_SUITE_NAMES } from "./scripts/platform-smoke/local-resume-suites.mjs";

export default {
	packageName: "pi-cursor-sdk",
	cursorModel: "cursor/grok-4.6",
	artifactRoot: ".artifacts/platform-smoke",
	artifactRetention: {
		maxRunDirs: 18,
		maxAgeDays: 14,
		preserveRecentHours: 24,
	},
	requiredTargets: ["macos", "ubuntu"],
	requiredSuites: [
		"platform-build",
		"cursor-native-visual-matrix",
		"cursor-http1-live",
		"cursor-bridge-visual-matrix",
		"cursor-abort-cleanup",
		...LOCAL_RESUME_SUITE_NAMES,
	],
	requiredCrabbox: {
		install: "Homebrew package or PLATFORM_SMOKE_CRABBOX override",
		minVersion: "0.26.0",
	},
	ubuntuContainerImage: "pi-cursor-sdk-platform-node:26.15.1-root",
	ubuntuContainerBaseImage: "cimg/node:26.15.1@sha256:2c82624604da9cc0fc67ab744e913c72c15a7bd65ad2f1add6fa41ae272781da",
	ubuntuContainerNodeImage:
		"node:26.15.1-bookworm@sha256:46b1474ea201f33d5e7e48161021d9951de265d886ec0e638ebfb430ac3e84be",
	nodeValidationMajor: 26,
};
