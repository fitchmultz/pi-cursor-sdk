# pi-cursor-sdk

Run a Cursor agent from [Pi](https://pi.dev). By default, the agent works in your local checkout, sends model requests to Cursor, and can use your Pi extension tools. Switch to Cursor Cloud to work on a remote branch and open a pull request.

![A local Cursor agent connects to Pi, uses Cursor tools, and calls Pi extension tools through a bridge.](https://raw.githubusercontent.com/fitchmultz/pi-cursor-sdk/main/.github/readme/cursor-in-pi.png)

## Get started

You'll need Pi 1.9 or later, Node.js 26.13.1+ (supported and qualified in CI), and a Cursor SDK API key. Node.js 24.22.3+ on the 24.x line is best-effort only, with no support guarantee, and is not qualified in CI. Use a user key from **Cursor Dashboard → API Keys** or a service account key from Team settings. Team Admin keys and Desktop or CLI sign-ins don't work here.

```sh
pi install npm:pi-cursor-sdk
pi --model cursor/grok-4.6
```

In Pi, run `/login`, choose **Use an API key → Cursor**, and paste the key. Run `/cursor-refresh-models`, then try:

```text
Review the changes in this checkout and tell me which tests I should run before opening a PR.
```

## Working locally

Use `/model` to switch models. When a model supports it, you can choose a context window, thinking level or speed at startup, for example `pi --model cursor/gpt-6.3-astra@1m --thinking medium`.

| Command                                  | What it does                                                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `/cursor-mode plan`                      | Ask Cursor to plan first. Switch back with `/cursor-mode agent`.                                                    |
| `/cursor-fast`                           | Toggle fast mode for a supported model. Select the model without `:fast` or `:slow` to change its saved preference. |
| `/cursor-tools`                          | Check which Pi tools are eligible for sharing with Cursor.                                                          |
| `/cursor-refresh-config`                 | Reload settings from disk.                                                                                          |
| `/cursor-usage`                          | View Cursor billing estimates separately from Pi's context usage.                                                   |
| `/cursor-abort`                          | Stop this session's active or pending local Cursor run. This doesn't undo completed work.                           |
| `/cursor-local-resume-cleanup --dry-run` | Preview old local agents you can remove. Replace `--dry-run` with `--yes` to remove them.                           |

When you reopen a saved Pi session, the extension tries to reconnect to the local agent. If that fails, it starts a new one from the transcript and lets you know. Reattach images when you need Cursor to see them again. See [resume and storage](https://github.com/fitchmultz/pi-cursor-sdk/blob/main/docs/reference.md#resume-and-storage).

**Pi's tool restrictions don't disable Cursor's own tools or MCP servers.** Cursor can still run commands and edit files. To turn off native tools for local work, set `PI_CURSOR_NATIVE_TOOLS=0`. This still allows MCP tools. See [how tool controls work](https://github.com/fitchmultz/pi-cursor-sdk/blob/main/docs/cursor-tool-surfaces.md).

## Working in Cursor Cloud

Run `/cursor-runtime cloud` in a saved Pi session and review the confirmation. Cloud starts with fresh context by default, has no access to the local Pi tool bridge, and can commit, push and open pull requests. Cursor bills Cloud at Max Mode API rates.

Use `/cursor-cloud list` to see remote agents recorded on this session branch. They stay in Cursor until you [archive or delete them](https://github.com/fitchmultz/pi-cursor-sdk/blob/main/docs/reference.md#cloud-reporting-and-durable-lifecycle). Return to local work with `/cursor-runtime local`.

## Compatibility

Apple Silicon macOS and Linux are actively tested. Android (Termux) supports model discovery, Cloud and local agents without native shell sandboxing. Windows support is best-effort and not tested in CI. Please [report problems](https://github.com/fitchmultz/pi-cursor-sdk/issues) or open a PR.

For troubleshooting, set `PI_CURSOR_SDK_EVENT_DEBUG=1` to capture SDK events. Debug artifacts can contain secrets. Remove secrets before you share them.

## More docs

- [Models, configuration and troubleshooting](https://github.com/fitchmultz/pi-cursor-sdk/blob/main/docs/reference.md)
- [How Cursor activity appears in Pi](https://github.com/fitchmultz/pi-cursor-sdk/blob/main/docs/cursor-native-tool-replay.md)
- [Development and release checks](https://github.com/fitchmultz/pi-cursor-sdk/blob/main/docs/development.md) · [Changelog](https://github.com/fitchmultz/pi-cursor-sdk/blob/main/CHANGELOG.md) · [MIT license](https://github.com/fitchmultz/pi-cursor-sdk/blob/main/LICENSE)
- **For AI agents:** see [AGENTS.md](https://github.com/fitchmultz/pi-cursor-sdk/blob/main/AGENTS.md) for the architecture map, invariants, and verification commands.
