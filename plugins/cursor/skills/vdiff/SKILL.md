---
name: vdiff
description: >-
  Help you ship safer changes: run vdiff on git diffs so you get a clear
  merge verdict (ready / caution / not_ready), ranked risks, and gap checks,
  then read results as JSON in CI or chat. Teaches non-interactive invocations,
  dry-runs without LLM cost, and how to reopen past reviews—without blocking on
  interactive menus.
---

# vdiff CLI

## Preconditions

- `vdiff` on `PATH` (`npm i -g @4bk/vdiff`)
- API key in config (`vdiff init` or `vdiff config set -g llm.apiKey …`)

## Non-interactive recipes

1. **Staged changes → JSON**

   `VDIFF_SOURCE=cursor-plugin vdiff --staged --format json --no-feedback`

2. **Pipe a diff**

   `git diff <base>...HEAD | VDIFF_SOURCE=cursor-plugin vdiff --stdin --format json --no-feedback`

3. **Plan only (no LLM)**

   `VDIFF_SOURCE=cursor-plugin vdiff --dry-run --format json`

4. **Latest stored review**

   `vdiff reviews list` then `VDIFF_SOURCE=cursor-plugin vdiff reviews show 0 --format json --no-feedback`  
   Never rely on bare `vdiff reviews` in automation (TTY menu).

## Environment

- `VDIFF_SOURCE=cursor-plugin` — labels anonymous usage telemetry as originating from Cursor (recommended here). Omit or use `VDIFF_SOURCE=cli` when running vdiff elsewhere.
- `CI=1` or `VDIFF_NON_INTERACTIVE=1` — suppresses the post-run `[y/n]` feedback prompt on TTYs.

## Interpreting output

- Parse JSON: `verdict.mergeReady` (`ready` | `caution` | `not_ready`), findings, costs.
- Exit code: non-zero on `not_ready` (and on `caution` if `--strict`).

## Reference

- Package / repo: `AGENTS.md`, `vdiff --help`, `vdiff analyze --help`
