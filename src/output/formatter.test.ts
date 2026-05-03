import { describe, it, expect } from "vitest";
import { formatOutput } from "./formatter.js";
import type { AnalysisResult } from "./types/result.js";

function makeResult(overrides: Partial<AnalysisResult> = {}): AnalysisResult {
  return {
    summary: { description: "Test", filesChanged: 1, linesAdded: 1, linesRemoved: 0 },
    facts: [],
    inferences: [],
    missingEvidence: [],
    checklist: [],
    reviewFocus: [],
    ...overrides,
  };
}

describe("formatOutput", () => {
  it("returns JSON when format is json", () => {
    const result = makeResult();
    const output = formatOutput(result, { format: "json" });
    expect(() => JSON.parse(output)).not.toThrow();
    const parsed = JSON.parse(output);
    expect(parsed.summary.description).toBe("Test");
  });

  it("returns pretty output by default", () => {
    const output = formatOutput(makeResult());
    expect(output).toContain("VDIFF ANALYSIS");
    expect(output).toContain("CHANGE");
  });

  it("passes minSeverity to pretty formatter", () => {
    const result = makeResult({
      inferences: [
        { severity: "medium", confidence: "high", category: "logic", file: "a.ts", lines: [], claim: "Medium risk", evidence: "", confidenceReason: "" },
      ],
    });
    const highOnly = formatOutput(result, { minSeverity: "high" });
    const mediumToo = formatOutput(result, { minSeverity: "medium" });
    expect(highOnly).not.toContain("Medium risk");
    expect(mediumToo).toContain("Medium risk");
  });

  it("JSON format includes all fields regardless of severity", () => {
    const result = makeResult({
      inferences: [
        { severity: "low", confidence: "low", category: "other", file: "a.ts", lines: [], claim: "Low risk", evidence: "", confidenceReason: "" },
      ],
    });
    const output = formatOutput(result, { format: "json", minSeverity: "high" });
    const parsed = JSON.parse(output);
    expect(parsed.inferences).toHaveLength(1);
  });

  it("JSON format includes truncated flag", () => {
    const result = makeResult({ truncated: true });
    const output = formatOutput(result, { format: "json" });
    const parsed = JSON.parse(output);
    expect(parsed.truncated).toBe(true);
  });

  it("JSON format includes tokenUsage", () => {
    const result = makeResult({
      tokenUsage: { promptTokens: 1000, completionTokens: 500, totalTokens: 1500, model: "test-model" },
    });
    const output = formatOutput(result, { format: "json" });
    const parsed = JSON.parse(output);
    expect(parsed.tokenUsage.model).toBe("test-model");
  });
});
