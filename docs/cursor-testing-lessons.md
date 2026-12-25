# Cursor Testing Lessons

Maintainer regression reference complementing [docs/development.md](./development.md) and [docs/platform-smoke.md](./platform-smoke.md).

## Harness & runtime boundaries

- **Integration boundaries over guessed mocks:** unit mocks that fabricate SDK stream ordering or Pi tool registries miss real failures (such as plan-mode tool stripping, `--legacy-peer-deps` peer hoisting, or duplicate replay cards). Anchor external assumptions in installed-package contract tests (`test/cursor-sdk-*-contract.test.ts`) and native host tests (`test/native-*.test.mjs`).
- **`context.tools` vs `pi.getActiveTools()`:** provider replay (`src/cursor-context-tools.ts`) inspects the outgoing request's `context.tools` snapshot (which an extension like plan mode can narrow per turn), whereas the loopback MCP bridge (`src/cursor-pi-tool-bridge-snapshot.ts`) snapshots Pi's live tool registry. Test both surfaces together when changing tool visibility.
- **Seed `auth.json` in isolated `HOME`:** interactive Pi resolves provider credentials from `~/.pi/agent/auth.json` as well as `CURSOR_API_KEY`. Isolated `/tmp` smoke harnesses (`scripts/isolated-cursor-smoke.sh`, `scripts/lib/cursor-smoke-env.mjs`) copy or seed `auth.json` into a private `HOME`, prepend `dirname(process.execPath)` to `PATH` so `#!/usr/bin/env node` shims use the validated Node binary, and clear inherited `PI_CURSOR_SDK_EVENT_DEBUG*` variables.

### SDK hook maintenance boundary

`@cursor/sdk` translates nested Claude-format command-hook denial/rewrite outputs in its local hook runtime (`test/cursor-sdk-hook-compatibility-contract.test.ts`), while Pi `tool_call` hooks govern only bridged `pi__*` tools and never intercept native Cursor SDK host tools. Preserve the verified MCP `callTool` (3600s) and `initialize`/`listTools` (10s) timeout override seam (`src/cursor-mcp-timeout-override.ts`) because `@cursor/sdk` 1.5+ defaults MCP tool calls to 120s and connection/tool discovery to 60s with no public timeout option.

## JSONL replay & usage verification

### What counts as a replay failure

`node scripts/validate-smoke-jsonl.mjs --replay-errors <dir>` scans persisted session JSONL for `isError: true` `toolResult` or assistant error records matching missing replay wrappers (`Tool grep/cursor/find/ls not found`). Successful `read` tool results whose file text merely mentions those strings are ignored so reading documentation never triggers a false positive.

When testing plan-mode or extension tool-stripping transitions, verify in a single persisted session that switching back to normal mode re-activates native replay wrappers without emitting `Tool ... not found` error cards (`SKIP_LIVE=1 npm run smoke:isolated` for offline pack/harness checks).

## Cursor SDK event capture probe

- `npm run debug:sdk-events -- --prompt "..."`: captures raw `@cursor/sdk` `run.stream()`, `onDelta`, and `onStep` timelines directly without Pi.
- `npm run debug:provider-events -- --prompt "..."` (or `PI_CURSOR_SDK_EVENT_DEBUG=1` in any Pi session): captures provider-level `on-delta.jsonl`, `on-step.jsonl`, `stream-events.jsonl`, `coordinator-events.jsonl` (including `discarded-incomplete-started-tool-call`), `display-decisions.jsonl`, and `summary.json` under gitignored `.debug/cursor-sdk-events/` (2 MiB cap per JSONL file with `artifact_truncated` marker).
- Never commit `.debug/` artifacts; raw event captures can contain prompt text, paths, and tool outputs. For bridged tool call triage without file capture, `PI_CURSOR_PI_TOOL_BRIDGE_DEBUG=1` writes scrubbed `[pi-cursor-sdk:bridge]` JSONL receipts (`mcp_initialized`, `mcp_tools_list`, request/result lifecycle) to `stderr` ([bridge diagnostics](./cursor-tool-surfaces.md#diagnosing-advertised-but-unused-bridge-tools)).

## Tool calls listed as plain text (#40 triage)

When assistant output prints tool descriptions (`Tool call`, `Cursor activity`, `call cursor-replay-…`, `browser_navigate`) as plain text instead of rendered Pi `toolCall` cards, inspect persisted session JSONL before classifying the bug:

- **Model narration (`#40`):** Assistant `text` blocks imitate tool transcripts without matching `toolCall` blocks. `src/context.ts` formats prior history as `Historical tool request/result/error` without implying unmatched requests completed, and never converts prose into tool calls or resends automatically.
- **Distinct failure classes (do not close `#40` as duplicate without JSONL):** display-only `cursor-replay-*` cards ([Cursor native tool replay](./cursor-native-tool-replay.md#live-bridge-vs-replay)), stale replay routing or plan-mode stripping (`Tool * not found` or `discarded-incomplete-started-tool-call` in `coordinator-events.jsonl`, `#52`), scrubbed SDK run/abort toasts (`#55`), and uncaught `ConnectError` / `ETIMEDOUT` process exits (`#43`).
- **Triage capture:** collect `pi --version`, `pi-cursor-sdk` version, model ID, exact prompt and prior turns, active `PI_CURSOR_*` / `--cursor-no-fast` flags, and redacted session JSONL from an isolated `HOME` (copy `~/.pi/agent/auth.json` with `chmod 600` and pass `--session-dir`). Add `npm run debug:provider-events` (or `PI_CURSOR_SDK_EVENT_DEBUG=1`) when diagnosing replay routing or bridge timing.
