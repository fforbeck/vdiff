import { describe, it, expect } from "vitest";
import { formatPretty, computeImpactLevel, formatImpact, formatVerdict } from "./pretty.js";
import type { AnalysisResult } from "./types/result.js";
import type { Verdict } from "./types/verdict.js";
import type { GraphContext } from "../parsers/graph.js";

function makeResult(overrides: Partial<AnalysisResult> = {}): AnalysisResult {
  return {
    summary: { description: "Test summary", filesChanged: 2, linesAdded: 10, linesRemoved: 5 },
    facts: [],
    inferences: [],
    missingEvidence: [],
    checklist: [],
    reviewFocus: [],
    ...overrides,
  };
}

function makeGraphContext(overrides: Partial<GraphContext> = {}): GraphContext {
  return {
    files: [],
    communitiesCrossed: 0,
    godNodesAffected: 0,
    totalDependents: 0,
    ...overrides,
  };
}

describe("formatPretty — severity filtering", () => {
  const mixedResult = makeResult({
    inferences: [
      { severity: "high", confidence: "high", category: "auth", file: "a.ts", lines: [1], claim: "Auth bypass", evidence: "e", confidenceReason: "" },
      { severity: "medium", confidence: "high", category: "logic", file: "b.ts", lines: [5], claim: "Logic risk", evidence: "e", confidenceReason: "" },
      { severity: "low", confidence: "medium", category: "performance", file: "c.ts", lines: [10], claim: "Perf issue", evidence: "e", confidenceReason: "limited" },
    ],
    missingEvidence: [
      { file: "a.ts", concern: "No auth test", whatIsMissing: "Auth unit test" },
      { file: "b.ts", concern: "No error handling test", whatIsMissing: "Error path test" },
      { file: "c.ts", concern: "No perf benchmark", whatIsMissing: "Benchmark" },
    ],
    facts: [
      { file: "a.ts", observation: "Added middleware" },
    ],
    reviewFocus: [
      { priority: 1, file: "a.ts", lines: [1], reason: "Auth risk" },
    ],
  });

  it("default (high) only shows high-severity inferences", () => {
    const output = formatPretty(mixedResult, { minSeverity: "high" });
    expect(output).toContain("Auth bypass");
    expect(output).not.toContain("Logic risk");
    expect(output).not.toContain("Perf issue");
  });

  it("always shows all missing evidence as gaps (no severity filtering) in verbose", () => {
    const output = formatPretty(mixedResult, { verbose: true, minSeverity: "high" });
    expect(output).toContain("No auth test");
    expect(output).toContain("No error handling test");
    expect(output).toContain("No perf benchmark");
  });

  it("compact mode shows top 1 finding + top 1 gap and hides the rest", () => {
    const output = formatPretty(mixedResult, { minSeverity: "high" });
    expect(output).toContain("Auth bypass");
    expect(output).toContain("No auth test");
    expect(output).toContain("... 2 more (use -v to expand)");
  });

  it("medium shows high + medium inferences with gaps in verbose", () => {
    const output = formatPretty(mixedResult, { verbose: true, minSeverity: "medium" });
    expect(output).toContain("Auth bypass");
    expect(output).toContain("Logic risk");
    expect(output).not.toContain("Perf issue");
    expect(output).toContain("No auth test");
  });

  it("low shows everything in verbose", () => {
    const output = formatPretty(mixedResult, { verbose: true, minSeverity: "low" });
    expect(output).toContain("Auth bypass");
    expect(output).toContain("Logic risk");
    expect(output).toContain("Perf issue");
    expect(output).toContain("No auth test");
  });

  it("shows hidden inference count in footer when inferences are filtered", () => {
    const output = formatPretty(mixedResult, { minSeverity: "high" });
    expect(output).toContain("below threshold");
    expect(output).toContain("-v to show");
    expect(output).toContain("inference");
  });

  it("does not show hidden hint when all inferences visible", () => {
    const output = formatPretty(mixedResult, { minSeverity: "low" });
    expect(output).not.toContain("below threshold");
  });

  it("uses FINDINGS as the section header (not INFERENCES)", () => {
    const output = formatPretty(mixedResult, { minSeverity: "low" });
    expect(output).toContain("FINDINGS");
    expect(output).not.toContain("INFERENCES");
  });
});

describe("formatPretty — verbose sections", () => {
  const resultWithVerboseContent = makeResult({
    inferences: [
      { severity: "high", confidence: "high", category: "auth", file: "a.ts", lines: [1], claim: "Auth bypass", evidence: "e", confidenceReason: "" },
    ],
    facts: [
      { file: "a.ts", observation: "Added middleware" },
    ],
    behavioralChanges: [
      { type: "export_added", file: "a.ts", detail: "New export", symbol: "foo" },
    ],
    reviewFocus: [
      { priority: 1, file: "a.ts", lines: [1], reason: "Auth risk" },
    ],
  });

  it("hides CHANGES and FOCUS by default", () => {
    const output = formatPretty(resultWithVerboseContent);
    expect(output).not.toContain("CHANGES");
    expect(output).not.toContain("FOCUS");
  });

  it("shows unified CHANGES section (facts + AST summary) in verbose mode", () => {
    const output = formatPretty(resultWithVerboseContent, { verbose: true });
    expect(output).toContain("CHANGES");
    expect(output).toContain("Added middleware");
    expect(output).toContain("1 new export");
    expect(output).not.toContain("BEHAVIORAL CHANGES");
  });

  it("shows FOCUS in verbose mode when findings exist", () => {
    const output = formatPretty(resultWithVerboseContent, { verbose: true });
    expect(output).toContain("FOCUS");
    expect(output).toContain("Auth risk");
  });

  it("inlines breaking AST changes in CHANGES section", () => {
    const resultWithBreaking = makeResult({
      facts: [{ file: "a.ts", observation: "Modified handler" }],
      behavioralChanges: [
        { type: "signature_changed", file: "a.ts", detail: "Parameter added", symbol: "handle", before: "(req)", after: "(req, res)" },
        { type: "export_added", file: "a.ts", detail: "New export", symbol: "foo" },
      ],
    });
    const output = formatPretty(resultWithBreaking, { verbose: true });
    expect(output).toContain("[sig]");
    expect(output).toContain("handle");
    expect(output).toContain("was: (req)");
    expect(output).toContain("now: (req, res)");
    expect(output).not.toContain("[exp+]");
  });
});

describe("formatPretty — output structure order", () => {
  const fullResult = makeResult({
    inferences: [
      { severity: "high", confidence: "high", category: "auth", file: "a.ts", lines: [1], claim: "Auth bypass", evidence: "e", confidenceReason: "" },
    ],
    missingEvidence: [
      { file: "a.ts", concern: "No auth test", whatIsMissing: "Auth unit test" },
    ],
    graphContext: makeGraphContext({
      files: [
        { file: "a.ts", nodeId: "a", degree: 20, community: 0, isGodNode: true, dependents: ["b.ts", "c.ts", "d.ts"], dependencies: [] },
      ],
      godNodesAffected: 1,
      totalDependents: 3,
    }),
    findingDelta: {
      resolved: [{ finding: { id: 1, claim: "Old issue", fingerprint: "abc", file: "a.ts", severity: "high", category: "auth", state: "resolved", lines: [1], firstSeen: "s1", lastSeen: "s2", resolutionReason: "fixed" }, previousState: "open", currentState: "resolved" }],
      reopened: [],
      open: [],
      newFindings: [],
      dismissed: [],
      priorSessionTimestamp: new Date().toISOString(),
    },
  });

  it("renders sections in order: CHANGE > IMPACT > FINDINGS", () => {
    const output = formatPretty(fullResult);
    const summaryIdx = output.indexOf("CHANGE");
    const impactIdx = output.indexOf("IMPACT");
    const findingsIdx = output.indexOf("FINDINGS");

    expect(summaryIdx).toBeGreaterThan(-1);
    expect(impactIdx).toBeGreaterThan(summaryIdx);
    expect(findingsIdx).toBeGreaterThan(impactIdx);
  });

  it("compact mode shows delta summary in footer, not full DELTA section", () => {
    const output = formatPretty(fullResult);
    expect(output).not.toContain("REVIEW DELTA");
    expect(output).toContain("Delta:");
    expect(output).toContain("since last review");
  });
});

describe("formatPretty — ACTIONS display", () => {
  it("compact mode shows actions on separate lines under VERDICT", () => {
    const result = makeResult({
      verdict: {
        mergeReady: "not_ready",
        riskScore: 60,
        keyRisks: ["Auth bypass"],
        cautionReasons: ["1 high-severity finding requires attention"],
        actions: [
          { label: "Fix: Auth bypass possible", priority: "required", file: "a.ts" },
          { label: "Add tests for login.ts", priority: "recommended", file: "login.ts" },
        ],
      },
    });
    const output = formatPretty(result);
    expect(output).toContain("!");
    expect(output).toContain("Fix: Auth bypass possible");
    expect(output).toContain("Add tests for login.ts");
    expect(output).not.toContain("ACTIONS");
  });

  it("does not render Do: line when no actions", () => {
    const result = makeResult({
      verdict: {
        mergeReady: "ready",
        riskScore: 0,
        keyRisks: [],
        cautionReasons: [],
        actions: [],
      },
    });
    const output = formatPretty(result);
    expect(output).not.toContain("Do:");
    expect(output).not.toContain("ACTIONS");
  });

  it("compact mode shows top 3 actions with hint for more", () => {
    const result = makeResult({
      verdict: {
        mergeReady: "not_ready",
        riskScore: 80,
        keyRisks: [],
        cautionReasons: [],
        actions: [
          { label: "Fix: Issue 1", priority: "required" },
          { label: "Fix: Issue 2", priority: "required" },
          { label: "Fix: Issue 3", priority: "required" },
          { label: "Verify: Issue 4", priority: "recommended" },
          { label: "Add tests for file.ts", priority: "recommended" },
        ],
      },
    });
    const output = formatPretty(result);
    expect(output).toContain("Fix: Issue 1");
    expect(output).toContain("Fix: Issue 2");
    expect(output).toContain("Fix: Issue 3");
    expect(output).not.toContain("Verify: Issue 4");
    expect(output).toContain("2 more (use -v to expand)");
  });

  it("verbose mode shows separate ACTIONS section with all actions", () => {
    const result = makeResult({
      verdict: {
        mergeReady: "not_ready",
        riskScore: 80,
        keyRisks: [],
        cautionReasons: [],
        actions: [
          { label: "Fix: Issue 1", priority: "required" },
          { label: "Fix: Issue 2", priority: "required" },
          { label: "Fix: Issue 3", priority: "required" },
          { label: "Verify: Issue 4", priority: "recommended" },
          { label: "Add tests for file.ts", priority: "recommended" },
        ],
      },
    });
    const output = formatPretty(result, { verbose: true });
    expect(output).toContain("ACTIONS");
    expect(output).toContain("Fix: Issue 1");
    expect(output).toContain("Fix: Issue 2");
    expect(output).toContain("Fix: Issue 3");
    expect(output).toContain("Verify: Issue 4");
    expect(output).toContain("Add tests for file.ts");
  });

  it("verbose mode renders ACTIONS section after CHANGE", () => {
    const result = makeResult({
      verdict: {
        mergeReady: "caution",
        riskScore: 20,
        keyRisks: [],
        cautionReasons: [],
        actions: [{ label: "Add tests", priority: "recommended" }],
      },
    });
    const output = formatPretty(result, { verbose: true });
    const actionsIdx = output.indexOf("ACTIONS");
    const summaryIdx = output.indexOf("CHANGE");
    expect(actionsIdx).toBeGreaterThan(-1);
    expect(actionsIdx).toBeGreaterThan(summaryIdx);
  });
});

describe("formatPretty — caution reasons display", () => {
  it("verbose mode shows caution reasons when verdict is caution with no findings", () => {
    const result = makeResult({
      verdict: {
        mergeReady: "caution",
        riskScore: 20,
        keyRisks: [],
        cautionReasons: ["High impact: 18 files depend on changes"],
        actions: [],
      },
    });
    const output = formatPretty(result, { verbose: true });
    expect(output).toContain("Review recommended");
    expect(output).toContain("18 files depend");
  });

  it("compact mode does not show separate caution block (verdict says caution)", () => {
    const result = makeResult({
      verdict: {
        mergeReady: "caution",
        riskScore: 20,
        keyRisks: [],
        cautionReasons: ["High impact: 18 files depend on changes"],
        actions: [],
      },
    });
    const output = formatPretty(result);
    expect(output).not.toContain("Review recommended");
    expect(output).toContain("Merge with caution");
  });

  it("shows 'Review needed' in footer when verdict is caution but no findings", () => {
    const result = makeResult({
      verdict: {
        mergeReady: "caution",
        riskScore: 20,
        keyRisks: [],
        cautionReasons: ["High impact: 18 files depend on changes"],
        actions: [],
      },
    });
    const output = formatPretty(result);
    expect(output).toContain("Review needed");
    expect(output).toContain("18 files depend");
    expect(output).not.toContain("All clear");
  });

  it("still shows 'All clear' when verdict is ready with no caution reasons", () => {
    const result = makeResult({
      verdict: {
        mergeReady: "ready",
        riskScore: 0,
        keyRisks: [],
        cautionReasons: [],
        actions: [],
      },
    });
    const output = formatPretty(result);
    expect(output).toContain("All clear");
    expect(output).not.toContain("Review needed");
  });
});

describe("formatPretty — edge cases", () => {
  it("shows 'All clear' when no findings at all", () => {
    const output = formatPretty(makeResult());
    expect(output).toContain("All clear");
  });

  it("does not show 'All clear' when findings exist but are hidden", () => {
    const result = makeResult({
      inferences: [{ severity: "medium", confidence: "high", category: "logic", file: "a.ts", lines: [], claim: "Something", evidence: "", confidenceReason: "" }],
    });
    const output = formatPretty(result, { minSeverity: "high" });
    expect(output).not.toContain("All clear");
    expect(output).not.toContain("No risks");
    expect(output).toContain("below threshold");
  });

  it("shows truncation warning in footer", () => {
    const result = makeResult({ truncated: true });
    const output = formatPretty(result);
    expect(output).toContain("Output may be incomplete");
  });

  it("shows token usage in footer", () => {
    const result = makeResult({
      tokenUsage: { promptTokens: 5000, completionTokens: 1500, totalTokens: 6500, model: "claude-haiku-4-5", estimatedCost: 0.01 },
    });
    const output = formatPretty(result);
    expect(output).toContain("↑5.0k");
    expect(output).toContain("↓1.5k");
    expect(output).toContain("claude-haiku-4-5");
  });

  it("always shows CHANGE", () => {
    const output = formatPretty(makeResult());
    expect(output).toContain("CHANGE");
    expect(output).toContain("Test summary");
  });

  it("does not render CHECKLIST section (removed)", () => {
    const output = formatPretty(makeResult(), { minSeverity: "low", verbose: true });
    expect(output).not.toContain("CHECKLIST");
  });

  it("renders systemImplication in CHANGE when verbose", () => {
    const result = makeResult({
      summary: { description: "Added caching", systemImplication: "System now depends on Redis for state.", filesChanged: 1, linesAdded: 10, linesRemoved: 0 },
    });
    const output = formatPretty(result, { verbose: true });
    expect(output).toContain("Added caching");
    expect(output).toContain("System now depends on Redis for state.");
    expect(output).toContain("Implication:");
  });

  it("hides systemImplication in compact mode", () => {
    const result = makeResult({
      summary: { description: "Added caching", systemImplication: "System now depends on Redis for state.", filesChanged: 1, linesAdded: 10, linesRemoved: 0 },
    });
    const output = formatPretty(result);
    expect(output).toContain("Added caching");
    expect(output).not.toContain("Implication:");
  });

  it("omits systemImplication arrow when absent", () => {
    const result = makeResult();
    const output = formatPretty(result);
    expect(output).toContain("CHANGE");
    expect(output).not.toContain("→");
  });

  it("does not repeat systemImplication in footer (only in CHANGE)", () => {
    const result = makeResult({
      summary: { description: "Test", systemImplication: "Introduces filesystem dependency.", filesChanged: 1, linesAdded: 1, linesRemoved: 0 },
    });
    const output = formatPretty(result, { verbose: true });
    const matches = output.match(/Introduces filesystem dependency\./g);
    expect(matches).toHaveLength(1);
  });
});

describe("computeImpactLevel", () => {
  it("returns high when god nodes affected", () => {
    const gc = makeGraphContext({ godNodesAffected: 1, totalDependents: 3 });
    expect(computeImpactLevel(gc)).toBe("high");
  });

  it("returns high when total dependents >= 15", () => {
    const gc = makeGraphContext({ godNodesAffected: 0, totalDependents: 15 });
    expect(computeImpactLevel(gc)).toBe("high");
  });

  it("returns moderate when shared file (3+ deps) exists", () => {
    const gc = makeGraphContext({
      godNodesAffected: 0,
      totalDependents: 4,
      files: [
        { file: "a.ts", nodeId: "a", degree: 5, community: 0, isGodNode: false, dependents: ["b.ts", "c.ts", "d.ts"], dependencies: [] },
      ],
    });
    expect(computeImpactLevel(gc)).toBe("moderate");
  });

  it("returns moderate when total dependents >= 5", () => {
    const gc = makeGraphContext({ godNodesAffected: 0, totalDependents: 5 });
    expect(computeImpactLevel(gc)).toBe("moderate");
  });

  it("returns low when all leaf files and few dependents", () => {
    const gc = makeGraphContext({
      godNodesAffected: 0,
      totalDependents: 2,
      files: [
        { file: "a.ts", nodeId: "a", degree: 1, community: 0, isGodNode: false, dependents: ["b.ts"], dependencies: [] },
      ],
    });
    expect(computeImpactLevel(gc)).toBe("low");
  });
});

describe("formatImpact", () => {
  it("returns null when no graph files", () => {
    const gc = makeGraphContext({ files: [], totalDependents: 0 });
    expect(formatImpact(gc, 3)).toBeNull();
  });

  it("returns null when total dependents is 0 and no files", () => {
    const gc = makeGraphContext({
      files: [],
      totalDependents: 0,
    });
    expect(formatImpact(gc, 1)).toBeNull();
  });

  it("renders low impact with green indicator for leaf files", () => {
    const gc = makeGraphContext({
      files: [{ file: "a.ts", nodeId: "a", degree: 1, community: 0, isGodNode: false, dependents: ["b.ts"], dependencies: [] }],
      totalDependents: 1,
    });
    const output = formatImpact(gc, 1);
    expect(output).not.toBeNull();
    expect(output).toContain("IMPACT");
    expect(output).toContain("Low");
  });

  it("renders low impact with zero dependents message", () => {
    const gc = makeGraphContext({
      files: [{ file: "a.ts", nodeId: "a", degree: 1, community: 0, isGodNode: false, dependents: [], dependencies: [] }],
      totalDependents: 0,
    });
    const output = formatImpact(gc, 1);
    expect(output).not.toBeNull();
    expect(output).toContain("Low");
    expect(output).toContain("leaf files");
  });

  it("renders high impact with core tag", () => {
    const gc = makeGraphContext({
      files: [
        { file: "src/config/index.ts", nodeId: "cfg", degree: 20, community: 0, isGodNode: true, dependents: Array.from({ length: 14 }, (_, i) => `dep${i}.ts`), dependencies: [] },
        { file: "src/utils/helper.ts", nodeId: "hlp", degree: 4, community: 0, isGodNode: false, dependents: ["a.ts", "b.ts", "c.ts", "d.ts"], dependencies: [] },
      ],
      godNodesAffected: 1,
      totalDependents: 18,
    });
    const output = formatImpact(gc, 2, true);
    expect(output).not.toBeNull();
    expect(output).toContain("IMPACT");
    expect(output).toContain("High");
    expect(output).toContain("[core]");
    expect(output).toContain("src/config/index.ts");
    expect(output).toContain("14 dependents");
    expect(output).toContain("[shared]");
    expect(output).toContain("src/utils/helper.ts");
  });

  it("compact impact shows only top 1 file with hint", () => {
    const gc = makeGraphContext({
      files: [
        { file: "src/config/index.ts", nodeId: "cfg", degree: 20, community: 0, isGodNode: true, dependents: Array.from({ length: 14 }, (_, i) => `dep${i}.ts`), dependencies: [] },
        { file: "src/utils/helper.ts", nodeId: "hlp", degree: 4, community: 0, isGodNode: false, dependents: ["a.ts", "b.ts", "c.ts", "d.ts"], dependencies: [] },
      ],
      godNodesAffected: 1,
      totalDependents: 18,
    });
    const output = formatImpact(gc, 2);
    expect(output).not.toBeNull();
    expect(output).toContain("[core]");
    expect(output).toContain("src/config/index.ts");
    expect(output).not.toContain("src/utils/helper.ts");
    expect(output).toContain("... 1 more (use -v to expand)");
  });

  it("renders moderate impact with shared tag", () => {
    const gc = makeGraphContext({
      files: [
        { file: "src/routes/api.ts", nodeId: "api", degree: 5, community: 0, isGodNode: false, dependents: ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"], dependencies: [] },
      ],
      godNodesAffected: 0,
      totalDependents: 5,
    });
    const output = formatImpact(gc, 1);
    expect(output).not.toBeNull();
    expect(output).toContain("IMPACT");
    expect(output).toContain("Moderate");
    expect(output).toContain("[shared]");
    expect(output).toContain("src/routes/api.ts");
  });

  it("sorts files by dependent count descending", () => {
    const gc = makeGraphContext({
      files: [
        { file: "small.ts", nodeId: "s", degree: 3, community: 0, isGodNode: false, dependents: ["a.ts", "b.ts", "c.ts"], dependencies: [] },
        { file: "big.ts", nodeId: "b", degree: 10, community: 0, isGodNode: true, dependents: Array.from({ length: 10 }, (_, i) => `dep${i}.ts`), dependencies: [] },
      ],
      godNodesAffected: 1,
      totalDependents: 13,
    });
    const output = formatImpact(gc, 2, true)!;
    const bigIdx = output.indexOf("big.ts");
    const smallIdx = output.indexOf("small.ts");
    expect(bigIdx).toBeLessThan(smallIdx);
  });

  it("includes correct file count in summary", () => {
    const gc = makeGraphContext({
      files: [
        { file: "a.ts", nodeId: "a", degree: 20, community: 0, isGodNode: true, dependents: Array.from({ length: 16 }, (_, i) => `dep${i}.ts`), dependencies: [] },
      ],
      godNodesAffected: 1,
      totalDependents: 16,
    });
    const output = formatImpact(gc, 4)!;
    expect(output).toContain("You changed 4 files");
    expect(output).toContain("16 other files depend on them");
  });
});

describe("formatVerdict", () => {
  it("renders 'Ready to merge' with green for ready verdict", () => {
    const verdict: Verdict = { mergeReady: "ready", riskScore: 0, keyRisks: [], cautionReasons: [], actions: [] };
    const output = formatVerdict(verdict);
    expect(output).toContain("VERDICT");
    expect(output).toContain("Ready to merge");
    expect(output).toContain("Risk:");
  });

  it("renders 'Not ready to merge' for not_ready verdict with findings pointer", () => {
    const verdict: Verdict = {
      mergeReady: "not_ready",
      riskScore: 60,
      keyRisks: ["Auth bypass possible", "No input validation"],
      cautionReasons: ["2 high-severity findings require attention"],
      actions: [{ label: "Fix: Auth bypass possible", priority: "required" }],
    };
    const output = formatVerdict(verdict);
    expect(output).toContain("Not ready to merge");
    expect(output).toContain("2 risks identified");
    expect(output).toContain("see FINDINGS section below");
  });

  it("renders 'Merge with caution' for caution verdict", () => {
    const verdict: Verdict = {
      mergeReady: "caution",
      riskScore: 20,
      keyRisks: ["Logic concern"],
      cautionReasons: ["1 medium-severity finding to review"],
      actions: [{ label: "Review: Logic concern", priority: "recommended" }],
      actionRequired: "Review 1 medium-severity finding before merging",
    };
    const output = formatVerdict(verdict);
    expect(output).toContain("Merge with caution");
  });

  it("omits Do: line when no actions exist", () => {
    const verdict: Verdict = { mergeReady: "ready", riskScore: 0, keyRisks: [], cautionReasons: [], actions: [] };
    const output = formatVerdict(verdict);
    expect(output).not.toContain("Do:");
  });

  it("shows actions on separate lines in compact mode", () => {
    const verdict: Verdict = {
      mergeReady: "caution",
      riskScore: 20,
      keyRisks: [],
      cautionReasons: [],
      actions: [
        { label: "Add tests for auth.ts", priority: "recommended" },
        { label: "Verify error handling", priority: "recommended" },
      ],
    };
    const output = formatVerdict(verdict); // compact mode (default)
    expect(output).toContain("Add tests for auth.ts");
    expect(output).toContain("Verify error handling");
  });

  it("does not show inline actions in verbose mode", () => {
    const verdict: Verdict = {
      mergeReady: "caution",
      riskScore: 20,
      keyRisks: [],
      cautionReasons: [],
      actions: [{ label: "Add tests", priority: "recommended" }],
    };
    const output = formatVerdict(verdict, true); // verbose mode
    expect(output).not.toContain("Do:");
  });
});

describe("formatPretty — verdict integration", () => {
  it("renders VERDICT before CHANGE when verdict is present", () => {
    const result = makeResult({
      verdict: { mergeReady: "ready", riskScore: 0, keyRisks: [], cautionReasons: [], actions: [] },
    });
    const output = formatPretty(result);
    const verdictIdx = output.indexOf("VERDICT");
    const summaryIdx = output.indexOf("CHANGE");
    expect(verdictIdx).toBeGreaterThan(-1);
    expect(summaryIdx).toBeGreaterThan(verdictIdx);
  });

  it("does not render VERDICT when verdict is absent", () => {
    const result = makeResult();
    const output = formatPretty(result);
    expect(output).not.toContain("VERDICT");
  });

  it("renders sections in order: VERDICT > CHANGE > IMPACT > FINDINGS > DELTA", () => {
    const result = makeResult({
      verdict: { mergeReady: "not_ready", riskScore: 60, keyRisks: ["Risk 1"], cautionReasons: ["1 high-severity finding requires attention"], actions: [{ label: "Fix: Risk 1", priority: "required" }], actionRequired: "Fix it" },
      inferences: [
        { severity: "high", confidence: "high", category: "auth", file: "a.ts", lines: [1], claim: "Auth bypass", evidence: "e", confidenceReason: "" },
      ],
      graphContext: makeGraphContext({
        files: [{ file: "a.ts", nodeId: "a", degree: 20, community: 0, isGodNode: true, dependents: ["b.ts", "c.ts", "d.ts"], dependencies: [] }],
        godNodesAffected: 1,
        totalDependents: 3,
      }),
      findingDelta: {
        resolved: [{ finding: { id: 1, claim: "Old issue", fingerprint: "abc", file: "a.ts", severity: "high", category: "auth", state: "resolved", lines: [1], firstSeen: "s1", lastSeen: "s2", resolutionReason: "fixed" }, previousState: "open", currentState: "resolved" }],
        reopened: [],
        open: [],
        newFindings: [],
        dismissed: [],
        priorSessionTimestamp: new Date().toISOString(),
      },
    });
    const output = formatPretty(result);
    const lines = output.split("\n");
    const verdictLine = lines.findIndex(l => l.includes("VERDICT") && !l.includes("see"));
    const summaryLine = lines.findIndex(l => l.includes("CHANGE"));
    const impactLine = lines.findIndex(l => l.includes("IMPACT"));
    const findingsLine = lines.findIndex((l, i) => i > impactLine && l.includes("FINDINGS"));

    expect(verdictLine).toBeGreaterThan(-1);
    expect(summaryLine).toBeGreaterThan(verdictLine);
    expect(impactLine).toBeGreaterThan(summaryLine);
    expect(findingsLine).toBeGreaterThan(impactLine);
  });
});

describe("progressive disclosure — compact vs verbose", () => {
  const fullResult = makeResult({
    verdict: { mergeReady: "caution", riskScore: 25, keyRisks: ["Risk A", "Risk B"], cautionReasons: ["2 medium-severity findings to review"], actions: [{ label: "Review: Risk A", priority: "recommended" }], actionRequired: "Review concerns" },
    summary: { description: "Test summary", systemImplication: "System impact", filesChanged: 3, linesAdded: 20, linesRemoved: 5 },
    inferences: [
      { severity: "high", confidence: "high", category: "auth", file: "a.ts", lines: [1], claim: "Auth bypass", evidence: "e1", confidenceReason: "" },
      { severity: "medium", confidence: "medium", category: "logic", file: "b.ts", lines: [10], claim: "Logic flaw", evidence: "e2", confidenceReason: "" },
      { severity: "low", confidence: "low", category: "test", file: "c.ts", lines: [20], claim: "Test gap", evidence: "e3", confidenceReason: "" },
    ],
    missingEvidence: [
      { file: "d.ts", concern: "No validation", whatIsMissing: "Missing check" },
    ],
    specAlignments: [
      { requirement: "Must validate input", status: "implemented", evidence: "Validates in handler", file: "a.ts" },
      { requirement: "Must log errors", status: "partial", evidence: "Partial logging", file: "b.ts" },
      { requirement: "Must rate limit", status: "not_addressed", evidence: "Not in diff" },
    ],
    graphContext: makeGraphContext({
      files: [
        { file: "a.ts", nodeId: "a", degree: 10, community: 0, isGodNode: false, dependents: ["x.ts", "y.ts", "z.ts", "w.ts"], dependencies: [] },
        { file: "b.ts", nodeId: "b", degree: 5, community: 0, isGodNode: false, dependents: ["m.ts", "n.ts", "o.ts"], dependencies: [] },
      ],
      totalDependents: 7,
    }),
    findingDelta: {
      resolved: [{ finding: { id: 1, claim: "Old resolved", fingerprint: "f1", file: "a.ts", severity: "high", category: "auth", state: "resolved", lines: [1], firstSeen: "s1", lastSeen: "s2", resolutionReason: "fixed" }, previousState: "open", currentState: "resolved" }],
      reopened: [],
      open: [
        { finding: { id: 2, claim: "Still open A", fingerprint: "f2", file: "b.ts", severity: "medium", category: "logic", state: "open", lines: [10], firstSeen: "s1", lastSeen: "s2" }, previousState: "open", currentState: "open" },
        { finding: { id: 3, claim: "Still open B", fingerprint: "f3", file: "c.ts", severity: "low", category: "test", state: "open", lines: [20], firstSeen: "s1", lastSeen: "s2" }, previousState: "open", currentState: "open" },
      ],
      newFindings: [],
      dismissed: [],
      priorSessionTimestamp: new Date().toISOString(),
    },
    facts: [{ file: "a.ts", observation: "New function added" }],
    behavioralChanges: [{ type: "export_added", file: "a.ts", detail: "new export" }],
    reviewFocus: [{ file: "a.ts", lines: [1], reason: "Auth concern", priority: 1 }],
  });

  it("compact: shows all sections but limited items", () => {
    const output = formatPretty(fullResult);
    expect(output).toContain("VERDICT");
    expect(output).toContain("CHANGE");
    expect(output).toContain("IMPACT");
    expect(output).toContain("SPEC ALIGNMENT");
    expect(output).toContain("FINDINGS");
    expect(output).not.toContain("REVIEW DELTA");
    expect(output).not.toContain("CHANGES");
    expect(output).not.toContain("FOCUS");
  });

  it("compact: shows -v expansion hints", () => {
    const output = formatPretty(fullResult);
    expect(output).toContain("use -v to expand");
    expect(output).toContain("Run vdiff -v to expand all sections");
  });

  it("compact: IMPACT shows only top 1 file with hint", () => {
    const output = formatPretty(fullResult);
    const impactSection = output.split("IMPACT")[1].split("SPEC")[0];
    expect(impactSection).toContain("a.ts");
    expect(impactSection).not.toContain("b.ts");
    expect(impactSection).toContain("... 1 more (use -v to expand)");
  });

  it("compact: SPEC shows only top 1 item (most important status)", () => {
    const output = formatPretty(fullResult);
    expect(output).toContain("partial");
    expect(output).toContain("2 more");
  });

  it("compact: FINDINGS shows only top 1 finding", () => {
    const output = formatPretty(fullResult);
    expect(output).toContain("Auth bypass");
    expect(output).toContain("more (use -v to expand)");
  });

  it("compact: DELTA summary in footer instead of full section", () => {
    const output = formatPretty(fullResult);
    expect(output).not.toContain("REVIEW DELTA");
    expect(output).toContain("Delta:");
    expect(output).toContain("1 resolved");
    expect(output).toContain("2 open");
    expect(output).toContain("since last review");
  });

  it("verbose: shows all items in all sections", () => {
    const output = formatPretty(fullResult, { verbose: true });
    expect(output).toContain("VERDICT");
    expect(output).toContain("CHANGE");
    expect(output).toContain("IMPACT");
    expect(output).toContain("SPEC ALIGNMENT");
    expect(output).toContain("FINDINGS");
    expect(output).toContain("REVIEW DELTA");
    expect(output).toContain("CHANGES");
    expect(output).toContain("FOCUS");
  });

  it("verbose: shows all impact files", () => {
    const output = formatPretty(fullResult, { verbose: true });
    expect(output).toContain("a.ts");
    expect(output).toContain("b.ts");
    expect(output).not.toContain("use -v to expand");
  });

  it("verbose: shows all spec items", () => {
    const output = formatPretty(fullResult, { verbose: true });
    expect(output).toContain("Must validate input");
    expect(output).toContain("Must log errors");
    expect(output).toContain("Must rate limit");
  });

  it("verbose: shows all findings", () => {
    const output = formatPretty(fullResult, { verbose: true });
    expect(output).toContain("Auth bypass");
    expect(output).toContain("Logic flaw");
    expect(output).toContain("Test gap");
    expect(output).toContain("No validation");
  });

  it("verbose: shows all delta entries", () => {
    const output = formatPretty(fullResult, { verbose: true });
    expect(output).toContain("Old resolved");
    expect(output).toContain("Still open A");
    expect(output).toContain("Still open B");
  });

  it("verbose: does not show expansion hints", () => {
    const output = formatPretty(fullResult, { verbose: true });
    expect(output).not.toContain("Run vdiff -v");
    expect(output).not.toContain("... ");
  });
});

// ── Structural Health section ──────────────────────────────────────

describe("formatPretty — structural health", () => {
  const metricsBase = {
    modularity: { score: 0.6, raw: 0.393, detail: "18 communities" },
    acyclicity: { score: 1, raw: 0 },
    depth: { score: 0.42, raw: 11 },
    equality: { score: 0.48, raw: 0.524, detail: "Gini=0.524, max degree=24 (types.ts)" },
    graph: { files: 60, dependencies: 110, communities: 18 },
    hotspots: [],
    cycles: [],
    chain: [],
    graphPath: "/tmp/graph.json",
  };

  it("renders STRUCTURAL HEALTH section in verbose mode", () => {
    const output = formatPretty(makeResult({
      structuralMetrics: { ...metricsBase, qualitySignal: 59 },
    }), { verbose: true });
    expect(output).toContain("STRUCTURAL HEALTH");
    expect(output).toContain("59");
  });

  it("hides STRUCTURAL HEALTH section in compact mode (shows in footer)", () => {
    const output = formatPretty(makeResult({
      structuralMetrics: { ...metricsBase, qualitySignal: 59 },
    }));
    expect(output).not.toContain("STRUCTURAL HEALTH");
    expect(output).toContain("Quality:");
    expect(output).toContain("59");
  });

  it("omits STRUCTURAL HEALTH section when metrics absent", () => {
    const output = formatPretty(makeResult());
    expect(output).not.toContain("STRUCTURAL HEALTH");
  });

  it("renders quality signal at boundary 70 (green threshold)", () => {
    const output = formatPretty(makeResult({
      structuralMetrics: { ...metricsBase, qualitySignal: 70 },
    }));
    expect(output).toContain("70");
  });

  it("renders quality signal at boundary 40 (yellow threshold)", () => {
    const output = formatPretty(makeResult({
      structuralMetrics: { ...metricsBase, qualitySignal: 40 },
    }));
    expect(output).toContain("40");
  });

  it("verbose mode shows individual metrics", () => {
    const output = formatPretty(makeResult({
      structuralMetrics: { ...metricsBase, qualitySignal: 59 },
    }), { verbose: true });
    expect(output).toContain("Modularity");
    expect(output).toContain("Acyclicity");
    expect(output).toContain("Depth");
    expect(output).toContain("Equality");
  });

  it("verbose mode shows human-readable risk note for low equality score", () => {
    const output = formatPretty(makeResult({
      structuralMetrics: {
        ...metricsBase,
        equality: { score: 0.35, raw: 0.65, detail: "Gini=0.65, max degree=30 (config.ts)" },
        qualitySignal: 45,
      },
    }), { verbose: true });
    expect(output).toContain("config.ts is a bottleneck");
    expect(output).toContain("30 dependents");
  });

  it("verbose mode shows risk note for low modularity score", () => {
    const output = formatPretty(makeResult({
      structuralMetrics: {
        ...metricsBase,
        modularity: { score: 0.25, raw: 0.1, detail: "5 communities" },
        qualitySignal: 40,
      },
    }), { verbose: true });
    expect(output).toContain("coupling");
    expect(output).toContain("ripple");
  });

  it("verbose mode shows risk note for low depth score", () => {
    const output = formatPretty(makeResult({
      structuralMetrics: {
        ...metricsBase,
        depth: { score: 0.25, raw: 15 },
        qualitySignal: 40,
      },
    }), { verbose: true });
    expect(output).toContain("Deep chains");
    expect(output).toContain("debugging");
  });

  it("compact mode omits STRUCTURAL HEALTH but keeps quality in footer", () => {
    const output = formatPretty(makeResult({
      structuralMetrics: {
        ...metricsBase,
        equality: { score: 0.35, raw: 0.65, detail: "Gini=0.65, max degree=30 (utils.ts)" },
        qualitySignal: 45,
      },
    }));
    expect(output).not.toContain("STRUCTURAL HEALTH");
    expect(output).toContain("45");
    expect(output).toMatch(/Quality:.*45/);
    expect(output).toContain("Run vdiff -v to expand all sections");
  });

  it("compact mode does not show individual metric bars", () => {
    const output = formatPretty(makeResult({
      structuralMetrics: { ...metricsBase, qualitySignal: 59 },
    }));
    expect(output).not.toContain("Modularity");
    expect(output).not.toContain("Acyclicity");
    expect(output).not.toContain("Depth");
    expect(output).not.toContain("Equality");
  });
});
