import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

const trust = ["test/cursor-project-trust-contract-*.test.ts"];
const nativeRuntime = ["test/cursor-{sdk-shell-env-contract,session-store-migration-*}.test.ts"];
const platform = [
	"test/cursor-{cloud-local-state*,custom-store-path,durable-fs,ripgrep-path,session-store,shell-env*}.test.ts",
	"test/{maintainer-scripts-lib,maintainer-scripts-process-lifecycle,platform-*,shell-path-smoke,smoke-shell-timeouts}.test.ts",
];
const independent = [
	"test/{audit-tooling,build-script-publication,cloud-smoke-helpers*,debug-sdk-events,maintainer-scripts-declarations}.test.ts",
	"test/{package-metadata,smoke-cli-*,typing-safety,validate-smoke-jsonl}.test.ts",
	"test/cursor-{agent-message-web-tools,display-*,edit-diff,incomplete-tool-visibility,model-snapshot-context}.test.ts",
	"test/cursor-{http1,sensitive-text*,session-send-policy,session-turn-queue,setting-sources,tool-transcript-*,web-tool-activity}.test.ts",
	"test/cursor-provider-turn-{sdk-normalizer,shell-output,tool-ledger}.test.ts",
	"test/cursor-sdk-{background-load-contract,billed-usage,cloud-list-runs-contract,event-debug*}.test.ts",
	"test/cursor-sdk-{get-usage-contract,hook-compatibility-contract,lazy-import*,output-filter*,process-*}.test.ts",
	"test/cursor-sdk-{retriable-stalled-contract,runtime,sandbox-contract,tools-contract,transport-contract}.test.ts",
];

// Distribute the CLI-heavy files across shards before using Vitest's normal timing cache.
class TrustFirst extends BaseSequencer {
	override async shard(files: TestSpecification[]) {
		const trustFiles = files.filter((file) => file.project.name === "trust");
		const others = files.filter((file) => file.project.name !== "trust");
		return [...(await super.shard(trustFiles)), ...(await super.shard(others))];
	}

	override async sort(files: TestSpecification[]) {
		const ordered = await super.sort(files);
		return ordered.sort((a, b) => Number(b.project.name === "trust") - Number(a.project.name === "trust"));
	}
}

export default defineConfig({
	test: {
		expect: { requireAssertions: true },
		maxWorkers: Math.max(4, Math.floor(availableParallelism() / 2)),
		sequence: { sequencer: TrustFirst },
		projects: [
			{ test: { name: "trust", include: trust, globalSetup: "./test/helpers/project-trust-setup.ts" } },
			{ test: { name: "platform", include: platform } },
			{ test: { name: "native-runtime", include: nativeRuntime } },
			{ test: { name: "static", include: independent } },
			// New tests run on both hosts unless explicitly classified above.
			{
				test: {
					name: "runtime",
					include: ["test/**/*.test.ts"],
					exclude: [...trust, ...platform, ...nativeRuntime, ...independent],
				},
			},
		],
	},
});
