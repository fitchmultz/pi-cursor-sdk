# Cursor Model UX Spec

> Maintainer design contract for `pi-cursor-sdk` (`src/`). For user setup and flags, see [README](../README.md) and [docs/reference.md](./reference.md).

## Source of Truth

- `Cursor.models.list()` (`@cursor/sdk`) is the authority for model IDs, parameters (`optimize_for`, `fast`, `context`, `reasoning`, `effort`, `reasoning_effort`, `thinking`), and unambiguous aliases (`src/model-discovery.ts`, `shared/cursor-model-selection-identities.mjs`). Shared generic aliases across distinct base models are skipped.
- Startup and auth mutations stay cache-only (`live` -> `cache` -> `bundled` provenance); `/cursor-refresh-models` triggers live publication. Note: official Pi has a known file-backed startup refresh race (#337; fixed in `fitchmultz/pi#190`) that can briefly leave bundled fallback models active until refreshed.
- `PI_CURSOR_HIDE_MODELS_WHEN_LOGGED_OUT=1` hides unauthenticated picker/`--list-models` rows without blocking explicit CLI `--model` selection or `/login`.

### Refresh Current Cursor Matrix

`npm run check:cursor-snapshots` verifies `src/cursor-fallback-models.generated.ts` against the live Cursor catalog (`0` current, `2` stale, `1` error); `npm run refresh:cursor-snapshots -- --write` updates it (and `.github/workflows/refresh-cursor-catalog.yml` opens `chore/refresh-cursor-catalog` PRs on `main`). Checkpoint-derived default/non-Max context windows live in `src/bundled-context-windows.ts`.

## Model Registration, Router, Thinking, Context, and Fast

- **Cursor Router (`auto-smart`):** the bare ID follows the catalog default. Each advertised `optimize_for` value adds a selectable `cursor/auto-smart@<value>` row, including the current default. The suffix uses the SDK value, not the label: Auto Balance is `@balanced`. Pi sends the base SDK ID and the chosen parameter. Router modes inherit the base context window unless a mode-specific measurement exists.
- **Unavailable Router modes:** Pi substitutes a different model when a saved default misses exact lookup. Keep known Router IDs in `getModels()` for exact lookup, filter missing modes out of `getAvailable()` even when aliases are enabled, and reject them before dispatch. Only the active catalog supplies selection parameters.
- **Context variants (`@<context>`):** models exposing `context` register explicit `cursor/<id>@<context>` rows (plus the default base row when applicable) so `contextWindow`, compaction, and overflow recovery stay exact without overloading Pi's `:<thinking>` suffix.
- **Thinking / effort:** `reasoning`, `effort`, `reasoning_effort`, and boolean `thinking` map onto Pi's native thinking levels (`Shift+Tab`, `--thinking`, or final `:<level>` suffix). Models without a controllable SDK parameter show `thinking=no` in `--list-models` while still rendering emitted thinking deltas.
- **Fast state & virtual aliases:** `fast` is extension session/user state (`/cursor-fast`, `--cursor-fast`, `--cursor-no-fast`), plus selection-only `:fast` / `:slow` virtual model aliases so subagents can override fast/slow per launch without mutating shared session state.
- **Cursor SDK mode (`agent` | `plan`):** session-scoped via `/cursor-mode` or `--cursor-mode` (separate from Pi's own plan-mode extension).
- **Footer:** default Pi footer stays untouched; `ctx.ui.setStatus("cursor", ...)` renders `cursor:local · fast:on|off|n/a` or `cursor:cloud · fast:n/a` plus optional `· plan` and `· http1` (`PI_CURSOR_FOOTER=0` hides it).

## Prompt, Rules Deduplication, and Tool Surfaces

- **Request equivalence & images (`src/cursor-pi-context.ts`, `src/cursor-request-provenance.ts`):** native `before_provider_headers` receipts capture canonical `SessionManager.buildSessionProjection()` scalars. Image bytes are forwarded only from the latest pending native user turn; earlier image turns keep `[image omitted from transcript]` with explicit prompt guidance to ask before guessing visual details. Historical tool turns serialize as `Historical tool request/result/error`.
- **`AGENTS.md`, `CLAUDE.md` and `CLAUDE.local.md` deduplication (`src/cursor-agents-context.ts`):** Local `cursor/*` models filter overlapping Pi project instructions only when `project` is enabled in `PI_CURSOR_SETTING_SOURCES`. Cursor uses the Git root, or the working directory outside Git. Instructions above that root stay in Pi. Nested project files qualify only when a Git root exists and is not the home directory itself. Hidden subdirectories and links outside the workspace are excluded. The `user` source alone does not remove Pi instructions. When enabled alongside `project`, it keeps instructions under `~/.cursor` in Pi. A forced prompt changes only when its serialized Pi project section matches exactly. Set `PI_CURSOR_PRESERVE_PI_AGENTS_MD=1` to keep all Pi instructions.
- **Tool surfaces (`docs/cursor-tool-surfaces.md`, `docs/cursor-native-tool-replay.md`):**
  1. Native Cursor SDK host tools (default on; `PI_CURSOR_NATIVE_TOOLS=0` switches ordinary LOCAL runs to `tools: ["mcp"]` and rejects opposite-policy continuation unless cleared with `/cursor-abort`).
  2. Tokenized loopback MCP v2 bridge (`pi__*` tools from `buildCursorPiToolBridgeSnapshot()`, hiding overlapping built-ins unless `PI_CURSOR_EXPOSE_BUILTIN_TOOLS=1`; optional `cursor_ask_question` via `PI_CURSOR_ASK_QUESTION=1` and `cursor_activate_skill` for visible Pi skills). Bridge tool results resolve into the same live Cursor run; idle live runs dispose after `PI_CURSOR_LIVE_RUN_IDLE_DISPOSE_MS` (default 300000 ms).
  3. Display-only native replay cards (`cursor-replay-*`) rendered from recorded SDK completions without re-executing work.

## Context and accounting boundaries

- Native Pi usage (`src/cursor-usage-accounting.ts`) reports coherent current-context tokens (`input = inputTokens - cacheRead - cacheWrite`, `totalTokens = inputTokens + outputTokens` for attributable LOCAL `turn-ended` events); split native tool batches and terminal post-tool `stop` deliveries use matching or untaken trailing `model-call-completed` usage when turn usage is unavailable. Cumulative bills never enter native context totals.
- `src/cursor-usage-ledger.ts` and `/cursor-usage` (`view|refresh|export|help`) record append-only, fsynced per-session-ID journals (16 MiB cap, `0600` POSIX permissions) separating raw turn telemetry, terminal outcomes, and bounded `Agent.getUsage()` snapshots (whose disjoint categories already include cache without double subtraction).
- LOCAL compaction and `/tree` summaries (`src/cursor-provider-turn-summary.ts`) run in fresh, non-pooled ephemeral agents (`tools: []`, `settingSources: []`, no bridge/manifest/resume/lineage) and await store disposal before terminal emission.

## Storage and Multi-session Embedding

- **Local store ownership (`src/cursor-custom-store-path.ts`, `src/cursor-session-store.ts`):** persistent LOCAL stores use `PI_CURSOR_SDK_STATE_ROOT > user local.storeRoot > default`, enforcing no-follow directory descriptors, `0700` private creation, and process-wide atomic `(storeRoot, agentId)` claims (`src/cursor-local-agent-ownership.ts`) released only after proven SDK disposal.
- **Cloud durability (`src/cursor-cloud-lifecycle.ts`):** Cloud runs require a persisted Pi session, HTTPS-only repo URLs without userinfo/query/fragment, explicit first-use acknowledgement, and fsynced sidecar + branch-anchor lifecycle records before/after `Agent.create()` and `/cursor-cloud archive|delete`.

### Multi-session embedding

Each `ExtensionAPI` issues one-shot `before_provider_headers` receipts (`src/cursor-provider-binding.ts`). Whether `ModelRuntime` instances are independent or shared, the active session that issued the receipt serves the turn with its own pool, bridge, settings, replay state and journal. A shared runtime can route the receipt through an unstarted bootstrap or a sibling's registration, even after that sibling shuts down. Unbound, shut-down and disposed receipt owners cannot serve turns.

Catalog refresh and publication stay with the serving provider registration. When the serving registration shuts down on a shared runtime, it hands registration to a surviving live sibling on that same runtime so catalog refresh and publication stay active without a reload; a closed registration still skips both if invoked directly. Process-global SDK HTTP/1.1 overrides clear on shutdown only when no started live session remains across module copies.

Receipt-less `ctx.modelRegistry.complete(...)` and `streamSimple(...)` calls run as isolated, tool-less local summaries in the owning session's module. A nonblank `sessionId` must identify exactly one live registration, even through a shared bootstrap. Unknown, shut-down or ambiguous IDs never fall back to another session. Without an ID, only the sole live session's own registration can serve the call; an unstarted bootstrap reports `binding is not active`. Closed registrations reject all receipt-less calls. Reused receipts and receipt-less Cloud calls are rejected.

## Discovered Model Examples

### `composer-2.5` / `gpt-6.3-astra` / `claude-opus-5-5`

- `composer-2.5` (`fast` parameter; alias `composer-2-5`): registers `cursor/composer-2.5` plus `:fast` / `:slow` selection aliases.
- `gpt-6.3-astra` (`context` + `reasoning` + `fast`): registers `@272k` and `@1m` variants with `:fast` / `:slow` aliases. Pi thinking levels select `reasoning`.
- `claude-opus-5-5` (`context` + `effort` + `fast`): registers `@300k` and `@1m` variants with `:fast` / `:slow` aliases. Pi thinking levels select `effort`.

### `grok-4.5`

Exposes `effort` and `fast` parameters in the generated Cursor catalog (`cursor/grok-4.5`, `:fast`, `:slow`, native thinking effort).

### `grok-4.6`

Exposes `effort` (`low`, `medium`, `high`, `xhigh`) and `fast` parameters (`cursor/grok-4.6`, `:fast`, `:slow`), serving as the default live smoke model (`cursor/grok-4.6:slow` / `cursor/grok-4.6`).
