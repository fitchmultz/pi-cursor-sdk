# Code quality

[The standards record](../.fitchhub/standards-record.json) pins [Agentic Engineering Baseline v1.9](https://fitchhub.com/standards/agent-baseline/v1.9.md), [Strict Oxlint and Oxfmt v6.5](https://fitchhub.com/standards/oxlint-oxfmt/v6.5.md), and [ISO C23 v1.4.2](https://fitchhub.com/standards/c23/v1.4.2.md). `npm run check:waivers` validates the record and runs any removal probes. See [development](./development.md) for setup and [compatibility CI](../.github/workflows/pi-compatibility-check.yml) for the required checks.

## TypeScript and JavaScript

- `npm run lint` runs type-aware Oxlint with `tsrs-lint`. Warnings and unused suppressions fail the check. [The compiler comment plugin](../tools/compiler-comments.mjs) also checks JavaScript, spelling variants, and legacy ESLint comments. Only dedicated negative type tests allow described `@ts-expect-error` directives.
- `npm run build` emits JavaScript and internal declarations into `dist/`. Native tests consume the declarations locally. The npm package ships compiled JavaScript and the shared `.d.mts` contracts, not the compiler's private test inputs.
- `npm run typecheck` checks implementations and host consumers, then all maintained declarations in `tsconfig.declarations.json` with `skipLibCheck: false` and `exactOptionalPropertyTypes: true`. Keep same-stem declarations out of the implementation roots so TypeScript checks the JavaScript. The model snapshot test compares the shared catalog shape to the real SDK type.
- `npm run check:packed-consumer` installs the tarball, Pi peers, and Node types in a separate project and strictly compiles all shipped declarations and representative imports. Compatibility CI also loads the npm and Git installs on both hosts.

### Host dependency conflicts

Only the integration programs below use `skipLibCheck: true`. They retain exact optional properties and full source checks. After building, recheck each on dependency upgrades with `node node_modules/typescript/bin/tsc -p <config> --noEmit --skipLibCheck false`. Remove the accommodation as the dependencies become clean.

| Programs                                                          | Dependency diagnostics with strict library checking                                                                                                                                                                               |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tsconfig.json` and all four host programs below                  | `@cursor/sdk/dist/esm/stubs.d.ts` TS2420: `UnimplementedRun.result` is explicitly `undefined` but `Run.result` is an optional string. The conflict also reproduces with SDK 1.7.0.                                                |
| `tsconfig.build.json`                                             | Official Pi AI loads `@google/genai/dist/node/node.d.ts`, which requires `RequestInfo`, `ErrorEvent`, and `HeadersInit` outside the Node globals (TS2552, TS2304).                                                                |
| `tsconfig.check.json`, `tsconfig.test.json`, `test/tsconfig.json` | The dev-only `@modelcontextprotocol/client/dist/index-BLQaMvvb.d.mts` reports TS2344 against two Zod versions. The runtime SDK peer must stay separate from the [bundled bridge](./development.md#zod-peer-and-bridge-packaging). |

## Generated files and size

`npm run format:check` covers maintained sources, docs, configuration, and fixtures. The [catalog generator](../scripts/refresh-cursor-model-snapshots.mjs) owns the fallback model and context-window snapshots. Release qualification compares the live catalog with the generated fallback. The [Cloud smoke runner](../scripts/cloud-runtime-smoke.mjs) owns the recorded Cloud evidence. `.ignore` and `.gitattributes` identify these artifacts and the npm lockfile. `npm run check:size` enforces raw-byte and physical-line limits, including the AWK checker under shell limits.

## Shell and workflows

`npm run lint:shell` checks shell syntax and runs ShellCheck. `npm run lint:workflows` runs actionlint with ShellCheck. Linux CI verifies the tool archives by checksum. `npm run check:actions` enforces immutable external actions, one shared workflow revision, and compatible runner OS labels. The latter compensates for actionlint's missing `ubuntu-26.04` label. Its exact `concurrency.queue` diagnostic is ignored only for `npm-version.yml`; the metadata test verifies queuing and cancellation settings. Remove each accommodation when actionlint supports that syntax.

## ISO C23

The native extractor is maintainer tooling, not an npm runtime dependency. `npm run check:c23` checks formatting, strict warnings, standalone headers, banned calls, and variable-length arrays in debug, release, and sanitizer configurations. These translation units use no variable-bound array parameters. It runs Clang Static Analyzer, native and fallback arithmetic checks, and seeded libFuzzer with fatal ASan and UBSan on the variable-length artifact frame decoder.

The artifact and lifetime tests exercise extraction, interruption, and rollback. The extractor is single-threaded. Apple Clang on arm64 does not instrument indirect function types; supported LLVM targets check those signatures. The [platform smoke guide](./platform-smoke.md) describes host-specific checks.
