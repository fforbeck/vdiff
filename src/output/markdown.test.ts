import { describe, it, expect } from "vitest";
import { formatMarkdown } from "./markdown.js";
import type { AnalysisResult } from "./types/result.js";
import type { FindingDelta } from "../reviews/types.js";
import type { GraphContext } from "../parsers/graph.js";

function graphCtx(partial: Partial<GraphContext> & Pick<GraphContext, "files">): GraphContext {
  return {
    communitiesCrossed: 0,
    godNodesAffected: 0,
    totalDependents: 0,
    ...partial,
  };
}

function baseInference(overrides: Partial<AnalysisResult["inferences"][0]> = {}) {
  return {
    severity: "high" as const,
    confidence: "high" as const,
    category: "security" as const,
    file: "x.ts",
    lines: [1],
    claim: "Issue one",
    evidence: "e",
    confidenceReason: "r",
    ...overrides,
  };
}

function minimalResult(overrides: Partial<AnalysisResult> = {}): AnalysisResult {
  return {
    summary: {
      description: "Adds login validation",
      filesChanged: 2,
      linesAdded: 40,
      linesRemoved: 3,
    },
    facts: [],
    inferences: [],
    missingEvidence: [],
    checklist: [],
    reviewFocus: [],
    ...overrides,
  };
}

describe("formatMarkdown", () => {
  it("includes title and summary section", () => {
    const md = formatMarkdown(minimalResult({ verdict: { mergeReady: "caution", riskScore: 4, keyRisks: ["auth"], cautionReasons: [], actions: [] } }));
    expect(md).toContain("## vdiff Analysis");
    expect(md).toContain("Adds login validation");
    expect(md).toMatch(/caution|Caution/i);
  });

  it("shows no-risks line when there are no findings", () => {
    const md = formatMarkdown(minimalResult());
    expect(md).toContain("No risks or missing evidence detected");
  });

  it("renders inferences above threshold with severity emoji", () => {
    const md = formatMarkdown(
      minimalResult({
        inferences: [
          {
            severity: "high",
            confidence: "high",
            category: "security",
            file: "auth.ts",
            lines: [12],
            claim: "Weak session handling",
            evidence: "cookie flags",
            confidenceReason: "direct code path",
          },
        ],
      }),
      { minSeverity: "high" }
    );
    expect(md).toContain("🔴");
    expect(md).toContain("auth.ts");
    expect(md).toContain("Weak session handling");
  });

  it("includes behavioral / facts sections in verbose mode", () => {
    const md = formatMarkdown(
      minimalResult({
        facts: [{ file: "x.ts", observation: "Adds export" }],
        behavioralChanges: [
          {
            type: "export_added",
            file: "x.ts",
            detail: "New named export",
          },
        ],
      }),
      { verbose: true }
    );
    expect(md).toContain("### Changes");
    expect(md).toContain("Adds export");
  });

  it("includes finding delta section when meaningful", () => {
    const delta: FindingDelta = {
      resolved: [
        {
          finding: {
            id: 1,
            fingerprint: "ab",
            state: "resolved",
            severity: "high",
            category: "security",
            file: "a.ts",
            lines: [1],
            claim: "c",
            firstSeen: "s1",
            lastSeen: "s1",
          },
          previousState: "open",
          currentState: "resolved",
        },
      ],
      reopened: [],
      open: [],
      newFindings: [],
      dismissed: [],
    };
    const md = formatMarkdown(minimalResult({ findingDelta: delta }));
    expect(md).toContain("Review Delta");
    expect(md).toContain("resolved");
  });

  it("verdict ready lists key risks and optional action", () => {
    const md = formatMarkdown(
      minimalResult({
        verdict: {
          mergeReady: "ready",
          riskScore: 1,
          keyRisks: ["Residual logging noise"],
          cautionReasons: [],
          actions: [],
          actionRequired: "Deploy during low traffic",
        },
      })
    );
    expect(md).toContain("Ready to merge");
    expect(md).toContain("Residual logging");
    expect(md).toContain("Deploy during low traffic");
  });

  it("summary includes system implication when present", () => {
    const md = formatMarkdown(
      minimalResult({
        summary: {
          description: "Changes auth flow",
          systemImplication: "Sessions invalidate sooner",
          filesChanged: 1,
          linesAdded: 2,
          linesRemoved: 0,
        },
      })
    );
    expect(md).toContain("Implication:");
    expect(md).toContain("Sessions invalidate sooner");
  });

  it("impact section high when god node affected", () => {
    const gc = graphCtx({
      godNodesAffected: 1,
      totalDependents: 2,
      files: [
        {
          file: "core.ts",
          nodeId: "n1",
          degree: 10,
          community: 0,
          isGodNode: true,
          dependents: ["a.ts", "b.ts"],
          dependencies: [],
        },
      ],
    });
    const md = formatMarkdown(minimalResult({ graphContext: gc }));
    expect(md).toContain("### Impact");
    expect(md).toContain("🔴");
    expect(md).toContain("[core]");
  });

  it("impact section moderate for shared dependents", () => {
    const deps = ["d1", "d2", "d3"];
    const gc = graphCtx({
      totalDependents: 6,
      files: [
        {
          file: "lib.ts",
          nodeId: "n2",
          degree: 4,
          community: 1,
          isGodNode: false,
          dependents: deps,
          dependencies: [],
        },
      ],
    });
    const md = formatMarkdown(minimalResult({ graphContext: gc }));
    expect(md).toContain("🟡");
    expect(md).toContain("[shared]");
  });

  it("impact low describes leaf-only when no dependents", () => {
    const gc = graphCtx({
      totalDependents: 0,
      files: [
        {
          file: "leaf.ts",
          nodeId: "n3",
          degree: 1,
          community: null,
          isGodNode: false,
          dependents: [],
          dependencies: [],
        },
      ],
    });
    const md = formatMarkdown(minimalResult({ graphContext: gc, summary: { ...minimalResult().summary, filesChanged: 1 } }));
    expect(md).toContain("🟢");
    expect(md).toContain("leaf files");
  });

  it("spec alignment empty state message", () => {
    const md = formatMarkdown(minimalResult({ specAlignments: [] }));
    expect(md).toContain("Spec Alignment");
    expect(md).toContain("No requirements matched");
  });

  it("spec alignment shows counts and truncate hint when not verbose", () => {
    const md = formatMarkdown(
      minimalResult({
        specAlignments: [
          { requirement: "R1", status: "implemented", evidence: "done", file: "a.ts" },
          { requirement: "R2", status: "contradicted", evidence: "conflict", file: "b.ts" },
        ],
      }),
      { verbose: false }
    );
    expect(md).toContain("Spec Alignment");
    expect(md).toContain("%");
    expect(md).toContain("contradicted");
    expect(md).toMatch(/more \(use -v to expand\)/);
  });

  it("finding delta shows reopened and open in verbose mode", () => {
    const delta: FindingDelta = {
      resolved: [],
      reopened: [
        {
          finding: {
            id: 2,
            fingerprint: "x",
            state: "open",
            severity: "medium",
            category: "logic",
            file: "z.ts",
            lines: [3],
            claim: "Back again",
            firstSeen: "s0",
            lastSeen: "s1",
          },
          previousState: "resolved",
          currentState: "open",
        },
      ],
      open: [
        {
          finding: {
            id: 3,
            fingerprint: "y",
            state: "open",
            severity: "high",
            category: "security",
            file: "z.ts",
            lines: [4],
            claim: "Still open",
            firstSeen: "s0",
            lastSeen: "s1",
          },
          previousState: "open",
          currentState: "open",
        },
      ],
      newFindings: [],
      dismissed: [],
      priorSessionTimestamp: new Date(Date.now() - 120_000).toISOString(),
    };
    const md = formatMarkdown(minimalResult({ findingDelta: delta }), { verbose: true });
    expect(md).toContain("reopened");
    expect(md).toContain("open");
    expect(md).toMatch(/min ago|ago/);
  });

  it("verbose findings render table when multiple visible", () => {
    const md = formatMarkdown(
      minimalResult({
        inferences: [
          baseInference({ claim: "First", file: "a.ts" }),
          baseInference({ claim: "Second", file: "b.ts", severity: "medium" }),
        ],
      }),
      { verbose: true, minSeverity: "low" }
    );
    expect(md).toContain("| Severity |");
    expect(md).toContain("#### Details");
  });

  it("missing evidence subsection when gaps exist", () => {
    const md = formatMarkdown(
      minimalResult({
        inferences: [baseInference()],
        missingEvidence: [{ file: "t.ts", concern: "Unknown edge case", whatIsMissing: "Integration test" }],
      }),
      { minSeverity: "low" }
    );
    expect(md).toContain("Missing Evidence");
    expect(md).toContain("Integration test");
  });

  it("review focus section in verbose mode", () => {
    const md = formatMarkdown(
      minimalResult({
        inferences: [baseInference()],
        reviewFocus: [
          { priority: 1, file: "app.ts", lines: [10, 11], reason: "Validate boundary" },
        ],
      }),
      { verbose: true, minSeverity: "low" }
    );
    expect(md).toContain("### Focus");
    expect(md).toContain("Validate boundary");
  });

  it("footer shows branch compare line when runMeta set", () => {
    const md = formatMarkdown(
      minimalResult({
        runMeta: {
          baseRef: "abc123...def456",
          baseBranch: "main",
          diffMode: "branch",
        },
      })
    );
    expect(md).toContain("compared:");
    expect(md).toContain("main");
  });

  it("footer includes token and context budget hints", () => {
    const md = formatMarkdown(
      minimalResult({
        tokenUsage: {
          promptTokens: 1200,
          completionTokens: 400,
          totalTokens: 1600,
          estimatedCost: 0.004,
          model: "claude-test",
        },
        contextBudget: {
          contextWindow: 200_000,
          budgetTokens: 50_000,
          usedTokens: 25_000,
          trimmedFiles: 2,
          droppedFiles: 1,
        },
        runMeta: { thinkingLevel: "high", elapsedMs: 3500 },
      })
    );
    expect(md).toMatch(/↑|↓/);
    expect(md).toContain("trimmed");
    expect(md).toContain("dropped");
    expect(md).toContain("3.5s");
  });

  it("behavioral no-test banner in verbose changes section", () => {
    const md = formatMarkdown(
      minimalResult({
        facts: [{ file: "src/a.ts", observation: "Logic change" }],
        behavioralChanges: [
          {
            type: "no_test_co_change",
            file: "src/a.ts",
            detail: "No paired test in diff",
          },
        ],
      }),
      { verbose: true }
    );
    expect(md).toContain("without test");
  });
});
