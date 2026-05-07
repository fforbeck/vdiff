# AGENTS.md — using the `vdiff` CLI from automation

These notes are for **coding agents, CI jobs, and scripted terminals** (non-interactive, pipeline-friendly use). Human-oriented usage stays in [README.md](./README.md). Shorter reminders also appear in **`vdiff --help`** and **`vdiff <command> --help`**.

## Core rules

1. **Prefer flags over menus.** Never rely on arrow-key or multi-step prompts for required input.
2. **Machine-readable output:** use `--format json` (or `markdown` when you need prose for comments).
3. **Suppress optional prompts:** pass `--no-feedback` after analysis and/or set **`CI=1`** or **`VDIFF_NON_INTERACTIVE=1`** so the post-run feedback prompt is skipped even in a TTY.
4. **Knowledge graph:** analysis is **much better** when `graphify-out/graph.json` exists. Run `vdiff graph init` when Graphify/Python is available; use `vdiff init --skip-graph` only when Graphify cannot run in that environment yet (then run `vdiff graph init` later).
5. **Preview without LLM cost:** `vdiff --dry-run --format json` prints diff stats, resolved model, cache hit, and graph path—no API calls.

## Analyze (default command)

```bash
# Staged diff, JSON, no feedback (typical CI)
vdiff --staged --format json --no-feedback

# Pipe a diff (stdin mode skips some interactive niceties)
git diff origin/main...HEAD | vdiff --stdin --format json --no-feedback

# Strict exit: fail on "caution" too
vdiff --staged --format json --no-feedback --strict
```

Useful flags: `--all`, `--commit <ref>`, `--base <branch>`, `-p <glob>`, `-s <spec files...>`, `--thinking-level high`, `--no-graph` (only if you intentionally want to skip graph context), `--fresh` (ignore cache), `--verify` (extra LLM pass).

## Reviews (stored results)

- **Do not** invoke bare `vdiff reviews` in automation — it opens an **interactive** TTY menu.
- Use:

```bash
vdiff reviews list
vdiff reviews show 0 --format json
```

Index `0` is the latest stored review; see `reviews list` output for indices.

## Setup and config

```bash
# Scripted first-time setup (builds graph when Graphify is installed)
vdiff init --non-interactive --key "$ANTHROPIC_API_KEY"

# API key only—graph later (e.g. CI image without Python)
vdiff init --non-interactive --key "$ANTHROPIC_API_KEY" --skip-graph
vdiff graph init   # when Graphify is available in the project directory
```

Or configure without `init`:

```bash
vdiff config set -g llm.provider anthropic
vdiff config set -g llm.apiKey "$ANTHROPIC_API_KEY"
vdiff config list -g
```

## Discoverability

- **`vdiff --help`** — global examples and an “Agents / CI” blurb.
- **`vdiff analyze --help`** (or `vdiff --help` with default command) — analyze examples including `--dry-run`.
- **`vdiff reviews --help`**, **`vdiff init --help`** — examples for non-interactive paths.

Install location of this file when installed from npm: **`node_modules/@4bk/vdiff/AGENTS.md`**.

## Cursor IDE plugin (optional)

A bundled **[Cursor plugin](https://cursor.com/docs/plugins)** (rules, **`/vdiff`** skill, commands, optional `stop` hook) lives in this repo at **`plugins/cursor/`**. See **[plugins/cursor/README.md](./plugins/cursor/README.md)** for local install (`~/.cursor/plugins/local/…`) and hook behavior.
