# Code quality adoption record

This document tracks conformance for owned repository `fitchmultz/pi-cursor-sdk` against:

- [Agentic Engineering Baseline v1.5](https://fitchhub.com/standards/agent-baseline/v1.5.md)
- [Strict Oxlint and Oxfmt Engineering Standard v6.2](https://fitchhub.com/standards/oxlint-oxfmt/v6.2.md)
- [ISO C23 Engineering Standard v1.2](https://fitchhub.com/standards/c23/v1.2.md)

Agent instructions link the canonical latest URLs in [AGENTS.md](../AGENTS.md).

## Overall status

| Area                                 | Status                                                          | Notes                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Toolchain (`tsrs 7.1.0`)             | Complete                                                        | `oxlint-tsgolint` removed; `tsrs 7.1.0` provides `tsrs-lint` alongside `oxlint 1.99.0`, `oxfmt 0.84.0`, and `typescript 7.1.2`.                                                                                                                                                                                                                                                             |
| Formatting (`.oxfmtrc.json`)         | Complete                                                        | `sortPackageJson: true` enabled; global `embeddedLanguageFormatting: "off"` removed. Established `printWidth: 120` and `useTabs: true` preserved.                                                                                                                                                                                                                                           |
| Negative type tests (`*.test-d.ts`)  | Complete                                                        | Moved out of runtime test files into `test/cursor-replay-tool-details.test-d.ts`, `test/maintainer-scripts-declarations.test-d.ts`, and `test/helpers/pi-harness-event-types.test-d.ts`; `typescript/ban-ts-comment` legacy override removed.                                                                                                                                               |
| Oxlint v6.2 end-to-end               | **Incomplete (in progress)**                                    | Base and profile deltas applied, 26 of 90 legacy override blocks (222 of 2,101 file-rule pairs) retired. 64 legacy override blocks (1,879 file-rule pairs; 15,940 underlying diagnostics) remain.                                                                                                                                                                                           |
| Checked JS (`tsconfig.js.json`)      | **Incomplete (in progress)**                                    | Not yet enabled: `allowJs: true` + `checkJs: true` + full strict flags over `platform-smoke.config.mjs`, `scripts/**/*.mjs`, and `shared/**/*.mjs` produces 1,853 diagnostics (1,027 `TS7006`, 299 `TS2339`, 118 `TS7031`, 118 `TS7005`, etc.).                                                                                                                                             |
| ISO C23 v1.2                         | Complete (macOS Apple Clang 21 verified; Linux CI pending push) | `.clang-format` added; all 3 `.c` files and `scripts/platform-smoke/compat_c23.h` pass format, strict `-std=c23 -O2` (native and `-DCOMPAT_C23_FORCE_FALLBACK`), Clang Static Analyzer, and ASan/UBSan/`-fsanitize=function` execution.                                                                                                                                                     |
| Shell & workflows (Baseline v1.5 §8) | Complete                                                        | 0 `shellcheck` findings across all 3 scripts; `mktemp -d` + `EXIT`/`INT`/`TERM` traps with child reaping; pinned `pnpm@12.31.0` and `bun@1.5.0`; `set -euo pipefail` in multiline workflow bash blocks; `.github/actionlint.yaml` declares `ubuntu-26.04`; `actionlint` 1.7.12 SHA-256 pinned and wired with `shellcheck` and C23 checks in `.github/workflows/pi-compatibility-check.yml`. |

## ISO C23 toolchain and verification matrix

Owned C23 files:

- `scripts/platform-smoke/artifact-openat-extract.c`
- `scripts/platform-smoke/compat_c23.h` (checked arithmetic wrapper with `-DCOMPAT_C23_FORCE_FALLBACK` fallback path)
- `test/fixtures/artifact-moved-parent.c`
- `test/fixtures/artifact-verification.c`

| Target                        | Toolchain                                                      | Flags                                                                                                                                                                                                                                                                                                                                              | Status                       |
| ----------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| macOS `arm64` (Darwin 27.3.0) | Apple Clang 21.0.0 (`clang-2100.5.3.3`), `clang-format` 23.1.8 | `-std=c23 -Wall -Wextra -Werror -Wpedantic -Wswitch-enum -Wformat=2 -Wconversion -Wsign-conversion -Wshadow -O2 -DNDEBUG` (native + `-DCOMPAT_C23_FORCE_FALLBACK`), `--analyze -Xanalyzer -analyzer-output=text -Xanalyzer -analyzer-werror`, `-fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -fsanitize=function` | Verified locally             |
| Linux `ubuntu-26.04`          | `clang` / `clang-format` via CI                                | Same strict C23 + fallback + Clang Static Analyzer step in `.github/workflows/pi-compatibility-check.yml`                                                                                                                                                                                                                                          | Pending remote CI after push |

`scripts/platform-smoke/artifact-anchored-extract.mjs` enforces the compiler floor probe (Apple Clang 21+, Clang 19+, GCC 14+) and full warning flags. `test/w2-lifetimes.test.ts` appends `-fsanitize=function` only when `selectArtifactCompiler()` reports Clang.

## Active waivers and inline exceptions

- **`tsconfig.declarations.json` (`exactOptionalPropertyTypes: false`):** `@cursor/sdk` `1.5.6` `stubs.d.ts:12` declares `Run.result` incompatible with `UnimplementedRun.result` under `exactOptionalPropertyTypes: true` (`TS2420`). Compensating protection: `tsconfig.json`, `tsconfig.build.json`, and `tsconfig.test.json` enforce `exactOptionalPropertyTypes: true`, and `tsconfig.declarations.json` keeps `skipLibCheck: false`. Expiry/removal condition: retest and remove when upgrading `@cursor/sdk` past `1.5.6`.
- **`src/cursor-fallback-models.generated.ts` (`max-lines: off`):** Generated catalog snapshot (14,046 lines), owned by the catalog refresh workflow / PR #609. Left untouched.
- **Inline `oxlint-disable-next-line` directives:**
  - `src/cursor-durable-fs.ts` (`oxc/bad-bitwise-operator`, 2 sites): POSIX `openSync` flags combine constants with bitwise OR.
  - `src/cursor-native-tool-display-state.ts` (`typescript/no-unnecessary-type-conversion`, 1 site): `@types/node` types `process.stdout.isTTY` as literal `true`, though it is `undefined` when stdout is piped/redirected.
  - `shared/cursor-process-state.mjs` (`typescript/no-unsafe-assignment`, 1 site): untyped JS singleton helper typed via `shared/cursor-process-state.d.mts`.
  - `test/cursor-replay-tool-details.test-d.ts` (`typescript/no-unnecessary-type-parameters`, 1 site): conditional `Equal<X, Y>` helper requires separate generic callback signatures.
  - `test/cursor-sdk-background-load-contract.test.ts` (`typescript/no-extraneous-class`, 1 site): dynamic SDK loader expects a constructible placeholder class.
- **Inline `shellcheck disable` directives:**
  - `scripts/isolated-cursor-smoke.sh` (`SC2016`, 3 inner `sh -c` calls; `SC1090`, 1 runtime `SECRETS_FILE` source).
  - `scripts/tmux-live-smoke.sh` (`SC2016`, 1 tmux-embedded script template).
- **`actionlint` `-ignore 'unexpected key "queue" for "concurrency" section'`:** `.github/workflows/npm-version.yml` uses GitHub's `concurrency.queue: max`, which `actionlint` 1.7.12 does not yet recognize. Remove when upgrading `actionlint` to a release that supports `concurrency.queue`.

## Oxlint v6.2 legacy override burn-down status

Migrating `.oxlintrc.json` to v6.2 deltas (`no-param-reassign: { props: false }`, `import/no-cycle: { ignoreTypes: true }`, production `15/4/7/1000`, test/`test-d`/`spec-d` `20/5/8/off` + `no-empty-function: off`, `unicorn/require-post-message-target-origin: off`, Vitest globs matching `**/*.test.*` / `**/*.spec.*`) plus root-cause fixes retired **26 of 90 legacy override blocks** (2,101 down to 1,879 file-rule pairs):

- Retired blocks: `array-callback-return`, `eqeqeq`, `import/no-cycle`, `no-else-return`, `no-empty-function`, `no-implicit-coercion`, `no-param-reassign`, `no-return-assign`, `no-unsafe-optional-chaining`, `no-useless-concat`, `oxc/bad-bitwise-operator`, `prefer-object-has-own`, `promise/catch-or-return`, `typescript/ban-ts-comment` + `typescript/no-meaningless-void-operator`, `typescript/no-empty-object-type`, `typescript/no-extraneous-class`, `typescript/no-import-type-side-effects`, `typescript/no-misused-spread`, `typescript/no-redundant-type-constituents`, `typescript/no-unnecessary-boolean-literal-compare`, `typescript/no-unnecessary-type-conversion`, `typescript/no-unsafe-function-type`, `typescript/no-useless-empty-export` + `unicorn/require-module-specifiers`, `typescript/return-await`, `unicorn/no-array-fill-with-reference-type`, `unicorn/no-useless-fallback-in-spread`.

**64 legacy override blocks (1,879 file-rule pairs; 15,940 underlying diagnostics)** remain in `.oxlintrc.json` and block declaring full v6.2 conformance. The largest clusters are:

1. **Untyped JS boundaries (`scripts/` 5,678, `shared/` 358, and `test/**/*.mjs`):** `typescript/no-unsafe-{member-access,assignment,call,argument,return}` (dominated by missing JSDoc / `tsconfig.js.json`).
2. **Test suite typing & assertions (`test/`):** `vitest/require-mock-type-parameters` (1,184), `typescript/no-non-null-assertion` (563), `typescript/no-unsafe-type-assertion` (307), `typescript/unbound-method` (220), `vitest/no-conditional-expect` (149).
3. **Production TypeScript (`src/` 1,187):** `typescript/strict-boolean-expressions` (672), `typescript/method-signature-style` (107), `typescript/no-unnecessary-condition` (60), `typescript/no-unsafe-type-assertion` (56), `complexity` (53).

Remove file entries from `.oxlintrc.json` as each owner migrates, prioritizing `scripts/`/`shared/` JSDoc + `tsconfig.js.json`, `src/` strict booleans/signatures, and `test/` typed mocks.
