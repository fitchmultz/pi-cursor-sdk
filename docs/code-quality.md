# Code quality

[`.fitchhub/standards-record.json`](../.fitchhub/standards-record.json) is the authoritative, machine-checked repository record for pinned standards ([Agentic Engineering Baseline v1.8](https://fitchhub.com/standards/agent-baseline/v1.8.md), [Strict Oxlint and Oxfmt v6.4](https://fitchhub.com/standards/oxlint-oxfmt/v6.4.md), and [ISO C23 v1.4](https://fitchhub.com/standards/c23/v1.4.md)) and standing waivers, validated by `npm run check:waivers`. Executable configs, lockfiles, and [compatibility CI](../.github/workflows/pi-compatibility-check.yml) receipts own resolved tool versions, file selections, commands, and results. [AGENTS.md](../AGENTS.md) links the living standards, and [development](./development.md) documents local setup and verification commands.

## TypeScript, JavaScript, formatting, and size guardrails

- `npm run lint` runs type-aware Oxlint (`tsrs-lint` backend) across maintained code, scripts, tests, declarations, and root configs. Warnings and unused suppressions are fatal, ESLint directives are ignored, and described `@ts-expect-error` directives are allowed only in `*.test-d.*` and `*.spec-d.*` files. Vitest enforces runtime assertions.
- `npm run format:check` checks maintained code, docs, JSON, YAML, and fixtures with Oxfmt. `.gitattributes` marks generated catalog snapshots, recorded Cloud smoke evidence, and `package-lock.json` as `linguist-generated`, `.ignore` keeps generated and evidence files out of agent searches, and `tools/check-size.sh` (`npm run check:size`) enforces raw-byte and physical-line caps across maintained sources (with any finite per-file overrides tracked in [`.fitchhub/standards-record.json`](../.fitchhub/standards-record.json)). Release qualification checks catalog snapshot freshness; see [development](./development.md#compatibility-catalog-snapshots-and-releases).
- `npm run build` emits JavaScript and declarations into `dist/`. `npm run typecheck` checks implementations (`tsconfig.check.json`), replay consumers (`test/tsconfig.json`), and handwritten declarations (`skipLibCheck: false`). Build before running `npm run typecheck` so native tests resolve compiled declarations, and keep same-stem `*.d.mts` globs out of `tsconfig.check.json` so declarations do not shadow `.mjs` roots. `@typescript/typescript6` is dev-only for AST and SDK contract tests because TypeScript 7 exposes no stable compiler API.
- `npm run check:packed-consumer` extracts the packed tarball into an isolated consumer and verifies its exported declarations.
- Active standing waivers in [`.fitchhub/standards-record.json`](../.fitchhub/standards-record.json) (validated and mechanically probed by `npm run check:waivers`):
  - `ts-skip-lib-check` (`tsconfig.json`): upstream `@cursor/sdk` `stubs.d.ts` TS2420 and `@modelcontextprotocol/client` dual-Zod TS2344 declarations; compensated by `npm run typecheck:declarations` with `skipLibCheck: false`.
  - `sdk-exact-optional-properties` (`tsconfig.sdk-declarations.json`): upstream `@cursor/sdk` `stubs.d.ts` TS2420 when imported by `shared/cursor-model-selection-identities.d.mts`; compensated by `skipLibCheck: false` there and `exactOptionalPropertyTypes: true` across all other projects.
  - `first-party-reusable-workflows-main` (`.github/workflows`): first-party `fitchmultz/.github` reusable release and version workflows track `@main` fleet-wide; compensated by `npm run check:actions` and `test/package-metadata.test.ts`.
  - `release-qualification-bun-pnpm-scripts` (`.github/workflows/release-qualification.yml`): pinned global `bun@1.5.0` and `pnpm@12.31.0` require their native binary setup scripts; compensated by `--ignore-scripts` on the bootstrap npm install and npm 12's default-deny `--allow-scripts=bun@1.5.0,pnpm@12.31.0` allowlist.

## Shell and workflows

- `npm run lint:shell` runs `bash -n` and ShellCheck on maintained shell scripts. `npm run lint:workflows` runs `actionlint` with ShellCheck on `.github/workflows`. Linux CI verifies downloaded ShellCheck and `actionlint` archives against pinned SHA-256 digests in [compatibility CI](../.github/workflows/pi-compatibility-check.yml).
- `npm run check:actions` verifies workflow action pinning (full commit SHAs for external actions, with `@main` allowed only for first-party `fitchmultz/.github` reusable workflows) and rejects conflicting cross-OS `runs-on` label sets (compensating for `.github/actionlint.yaml`'s `ubuntu-26.04` runner label).
- [`.github/actionlint.yaml`](../.github/actionlint.yaml) scopes the unsupported `concurrency.queue` ignore rule to `npm-version.yml`.
- `npm test -- test/smoke-shell-timeouts.test.ts test/w2-lifetimes.test.ts` covers timeout, interruption, child reaping, and cleanup behavior.

## ISO C23

Maintained C23 sources live in `scripts/platform-smoke/` and `test/fixtures/`.

- [`tools/check-c23.sh`](../tools/check-c23.sh) (`npm run check:c23`) and `test/w2-lifetimes.test.ts` run full C23 v1.4 warning flags, `clang-format` checks, standalone header compilation, separate banned-call and dynamic-VLA checks, native and `COMPAT_C23_FORCE_FALLBACK` debug and release builds, Clang Static Analyzer (`-analyzer-werror`), and fatal ASan+UBSan (`vptr,float-divide-by-zero`).
- `-fsanitize=function` is enabled only where supported by the compiler and target (not Apple Clang on arm64, which silently ignores it). Use the [platform smoke guide](./platform-smoke.md) for host-specific proof.
