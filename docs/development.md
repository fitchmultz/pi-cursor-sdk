# Development and releases

Start with [README](../README.md) for installation and [docs/reference.md](./reference.md) for runtime configuration. Scripts and Node/Pi baselines live in `package.json`.

## Maintainer cost-conscious verification

- Run focused offline owner tests (`npm test -- test/cursor-state.test.ts`), `npm run typecheck`, `npm run check:platform-smoke`, and `npm pack --dry-run` (or `npm run verify`) first. Reuse valid retained evidence when inputs are unchanged; docs/metadata-only changes require no paid runs.
- Use live Cursor calls only when changed runtime/TUI behavior needs real-service proof not covered offline, selecting one targeted check on one representative environment ([docs/platform-smoke.md](./platform-smoke.md)). For visual card changes, `npm run smoke:visual` renders an offscreen tmux PTY through `@xterm/xterm` + Playwright (or `--no-screenshot` + `agent_browser` on generated HTML) in isolated native-replay mode; `npm run smoke:live` and `npm run smoke:isolated` (`SKIP_LIVE=1` for offline pack checks) cover inner-loop smoke subsets.
- Paid Cursor Cloud runs are prohibited for generic PRs and releases; only PRs/issues explicitly focused on Cursor Cloud may run a focused Cloud check with verified `bc-*` cleanup.

## Dependency cooldown

`.npmrc` sets `min-release-age=2` (2-day cooldown on fresh third-party installs; `@earendil-works/*`, `@fitchmultz/*`, and `pi-cursor-sdk` are exempt by package name only). `npm ci` and in-sync lockfile installs are unaffected. Wait out the 2-day window by default; for urgent security fixes, use a reviewed `min-release-age-exclude[]` entry or one-off `--min-release-age=0` rather than removing `.npmrc`.

## Zod peer and bridge packaging

Keep the exact SDK peer `zod@4.6.6` external at the package root and keep the bridge's newer nested `zod` copies inside `bundledDependencies` (`test/package-metadata.test.ts`). Installing the bridge's Zod version at the root or deduplicating moves Zod into the bridge bundle and breaks `@cursor/sdk` peer resolution under Pi's `--legacy-peer-deps` installer. `scripts/qualify-zod-installers.mjs` verifies candidate tarballs across default npm, `npm --legacy-peer-deps`, `npm --omit=peer`, pnpm, and Bun under Node and Bun whenever runtime dependency metadata, lock graph, bundled files, or Zod references change.

## Maintainer Cursor SDK event capture

`npm run debug:sdk-events` captures direct `@cursor/sdk` timelines; `npm run debug:provider-events` (or `PI_CURSOR_SDK_EVENT_DEBUG=1`) captures provider/bridge/replay artifacts under gitignored `.debug/cursor-sdk-events/` (2 MiB per JSONL file). See [Cursor testing lessons](./cursor-testing-lessons.md#cursor-sdk-event-capture-probe).

## Compatibility, catalog snapshots, and release review

### Host compatibility

CI qualifies latest stable official Pi and current `fitchmultz/pi` `main` (`npm run check:compat` locally; `node scripts/ci-compatibility.mjs --automation <path>` in CI). For an uncommitted snapshot check against the development pin, run the command printed by `node scripts/ci-compatibility.mjs --help`. Apple Silicon macOS additionally runs `node --test test/platform-smoke-live-runner-pty.test.mjs` with native `node-pty`.

Linux runs `npm run check:static` once for tooling, metadata, pure contracts and platform tests. It runs `npm run check:runtime` (typechecks and host integration tests) and native contracts on each host. macOS covers the filesystem, process, shell, ownership and PTY contracts on official Pi. The trust shards share the packed probe; each scenario gets a fresh project, home and agent directory.

A green PR retains the tested merge tree, host pins, automation commit and successful lanes in `qualification-receipt`. A version-only release can reuse that evidence when the bump parent's tree and all selected inputs match. Otherwise the full checks use the fork artifact built during candidate preparation. Every release still tests the retained tarball on both hosts and reviews the exact candidate.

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

### Review and release qualification (`scripts/release-review.mjs`)

Before every commit, push or release, run the independent maintainability review on the exact diff with `scripts/release-review.mjs` (`pre-commit`, `pre-push` or `release`). Fix all material findings and repeat until none remain.

For PR review fixes, continue the existing worker with `agent_runs(continue)` if one exists. Otherwise fix the issue in the parent session; delegate a first worker only for large independent changes. Delegated children cannot spawn children.

Follow the [shared npm release procedure](https://github.com/fitchmultz/.github#automatic-npm-releases) (including [recovery](https://github.com/fitchmultz/.github/blob/main/docs/npm-releases.md#recovery-and-superseding-a-failed-version) and [superseding failed unpublished versions](https://github.com/fitchmultz/.github/blob/main/docs/npm-releases.md#recovery-and-superseding-a-failed-version) via `npm-version.yml` `supersede-version` + `supersede-source`).

`scripts/release-review.mjs` runs read-only Pi reviews in an isolated `HOME` using `ZAI_API_KEY` and `PI_RELEASE_REVIEW_SKILL` (default model `glm-5.3-flash`, overridable via `PI_RELEASE_REVIEW_MODEL`; optional `--review-context PATH`), enforcing full changed-file read coverage (`scripts/lib/release-review-read-coverage.mjs`):

```bash
node scripts/release-review.mjs pre-commit --receipt /tmp/pre-commit-review.json
node scripts/release-review.mjs pre-push --base "$OUTGOING_BASE_SHA" --receipt /tmp/pre-push-review.json
```

Large reviews use fresh native Pi sessions for bounded groups of related files and diff blocks. `read_review_group` opens each original and verifies the exact bytes, including lines too long for Pi’s standard `read`. Byte-identical copies and complete creation/deletion hunks share one presentation. The gate verifies each tool result against its assignment and requires a complete verdict with no material findings from every session. A file that doubles as verification context is assigned once with both roles. Compaction requires a fresh group read and fails synthesis outright because reopening the reports cannot restore selected slices. For multiple groups, a final reviewer reads all reports and can reopen hash-verified byte ranges with `read_review_slice` to assess interactions. The reports and all requested slices share one group’s byte budget. The receipt links the per-group evidence in `<receipt>.groups/`.

Release qualification binds `catalog --receipt PATH`, `release-prepare --source SHA --release-source SHA --artifact DIR --catalog-receipt PATH --evidence DIR`, and `release --source SHA --release-source SHA --evidence DIR --receipt PATH` to the same `GITHUB_RUN_ID` and `GITHUB_RUN_ATTEMPT`. Focused offline tests: `node --test test/release-review.test.mjs test/release-review-read-coverage.test.mjs test/release-review-github.test.mjs test/release-review-npm.test.mjs`.
