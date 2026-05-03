import { describe, it, expect } from "vitest";
import {
  assertSafeRef,
  parseDiffStats,
  parseDiffHunks,
  formatDiffForLLM,
} from "./diff.js";

const SAMPLE_DIFF = `diff --git a/src/foo.ts b/src/foo.ts
index abc..def 100644
--- a/src/foo.ts
+++ b/src/foo.ts
@@ -1,4 +1,5 @@
 unchanged
-removed line
+added line
 context
`;

describe("assertSafeRef", () => {
  it("accepts common git ref characters", () => {
    expect(() => assertSafeRef("main")).not.toThrow();
    expect(() => assertSafeRef("origin/feature-x")).not.toThrow();
    expect(() => assertSafeRef("v1.0.0")).not.toThrow();
    expect(() => assertSafeRef("HEAD~1")).not.toThrow();
    expect(() => assertSafeRef("abc123@{1}")).not.toThrow();
  });

  it("rejects unsafe refs", () => {
    expect(() => assertSafeRef("foo; rm -rf")).toThrow(/Invalid git ref/);
    expect(() => assertSafeRef("$(whoami)")).toThrow(/Invalid git ref/);
  });
});

describe("parseDiffStats", () => {
  it("counts files and +/- lines; ignores headers", () => {
    const stats = parseDiffStats(SAMPLE_DIFF);
    expect(stats.filesChanged).toBe(1);
    expect(stats.files).toEqual(["src/foo.ts"]);
    expect(stats.linesAdded).toBe(1);
    expect(stats.linesRemoved).toBe(1);
  });

  it("handles empty diff", () => {
    expect(parseDiffStats("")).toEqual({
      filesChanged: 0,
      linesAdded: 0,
      linesRemoved: 0,
      files: [],
    });
  });

  it("tracks multiple files from diff --git lines", () => {
    const multi = `diff --git a/a.ts b/a.ts
+++ b/a.ts
+a
diff --git a/b.ts b/b.ts
+++ b/b.ts
+b
`;
    const stats = parseDiffStats(multi);
    expect(stats.files.sort()).toEqual(["a.ts", "b.ts"]);
    expect(stats.linesAdded).toBe(2);
  });
});

describe("parseDiffHunks", () => {
  it("parses hunks with additions and deletions", () => {
    const hunks = parseDiffHunks(SAMPLE_DIFF);
    expect(hunks).toHaveLength(1);
    expect(hunks[0].file).toBe("src/foo.ts");
    expect(hunks[0].startLine).toBe(1);
    expect(hunks[0].additions).toContain("added line");
    expect(hunks[0].deletions).toContain("removed line");
  });

  it("parses @@ line without comma form on new side", () => {
    const diff = `diff --git a/x.ts b/x.ts
@@ -10 +10 @@
-old
+new
`;
    const [h] = parseDiffHunks(diff);
    expect(h.startLine).toBe(10);
    expect(h.endLine).toBe(10);
  });

  it("handles multi-line hunk count on + side", () => {
    const diff = `diff --git a/x.ts b/x.ts
@@ -1,2 +1,4 @@
 a
+b1
+b2
 c
`;
    const [h] = parseDiffHunks(diff);
    expect(h.startLine).toBe(1);
    expect(h.endLine).toBe(4);
  });

  it("returns empty array when no hunks", () => {
    expect(parseDiffHunks("diff --git a/x b/y\n")).toEqual([]);
  });
});

describe("formatDiffForLLM", () => {
  it("includes summary and fenced hunks", () => {
    const out = formatDiffForLLM(SAMPLE_DIFF);
    expect(out).toContain("## Diff Summary");
    expect(out).toContain("Files changed: 1");
    expect(out).toContain("Lines added: 1");
    expect(out).toContain("Lines removed: 1");
    expect(out).toContain("### src/foo.ts");
    expect(out).toContain("```diff");
  });
});
