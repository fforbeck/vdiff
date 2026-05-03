import { describe, it, expect } from "vitest";
import { computeVerdict } from "./verdict.js";
import type { AnalysisResult } from "./types/result.js";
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

describe("computeVerdict — mergeReady", () => {
  it("returns 'ready' when no findings", () => {
    const verdict = computeVerdict(makeResult());
    expect(verdict.mergeReady).toBe("ready");
    expect(verdict.riskScore).toBe(0);
    expect(verdict.keyRisks).toEqual([]);
    expect(verdict.cautionReasons).toEqual([]);
    expect(verdict.actionRequired).toBeUndefined();
  });

  it("returns 'not_ready' when high-severity inference exists", () => {
    const result = makeResult({
      inferences: [
        { severity: "high", confidence: "high", category: "auth", file: "a.ts", lines: [1], claim: "Auth bypass possible", evidence: "e", confidenceReason: "" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("not_ready");
  });

  it("returns 'not_ready' when spec is contradicted", () => {
    const result = makeResult({
      specAlignments: [
        { requirement: "Must validate input", status: "contradicted", evidence: "No validation found" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("not_ready");
  });

  it("returns 'not_ready' when reopened high-severity finding exists", () => {
    const result = makeResult({
      findingDelta: {
        resolved: [],
        reopened: [{
          finding: { id: 1, fingerprint: "abc", state: "open", severity: "high", category: "auth", file: "a.ts", lines: [1], claim: "Auth issue", firstSeen: "s1", lastSeen: "s2" },
          previousState: "resolved",
          currentState: "open",
        }],
        open: [],
        newFindings: [],
        dismissed: [],
      },
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("not_ready");
  });

  it("returns 'caution' when medium-severity inference exists", () => {
    const result = makeResult({
      inferences: [
        { severity: "medium", confidence: "high", category: "logic", file: "a.ts", lines: [], claim: "Logic concern", evidence: "e", confidenceReason: "" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("caution");
  });

  it("returns 'caution' when missing evidence exists", () => {
    const result = makeResult({
      missingEvidence: [
        { file: "a.ts", concern: "No auth test", whatIsMissing: "Auth unit test" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("caution");
  });

  it("returns 'caution' when spec is partial", () => {
    const result = makeResult({
      specAlignments: [
        { requirement: "Must handle errors", status: "partial", evidence: "Partial handling" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("caution");
  });

  it("returns 'ready' when spec is only not_addressed (unrelated requirements)", () => {
    const result = makeResult({
      specAlignments: [
        { requirement: "Unrelated feature", status: "not_addressed", evidence: "Not in this diff" },
        { requirement: "Another feature", status: "implemented", evidence: "Done" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("ready");
  });

  it("returns 'caution' when impact is high (graph)", () => {
    const result = makeResult({
      graphContext: makeGraphContext({
        godNodesAffected: 1,
        totalDependents: 20,
        files: [{ file: "a.ts", nodeId: "a", degree: 20, community: 0, isGodNode: true, dependents: Array.from({ length: 20 }, (_, i) => `d${i}.ts`), dependencies: [] }],
      }),
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("caution");
  });

  it("returns 'ready' with only low-severity inferences", () => {
    const result = makeResult({
      inferences: [
        { severity: "low", confidence: "high", category: "performance", file: "a.ts", lines: [], claim: "Minor perf concern", evidence: "e", confidenceReason: "" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("ready");
  });
});

describe("computeVerdict — riskScore", () => {
  it("scores 0 with no findings", () => {
    const verdict = computeVerdict(makeResult());
    expect(verdict.riskScore).toBe(0);
  });

  it("scores 30 per high inference", () => {
    const result = makeResult({
      inferences: [
        { severity: "high", confidence: "high", category: "auth", file: "a.ts", lines: [], claim: "Risk", evidence: "e", confidenceReason: "" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.riskScore).toBe(30);
  });

  it("scores 10 per medium inference", () => {
    const result = makeResult({
      inferences: [
        { severity: "medium", confidence: "high", category: "logic", file: "a.ts", lines: [], claim: "Risk", evidence: "e", confidenceReason: "" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.riskScore).toBe(10);
  });

  it("scores 3 per low inference", () => {
    const result = makeResult({
      inferences: [
        { severity: "low", confidence: "high", category: "performance", file: "a.ts", lines: [], claim: "Risk", evidence: "e", confidenceReason: "" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.riskScore).toBe(3);
  });

  it("adds 15 per contradicted spec", () => {
    const result = makeResult({
      specAlignments: [
        { requirement: "Must validate", status: "contradicted", evidence: "None" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.riskScore).toBe(15);
  });

  it("adds 5 per missing evidence item", () => {
    const result = makeResult({
      missingEvidence: [
        { file: "a.ts", concern: "No auth test", whatIsMissing: "Auth unit test" },
        { file: "b.ts", concern: "No error test", whatIsMissing: "Error path test" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.riskScore).toBe(10);
  });

  it("applies impact base + multiplier", () => {
    const result = makeResult({
      inferences: [
        { severity: "medium", confidence: "high", category: "logic", file: "a.ts", lines: [], claim: "Risk", evidence: "e", confidenceReason: "" },
      ],
      graphContext: makeGraphContext({
        godNodesAffected: 1,
        totalDependents: 20,
        files: [{ file: "a.ts", nodeId: "a", degree: 20, community: 0, isGodNode: true, dependents: Array.from({ length: 20 }, (_, i) => `d${i}.ts`), dependencies: [] }],
      }),
    });
    const verdict = computeVerdict(result);
    // 10 (medium) + 15 (high impact base) = 25, × 1.5 = 38
    expect(verdict.riskScore).toBe(38);
  });

  it("high impact alone contributes to risk score", () => {
    const result = makeResult({
      missingEvidence: [
        { file: "a.ts", concern: "Unknown behavior", whatIsMissing: "Test coverage" },
      ],
      graphContext: makeGraphContext({
        godNodesAffected: 1,
        totalDependents: 20,
        files: [{ file: "a.ts", nodeId: "a", degree: 20, community: 0, isGodNode: true, dependents: Array.from({ length: 20 }, (_, i) => `d${i}.ts`), dependencies: [] }],
      }),
    });
    const verdict = computeVerdict(result);
    // 5 (missing evidence) + 15 (high impact base) = 20, × 1.5 = 30
    expect(verdict.riskScore).toBe(30);
  });

  it("caps at 100", () => {
    const result = makeResult({
      inferences: [
        { severity: "high", confidence: "high", category: "auth", file: "a.ts", lines: [], claim: "R1", evidence: "e", confidenceReason: "" },
        { severity: "high", confidence: "high", category: "security", file: "b.ts", lines: [], claim: "R2", evidence: "e", confidenceReason: "" },
        { severity: "high", confidence: "high", category: "data", file: "c.ts", lines: [], claim: "R3", evidence: "e", confidenceReason: "" },
        { severity: "high", confidence: "high", category: "billing", file: "d.ts", lines: [], claim: "R4", evidence: "e", confidenceReason: "" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.riskScore).toBe(100);
  });
});

describe("computeVerdict — keyRisks", () => {
  it("returns empty array with no findings", () => {
    const verdict = computeVerdict(makeResult());
    expect(verdict.keyRisks).toEqual([]);
  });

  it("returns top 3 risks sorted by severity", () => {
    const result = makeResult({
      inferences: [
        { severity: "low", confidence: "high", category: "performance", file: "c.ts", lines: [], claim: "Low concern", evidence: "e", confidenceReason: "" },
        { severity: "high", confidence: "high", category: "auth", file: "a.ts", lines: [], claim: "Auth bypass", evidence: "e", confidenceReason: "" },
        { severity: "medium", confidence: "high", category: "logic", file: "b.ts", lines: [], claim: "Logic risk", evidence: "e", confidenceReason: "" },
        { severity: "high", confidence: "high", category: "security", file: "d.ts", lines: [], claim: "Security hole", evidence: "e", confidenceReason: "" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.keyRisks).toHaveLength(3);
    expect(verdict.keyRisks[0]).toBe("Auth bypass");
    expect(verdict.keyRisks[1]).toBe("Security hole");
    expect(verdict.keyRisks[2]).toBe("Logic risk");
  });

  it("includes contradicted spec in keyRisks", () => {
    const result = makeResult({
      specAlignments: [
        { requirement: "Must hash passwords", status: "contradicted", evidence: "Plain text storage" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.keyRisks).toHaveLength(1);
    expect(verdict.keyRisks[0]).toContain("Spec contradicted");
    expect(verdict.keyRisks[0]).toContain("Must hash passwords");
  });

  it("preserves full claim text without truncation", () => {
    const longClaim = "A".repeat(100);
    const result = makeResult({
      inferences: [
        { severity: "high", confidence: "high", category: "auth", file: "a.ts", lines: [], claim: longClaim, evidence: "e", confidenceReason: "" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.keyRisks[0]).toBe(longClaim);
  });
});

describe("computeVerdict — actionRequired", () => {
  it("returns undefined when ready", () => {
    const verdict = computeVerdict(makeResult());
    expect(verdict.actionRequired).toBeUndefined();
  });

  it("returns fix action for not_ready with key risks", () => {
    const result = makeResult({
      inferences: [
        { severity: "high", confidence: "high", category: "auth", file: "a.ts", lines: [], claim: "Auth bypass risk", evidence: "e", confidenceReason: "" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.actionRequired).toBe("Fix: Auth bypass risk");
  });

  it("returns review count for caution with medium findings", () => {
    const result = makeResult({
      inferences: [
        { severity: "medium", confidence: "high", category: "logic", file: "a.ts", lines: [], claim: "Logic concern", evidence: "e", confidenceReason: "" },
        { severity: "medium", confidence: "high", category: "data", file: "b.ts", lines: [], claim: "Data concern", evidence: "e", confidenceReason: "" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.actionRequired).toBe("Review 2 medium-severity findings before merging");
  });
});

describe("computeVerdict — actions", () => {
  it("returns empty actions when ready with no findings", () => {
    const verdict = computeVerdict(makeResult());
    expect(verdict.actions).toEqual([]);
  });

  it("generates required fix action for high-severity findings", () => {
    const result = makeResult({
      inferences: [
        { severity: "high", confidence: "high", category: "auth", file: "a.ts", lines: [], claim: "Auth bypass possible", evidence: "e", confidenceReason: "" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.actions.length).toBeGreaterThan(0);
    expect(verdict.actions[0].priority).toBe("required");
    expect(verdict.actions[0].label).toContain("Fix:");
    expect(verdict.actions[0].file).toBe("a.ts");
  });

  it("generates required action for contradicted specs", () => {
    const result = makeResult({
      specAlignments: [
        { requirement: "Must validate input", status: "contradicted", evidence: "No validation found", file: "validator.ts" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.actions.some(a => a.priority === "required" && a.label.includes("Resolve spec"))).toBe(true);
  });

  it("generates recommended action for missing evidence", () => {
    const result = makeResult({
      missingEvidence: [
        { file: "a.ts", concern: "No auth test", whatIsMissing: "Auth unit test" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.actions.some(a => a.priority === "recommended" && a.label.includes("Verify:"))).toBe(true);
  });

  it("generates recommended action for files without test changes", () => {
    const result = makeResult({
      behavioralChanges: [
        { type: "no_test_co_change", file: "src/auth/login.ts", detail: "Changed without tests" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.actions.some(a => a.label.includes("Add tests for"))).toBe(true);
  });

  it("generates recommended action for error handling removal", () => {
    const result = makeResult({
      behavioralChanges: [
        { type: "error_handling_removed", file: "a.ts", symbol: "handleRequest", detail: "try/catch removed" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.actions.some(a => a.label.includes("Verify error handling removal"))).toBe(true);
  });

  it("generates optional action for high impact suggesting feature flag", () => {
    const result = makeResult({
      graphContext: makeGraphContext({
        godNodesAffected: 1,
        totalDependents: 20,
        files: [{ file: "a.ts", nodeId: "a", degree: 20, community: 0, isGodNode: true, dependents: Array.from({ length: 20 }, (_, i) => `d${i}.ts`), dependencies: [] }],
      }),
    });
    const verdict = computeVerdict(result);
    expect(verdict.actions.some(a => a.priority === "optional" && a.label.includes("feature flag"))).toBe(true);
  });

  it("caps actions at 5", () => {
    const result = makeResult({
      inferences: [
        { severity: "high", confidence: "high", category: "auth", file: "a.ts", lines: [], claim: "Risk 1", evidence: "e", confidenceReason: "" },
        { severity: "high", confidence: "high", category: "auth", file: "b.ts", lines: [], claim: "Risk 2", evidence: "e", confidenceReason: "" },
        { severity: "high", confidence: "high", category: "auth", file: "c.ts", lines: [], claim: "Risk 3", evidence: "e", confidenceReason: "" },
        { severity: "medium", confidence: "high", category: "auth", file: "d.ts", lines: [], claim: "Risk 4", evidence: "e", confidenceReason: "" },
        { severity: "medium", confidence: "high", category: "auth", file: "e.ts", lines: [], claim: "Risk 5", evidence: "e", confidenceReason: "" },
        { severity: "medium", confidence: "high", category: "auth", file: "f.ts", lines: [], claim: "Risk 6", evidence: "e", confidenceReason: "" },
      ],
      missingEvidence: [
        { file: "g.ts", concern: "Gap 1", whatIsMissing: "Test" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.actions.length).toBeLessThanOrEqual(5);
  });

  it("preserves full action labels (truncation happens at display time)", () => {
    const longClaim = "A".repeat(100);
    const result = makeResult({
      inferences: [
        { severity: "high", confidence: "high", category: "auth", file: "a.ts", lines: [], claim: longClaim, evidence: "e", confidenceReason: "" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.actions[0].label).toContain(longClaim);
    expect(verdict.actions[0].label).toBe(`Fix: ${longClaim}`);
  });
});

describe("computeVerdict — cautionReasons", () => {
  it("returns empty cautionReasons when ready", () => {
    const verdict = computeVerdict(makeResult());
    expect(verdict.cautionReasons).toEqual([]);
  });

  it("includes high-impact reason when graph has many dependents", () => {
    const result = makeResult({
      graphContext: makeGraphContext({
        godNodesAffected: 0,
        totalDependents: 18,
        files: [{ file: "a.ts", nodeId: "a", degree: 18, community: 0, isGodNode: false, dependents: Array.from({ length: 18 }, (_, i) => `d${i}.ts`), dependencies: [] }],
      }),
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("caution");
    expect(verdict.cautionReasons).toContainEqual(expect.stringContaining("18 files depend"));
  });

  it("includes god node reason when core files are modified", () => {
    const result = makeResult({
      graphContext: makeGraphContext({
        godNodesAffected: 2,
        totalDependents: 20,
        files: [
          { file: "a.ts", nodeId: "a", degree: 20, community: 0, isGodNode: true, dependents: Array.from({ length: 10 }, (_, i) => `d${i}.ts`), dependencies: [] },
          { file: "b.ts", nodeId: "b", degree: 15, community: 0, isGodNode: true, dependents: Array.from({ length: 10 }, (_, i) => `e${i}.ts`), dependencies: [] },
        ],
      }),
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("caution");
    expect(verdict.cautionReasons).toContainEqual(expect.stringContaining("2 core files"));
    expect(verdict.cautionReasons).toContainEqual(expect.stringContaining("high coupling"));
  });

  it("includes medium-severity reason when medium inferences exist", () => {
    const result = makeResult({
      inferences: [
        { severity: "medium", confidence: "high", category: "logic", file: "a.ts", lines: [], claim: "Logic concern", evidence: "e", confidenceReason: "" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("caution");
    expect(verdict.cautionReasons).toContainEqual(expect.stringContaining("1 medium-severity finding"));
  });

  it("includes partial spec reason when spec is partially implemented", () => {
    const result = makeResult({
      specAlignments: [
        { requirement: "Must handle errors", status: "partial", evidence: "Partial handling" },
        { requirement: "Must log", status: "partial", evidence: "Partial logging" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("caution");
    expect(verdict.cautionReasons).toContainEqual(expect.stringContaining("2 spec requirements partially"));
  });

  it("includes missing evidence reason when missing evidence exists", () => {
    const result = makeResult({
      missingEvidence: [
        { file: "a.ts", concern: "No auth test", whatIsMissing: "Auth unit test" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("caution");
    expect(verdict.cautionReasons).toContainEqual(expect.stringContaining("1 area"));
    expect(verdict.cautionReasons).toContainEqual(expect.stringContaining("missing evidence"));
  });

  it("includes high-severity reason for not_ready with high inferences", () => {
    const result = makeResult({
      inferences: [
        { severity: "high", confidence: "high", category: "auth", file: "a.ts", lines: [], claim: "Auth bypass", evidence: "e", confidenceReason: "" },
        { severity: "high", confidence: "high", category: "security", file: "b.ts", lines: [], claim: "Security hole", evidence: "e", confidenceReason: "" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("not_ready");
    expect(verdict.cautionReasons).toContainEqual(expect.stringContaining("2 high-severity findings"));
  });

  it("includes contradicted spec reason for not_ready", () => {
    const result = makeResult({
      specAlignments: [
        { requirement: "Must validate input", status: "contradicted", evidence: "No validation found" },
      ],
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("not_ready");
    expect(verdict.cautionReasons).toContainEqual(expect.stringContaining("1 spec requirement"));
    expect(verdict.cautionReasons).toContainEqual(expect.stringContaining("contradicted"));
  });

  it("includes reopened high finding reason for not_ready", () => {
    const result = makeResult({
      findingDelta: {
        resolved: [],
        reopened: [{
          finding: { id: 1, fingerprint: "abc", state: "open", severity: "high", category: "auth", file: "a.ts", lines: [1], claim: "Auth issue", firstSeen: "s1", lastSeen: "s2" },
          previousState: "resolved",
          currentState: "open",
        }],
        open: [],
        newFindings: [],
        dismissed: [],
      },
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("not_ready");
    expect(verdict.cautionReasons).toContainEqual(expect.stringContaining("1 high-severity finding"));
    expect(verdict.cautionReasons).toContainEqual(expect.stringContaining("reopened"));
  });

  it("combines multiple caution reasons", () => {
    const result = makeResult({
      inferences: [
        { severity: "medium", confidence: "high", category: "logic", file: "a.ts", lines: [], claim: "Logic concern", evidence: "e", confidenceReason: "" },
      ],
      missingEvidence: [
        { file: "a.ts", concern: "No auth test", whatIsMissing: "Auth unit test" },
      ],
      graphContext: makeGraphContext({
        godNodesAffected: 1,
        totalDependents: 20,
        files: [{ file: "a.ts", nodeId: "a", degree: 20, community: 0, isGodNode: true, dependents: Array.from({ length: 20 }, (_, i) => `d${i}.ts`), dependencies: [] }],
      }),
    });
    const verdict = computeVerdict(result);
    expect(verdict.mergeReady).toBe("caution");
    expect(verdict.cautionReasons.length).toBeGreaterThanOrEqual(3);
  });
});
