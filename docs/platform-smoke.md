# Platform Smoke

Optional Crabbox-backed local-runtime matrix (`platform-smoke.config.mjs`, `scripts/platform-smoke.mjs`) plus single-suite/single-target runner for Apple Silicon macOS (`ssh` static localhost with `--reclaim`) and Linux/Ubuntu (`local-container`). Detailed transport, extraction, visual-detector, and registry rules live in [Platform Smoke Implementation Reference](./platform-smoke-implementation.md).

## Cost and selection policy

- Run offline gates first: `npm run verify` and `npm pack --dry-run`. Docs/metadata-only changes need zero paid runs.
- Reuse retained proof (`.artifacts/platform-smoke/latest.json`) when tested inputs are unchanged. When changed runtime/TUI behavior needs new live proof, run the single relevant suite on one target:
  ```bash
  node scripts/platform-smoke.mjs run --target macos --suite cursor-local-resume-restart
  ```
- `npm run smoke:platform:all` (`doctor` + `macos,ubuntu`) is an optional comprehensive local matrix, never an unconditional commit/release gate. Do not auto-retry paid failures before offline diagnosis.
- Paid Cursor Cloud checks (`npm run smoke:cloud`, `docs/evidence/cursor-cloud-smoke-matrix-latest.json`) are restricted strictly to PRs/issues explicitly focused on Cursor Cloud, and must verify `bc-*` archive/delete and throwaway-repo cleanup.

## Target session orchestration

Each target warms one Crabbox lease (`brew install openclaw/tap/crabbox`, `>= 0.26.0`, `CRABBOX_SYNC_GIT_SEED=false`), syncs the local checkout once, packs and installs the tarball into an isolated runtime tree (never testing via raw checkout `node_modules` when packed-install behavior is claimed), captures real PTY ANSI streams on the target, downloads bounded artifacts after every suite (including failures), renders ANSI through host-side `@xterm/xterm` + Playwright Chromium into PNGs, runs visual and JSONL assertions, and writes `lease-cleanup/` stop evidence.

The comprehensive entrypoint runs configured targets sequentially to avoid shared host, container, and Cursor API contention: the comprehensive path handles one target at a time, failing fast within a target and always recording lease-stop evidence before exiting or advancing.

## Prerequisites and commands

Required environment for live suites (`npm run smoke:platform:doctor` checks readiness without spending tokens):

- `CURSOR_API_KEY` (or `~/.pi/agent/auth.json` cursor entry)
- `crabbox` `>= 0.26.0` on `PATH` (or `PLATFORM_SMOKE_CRABBOX`), Docker/container runtime for `ubuntu`, and Playwright Chromium (`npx playwright install chromium`) on the macOS host for xterm PNG capture.

Key commands (`package.json#scripts`):

- `npm run check:platform-smoke` — syntax-check all smoke scripts (`node --check`).
- `npm run smoke:platform:doctor` — read-only host/target/auth readiness check.
- `node scripts/platform-smoke.mjs run --target <macos|ubuntu> --suite <suite-id>` — run one focused suite (`platform-build`, `cursor-native-visual-matrix`, `cursor-http1-live`, `cursor-bridge-visual-matrix`, `cursor-abort-cleanup`, or `cursor-local-resume-*`).
- `npm run smoke:local-resume:<lane>` — direct local-resume smoke lanes (`--safety`, `--tool-surface`, `--abort`, `--tree`, `--copy-switch`, `--fallback`, `--compaction`, `--default-dry-run`, `--cleanup`).

## Artifact, assertion, and redaction contract

- `smoke:platform` retains bounded runs under `.artifacts/platform-smoke/run-<timestamp>-<suffix>/` (pruning older `run-*` directories outside `artifactRetention` while preserving recent runs) and updates `.artifacts/platform-smoke/latest.json`.
- Transported bundles are pre-scanned and redacted for `CURSOR_API_KEY`, bearer/cookie/auth headers, and credential URLs; sensitive files (`auth.json`, `.env*`, keys) are never transported. See [Artifact transport and extraction](./platform-smoke-implementation.md#artifact-transport-and-extraction).
- Every suite writes `assertions.json` (`{ ok, checks, writtenAt }`) and, on failure, `failures.md` ([assertion output format](./platform-smoke-implementation.md#assertion-output-format)). No suite passes from stdout alone when persisted JSONL or rendered xterm/PNG card evidence is required.
