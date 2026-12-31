# Development and releases

Start with [README](../README.md) for installation and [docs/reference.md](./reference.md) for runtime configuration. Scripts and Node/Pi baselines live in `package.json`.

## Maintainer cost-conscious verification

- Run focused offline owner tests (`npm test -- test/cursor-state.test.ts`), `npm run typecheck`, `npm run check:platform-smoke`, and `npm pack --dry-run` (or `npm run verify`) first. Reuse valid retained evidence when inputs are unchanged; docs/metadata-only changes require no paid runs.
- Use live Cursor calls only when changed runtime/TUI behavior needs real-service proof not covered offline, selecting one targeted check on one representative environment ([docs/platform-smoke.md](./platform-smoke.md)). For visual card changes, `npm run smoke:visual` renders an offscreen tmux PTY through `@xterm/xterm` + Playwright (or `--no-screenshot` + `agent_browser` on generated HTML) in isolated native-replay mode; `npm run smoke:live` and `npm run smoke:isolated` (`SKIP_LIVE=1` for offline pack checks) cover inner-loop smoke subsets.
- Paid Cursor Cloud runs are prohibited for generic PRs and releases; only PRs/issues explicitly focused on Cursor Cloud may run a focused Cloud check with verified `bc-*` cleanup.

## Static checks

Run `npm ci --ignore-scripts` followed by `npm run build` before checking native test imports. Install [ShellCheck 0.12.0](https://github.com/koalaman/shellcheck/releases/tag/v0.12.0) and [actionlint 1.7.12](https://github.com/rhysd/actionlint/releases/tag/v1.7.12) on your `PATH`. The Linux compatibility job verifies both downloads against pinned SHA-256 hashes. Native checks need Clang, clang-format, and upstream LLVM with libFuzzer. On macOS the fuzzer uses Homebrew LLVM; set `FUZZ_CC` to select another upstream Clang.

- `npm run format:check` checks the repository with Oxfmt. To fix selected files, use `npx oxfmt --write <paths>`.
- `npm run lint` uses the locked `tsrs-lint` backend and treats warnings and unused directives as errors.
- `npm run lint:shell` checks Bash syntax and runs ShellCheck. `npm run lint:workflows` checks the workflows and their embedded shell commands. Both commands verify tool versions.
- `npm run check:actions` requires full commit SHAs for external calls. Update all `fitchmultz/.github` calls together to one reviewed revision, including versioning, host resolution, release planning, qualification, and publication.
- `npm run check:size` runs `tools/check-size.sh` to enforce raw-byte and physical-line caps across maintained sources.
- `npm run check:waivers` validates [`.fitchhub/standards-record.json`](../.fitchhub/standards-record.json) and probes standing waivers for staleness.
- `npm run check:c23` runs `tools/check-c23.sh` (formatting, strict C23 warnings, standalone headers, banned-call and VLA checks, Clang Static Analyzer, fatal ASan+UBSan, and seeded artifact parser fuzzing).
- `npm run typecheck` checks TypeScript, JavaScript, replay tests, and handwritten declarations; `npm run check:packed-consumer` verifies the packed tarball's declarations in an isolated consumer. See [`.fitchhub/standards-record.json`](../.fitchhub/standards-record.json) for pinned standards and standing waivers, and [code quality](./code-quality.md) for compiler and verification context.

`npm run verify` runs formatting, Oxlint, shell and workflow lint, size limits, waiver probes, action pin checks, platform smoke syntax checks, `typecheck`, and Vitest; `npm run check:c23` and `npm run check:packed-consumer` run the C23 and packed-consumer checks (all run in Linux CI). The live smoke helpers retain diagnostic artifacts in the directories they print. To choose their locations, set `ISOLATED` or `SMOKE_DIR`. The isolated helper removes copied authentication on exit.

## Dependency cooldown

`.npmrc` sets a two-day cooldown on fresh installs. Only the named official Pi host packages need same-day resolution. Release comparison fetches the exact previous version without a cooldown and verifies its integrity. `npm ci` and in-sync lockfile installs are unaffected.

Pi's Git installs depend on the root `prepare` hook: setting `ignore-scripts=true` in `.npmrc` leaves both `npm ci` and `npm install` without `dist/index.js`. npm 12 denies dependency scripts by default. Development and CI installs disable scripts explicitly, except when testing the real Git installation. The live Linux PTY runner builds only the allowlisted `node-pty` version because it has no Linux prebuild. Release qualification verifies the Bun and pnpm executable archives directly.

## Zod peer and bridge packaging

Keep the exact SDK peer `zod@4.6.6` external at the package root and keep the bridge's newer nested `zod` copies inside `bundledDependencies` (`test/package-metadata.test.ts`). Installing the bridge's Zod version at the root or deduplicating moves Zod into the bridge bundle and breaks `@cursor/sdk` peer resolution under Pi's `--legacy-peer-deps` installer. `scripts/qualify-zod-installers.mjs` verifies candidate tarballs across default npm, `npm --legacy-peer-deps`, `npm --omit=peer`, pnpm, and Bun under Node and Bun whenever runtime dependency metadata, lock graph, bundled files, or Zod references change.

## Maintainer Cursor SDK event capture

`npm run debug:sdk-events` captures direct `@cursor/sdk` timelines; `npm run debug:provider-events` (or `PI_CURSOR_SDK_EVENT_DEBUG=1`) captures provider/bridge/replay artifacts under gitignored `.debug/cursor-sdk-events/` (2 MiB per JSONL file). See [Cursor testing lessons](./cursor-testing-lessons.md#cursor-sdk-event-capture-probe).

## Compatibility, catalog snapshots, and releases

### Host compatibility

CI qualifies latest stable official Pi and current `fitchmultz/pi` `main` (`npm run check:compat` locally; `node scripts/ci-compatibility.mjs --automation <path>` in CI). For an uncommitted snapshot check against the development pin, run the command printed by `node scripts/ci-compatibility.mjs --help`. Apple Silicon macOS additionally runs `node --test test/platform-smoke-live-runner-pty.test.mjs` with native `node-pty`.

Linux runs shell, workflow, and C23 checks followed by `npm run check:static:built` once for formatting, lint, metadata, pure contracts, and platform tests. For each host, it builds the extension, runs `npm run check:runtime:built` (typechecks and host integration tests), and runs `node --test 'test/native-*.test.mjs'`. On a fresh checkout, `npm run check:runtime` includes the build so native test imports resolve during typechecking. macOS covers the filesystem, process, shell, ownership, and PTY contracts on official Pi.

To split Vitest across two workers, run `npm test -- --shard=1/2` and `npm test -- --shard=2/2` in separate built checkouts. Vitest distributes the CLI-heavy trust files separately from the other tests. Each worker shares one packed probe across its trust files, but each scenario gets a fresh project, home, and agent directory.

A green PR retains the tested merge tree, host pins, automation commit and successful lanes in `qualification-receipt`. A version-only release can reuse that evidence when the bump parent's tree and all selected inputs match. Otherwise the full checks use the fork artifact built during candidate preparation. Every release still tests the retained tarball on both hosts.

The development pin is separate from the Pi 1.9.0 runtime minimum. [Pi's packaging rules](https://github.com/earendil-works/pi/blob/v1.9.0/packages/coding-agent/docs/packages.md#L112) require `"*"` for host-provided peers. The minimum host already implements [native provider lookup](https://github.com/earendil-works/pi/blob/v1.9.0/packages/coding-agent/src/core/model-registry.ts#L237-L239), [extension settings](https://github.com/earendil-works/pi/blob/v1.9.0/packages/coding-agent/src/core/agent-session.ts#L3648) and [inactive tool registration](https://github.com/earendil-works/pi/blob/v1.9.0/packages/coding-agent/src/core/agent-session.ts#L3827). Pi 1.9.1 and later supply the `<model>` prompt section; Cursor's project context and skill edits leave it intact when present.

To check changes against the minimum host, run `node scripts/ci-compatibility.mjs --working-tree --official-only --versions 1.9.0`. This builds a scratch copy and runs native fixtures with a separate Pi install, temporary home and clean environment, so your Cursor store settings do not affect the check.

### Fallback catalog snapshots

```bash
CURSOR_API_KEY="your-key" npm run check:cursor-snapshots
CURSOR_API_KEY="your-key" npm run refresh:cursor-snapshots -- --write
CURSOR_API_KEY="your-key" npm run refresh:cursor-snapshots -- --write \
  --context-windows ~/.pi/agent/cursor-sdk-context-windows.json
```

`--check` exits `0` when current, `2` when stale (non-blocking warning in release CI), and `1` on auth/SDK errors. `.github/workflows/refresh-cursor-catalog.yml` updates `src/cursor-fallback-models.generated.ts` via `chore/refresh-cursor-catalog` PRs on `main`.

### Release qualification

For PR review fixes, continue the existing worker with `agent_runs(continue)` if one exists. Otherwise fix the issue in the parent session; delegate a first worker only for large independent changes. Delegated children cannot spawn children.

Follow the [shared npm release procedure](https://github.com/fitchmultz/.github#automatic-npm-releases) (including [recovery](https://github.com/fitchmultz/.github/blob/main/docs/npm-releases.md#recovery-and-superseding-a-failed-version) and [superseding failed unpublished versions](https://github.com/fitchmultz/.github/blob/main/docs/npm-releases.md#recovery-and-superseding-a-failed-version) via `npm-version.yml` `supersede-version` + `supersede-source`).

[Candidate qualification](../.github/workflows/release-qualification.yml) recreates the selected official Pi host and checks it against the retained candidate's host hashes. It then runs three steps:

1. `node scripts/release-review.mjs catalog` checks the live model catalog with the `CURSOR_CATALOG_API_KEY` secret passed as `CURSOR_API_KEY`. Drift warns; authentication and SDK errors block publication.
2. `node scripts/release-review.mjs release-prepare` verifies the candidate tarball and catalog receipt for this commit, GitHub run and attempt. It resolves the latest stable GitHub release, verifies the corresponding npm tarball and records the source diff and package identities in `scope.json`.
3. `node scripts/qualify-zod-installers.mjs` uses that scope and the verified official Pi CLI to [qualify affected consumers](#zod-peer-and-bridge-packaging) or record why the installer checks were skipped.

The workflow uploads the catalog receipt and log, release scope, and installer evidence. Run the offline qualification tests with `node --test test/release-review*.test.mjs`.
