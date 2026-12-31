# pi-cursor-sdk

Follow the [agent baseline](https://fitchhub.com/standards/agent-baseline.md), [Oxlint and Oxfmt standard](https://fitchhub.com/standards/oxlint-oxfmt.md), and [ISO C23 standard](https://fitchhub.com/standards/c23.md). Pinned versions and any standing waivers live in [`.fitchhub/standards-record.json`](.fitchhub/standards-record.json); see [code quality](docs/code-quality.md) for scope and verification context.

## Overview

`pi-cursor-sdk` registers `@cursor/sdk`-backed local and cloud models under the `cursor` Pi provider. Package dependencies, Node/Pi baselines, and scripts live in `package.json`; TypeScript projects live in `tsconfig*.json` (`@typescript/typescript6` is dev-only for AST/SDK contract tests because TypeScript 7 exposes no stable compiler API).

Apple Silicon macOS and Linux are actively tested. Android (Termux) supports HTTP model discovery, Cursor Cloud, and the local SDK without native shell sandboxing. Windows (`win32`) support is best-effort and not tested in CI. If you encounter a Windows issue, please file an issue or open a PR.

Install with `pi install npm:pi-cursor-sdk`. Pi loads `dist/index.js` on official Pi and Fitch Pi. Local agents can call Pi tools; Cloud agents run remotely without that bridge.

## Architecture and code map

1. `src/index.ts` wires the extension. `src/cursor-provider-binding.ts` registers the provider; `src/cursor-state.ts` and `src/cursor-runtime-state.ts` own model controls and local/Cloud selection.
2. Follow `src/cursor-provider-turn-coordinator.ts` through `src/cursor-provider-turn-prepare.ts` (Cloud creation or local acquisition), `src/cursor-provider-turn-send.ts` and `src/cursor-provider-turn-finalize.ts`. Isolated summaries use `src/cursor-provider-turn-summary.ts`.
3. `src/cursor-pi-tool-bridge.ts` exposes callable Pi tools. Trace recorded Cursor results separately through `src/cursor-native-replay-routing.ts` and `src/cursor-native-tool-display-replay.ts`. Replay cannot intercept work that already ran.
4. `src/cursor-session-agent.ts` manages SDK agent reuse. Follow `src/cursor-session-agent-resume.ts`, `src/cursor-session-store.ts` and `src/cursor-session-agent-cleanup.ts` for persisted state. Billing records live in `src/cursor-usage-ledger.ts`.

## Documentation map

- Human: [README](README.md) for setup; [reference](docs/reference.md) for flags, storage, Cloud and troubleshooting.
- Agent (contributor/explorer): [tool boundaries](docs/cursor-tool-surfaces.md), [native replay](docs/cursor-native-tool-replay.md), [model selection](docs/cursor-model-ux-spec.md).
- Agent (contributor/explorer): [development and releases](docs/development.md), [testing lessons](docs/cursor-testing-lessons.md), [platform smoke guide](docs/platform-smoke.md), [smoke implementation](docs/platform-smoke-implementation.md) and [Cloud evidence](docs/evidence/cursor-cloud-smoke-matrix-latest.json).

## Invariants and gotchas

- **Search before writing:** Before writing new code, search the repository for existing functions that already do what you need, and call them instead of writing your own.
- **Verify Cursor SDK contracts directly:** never guess what `@cursor/sdk` outputs, expects, or supports. Inspect `node_modules/@cursor/sdk` declarations/ESM and `https://cursor.com/docs/sdk/typescript` first, and back external SDK or Pi runtime assumptions with focused contract tests (`test/cursor-sdk-*-contract.test.ts`, `test/native-*.test.mjs`) rather than guessed mocks.
- **Pi-native UX first:** context windows are `@<context>` model variants (`shared/cursor-model-selection-identities.mjs`), thinking maps to Pi's native thinking metadata, and Cursor-only `fast` / non-default `plan` mode / local `http1` live in coordinated `ctx.ui.setStatus("cursor", ...)` (`cursor:local · fast:on|off|n/a`) while leaving the default Pi footer intact.
- **Static peer graph & build discipline:** keep every runtime subtree that imports `@earendil-works/*` or `typebox` in Pi's static extension graph so host peers resolve after `--omit=dev` / `--legacy-peer-deps` installs. Pi loads compiled `dist/index.js`—run `npm run build` after editing `src/` before any direct `pi -e .` invocation.
- **Zod peer vs bundled bridge closure:** keep `@cursor/sdk` and its required root `zod` peer unbundled while keeping the loopback MCP bridge closure (`@modelcontextprotocol/server`, `@modelcontextprotocol/hono`, `hono`, `@hono/node-server`, and its nested `zod` copies) in `bundledDependencies` (`test/package-metadata.test.ts`). Do not deduplicate the bridge's nested Zod into the package root.
- **Secrets and debug artifacts:** never store Cursor API keys in repo files, `~/.pi/agent/cursor-sdk.json`, tests, snapshots, or docs. Scrub SDK errors/diagnostics (`shared/cursor-sensitive-text.mjs`), keep `PI_CURSOR_SDK_EVENT_DEBUG=1` captures under gitignored `.debug/`, and keep the process-lifetime SDK log filter (`src/cursor-sdk-output-filter.ts`) intact so ambient `PI_CURSOR_SETTING_SOURCES=all` loads do not corrupt Pi's TUI.
- Keep `pi-cursor-sdk` in README for `scripts/platform-smoke/scenarios.mjs`. `test/package-metadata.test.ts` checks CHANGELOG and the model UX spec; `test/smoke-tooling.test.ts` checks replay coverage in `docs/platform-smoke-implementation.md`.
- Use `./node_modules/.bin/pi -e .` when global `pi` is absent from `PATH`, redirect `-p` stdout to a file rather than piping through `head`/`tail` (which buffers streaming output), and pass `--session-dir` / `--session-id` (never `--no-session`) whenever testing session ledgers, resume, branching, or `/cursor-cloud`.

## Verification

- **Formatting and static checks:** `npm run format:check` covers maintained docs, JSON, YAML, and code. Run `npm run lint` for type-aware Oxlint, `npm run lint:shell` for Bash and ShellCheck, `npm run lint:workflows` for actionlint with ShellCheck, `npm run check:actions` for workflow pin verification, `npm run check:size` for byte and line limits, `npm run check:waivers` for `.fitchhub/standards-record.json` validation, and `npm run check:c23` for ISO C23 checks. Use the [pinned tools](docs/development.md#static-checks).
- **Types and packed consumer:** build before `npm run typecheck` so the native tests resolve internal declarations. `npm run check:packed-consumer` installs the tarball and real peers in an isolated consumer (registry access may be needed). Keep same-stem `.d.mts` globs out of `tsconfig.check.json`; TypeScript otherwise skips the `.mjs` implementations. Keep negative tests in `*.test-d.ts` or `*.spec-d.ts`.
- **Docs and metadata:** `npm run verify` and `npm pack --dry-run` are offline checks. No paid Cursor runs.
- **Release qualification:** [release CI](docs/development.md#release-qualification) checks the live Cursor catalog and runs `scripts/qualify-zod-installers.mjs` against the retained candidate.
- **Runtime:** `npm run check:compat` builds, runs the offline suite and checks native compatibility. Start with focused tests via `npm test -- <file>`. Reuse valid proof for unchanged inputs.
- **Minimal paid local proof:** when changed runtime/TUI behavior genuinely needs live proof not covered by offline/faux contracts, run the single smallest check on one representative environment (default live model: `cursor/grok-4.6:slow`, or `cursor/grok-4.6` if `:slow` is unavailable), such as a single `--suite` in `scripts/platform-smoke.mjs` (`docs/platform-smoke.md`). Never replay full paid matrices for routine coverage or auto-retry paid failures before offline diagnosis.
- **No routine Cursor Cloud runs:** do **not** run paid Cursor Cloud tests for generic PRs, releases, or incidental Cloud file touches. Paid Cloud checks are permitted **only** when the PR or issue is explicitly focused on Cursor Cloud, and every live `bc-*` agent created must have verified archive/delete cleanup. Keep offline Cloud unit/contract tests and automated Cursor PR reviews intact.
- **Compatibility targets:** qualify against latest stable official Pi and current `fitchmultz/pi` `main` on Apple Silicon macOS and Linux (`docs/development.md`). Verify session, resume, lifecycle, and cleanup claims from persisted JSONL/sidecar entries and rendered PNGs (`npm run smoke:visual`), never assistant text alone.
