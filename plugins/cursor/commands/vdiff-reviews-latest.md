---
name: vdiff-reviews-latest
description: Show the latest stored vdiff review as JSON (non-interactive)
---

# Latest stored vdiff review

```bash
VDIFF_SOURCE=cursor-plugin vdiff reviews show 0 --format json --no-feedback
```

If that fails, list indices first:

```bash
vdiff reviews list
```

Do not use bare `vdiff reviews` (interactive picker).
