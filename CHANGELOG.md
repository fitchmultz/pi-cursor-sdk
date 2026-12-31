# Changelog

**Release preparation is not a publication receipt:** confirm the exact version, source and artifact integrity in npm/GitHub publication records before relying on availability. No issue is closed by preparation alone.

## Unreleased

## 0.5.74 - 2026-12-31

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Supersedes unpublished 0.5.73 from 43eac57823fc4d6fe65b286d717c812314dfe3f1. Includes all changes since v0.5.72; the original release records remain unchanged.

- Verify Cursor SDK package contracts and pin release automation to one revision (#631) ([9c02688](https://github.com/fitchmultz/pi-cursor-sdk/commit/9c02688eb21f22b53ed8225bd5c4c724cf4651da))

### What's Changed

- ci: batch npm version checks and Cursor catalog refreshes weekly (PIF-450) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/616
- fix: harden script lifetimes, C23 extractor, strict TS 7.1.2, and Oxlint/Oxfmt baseline (PIF-454) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/617
- perf: remove duplicate tool settle, cache durable frames, optimize replay queues and SDK loading by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/618
- chore: adopt FitchHub standards v1.5, Oxlint/Oxfmt v6.2, and ISO C23 v1.2 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/619
- Build the extension before runtime checks on fresh checkouts by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/620
- chore(ci): move CI and platform-smoke pins from Node 24 to Node 26 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/621
- chore(smoke): pin cimg/node base image to 26.15.1 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/622
- chore: format CHANGELOG.md for oxfmt by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/623
- chore: add format script for oxfmt so automated releases format CHANGELOG.md by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/624
- fix: keep stay_silent out of the Cursor tool bridge by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/625
- fix: prevent stale live catalog refresh notices and harden flaky tests by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/626
- chore: adopt FitchHub engineering standards v1.8, Oxlint/Oxfmt v6.4, and ISO C23 v1.4 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/628
- chore: resolve PR #628 standards audit follow-ups by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/629
- Verify Cursor SDK package contracts and pin release automation to one revision by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/631

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.72...v0.5.74

## 0.5.73 - 2026-12-28

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- ci: batch npm version checks and Cursor catalog refreshes weekly (PIF-450) (#616) ([53477d9](https://github.com/fitchmultz/pi-cursor-sdk/commit/53477d9888995e8f44c7472cfa0877c72ea07a03))

### What's Changed

- ci: batch npm version checks and Cursor catalog refreshes weekly (PIF-450) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/616
- fix: harden script lifetimes, C23 extractor, strict TS 7.1.2, and Oxlint/Oxfmt baseline (PIF-454) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/617
- perf: remove duplicate tool settle, cache durable frames, optimize replay queues and SDK loading by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/618
- chore: adopt FitchHub standards v1.5, Oxlint/Oxfmt v6.2, and ISO C23 v1.2 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/619
- Build the extension before runtime checks on fresh checkouts by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/620
- chore(ci): move CI and platform-smoke pins from Node 24 to Node 26 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/621
- chore(smoke): pin cimg/node base image to 26.15.1 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/622

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.72...v0.5.73

## 0.5.72 - 2026-12-26

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- docs: refresh Cursor model examples for GPT-6.3 Astra and Claude Opus 5.5 (#612) ([12d72c6](https://github.com/fitchmultz/pi-cursor-sdk/commit/12d72c6bd5ccf201cdb15f51574e0ee3856a5bed))

### What's Changed

- docs: refresh model examples to gpt-6.3-astra and claude-opus-5-5 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/612
- docs: update fallback model count and verified official Pi 1.11.0 refresh race evidence by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/613
- Test the Cursor provider against Pi 1.12.0 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/614
- Remove the Z.ai release review and keep Cursor and Zod checks (PIF-448) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/615

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.71...v0.5.72

## 0.5.71 - 2026-12-21

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Test the Cursor provider against Pi 1.11.0 (#610) ([fbe29d0](https://github.com/fitchmultz/pi-cursor-sdk/commit/fbe29d087ccc94c059376ed13bced36b9ccb09c6))

### What's Changed

- Test the Cursor provider against Pi 1.11.0 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/610

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.70...v0.5.71

## 0.5.70 - 2026-12-19

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- chore(catalog): refresh Cursor fallback model snapshots (#606) ([038d4ba](https://github.com/fitchmultz/pi-cursor-sdk/commit/038d4ba2fa3188c139f397db9f746fc0f527cf45))

### What's Changed

- chore(catalog): refresh Cursor fallback model snapshots by @pi-durable[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/606

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.69...v0.5.70

## 0.5.69 - 2026-12-19

<!-- npm-release:unreleased:start -->

- Cursor conversation transcripts mark omitted audio, video and documents, and bridged Pi tools return their metadata instead of raw attachment data.

<!-- npm-release:unreleased:end -->

- Preserve omitted media in Cursor transcripts without sending Pi tool payloads (#608) ([931ab19](https://github.com/fitchmultz/pi-cursor-sdk/commit/931ab1922a807bc72b5225fee533164d26479774))

### What's Changed

- Keep audio, video and document placeholders without sending raw Pi tool payloads by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/608

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.68...v0.5.69

## 0.5.68 - 2026-12-18

<!-- npm-release:unreleased:start -->

- Cursor background messages keep text and images in order without sending audio, documents or videos as images.

<!-- npm-release:unreleased:end -->

- Handle Pi media attachments in Cursor prompts and release reviews (#607) ([5e24b73](https://github.com/fitchmultz/pi-cursor-sdk/commit/5e24b73b3dfbafe69c8c6e127eea95094280c590))

### What's Changed

- Handle Pi media attachments in Cursor prompts and release reviews by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/607

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.67...v0.5.68

## 0.5.67 - 2026-12-17

<!-- npm-release:unreleased:start -->

- Fix terminal cleanup errors when two extension versions share Pi. Keep side calls from running twice or using the wrong session’s billing settings when an older host handles a request.

<!-- npm-release:unreleased:end -->

<!-- npm-release:carried:start -->

- When Cursor omits read content, Pi reads the local preview once per completion and skips repeat reads for duplicate events with the same ID (#388).
- Keep the local Cursor agent and its context when extensions such as pi-lens or pi-subagents add background messages after tool results. If Cursor can’t accept a notice mid-run, it receives it as a follow-up (#392).
- Fix “ownership is unavailable” errors when sessions share a `ModelRuntime` in hosts such as Pendant for VS Code. Each live session keeps its own tools, preferences and usage journal, and shutting down the registering session hands Cursor provider registration to a surviving live sibling so model refresh and auth keep working without a reload (#513).
- Local sends count messages with one transcript read instead of repeatedly loading the entire conversation (#387).
- Restore the configured MCP tool timeout (one hour by default) for Cursor SDK 1.5+ calls that stopped after two minutes. Thanks to @komapa (#587).
- Choose Auto Cost, Auto Balance or Auto Intelligence in Pi and save a Cursor Router mode as your default. Bare `cursor/auto-smart` still follows Cursor's default; unavailable modes report an error instead of switching policies (#531).
- Preserve real Cursor `model-call-completed` cache splits across parallel native tool batches and post-tool `stop` turns, and ignore `system` message position in context fingerprints so pre-system custom messages do not recreate the pooled agent on turn 2.
- Select the Cursor billing team with `PI_CURSOR_TEAM_ID` or personal `teamId`. Model catalogs, agent reuse and resume respect team changes; usage refresh and Cloud cleanup retain the original team (#449). Older releases cannot resume sends in sessions with team-tagged usage records; stay on a team-aware version or start a new session after downgrading.

- Fix model refresh failures when an older host shares its Cursor provider with a newer session. `/cursor-refresh-models` now explains when the host cannot confirm a live catalog.

<!-- npm-release:carried:end -->

- Supersedes unpublished 0.5.66 from 145ed2dfacae22097c06f42d29180c45afcc93a7. Includes all changes since v0.5.62; the original release records remain unchanged.

- fix: share output filters and preserve request ownership across Cursor updates (#605) ([9fe4d3b](https://github.com/fitchmultz/pi-cursor-sdk/commit/9fe4d3b51673b60414a5bd09d0409509cfc59a5f))

### What's Changed

- docs: clarify local and Cloud Cursor README and map architecture in AGENTS.md by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/591
- Fix Cursor prompt sanitization when Pi inserts model guidance by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/592
- Reuse verified Pi compatibility checks and retire outdated Cursor fallbacks by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/593
- Use native Node entry and exit handling and refresh workflow pins by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/594
- chore(catalog): refresh Cursor fallback model snapshots by @pi-durable[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/573
- fix: count local messages with one transcript snapshot by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/595
- fix(tui): filter Cursor SDK console output on Bun by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/597
- fix: honor MCP tool timeout with Cursor SDK 1.5+ and document setting-source troubleshooting by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/596
- feat: expose Cursor Router modes as saved Pi model variants by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/598
- fix: preserve model-call cache splits across parallel tools and stop turns by @wuhaoyujerry in https://github.com/fitchmultz/pi-cursor-sdk/pull/577
- fix: read each native fallback preview once per completion by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/600
- feat: select Cursor billing team for SDK runs by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/599
- fix: keep local Cursor runs alive for background notices after tools by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/601
- Serve receipt-less side calls from the sole live session by @komapa in https://github.com/fitchmultz/pi-cursor-sdk/pull/587
- fix: delegate shared Cursor runtime requests to the live receipt owner by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/602
- Verify long Cursor transcripts and keep replay and session tests focused by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/603
- Fix model refresh when a shared Pi host runs an older Cursor extension by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/604
- Keep output and request ownership intact when Pi loads different Cursor versions by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/605

### New Contributors

- @wuhaoyujerry made their first contribution in https://github.com/fitchmultz/pi-cursor-sdk/pull/577
- @komapa made their first contribution in https://github.com/fitchmultz/pi-cursor-sdk/pull/587

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.62...v0.5.67

## 0.5.66 - 2026-12-17

<!-- npm-release:unreleased:start -->

- Fix model refresh failures when an older host shares its Cursor provider with a newer session. `/cursor-refresh-models` now explains when the host cannot confirm a live catalog.

<!-- npm-release:unreleased:end -->

<!-- npm-release:carried:start -->

- When Cursor omits read content, Pi reads the local preview once per completion and skips repeat reads for duplicate events with the same ID (#388).
- Keep the local Cursor agent and its context when extensions such as pi-lens or pi-subagents add background messages after tool results. If Cursor can’t accept a notice mid-run, it receives it as a follow-up (#392).
- Fix “ownership is unavailable” errors when sessions share a `ModelRuntime` in hosts such as Pendant for VS Code. Each live session keeps its own tools, preferences and usage journal, and shutting down the registering session hands Cursor provider registration to a surviving live sibling so model refresh and auth keep working without a reload (#513).
- Local sends count messages with one transcript read instead of repeatedly loading the entire conversation (#387).
- Restore the configured MCP tool timeout (one hour by default) for Cursor SDK 1.5+ calls that stopped after two minutes. Thanks to @komapa (#587).
- Choose Auto Cost, Auto Balance or Auto Intelligence in Pi and save a Cursor Router mode as your default. Bare `cursor/auto-smart` still follows Cursor's default; unavailable modes report an error instead of switching policies (#531).
- Preserve real Cursor `model-call-completed` cache splits across parallel native tool batches and post-tool `stop` turns, and ignore `system` message position in context fingerprints so pre-system custom messages do not recreate the pooled agent on turn 2.
- Select the Cursor billing team with `PI_CURSOR_TEAM_ID` or personal `teamId`. Model catalogs, agent reuse and resume respect team changes; usage refresh and Cloud cleanup retain the original team (#449). Older releases cannot resume sends in sessions with team-tagged usage records; stay on a team-aware version or start a new session after downgrading.

<!-- npm-release:carried:end -->

- Supersedes unpublished 0.5.65 from 31c8f62cc45b5f4dce4545f3f238e92cd2c85dc8. Includes all changes since v0.5.62; the original release records remain unchanged.

- Fix model refresh when a shared Pi host runs an older Cursor extension (#604) ([81f703f](https://github.com/fitchmultz/pi-cursor-sdk/commit/81f703f752801ab1d333ae6040be22b0c2d1d250))

### What's Changed

- docs: clarify local and Cloud Cursor README and map architecture in AGENTS.md by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/591
- Fix Cursor prompt sanitization when Pi inserts model guidance by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/592
- Reuse verified Pi compatibility checks and retire outdated Cursor fallbacks by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/593
- Use native Node entry and exit handling and refresh workflow pins by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/594
- chore(catalog): refresh Cursor fallback model snapshots by @pi-durable[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/573
- fix: count local messages with one transcript snapshot by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/595
- fix(tui): filter Cursor SDK console output on Bun by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/597
- fix: honor MCP tool timeout with Cursor SDK 1.5+ and document setting-source troubleshooting by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/596
- feat: expose Cursor Router modes as saved Pi model variants by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/598
- fix: preserve model-call cache splits across parallel tools and stop turns by @wuhaoyujerry in https://github.com/fitchmultz/pi-cursor-sdk/pull/577
- fix: read each native fallback preview once per completion by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/600
- feat: select Cursor billing team for SDK runs by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/599
- fix: keep local Cursor runs alive for background notices after tools by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/601
- Serve receipt-less side calls from the sole live session by @komapa in https://github.com/fitchmultz/pi-cursor-sdk/pull/587
- fix: delegate shared Cursor runtime requests to the live receipt owner by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/602
- Verify long Cursor transcripts and keep replay and session tests focused by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/603
- Fix model refresh when a shared Pi host runs an older Cursor extension by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/604

### New Contributors

- @wuhaoyujerry made their first contribution in https://github.com/fitchmultz/pi-cursor-sdk/pull/577
- @komapa made their first contribution in https://github.com/fitchmultz/pi-cursor-sdk/pull/587

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.62...v0.5.66

## 0.5.65 - 2026-12-17

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

<!-- npm-release:carried:start -->

- When Cursor omits read content, Pi reads the local preview once per completion and skips repeat reads for duplicate events with the same ID (#388).
- Keep the local Cursor agent and its context when extensions such as pi-lens or pi-subagents add background messages after tool results. If Cursor can’t accept a notice mid-run, it receives it as a follow-up (#392).
- Fix “ownership is unavailable” errors when sessions share a `ModelRuntime` in hosts such as Pendant for VS Code. Each live session keeps its own tools, preferences and usage journal, and shutting down the registering session hands Cursor provider registration to a surviving live sibling so model refresh and auth keep working without a reload (#513).
- Local sends count messages with one transcript read instead of repeatedly loading the entire conversation (#387).
- Restore the configured MCP tool timeout (one hour by default) for Cursor SDK 1.5+ calls that stopped after two minutes. Thanks to @komapa (#587).
- Choose Auto Cost, Auto Balance or Auto Intelligence in Pi and save a Cursor Router mode as your default. Bare `cursor/auto-smart` still follows Cursor's default; unavailable modes report an error instead of switching policies (#531).
- Preserve real Cursor `model-call-completed` cache splits across parallel native tool batches and post-tool `stop` turns, and ignore `system` message position in context fingerprints so pre-system custom messages do not recreate the pooled agent on turn 2.
- Select the Cursor billing team with `PI_CURSOR_TEAM_ID` or personal `teamId`. Model catalogs, agent reuse and resume respect team changes; usage refresh and Cloud cleanup retain the original team (#449). Older releases cannot resume sends in sessions with team-tagged usage records; stay on a team-aware version or start a new session after downgrading.

<!-- npm-release:carried:end -->

- Supersedes unpublished 0.5.64 from 33560d145a4ef86243070c46111998bdb485ff22. Includes all changes since v0.5.62; the original release records remain unchanged.

- Qualify Cursor transcript counts and separate replay and ownership tests (#603) ([5def539](https://github.com/fitchmultz/pi-cursor-sdk/commit/5def5399e00e07be47724e68fcdaf564e4164500))

### What's Changed

- docs: clarify local and Cloud Cursor README and map architecture in AGENTS.md by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/591
- Fix Cursor prompt sanitization when Pi inserts model guidance by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/592
- Reuse verified Pi compatibility checks and retire outdated Cursor fallbacks by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/593
- Use native Node entry and exit handling and refresh workflow pins by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/594
- chore(catalog): refresh Cursor fallback model snapshots by @pi-durable[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/573
- fix: count local messages with one transcript snapshot by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/595
- fix(tui): filter Cursor SDK console output on Bun by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/597
- fix: honor MCP tool timeout with Cursor SDK 1.5+ and document setting-source troubleshooting by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/596
- feat: expose Cursor Router modes as saved Pi model variants by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/598
- fix: preserve model-call cache splits across parallel tools and stop turns by @wuhaoyujerry in https://github.com/fitchmultz/pi-cursor-sdk/pull/577
- fix: read each native fallback preview once per completion by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/600
- feat: select Cursor billing team for SDK runs by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/599
- fix: keep local Cursor runs alive for background notices after tools by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/601
- Serve receipt-less side calls from the sole live session by @komapa in https://github.com/fitchmultz/pi-cursor-sdk/pull/587
- fix: delegate shared Cursor runtime requests to the live receipt owner by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/602
- Verify long Cursor transcripts and keep replay and session tests focused by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/603

### New Contributors

- @wuhaoyujerry made their first contribution in https://github.com/fitchmultz/pi-cursor-sdk/pull/577
- @komapa made their first contribution in https://github.com/fitchmultz/pi-cursor-sdk/pull/587

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.62...v0.5.65

## 0.5.64 - 2026-12-17

<!-- npm-release:unreleased:start -->

- When Cursor omits read content, Pi reads the local preview once per completion and skips repeat reads for duplicate events with the same ID (#388).
- Keep the local Cursor agent and its context when extensions such as pi-lens or pi-subagents add background messages after tool results. If Cursor can’t accept a notice mid-run, it receives it as a follow-up (#392).
- Fix “ownership is unavailable” errors when sessions share a `ModelRuntime` in hosts such as Pendant for VS Code. Each live session keeps its own tools, preferences and usage journal, and shutting down the registering session hands Cursor provider registration to a surviving live sibling so model refresh and auth keep working without a reload (#513).
- Local sends count messages with one transcript read instead of repeatedly loading the entire conversation (#387).
- Restore the configured MCP tool timeout (one hour by default) for Cursor SDK 1.5+ calls that stopped after two minutes. Thanks to @komapa (#587).
- Choose Auto Cost, Auto Balance or Auto Intelligence in Pi and save a Cursor Router mode as your default. Bare `cursor/auto-smart` still follows Cursor's default; unavailable modes report an error instead of switching policies (#531).
- Preserve real Cursor `model-call-completed` cache splits across parallel native tool batches and post-tool `stop` turns, and ignore `system` message position in context fingerprints so pre-system custom messages do not recreate the pooled agent on turn 2.
- Select the Cursor billing team with `PI_CURSOR_TEAM_ID` or personal `teamId`. Model catalogs, agent reuse and resume respect team changes; usage refresh and Cloud cleanup retain the original team (#449). Older releases cannot resume sends in sessions with team-tagged usage records; stay on a team-aware version or start a new session after downgrading.

<!-- npm-release:unreleased:end -->

- Supersedes unpublished 0.5.63 from fba645e3090132663c7a53ac3de139ce26ebff6e. Includes all changes since v0.5.62; the original release records remain unchanged.

- fix: delegate shared Cursor runtime requests to the live receipt owner (#602) ([77b017f](https://github.com/fitchmultz/pi-cursor-sdk/commit/77b017f23471d3ae339f3385fd0442b4703eed0d))

### What's Changed

- docs: clarify local and Cloud Cursor README and map architecture in AGENTS.md by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/591
- Fix Cursor prompt sanitization when Pi inserts model guidance by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/592
- Reuse verified Pi compatibility checks and retire outdated Cursor fallbacks by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/593
- Use native Node entry and exit handling and refresh workflow pins by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/594
- chore(catalog): refresh Cursor fallback model snapshots by @pi-durable[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/573
- fix: count local messages with one transcript snapshot by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/595
- fix(tui): filter Cursor SDK console output on Bun by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/597
- fix: honor MCP tool timeout with Cursor SDK 1.5+ and document setting-source troubleshooting by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/596
- feat: expose Cursor Router modes as saved Pi model variants by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/598
- fix: preserve model-call cache splits across parallel tools and stop turns by @wuhaoyujerry in https://github.com/fitchmultz/pi-cursor-sdk/pull/577
- fix: read each native fallback preview once per completion by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/600
- feat: select Cursor billing team for SDK runs by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/599
- fix: keep local Cursor runs alive for background notices after tools by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/601
- Serve receipt-less side calls from the sole live session by @komapa in https://github.com/fitchmultz/pi-cursor-sdk/pull/587
- fix: delegate shared Cursor runtime requests to the live receipt owner by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/602

### New Contributors

- @wuhaoyujerry made their first contribution in https://github.com/fitchmultz/pi-cursor-sdk/pull/577
- @komapa made their first contribution in https://github.com/fitchmultz/pi-cursor-sdk/pull/587

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.62...v0.5.64

## 0.5.63 - 2026-12-15

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- docs: explain local and cloud Cursor workflows and map provider internals (#591) ([e07a566](https://github.com/fitchmultz/pi-cursor-sdk/commit/e07a566b3646b0d96f48a98677e9fedef99c5fbb))

### What's Changed

- docs: clarify local and Cloud Cursor README and map architecture in AGENTS.md by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/591

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.62...v0.5.63

## 0.5.62 - 2026-12-14

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

<!-- npm-release:carried:start -->

- On Fitch Pi with flag reset support, restarting no longer repeats a consumed `--cursor-local-force` or brings back an invalid `--cursor-mode` after you correct it (PIF-362).

<!-- npm-release:carried:end -->

- Supersedes unpublished 0.5.61 from 403b0bfb06fa87cd6708d9ce8c1178fd2c780b6e. Includes all changes since v0.5.60; the original release records remain unchanged.

- Isolate native Cursor fixture state and preserve test failure output (PIF-362) (#590) ([4c122c9](https://github.com/fitchmultz/pi-cursor-sdk/commit/4c122c9482705627ed8c1768b76531ccbc370768))

### What's Changed

- Keep consumed Cursor force and corrected mode overrides cleared across restart by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/589
- Isolate native Cursor fixture state and preserve test failure output by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/590

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.60...v0.5.62

## 0.5.61 - 2026-12-14

<!-- npm-release:unreleased:start -->

- On Fitch Pi with flag reset support, restarting no longer repeats a consumed `--cursor-local-force` or brings back an invalid `--cursor-mode` after you correct it (PIF-362).

<!-- npm-release:unreleased:end -->

- Keep consumed Cursor force and corrected mode overrides cleared across restart (PIF-362) (#589) ([f0a5d7b](https://github.com/fitchmultz/pi-cursor-sdk/commit/f0a5d7b8c2c632c6f18c2169ac18d8541b538614))

### What's Changed

- Keep consumed Cursor force and corrected mode overrides cleared across restart by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/589

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.60...v0.5.61

## 0.5.60 - 2026-12-14

<!-- npm-release:unreleased:start -->

- Local agents now honor an explicit sandbox opt-out in your personal Cursor SDK settings or environment, even when Cursor has a sandbox policy. Remove the opt-out to inherit that policy. Project settings can request sandboxing but cannot disable it (PIF-362).

<!-- npm-release:unreleased:end -->

- Honor explicit local Cursor sandbox settings without weakening inherited policy (PIF-362) (#588) ([86f1a36](https://github.com/fitchmultz/pi-cursor-sdk/commit/86f1a3675a2a8eff60623c8390394bd6dd3606a8))

### What's Changed

- Honor explicit Cursor sandbox opt-outs and preserve inherited policy by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/588

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.59...v0.5.60

## 0.5.59 - 2026-12-12

<!-- npm-release:unreleased:start -->

- On Windows, Cursor keeps its own shell choice so local commands work even when Pi finds Git Bash outside `PATH` (PEA-248).

<!-- npm-release:unreleased:end -->

- Keep Cursor’s Windows shell selection and stabilize RPC shutdown checks (#586) ([022ee3f](https://github.com/fitchmultz/pi-cursor-sdk/commit/022ee3f50f3ff295df9c39cbd1429fbfe70fdc03))

### What's Changed

- Keep Cursor’s Windows shell selection and stabilize RPC shutdown checks by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/586

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.58...v0.5.59

## 0.5.58 - 2026-12-12

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

<!-- npm-release:carried:start -->

- Require Pi 1.9.0 or later. When aliases are enabled, `--list-models` lists canonical Cursor models before aliases, and `/model` search favors them on close matches (PEA-243).
- Windows support is best-effort, without a CI lane (PEA-243).

- Upgrade to Cursor SDK 1.5.6. Local runs honor Cursor's commit and PR attribution settings. If the connection stalls after dispatch, Pi reports an interrupted run instead of automatically sending the request again.

- Cursor streams now finish open text and thinking blocks before reporting cancellation or failure, including after a tool call.
- Recording usage alone no longer prevents resuming a Cursor session or makes it eligible for cleanup.

<!-- npm-release:carried:end -->

- Supersedes unpublished 0.5.57 from 3c3291eda8464674eb3d5e9879f818c1555af5e7. Includes all changes since v0.5.54; the original release records remain unchanged.

- Give each Cursor run its own usage ledger and verify the minimum Pi host (#585) ([aaeb779](https://github.com/fitchmultz/pi-cursor-sdk/commit/aaeb7796e73a5553e036beff416570d1e44250bb))

### What's Changed

- Use the secrets helper for isolated Cursor smoke auth by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/554
- Rank canonical Cursor models ahead of aliases on Pi 1.9.0 (PEA-243) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/555
- Declare supported OS targets and provide agentDir on context fixtures (PEA-243) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/556
- chore(catalog): refresh Cursor fallback model snapshots by @pi-durable[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/543
- Tighten Cursor bridge schemas and remove Windows test shims by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/557
- Remove remaining Windows assumptions and document Termux behavior by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/559
- Preserve literal backslashes in POSIX paths by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/560
- Normalize Pi agent directory paths for context deduplication by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/561
- Fix Cursor context deduplication for relative Pi agent paths by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/562
- Restore best-effort Windows support by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/563
- Remove the npm OS allowlist by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/564
- chore(catalog): refresh Cursor fallback model snapshots by @pi-durable[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/558
- Fix Cursor journal persistence and bridged shell settings by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/566
- Attribute Cursor tool-turn usage to the matching model call by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/567
- Normalize Cursor skill aliases before Pi validation by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/565
- Preserve Pi system prompt sections on Cursor models by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/568
- Upgrade Cursor SDK to 1.5.6 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/570
- Honor Pi tool settings, validate usage records, and retry Cursor SDK stalls by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/569
- Recognize Windows SDK stacks and cancel cloud Git preflight by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/571
- chore: upgrade Pi devDependencies to 1.9.1 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/572
- fix: prevent retry resends after dispatch, preserve active tools, bound skills/AGENTS filters, fix live accounting, and kill git trees by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/574
- chore: upgrade dependencies and remove dead exports by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/575
- docs: align PR remediation subagent rule with lane reuse by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/576
- chore: sync Pi development dependencies to 1.10.0 (PEA-246) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/579
- Correct Cursor project context and carried Windows support notes by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/581
- Read a deleted file from the review baseline when a directory replaces it by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/580
- Close interrupted Cursor output and keep usage-only entries resumable by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/582
- Keep native Cursor test dependencies out of CI evidence by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/583
- Review oversized release diffs in verified groups by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/584
- Give each Cursor run its own usage ledger and verify the minimum Pi host by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/585

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.54...v0.5.58

## 0.5.57 - 2026-12-12

<!-- npm-release:unreleased:start -->

- Cursor streams now finish open text and thinking blocks before reporting cancellation or failure, including after a tool call.
- Recording usage alone no longer prevents resuming a Cursor session or makes it eligible for cleanup.

<!-- npm-release:unreleased:end -->

<!-- npm-release:carried:start -->

- Require Pi 1.9.0 or later. When aliases are enabled, `--list-models` lists canonical Cursor models before aliases, and `/model` search favors them on close matches (PEA-243).
- Remove the remaining Windows-specific runtime workarounds. Windows support is best-effort, without a CI lane (PEA-243).

- Upgrade to Cursor SDK 1.5.6. Local runs honor Cursor's commit and PR attribution settings. If the connection stalls after dispatch, Pi reports an interrupted run instead of automatically sending the request again.

<!-- npm-release:carried:end -->

- Supersedes unpublished 0.5.56 from 6e2c5d714abd23360f1ec6aa9afca0e1984cb345. Includes all changes since v0.5.54; the original release records remain unchanged.

- Review oversized release diffs in verified groups (#584) ([a55c493](https://github.com/fitchmultz/pi-cursor-sdk/commit/a55c493c313960d30f3f1f9a6e2208fc13574f55))

### What's Changed

- Use the secrets helper for isolated Cursor smoke auth by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/554
- Rank canonical Cursor models ahead of aliases on Pi 1.9.0 (PEA-243) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/555
- Declare supported OS targets and provide agentDir on context fixtures (PEA-243) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/556
- chore(catalog): refresh Cursor fallback model snapshots by @pi-durable[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/543
- Tighten Cursor bridge schemas and remove Windows test shims by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/557
- Remove remaining Windows assumptions and document Termux behavior by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/559
- Preserve literal backslashes in POSIX paths by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/560
- Normalize Pi agent directory paths for context deduplication by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/561
- Fix Cursor context deduplication for relative Pi agent paths by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/562
- Restore best-effort Windows support by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/563
- Remove the npm OS allowlist by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/564
- chore(catalog): refresh Cursor fallback model snapshots by @pi-durable[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/558
- Fix Cursor journal persistence and bridged shell settings by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/566
- Attribute Cursor tool-turn usage to the matching model call by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/567
- Normalize Cursor skill aliases before Pi validation by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/565
- Preserve Pi system prompt sections on Cursor models by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/568
- Upgrade Cursor SDK to 1.5.6 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/570
- Honor Pi tool settings, validate usage records, and retry Cursor SDK stalls by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/569
- Recognize Windows SDK stacks and cancel cloud Git preflight by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/571
- chore: upgrade Pi devDependencies to 1.9.1 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/572
- fix: prevent retry resends after dispatch, preserve active tools, bound skills/AGENTS filters, fix live accounting, and kill git trees by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/574
- chore: upgrade dependencies and remove dead exports by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/575
- docs: align PR remediation subagent rule with lane reuse by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/576
- chore: sync Pi development dependencies to 1.10.0 (PEA-246) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/579
- Correct Cursor project context and carried Windows support notes by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/581
- Read a deleted file from the review baseline when a directory replaces it by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/580
- Close interrupted Cursor output and keep usage-only entries resumable by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/582
- Keep native Cursor test dependencies out of CI evidence by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/583
- Review oversized release diffs in verified groups by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/584

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.54...v0.5.57

## 0.5.56 - 2026-12-12

<!-- npm-release:unreleased:start -->

- Upgrade to Cursor SDK 1.5.6. Local runs honor Cursor's commit and PR attribution settings, and Pi continues to report SDK connection stalls as retryable network errors.

<!-- npm-release:unreleased:end -->

<!-- npm-release:carried:start -->

- Require Pi 1.9.0 or later. When aliases are enabled, `--list-models` lists canonical Cursor models before aliases, and `/model` search favors them on close matches (PEA-243).
- Remove the remaining Windows-specific runtime workarounds. Windows support is best-effort, without a CI lane (PEA-243).

<!-- npm-release:carried:end -->

- Supersedes unpublished 0.5.55 from 67db1810623801b2930602be751a7487f61e82e8. Includes all changes since v0.5.54; the original release records remain unchanged.

- chore: sync Pi development dependencies to 1.10.0 (PEA-246) (#579) ([2fed6a7](https://github.com/fitchmultz/pi-cursor-sdk/commit/2fed6a71ff72af86c7ee1ede21c1db096939b969))

### What's Changed

- Use the secrets helper for isolated Cursor smoke auth by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/554
- Rank canonical Cursor models ahead of aliases on Pi 1.9.0 (PEA-243) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/555
- Declare supported OS targets and provide agentDir on context fixtures (PEA-243) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/556
- chore(catalog): refresh Cursor fallback model snapshots by @pi-durable[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/543
- Tighten Cursor bridge schemas and remove Windows test shims by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/557
- Remove remaining Windows assumptions and document Termux behavior by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/559
- Preserve literal backslashes in POSIX paths by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/560
- Normalize Pi agent directory paths for context deduplication by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/561
- Fix Cursor context deduplication for relative Pi agent paths by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/562
- Restore best-effort Windows support by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/563
- Remove the npm OS allowlist by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/564
- chore(catalog): refresh Cursor fallback model snapshots by @pi-durable[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/558
- Fix Cursor journal persistence and bridged shell settings by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/566
- Attribute Cursor tool-turn usage to the matching model call by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/567
- Normalize Cursor skill aliases before Pi validation by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/565
- Preserve Pi system prompt sections on Cursor models by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/568
- Upgrade Cursor SDK to 1.5.6 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/570
- Honor Pi tool settings, validate usage records, and retry Cursor SDK stalls by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/569
- Recognize Windows SDK stacks and cancel cloud Git preflight by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/571
- chore: upgrade Pi devDependencies to 1.9.1 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/572
- fix: prevent retry resends after dispatch, preserve active tools, bound skills/AGENTS filters, fix live accounting, and kill git trees by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/574
- chore: upgrade dependencies and remove dead exports by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/575
- docs: align PR remediation subagent rule with lane reuse by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/576
- chore: sync Pi development dependencies to 1.10.0 (PEA-246) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/579

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.54...v0.5.56

## 0.5.55 - 2026-12-09

<!-- npm-release:unreleased:start -->

- Require Pi 1.9.0 or later. When aliases are enabled, `--list-models` lists canonical Cursor models before aliases, and `/model` search favors them on close matches (PEA-243).
- Remove the remaining Windows-specific runtime workarounds. Windows is not supported (PEA-243).

<!-- npm-release:unreleased:end -->

- Use the secrets helper for isolated Cursor smoke auth (#554) ([6650434](https://github.com/fitchmultz/pi-cursor-sdk/commit/66504348016d3371bc05433baf6804c989619572))

### What's Changed

- Use the secrets helper for isolated Cursor smoke auth by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/554
- Rank canonical Cursor models ahead of aliases on Pi 1.9.0 (PEA-243) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/555

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.54...v0.5.55

## 0.5.54 - 2026-12-07

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- chore(deps-dev): bump cross-spawn from 7.0.6 to 7.1.2 (#546) ([3e79a3a](https://github.com/fitchmultz/pi-cursor-sdk/commit/3e79a3a31ddbc6e73c86f41c767cd2cd581326cc))

### What's Changed

- chore(deps-dev): bump cross-spawn from 7.0.6 to 7.1.2 by @dependabot[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/546
- chore(deps): override transitive minimatch to 11.0.10 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/553

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.53...v0.5.54

## 0.5.53 - 2026-12-07

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- chore(docs): audit, enforce, and ablate unstructured agent docs (#552) ([dff1504](https://github.com/fitchmultz/pi-cursor-sdk/commit/dff150475c3d0346a2b740a6c63dfa972b0c6d37))

### What's Changed

- chore(docs): audit, enforce, and ablate unstructured agent docs by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/552

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.52...v0.5.53

## 0.5.52 - 2026-12-05

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- fix: preserve consumed --cursor-local-force across persisted session replacements (PCS-203) (#551) ([cda95a9](https://github.com/fitchmultz/pi-cursor-sdk/commit/cda95a9ed5c741655c69bdfc0d3ee4f79a97a1cf))

### What's Changed

- fix: preserve consumed --cursor-local-force across persisted session replacements (PCS-203) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/551

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.51...v0.5.52

## 0.5.51 - 2026-12-05

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

<!-- npm-release:carried:start -->

- Preserve consumed one-shot `--cursor-local-force` and `PI_CURSOR_LOCAL_FORCE` state across extension module re-evaluation during `/reload`.

<!-- npm-release:carried:end -->

- Supersedes unpublished 0.5.50 from 52dd497db558b550bd3de43152cd7215cc6876c6. Includes all changes since v0.5.49; the original release records remain unchanged.

- refactor: extract shared processState helper for reload-safe state (PCS-202) (#550) ([3e8fc8d](https://github.com/fitchmultz/pi-cursor-sdk/commit/3e8fc8dfb25cf6155d2d6b332d49196465eaee30))

### What's Changed

- Fix getBranch mock typing for fork SessionManager overload by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/547
- ci: standardize fleet automation refs on @main by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/548
- fix: preserve one-shot local force across reload module re-evaluation (PCS-202) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/549
- refactor: extract shared processState helper for reload-safe state (PCS-202) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/550

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.49...v0.5.51

## 0.5.50 - 2026-12-05

<!-- npm-release:unreleased:start -->

- Preserve consumed one-shot `--cursor-local-force` and `PI_CURSOR_LOCAL_FORCE` state across extension module re-evaluation during `/reload`.

<!-- npm-release:unreleased:end -->

- test: drop redundant getBranch generic on vi.fn for overloaded fork API (#547) ([280b09c](https://github.com/fitchmultz/pi-cursor-sdk/commit/280b09c37b14c83167322c2c66d63c45d1b684e0))

### What's Changed

- Fix getBranch mock typing for fork SessionManager overload by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/547
- ci: standardize fleet automation refs on @main by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/548
- fix: preserve one-shot local force across reload module re-evaluation (PCS-202) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/549

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.49...v0.5.50

## 0.5.49 - 2026-12-03

<!-- npm-release:unreleased:start -->

- Raise the minimum supported Pi version and the locked development Pi packages to 1.8.0.

<!-- npm-release:unreleased:end -->

- chore: bump Pi floor to 1.8.0 (PEA-241) (#545) ([ff78f04](https://github.com/fitchmultz/pi-cursor-sdk/commit/ff78f0484ac515f0df10b295a0489a9e556e6489))

### What's Changed

- chore: bump Pi floor to 1.8.0 (PEA-241) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/545

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.48...v0.5.49

## 0.5.48 - 2026-11-27

<!-- npm-release:unreleased:start -->

- Raise the minimum supported Pi version and the locked development Pi packages to 1.7.0.

<!-- npm-release:unreleased:end -->

- chore: raise Pi floor to 1.7.0 (PEA-240) (#540) ([8733647](https://github.com/fitchmultz/pi-cursor-sdk/commit/873364751b53dee1a0d54b6d06e036fd6100c1d2))

### What's Changed

- chore: raise Pi floor to 1.7.0 (PEA-240) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/540

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.47...v0.5.48

## 0.5.47 - 2026-11-25

<!-- npm-release:unreleased:start -->

- Add argument auto-completion (`getArgumentCompletions`) for fixed-option slash commands: `/cursor-http`, `/cursor-mode`, `/cursor-runtime`, `/cursor-cloud`, `/cursor-local-resume-cleanup`, and `/cursor-usage`.
- Update the Pi compatibility floor and locked development Pi packages (`@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`) from 1.6.0 to 1.6.1.

<!-- npm-release:unreleased:end -->

- ci: refresh shared automation pin to 788061a and wire release tag secret (#530) ([8c749c3](https://github.com/fitchmultz/pi-cursor-sdk/commit/8c749c31c04bc1ad16102562d58eed6f27e95a1e))

### What's Changed

- ci: refresh shared automation pin to 788061a and wire release tag secret by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/530
- fix(test): support Z.ai openai-responses in native-release-review fixture by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/535
- chore: enforce 2-day npm min-release-age cooldown by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/534
- chore: bump Pi to 1.6.1 and add slash-command argument completions by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/536

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.46...v0.5.47

## 0.5.46 - 2026-11-21

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- ci(catalog): warn on release catalog drift and refresh daily by PR (PCS-201) (#529) ([4c39121](https://github.com/fitchmultz/pi-cursor-sdk/commit/4c39121bb2e3ebb502a7118fdfaa969b5c69b840))

### What's Changed

- ci(catalog): warn on release catalog drift and refresh daily by PR (PCS-201) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/529

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.45...v0.5.46

## 0.5.45 - 2026-11-20

<!-- npm-release:unreleased:start -->

- Upgrade the exact `@cursor/sdk` dependency from 1.0.40 to 1.4.2. The fallback model snapshot is regenerated with the new SDK and lists the same 51 models.
- After this upgrade, a Cursor team MCP allowlist rule with a wildcard inside the port number, such as `http://localhost:800*/mcp`, no longer admits the Pi tool bridge, and `pi__*` tools show as blocked by team policy. Cursor SDK 1.4 matches a rule by its scheme, host, port, and path. The team admin changes the rule to `http://localhost:*/*/mcp`, which works before and after the upgrade; until then, stay on pi-cursor-sdk 0.5.44. A `localhost` rule admits the bridge only when the user sets `PI_CURSOR_PI_TOOL_BRIDGE_HOST=localhost`, because the bridge URL host defaults to `127.0.0.1`.
- A failed local run whose SDK error has a code now shows that code: Pi reports the SDK's recorded text, which SDK 1.4.2 writes as `[code] message`. The code is also visible to the authentication check and to Pi's retry check, so a rate-limit code can trigger Pi's automatic retry. A coded failure whose message is only generic text such as `Error` is shown as `[code] Error` and does not use the retryable fallback text.
- Under Node, SDK 1.4.2 locates its native Bash parsers from its own installed location and loads them on the first local send. The extension still supplies the parser directory, which the SDK's Bun build requires.

<!-- npm-release:unreleased:end -->

- ci: refresh the shared automation pin to 1f78bd6 (PEA-225) (#527) ([43ddecb](https://github.com/fitchmultz/pi-cursor-sdk/commit/43ddecb9ed47fec98eaa194adaacbc7fa7a415b6))

### What's Changed

- ci: refresh the shared automation pin to 1f78bd6 (PEA-225) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/527
- chore(deps): upgrade @cursor/sdk to 1.4.2 (PEA-231) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/528

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.44...v0.5.45

## 0.5.44 - 2026-11-20

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Supersedes unpublished 0.5.43 from a9aa9f03f30d6e9f3e5361d88b55eb445d795875. Includes all changes since v0.5.42; the original release records remain unchanged.

- chore(catalog): refresh Cursor fallback model snapshots (#526) ([c19d298](https://github.com/fitchmultz/pi-cursor-sdk/commit/c19d298c987ca223d5ffdbbd374485b43d2cfb3d))

### What's Changed

- ci: release through direct signed version commits (1/1) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/521
- test: use Pi’s component type for native tool render calls (PIF-212) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/524
- chore: bump Pi floor to 1.6.0 and adopt imageUnsupportedByModel (PEA-222) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/525
- chore(catalog): refresh Cursor fallback model snapshots by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/526

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.42...v0.5.44

## 0.5.43 - 2026-11-20

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- ci: release through direct signed version commits (PEA-211) (#521) ([202c72a](https://github.com/fitchmultz/pi-cursor-sdk/commit/202c72acfde5cb663c2236503717b0f32a8bc1de))

### What's Changed

- ci: release through direct signed version commits (1/1) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/521
- test: use Pi’s component type for native tool render calls (PIF-212) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/524
- chore: bump Pi floor to 1.6.0 and adopt imageUnsupportedByModel (PEA-222) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/525

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.42...v0.5.43

## 0.5.42 - 2026-11-17

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Use String.prototype.toWellFormed in the display sanitizer (#518) ([2dd371a](https://github.com/fitchmultz/pi-cursor-sdk/commit/2dd371a60f76af068f11af972106f1329776dba7))

### What's Changed

- Use String.prototype.toWellFormed in the display sanitizer by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/518

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.41...v0.5.42

## 0.5.41 - 2026-11-14

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Raise the Pi floor to 1.5.2 and use native crypto.hash (#515) ([da8829b](https://github.com/fitchmultz/pi-cursor-sdk/commit/da8829b8b9b7beb22605dad04a127e7fa131932a))

### What's Changed

- Raise the Pi floor to 1.5.2 and use native crypto.hash by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/515
- chore: bump root dev typebox to 1.4.7 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/516

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.40...v0.5.41

## 0.5.40 - 2026-11-14

<!-- npm-release:unreleased:start -->

- Apply Pi's `shellPath` as Cursor's `SHELL` on macOS and Linux so Cursor selects its bash executor instead of the zsh one, which kills the process group when a background command leaves the pipes open. Windows is left unchanged. Cursor's Bash executor there resolves `bash.exe` through `PATH`, and Pi's unset `shellPath` is Git Bash under Program Files, so writing it throws "Can't find Bash" when that executable is not on PATH. The value is read on `session_start` rather than during extension load, and it resolves the way Pi's own setting does, including a leading `~`. `npm run smoke:shell-path` prints the `SHELL` a real `session_start` sees for an explicit bash `shellPath`, for an unset `shellPath`, and without the extension, each from an isolated Pi agent directory.

<!-- npm-release:unreleased:end -->

- fix(shell): apply Pi's shellPath as Cursor's SHELL (#509) ([e0db4a3](https://github.com/fitchmultz/pi-cursor-sdk/commit/e0db4a3480f83a6c7a0ad97f705e2d9f74c79b8c))

### What's Changed

- fix(shell): apply Pi's shellPath as Cursor's SHELL by @bittopaz in https://github.com/fitchmultz/pi-cursor-sdk/pull/509

### New Contributors

- @bittopaz made their first contribution in https://github.com/fitchmultz/pi-cursor-sdk/pull/509

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.39...v0.5.40

## 0.5.39 - 2026-11-13

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- feat: hide duplicate Cursor SDK alias rows in picker by default (#506) ([b77afdc](https://github.com/fitchmultz/pi-cursor-sdk/commit/b77afdcdee692c9cd356cee7e705aed52ced0e7b))

### What's Changed

- feat: hide duplicate Cursor SDK alias rows in picker by default by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/506

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.38...v0.5.39

## 0.5.38 - 2026-11-13

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- chore(deps): bump hono to 4.13.18 and @hono/node-server to 2.1.8 (#504) ([ea03b6e](https://github.com/fitchmultz/pi-cursor-sdk/commit/ea03b6e2f9adc32fe6c622235372ba40aab35779))

### What's Changed

- chore(deps): bump hono to 4.13.18 and @hono/node-server to 2.1.8 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/504

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.37...v0.5.38

## 0.5.37 - 2026-11-13

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Supersedes unpublished 0.5.36 from aebaff2691b72e6e750eddf1f0459a5f3f406eea. Includes all changes since v0.5.34; the original release records remain unchanged.

- fix: accept unfenced trailing JSON verdicts in release review (#501) ([6227c52](https://github.com/fitchmultz/pi-cursor-sdk/commit/6227c5214ca687fc01ee5e2afb28b5d17bb12af9))

### What's Changed

- chore: remove unsupported platform qualification by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/488
- chore: remove Windows-only smoke remnants by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/492
- chore: remove Windows/PowerShell line from native smoke prompt by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/493
- chore(release): 0.5.35 by @pi-durable[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/491
- chore: fix release-review leftovers from the platform removal by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/494
- chore(release): 0.5.36 by @pi-durable[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/495
- chore: align smoke docs with platform removal (1/4) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/496
- fix: gate release qualification on material findings (2/4) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/497
- chore: unpublish maintainer smoke suite from npm (3/4) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/498
- chore: remove remaining Windows branches from maintainer scripts (4/4) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/499
- fix: accept unfenced trailing JSON verdicts in release review by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/501
- chore: drop redundant self-reported file lists from release review by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/503

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.34...v0.5.37

## 0.5.36 - 2026-11-13

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Supersedes unpublished 0.5.35 from bf6104a74ddd963af12a42d2b3ed8c3b431a5ec3. Includes all changes since v0.5.34; the original release records remain unchanged.

- chore: fix release-review leftovers from the platform removal (#494) ([5858b33](https://github.com/fitchmultz/pi-cursor-sdk/commit/5858b339a5a75d77bcf9e1d70887ce1cdb6e1d2c))

### What's Changed

- chore: remove unsupported platform qualification by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/488
- chore: remove Windows-only smoke remnants by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/492
- chore: remove Windows/PowerShell line from native smoke prompt by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/493
- chore(release): 0.5.35 by @pi-durable[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/491
- chore: fix release-review leftovers from the platform removal by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/494

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.34...v0.5.36

## 0.5.35 - 2026-11-12

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- chore: remove unsupported platform qualification (#488) ([4d39383](https://github.com/fitchmultz/pi-cursor-sdk/commit/4d39383b15bd377348c19d6510d7b095c424fe48))

### What's Changed

- chore: remove unsupported platform qualification by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/488
- chore: remove Windows-only smoke remnants by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/492
- chore: remove Windows/PowerShell line from native smoke prompt by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/493

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.34...v0.5.35

## 0.5.34 - 2026-11-12

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Supersedes unpublished 0.5.33 from f15d296e1122ab3fdd51797eda1ff2820a5e79c1. Includes all changes since v0.5.32; the original release records remain unchanged.

- docs: use consistent apostrophe in platform requirements (#485) ([6f05520](https://github.com/fitchmultz/pi-cursor-sdk/commit/6f0552078a6c3042e197d60cac257fb916f25fe7))

### What's Changed

- fix: require patched Node security releases by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/483
- chore(release): 0.5.33 by @pi-durable[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/484
- docs: use consistent apostrophe in platform requirements by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/485
- fix: refresh bundled Cursor catalog for release qualification by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/487

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.32...v0.5.34

## 0.5.33 - 2026-11-12

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- fix: require patched Node security releases (#483) ([3c8b6e2](https://github.com/fitchmultz/pi-cursor-sdk/commit/3c8b6e2c5a680c60be5f1f5af14c15cb902b510b))

### What's Changed

- fix: require patched Node security releases by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/483

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.32...v0.5.33

## 0.5.32 - 2026-11-12

<!-- npm-release:unreleased:start -->

### Changed

- Debug capture: in `drain-events.jsonl`, `pre_send_continuation` replaces `pre_send_iteration` and records whether a pending run is replayed (`replay`) or superseded by user input sent after its tool results (`replaceWithUserInput`). `pre_send_end` reports `toolUse`, `terminal` or `continueSend` instead of `stream_ended` or `continue_send`. `aborted` and `error` outcomes are unchanged. A superseded run no longer records a `chain_user_input` drain turn, `turn_start` drops `mode`, and `turn_end` reports `toolUse` instead of `tool_use`.

### Fixed

- Ask Pi to abort a running bridged tool only once when the bridge stops it after a call deadline, Cursor cancellation, run release or shutdown. On Windows, the bash process-tree cleanup for that tool now also runs once instead of twice.
- Keep a successful `/cursor-cloud archive` or `/cursor-cloud delete` final when the system clock moves backward during the request. Previously the agent stayed listed as "archive pending" or "delete pending" even though the success was recorded, which blocked further cleanup. Status now follows each operation's recorded intent and result instead of timestamps, including after reopening or forking the session, so deleted agents leave the list. A request with no recorded result still blocks retries until you check the Cursor Cloud dashboard.
- `/cursor-refresh-models` reports a refreshed catalog only when a live Cursor response was published. Another refresh, such as a session start, login or provider registration, can supersede it and leave the matching cached catalog in place. The command previously reported that as refreshed; it now says it did not confirm a live catalog. When a host's older pi-cursor-sdk serves the session and cannot report catalog freshness, it asks to update and reload that host instead of retrying. Fallback and cached-catalog warnings are unchanged.
- Keep a partly saved fast or HTTP/1.1 preference in the session that saved it. When `/cursor-fast` or `/cursor-http` wrote `~/.pi/agent/cursor-sdk.json` but Pi could not append the session entry, the global value became authoritative in every session of the process. Sibling sessions ignored their own branch preferences, and starting any other session sent the saving session back to its stale branch value. Now only the saving session prefers the new global value, including after tree navigation, until a later successful save or until that session starts again, including `/reload`. Sibling sessions keep their own preferences.
- Settle pending RPC requests when the local resume smoke harness stops, exits, or fails, and reject later sends without writing. Stopping previously cleared request timers without settling their promises. Repeated stops now await the same process-tree cleanup. Local and Cloud harnesses share JSONL request bookkeeping; Cloud shutdown policy is unchanged.
- Make maintainer smoke child cleanup wait for stdout and stderr to close, not just for the process to exit. A descendant that inherits the output pipes can keep writing after the parent exits. Process-tree termination now fails verification while such an escaped descendant still holds the pipes. After a run settles, `npm run debug:provider-events` gives pi up to `PI_PROVIDER_EVENT_DEBUG_TIMEOUT_MS` (default 600000 ms) to exit, then terminates descendants still holding its output; it previously could wait for them indefinitely. It now rejects a non-finite `PI_PROVIDER_EVENT_DEBUG_TIMEOUT_MS` before starting pi. The steering smoke's post-settle timeout now says pi did not exit and close its output.
- Report platform-smoke artifact extraction outcomes truthfully. The native extractor previously exited with the same status whether it created nothing, removed every entry it created, or could not remove an entry it created, and the host reported each case as the same `ok: false`. `extractPlatformArtifactBundle()` now also returns `extraction` (`committed`, `rejected`, `rolled-back`, `rollback-incomplete` or `unknown`), and the suite's bundle-extraction check records it in `failures.md`, so a failed suite says whether partial bundle files may remain. Rollback still removes only entries whose identity is unchanged, and Windows controllers still reject nonempty bundles before writing.
- Always stop the Crabbox lease that a single-suite platform smoke run (`node scripts/platform-smoke.mjs run --target <target> --suite <suite>`) warms, including when the suite throws after warmup, such as on an artifact write failure. The lease previously stayed running. The suite's error is still the reported error; if the stop also fails, the report includes both failures. If the stop's output files can't be written, the report still gives the stop's exit code. Whole-target runs still warm, sync and stop their shared lease once, and now record that stop in `lease-cleanup/` and report a failed stop with the suite's error, also when a suite throws.
- Make the smoke helpers report what actually happened to pi, keeping "evidence seen" apart from "pi exited". The platform live-suite runner previously passed `cursor-http1-live` when pi never exited after `/quit`, EOF, Ctrl+C and kill, and reported an early pi exit as a marker timeout after a 60-second wait. `live-status.json` now records what ended the wait (`observation`) separately from node-pty's exit (`ptyExit`: `exited` or `not-observed`). A missing exit fails the run and the new host `pi-exit` check. `smoke:steering` now fails at once when pi exits before a phase, instead of polling for 300 seconds. `smoke:visual` keeps an exited pi's pane, fails with pi's exit status, and records pi's pane state in the manifest. `smoke:live`'s TUI check now also requires the persisted assistant answer in the session JSONL, and fails at once with pi's status when pi exits. The shared shell timeout now kills a command that ignores TERM after the kill grace, and its fallback no longer leaves the watcher's `sleep` running.

<!-- npm-release:unreleased:end -->

- refactor: centralize Cursor tool completion identities (#467) ([616f885](https://github.com/fitchmultz/pi-cursor-sdk/commit/616f8855638e1746436692dacaaf40577327a9a6))

### What's Changed

- refactor: centralize Cursor tool completion identities (1/15) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/467
- refactor: make deferred Cursor tool lifecycle state explicit (2/15) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/468
- refactor: retain typed open Cursor content blocks (3/15) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/470
- refactor: model bridge listener ownership explicitly (4/15) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/471
- refactor: keep verified Cloud smoke cleanup evidence (5/15) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/472
- refactor: make usage terminal attempts and billing folds explicit (6/15) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/473
- refactor: own SDK usage observation in live-run accounting (7/15) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/474
- fix: settle Cursor bridge requests before abort callbacks (8/15) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/475
- fix: keep completed Cloud operations final across clock changes (9/15) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/476
- fix: report served catalog provenance truthfully (10/15) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/477
- fix: keep partial preference saves and CLI local-force state in their owning session (11/15) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/478
- fix: settle smoke RPC requests on shutdown (12/15) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/479
- refactor: model live-run drain continuation and branch disposition explicitly (13/15) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/480
- fix: report artifact extraction and rollback outcomes (14/15) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/438
- fix: stop owned smoke leases and separate smoke observations from pi exit (15/15) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/481

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.31...v0.5.32

## 0.5.31 - 2026-11-11

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- refactor: keep replay results with their owners (#416) ([f0d5c8a](https://github.com/fitchmultz/pi-cursor-sdk/commit/f0d5c8a3961644d36ea1fade102392f244218a71))

### What's Changed

- refactor: keep replay results with their owners by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/416
- refactor: make SDK output frame ownership explicit by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/439

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.30...v0.5.31

## 0.5.30 - 2026-11-11

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- ci: align shared automation pins (#461) ([d2da088](https://github.com/fitchmultz/pi-cursor-sdk/commit/d2da0883f75cf1a6deb0b3a0e1569798e920e578))

### What's Changed

- ci: align shared automation pins by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/461
- test: mark intentional resume publication discards by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/462
- ci: pin shared automation at 508d2e2 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/463
- refactor: make Cursor provider binding state explicit by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/464

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.29...v0.5.30

## 0.5.29 - 2026-11-11

<!-- npm-release:unreleased:start -->

### Changed

- A local run's resume handle is now recorded at the end of the Pi turn that delivers its result. That is the final answer, or the last replayed tool when the run has no final text. A run that finished while Pi was still replaying its native tools previously recorded the handle before its final answer. A restart then could not resume that agent and bootstrapped a new one from the transcript. A finished run whose result never reaches Pi, for example after an abort, records no handle. When new user input continues the agent, only the continuing send records one. Tree navigation, compaction and session replacement before delivery cancel the handle, so it cannot land on a branch selected afterwards. The entry format is unchanged.

<!-- npm-release:unreleased:end -->

- Fix durable resume publication at delivered turn boundaries (#459) ([c56a3f3](https://github.com/fitchmultz/pi-cursor-sdk/commit/c56a3f32a7ba9f75bafc99617ba0a80b6be80377))

### What's Changed

- fix: resume local agents after replayed tool runs by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/459

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.28...v0.5.29

## 0.5.28 - 2026-11-09

<!-- npm-release:unreleased:start -->

### Changed

- Maintainer reviews receive exact missing-read paths and ranges before native Pi settles, so they can finish the same review without restarting. Complete-read and zero-finding release gates remain unchanged.

- Release version reconciliation and review remediation report fetch failures with the service, HTTP method, public endpoint, and native cause details. Reconciled changelogs retain a final newline.

- Refresh the fallback catalog from the authenticated SDK 1.0.40 catalog-only observation on 2026-11-10, with 49 models.
  Compared with the 50-model Nov 9 snapshot, it adds Gemini 4 Carbon (`gemini-4-carbon`), removes Gemini 3.6 Flash and 3.7 Flash, and adds Fable 5.2 `fast=false|true` metadata.
  Fable's 10 variants become 20, with `context=1m`, `effort=high`, and `fast=false` as the default. Its aliases and context/effort values are unchanged, as are the other 47 model records.
  Carbon exposes `reasoning_effort=low|medium|high`, defaulting to `medium`, with no aliases.
  The 33 bundled checkpoint-derived entries remain unchanged. This refresh started no Agent/model turn or Cloud run and establishes no new checkpoint limit.

- The authenticated SDK 1.0.40 catalog-only observation on 2026-11-09 returned 50 models.
  It added Claude Fable 5.2 (`claude-fable-5-2`) and aliases `fable-5-2` and `fable-5.2`, preserving the prior 49 model records and 33 bundled checkpoint-derived entries.
  That refresh started no Agent/model turn or Cloud run and established no new checkpoint limit.

<!-- npm-release:unreleased:end -->

<!-- npm-release:carried:start -->

### Changed

- Event-debug `metadata.json` represents a pooled agent that has not bootstrapped as `providerMeta.sendState: { "bootstrapped": false }`. Fingerprint and incremental-send count fields appear only after a successful bootstrap. Persisted resume entries keep their existing format.

<!-- npm-release:carried:end -->

- Supersedes unpublished 0.5.27 from d6f45b5ee72e9410a74f3252edbca4b70be8da53. Includes all changes since v0.5.26; the original release records remain unchanged.

- ci: adopt unpublished release recovery (#450) ([4afa039](https://github.com/fitchmultz/pi-cursor-sdk/commit/4afa039e5c59a64b89ab320f25e0ad601b1561a3))

### What's Changed

- Refactor pooled agent and send-state ownership by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/446
- chore(release): 0.5.27 by @pi-durable[bot] in https://github.com/fitchmultz/pi-cursor-sdk/pull/447
- Inline pooled agent bridge callback binding by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/448
- ci: adopt unpublished release recovery by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/450
- fix: refresh Cursor fallback catalog by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/452
- fix: refresh current Cursor fallback catalog by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/454
- fix: adopt release reconciliation diagnostics by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/456
- Wake the version workflow only for release events by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/457
- fix: finish missing evidence reads in native reviews by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/458

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.26...v0.5.28

## 0.5.27 - 2026-11-09

<!-- npm-release:unreleased:start -->

### Changed

- Event-debug `metadata.json` represents a pooled agent that has not bootstrapped as `providerMeta.sendState: { "bootstrapped": false }`. Fingerprint and incremental-send count fields appear only after a successful bootstrap. Persisted resume entries keep their existing format.

<!-- npm-release:unreleased:end -->

- Refactor pooled agent and send-state ownership (#446) ([9959087](https://github.com/fitchmultz/pi-cursor-sdk/commit/99590875cf3a52aea96633720550c95cced3e22b))

### What's Changed

- Refactor pooled agent and send-state ownership by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/446

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.26...v0.5.27

## 0.5.26 - 2026-11-09

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- refactor: make Cursor turn cleanup ownership explicit (#444) ([ae27d81](https://github.com/fitchmultz/pi-cursor-sdk/commit/ae27d81186733974b5e326486bdc28cb17ed6b8f))

### What's Changed

- refactor: make Cursor turn cleanup ownership explicit by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/444

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.25...v0.5.26

## 0.5.25 - 2026-11-09

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- test: pin the Cursor turn queue cancellation contract (#442) ([a605799](https://github.com/fitchmultz/pi-cursor-sdk/commit/a605799cdd767e0a38a7541bae17ed714c105c0b))

### What's Changed

- test: pin Cursor turn queue cancellation ownership by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/442

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.24...v0.5.25

## 0.5.24 - 2026-11-09

<!-- npm-release:unreleased:start -->

### Changed

- Debug capture: `drain-events.jsonl` `turn_start` and `turn_end` records now report the live run's SDK result as `sdkOutcome` (`running`, `finished`, `cancelled` or `error`) instead of `done`. `done: true` used to mean finished, cancelled or failed.

<!-- npm-release:unreleased:end -->

- refactor: separate live run outcomes from resource release (#419) ([0d95be9](https://github.com/fitchmultz/pi-cursor-sdk/commit/0d95be9b5d4c68f18bb2ef90a975b4a06e74d3cf))

### What's Changed

- refactor: separate live run outcomes from resource release by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/419

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.23...v0.5.24

## 0.5.23 - 2026-11-09

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- refactor: fold local cleanup outcomes per agent (#418) ([c4a873e](https://github.com/fitchmultz/pi-cursor-sdk/commit/c4a873e0f47c754e07fcc30b86b13cb3d9c758ca))

### What's Changed

- refactor: fold local cleanup outcomes per agent by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/418

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.22...v0.5.23

## 0.5.22 - 2026-11-08

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- fix: share each session store close outcome (#413) ([727e6e5](https://github.com/fitchmultz/pi-cursor-sdk/commit/727e6e51ff676dc11188213919c3b7e393a1484e))

### What's Changed

- fix: share each session-store close outcome by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/413

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.21...v0.5.22

## 0.5.21 - 2026-11-08

<!-- npm-release:unreleased:start -->

### Fixed

- Close a pending `cursor_ask_question` dialog when its turn is aborted. The tool now passes its abort signal to every pi select and text-input dialog, so an RPC `abort`, an extension's `ctx.abort()`, or the bridge's own abort (call deadline, Cursor-side cancellation, session shutdown) records the open question as cancelled, asks no later question and clears `pi-cursor-sdk:ask-question:blocked`. Previously the abort waited until someone answered the dialog. A listed option named exactly `Type a custom answer` now selects that option: the custom-answer entry is then shown as `Type a custom answer (2)`, and with `allowCustom: false` the option no longer opens text input. Answer details keep their existing fields.

<!-- npm-release:unreleased:end -->

- fix: cancel Cursor questions with their owning tool (#414) ([af0697e](https://github.com/fitchmultz/pi-cursor-sdk/commit/af0697e4fd3a387fff156b81e0c4e8cf0995226d))

### What's Changed

- fix: cancel Cursor questions with their owning tool by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/414

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.20...v0.5.21

## 0.5.20 - 2026-11-08

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- fix: restore only the owned MCP timeout wrapper (#417) ([aeadc9e](https://github.com/fitchmultz/pi-cursor-sdk/commit/aeadc9e79c91189e6aad00289d01201844a9da02))

### What's Changed

- fix: restore only the owned MCP timeout wrapper by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/417

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.19...v0.5.20

## 0.5.19 - 2026-11-07

<!-- npm-release:unreleased:start -->

### Fixed

- Keep the last working `dist/` when a build cannot publish its output. `npm run build` and the install-time `prepare` build now move the previous `dist/` aside, rename the new output into place, and delete the previous build only after `dist/` holds the new output. If the new output cannot be renamed into place, the previous build is restored and the build still fails with the original error; previously this failure left no `dist/` at all. If the restore also fails, the build reports the retained `dist.previous.*` directory instead of deleting it. The two renames are not an atomic swap: `dist/` is briefly absent between them. A build killed between the two renames leaves `dist/` absent until the next successful build and keeps the previous build in its uniquely named `dist.previous.*` directory, which is not restored or removed automatically.
- Publish concurrent builds of one checkout one at a time, so one build's rollback can never put an older build over another build's output. Builds still compile in parallel, then take an OS file lock on `dist.lock` (an exclusive `node:sqlite` transaction) only to publish; the OS releases it if a build crashes, so a dead build never blocks the next one. A successful build now always publishes its own output and no longer prints "dist/ was published by a concurrent build". On Node 24 releases before 24.15, loading `node:sqlite` prints Node's ExperimentalWarning.

<!-- npm-release:unreleased:end -->

- Preserve build output across failed concurrent publication (#431) ([760cea4](https://github.com/fitchmultz/pi-cursor-sdk/commit/760cea470f76c2aa5bb4ca50e7f48e13ba41054f))

### What's Changed

- Preserve build output across failed concurrent publication by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/431

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.18...v0.5.19

## 0.5.18 - 2026-11-07

<!-- npm-release:unreleased:start -->

### Fixed

- Report Cursor SDK event-debug wait results and finalization truthfully. `summary.json` reports `waitResultRecorded: true` only when `wait-result.json` was actually written; a failed write is listed in `errors.jsonl` as `wait_result` and is not replaced by a later fallback result. Finalization still waits for the run's stream capture, then stops recording: later records no longer write artifacts or change counts, and a failed finalization keeps its original error without retrying. Provider results are unchanged.

<!-- npm-release:unreleased:end -->

- fix: keep SDK debug finalization truthful and stable (#424) ([6102de6](https://github.com/fitchmultz/pi-cursor-sdk/commit/6102de6308a36b363144697b1c0d08a603412686))

### What's Changed

- fix: keep SDK debug finalization truthful and stable by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/424

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.17...v0.5.18

## 0.5.17 - 2026-11-07

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- docs: clarify the shared HTTP transport record contract (#427) ([2a35e79](https://github.com/fitchmultz/pi-cursor-sdk/commit/2a35e79eca96ce7a2ac80ed1c26d3dc82c2fa4e0))

### What's Changed

- docs: explain shared Cursor transport ownership by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/427

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.16...v0.5.17

## 0.5.16 - 2026-11-07

<!-- npm-release:unreleased:start -->

### Fixed

- Wait for bridge cleanup to finish when disposal and session shutdown overlap. All callers now wait for the loopback endpoint and listener to close.

<!-- npm-release:unreleased:end -->

- fix: await shared bridge disposal completion (#415) ([48866be](https://github.com/fitchmultz/pi-cursor-sdk/commit/48866be20e20f904165fd858d0bcdb6a2f1c46d0))

### What's Changed

- fix: await shared bridge disposal completion by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/415

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.15...v0.5.16

## 0.5.15 - 2026-11-07

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- docs: focus verification on changed behavior (#423) ([de6c3ed](https://github.com/fitchmultz/pi-cursor-sdk/commit/de6c3ed859768871a86ee51e94d41df09a76da50))

### What's Changed

- docs: adopt focused verification and meaningful tests by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/423

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.14...v0.5.15

## 0.5.14 - 2026-11-07

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- refactor: keep invalid-mode notice receipts with the session manager (#411) ([152cae7](https://github.com/fitchmultz/pi-cursor-sdk/commit/152cae70cd05e216d1ba030615a35a050ae90626))

### What's Changed

- refactor: keep invalid-mode notice receipts with the session manager by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/411

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.13...v0.5.14

## 0.5.13 - 2026-11-07

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- refactor: group shell-output state by call (#412) ([74804c7](https://github.com/fitchmultz/pi-cursor-sdk/commit/74804c764694433a1bfc0615d6ae08642da2c54b))

### What's Changed

- refactor: keep shell-output attribution in per-call records by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/412

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.12...v0.5.13

## 0.5.12 - 2026-11-06

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- test: compare native replay renders by visible text (#420) ([650d89f](https://github.com/fitchmultz/pi-cursor-sdk/commit/650d89f1c6c34518f47a0407f682c677bd74f31c))

### What's Changed

- test: compare native replay renders by visible text by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/420

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.11...v0.5.12

## 0.5.11 - 2026-11-04

<!-- npm-release:unreleased:start -->

### Fixed

- Serve Cursor requests in hosts that share one ModelRuntime and register providers only from a session-less bootstrap load, such as PI WEB. Every request previously failed with "Cursor provider binding is not active" because the only accepted registration belonged to an extension instance that never started. A registration whose session never started now serves the bound, active session that issued the request receipt, with that session's scope, compaction/tree purpose, bridge, replay state and cloud recorder. Receipts are shared process-wide because Pi evaluates each extension instance with its own module graph. Unbound or shut-down sessions, receipt-less calls and shut-down registrations still fail closed, and a started registration still rejects sibling receipts. The turn runs in the session's own module, so its agent pool, settings and lifecycle stay with that session. Such sessions follow the native provider's catalog issue and model metadata, including after a composed wrapper or a later registration replaces the provider, so a live catalog refresh clears their startup "missing API key" fallback warning instead of repeating it. Live LOCAL agent claims and HTTP/1 override ownership are process-wide across module copies. Same-file sessions cannot resume each other's live agents, and shutdown resets the transport only when no started live session remains, ignoring siblings marked stale by direct disposal. An unstarted registration does not keep the override alive, and its offline refresh does not replace a live catalog with a missing-key fallback when composed auth is not on the refresh credential. Catalog subscriptions use weak references so they do not retain disposed extension copies. The next catalog publication removes stale subscriptions without notifying disposed sessions.

<!-- npm-release:unreleased:end -->

- Merge pull request #390 from rickycabugawan/fix/shared-runtime-provider-binding ([85f4c5a](https://github.com/fitchmultz/pi-cursor-sdk/commit/85f4c5a18dbc311c4e66c3b78084dfb0398e2e00))

### What's Changed

- Fix shared-runtime Cursor provider ownership by @rickycabugawan in https://github.com/fitchmultz/pi-cursor-sdk/pull/390

### New Contributors

- @rickycabugawan made their first contribution in https://github.com/fitchmultz/pi-cursor-sdk/pull/390

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.10...v0.5.11

## 0.5.10 - 2026-11-03

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Merge pull request #404 from fitchmultz/npm-version-queue-1 ([e9d8b51](https://github.com/fitchmultz/pi-cursor-sdk/commit/e9d8b513bd7e6ecb6ced66ff56b0b4e9a4bd4bf1))

### What's Changed

- Coalesce queued npm version runs by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/404
- Restore queue: max and the final newline in npm-version.yml by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/405
- Skip no-op releases and restate malformed remediation dispositions by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/407

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.9...v0.5.10

## 0.5.9 - 2026-11-02

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Recheck unreported Cursor reviews in automatic releases (#402) ([c587ba6](https://github.com/fitchmultz/pi-cursor-sdk/commit/c587ba6594b8a63c49486c206a5349bdf0d9f5bc))

### What's Changed

- Recheck unreported Cursor reviews in automatic releases by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/402

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.8...v0.5.9

## 0.5.8 - 2026-11-02

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Raise the Pi floor to 1.5.0 (#400) ([10d8523](https://github.com/fitchmultz/pi-cursor-sdk/commit/10d85236a00a59b8422e17a530412aff6c715236))

### What's Changed

- Raise the Pi floor to 1.5.0 by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/400

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.7...v0.5.8

## 0.5.7 - 2026-11-01

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Reconcile queued version source commit [d82e5a3](https://github.com/fitchmultz/pi-cursor-sdk/commit/d82e5a391285c88079fc3e90983d985bae77af7c) (`Merge pull request #397 from fitchmultz/fix/npm12-manager-scripts`), which is already an ancestor of `v0.5.6` (`4dc13ea`).

### Changed

- Version-only metadata release (`package.json`, `package-lock.json`, and `CHANGELOG.md`). All functional and workflow changes from #397 already shipped in `0.5.6`; `v0.5.6...v0.5.7` contains no runtime, build, or dependency changes.

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.6...v0.5.7

## 0.5.6 - 2026-11-01

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Merge pull request #395 from fitchmultz/task/npm-zod-release-gate ([49e7f8d](https://github.com/fitchmultz/pi-cursor-sdk/commit/49e7f8dbcfb6bf76b3f550f49ffd7d3f547cc9ab))

### Changed

- Gate automatic patch releases on exact-scope commit, PR, prospective-release, and retained-candidate reviews. Bind catalog and installer qualification to the candidate and retain npm and GitHub publication evidence (#393, #394, #395).
- Approve Bun and pnpm's required setup scripts with npm 12's targeted `--allow-scripts=bun,pnpm` before the five-mode Node/Bun installer qualification (#397).

### Fixed

- Credit a complete source-file read for a byte-identical package copy after the reviewer opens the package path. The review receipt records SHA-256 provenance. Different package content still requires a complete read.

Cursor runtime behavior and runtime dependency versions are unchanged.

### What's Changed

- Qualify exact review scopes before release (1/3) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/393
- Bind prospective release reviews to the open PR (2/3) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/394
- Gate automatic Cursor releases on exact-candidate review (3/3) by @fitchmultz in https://github.com/fitchmultz/pi-cursor-sdk/pull/395

**Full Changelog**: https://github.com/fitchmultz/pi-cursor-sdk/compare/v0.5.5...v0.5.6

## 0.5.5

### Fixed

- Stop a failed LOCAL Cursor run's shell commands and other native tool processes. SDK 1.0.40 leaves them running after a run fails, for example when it gives up resuming a reset connection, and `Run.cancel()` stops them only while the run is still running. The provider now cancels the run while the SDK records the failure, which the SDK does before it marks the run failed, and still reports the SDK's failure message as a Pi error. A separate SDK error code, when present, is not shown after this cancellation. Explicit Pi aborts and Cloud runs are unchanged (#384).

- Upgrade the exact unbundled Cursor SDK and its optional platform packages from 1.0.37 to 1.0.40 for LOCAL Claude-format hook compatibility: the SDK now enables translation of nested `hookSpecificOutput` denial/rewrite output into the fields its tool adapters consume. It also improves Windows command-hook UTF-8 input and native exit-code propagation. This is not a Pi pre-execution hook, universal policy guarantee, or resolution of the original rtk report (#173).

- Supply SDK 1.0.40's required Zod peer as a direct exact `zod@4.6.6` runtime dependency, with the bundled MCP bridge's newer nested `4.6.7` copies retained by npm's lockfile. This keeps the peer outside the tarball's bundle and reachable by the unbundled SDK under Pi's `--legacy-peer-deps` installation, without peer auto-installation, overrides or SDK patches (#380). A deduplicated root `4.6.7` copy instead gets bundled and breaks that installation.

- Both the SDK's v4/v4-mini parsers and the bridge's v4 parsers now include the bounded-collection fix for [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5): array, set and map size bounds are checked before parsing elements. Zod 4.6.7 differs from 4.6.6 only in version metadata. The legacy `zod/v3` implementation is unchanged, and unconstrained collections still validate every element; this is not a universal resource cap or a claim of a demonstrated SDK exploit.

- Stop `smoke:steering --self-test` from rebuilding `dist/` before its offline probe. The rebuild briefly removed `dist/` while the concurrent package test packed the checkout, producing an intermittent missing `dist/index.js` failure. Live steering runs still rebuild first (fitchmultz/.github#98).

### Changed

- Refresh the fallback catalog from the authenticated SDK 1.0.40 catalog-only observation on 2026-10-31: 49 models, adding DeepSeek V4.1 Flash 1017 (`deepseek-v41-flash-1017`) and recording `cyber=false` on Claude Opus 5.5 variants. All 48 prior model IDs and the 33 bundled checkpoint-derived entries remain; no Agent/model turn or Cloud run was performed.

### Verification and limits

- **User-visible rollout:** admitted user/project Claude hooks returning only nested denial/rewrite output can now affect tool execution where SDK 1.0.37 ignored that output; this is an intended behavior change, not just a test-harness repair.
- Add installed-package contracts for actual Claude settings loading, UTF-8 hook input, nested denial/rewrite, conflicting/mismatched output guards and native exit-2 denial. These use test-only lexical observation, not a production SDK patch, public Agent/backend run or startup canary. Preserve the dated SDK 1.0.37 catalog and older captures at their actual identities; the other original backlog causes remain unqualified and both commit/PR attribution controls remain unavailable.

## 0.5.4

### Fixed

- Identify 0.5.4 as the first candidate containing the native-tool opt-out and `/cursor-abort` from #372, and require an exact publication/installation check. Published npm 0.5.3 ignores that flag and lacks the command; a development version label is not proof of enforcement (#368).
- Keep verified SDK bootstrap output filtered across detached rule/skill work and asynchronous reload gaps with a process-lifetime, versioned sink lease. Preserve unrelated output and expose bounded owner-scoped capability/hook warnings; unknown output is not universally suppressed (#367).
- Isolate native auth/catalog fixtures from the official host's file-backed startup refresh-admission race. Use matching in-memory catalog state for extension-owned assertions; this is not an official-host startup repair (#357).
- Skip credential-URL regex scans when required markers are absent, preserving the existing matching/redaction contract, including percent-encoded cases. Inputs containing both markers retain the existing regex behavior; no universal processing bound is claimed (#371).

### Added

- Add `/cursor-abort` as an explicit session-scoped release path for a pending local Cursor run after a native-tool policy mismatch. Ordinary mismatch remains restorable and never cancels implicitly; idle Pi abort has no active signal after the error has settled. Explicit active provider abort now also releases its captured scope's old pending run before preparation. Recovery never delivers stale Pi results, automatically sends a replacement turn, releases sibling scopes, or undoes already-executed work.

- Add opt-in `PI_CURSOR_NATIVE_TOOLS=0` for MCP-only ordinary LOCAL agents using public SDK `tools: ["mcp"]`, excluding all other main tools including native task/subagents. Capture and forward the same policy for create/resume and split pooled/durable identities only on opt-out, and reject opposite-policy pending-run continuation before delivering Pi results; defaults and text-only summaries are unchanged. Cloud fails closed instead of ignoring the control. Keep Pi builtin exposure explicit, and document that native replay hooks/display flags cannot govern original execution, ambient configured MCP remains unless settings are disabled, and permitted Pi/MCP tools are not a sandbox (#368).

- Add `PI_CURSOR_PI_TOOL_BRIDGE_HOST` (`localhost` or the default `127.0.0.1` in the bridge URL) and `PI_CURSOR_PI_TOOL_BRIDGE_PORT` (one port or an inclusive `N-M` range) so a Cursor team MCP allowlist such as `http://localhost:800*/mcp` can admit the pi tool bridge. The default still binds only `127.0.0.1`; opt-in `localhost` now requires owning both explicit loopbacks on the same port before advertising a URL, with partial-startup cleanup and lifetime-stable host policy. Unset settings keep the previous random-port behavior.

### Changed

- Refresh the fallback catalog from the authenticated SDK 1.0.37 catalog-only observation on 2026-10-22: 48 models, adding Gemini 4 Argon (`gemini-4-argon`) and Muse Wonder (`muse-wonder-1.0`) while preserving all 46 prior records. Keep the 33 bundled checkpoint-derived entries unchanged; no Agent/model turn or Cloud run was performed.
- Prefer the currently exposed Pi tool capabilities, schemas and prompt guidelines instead of hardcoded historical MCP/delegation names. Dynamic registry mapping remains unchanged; this is not qualification of the original Windows bridge report (#206).
- Rewrite the README around installation and everyday use, add a diagram of Cursor inside Pi, and move detailed configuration and maintainer procedures into linked reference pages.
- Align locked development Pi snapshots and their resolved Pi cohort to 1.1.0 ([#353](https://github.com/fitchmultz/pi-cursor-sdk/pull/353)). This is development-only maintenance, not a user runtime Pi upgrade or a new npm publication. Node 24+, official Pi 0.87.1+, optional wildcard Pi/TypeBox peers, and exact unbundled Cursor SDK 1.0.37 remain unchanged; published 0.5.3 and historical qualification evidence retain their original source/version attribution.
- Consolidate redundant tests and unused internal exports/wrappers while retaining native, installed-SDK and persistence boundary owners (#360, #363). Improve fixture contracts for user/custom start events without widening runtime APIs (#361). Make installed-SDK bootstrap-printer fixtures select and restore their terminal environment even under `TERM=dumb`, preserving ANSI and confinement assertions.
- Use the reviewed automatic npm release workflow: an intentional versioned PR merged to main triggers qualification and publication without a new approval step. This candidate does not change publisher policy, authentication, protections or workflow pins (#362).

### Security

- Include the development-only Vite 8.3.1 → 8.3.4 lockfile update already merged in #369; no release-time dependency upgrade is added.

### Verification and limits

- The native-tool opt-out is the supported LOCAL SDK MCP-only tool surface, not interception of native replay or an OS sandbox. Configured MCP remains unless setting sources are narrowed, and permitted Pi/MCP tools can execute arbitrary work. Defaults and existing LOCAL text-only summary isolation remain unchanged; unsupported Cloud opt-out fails closed. No paid Cloud campaign is part of this release.
- Runtime/source checks, package controls, catalog metadata, current-host offline CI and publication are distinct evidence. Preserve retained proof at its actual SDK/host/source identity. No original #173 hook rewrite, #206 Windows bridge readiness, #233 embedded loader, #247 idle recovery, #257 model narration or #339 signal-sender resolution is inferred from this candidate.

## 0.5.3 - 2026-10-07

### Changed

- Upgrade the exact unbundled Cursor SDK and five optional platform pins to 1.0.37. Keep the SDK 1.0.36 catalog capture from 2026-10-06 and private hook canary attributed to their historical version.
- Refresh the fallback catalog from the authenticated SDK 1.0.37 catalog-only observation on 2026-10-07: 46 models, adding Claude Haiku 5.5 (`claude-haiku-5-5`) with 20 thinking/context/effort variants while preserving all 45 prior model records. The 33 bundled checkpoint-derived entries remain unchanged; no Agent/model turn or Cloud run was performed.

### Fixed

- Map boolean `thinking` combined with either `effort` or `reasoning_effort` through native thinking controls. Haiku 5.5 now exposes all five catalog-supported enabled effort levels at both `@300k` and `@1m`; `off` sends `thinking=false` without the effort parameter. Verified offline against the captured SDK 1.0.37 catalog; no Agent/model turn or Cloud run was performed.
- Select the declared TypeScript 7 entrypoint explicitly for all typechecks, matching the build and avoiding npm `tsc` shim collisions.
- Separate SessionManager-owned runtime scopes from unchanged durable identities. A same-file sibling's reload/tree/shutdown no longer closes another manager's pool or pending bridge run; process-local claims exclude live handles from resume and cleanup (#282 reproduced trigger, not the original reporter's full qualification).
- Label structured tool history as historical request/result/error without declaring unmatched requests completed. Preserve prose, IDs, arguments, errors and raw history; do not synthesize tool calls, strip narration or automatically resend effects (#257 mitigation).
- Make `/cursor-tools` report current-registry exposure eligibility, not live-run connectivity. Add opt-in validated initialization and catalog-handler output receipts with explicit client/model/health ceilings (#206 diagnostics, not Windows reporter qualification).

### Security

- Update development-only transitive `source-map-js` to 1.2.2 for its event-loop denial-of-service fix.

### Verification and limits

- Document SDK 1.0.37's new public `computerUse` output through the existing bounded generic Cursor activity/summary fallback, without dedicated action/screenshot presentation or a new public local execution option.
- Record SDK 1.0.37's vendored HTTP/2 ping/response-iteration and local retry-classification source changes. Public controls, bearer/lease/reload mechanisms, LOCAL ID/inherit-only custom agents and inspected storage layouts remain unchanged; internal definition-only MCP setters are not supported options. These source comparisons do not resolve the original #247 authentication cause, #339 signal sender, #173 rtk behavior, #233 Windows loader or #206 readiness reports.
- Exercise real public installed-SDK first-send linking through a blocked key-exchange boundary, with a request-time missing-module negative control. Native SDK-substituted session tests remain separate; neither proves authenticated inference or every embedded loader.
- Clarify inspected SDK hook/parser/authentication mechanisms and remaining reporter-only unknowns (#173, #339, #247, #233). Public commit/PR attribution controls remain absent (#302); no SDK-internal patch or paid test campaign is added.

## 0.5.2

### Fixed

- Pair all shared CI/release workflow invocations, automation inputs, and checkouts at one reviewed revision. The shared fork producer now uses the fork's canonical artifact-set API; the existing host consumer reads the receipt's relative tarball paths and verifies their hashes. Preserve once-resolved latest official/fork targets, offline platform jobs, and manual npm approval.
- Carry forward the Grok 4.7 selection fix from #344 (mirroring #343 by @LucasAIBuilder): omit only an outgoing `context` equal to the base catalog's default-variant context, including unambiguous aliases and fast/slow variants. Keep model metadata, non-default contexts, effort, and speed explicit; omit nothing when no catalog default context exists. The reporter describes an SDK 1.0.36 LOCAL reject/pass pair; that report is not qualification of this release candidate or Cloud behavior.

### Changed

- Align locked development Pi snapshots and their resolved transitives to 1.0.4. These reproducible build inputs are not qualification targets; Node 24+, official Pi 0.87.1+, and optional wildcard Pi/TypeBox peers remain unchanged.
- Include the unpublished 0.5.1 backlog changes below: exact unbundled SDK/platform 1.0.36, static source/compiled-loader graph, native prompt/image and usage ownership, pending bridge-call protection, shell correlation, bounded diagnostics, trusted SDK-native subagents, and persistent LOCAL store roots with migration/cleanup guards. Preserve Pi's native footer, full question UI opt-in (`PI_CURSOR_ASK_QUESTION=1`, off by default), ordinary explicit Cloud capability, and the documented limits. This is not another SDK upgrade or evidence that all open reporter/service issues are fixed.

## 0.5.1 (unpublished source history)

These changes are carried into 0.5.2; this section does not record a successful npm publication. Historical candidate evidence remains bound to its original source, version, and run.

### Added

- Support trusted config-defined SDK-native subagents with independent catalog selections and content-digest session invalidation (adapted from #208 by Sam Armstrong). SDK 1.0.36 LOCAL conversion retains only model ID/inherit, not thinking/fast/context parameters; Cloud retains selections without delegated service-honoring proof. LOCAL compaction/tree summaries remain definition-free.
- Add persistent LOCAL SQLite roots through `PI_CURSOR_SDK_STATE_ROOT` or user `local.storeRoot`, with environment precedence and captured private absolute-path selection (adapted from #236 by @gwatkins-arista). Project/session/CLI roots are excluded; fileless and LOCAL summary stores remain temporary. Root changes retain old history, without automatic copy, merge or deletion.

### Fixed

- Preserve genuine persisted native user input, following notices as background context, and current images across incremental, budgeted bootstrap and offline Cloud fresh prompts (#229). Custom-only continuation does not resend old requests/images; payload/order-changing transforms remain conservative.
- Protect each live run's pending pi bridge calls, including human questions, from idle disposal. After the last owned call settles and the drain lease ends, restart the full configured window, including previously armed cleanup. Explicit cancellation, compaction, shutdown and bridge/MCP deadlines remain independent (#281).
- Filter verified bounded SDK bootstrap frames through one byte-preserving process sink retained through deferred SDK completion and bridge/replay turns. Known plugin-confinement/parser warnings escape the creation-only mute as bounded owner-scoped recovery notices and non-model session entries, without raw paths (#284/#232). Plugin confinement remains enforced; unknown warnings are not universally filtered.
- Keep Cursor SDK and bridge imports in Pi's static extension graph and initialize the native parser vendor path before SDK evaluation (#228). Retained credential-free packed compiled-Bun proof reached the authentication boundary on official Pi 1.0.3/macOS arm64; Windows embedded-loader behavior remains unqualified.
- Preserve scrubbed network classification through real SDK UNAVAILABLE wrappers and bounded cause provenance (#265). Keep SDK-vendored/backend process-error guards scoped; unrelated connect-node-only errors remain fatal. Retry eligibility is not backend recovery proof.
- Match shell completions by exact ID or unique identical arguments, accepting legacy aliases without hiding unmatched/error activity (adapted from #258 by @yansigit). Installed SDK 1.0.36 contracts cover its typed shell payload and ID-less step-before-completed-delta producer, not an observed alias-changing service pair or universal stale-shell recovery.
- Preserve default-store resume/cleanup ownership across the SDK's MD5-to-SHA256 workspace migration, without merging stores. Validate exact recorded identities before bounded path walks and retain same-cwd ownership through admission/open/disposal. Reject unsafe owned layouts before migration; higher user-managed links remain supported only for default storage. This is not a cross-process migration lock.
- Keep custom-root admission exact to the current session. Wrong-domain, identity-less or malformed cleanup candidates become durably non-retryable; temporary damage at admitted paths remains retryable. Retain default cleanup candidates across root changes. Clean up before relocation if desired: restoring a root does not revive excluded candidates. Windows ACL/all-reparse and hostile same-user pathname confinement are not guaranteed.
- Bound artifact gzip output at the existing public size cap. Separate compatibility build, verification and native contracts into bounded phases, stopping timed-out POSIX command descendants before workspace removal without increasing individual test deadlines.

### Changed

- Upgrade the exact unbundled Cursor SDK and all five optional platform pins to 1.0.36; requalify installed stall/error construction, MCP, transport, bootstrap, custom-agent, SQLite and public usage contracts offline. Refresh fallback-catalog provenance from the authenticated SDK 1.0.36 observation on 2026-10-06; all 45 model records match the reviewed metadata and checkpoint limits remain unchanged. The SDK upgrade alone establishes no open service/reporter fix.
- Replace serialized catalog resync with public native API-key auth and accepted-generation publication (adapted from #300/#301 by @yansigit). Startup and login/logout/key/runtime mutations resync matching cache/fallback without catalog requests. Opt-in `PI_CURSOR_HIDE_MODELS_WHEN_LOGGED_OUT` hides AVAILABLE picker/list results, preserving KNOWN CLI identities and login. Cancellation/supersession reject late publication, not underlying SDK transport work.
- Add default-visible `PI_CURSOR_FOOTER`; `0` hides only Cursor extension status, not Pi's native model/usage footer or provider behavior (#213).
- Make `cursor_ask_question` OFF by default; `PI_CURSOR_ASK_QUESTION=1` retains the full bridged UI capability without disabling other pi tools (#238).
- Apply the GitHub issue/PR comment rule to bootstrap and incremental prompt tails: comment only when the user asks (#239). Reads and requested writes remain supported; prompt guidance is not a hard execution-permission boundary.
- Add private strict decimal `PI_CURSOR_LIVE_RUN_IDLE_DISPOSE_MS`, accepting `1`–`2147483647` milliseconds with a five-minute default (adapted from #283 by @aaalexliu). This tunes eligible abandonment cleanup, not authentication/transport recovery.
- Upgrade the bundled MCP bridge to adapter 2.0.2/server 2.3.1/Hono 4.13.13, retaining node-server 2.1.3, bounded JSON parsing and Host/Origin rejection. Upgrade development-only ConnectRPC to 2.2.0 and MCP client to 2.3.1 without replacing the SDK's nested Connect 1.7.0/Protobuf 1.10.0 transport graph.
- Align direct development Pi snapshots/transitives to 1.0.3, root TypeBox to 1.3.36 and Vitest to 5.0.3. Node 24+, official Pi 0.87.1+ and optional wildcard Pi/TypeBox host peers remain unchanged; qualification targets latest stable official Pi and current maintained fork main.
- Extend native context-edit/filtering contracts to preserve raw history, current system instructions/tools and explicit tool removal (#271 native slice only). Strengthen public aggregate-only usage and original-origin terminal/late telemetry contracts without placing cumulative billing in native occupancy or claiming invoice/branch attribution.

### Known limits

- Official Pi 1.0.4 has a demonstrated startup refresh-admission race that can temporarily retain fallback models and an incorrect missing-key warning despite a matching authenticated cache (#337). The shared-owner repair is merged in `fitchmultz/pi` via #190; this release does not claim the official host is fixed.
- Attribution controls remain upstream-blocked in canonical #302 for BOTH commit and PR attribution; #143 is a duplicate, not a fix. LOCAL summary-state isolation is distinct from summary-content quality (#223). The new non-Cursor/opencode parser-warning/SIGTERM report (#339) has no established causal owner. Other open reporter/service cases are not closed by the SDK version or offline contracts.

## 0.5.0 - 2026-10-04

### Breaking Changes

- Bare `ctx.modelRegistry.complete(...)` and `ctx.modelRegistry.streamSimple(...)` calls are unsupported for Cursor models because they lack native session ownership receipts. Custom compaction and other integrations must use the owning AgentSession's stream path or an independent child AgentSession; bind/refresh/reload does not migrate bare calls. See [embedding migration guidance](https://github.com/fitchmultz/pi-cursor-sdk/blob/main/docs/reference.md#embedded-sessions-report-concurrent-cursor-turns).

### Changed

- Refresh the SDK-derived fallback catalog to 45 models, including Claude Sonnet 5.5, GLM 5.3, and GLM 5.3 Flash. Preserve existing checkpoint-derived context windows.

### Fixed

- Isolate concurrent and nested in-process Cursor sessions, including direct compaction/tree/bug-report streams, bridge/replay state, pooled agents, storage, journals, and debug artifacts (#217, #234). Native request-header ownership receipts reject mismatched shared ModelRuntime calls with recovery guidance rather than choosing a sibling.
- Keep cloud archive/delete authority, intents, and results in the command's originating session branch across auth/SDK waits and owner reload/shutdown; unstarted child reload/shutdown no longer closes a parent's live pool.
- Restore native replay wrapper ownership after `/new`, `/resume`, reloads, and session switches without replacing third-party tools (#203).
- Apply configured `models.json` cost rates to mapped token usage with Pi's native pricing helper; default rates and Cursor billed amounts are unchanged (#230, #231; thanks @TianZuo555).
- Resolve the installed Cursor SDK native parser package before SDK initialization, preserving explicit `CURSOR_TREE_SITTER_VENDOR_DIR` overrides (#232).
- Improve diagnostics with bounded, scrubbed structured errors and causes without diagnosing loader or ambiguous session-authentication failures as invalid API keys. The underlying compiled/embedded-host and idle-session failures reported in #228, #233, and #247 remain open.
- Bound bridge tool-call IDs while preserving unique calls and matching results (#237; thanks @gwatkins-arista).
- Keep skill activation callable with its catalog/descriptions intact and a stable system prompt (#244). Each registered session owns its skill catalog, so a sibling's same-named skill or catalog reset cannot change activation.
- Map SDK `reasoning_effort` controls to Pi thinking without changing SDK defaults.
- Repair context floors using the owning native projection, actual request equivalence, model compatibility, and source order after compaction/context edits—not timestamps, summary-looking text, or `tokensBefore`. Keep fresh LOCAL SDK usage authoritative and native components coherent so cumulative bills cannot trigger repeated false compaction.
- Isolate LOCAL compaction/tree summaries in fresh text-only agents and temporary stores, without conversation tools/MCP/bridge/manifest/replay, plan mode, or resume lineage. Await cleanup before summary terminal emission; ordinary capabilities remain intact.
- Preserve every raw turn and original reported/terminal snapshot separately from disjoint public billed data in durable origin/branch journals. Remove process-only UUID watermarks; retain delayed/revised/aggregate-only/error/abort/reopen facts without inventing branch attribution.

### Added

- `/cursor-usage` view, bounded public billing refresh, exclusive private JSON export, and recovery help, leaving Pi's default footer and configured-price estimates intact. Reports unavailable/pending settlement, shared or unknown history, journal gaps, other-branch facts and unclaimed records honestly. No private billing fallback or native invoice-total claim.
- Offline working-tree qualification for exact official Pi releases without committing, including native compaction, summary cleanup and billing regressions.

## 0.4.0 - 2026-09-26

### Breaking Changes

- Require Node.js 24 and Pi 0.87.1, and replace the legacy MCP v1 bridge runtime with the stable MCP v2 server and Hono adapter packages.

### Changed

- Upgrade all direct dependencies to their latest stable releases, including Cursor SDK 1.0.32, TypeScript 7, Vitest 5, and Playwright 1.63.
- Remove obsolete pre-Pi-0.86 context compatibility and the Cursor SDK closed-pipe workaround fixed upstream.

## 0.3.10 - 2026-09-22

### Fixed

- Align native Pi context, tool, and model registration fixtures with the current official and maintained-fork hosts. The provider runtime remains unchanged from 0.3.9.

## 0.3.9 - 2026-09-19

### Fixed

- Serialize replay tool-call arguments once at the Pi transcript boundary to satisfy Pi 0.86.1's JSON-only contract without sharing mutable SDK payloads.
- Preserve secret-scanned JSON and JSONL smoke artifacts byte-for-byte, and fail qualification when retained structured evidence cannot be parsed.

### Changed

- Restore the compiled `dist/index.js` Pi entrypoint and the pre-0.3.8 tool-argument handling. Released Pi 0.85.1 did not require the source-loader or newer transcript-type changes.
- Remove the additional source-host compatibility matrix, probes, and compaction qualification added with 0.3.8. Keep the terminal capture detector fix, which corrects QA evidence rather than runtime rendering.
- Extension filters changed for 0.3.8 must target `dist/index.js` again. Keep exclusions for both entrypoints when disabling Cursor across versions; see README's “Existing extension filters”.

## 0.3.8 - 2026-09-19

### Fixed

- Narrow SDK replay and MCP bridge arguments to JSON objects before emitting Pi tool calls, preserving valid payloads without serialization or casts. This supports Pi's tightened transcript types and reports non-JSON arguments before dispatch.
- Compile source and test fixtures against published Pi 0.85.1, pinned official source, and the fork. Native packed-host checks require common provider, replay, and runtime behavior on every host. The fork additionally qualifies legacy `SystemMessage.replace` checkpoints; current official Pi removed that host feature, which is not required by this extension.
- Load the already-shipped TypeScript source graph through Pi's native loader so provider streams and replay helpers remain host-owned even with local Pi peer packages installed. Keep compiled output for scripts and programmatic consumers.
- Preserve hyperlink text and split terminal control sequences when checking platform-smoke read cards, using Node's terminal-control stripping rather than a custom regular expression.

### Changed

- Native source loading fixes host peer identity at the cost of more initial startup/load work. On macOS/Node 24.21.0/Pi fork `90e6`, three fresh-process, warm-cache loader runs measured 0.85–1.24 s for source versus 0.08–0.13 s for dist; these are not TUI startup timings or guarantees for other environments or repeated `/reload`.
- **Filter migration required:** update old dist-targeting extension filters to preserve include/exclude intent (`+dist/index.js` → `+src/index.ts`, `-dist/index.js` → `-src/index.ts`, `!dist/**` → `!src/**`). The old exclusion alone no longer disables Cursor; retain `-dist/index.js` alongside `-src/index.ts` for rollback. See README's “Existing extension filters”; settings are not rewritten automatically.

## 0.3.7 - 2026-09-16

### Fixed

- Preserve completed Cursor SDK assistant-message boundaries in streamed and persisted output: separate progress messages from the next message without splitting token chunks, duplicating the SDK final result, or adding whitespace to an exact final answer. Carry boundaries through local native-replay drain as well as direct/cloud turns.

- Support transcript-only Pi provider requests via the host's public replay helpers, without requiring those exports on stock Pi 0.84.0 or 0.85.1. Preserve current instructions, section updates, and explicit empty replay-tool snapshots.
- Fingerprint replayed instructions and tool definitions plus individual system-message content/section/tool deltas, so unchanged transcripts stay incremental and changed context reboots correctly.
- Preserve current Pi instructions in fresh cloud prompts, and ignore system updates when finding pending replay/bridge tool results and steering input.
- Handle Pi's XML-wrapped tool/rule/skill sections and project-context serialization without duplicating local rules or skill catalogs. Cloud keeps project instructions and omits the local skill catalog.

## 0.3.6 - 2026-08-18

### Fixed

- Isolate `smoke:visual` captures from the host: pi runs with `PI_CODING_AGENT_DIR=<out-dir>/pi-agent` (seeded `auth.json`, `quietStartup`, telemetry off), `PI_OFFLINE=1`, and `PI_SKIP_VERSION_CHECK=1`, so host extensions, skills, MCP config, update banners, and package-update notices no longer pollute visual evidence.
- Start the visual-smoke tmux session in `--cwd` with a non-login shell, eliminating `shell-init: getcwd` noise from a stale tmux-server working directory.
- Forward `--session-id` to pi only when explicitly provided, so fresh captures no longer show the new-session warning line; the HTML render labels pi-assigned sessions instead of failing.

## 0.3.5 - 2026-08-18

### Fixed

- Keep billed `getUsage()` rows as spend only. Occupancy `totalTokens` uses local turn-ended usage only when it is below the latest compaction `tokensBefore`, so a stale or cumulative Cursor total cannot restick the footer or retrigger auto-compact (#204).
- Leave local-resume persist suppressed across any `turn_end` that fires during compaction summarization; only `session_compact` clears the guard (#223).

## 0.3.4 - 2026-08-18

### Changed

- Pin the runtime to exact `@cursor/sdk@1.0.27` and recapture installed-package ripgrep, stalled-connection, HTTP/1.1, PR-control, closed-writable, and `getUsage` contracts against that pin.
- Refresh the 37-model Cursor fallback catalog and checkpoint-derived context-window snapshot from the live `@cursor/sdk@1.0.27` runtime, including Grok 4.6.
- Make `cursor/grok-4.6` the recommended local/smoke default (`:slow` for live evidence). Composer 2.5 remains in the catalog.

### Added

- Apply billed `Agent.getUsage()` spend to pi assistant usage for local and cloud turns. Local billed rows are selected by unseen usage UUIDs (never by a client-minted `run-*` id). Cloud reports prefer mapped `AgentUsage` and keep the REST `/v1/agents/:id/usage` fallback.

### Fixed

- Keep billed token spend when cumulative `inputTokens + outputTokens` exceeds the model context window, while occupancy `totalTokens` still uses in-window turn-ended occupancy or the post-compaction estimate floor.
- Ignore assistant occupancy at or before the latest `compactionSummary`, and ignore measurements at or above that summary's `tokensBefore`, so split-turn keep cannot restick the footer at the pre-compaction watermark.
- Drop compaction-summarizer local-resume handles: `session_before_compact` suppresses persist, and `session_compact` clears any pending handle so the first later `turn_end` cannot flush the one-message summarizer lineage (#223).
- Write smoke self-test fake `pi` helpers as ESM so Node 24 shebang execution can dump env without `require`.

## 0.3.3 - 2026-08-14

### Changed

- Hardened the precompiled import guard for legacy and future Pi package aliases plus `createRequire()` / `require.resolve()` escape hatches, while preserving the intentional Cursor SDK ripgrep resolution path.

## 0.3.2 - 2026-08-14

### Fixed

- Keep every Cursor runtime subtree that imports Pi host peers in Pi's static extension graph, preventing precompiled native `import()` from bypassing Pi's peer resolver after install-time dev-dependency pruning. This restores Cursor startup, native tool registration, provider turns, session-agent lifecycle, compaction, AGENTS.md deduplication, and stored Pi credential lookup from a pruned install.
- Retain safe lazy boundaries for the installed Cursor SDK, SQLite store, MCP bridge implementation, and generated fallback catalog, with an import-graph regression test that rejects future native dynamic imports reaching Pi host peers.

## 0.3.1 - 2026-08-14

### Changed

- `scripts/build.mjs` now reaps `dist.staging.<pid>` directories stranded by dead builds (SIGKILL or crash mid-emit) at the start of every build. Only pids already gone at the signal-0 probe are eligible; pid reuse in the tiny probe-to-remove window remains an inherent limitation. Reaping is best-effort: an unreapable strand warns instead of failing the build.
- `dist/` is now published by retrying this build's own `rename` instead of waiting on another build. A rename failure yields only when `dist/` exists and is non-empty (an existence check, not an errno check, so platforms that report a different code for rename-onto-existing-directory still behave correctly); otherwise the staging tree is retained and the rename retried, so this build can publish its own output rather than wait on a concurrent winner's scheduling. This closes the review-identified windows where a losing build could exit 1 while a concurrent winner was mid-swap or descheduled.
- `scripts/prepare.mjs` forwards build output on success too, so install-time diagnostics such as the concurrent-swap race-loss warning are no longer swallowed. If both the build and the final dev-dependency prune fail, the prune warning no longer masks the original build error (and may leave the dev toolchain for manual cleanup).
- New automated coverage for the staging swap: failed TypeScript emits preserve the previous `dist/`; successful builds purge stale files; dead-pid staging dirs are reaped while live ones survive; the real-process smoke narrows from three twelve-wide rounds to one four-way round; empty directories are not accepted as winners; slow winners cannot time out another build; and publish failures exhaust a bounded retry, fail loudly, and may leave `dist/` absent after removing the old output.

## 0.3.0 - 2026-08-13

### Changed

- The Pi extension manifest now loads precompiled `dist/index.js` instead of transpiling `src/index.ts` through jiti. This reduces load cost on cold starts and after cache invalidation (fresh installs, `pi update`, cache eviction); warm starts with a hot jiti cache were already near parity. A `prepare` lifecycle script builds `dist/` on install and update (including Pi's `npm install --omit=dev` flow) and prunes the dev toolchain back out afterwards.

## 0.2.0 - 2026-08-06

### Added

- Add a dated, hash-verified evidence bundle for Cursor's persisted system messages and reconstructed tool guidance for Grok 4.5, Claude Opus/Fable 5, and GPT-5.6 Sol/Terra/Luna.

### Changed

- Require Pi 0.84.0 or later, pin the local Pi validation packages to exact 0.84.0 with TypeBox 1.3.7, move pi-ai imports from the temporary compatibility entrypoint to the supported root API, and update test harness contexts for Pi's scoped-model and native-provider registration types.
- Bound Vitest concurrency to four workers so process and filesystem contract tests remain reliable on high-core platform-smoke hosts.
- Refresh the 34-model Cursor fallback catalog and checkpoint-derived context-window snapshot from the live `@cursor/sdk` 1.0.23 runtime.

### Security

- Refresh vulnerable transitive releases within their existing ranges: bundled Hono, fast-uri, and ip-address plus development-only PostCSS and protobufjs. The remaining production audit findings are confined to the pinned Cursor SDK → ConnectRPC → undici chain, which has no compatible fix.

### Fixed

- Normalize checkpoint context-window keys to current selectable model identities, collapse redundant default `:fast`/`:slow` aliases, reject conflicting equivalent selections, remove stale or ambiguous aliases, and reuse base-model context evidence for unobserved equivalent aliases.
- Give Windows platform-build checks the same 15-second Vitest scheduling headroom as the full Windows test run, while preserving normal local test timeouts.
- Pass live PTY smoke prompts as direct Node argv through Pi's interactive initial-message contract, isolate unrelated startup probes with `PI_OFFLINE=1`, and keep final markers out of prompt echoes.
- Run required platform targets sequentially so concurrent VM/container load and Cursor API calls cannot starve otherwise healthy smoke lanes.

## 0.1.62 - 2026-07-29

### Added

- Emit `pi-cursor-sdk:ask-question:blocked` (`{ active: boolean }`) while `cursor_ask_question` awaits pi UI input, and clear it in `finally`. Consumers (e.g. Herdr) can subscribe and map it to blocked/working; listening is out of scope for this package.
- Record each distinct local Cursor agent whose send is initiated once per native pi session in a non-resumable `cursor-sdk-agent-lineage` custom entry, including failed/cancelled runs and when local resume is disabled.

### Fixed

- Suppress Cursor SDK `DOMException [AbortError]` while any provider turn or session guard is active (stall detector / inter-turn timers), and treat installed SDK `RetriableError: Connection stalled repeatedly` as a retryable network failure (#194, #197).
- Map observed local Cursor SDK prompt usage into pi-additive components (`input = inputTokens - cacheRead - cacheWrite`) with `totalTokens = inputTokens + outputTokens`, reject invalid cache partitions, and floor approximate occupancy at the last compatible same-model in-window assistant measurement; cloud raw usage remains display-only (#196).
- Omit invariant Pi system instructions from incremental local Cursor prompts; bootstrap/rebootstrap still send the current system section, and system-prompt changes still force context-divergence bootstrap (#192).
- Capture `pi --list-models cursor` fully before searching for `composer-2.5` in `smoke:live`, so large catalogs no longer SIGPIPE the prereq under `pipefail`.
- Isolate ambient Git `HOME` and `XDG_CONFIG_HOME` in cloud local-state tests so host `url.*.insteadof` rewrites cannot poison remote-identity probes.

### Security

- Raise `@modelcontextprotocol/sdk` to exact `1.30.0` and `@hono/node-server` to exact `2.0.12`, and ship both as a published `bundledDependencies` closure so hostile host trees cannot force MCP onto vulnerable `@hono/node-server` `<2.0.5` (GHSA-frvp-7c67-39w9). Residual `npm audit --omit=dev` findings are the Cursor SDK → ConnectRPC → undici chain with no compatible fix.

### Changed

- Tighten Cursor Cloud AGENTS.md setup notes: durable Node/PATH/smoke prerequisites only; Linux-only checks are partial evidence and do not replace `smoke:platform:all`.

## 0.1.61 - 2026-07-22

### Added

- Add default-on `PI_CURSOR_ASK_QUESTION`; set it to `0` to remove `cursor_ask_question` without disabling the rest of the pi tool bridge.
- Add strictly opt-in Cursor Cloud pull-request controls: `--cursor-cloud-auto-create-pr` / `PI_CURSOR_CLOUD_AUTO_CREATE_PR` / `cloud.autoCreatePR` and `--cursor-cloud-skip-reviewer-request` / `PI_CURSOR_CLOUD_SKIP_REVIEWER_REQUEST` / `cloud.skipReviewerRequest`. Unset controls remain omitted from SDK options, project config is excluded, and local runtime behavior is unchanged.
- Add strictly opt-in local-agent HTTP/1.1/SSE compatibility through `PI_CURSOR_HTTP_1_1`, `/cursor-http [on|off|toggle]`, and user `cursor-sdk.json` `local.useHttp1ForAgent`, resolved as session > environment > user > unset. Explicit values configure the Cursor SDK before local agent creation, session shutdown clears extension-owned SDK transport state before module reload, transport choices split the pooled agent key, and enabled local status shows `http1`; cloud and unset/default behavior remain unchanged. The pool-key shape change makes pre-upgrade local resume handles rebootstrap once; superseded handles remain eligible for explicit `/cursor-local-resume-cleanup`.

### Fixed

- Give each persisted pi session its own Cursor SDK SQLite store under the workspace SDK state root and thread that exact store through local create/resume, message reads, checkpoint lookup, delete, and explicit cleanup paths, preventing parallel pi sessions from contending on one workspace `index.db`. Fileless acquisitions use unique OS-temporary stores with guarded graceful removal and start a fresh agent after in-process invalidation instead of reopening a disposed temporary store. Resume entries now version their store identity; legacy entries keep the default workspace store for resume and migrate to the per-session store after fallback or replacement. Older extension versions ignore the new version-2 resume entries after a downgrade.
- Initialize `CURSOR_RIPGREP_PATH` from the installed Cursor SDK platform package before local agent creation, including nested npm dependency layouts, so Cursor-native Grep/Glob can use the bundled executable.
- Bound pending pi bridge `CallTool` waits to the effective MCP tool timeout, with a lower-only `PI_CURSOR_PI_BRIDGE_CALL_TIMEOUT_MS` override; expiry and cancellation remove stale calls and abort active pi execution when available.
- Fail closed before Cursor Cloud agent creation when an explicit repository/ref cannot be matched to one unambiguous local remote-tracking target, when local state is dirty/unpushed/unverifiable, or when Git metadata, URL rewriting, refspec ownership, replacement/graft ancestry, sparse-index state, or ambient Git redirection makes the target uncertain. `--cursor-cloud-allow-local-state` remains the explicit override.
- Require project-trust provenance from Pi's `project_trust` event or explicit `--approve` before reading or writing `.pi/cursor-sdk.json`; project-local package installs loaded after trust resolution must use `--approve`, and concurrent config writers preserve unrecognized fields through a serialized read-modify-write update.
- Preserve scrubbed Cursor Cloud authentication and GitHub integration remediation without exposing credentials, URL userinfo, bearer values, or unsafe help URLs.
- Suppress raw Cursor SDK `AbortError` DOMException/Error process failures only while an active provider turn has declared abort suppression and the stack has Cursor SDK provenance; inactive, undeclared, and non-Cursor abort errors remain visible.

### Changed

- Expand the maintainer-only `npm run smoke:cloud` release gate to create, seed, and delete a private UUID-named GitHub repository while proving cancel, starting-ref branch, direct-push, missing-branch, lifecycle-delete, exact agent cleanup, and authenticated repository-deletion contracts. Add fail-closed `SIGINT`/`SIGTERM` handling, including a real event-loop checkpoint before the atomic evidence commit and handlers retained through process teardown, plus account-conditional artifact/raw-usage observations. The gate now requires `gh` authorization to create/push/delete private repositories; product runtime behavior and defaults are unchanged.
- Add a required packed-install `cursor-http1-live` platform lane on macOS, Ubuntu, and native Windows that completes a real HTTP/1.1/SSE local provider turn and asserts the visible `http1` status.

### Security

- Refresh lock-resolved `hono`, `fast-uri`, and `body-parser` to patched versions. `npm audit --omit=dev` still reports five vulnerable package entries covering ten public transitive advisories: the pinned Cursor SDK's ConnectRPC path has no compatible fixed `undici` release, while the MCP SDK's remaining Hono `serve-static` advisory is fixed only in a major `@hono/node-server` version outside the SDK's declared range and is not exercised by this extension's loopback `StreamableHTTPServerTransport`; no compatible non-breaking upstream update is currently available for those remaining paths.

## 0.1.60 - 2026-07-17

### Fixed

- Contain the fatal raw `write EPIPE` uncaught exception the Cursor SDK's local shell executor can surface when a spawned child exits mid stdin write. Containment matches only the exact observed shape (code `EPIPE`, syscall `write`, stack exactly the single async pipe-write completion frame `WriteWrap.onWriteComplete`) and only while a local Cursor provider turn is active (from the turn's pre-send live-run drain through run completion, including the live-run wait window). A contained hit marks that turn's pooled/resumable local agent transport dead so the next acquire disposes it with a bounded wait and recreates it. EPIPE outside an active local turn — including idle pooled agents between turns — and the multi-frame synchronous write-path EPIPE from pi's own piped stdout or a dead terminal stay fatal. Known limit: an in-flight async pipe write anywhere in the process produces an identical shape, so one such EPIPE landing exactly during an active local turn is also contained; the next write to that pipe still dies normally.

## 0.1.59 - 2026-07-16

### Changed

- Migrate stored Cursor API-key reads from the removed root `AuthStorage` export to the Pi 0.80.9 `readStoredCredential()` contract, accepting only stored `api_key` credentials before the existing environment fallback.
- Build extension test contexts through an isolated async `ModelRuntime` and `ModelRegistry` compatibility facade, and refresh exact Pi development dependencies to 0.80.9 while preserving wildcard runtime peers.

## 0.1.58 - 2026-07-14

### Changed

- Update the Pi development and validation baseline to 0.80.7, including Pi's 372k GPT-5.6 Codex metadata, and expose opt-in `max` thinking only when Cursor advertises a distinct `max` value.
- Wait for Pi's final-idle `agent_settled` RPC event in smoke/debug harnesses instead of stopping at a low-level `agent_end` that may precede retries or queued work.

## 0.1.57 - 2026-07-10

### Changed

- Prefer exposed `pi__mcp` and `pi__subagent` bridge tools for MCP work and delegation, with Cursor-configured MCP and Cursor-native subagents as fallbacks when the matching pi tool is not exposed or is unavailable.
- Update the Pi development and platform-smoke baseline to 0.80.5, including native `openai-codex/gpt-5.6-luna`, `gpt-5.6-sol`, and `gpt-5.6-terra` metadata.
- Enable guarded branch-scoped local Cursor SDK resume by default for local runtime; users can opt out with `--cursor-no-local-resume`, `PI_CURSOR_LOCAL_RESUME=0`, or `local.resume: false`.

### Added

- Refresh the reviewed Cursor fallback catalog with Cursor's GPT-5.6 Luna/Sol/Terra models and Claude Sonnet 5, including the SDK-advertised aliases, context variants, reasoning/effort levels, and fast selections.
- Add `/cursor-refresh-config` to call the current pooled Cursor SDK agent's `agent.reload()` for filesystem Cursor config refreshes without recreating the agent.
- Add explicit local Cursor safety controls: `--cursor-auto-review` / `PI_CURSOR_AUTO_REVIEW` and `--cursor-sandbox` / `PI_CURSOR_SANDBOX`, plus `local.autoReview` and `local.sandboxOptions.enabled` config. Defaults stay off.
- Add one-shot manual local stuck-run recovery with `--cursor-local-force` / `PI_CURSOR_LOCAL_FORCE`, consumed only at the next actual `Agent.send(..., { local: { force: true } })` so pre-send failures/aborts preserve it and session reload cannot rearm a consumed CLI flag; no persistent config default, retry loop, or automatic force recovery is added.
- Add minimal explicit Cursor cloud runtime execution after first-use acknowledgement and safety preflight. Defaults stay local + loopback MCP; cloud runs use fresh context by default, skip the pi bridge/local MCP/env forwarding, leave cloud agents alive for Cursor-managed cleanup, and keep project config limited to the runtime default for the initial cloud slice.
- Show Cursor runtime directly in the interactive status footer (`cursor:local · fast:on|off|n/a`, `cursor:cloud · fast:n/a`) so cloud opt-in is visible.
- Name explicit Cursor cloud agents from the current pi session title when available so Cursor Cloud agent lists are easier to match back to pi sessions.
- Add explicit Cursor-managed cloud environment selection with `--cursor-cloud-env-type`, `--cursor-cloud-env-name`, `PI_CURSOR_CLOUD_ENV_TYPE`, `PI_CURSOR_CLOUD_ENV_NAME`, and `cloud.environment.type/name` user config. This selects Cursor Cloud `cloud` / `pool` / `machine` environments without forwarding local env values.
- Stream bounded display-only Cursor Cloud completion telemetry when available: agent/run IDs, pushed branch, repository and PR URL, passive artifact paths, and raw cloud usage without persisting it into transcript content or feeding that usage into pi accounting.
- Add `/cursor-cloud list`, `/cursor-cloud archive <bc-agentId>`, and `/cursor-cloud delete <bc-agentId> --yes` for session-branch recorded cloud agents; archive/delete reject empty, non-`bc-`, wildcard, unrecorded, bulk, and unconfirmed delete requests before SDK calls.
- Add guarded branch-scoped local Cursor SDK resume; it stores SDK agent IDs only in pi session custom entries, re-supplies the current model and loopback MCP bridge, bootstraps the current pi transcript once after process reattachment, and falls back to create+bootstrap with a display-only continuity note when resume is unavailable.

### Fixed

- Prevent Bun from terminating pi when `@cursor/sdk` 1.0.23's controlled-exec error path writes to an already closed internal iterable during a long bridged tool call. Suppression is limited to the exact `WriteIterableClosedError` name/message with Cursor SDK stack provenance for the Pi session lifecycle because controlled-exec can reject after the originating provider turn; Connect/network/abort suppression remains active-turn scoped, and unrelated failures remain fatal.
- Stop applying Cursor SDK `RunResult.usage` to pi assistant messages when no per-turn `turn-ended` usage is available; long local sessions can report full-agent-context usage there, which can poison compaction/session token totals. Pi now falls back to bounded local estimates unless real per-turn SDK usage is present and fits the selected model window.
- Pass the current Cursor model selection on every SDK `agent.send()` so resumed and pooled agents keep pi's active model as the source of truth.
- Fail closed on invalid explicit Cursor runtime or cloud-context CLI/environment values, and report the effective runtime source or safety cap from `/cursor-runtime` instead of claiming a shadowed session value took effect.
- Apply `local.resume` enable/disable changes to the next pooled-agent turn without recreating the agent.
- Force-create the replacement local SDK agent after incremental-threshold or context-divergence rebootstrap while keeping resume persistence enabled for the replacement, instead of resuming the agent the reset just disposed.
- Stop parsing process-wide `--api-key` values during startup discovery; provider turns keep Pi's scoped `options.apiKey`, while model refresh and Cloud lifecycle commands ask Pi's `ModelRegistry` for provider `cursor`, preventing another provider's key from reaching Cursor SDK calls while preserving stored and environment Cursor auth fallback.
- Terminate full smoke-runner process trees on timeout/cleanup, give bounded Windows CIM orphan discovery enough time under VM contention, reject unknown or conflicting paid smoke lane arguments before starting a live run, and prepare a root-started wrapper around the unprivileged Ubuntu Node image so Crabbox can install its SSH bootstrap dependencies.
- Persist Cursor Cloud agent intent immediately after `Agent.create()` and before debug/abort handling to a branch-bound, fsynced, newline-framed sidecar keyed by stable pi session ID, opened through regular-file descriptor identity checks without following symlinks (POSIX mode `0600`, Windows user-directory ACL), and persist returned run IDs before abort/wait handling so rejected, cancelled, or first-turn-crashed sends remain cleanup-eligible; individually truncated records no longer hide later valid IDs, successive run/report records merge without losing metadata, anchored journals fsync Pi session JSONL first, archive/delete require auth before durable intent/result records, tolerate optional Pi-mirror failure after a durable result, and leave durable intent pending when the sidecar result fails, Cloud requires a persisted pi session, lifecycle persistence failures fail closed with bounded cancellation and dashboard guidance, and optional debug-write failures cannot orphan returned or live runs.
- Verify and fsync exact local-agent cleanup intent in the Pi session JSONL before SDK deletion, fsync the result afterward, use Windows-compatible read-write flush descriptors, and keep both durable intent and current-process state blocking retry when result durability fails.
- Make Cloud smoke cleanup harvest exact agent IDs from canonical session/lifecycle artifacts as well as optional debug metadata, archive the union, and retain artifacts on run or cleanup failure.
- Keep canonical platform artifact transport below Crabbox's 64 KiB ceiling with gzip JSON/base64 inline bundles or checksum-verified 32 KiB no-sync chunk retrieval before lease release; large bundles now use only the exact CWD-relative `.platform-artifact-bundle.gz` final component, created and written exclusively through a no-follow identity-checked descriptor, and chunk/marker validation rejects every parent-bearing path. Bounded scans accept caller roots only when their real path matches the same relative path beneath the canonical real CWD or temp base (preserving expected macOS `/var` → `/private/var` aliasing while rejecting user-created intermediate links), then hold each traversed directory and recheck its identity plus immutable ctime/mtime/size/link/mode snapshot around traversal and file reads, so nested rename/symlink ABA cannot expose outside bytes. Scans still cover every regular artifact before transport exclusions, reject non-regular entries, prune `node_modules`/`.git`, fail closed on oversized or unscannable files, and any traversal failure emits only bounded failure evidence rather than findings or previously observed bytes; bundles cap compressed/inflated/per-file/file-count/aggregate extraction before host writes, reject duplicate/file-prefix bundle paths and symlinked or pre-existing host destinations, and extract only through exclusive identity-checked descriptors after securing destination directories. Compact output still uses `--capture-stdout` and preserves real scenario exit codes. Windows controllers reject nonempty extraction before mutation because Node has no handle-relative Windows creation API; Windows remains a supported matrix target from the POSIX controller, with target-side scan/spill identity guards kept free of POSIX-only flags.
- Reject local resume handles that cross user messages already persisted at process startup, preventing a hard-crash restart from resending a prompt that the prior Cursor agent may already have accepted.
- Reject non-HTTPS and credential/query/fragment-bearing Cursor Cloud repository URLs before `Agent.create()`, and redact URL/SCP-style userinfo from provider and maintainer output.

## 0.1.56 - 2026-07-04

### Changed

- Upgrade the pinned Cursor SDK runtime dependency to exact `@cursor/sdk@1.0.23` after auditing the 1.0.22 → 1.0.23 package/type/docs delta.
- Bump the local pi validation baseline (`@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`) to `0.80.3` after reviewing the current installed Pi 0.80.3 changelog.

### Fixed

- Preserve Cursor SDK `RunError` terminal failure details and codes when formatting failed run diagnostics.

### Validation

- `npm run typecheck`, `npm test`, `npm run check:platform-smoke`, `npm pack --dry-run`, and `npm run smoke:platform:all` pass locally.
- Thermo-nuclear subagent release review signed off with no behavior, TUI/visual, package-baseline, or maintainability blockers.

## 0.1.55 - 2026-07-02

### Changed

- Show Cursor models that do not expose a Cursor `fast` parameter as `cursor-fast:n/a` in the interactive footer instead of plain `cursor`, including `cursor-fast:n/a · plan` when Cursor plan mode is active.

### Validation

- `npm test`, `npm run typecheck`, `npm run typecheck:tests`, `npm pack --dry-run`, `npm run smoke:platform:all`, and release review pass locally.

## 0.1.54 - 2026-07-02

### Changed

- Show Cursor fast state explicitly in the interactive footer for fast-capable Cursor models as `cursor-fast:on` or `cursor-fast:off`, while preserving plain `cursor` status for Cursor models without fast support and clearing status for non-Cursor models.

### Fixed

- Accept wrapped `package.json` read-card paths in platform-smoke visual assertions while keeping JSONL result checks as the source of truth for the actual bridge read target.

### Validation

- `npm test`, `npm run typecheck`, `npm run typecheck:tests`, `npm pack --dry-run`, `npm run smoke:platform:all`, and subagent review loop pass locally.

## 0.1.53 - 2026-06-29

### Changed

- Use real per-turn Cursor SDK usage when available, including cache read/write fields, while keeping local prompt/output estimates as the no-SDK-usage fallback. SDK-attributed context occupancy includes the latest turn's input, output, cache-read, and cache-write counters per the SDK and pi compaction contracts; fallback context occupancy uses the replayable context estimate so split tool turns do not show a tiny footer percentage next to large input counts.
- Shorten Cursor bootstrap and incremental prompt boundary text while preserving host-tool, configured MCP, pi bridge, exact-output, shell cwd, plan-mode, and latest-image guidance. The callable-surface manifest remains enabled by default but uses compact wording for Cursor host/configured MCP tools and pi tools/bridge exposure.

### Fixed

- Resolve standalone Windows platform-smoke suite setup by resolving the local `pi` CLI after target dependencies are installed instead of falling back to a missing global `pi.cmd`.

### Validation

- Usage accounting regression tests prove the old 6.7M cumulative fixture now reports per-turn input `25,432`, cache read `24,000`, and context `26,044` instead of a sub-1k char/4 estimate or cumulative input.
- Prompt-builder measurement reduced pi's local bootstrap estimate from 537 to 367 tokens for explicit no-bridge eval prompts and from 546 to 367 tokens for interactive bridge prompts; this is not a claim about real Cursor token savings because SDK/Cursor-side settings, rules, and tool schemas dominate actual usage.
- `pi-model-eval` default-seed HumanEval+ smoke for `cursor/gpt-5.5@272k (medium)` passed 5/5 with average pi-estimated input reduced from 721.2 to 648.2 on the same first five tasks; real Cursor usage is now reported from SDK usage when available.
- Focused live smokes verified exact-output, Cursor-native file read, pi bridge `pi__read`, and corrected footer context percentages after split tool turns.
- `npm run verify`, `npm pack --dry-run`, and `npm run smoke:platform:all` pass locally; release-review subagent returned no findings.

## 0.1.52 - 2026-06-28

### Fixed

- Serialize Cursor provider turns per pi session scope so parallel same-session Cursor model evaluations cannot supersede each other's SDK session agent or drain the wrong live run. Queued aborts now return an aborted stream without creating a Cursor SDK agent or leaking the turn queue.

### Validation

- `npm run check:platform-smoke`, `npm run typecheck`, `npm test` (796 tests), and `npm publish --dry-run` pass locally.
- `npm run smoke:platform:all` passes on macOS, Ubuntu, and Windows native with Cursor auth. Artifact index: `.artifacts/platform-smoke/latest.json`.
- Subagent review/fix loop and thermo-nuclear release review completed with final `NO FINDINGS`.

## 0.1.51 - 2026-06-25

### Changed

- Upgrade the pinned Cursor SDK runtime dependency to `@cursor/sdk@1.0.22` after auditing the 1.0.19 → 1.0.22 package/type/docs delta. Cursor SDK now declares its Node ConnectRPC transport dependency directly, so packed npm installs resolve `@connectrpc/connect-node` from the SDK path instead of failing at runtime (#131).
- Refresh the offline Cursor fallback model catalog from the live SDK catalog: add `claude-fable-5` and `composer-2`, and preserve variant-only `cyber=false` defaults on Opus variants. Live authenticated discovery remains the source of truth.
- Codify the maintainer release-review gate: npm/GitHub releases must run a thermo-nuclear review/fix loop until no findings or polish items remain, in addition to the platform smoke gate.

### Fixed

- Classify Cursor SDK `onStall` cancellation wrappers (`ConnectError: [unknown] [canceled] This operation was aborted`) as retryable network failures during active Cursor turns so sudden network outages do not escape as process-level crashes (#128).

### Validation

- `npm run verify` passes against package version `0.1.51` (`check:platform-smoke`, `typecheck`, and `npm test` with 794 tests).
- `npm pack --dry-run` produces `pi-cursor-sdk-0.1.51.tgz` without bundling `@cursor/sdk` or its transport tree; a temp consumer install resolves `@connectrpc/connect-node` from the `@cursor/sdk@1.0.22` dependency path, `npm ls @connectrpc/connect-node undici` is coherent, and the SDK imports successfully.
- `npm run smoke:platform:all` passes on macOS, Ubuntu, and Windows native with Cursor auth (platform-build, native-replay visual matrix, bridge visual matrix, abort cleanup, packed installs, PTY/ConPTY capture, JSONL assertions, redaction scans). Artifact index: `.artifacts/platform-smoke/latest.json`.
- `npm audit --audit-level=low` reports 3 upstream advisories in the SDK-owned `@connectrpc/connect-node -> undici@5.29.0` tree with no npm-provided fix; this release keeps npm dependency resolution coherent rather than bundling a mismatched transport override.

## 0.1.50 - 2026-06-24

### Added

- Normalize Cursor context-overflow failures into pi's `context_length_exceeded` form via a `message_end` handler so pi's auto-compact-retry recovery fires when a Cursor run fails on a too-large prompt. Scoped to the Cursor provider, limited to `stopReason === "error"`, never matches throttling/rate-limit signals, and idempotent. See pi `docs/custom-provider.md` "Context Overflow Errors".

### Changed

- Bump the local pi validation baseline (`@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`) from `0.80.1` to `0.80.2` after reviewing current installed Pi 0.80.2 docs and types. Published pi core peer dependencies remain `"*"`.
- Reconcile the README recommended/validated pi baseline wording (previously `0.80.1` recommended vs `0.79.10` validated) to the current `0.80.2` baseline.

### Validation

- `npm run typecheck`, `npm test` (790 tests), and `npm pack --dry-run` pass against the `0.80.2` pi core local validation baseline.
- `npm run smoke:platform:all` passes on macOS, Ubuntu, and Windows native (native-replay visual matrix, bridge visual matrix, abort cleanup; packed installs, PTY/ConPTY capture, JSONL assertions, redaction scans) with Cursor auth.

## 0.1.49 - 2026-06-23

### Changed

- Update the local pi validation baseline to `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, and `@earendil-works/pi-tui` `0.80.1` after reviewing the Pi 0.80.0 and 0.80.1 changelogs plus current package/provider docs.
- Move source and test imports that typecheck against old root `@earendil-works/pi-ai` globals to `@earendil-works/pi-ai/compat`, matching the Pi 0.80 migration guidance.

### Validation

- `npm test`, `npm run typecheck`, and `npm pack --dry-run` pass against the `0.80.1` pi core local validation baseline.

## 0.1.48 - 2026-06-22

### Fixed

- Bundle Cursor's Node ConnectRPC transport seam with `undici` `7.28.0` so downstream `pi install npm:pi-cursor-sdk` production installs inherit the audited transport dependency instead of npm's root-only `overrides` fix.

## 0.1.47 - 2026-06-22

### Changed

- Update the local pi validation baseline to `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, and `@earendil-works/pi-tui` `0.79.10` after reviewing the Pi 0.79.10 changelog, extension compaction events, provider/package docs, and release workflow.

### Fixed

- Refresh the test event harness for Pi 0.79.10's required `session_before_compact` and `session_compact` `reason` / `willRetry` metadata.

## 0.1.46 - 2026-06-21

### Changed

- Update the local pi validation baseline to `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, and `@earendil-works/pi-tui` `0.79.9` after reviewing current installed Pi extension, provider, package, and security docs.
- Bump the maintained `undici` override to `7.28.0` and refresh vulnerable transitive audit dependencies so `npm audit --audit-level=low` reports zero vulnerabilities.

### Fixed

- Resolve maintainer shell smoke self-test failures under mise by sealing smoke PATHs with the real `process.execPath` Node executable instead of the `node` shim path.
- Harden the platform bridge visual matrix by asserting the exact JSONL tool-result order required by the documented prompt contract.

## 0.1.45 - 2026-06-18

### Fixed

- Classify Cursor SDK HTTP/2 `NGHTTP2_ENHANCE_YOUR_CALM` and stream-reset `ConnectError`s as retryable network errors so active-turn process errors do not hard-crash pi (#127).

## 0.1.44 - 2026-06-16

### Changed

- Upgrade the pinned Cursor SDK runtime dependency to `@cursor/sdk@1.0.19`, add the SDK's still-required Node ConnectRPC transport as a direct runtime dependency, and remove the stale `sqlite3` override now that the old SDK `sqlite3 -> node-gyp@8` deprecated install-warning chain is gone (#115).

## 0.1.43 - 2026-06-15

### Changed

- Update the local pi validation baseline to `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, and `@earendil-works/pi-tui` `0.79.4` after validating the extension under pi 0.79.4.

## 0.1.42 - 2026-06-10

### Added

- Surface Cursor SDK `task` activity as `Cursor subagent` replay/lifecycle cards by default, including description, subagent kind, model, short safe agent ID metadata, task-only expand hints, and returned `conversationSteps` summaries when the SDK provides them.
- Add `PI_CURSOR_TASK_PRESENTATION=task` as an escape hatch for the older explicit `Cursor task` wording.

### Fixed

- Suppress unsafe nested subagent path displays, including out-of-workspace absolute paths, traversal, home aliases, URI-shaped paths, and Windows drive forms, while preserving in-workspace relative summaries.

## 0.1.41 - 2026-06-09

### Changed

- Upgrade the pinned Cursor SDK runtime dependency to `@cursor/sdk@1.0.18` after auditing the 1.0.17 → 1.0.18 SDK type/docs delta; preserve existing local-agent defaults while carrying the SDK `requestId` correlation field through debug metadata and generic run failure diagnostics.
- Update the local pi validation baseline to `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, and `@earendil-works/pi-tui` `0.79.1`, including platform-smoke artifact retention and visual smoke manifest evidence for Pi 0.79.1 release checks.

### Fixed

- Keep plan-mode Cursor tool guidance canonical so bootstrap prompts do not duplicate the same instructions while incremental prompts still carry the plan-mode reminder.
- Preserve turn-local Cursor usage estimates for incremental/live sends instead of replacing them with replayable-context totals.
- Honor pi's disabled tool registry state when syncing Cursor bridge/question/skill/replay tools so `--no-tools` removes pi bridge exposure while leaving Cursor SDK host tools under Cursor's own control.
- Keep bridge MCP result flushing behind the bridge run abstraction rather than leaking protocol scheduling into provider pre-send drain.

## 0.1.40 - 2026-06-08

### Changed

- Update the local pi validation baseline to `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, and `@earendil-works/pi-tui` `0.79.0` after reviewing current Pi extension, package, SDK/RPC, model/provider, and project-trust docs. Runtime Cursor setting-source defaults remain risk-on and unchanged: unset `PI_CURSOR_SETTING_SOURCES` still loads `all` Cursor setting sources.
- Make maintainer smoke/debug scripts pass Pi 0.79 `--approve` explicitly when they must load project-local package settings, extensions, or instructions in noninteractive release automation.

### Fixed

- Prune old local platform-smoke artifact run directories before new matrix runs so `.artifacts/platform-smoke` does not grow without bound while preserving recent and manual evidence directories.

## 0.1.39 - 2026-06-08

### Fixed

- Surface Cursor shell command starts with scrubbed command previews, including path-bearing commands, and stream bounded `shell-output-delta` stdout/stderr progress before completion so users do not stare at only pi's generic `Working...` state.
- Mark generic Cursor SDK run failures and Cursor SDK network failures with pi-native retry classifier phrases so pi's existing auto-retry/backoff flow can recover transient failures automatically instead of requiring a manual follow-up message.

## 0.1.38 - 2026-06-08

### Added

- Add shared Cursor replay result readers so transcript formatting, native replay cards, and activity builders consume the same MCP-like content/diff/file-preview extraction logic.
- Add a canonical Cursor model lifecycle sync helper for session start, before-agent-start, model selection, and turn start registration paths.
- Add lazy Cursor provider registration so extension startup can register models and commands without importing the Cursor SDK runtime until the provider is invoked.
- Add shared Cursor native tool-name and pi-tool-bridge environment helpers for provider/runtime registration code.

### Changed

- Centralize Cursor tool presentation ownership in the typed presentation registry, including labels, aliases, lifecycle titles, replay metadata, side-effect policies, and web-tool classification.
- Consolidate Cursor session cwd, session file/id, generation, and scope-key handling in `cursor-session-scope`; remove the older cwd/message-offset helper split.
- Simplify Cursor session-agent lifecycle invalidation on model select, compaction preparation, tree navigation, shutdown, and scope changes.
- Refine Cursor tool lifecycle/replay display routing so completed replay cards, inactive traces, native replay activation, and duplicate step/delta completions share one display path.
- Keep Cursor agents-context dedup and fallback-catalog warning registration model-scoped through the shared lifecycle helper.
- Keep edit/write replay previews on the shared structured diff/file preview renderers while retaining SDK expanded-text fallback behavior.
- Update maintainer docs and repo map entries for the new ownership boundaries.

### Fixed

- Clear started Cursor tool calls when a completed delta reports the same tool under a different SDK call id, preventing stale native replay edit starts from surfacing as `Cursor edit did not complete` after successful final text.
- Keep Cursor agents-context dedup registration in a tracked module so clean package builds resolve `src/index.ts` imports.
- Accept Windows-rendered absolute `README.md` paths in platform-smoke grep-card detection without weakening prompt false-positive checks.
- Preserve Cursor skill activation and question-tool registration through lazy provider/runtime import boundaries.
- Preserve fast local discovery incomplete-tool suppression while still surfacing aborts, SDK failures, and no-text incomplete runs.

## 0.1.37 - 2026-06-06

### Changed

- Cut Cursor native replay over to one canonical replay surface: neutral `cursor` activity cards plus native-compatible `read`, `bash`, `grep`, `find`, `ls`, `edit`, and `write` cards. Legacy `cursor_*` replay wrapper names, alias exports, old `cursorToolName` replay-detail parsing, and replay-only prompt metadata are removed instead of preserved behind compatibility shims (#123).
- Keep edit/write replay previews on the shared structured diff/file preview renderers, while retaining unstructured `expandedText` unified-diff extraction only as a fallback for current SDK payloads that do not include structured diff fields.

### Fixed

- Stop registering duplicate replay-only prompt snippets/guidelines for every Cursor SDK activity wrapper, eliminating the inflated prompt metadata reported by issue #123 while preserving current TUI replay card titles, summaries, typed details, and `sourceToolName` display metadata.

## 0.1.36 - 2026-06-05

### Fixed

- Classify Cursor backend `ConnectError: [unavailable] Error` failures with code 14 and `aiserver.v1.ErrorDetails` as recoverable network/service errors, preventing duplicate process-level uncaught exceptions from crashing pi while still surfacing scrubbed retry guidance.

## 0.1.35 - 2026-06-05

### Changed

- Share the Cursor SDK startup-output filter through one published `shared/` helper while preserving the existing provider and maintainer-script import paths.
- Add prompt snippets for the Cursor bridge question and skill activation tools so their pi-native prompt metadata matches their existing schemas and guidelines.

### Fixed

- Scope fileless/in-memory Cursor session agents by pi session ID instead of the process-wide anonymous fallback, so terminal shutdown of one ephemeral session does not poison later no-session replacements.

## 0.1.34 - 2026-06-04

### Changed

- Update the local pi validation baseline to `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, and `@earendil-works/pi-tui` `0.78.1` after reviewing the Pi 0.78.1 changelog and extension/provider docs. Pi core peer dependency ranges now follow current pi package guidance with `"*"` ranges, and docs call pi 0.78.1 the recommended validated baseline rather than a hard pin.
- Gate Cursor native replay tool registration on Pi 0.78.1's precise `ctx.mode === "tui"` instead of treating all dialog-capable UI modes as safe for terminal replay rendering; RPC/JSON/print modes keep bridge/question tools without TUI-only replay wrappers.

### Fixed

- Align `cursor_ask_question` and `cursor_activate_skill` failure paths with Pi's current custom-tool contract by throwing on invalid input, unavailable UI, missing skills, and skill load failures instead of returning successful tool results with ignored `isError` fields.

## 0.1.33 - 2026-06-04

### Fixed

- Prevent connect-node-only Cursor SDK network resets such as `ConnectError: [aborted] read ECONNRESET` from escaping as process-level uncaught exceptions during active Cursor turns, while keeping provenance-free generic ConnectRPC errors unsuppressed (#121).
- Suppress expected Cursor SDK abort `ConnectError` / `AbortError` shapes during abandoned live-run cancellation so idle-resume and interrupt cleanup paths keep pi alive for later prompts (#120).

## 0.1.32 - 2026-06-02

### Added

- Add a production typing-safety regression test that blocks broad TypeScript escape hatches such as `as unknown as`, `as any`, `as never`, explicit `any`, and production `@ts-ignore` / `@ts-expect-error` usage.

### Changed

- Replace repeated native replay render-test `as never` casts with typed test render fixture helpers.
- Use the maintained Homebrew Crabbox binary on `PATH` for platform smoke with a `0.24.0` minimum version, keeping `PLATFORM_SMOKE_CRABBOX` as an explicit override only.

### Fixed

- Harden local Cursor cache/config JSON parsing so model-list, context-window, and fast-default files are validated from `unknown` before trusted values are used.

## 0.1.31 - 2026-06-01

### Added

- Add Cursor `:fast` and `:slow` virtual model aliases for models with a Cursor SDK `fast` parameter so subagents and workflow-spawned agents can choose fast/slow independently of saved `/cursor-fast` defaults (#112).

## 0.1.30 - 2026-06-01

### Added

- Preserve pi Agent Skills for Cursor runs by rewriting pi's skill catalog into Cursor-safe activation instructions and exposing `cursor_activate_skill` through the pi MCP bridge as `pi__cursor_activate_skill` when visible pi skills are available (#113).

### Changed

- Document that deprecated install warnings currently come from the closed-source Cursor SDK's `sqlite3@5.1.x` transitive dependency chain, and document root-project override limits/workarounds instead of relying on unsupported transitive package overrides (#115).

## 0.1.29 - 2026-06-01

### Added

- Add the maintainer-local `smoke:platform:*` release gate for macOS, Ubuntu, and Windows native through Crabbox, including packed-install proof, PTY/ConPTY ANSI capture, host-side xterm/PNG visual evidence, JSONL tool/final-marker checks, bridge diagnostics, usage/cache assertions, abort cleanup, artifact manifests, and redaction scans.

### Changed

- Upgrade the pinned Cursor SDK runtime dependency to `@cursor/sdk@1.0.17` for package version `0.1.29`.
- Clarify Composer multi-part final text semantics: final-answer consumers use the last non-empty assistant `text` part, and platform smoke markers must appear in that final text part (#111).
- Prefer the selected Cursor SDK model alias, such as `composer-2-5`, for Cursor fast-state keys while retaining legacy fallback reads for older `composer-2.5` / base-model keys.
- Speed up the platform smoke release gate without dropping coverage by running targets concurrently, reusing one live packed-install prep per target session, and replacing fixed sleeps with readiness polling where safe.

### Fixed

- Suppress unhelpful generic `Cursor shell: shell` lifecycle noise for shell commands whose details are unsafe to display, while keeping completed shell cards/traces visible.
- Dedupe duplicate active Cursor SDK tool lifecycle starts by stable tool-call fingerprints, preserving completed tool results.
- Harden Windows bridge abort cleanup with marker-scoped bash process cancellation and required abort diagnostics.

## 0.1.28 - 2026-05-29

### Changed

- Update the local pi validation baseline to `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, and `@earendil-works/pi-tui` `0.78.0` after reviewing the 0.78.0 changelog; peer dependency ranges remain minimum-only at `>=0.76.0` (#108).

### Fixed

- Prevent Cursor SDK ConnectRPC network resets such as `ConnectError: [aborted] read ECONNRESET` from escaping as process-level uncaught exceptions during active Cursor turns; pi now surfaces the existing scrubbed retry guidance and remains available for the next turn (#107).

## 0.1.27 - 2026-05-29

### Changed

- Upgrade the pinned Cursor SDK runtime dependency to `@cursor/sdk@1.0.16` and keep the local validation baseline on pi `0.77.0`.
- Align Cursor context-window checkpoint reads with the SDK 1.0.16 local platform options by scoping direct `createAgentPlatform()` calls to the pi session cwd, matching the workspace used for `Agent.create()`.
- Review SDK 1.0.16 public-surface changes: new custom `LocalAgentStore` exports (`JsonlLocalAgentStore`, `SqliteLocalAgentStore`, store filters/paginators), per-call `store` options on local agent/list/message APIs, `Cursor.configure()` / `configureCursorSdk()` local defaults, HTTP/1 agent override support, public `CursorAgentPlatformOptions` local-store fields, and the removal of `AgentOptions.platform`. The extension continues to use the SDK default SQLite store and does not install a custom global SDK configuration because pi session cwd remains the source of truth for local persistence.

## 0.1.26 - 2026-05-29

### Added

- Cache the discovered Cursor model catalog on disk at `~/.pi/agent/cursor-sdk-model-list.json` (`0600`, keyed by an API-key fingerprint) so warm pi startups skip the live `Cursor.models.list` network round-trip that added several seconds to boot (#78). Tune with `PI_CURSOR_SDK_MODEL_CACHE_TTL_MS` (default 24h) or disable with `PI_CURSOR_SDK_DISABLE_MODEL_CACHE=1`.

### Changed

- Clarify setup docs and runtime auth messages: `pi-cursor-sdk` requires a Cursor SDK API key and does not reuse Cursor Agent CLI/Desktop login or subscription auth.
- `/cursor-refresh-models` now forces a live catalog refresh, bypassing the on-disk cache and rewriting it. A previously cached catalog is preferred over the bundled fallback when a live refresh fails.
- Lazy-load the Cursor SDK runtime so warm cached startup paths avoid importing `@cursor/sdk` until live model discovery or a Cursor turn needs it (#100).

### Fixed

- Prevent Cursor SDK `ConnectError: [unauthenticated]` failures from crashing pi as process-level uncaught exceptions; surface them as recoverable Cursor auth errors instead.

## 0.1.25 - 2026-05-28

### Fixed

- Keep fallback Cursor models visible before `/login` on pi 0.77 by using a non-secret provider API-key sentinel while still resolving real keys from pi auth, `--api-key`, and `CURSOR_API_KEY`.

## 0.1.24 - 2026-05-28

### Changed

- Refresh the bundled Cursor fallback model catalog from `@cursor/sdk@1.0.15`, including Claude Opus 4.8 context variants and the updated `opus-latest` alias target.

## 0.1.23 - 2026-05-28

### Changed

- Upgrade the pinned Cursor SDK runtime dependency to `@cursor/sdk@1.0.15` and validate development/test packages against pi `0.77.0`.
- Register Cursor provider auth with pi 0.77's `$CURSOR_API_KEY` config-value syntax while keeping legacy `CURSOR_API_KEY` placeholder handling for older stored auth and pi 0.76 compatibility.
- Keep pi peer dependencies minimum-only with no upper bound so users can try newer pi releases before a matching extension update is published; `0.77.0` is the validation baseline, not a maximum supported version.

## 0.1.22 - 2026-05-28

### Fixed

- Fix pi auto-compaction `AgentBusyError` (`already has active run`) by marking pooled session agents busy as soon as a Cursor SDK `run.wait()` starts (live and direct turns), releasing scoped live-run drain state, and resetting the pooled agent on `session_before_compact` before summarization streams (`prepareCursorSessionForCompaction` in `src/cursor-session-compaction-prep.ts`).

## 0.1.21 - 2026-05-28

**Upgrade:** Requires **pi 0.76.0+** and installs exact **`@cursor/sdk@1.0.14`**. Older pi or Cursor SDK combinations are not supported on this release line.

### Added

- Add Cursor SDK **`agent` / `plan` mode** controls: `--cursor-mode agent|plan` for one run, `/cursor-mode agent|plan` (persisted in the session), and `/cursor-mode` to show current mode. Default is `agent`. Plan-mode `createPlan` / `updateTodos` activity stays display-only in pi replay.
- Add a bootstrap **callable tool surfaces** block on the first Cursor send (default on). It summarizes Cursor host tools, exposed `pi__*` bridge tools for the run, and that configured Cursor MCP servers are discovered at runtime. Disable with `PI_CURSOR_TOOL_MANIFEST=0`. See [cursor-tool-surfaces.md](https://github.com/fitchmultz/pi-cursor-sdk/blob/main/docs/cursor-tool-surfaces.md).
- Add maintainer `/cursor-tools` to print the effective callable-surface manifest for the current session.

### Changed

- Cut over to exact `@cursor/sdk@1.0.14` and drop compatibility paths for older Cursor SDK releases.
- Raise the documented pi floor to **0.76.0+** (`peerDependencies` are minimum-only `>=0.76.0` with no upper bound).
- Seed Cursor SDK mode through `Agent.create({ mode })` and pass the effective mode on every `agent.send(..., { mode })` so CLI and slash-command mode stay authoritative for pooled session agents.
- Shorten bootstrap tool-boundary prompt text; move the full pi bridge contract out of per-tool MCP descriptions (one-line pointer to the bootstrap block); add a shell `cd` hint to the tool tail guard.
- Refactor the Cursor provider turn pipeline (prepare / send / finalize / emit / coordinator) and centralize tool presentation, replay details, and run outcomes. Behavior is intended to be the same or stricter; see **Fixed** for user-visible corrections.

### Fixed

- Fix edit/write **activity replay diff previews** so path-only fallbacks still show diff content instead of title-only cards.
- Fix **replay diff card colors** in the TUI.
- Fix **`generateImage` error replay titles** when the SDK reports a failed image call.
- Fix **abort races** during turn finalize and send cleanup so user aborts and overlapping runs tear down more reliably.
- Fix maintainer **`smoke:isolated` / `smoke:live` print-mode** captures hanging on pi 0.76 when stdout is redirected but stdin stays open (close stdin for `-p` / `--print` runs).

### Maintainer

- Add `npm run smoke:visual` for offscreen TUI visual smoke (ANSI/text/HTML/PNG/JSONL).
- Add [Cursor dogfood checklist](https://github.com/fitchmultz/pi-cursor-sdk/blob/main/docs/cursor-dogfood-checklist.md) and tighten live/visual smoke env isolation for pi 0.76 `--session-id`, plan mode, and native-replay card proof.
- Add package metadata regression tests for the SDK/pi cutover baselines.

## 0.1.20 - 2026-05-26

### Added

- Shorten known Cursor SDK MCP initialize/listTools timeouts to 10 seconds by default so unavailable configured MCP servers fail fast on first send instead of blocking for the SDK's 60-second protocol default; unknown MCP protocol timeout stacks keep the SDK default. Override with `PI_CURSOR_MCP_CONNECT_TIMEOUT_MS` or `PI_CURSOR_MCP_CONNECT_TIMEOUT_SECONDS`.
- Add maintainer cold-start timing probe `scripts/probe-mcp-coldstart.mjs` and `npm run debug:mcp-coldstart`.

### Changed

- Document first-send MCP cold-start behavior and initialize/listTools timeout defaults in README troubleshooting.
- Centralize Cursor started-tool visibility classification across incomplete-tool cards, lifecycle progress, fast local discovery suppression, and completed replay titles.
- Rework the cold-start probe to run each scenario in a fresh child process before the first Cursor SDK import.

### Fixed

- Make pooled Cursor session agents idle before send planning/reuse by awaiting fire-and-forget live-run `run.wait()` cleanup in `acquireSessionCursorAgent()`, scoped to the pooled agent instance id, so pi auto-compaction summarization does not hit Cursor SDK `AgentBusyError` (`already has active run`) or plan against stale send state while manual `/compact` after idle still works.
- Fix stale busy pooled-agent waits so reset, terminal disposal, and pool-key replacement wake blocked acquires even when an old SDK `run.wait()` never settles.
- Remove test-only live-run coordinator detachment hooks and keep race invariants inside the session-agent lease/pool contract.
- Keep non-60-second timer scheduling on the cheap path by only capturing timeout stack traces for Cursor SDK's 60-second MCP protocol default.

## 0.1.19 - 2026-05-25

### Added

- Add maintainer Cursor SDK event capture probes, `npm run debug:sdk-events` and `npm run debug:provider-events`, with structured artifacts for SDK callbacks, stream events, provider decisions, bridge diagnostics, drain timelines, final partials, wait results, conversations, and optional pi session snapshots.
- Add display-only replay for Cursor SDK `semSearch` and `recordScreen` activity, including distinct labels for semantic codebase search versus web search.
- Add recognizable Cursor web search/fetch activity cards for SDK MCP/host completions and local Cursor transcript `webSearchToolCall` / `webFetchToolCall` records.
- Surface incomplete started Cursor SDK tool calls as bounded neutral `Cursor … did not complete` cards or traces, including safe reasons for missing completion, abort, SDK failure, and run-drain cleanup while preserving #52 maintainer debug artifacts and excluding bridge-owned `pi__*` calls.
- Add low-noise pending lifecycle visibility for long-running Cursor tools, delayed so fast start/complete pairs coalesce into completed replay cards instead of duplicate permanent start cards.
- Render unknown future Cursor SDK tools as neutral bounded Cursor activity cards, while keeping explicit known-tool replay/transcript formatting authoritative.

### Changed

- Add a Cursor tool-tail guard and periodic session-agent rebootstrap so pooled local Cursor sessions recover from stale tool-tail or long incremental-send chains without losing the pi-facing session contract.
- Refactor Cursor session send planning into `src/cursor-session-send-policy.ts` and document the new session-agent/send-policy ownership in `AGENTS.md`.
- Improve collapsed summaries and bounded transcript text for neutral Cursor activity replay cards, including MCP, task, image, plan/todo, semantic search, record screen, web search/fetch, and future/unknown tools.
- Document the SDK ToolType replay matrix, alias normalization, replay boundaries, and known SDK reporting limits for web search/fetch, future tools, and abort exceptions.
- Route incomplete started-tool visibility through the same native replay disposition used by completed replay, so inactive, conflicting, non-native, and bridge-only contexts fall back to safe traces instead of invalid `cursor` tool-use turns.
- Harden Cursor lifecycle and incomplete-tool labels to scrub commands, URLs, absolute paths, key/flag path values, and secrets before showing user-visible activity.
- Remove the 4096-message local Cursor transcript counting cap so web-tool transcript fallback can work in very long reused local Cursor sessions.

### Fixed

- Fix replay JSONL scan false positives from successful read results and document JSONL replay scan semantics for maintainer smoke triage.
- Suppress duplicate pi `AGENTS.md` injection on Cursor models only when effective Cursor `settingSources` load overlapping `user` / `project` rule layers. Uses exact `contextFiles` block removal exclusively via the `before_agent_start` hook, honors `-nc` and `PI_CURSOR_SETTING_SOURCES=none`, restores full pi context when switching to non-Cursor models, and supports `PI_CURSOR_PRESERVE_PI_AGENTS_MD=1` opt-out.
- Fix collapsed read replay labels when Cursor reports only a local file preview.
- Surface scrubbed Cursor SDK failure and abort reasons in pi instead of generic provider errors, and bound `ConnectError` / `ETIMEDOUT` failures at Cursor SDK async boundaries.
- Harden replay fallbacks and debug discarded SDK tool calls without leaking raw call IDs or secret-bearing payloads.
- Document #40 tool-call-as-plain-text triage and the repro template for distinguishing model narration from real pi replay failures.
- Label Cursor web search and web fetch activity clearly in TUI/replay output without mislabeling SDK `semSearch`.
- Surface direct local Cursor transcript `WebSearch` calls that the SDK stream omits.
- Prevent Esc/user aborts during active local Cursor SDK runs from crashing pi with uncaught `ConnectError: [canceled] This operation was aborted` errors.
- Prevent deferred lifecycle timers from leaking `Cursor …` progress into terminal error/final partials after `run.wait()` resolves or rejects.
- Preserve abort-time incomplete-tool visibility for live runs, including when earlier replay or bridge events are still queued, without replaying or synthesizing earlier tool work.
- Treat missing pi session snapshots in Cursor SDK debug artifacts as optional skipped debug data instead of false `pi_session_snapshot` errors, and let `debug-provider-events` backfill the snapshot after pi exits when the session file appears later.

## 0.1.18 - 2026-05-23

### Added

- Add `scripts/isolated-cursor-smoke.sh` and `npm run smoke:isolated` for packed `/tmp` install smoke with seeded `auth.json`, plan-strip shim, and JSONL replay-error scans.
- Add `scripts/fixtures/plan-strip-shim/` to simulate plan-mode execute stripping active tools to `read`, `bash`, `edit`, and `write`.
- Extend `scripts/validate-smoke-jsonl.mjs` with `--replay-errors` and `--replay-errors-only` to fail on persisted `Tool grep/cursor/find/ls not found` entries.
- Add [Cursor testing lessons](https://github.com/fitchmultz/pi-cursor-sdk/blob/main/docs/cursor-testing-lessons.md) documenting auth.json seeding, isolated harness layout, JSONL replay scans, and the plan-mode replay regression chain.
- Add regression coverage in `test/cursor-native-replay-stress.test.ts`, `test/cursor-native-replay-trace.test.ts`, `test/cursor-native-replay-routing.test.ts`, and expanded live-run / extension lifecycle tests.

### Changed

- Centralize native replay routing in `src/cursor-native-replay-routing.ts` (`resolveNativeReplayDisposition`, shared context-tool partitioning) for turn coordinator and live-run drain.
- Unify 240-character display truncation in `src/cursor-display-text.ts` and share `getActiveContextToolNames()` via `src/cursor-context-tools.ts`.
- Unify inactive native replay trace formatting through `src/cursor-native-replay-trace.ts` (`title: summary`) for both live-run drain and turn-coordinator paths.
- On non-Cursor model switch, strip all registered native replay wrappers except core pi tools (`read`, `bash`, `edit`, `write`), not only `cursor`.
- Document `auth.json` as the primary live-smoke auth source in the live smoke checklist, README maintainer gate, and UX spec.

### Fixed

- Fix `Tool grep not found` and related native replay failures after plan-mode execute resets active tools by re-syncing registered Cursor replay wrappers on `before_agent_start` and `turn_start`.
- Skip native replay `toolUse` when a replay tool is inactive in `context.tools`; emit scrubbed thinking trace instead of a broken pi tool call.
- Partition live-run drain replay emission so inactive queued native tools fall back to trace output instead of invalid `toolUse` turns.

## 0.1.17 - 2026-05-23

### Added

- Surface in-progress Cursor SDK `task` activity in the TUI from SDK-provided `args.description`, with one deduped line such as `Cursor task: Explore AI/automation projects` and no generic heartbeat or per-tool start spam.

### Changed

- Bump pi dev dependency baseline to `0.75.5` for read-tool collapsed-card rendering, package update fixes, and other upstream pi changes. Cursor edit replay remains display-only via `diffString`; pi's new SDK `details.patch` field is not required because Cursor agents do not execute pi's edit tool.
- Rework live-run internals into dedicated coordination/drain/turn/partial-content modules (`cursor-live-run-coordinator.ts`, `cursor-provider-live-run-drain.ts`, `cursor-provider-turn-coordinator.ts`, `cursor-partial-content-emitter.ts`) while preserving the provider's external contract.
- Complete phase-2 remediation for #23/#24/#25 by splitting bridge ownership across snapshot/server/run/abort/diagnostics/MCP/types modules, splitting native replay ownership across state/registration/replay/tools modules, and unifying tool completion routing through `resolveToolCompletion`.
- Replace monolithic provider test coverage with focused stream/bridge/replay/live-run suites plus shared harness helpers.
- Promote smoke automation into packaged entrypoints (`npm run smoke:live`, `npm run smoke:steering`, `npm run smoke:jsonl`) and make helper retry/polling behavior explicit (TUI answer/footer polling plus deterministic tmux cleanup).
- Document the hard maintainer rule that Cursor SDK behavior must be verified against the installed `@cursor/sdk` package and/or official TypeScript SDK docs before implementation or release claims.
- Bump package metadata to `0.1.17` so the dry-run tarball no longer collides with the existing `v0.1.16` tag.

### Fixed

- Resolve startup noise issue #17 by extending Cursor SDK bootstrap filtering to late hook compatibility warnings and ripgrep/ignore-mapping output while preserving non-startup logs.
- Fix steering/follow-up delivery for active pooled Cursor runs by resuming/waiting on the in-flight run and sending incremental follow-up text after pending tool/result flow completes instead of issuing a second concurrent `Agent.send()`; additional stale tool batches from the old run are cancelled so the new user input is not lost.
- Resolve issue #19 with a canonical edit-diff fallback resolver (`diffString → diff → unifiedDiff → patch`) shared by replay and transcript formatting paths.
- Resolve issue #20 by updating the token-tracking investigation note to mark the `0.75.3` observation as point-in-time and call out the current `0.75.5` development baseline.
- Resolve issue #21 by decomposing prior 1k+ provider/transcript/bridge/test monoliths into ownership-scoped modules.
- Harden bridge diagnostics and secret scrubbing so debug JSONL stays run-safe and allowlisted without endpoint path material, raw args/results, or credential payloads.
- Make Cursor SDK output filtering safe for overlapping provider streams by restoring the global stdout/stderr/console patch only after the last active install.
- Reject bridge MCP calls cleanly when tool-dispatch handlers throw, and avoid suppressing unrelated MCP replay solely because an external payload reuses a known bridge request ID.
- Bound native replay diff/write previews by both lines and characters, summarize non-text MCP content without dumping raw payload JSON, and make expanded-diff truncation copy truthful.
- Change smoke forbidden-material scans to report only matching file names, not secret-bearing matched lines.
- Harden live-smoke direct-output checks so a step logs `PASS` only after both command exit and expected stdout assertion succeed, with the basic prompt retrying once on empty output even when the first command exits zero.

## 0.1.16 - 2026-05-22

### Added

- Reuse Cursor SDK agents within the same pi session when model, API key, cwd, bridge surface, and pi context remain compatible, sending incremental follow-up prompts instead of re-bootstrapping full history on every turn.
- Add context fingerprinting to choose bootstrap vs incremental `Agent.send()` prompts, including branch and compaction summary detection after `/tree` navigation and session compaction.
- Add a manual [Cursor live smoke checklist](https://github.com/fitchmultz/pi-cursor-sdk/blob/main/docs/cursor-live-smoke-checklist.md) for release validation with real `pi -e . --cursor-no-fast --model cursor/composer-2.5` runs, diagnostics safety scans, TUI observation, bridge/replay checks, abort/cancel coverage, and an assume-everything-is-in-scope no-optional/no-deferred release rule.
- Share the Cursor pi bridge contract through provider prompts and bridged MCP tool descriptions via `src/cursor-bridge-contract.ts`.
- Isolate Cursor usage and live-run accounting in `src/cursor-usage-accounting.ts` and `src/cursor-live-run-accounting.ts`.

### Changed

- Clarify the Cursor provider tool contract in README and replay docs: separate Cursor-native surface, pi bridge surface, and display-only replay.
- Document bridge debug diagnostics (`PI_CURSOR_PI_TOOL_BRIDGE_DEBUG=1`) and the scrubbed JSONL allowlist behavior.
- Refresh Cursor fast footer status on `turn_start` and treat models with the `cursor-sdk` API as Cursor models for status updates.

### Fixed

- Harden Cursor pi tool bridge diagnostics so debug JSONL uses run-safe IDs separate from tokenized loopback routes and an allowlisted serializer that omits endpoint path material, raw args/results, and secrets.
- Improve Cursor SDK token accounting for `/session` and compaction by keeping raw Cursor internal usage diagnostic-only, counting split-run tool-call activity/tool-result consumption in approximate pi session usage, using `usage.totalTokens` for the replayable Cursor prompt/context estimate, and sharing the same matched tool-result boundary between provider usage and bridge result resolution.
- Fix duplicated final assistant text when Cursor streams partial post-tool text that prefixes the eventual final answer.
- Preserve the latest user request in budgeted incremental Cursor session-agent prompts.
- Invalidate and recreate session agents on compaction, API key changes, send errors, session shutdown, and `/tree` navigation so reused agents stay aligned with the active branch.
- Treat `/reload` session shutdown as non-terminal for the session-agent pool so the same session can acquire a fresh Cursor SDK agent after reload.
- Bootstrap prompts now include branch summaries after `/tree` navigation.
- Harden Cursor pi tool bridge validation and contract boundaries.

## 0.1.15 - 2026-05-21

### Added

- Add the default-on local pi MCP tool bridge, which exposes bridgeable active pi tools to local Cursor agents while executing calls through pi's normal tool path.
- Add `cursor_ask_question` through the bridge so Cursor can ask users through pi UI as `pi__cursor_ask_question`.
- Add `PI_CURSOR_EXPOSE_BUILTIN_TOOLS=1` for opting in to overlapping built-in pi tools that are hidden from the Cursor bridge by default.
- Add Cursor SDK MCP tool-call timeout overrides via `PI_CURSOR_MCP_TOOL_TIMEOUT_SECONDS` and `PI_CURSOR_MCP_TOOL_TIMEOUT_MS` for long-running local MCP tools, including bridged pi tools.
- Replay Cursor SDK `grep` activity through native pi `grep` cards and `glob` activity through native pi `find` cards, so search activity matches built-in tool UX in interactive TTY sessions.

### Changed

- Load Cursor setting sources with `PI_CURSOR_SETTING_SOURCES=all` by default while filtering direct Cursor SDK startup logs so settings, rules, plugins, and configured Cursor MCP servers are available without corrupting pi's TUI.

### Fixed

- Replay recorded Cursor tool errors, including nonzero shell exits and timeout-backgrounded shell commands, as native pi tool errors instead of successful green cards.
- Format zero-match Cursor grep results as `(no matches)` instead of raw `{ "totalMatches": 0 }` JSON in native replay and transcript output.
- Strip trailing colons from Cursor grep file-list replay output.
- Make native Cursor read replay closer to pi's built-in read cards by displaying session-relative paths and 20-line continuation hints.
- Convert Cursor SDK shell timeouts from milliseconds to seconds in native bash replay cards instead of rendering `30000ms` as `30000s`.
- Use the pi session cwd for Cursor `Agent.create`, not only native tool replay display. Completes the 0.1.10 cwd work that previously updated replay registration but left the Cursor agent runtime on `process.cwd()`.
- Replay path-only Cursor `write` activity through neutral recorded Cursor activity instead of invalid native pi `write` calls.
- Preserve literal `cursor_edit`, `cursor_write`, and `cursor_mcp` text in user messages, assistant text, tool args, and tool results while still relabeling structured replay tool names.
- Avoid hiding unrelated MCP activity whose result payload merely contains a bridge tool name, while still suppressing real bridge-owned Cursor MCP replay by invocation identity and call ID.
- Clean up pending native replay waits when abort signals are already aborted or abort before listener registration.
- Suppress direct Cursor SDK settings/skills startup noise, including late `managed_skills.removed` lines, without swallowing unrelated non-startup stdout/stderr output.

## 0.1.14 - 2026-05-18

### Changed

- Refreshed the Cursor fallback model snapshot and bundled default/non-Max context-window cache from the current `@cursor/sdk` 1.0.13 catalog, including Composer 2.5 (`composer-2.5` and `composer-2-5`) with default fast-mode support.
- Updated README, demo, and maintainer model UX docs to use Composer 2.5 as the primary Composer example.

## 0.1.13 - 2026-05-18

### Fixed

- Restored lightweight GitHub pi install behavior by removing bundled dependency metadata from the published package. The package already uses the latest `@cursor/sdk` `1.0.13`; local and GitHub installs continue to use the repo-level audited lockfile and overrides.

## 0.1.12 - 2026-05-18

### Fixed

- Bundle the audited `@cursor/sdk` dependency tree so `pi install npm:pi-cursor-sdk` preserves patched `sqlite3`, `tar`, and `undici` transitive versions even though npm package-level `overrides` are not applied when the package is installed as a dependency.

## 0.1.11 - 2026-05-18

### Changed

- Updated the local pi package baseline to `@earendil-works/*` `0.75.3`, including the Node.js `>=22.19.0` runtime floor and refreshed npm lockfile.
- Added prompt metadata for the non-mutating Cursor replay tools so pi can describe `cursor_edit` and `cursor_write` more clearly in tool guidance.
- Removed tracked CueLoop runtime state from the repository and ignored local `.cueloop/` artifacts.

## 0.1.10 - 2026-05-15

### Added

- Replay Cursor SDK `edit` and `write` activity through native pi tool-use turns using non-mutating `cursor_edit` and `cursor_write` cards, so Cursor file changes are visible as first-class tool activity without shadowing pi's built-in `edit` and `write` schemas.
- Add a maintainer `npm run refresh:cursor-snapshots` workflow for refreshing the reviewable Cursor fallback model catalog and optional checkpoint-derived context-window snapshot before releases.

### Changed

- Improve Cursor edit/write replay card UX with concise created/updated/deleted/unchanged summaries and expanded colored diffs.
- Clarify image follow-up behavior: only latest user-message image bytes are forwarded; earlier images remain transcript placeholders and should be reattached or described.
- Allow `/cursor-refresh-models` to refresh the live Cursor model catalog after auth changes without restarting pi.
- Label local read fallback previews as transcript-time local previews when Cursor read result content is unavailable.

### Fixed

- Prevent local read fallback previews from escaping the workspace through symlinks and from bypassing sensitive-path checks through sensitive symlink names.
- Budget oversized prompt history before `Agent.send`, including image-token reservations, while preserving system/tool-boundary instructions and the latest user request.
- Preserve assistant text emitted before native Cursor tool replay.
- Use the pi session cwd for native replay tool registration and update fallback execution to the latest session cwd.

## 0.1.9 - 2026-05-14

### Fixed

- Clean up recorded native Cursor tool replay outputs when abandoned replay runs are disposed, avoiding retained file or command output in process memory.
- Restore `/cursor-fast` state when session persistence fails during command handling.
- Preserve distinct same-payload Cursor tool completions while deduplicating duplicate SDK completion surfaces.
- Respect exact `model@context` context-window cache overrides before falling back to parsed base-model context values.
- Emit native replay text block endings with saved content indexes instead of searching by object identity.
- Redact discovery failure details with the same secret patterns used for stream errors.

### Changed

- Update fallback Sonnet 4.6 context variants from `300k` to the current `200k` catalog variant.
- Skip ambiguous Cursor SDK aliases shared by multiple base models or colliding with base model IDs, preventing misleading pi model rows.
- Reduce context-window cache reloads during model catalog registration.
- Document image carry-forward as a product decision rather than silently changing current latest-user-message image forwarding behavior.

## 0.1.8 - 2026-05-14

### Changed

- Update the verified dependency baseline to `@cursor/sdk` 1.0.13 and Vitest 4.1.6.
- Register latest-style Cursor SDK model aliases returned by `Cursor.models.list()` as pi-selectable Cursor model IDs, including context-qualified alias variants where applicable.
- Clarify Max Mode behavior against current Cursor SDK docs: Cursor may enable required Max Mode automatically, but the extension still only advertises catalog-exposed context variants.

## 0.1.7 - 2026-05-10

### Fixed

- Preserve Cursor post-tool thinking and text that arrive before a native replay tool-use turn closes.
- Count prompt input only once when one Cursor SDK run is split across multiple native replay turns.
- Tighten native replay registration tests and documentation around registration opt-out behavior.

## 0.1.6 - 2026-05-10

### Fixed

- Avoid loading failures when another extension already owns `read`, `bash`, or `ls`; Cursor native replay now registers only non-conflicting wrappers and falls back to scrubbed activity transcripts for skipped tools.
- `PI_CURSOR_NATIVE_TOOL_DISPLAY=0` now skips Cursor native replay tool registration instead of only disabling replay at runtime.

## 0.1.5 - 2026-05-09

### Changed

- Added pi-native `/login` API-key integration for the Cursor provider. Startup discovery now checks pi `--api-key`, the stored `cursor` key in `~/.pi/agent/auth.json`, then `CURSOR_API_KEY`.
- Fallback Cursor models remain available when startup discovery cannot authenticate; once auth is saved, fallback model runs can use the stored key, while `/reload` or restart refreshes the full live Cursor model catalog.
- Improved Cursor activity display by preserving Cursor thinking, streaming Cursor text deltas live when native replay is not active, and replaying completed Cursor internal `read`, `bash`, and `ls` activity through pi's native tool rendering path in interactive TTY sessions where possible. Native Cursor tool replay now follows Codex-style ordering as Cursor SDK tool completions arrive: assistant tool-use turn, recorded pi tool results, live post-tool Cursor thinking/text, any later Cursor tool batches, then final assistant answer. Non-interactive runs keep bounded scrubbed transcript output, and raw Cursor call IDs remain omitted.
- Stopped copying Cursor SDK cumulative internal agent/tool/cache token usage into pi usage, preventing false context-overflow and compaction triggers after long Cursor runs.

### Fixed

- Avoid duplicate final answer text after Cursor streams post-tool text before a later native replayed tool batch.

## 0.1.4 - 2026-05-07

### Fixed

- Restores the GitHub install path to the normal source package layout after the npm-only bundled dependency patch.

## 0.1.3 - 2026-05-07

### Fixed

- Bundled the resolved `@cursor/sdk` runtime dependency tree so npm consumers receive the patched `sqlite3` and `undici` dependency graph used by local verification.

## 0.1.2 - 2026-05-07

### Changed

- Migrated the local pi development baseline and peer metadata from deprecated `@mariozechner/*` packages to maintained `@earendil-works/*` `0.74.0`.
- Regenerated the npm lockfile against the current stable dependency graph and cleared moderate audit findings with current transitive overrides.

## 0.1.1 - 2026-05-05

### Fixed

- Use the bundled default context window for newly discovered Cursor models that do not expose a catalog `context` parameter.
- Redact more Cursor SDK error formats, including JSON-style `apiKey`, `token`, `session_id`, and multi-pair cookie values.

### Changed

- Keep local demo-script notes out of the published npm tarball.

## 0.1.0 - 2026-05-04

Initial public release.

### Added

- Cursor provider registration for pi backed by local `@cursor/sdk` agents.
- Cursor model discovery with fallback startup models when discovery is unavailable.
- Context-window model variants such as `cursor/gpt-5.5@1m` and `cursor/gpt-5.5@272k`.
- Pi native thinking-level mapping for Cursor SDK `reasoning`, `effort`, and boolean `thinking` controls when exposed by the SDK.
- Cursor fast-mode controls through `/cursor-fast`, `--cursor-fast`, and `--cursor-no-fast`.
- Image forwarding from the latest user message to Cursor.
- Cursor-side trace output before final text while preserving pi's default footer.
- Local context-window override cache from successful Cursor SDK checkpoint metadata.

### Notes

- All Cursor SDK models are treated as thinking-capable, even when `pi --list-models` shows `thinking=no`; that column only means pi cannot control a thinking parameter for that model.
- Fallback Cursor models are selection-only. Actual Cursor runs require `CURSOR_API_KEY` or pi's `--api-key`.
- Cursor cloud agents, Cursor Max Mode selection, pi tool-schema forwarding, and ambient Cursor setting/rule loading are not supported in this release.
