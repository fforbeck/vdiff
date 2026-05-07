---
name: vdiff-dry-run
description: Preview vdiff analysis plan without LLM calls (JSON)
---

# vdiff dry-run

Shows diff stats, model, graph path, cache hit — **no API usage**:

```bash
VDIFF_SOURCE=cursor-plugin vdiff --dry-run --format json
```

Use before expensive runs or in CI to validate that a diff exists and options resolve.
