import { describe, it, expect } from "vitest";
import { filterDiffByPath, cleanSpecContent, formatContextForLLM } from "./context.js";

const TWO_FILE_DIFF = `diff --git a/src/keep.ts b/src/keep.ts
index 111..222 100644
--- a/src/keep.ts
+++ b/src/keep.ts
@@ -1 +1 @@
-a
+b
diff --git a/lib/skip.go b/lib/skip.go
index 333..444 100644
--- a/lib/skip.go
+++ b/lib/skip.go
@@ -1 +1 @@
-x
+y
`;

describe("filterDiffByPath", () => {
  it("keeps only hunks whose path matches a glob", () => {
    const out = filterDiffByPath(TWO_FILE_DIFF, "**/*.ts");
    expect(out).toContain("src/keep.ts");
    expect(out).not.toContain("lib/skip.go");
    expect(out).toContain("diff --git");
  });

  it("returns empty when nothing matches", () => {
    expect(filterDiffByPath(TWO_FILE_DIFF, "nonexistent/**")).toBe("");
  });
});

describe("cleanSpecContent", () => {
  it("strips YAML frontmatter at file start", () => {
    const raw = `---
title: Spec
---
# Hello

Body here.
`;
    expect(cleanSpecContent(raw)).toContain("# Hello");
    expect(cleanSpecContent(raw)).not.toContain("title:");
  });

  it("preserves fenced code blocks while cleaning outside", () => {
    const raw = [
      "Text <!-- hide --> more",
      "",
      "```ts",
      "const x = 1 <!-- kept -->",
      "```",
      "",
      "After ![img](u) end.",
    ].join("\n");
    const cleaned = cleanSpecContent(raw);
    expect(cleaned).toContain("const x = 1 <!-- kept -->");
    expect(cleaned).not.toContain("hide");
  });
});

describe("formatContextForLLM", () => {
  it("returns empty string for no files", () => {
    expect(formatContextForLLM([], "Docs")).toBe("");
  });

  it("includes label and truncated paths", () => {
    const body = Array.from({ length: 600 }, () => "line").join("\n");
    const out = formatContextForLLM([{ path: "f.ts", content: body }], "Context");
    expect(out).toContain("## Context");
    expect(out).toContain("### f.ts");
    expect(out).toContain("truncated");
  });
});
