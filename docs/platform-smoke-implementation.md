# Platform Smoke Implementation Reference

Companion to [Platform Smoke](./platform-smoke.md) covering bundle transport, `openat` extraction, host visual card detection, and `CURSOR_TOOL_PRESENTATION_SPECS` visual-matrix classification.

## Artifact transport and extraction

Target runners package eligible bounded text artifacts into `{ files: [{ path, contentBase64, size }] }` (max 512 files, 5 MiB/file, 40 MiB decoded, 64 MiB JSON, 20 MiB gzip). Every regular file is descriptor-scanned for UTF-8/UTF-16/UTF-32 secret signatures (`CURSOR_API_KEY`, auth headers/tokens, credential URLs) before eligibility; sensitive files (`.env*`, `auth.json`, `*.pem`, `*.key`, SSH keys) fail if leaked and are never transported. Directories are traversed with `O_DIRECTORY|O_NOFOLLOW` identity checks.

Small bundles emit inline between `PLATFORM_LIVE_BUNDLE_JSON_START` / `END`; larger bundles write `.platform-artifact-bundle.gz` (`O_NOFOLLOW|O_EXCL`) and transfer in 32 KiB Crabbox chunks. On POSIX hosts, `artifact-openat-extract.c` validates the frame and extracts component-by-component with `mkdirat`/`openat` (`O_NOFOLLOW`, `O_EXCL`), rolling back created entries if identity drifts (`committed`, `rejected`, `rolled-back`, `rollback-incomplete`, or `unknown`).

### Assertion output format

Each suite writes `assertions.json` (`{ ok, checks: [{ id, ok, error? }], writtenAt }`). When any check fails, `failures.md` is written with `# Assertion Failures`, one `- **<id>**: <error>` bullet per failure, and `Total: <count> failure(s)`.

## Visual evidence detector

Host rendering (`scripts/platform-smoke/render-ansi.mjs`, `visual-evidence.mjs`, `card-detect.mjs`; tested by `node --test test/platform-smoke-rendered-cards.test.mjs`) feeds raw PTY ANSI into `@xterm/xterm` + Playwright Chromium, matches rendered buffer lines against tool-result card patterns (ignoring prompt instructions), scrolls to each card to capture `cards/<evidence-id>.png` + `visual-evidence.json` + `cards.json`, and cross-checks persisted session JSONL.

## Registry visual classification

Every `CURSOR_TOOL_PRESENTATION_SPECS` entry (`src/cursor-tool-presentation-registry.ts`) is classified below; `test/smoke-tooling.test.ts` enforces completeness and non-empty exclusion rationales.

Required deterministic cards:

- `read`
- `grep`
- `glob` / find
- `shell`
- `write`
- `edit`
- failed `read`

Excluded from release visual matrix with required rationale:

- `ls`: smoke models (originally observed on `composer-2.5` and retained for the current `cursor/grok-4.6` smoke suite) do not route the deterministic source-enumeration step through the native `ls` surface reliably; the suite instead gates that behavior through a successful native `find` result for `src/cursor-provider.ts`.
- `delete`: destructive and redundant with file mutation card coverage.
- `readLints`: dependent on target diagnostics state.
- `updateTodos`: model workflow dependent.
- `createPlan`: model workflow dependent.
- `task`: model/task orchestration dependent.
- `generateImage`: external image generation surface.
- `mcp`: separate MCP integration surface beyond built-in bridge smoke.
- `semSearch`: semantic index state dependent.
- `recordScreen`: desktop capture dependency outside terminal smoke.
- `webSearch`: network/search dependent.
- `webFetch`: network dependent.

## Platform command rendering

`scripts/platform-smoke/scenarios.mjs` stores POSIX shell snippets for Apple Silicon macOS and Ubuntu and expands `{{key}}` placeholders via `renderPrompt(scenario)` while keeping `finalMarker` strings out of rendered prompts (`test/smoke-tooling.test.ts`).
