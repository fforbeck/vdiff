---
name: vdiff-analyze-staged
description: Analyze staged git changes with vdiff (JSON, non-interactive)
---

# Analyze staged changes with vdiff

Run from the repo root:

```bash
VDIFF_SOURCE=cursor-plugin vdiff --staged --format json --no-feedback
```

If stdout is a TTY and you still want to skip feedback without `--no-feedback`:

```bash
CI=1 VDIFF_SOURCE=cursor-plugin vdiff --staged --format json
```

Then summarize `verdict`, top findings, and any follow-up edits for the user.
