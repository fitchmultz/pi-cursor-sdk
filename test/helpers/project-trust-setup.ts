import { rmSync } from "node:fs";
import type { TestProject } from "vitest/node";
import { createTrustIsolatedPackedFixture } from "./project-trust-contract-fixture.js";

declare module "vitest" {
	interface ProvidedContext {
		trustFixture: ReturnType<typeof createTrustIsolatedPackedFixture>;
	}
}

export default function setup(project: TestProject): () => void {
	const fixture = createTrustIsolatedPackedFixture();
	project.provide("trustFixture", fixture);
	return () => rmSync(fixture.fixtureRoot, { recursive: true, force: true });
}
