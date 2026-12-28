# Code quality adoption record

This repository applies [Agentic Engineering Baseline v1.5](https://fitchhub.com/standards/agent-baseline/v1.5.md), [Strict Oxlint and Oxfmt v6.2](https://fitchhub.com/standards/oxlint-oxfmt/v6.2.md), and [ISO C23 v1.2](https://fitchhub.com/standards/c23/v1.2.md). [AGENTS.md](../AGENTS.md) links the living standards. See [development](./development.md#static-checks) for setup and [compatibility CI](../.github/workflows/pi-compatibility-check.yml) for revision-specific results.

## TypeScript, JavaScript, and formatting

`package.json` and `package-lock.json` pin Oxlint 1.99.0, Oxfmt 0.84.0, `tsrs` 7.1.0 (the `tsrs-lint` backend), TypeScript 7.1.2, and `@types/node` 24.19.5. The separate `@typescript/typescript6` package supplies the compiler API for SDK and AST contract tests only.

- `npm run lint` applies the [Appendix A](https://fitchhub.com/standards/oxlint-oxfmt/v6.2.md#appendix-a-base-oxlint-configuration) rules across `src`, `shared`, scripts, tests, declarations, and root configuration. Test helpers use test limits. Only `*.test-d.*` and `*.spec-d.*` may use described `@ts-expect-error` directives. Oxlint rejects unused suppressions and warnings, and ignores ESLint directives. Vitest also requires assertions at runtime.
- `npm run format:check` checks maintained code, docs, JSON, YAML, and fixtures. npm owns `package-lock.json`. The build owns `dist/`, and CI checks out the external `automation/` repository separately. `scripts/refresh-cursor-model-snapshots.mjs` owns both catalog outputs. The generated fallback table is exempt only from `max-lines`: splitting it would change the generator's single-file snapshot contract. Release qualification checks the catalog; see [snapshot checks](./development.md#compatibility-catalog-snapshots-and-releases).
- `npm run build` emits JavaScript and declarations in `dist/`. `npm run typecheck` checks implementations with `tsconfig.check.json`, replay consumers with `test/tsconfig.json`, and handwritten declarations with `skipLibCheck: false`. Native tests import the compiled package, so build first. Do not add `*.d.mts` globs to the implementation project: a declaration with the same stem can displace a JavaScript root. The root `tsconfig.json` includes `src`, `shared`, and `scripts` implementations directly so `tsrs-lint` covers every script without placing a nested `tsconfig.json` under `scripts/`.
- To audit coverage, compare `git ls-files -co --exclude-standard` with `npx oxlint --disable-nested-config --debug=files .` and `node node_modules/typescript/bin/tsc -p tsconfig.check.json --listFilesOnly`. Check handwritten declarations separately with `npm run typecheck:declarations`.

**QX-001:** `test/cursor-replay-tool-details.test-d.ts` suppresses `typescript/no-unnecessary-type-parameters` on its `Equal<X, Y>` conditional type helper, which requires two separate generic function signatures for exact assignability checks.

**QX-SDK:** `@cursor/sdk` 1.5.6 declares `UnimplementedRun.result` as `undefined` where `Run` permits an absent property or a string. Checking the SDK with exact optional types produces TS2420 in `stubs.d.ts:12`. Only `shared/cursor-model-selection-identities.d.mts` imports the SDK among handwritten declarations. [Its declaration project](../tsconfig.sdk-declarations.json) keeps library checks on while relaxing exact optionals. All implementation and test consumers retain exact optionals. On SDK upgrades, run `node node_modules/typescript/bin/tsc -p tsconfig.sdk-declarations.json --exactOptionalPropertyTypes`; once it passes, move the file back into the main declaration check.

## Shell and workflows

`npm run lint:shell` runs `bash -n` and ShellCheck 0.12.0 on the smoke entry points, shared helper, and lint driver. `npm run lint:workflows` runs actionlint 1.7.12 with the same ShellCheck on `.github/workflows`. The Linux job checks SHA-256 digests before extracting either tool. External actions use full commit SHAs; shared `fitchmultz/.github` workflows track `main`. [The actionlint config](../.github/actionlint.yaml) scopes the unsupported GitHub concurrency key to the version workflow so release requests stay queued.

Run `npm test -- test/smoke-shell-timeouts.test.ts test/w2-lifetimes.test.ts` for timeout, interruption, and cleanup coverage. The smoke runners retain diagnostic outputs, reap owned children, and clean self-test directories. The isolated runner removes the auth file it seeded.

## ISO C23

The native extractor and `compat_c23.h` live in `scripts/platform-smoke/`. The native fixtures are `test/fixtures/artifact-moved-parent.c` and `test/fixtures/artifact-verification.c`. On Apple Silicon macOS and Linux, the compiler probe selects Apple Clang 21+, Clang 19+, or GCC 14+.

- Linux CI checks Clang formatting, strict C23 compilation with warnings as errors, native and `COMPAT_C23_FORCE_FALLBACK` checked arithmetic, and Clang Static Analyzer. The [workflow](../.github/workflows/pi-compatibility-check.yml) records the exact flags.
- `test/w2-lifetimes.test.ts` exercises the native helper with AddressSanitizer and UndefinedBehaviorSanitizer, adding the function sanitizer for Clang. Use the [platform smoke guide](./platform-smoke.md) for host-specific proof.
