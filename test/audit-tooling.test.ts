import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const CHECK_ACTION_PINS = resolve("tools/check-action-pins.mjs");
const CHECK_C23_BANNED = resolve("tools/check-c23-banned.awk");

function runActionPins(workflowYaml: string) {
	const dir = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-action-pins-"));
	try {
		writeFileSync(join(dir, "workflow.yml"), workflowYaml, "utf8");
		return spawnSync(process.execPath, [CHECK_ACTION_PINS, dir], { encoding: "utf8" });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function runC23Banned(source: string) {
	const dir = mkdtempSync(join(tmpdir(), "pi-cursor-sdk-c23-banned-"));
	try {
		const file = join(dir, "sample.c");
		writeFileSync(file, source, "utf8");
		return spawnSync("awk", ["-f", CHECK_C23_BANNED, file], {
			encoding: "utf8",
			env: { ...process.env, LC_ALL: "C" },
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

it.each([
	["fitchmultz/.github", "main", "repository", "ref", 1],
	["FitchMultz/.GitHub", "c".repeat(40), "repository", "ref", 1],
	[" FitchMultz/.GitHub ", "c".repeat(40), "repository", "ref", 1],
	["FitchMultz/.GitHub", "c".repeat(40), "Repository", "Ref", 1],
	["FitchMultz/.GitHub", "${{ needs.plan.outputs.automation-ref }}", "Repository", "Ref", 0],
] as const)("checks a shared automation checkout of %s at %s", (repository, ref, repoKey, refKey, status) => {
	const result = runActionPins(`jobs:
  plan:
    uses: fitchmultz/.github/.github/workflows/npm-release-plan.yml@${"a".repeat(40)}
  release:
    steps:
      - uses: actions/checkout@${"b".repeat(40)}
        with:
          ${repoKey}: ${JSON.stringify(repository)}
          ${refKey}: ${ref}
`);
	expect(result.status, result.stderr).toBe(status);
	expect(result.stderr).toMatch(status === 0 ? /^$/u : /requires a resolved automation-ref/u);
});

const sharedWorkflows = "fitchmultz/.github/.github/workflows";
const qualification = "./.github/workflows/release-qualification.yml";
const planRef = "${{ needs.plan.outputs.automation-ref }}";
const otherRef = "c".repeat(40);
const commonSha = "a".repeat(40);

it.each([
	[qualification, planRef, 0],
	[qualification, otherRef, 1],
	[`${sharedWorkflows}/npm-release-plan.yml@${commonSha}`, otherRef, 1],
	[`${sharedWorkflows}/npm-release-bump.yml@${commonSha}`, otherRef, 1],
	[`${sharedWorkflows}/resolve-hosts.yml@${commonSha}`, planRef, 1],
	["./.github/workflows/pi-compatibility-check.yml", planRef, 1],
] as const)("checks mixed-case automation-ref on %s with %s", (uses, ref, status) => {
	const result = runActionPins(`jobs:
  caller:
    uses: ${uses}
    with:
      AUTOMATION-REF: ${ref}
`);
	expect(result.status, result.stderr).toBe(status);
	expect(result.stderr).toMatch(status === 0 ? /^$/u : /automation-ref/u);
});

describe("tools/check-action-pins.mjs cross-OS runs-on checks", () => {
	it("accepts separate valid Linux and Windows matrix.include rows", () => {
		const result = runActionPins(`name: valid-matrix
on: push
jobs:
  build:
    strategy:
      matrix:
        include:
          - os: linux
            pool: ubuntu-26.04
          - os: windows
            pool: windows-2025
    runs-on: [self-hosted, "\${{ matrix.os }}", "\${{ matrix.pool }}"]
    steps: []
`);
		expect(result.status, result.stderr).toBe(0);
	});

	it("rejects conflicting OS labels combined within the same matrix.include row", () => {
		const result = runActionPins(`name: conflicting-matrix-row
on: push
jobs:
  build:
    strategy:
      matrix:
        include:
          - os: linux
            pool: windows
    runs-on: [self-hosted, "\${{ matrix.os }}", "\${{ matrix.pool }}"]
    steps: []
`);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("conflicting runner OS labels in runs-on");
		expect(result.stderr).toContain("linux (linux)");
		expect(result.stderr).toContain("windows (windows)");
	});

	it("rejects direct conflicting labels and runner-group label arrays", () => {
		const direct = runActionPins(`name: direct-conflict
on: push
jobs:
  a:
    runs-on: [ubuntu-26.04, macos-26]
    steps: []
`);
		expect(direct.status).toBe(1);
		expect(direct.stderr).toContain("conflicting runner OS labels in runs-on");

		const group = runActionPins(`name: group-conflict
on: push
jobs:
  a:
    runs-on:
      labels: [ubuntu-latest, windows-2025]
    steps: []
`);
		expect(group.status).toBe(1);
		expect(group.stderr).toContain("conflicting runner OS labels in runs-on");
	});

	it("applies include entries with no shared axes to every original matrix combination", () => {
		const result = runActionPins(`name: include-no-shared-axes
on: push
jobs:
  build:
    strategy:
      matrix:
        os: [linux]
        include:
          - pool: windows
    runs-on: [self-hosted, "\${{ matrix.os }}", "\${{ matrix.pool }}"]
    steps: []
`);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("conflicting runner OS labels in runs-on");
		expect(result.stderr).toContain("linux (linux)");
		expect(result.stderr).toContain("windows (windows)");
	});

	it("keeps standalone include additions isolated from subsequent include merges", () => {
		const result = runActionPins(`name: include-isolated-additions
on: push
jobs:
  build:
    strategy:
      matrix:
        os: [linux]
        include:
          - os: windows
            pool: windows-2025
          - pool: ubuntu-26.04
    runs-on: [self-hosted, "\${{ matrix.os }}", "\${{ matrix.pool }}"]
    steps: []
`);
		expect(result.status, result.stderr).toBe(0);
	});

	it("honors matrix.exclude when filtering conflicting Cartesian combinations", () => {
		const result = runActionPins(`name: excluded-conflict
on: push
jobs:
  build:
    strategy:
      matrix:
        os: [ubuntu-26.04, macos-26]
        pool: [linux, macos]
        exclude:
          - os: ubuntu-26.04
            pool: macos
          - os: macos-26
            pool: linux
    runs-on: [self-hosted, "\${{ matrix.os }}", "\${{ matrix.pool }}"]
    steps: []
`);
		expect(result.status, result.stderr).toBe(0);
	});
});

describe("tools/check-c23-banned.awk multi-line scanf checks", () => {
	it("recognizes parenthesized function names and unbounded scansets", () => {
		const result = runC23Banned(`void f(char *out) {
	((strcpy))(out, "x");
	(*sscanf)("abc", "%[a-z]", out);
}`);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("banned call to strcpy");
		expect(result.stderr).toContain("unbounded %[ format in sscanf");
	});

	it("rejects multi-line, concatenated, 2nd-arg, and wide unbounded %s formats", () => {
		const cases = [
			'void f(const char *s, char *o) {\n  sscanf(\n    s,\n    "%s",\n    o\n  );\n}\n',
			'void f(char *o) {\n  scanf(\n    "%"\n    "s",\n    o\n  );\n}\n',
			'void f(char *o) {\n  sscanf("abc", "%s", o);\n}\n',
			'void f(wchar_t *o) {\n  scanf("%ls", o);\n}\n',
			'void f(char *o) {\n  scanf("%%%s", o);\n}\n',
		];
		for (const source of cases) {
			const result = runC23Banned(source);
			expect(result.status, source).toBe(1);
			expect(result.stderr).toContain("unbounded %s format");
		}
	});

	it("allows bounded, assignment-suppressed, escaped percent, and non-format string arguments", () => {
		const result = runC23Banned(`void f(const char *s, char *o) {
	sscanf("literal %s ignored", "%63s", o);
	sscanf(
		s,
		"%63ls %%s %*s",
		o
	);
	scanf("%31s", o);
}
`);
		expect(result.status, result.stderr).toBe(0);
	});
});
