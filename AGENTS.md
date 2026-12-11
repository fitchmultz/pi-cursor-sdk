# AGENTS.md

`pi-cursor-sdk` registers `@cursor/sdk`-backed local and cloud models under the `cursor` Pi provider. Package dependencies, Node/Pi baselines, and scripts live in `package.json`; TypeScript projects live in `tsconfig*.json` (`@typescript/typescript6` is dev-only for AST/SDK contract tests because TypeScript 7 exposes no stable compiler API).

Apple Silicon macOS and Linux are actively tested. Android (Termux) supports HTTP model discovery, Cursor Cloud, and the local SDK without native shell sandboxing. Windows (`win32`) support is best-effort and not tested in CI. If you encounter a Windows issue, please file an issue or open a PR.

## Hard engineering rules

- **Verify Cursor SDK contracts directly:** never guess what `@cursor/sdk` outputs, expects, or supports. Inspect `node_modules/@cursor/sdk` declarations/ESM and `https://cursor.com/docs/sdk/typescript` first, and back external SDK or Pi runtime assumptions with focused contract tests (`test/cursor-sdk-*-contract.test.ts`, `test/native-*.test.mjs`) rather than guessed mocks.
- **Pi-native UX first:** context windows are `@<context>` model variants (`shared/cursor-model-selection-identities.mjs`), thinking maps to Pi's native thinking metadata, and Cursor-only `fast` / non-default `plan` mode / local `http1` live in coordinated `ctx.ui.setStatus("cursor", ...)` (`cursor:local · fast:on|off|n/a`) while leaving the default Pi footer intact.
- **Static peer graph & build discipline:** keep every runtime subtree that imports `@earendil-works/*` or `typebox` in Pi's static extension graph so host peers resolve after `--omit=dev` / `--legacy-peer-deps` installs. Pi loads compiled `dist/index.js`—run `npm run build` after editing `src/` before any direct `pi -e .` invocation.
- **Zod peer vs bundled bridge closure:** keep `@cursor/sdk` and its required root `zod` peer unbundled while keeping the loopback MCP bridge closure (`@modelcontextprotocol/server`, `@modelcontextprotocol/hono`, `hono`, `@hono/node-server`, and its nested `zod` copies) in `bundledDependencies` (`test/package-metadata.test.ts`). Do not deduplicate the bridge's nested Zod into the package root.
- **Secrets and debug artifacts:** never store Cursor API keys in repo files, `~/.pi/agent/cursor-sdk.json`, tests, snapshots, or docs. Scrub SDK errors/diagnostics (`shared/cursor-sensitive-text.mjs`), keep `PI_CURSOR_SDK_EVENT_DEBUG=1` captures under gitignored `.debug/`, and keep the process-lifetime SDK log filter (`src/cursor-sdk-output-filter.ts`) intact so ambient `PI_CURSOR_SETTING_SOURCES=all` loads do not corrupt Pi's TUI.

## Cost-conscious verification & live-smoke policy

- **Offline first:** run focused Vitest owner suites (`npm test -- <file>`), `npm run typecheck`, `npm run check:platform-smoke`, and `npm pack --dry-run` (or `npm run verify`) first. Reuse valid retained proof when inputs are unchanged; docs/metadata-only changes require zero paid Cursor runs.
- **Minimal paid local proof:** when changed runtime/TUI behavior genuinely needs live proof not covered by offline/faux contracts, run the single smallest check on one representative environment (default live model: `cursor/grok-4.6:slow`, or `cursor/grok-4.6` if `:slow` is unavailable), such as a single `--suite` in `scripts/platform-smoke.mjs` (`docs/platform-smoke.md`). Never replay full paid matrices for routine coverage or auto-retry paid failures before offline diagnosis.
- **No routine Cursor Cloud runs:** do **not** run paid Cursor Cloud tests for generic PRs, releases, or incidental Cloud file touches. Paid Cloud checks are permitted **only** when the PR or issue is explicitly focused on Cursor Cloud, and every live `bc-*` agent created must have verified archive/delete cleanup. Keep offline Cloud unit/contract tests and automated Cursor PR reviews intact.
- **Compatibility targets:** qualify against latest stable official Pi and current `fitchmultz/pi` `main` on Apple Silicon macOS and Linux (`docs/development.md`). Verify session, resume, lifecycle, and cleanup claims from persisted JSONL/sidecar entries and rendered PNGs (`npm run smoke:visual`), never assistant text alone.

## PR review & release review gate (maintainer)

### Release review gate (maintainer)

- Before every commit, push, or release, run the independent thermo-nuclear maintainability review on the exact diff via `scripts/release-review.mjs` (`pre-commit`, `pre-push`, or `release`; see `docs/development.md`), remediate every material finding, and re-run until zero material findings remain.
- When remediating PR review findings, reuse the existing lane worker via `agent_runs(continue)` when one exists; otherwise apply fixes directly in the warm parent session (or delegate a first worker only for large independent changes rather than spawning a cold replacement for an existing worker). Delegated children cannot spawn children.

## Non-obvious CLI / VM caveats

- Use `./node_modules/.bin/pi -e .` when global `pi` is absent from `PATH`, redirect `-p` stdout to a file rather than piping through `head`/`tail` (which buffers streaming output), and pass `--session-dir` / `--session-id` (never `--no-session`) whenever testing session ledgers, resume, branching, or `/cursor-cloud`.
