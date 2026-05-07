# vdiff — Cursor plugin (phase 1)

Bundled **[Cursor plugin](https://cursor.com/docs/plugins)** for **[vdiff](https://vdiff.app)**: rules, skill, commands, and an optional **`stop` hook** that suggests running `vdiff` after an agent completes a turn ([stop hook semantics](https://cursor.com/docs/hooks.md)).

Living in-repo under `cli/plugins/cursor/` so it ships with the CLI source; you can also publish or symlink it as a standalone plugin.

## Contents

| Path | Purpose |
|------|---------|
| `.cursor-plugin/plugin.json` | Plugin manifest |
| `rules/vdiff.mdc` | Always-on agent guidance for CLI usage |
| `skills/vdiff/SKILL.md` | Invoke with `/vdiff` or agent-decides |
| `commands/*.md` | Slash-style command prompts (e.g. analyze staged, dry-run, latest review) |
| `hooks/hooks.json` + `scripts/vdiff-stop-reminder.js` | On agent **stop**, inject one `followup_message` when `status === "completed"` and `loop_count === 0` |

## Requirements

- [`vdiff` CLI](https://www.npmjs.com/package/@4bk/vdiff) installed and on `PATH` (`npm i -g @4bk/vdiff`)
- LLM API key configured (`vdiff init` or `vdiff config set -g llm.apiKey …`)

## Try locally (Cursor)

1. Symlink or copy this folder into your local plugins directory:

   ```bash
   mkdir -p ~/.cursor/plugins/local
   ln -sf /path/to/repo/cli/plugins/cursor ~/.cursor/plugins/local/vdiff
   ```

2. Restart Cursor or **Developer: Reload Window**.

3. **Where it appears:** Plugin rules/skills are **user-level**. In **Settings → Rules, Skills, Subagents**, open the **User** or **All** tab to see the **`vdiff`** skill and plugin rules. The **project** tab lists repo-local items such as **`AGENTS.md`** and `.cursor/rules` — not items from `~/.cursor/plugins/local/` alone.

4. **Optional (monorepo dev):** symlink into this repo so the skill/rule also appear under the project tab:

   ```bash
   mkdir -p .cursor/skills .cursor/rules
   ln -sf ../../cli/plugins/cursor/skills/vdiff .cursor/skills/vdiff
   ln -sf ../../cli/plugins/cursor/rules/vdiff.mdc .cursor/rules/vdiff.mdc
   ```

   Adjust paths if your checkout layout differs.

5. Confirm the plugin loads in **Settings → Rules / Plugins** (wording varies by version).

To turn off the reminder, remove or edit `hooks/hooks.json` (or clear the `stop` entry).

### Stop hook behavior

The `stop` hook only supports returning a **`followup_message`**, which Cursor may submit as the next user message ([docs](https://cursor.com/docs/hooks.md)). This implementation:

- Sends a reminder **only** for `status: "completed"` and **`loop_count: 0`**
- Sets **`loop_limit: 1`** in `hooks.json` to avoid long auto-follow-up chains

If that still feels noisy, delete the `stop` hook block and keep rules/skills/commands.

## Marketplace / team distribution

Follow [cursor.com/marketplace/publish](https://cursor.com/marketplace/publish) and the [plugins reference](https://cursor.com/docs/reference/plugins.md). This directory is a valid plugin root (contains `.cursor-plugin/plugin.json`).

## See also

- `cli/AGENTS.md` — full automation reference
- `vdiff --help` — in-CLI agent/CI hints
