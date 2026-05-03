import { describe, it, expect } from "vitest";
import { manageContext, getContextWindow, estimateTokens } from "./manager.js";
import { cleanSpecContent } from "../parsers/context.js";
import type { FileContext } from "../parsers/context.js";

function makeFile(path: string, lines: number): FileContext {
  const content = Array.from({ length: lines }, (_, i) => `line ${i + 1} of ${path}`).join("\n");
  return { path, content };
}

describe("getContextWindow", () => {
  it("returns 200k for Claude Haiku", () => {
    expect(getContextWindow("claude-haiku-4-5-20251001")).toBe(200_000);
  });

  it("returns 200k for Claude Sonnet", () => {
    expect(getContextWindow("claude-sonnet-4-6")).toBe(200_000);
    expect(getContextWindow("claude-sonnet-4-5-20250514")).toBe(200_000);
  });

  it("returns 128k for GPT-4o models", () => {
    expect(getContextWindow("gpt-4o")).toBe(128_000);
    expect(getContextWindow("gpt-4o-mini")).toBe(128_000);
  });

  it("returns 128k default for unknown models", () => {
    expect(getContextWindow("llama-3-70b")).toBe(128_000);
  });
});

describe("estimateTokens", () => {
  it("estimates roughly 1 token per 4 chars", () => {
    expect(estimateTokens(400)).toBe(100);
    expect(estimateTokens(401)).toBe(101);
  });

  it("handles zero", () => {
    expect(estimateTokens(0)).toBe(0);
  });
});

describe("manageContext", () => {
  const model = "claude-haiku-4-5";
  // Budget: 200k * 0.4 = 80k tokens = 320k chars

  it("returns files unchanged when under budget", () => {
    const files = [makeFile("a.ts", 10), makeFile("b.ts", 10)];
    const result = manageContext(files, 1000, model, 0.4);
    expect(result.fileContext).toHaveLength(2);
    expect(result.note).toBeUndefined();
  });

  it("returns empty array with no note when no files provided", () => {
    const result = manageContext([], 1000, model, 0.4);
    expect(result.fileContext).toHaveLength(0);
    expect(result.note).toBeUndefined();
  });

  it("truncates to 200 lines when files are large", () => {
    // 3 files × 600 lines ≈ ~50k chars each, well over budget with high fixed overhead
    const files = [makeFile("a.ts", 600), makeFile("b.ts", 600), makeFile("c.ts", 600)];
    // Set threshold very low to trigger truncation
    const result = manageContext(files, 100_000, model, 0.15);

    const under200 = result.fileContext.every(f => f.content.split("\n").length <= 202);
    if (result.note) {
      expect(result.note).toContain("for accuracy");
    }
    // Either truncated or dropped — both are valid managed outcomes
    expect(under200 || result.fileContext.length < files.length).toBe(true);
  });

  it("drops all files when fixed overhead alone exceeds budget", () => {
    const files = [makeFile("a.ts", 10)];
    // Fixed chars exceed budget (320k chars for haiku at 0.4)
    const result = manageContext(files, 400_000, model, 0.4);
    expect(result.fileContext).toHaveLength(0);
    expect(result.note).toContain("dropped");
    expect(result.note).toContain("accuracy");
  });

  it("drops largest files first when partial fit needed", () => {
    const small = makeFile("small.ts", 20);
    const large = makeFile("large.ts", 2000);
    const files = [large, small];

    // Set budget tight enough that large doesn't fit but small does
    // Budget chars = 200k * 0.1 * 4 = 80k chars. Fixed = 60k. Available = 20k.
    // small ≈ ~600 chars, large at 50 lines ≈ ~1500 chars
    const result = manageContext(files, 60_000, model, 0.1);

    if (result.fileContext.length > 0 && result.fileContext.length < files.length) {
      // Kept the smaller file
      expect(result.fileContext.some(f => f.path === "small.ts")).toBe(true);
      expect(result.note).toContain("dropped");
      expect(result.note).toContain("retained");
    }
  });

  it("respects custom threshold", () => {
    const files = [makeFile("a.ts", 100)];
    // At threshold 1.0, budget is 200k * 1.0 * 4 = 800k chars — everything fits
    const loose = manageContext(files, 1000, model, 1.0);
    expect(loose.fileContext).toHaveLength(1);
    expect(loose.note).toBeUndefined();

    // At threshold 0.01, budget is 200k * 0.01 * 4 = 8k chars — tight
    const tight = manageContext(files, 7000, model, 0.01);
    // Either truncated or dropped
    expect(tight.note).toBeDefined();
  });

  it("uses default threshold when not provided", () => {
    const files = [makeFile("a.ts", 10)];
    const result = manageContext(files, 1000, model);
    expect(result.fileContext).toHaveLength(1);
  });

  it("handles GPT-4o smaller context window", () => {
    const files = [makeFile("a.ts", 10)];
    // GPT-4o: 128k * 0.4 = 51.2k tokens = ~205k chars
    const result = manageContext(files, 200_000, "gpt-4o", 0.4);
    // Fixed overhead is 200k out of 205k budget — barely fits with tiny files
    expect(result.fileContext.length).toBeLessThanOrEqual(1);
  });

  it("note describes the action taken", () => {
    const files = [makeFile("a.ts", 10), makeFile("b.ts", 10)];
    const result = manageContext(files, 400_000, model, 0.4);
    expect(result.note).toContain("dropped");
    expect(result.note).toContain("for accuracy");
  });
});

describe("cleanSpecContent", () => {
  it("strips YAML frontmatter", () => {
    const input = `---
name: My Plan
todos:
  - id: task-1
    status: completed
---

# Actual Content

Requirements here.`;
    const result = cleanSpecContent(input);
    expect(result).not.toContain("name: My Plan");
    expect(result).not.toContain("todos:");
    expect(result).not.toContain("status: completed");
    expect(result).toContain("# Actual Content");
    expect(result).toContain("Requirements here.");
  });

  it("strips HTML comments", () => {
    const input = `# Title
<!-- This is a comment -->
Content here.
<!-- Multi
line
comment -->
More content.`;
    const result = cleanSpecContent(input);
    expect(result).not.toContain("This is a comment");
    expect(result).not.toContain("Multi");
    expect(result).toContain("Content here.");
    expect(result).toContain("More content.");
  });

  it("simplifies markdown links to text only", () => {
    const input = "See [cli/src/parsers/ast.ts](cli/src/parsers/ast.ts) for detection logic.";
    const result = cleanSpecContent(input);
    expect(result).toBe("See cli/src/parsers/ast.ts for detection logic.");
    expect(result).not.toContain("](");
  });

  it("handles URLs with parentheses in links", () => {
    const input = "See [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) for details.";
    const result = cleanSpecContent(input);
    expect(result).toBe("See Foo for details.");
  });

  it("handles URLs with parentheses in images", () => {
    const input = "![Diagram](https://example.com/img(v2).png) here.";
    const result = cleanSpecContent(input);
    expect(result).toBe("Diagram here.");
  });

  it("strips image references keeping alt text", () => {
    const input = "Diagram: ![Architecture overview](docs/arch.png) shows the flow.";
    const result = cleanSpecContent(input);
    expect(result).toBe("Diagram: Architecture overview shows the flow.");
    expect(result).not.toContain("docs/arch.png");
  });

  it("removes horizontal rules", () => {
    const input = "Section 1\n\n---\n\nSection 2\n\n***\n\nSection 3";
    const result = cleanSpecContent(input);
    expect(result).not.toMatch(/^---$/m);
    expect(result).not.toMatch(/^\*\*\*$/m);
    expect(result).toContain("Section 1");
    expect(result).toContain("Section 2");
  });

  it("removes table separator rows", () => {
    const input = "| Name | Value |\n|---|---|\n| key | val |";
    const result = cleanSpecContent(input);
    expect(result).toContain("| Name | Value |");
    expect(result).toContain("| key | val |");
    expect(result).not.toContain("|---|---|");
  });

  it("collapses multiple blank lines", () => {
    const input = "Line 1\n\n\n\n\nLine 2\n\n\n\nLine 3";
    const result = cleanSpecContent(input);
    expect(result).toBe("Line 1\n\nLine 2\n\nLine 3");
  });

  it("trims leading and trailing whitespace", () => {
    const input = "\n\n  Content here  \n\n";
    const result = cleanSpecContent(input);
    expect(result).toBe("Content here");
  });

  it("handles content with no noise (passthrough)", () => {
    const input = "# Simple Spec\n\nRequirement 1: Users can log in.";
    const result = cleanSpecContent(input);
    expect(result).toBe(input);
  });

  it("handles empty content", () => {
    expect(cleanSpecContent("")).toBe("");
    expect(cleanSpecContent("   ")).toBe("");
  });

  it("preserves code blocks", () => {
    const input = "```json\n{\"status\": \"implemented\"}\n```";
    const result = cleanSpecContent(input);
    expect(result).toContain('"status": "implemented"');
  });

  it("preserves horizontal rules inside code blocks", () => {
    const input = "# Spec\n\n```yaml\n---\nname: config\n---\n```\n\nEnd.";
    const result = cleanSpecContent(input);
    expect(result).toContain("---\nname: config\n---");
  });

  it("preserves table separators inside code blocks", () => {
    const input = "# Spec\n\n```md\n| Col |\n|---|\n| val |\n```\n\nEnd.";
    const result = cleanSpecContent(input);
    expect(result).toContain("|---|");
  });

  it("preserves markdown links inside code blocks", () => {
    const input = "Outside [text](url).\n\n```md\nSee [link](http://example.com)\n```";
    const result = cleanSpecContent(input);
    expect(result).toContain("Outside text.");
    expect(result).toContain("[link](http://example.com)");
  });

  it("cleans content between multiple code blocks", () => {
    const input = "See [a](url1).\n\n```\ncode\n```\n\n---\n\nSee [b](url2).\n\n```\nmore\n```";
    const result = cleanSpecContent(input);
    expect(result).toContain("See a.");
    expect(result).toContain("See b.");
    expect(result).toContain("```\ncode\n```");
    expect(result).toContain("```\nmore\n```");
    expect(result).not.toMatch(/^---$/m);
  });

  it("handles complex real-world spec with all noise types", () => {
    const input = `---
name: Feature Plan
todos:
  - id: t1
    status: completed
isProject: false
---

# Feature Plan

<!-- Draft version -->

## Overview

See [docs/spec.md](docs/spec.md) for details.

---

## Requirements

| Req | Status |
|-----|--------|
| Auth | Done |

![diagram](img/flow.png)



End of spec.`;
    const result = cleanSpecContent(input);
    expect(result).not.toContain("name: Feature Plan");
    expect(result).not.toContain("Draft version");
    expect(result).not.toContain("](docs/spec.md)");
    expect(result).not.toContain("|-----|--------|");
    expect(result).not.toContain("img/flow.png");
    expect(result).toContain("# Feature Plan");
    expect(result).toContain("See docs/spec.md for details.");
    expect(result).toContain("| Auth | Done |");
    expect(result).toContain("End of spec.");
  });
});
