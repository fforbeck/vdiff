import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, writeFileSync, rmSync } from "fs";
import { join } from "path";
import {
  loadReviewPolicy,
  parseRuleFile,
  getGlobalSkips,
  applyScopedSkips,
  applyScopedSectionSkips,
  getScopedRulesText,
  type ReviewPolicy,
} from "./policy.js";
import type { Inference } from "../output/types/findings.js";

const TMP = join(process.cwd(), "__test_rules__");

function writeRule(name: string, content: string): void {
  writeFileSync(join(TMP, name), content);
}

function makeInference(overrides: Partial<Inference> = {}): Inference {
  return {
    severity: "high",
    confidence: "high",
    category: "security",
    file: "src/app.ts",
    lines: [10, 20],
    claim: "test claim",
    evidence: "test evidence",
    confidenceReason: "",
    ...overrides,
  };
}

beforeEach(() => {
  mkdirSync(TMP, { recursive: true });
});

afterEach(() => {
  rmSync(TMP, { recursive: true, force: true });
});

// ── parseRuleFile ────────────────────────────────────────────────────────────

describe("parseRuleFile", () => {
  it("parses plain text as free text (current behavior)", () => {
    const content = `# My Rules\n\n- Always validate input\n- Never use eval()`;
    const warnings: string[] = [];
    const result = parseRuleFile(content, "rules.md", warnings);

    expect(result.globs).toEqual([]);
    expect(result.freeText).toContain("Always validate input");
    expect(result.freeText).toContain("Never use eval()");
    expect(result.severityText).toBeUndefined();
    expect(result.caps).toBeUndefined();
    expect(result.skipDirectives).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("parses YAML frontmatter with paths", () => {
    const content = `---\npaths:\n  - "src/billing/**"\n  - "src/payments/**"\n---\n\n- Do not import from orders`;
    const warnings: string[] = [];
    const result = parseRuleFile(content, "billing.md", warnings);

    expect(result.globs).toEqual(["src/billing/**", "src/payments/**"]);
    expect(result.freeText).toContain("Do not import from orders");
  });

  it("parses inline paths array in frontmatter", () => {
    const content = `---\npaths: ["src/api/**", "src/routes/**"]\n---\n\nAPI rules here`;
    const warnings: string[] = [];
    const result = parseRuleFile(content, "api.md", warnings);

    expect(result.globs).toEqual(["src/api/**", "src/routes/**"]);
  });

  it("parses single inline path in frontmatter", () => {
    const content = `---\npaths: src/billing/**\n---\n\nBilling rules`;
    const warnings: string[] = [];
    const result = parseRuleFile(content, "billing.md", warnings);

    expect(result.globs).toEqual(["src/billing/**"]);
  });

  it("handles malformed frontmatter gracefully (no closing ---)", () => {
    const content = `---\npaths:\n  - "src/**"\nSome random text without closing`;
    const warnings: string[] = [];
    const result = parseRuleFile(content, "bad.md", warnings);

    expect(result.globs).toEqual([]);
    expect(result.freeText).toBeDefined();
  });

  it("parses ## Severity section as calibration text", () => {
    const content = `## Severity\nReserve HIGH for production-breaking issues.\nStyle suggestions are LOW at most.`;
    const warnings: string[] = [];
    const result = parseRuleFile(content, "severity.md", warnings);

    expect(result.severityText).toBe(
      "Reserve HIGH for production-breaking issues.\nStyle suggestions are LOW at most."
    );
    expect(result.freeText).toBeUndefined();
  });

  it("severity heading is case-insensitive and works at any level", () => {
    const content = `### SEVERITY\nBe strict on security.`;
    const warnings: string[] = [];
    const result = parseRuleFile(content, "s.md", warnings);

    expect(result.severityText).toBe("Be strict on security.");
  });

  it("parses ## Caps section", () => {
    const content = `## Caps\nmax high: unlimited\nmax medium: 8\nmax low: 3`;
    const warnings: string[] = [];
    const result = parseRuleFile(content, "caps.md", warnings);

    expect(result.caps).toEqual({ high: null, medium: 8, low: 3 });
  });

  it("caps parsing is case-insensitive", () => {
    const content = `## Caps\nMax HIGH: Unlimited\nMax Medium: 5`;
    const warnings: string[] = [];
    const result = parseRuleFile(content, "caps.md", warnings);

    expect(result.caps).toEqual({ high: null, medium: 5 });
  });

  it("ignores malformed caps lines (no crash, no warning)", () => {
    const content = `## Caps\nmax medium 8\nhigh = 5\nmax low: 3`;
    const warnings: string[] = [];
    const result = parseRuleFile(content, "caps.md", warnings);

    expect(result.caps).toEqual({ low: 3 });
  });

  it("parses ## Skip section with new format", () => {
    const content = `## Skip\nskip category: security\nskip category: test_integrity\nskip section: checklist`;
    const warnings: string[] = [];
    const result = parseRuleFile(content, "skip.md", warnings);

    expect(result.skipDirectives).toEqual([
      { type: "category", value: "security" },
      { type: "category", value: "test_integrity" },
      { type: "section", value: "checklist" },
    ]);
  });

  it("parses legacy skip: format in free text sections", () => {
    const content = `# Rules\nskip: security\nskip: facts\n- Some rule`;
    const warnings: string[] = [];
    const result = parseRuleFile(content, "legacy.md", warnings);

    expect(result.skipDirectives).toHaveLength(2);
    expect(result.skipDirectives[0]).toEqual({ type: "category", value: "security" });
    expect(result.skipDirectives[1]).toEqual({ type: "section", value: "facts" });
    expect(result.freeText).toContain("Some rule");
  });

  it("warns on unknown skip values", () => {
    const content = `## Skip\nskip category: banana`;
    const warnings: string[] = [];
    parseRuleFile(content, "bad-skip.md", warnings);

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("banana");
    expect(warnings[0]).toContain("bad-skip.md");
  });

  it("parses list-style skip lines (with leading dash)", () => {
    const content = `## Skip\n- skip category: security\n- skip section: facts`;
    const warnings: string[] = [];
    const result = parseRuleFile(content, "list-skip.md", warnings);

    expect(result.skipDirectives).toEqual([
      { type: "category", value: "security" },
      { type: "section", value: "facts" },
    ]);
  });

  it("handles mixed sections in one file", () => {
    const content = [
      "## Severity",
      "Be strict on auth changes.",
      "",
      "## Caps",
      "max medium: 5",
      "",
      "## Skip",
      "skip category: test_integrity",
      "",
      "## Rules",
      "- Always validate input",
      "- Check permissions before delete",
    ].join("\n");
    const warnings: string[] = [];
    const result = parseRuleFile(content, "mixed.md", warnings);

    expect(result.severityText).toBe("Be strict on auth changes.");
    expect(result.caps).toEqual({ medium: 5 });
    expect(result.skipDirectives).toHaveLength(1);
    expect(result.freeText).toContain("Always validate input");
    expect(result.freeText).toContain("Check permissions before delete");
  });

  it("unrecognized heading falls through as free text", () => {
    const content = `## Serverity\nThis is a typo heading, should be free text.`;
    const warnings: string[] = [];
    const result = parseRuleFile(content, "typo.md", warnings);

    expect(result.severityText).toBeUndefined();
    expect(result.freeText).toContain("Serverity");
    expect(result.freeText).toContain("This is a typo heading");
  });

  it("empty file returns empty result", () => {
    const warnings: string[] = [];
    const result = parseRuleFile("", "empty.md", warnings);

    expect(result.globs).toEqual([]);
    expect(result.freeText).toBeUndefined();
    expect(result.severityText).toBeUndefined();
    expect(result.caps).toBeUndefined();
    expect(result.skipDirectives).toEqual([]);
  });

  it("frontmatter with extra fields ignores them", () => {
    const content = `---\ntitle: My Rules\nauthor: test\npaths:\n  - "src/**"\nversion: 1\n---\n\nSome rule text`;
    const warnings: string[] = [];
    const result = parseRuleFile(content, "extra.md", warnings);

    expect(result.globs).toEqual(["src/**"]);
    expect(result.freeText).toBe("Some rule text");
  });
});

// ── loadReviewPolicy ─────────────────────────────────────────────────────────

describe("loadReviewPolicy", () => {
  it("returns empty policy for missing directory", () => {
    const policy = loadReviewPolicy("__nonexistent__");

    expect(policy.skipGlobal).toEqual([]);
    expect(policy.skipScoped).toEqual([]);
    expect(policy.rulesScoped).toEqual([]);
    expect(policy.rulesText).toBeUndefined();
    expect(policy.severityText).toBeUndefined();
    expect(policy.caps).toBeUndefined();
    expect(policy.warnings).toEqual([]);
  });

  it("returns empty policy for empty directory", () => {
    const policy = loadReviewPolicy(TMP);
    expect(policy.rulesText).toBeUndefined();
  });

  it("loads plain text files as rules (backward compat)", () => {
    writeRule("rules.md", "- Always validate input\n- Never use eval()");
    const policy = loadReviewPolicy(TMP);

    expect(policy.rulesText).toContain("Always validate input");
    expect(policy.rulesText).toContain("Never use eval()");
  });

  it("loads multiple files sorted alphabetically", () => {
    writeRule("b-rules.md", "Rule B");
    writeRule("a-rules.md", "Rule A");
    const policy = loadReviewPolicy(TMP);

    expect(policy.rulesText).toBe("Rule A\nRule B");
  });

  it("ignores non-md/txt files", () => {
    writeRule("rules.json", '{"test": true}');
    writeRule("rules.md", "Real rule");
    const policy = loadReviewPolicy(TMP);

    expect(policy.rulesText).toBe("Real rule");
  });

  it("merges caps from multiple files", () => {
    writeRule("a-caps.md", "## Caps\nmax medium: 8");
    writeRule("b-caps.md", "## Caps\nmax low: 3");
    const policy = loadReviewPolicy(TMP);

    expect(policy.caps).toEqual({ medium: 8, low: 3 });
  });

  it("later file caps override earlier ones", () => {
    writeRule("a-caps.md", "## Caps\nmax medium: 8");
    writeRule("b-caps.md", "## Caps\nmax medium: 5");
    const policy = loadReviewPolicy(TMP);

    expect(policy.caps).toEqual({ medium: 5 });
  });

  it("separates global and scoped skip directives", () => {
    writeRule("global-skip.md", "skip: security");
    writeRule("scoped-skip.md", "---\npaths:\n  - '**/*.test.*'\n---\n## Skip\nskip category: security");
    const policy = loadReviewPolicy(TMP);

    expect(policy.skipGlobal).toHaveLength(1);
    expect(policy.skipGlobal[0]).toEqual({ type: "category", value: "security" });

    expect(policy.skipScoped).toHaveLength(1);
    expect(policy.skipScoped[0].globs).toEqual(["**/*.test.*"]);
    expect(policy.skipScoped[0].directives).toEqual([
      { type: "category", value: "security" },
    ]);
  });

  it("separates global and scoped rule text", () => {
    writeRule("global.md", "- Always validate input");
    writeRule("scoped.md", "---\npaths:\n  - 'src/billing/**'\n---\n\n- Never use float for money");
    const policy = loadReviewPolicy(TMP);

    expect(policy.rulesText).toBe("- Always validate input");
    expect(policy.rulesScoped).toHaveLength(1);
    expect(policy.rulesScoped[0].globs).toEqual(["src/billing/**"]);
    expect(policy.rulesScoped[0].text).toContain("Never use float for money");
  });

  it("merges severity text from multiple files", () => {
    writeRule("a-sev.md", "## Severity\nBe strict on auth.");
    writeRule("b-sev.md", "## Severity\nStyle nits are LOW.");
    const policy = loadReviewPolicy(TMP);

    expect(policy.severityText).toBe("Be strict on auth.\nStyle nits are LOW.");
  });

  it("collects warnings from all files", () => {
    writeRule("a.md", "skip: banana");
    writeRule("b.md", "skip: orange");
    const policy = loadReviewPolicy(TMP);

    expect(policy.warnings).toHaveLength(2);
  });

  it("handles learned.md format (bullet rules with dates)", () => {
    writeRule(
      "learned.md",
      "# Learned Rules\n\n- Always validate request body [2026-04-19]\n- [src/billing/**] Do not import from orders [2026-04-19]"
    );
    const policy = loadReviewPolicy(TMP);

    expect(policy.rulesText).toContain("Always validate request body");
    expect(policy.rulesText).toContain("Do not import from orders");
  });
});

// ── getGlobalSkips ───────────────────────────────────────────────────────────

describe("getGlobalSkips", () => {
  it("separates categories and sections", () => {
    const policy: ReviewPolicy = {
      skipGlobal: [
        { type: "category", value: "security" },
        { type: "section", value: "facts" },
        { type: "category", value: "test_integrity" },
      ],
      skipScoped: [],
      rulesScoped: [],
      warnings: [],
    };

    const { skipCategories, skipSections } = getGlobalSkips(policy);

    expect(skipCategories).toEqual(new Set(["security", "test_integrity"]));
    expect(skipSections).toEqual(new Set(["facts"]));
  });
});

// ── applyScopedSkips ─────────────────────────────────────────────────────────

describe("applyScopedSkips", () => {
  it("filters inferences matching scoped skip globs and categories", () => {
    const inferences: Inference[] = [
      makeInference({ file: "src/app.test.ts", category: "security" }),
      makeInference({ file: "src/app.ts", category: "security" }),
      makeInference({ file: "src/app.test.ts", category: "logic" }),
    ];

    const scopedSkips = [{
      globs: ["**/*.test.*"],
      directives: [{ type: "category" as const, value: "security" }],
    }];

    const { filtered, suppressed } = applyScopedSkips(inferences, scopedSkips);

    expect(suppressed).toBe(1);
    expect(filtered).toHaveLength(2);
    expect(filtered[0].file).toBe("src/app.ts");
    expect(filtered[1].file).toBe("src/app.test.ts");
    expect(filtered[1].category).toBe("logic");
  });

  it("returns all inferences when no scoped skips", () => {
    const inferences = [makeInference()];
    const { filtered, suppressed } = applyScopedSkips(inferences, []);

    expect(suppressed).toBe(0);
    expect(filtered).toHaveLength(1);
  });

  it("handles multiple scoped skip rules", () => {
    const inferences: Inference[] = [
      makeInference({ file: "src/gen/types.ts", category: "security" }),
      makeInference({ file: "src/app.spec.ts", category: "test_integrity" }),
      makeInference({ file: "src/core.ts", category: "security" }),
    ];

    const scopedSkips = [
      {
        globs: ["src/gen/**"],
        directives: [{ type: "category" as const, value: "security" }],
      },
      {
        globs: ["**/*.spec.*"],
        directives: [{ type: "category" as const, value: "test_integrity" }],
      },
    ];

    const { filtered, suppressed } = applyScopedSkips(inferences, scopedSkips);

    expect(suppressed).toBe(2);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].file).toBe("src/core.ts");
  });

  it("applies section-type directives to skip all inferences from matching files", () => {
    const inferences: Inference[] = [
      makeInference({ file: "src/app.test.ts", category: "security" }),
      makeInference({ file: "src/app.test.ts", category: "logic" }),
      makeInference({ file: "src/core.ts", category: "security" }),
    ];

    const scopedSkips = [{
      globs: ["**/*.test.*"],
      directives: [{ type: "section" as const, value: "inferences" }],
    }];

    const { filtered, suppressed } = applyScopedSkips(inferences, scopedSkips);

    expect(suppressed).toBe(2);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].file).toBe("src/core.ts");
  });

  it("does not crash on malformed glob patterns", () => {
    const inferences = [makeInference({ file: "src/app.ts" })];
    const scopedSkips = [{
      globs: ["[unclosed"],
      directives: [{ type: "category" as const, value: "security" }],
    }];

    const { filtered, suppressed } = applyScopedSkips(inferences, scopedSkips);

    expect(suppressed).toBe(0);
    expect(filtered).toHaveLength(1);
  });
});

// ── applyScopedSectionSkips ──────────────────────────────────────────────────

describe("applyScopedSectionSkips", () => {
  it("filters facts by scoped section skip", () => {
    const facts = [
      { file: "src/app.test.ts", observation: "test fact" },
      { file: "src/core.ts", observation: "core fact" },
    ];

    const scopedSkips = [{
      globs: ["**/*.test.*"],
      directives: [{ type: "section" as const, value: "facts" }],
    }];

    const { filtered, suppressed } = applyScopedSectionSkips(facts, scopedSkips, "facts");

    expect(suppressed).toBe(1);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].file).toBe("src/core.ts");
  });

  it("ignores directives for other sections", () => {
    const facts = [
      { file: "src/app.test.ts", observation: "test fact" },
    ];

    const scopedSkips = [{
      globs: ["**/*.test.*"],
      directives: [{ type: "section" as const, value: "checklist" }],
    }];

    const { filtered, suppressed } = applyScopedSectionSkips(facts, scopedSkips, "facts");

    expect(suppressed).toBe(0);
    expect(filtered).toHaveLength(1);
  });

  it("returns all items when no scoped skips", () => {
    const items = [{ file: "src/app.ts", observation: "fact" }];
    const { filtered, suppressed } = applyScopedSectionSkips(items, [], "facts");

    expect(suppressed).toBe(0);
    expect(filtered).toHaveLength(1);
  });
});

// ── getScopedRulesText ───────────────────────────────────────────────────────

describe("getScopedRulesText", () => {
  it("returns rules text when changed files match globs", () => {
    const scopedRules = [{
      globs: ["src/billing/**"],
      text: "Never use float for money",
    }];

    const result = getScopedRulesText(scopedRules, ["src/billing/calc.ts"]);
    expect(result).toBe("Never use float for money");
  });

  it("returns undefined when no files match", () => {
    const scopedRules = [{
      globs: ["src/billing/**"],
      text: "Never use float for money",
    }];

    const result = getScopedRulesText(scopedRules, ["src/auth/login.ts"]);
    expect(result).toBeUndefined();
  });

  it("merges text from multiple matching rules", () => {
    const scopedRules = [
      { globs: ["src/billing/**"], text: "Rule A" },
      { globs: ["src/**"], text: "Rule B" },
    ];

    const result = getScopedRulesText(scopedRules, ["src/billing/calc.ts"]);
    expect(result).toBe("Rule A\nRule B");
  });

  it("returns undefined for empty inputs", () => {
    expect(getScopedRulesText([], ["src/app.ts"])).toBeUndefined();
    expect(getScopedRulesText([{ globs: ["**"], text: "x" }], [])).toBeUndefined();
  });

  it("does not crash on malformed glob patterns", () => {
    const scopedRules = [
      { globs: ["[unclosed"], text: "Bad rule" },
      { globs: ["src/**"], text: "Good rule" },
    ];

    const result = getScopedRulesText(scopedRules, ["src/app.ts"]);
    expect(result).toBe("Good rule");
  });
});
