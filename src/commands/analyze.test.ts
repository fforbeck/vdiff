import { describe, it, expect } from "vitest";
import { cachedOptionsMatch, formatCacheAge } from "./analyze.js";
import type { AnalysisResult } from "../output/types/result.js";
import type { AnalyzeOptions } from "./types.js";

function makeResult(runMeta: Partial<AnalysisResult["runMeta"]> = {}): AnalysisResult {
  return {
    summary: { description: "", filesChanged: 1, linesAdded: 1, linesRemoved: 0 },
    facts: [],
    inferences: [],
    missingEvidence: [],
    checklist: [],
    reviewFocus: [],
    runMeta: {
      specPaths: undefined,
      graphPath: undefined,
      thinkingLevel: undefined,
      includeContext: undefined,
      diffHash: "abc123",
      ...runMeta,
    },
  };
}

const baseOptions: AnalyzeOptions = {
  format: "pretty",
};

describe("cachedOptionsMatch", () => {
  it("returns false when runMeta is missing", () => {
    const result = { ...makeResult(), runMeta: undefined };
    expect(cachedOptionsMatch(result, baseOptions)).toBe(false);
  });

  it("returns true when options match exactly", () => {
    const result = makeResult({ specPaths: ["spec.md"], thinkingLevel: "high" as const, includeContext: true, graphPath: "g.json" });
    const options = { ...baseOptions, spec: ["spec.md"], thinkingLevel: "high" as const, files: true, graph: "g.json" };
    expect(cachedOptionsMatch(result, options)).toBe(true);
  });

  it("returns false when spec paths differ", () => {
    const result = makeResult({ specPaths: ["old.md"] });
    const options = { ...baseOptions, spec: ["new.md"] };
    expect(cachedOptionsMatch(result, options)).toBe(false);
  });

  it("returns false when thinkingLevel differs", () => {
    const result = makeResult({ thinkingLevel: "high" as const });
    const options = { ...baseOptions, thinkingLevel: "low" as const };
    expect(cachedOptionsMatch(result, options)).toBe(false);
  });

  it("returns false when files flag differs", () => {
    const result = makeResult({ includeContext: true });
    const options = { ...baseOptions, files: false };
    expect(cachedOptionsMatch(result, options)).toBe(false);
  });

  it("returns false when graph path differs", () => {
    const result = makeResult({ graphPath: "old.json" });
    const options = { ...baseOptions, graph: "new.json" };
    expect(cachedOptionsMatch(result, options)).toBe(false);
  });

  it("returns true when both spec and graph are undefined", () => {
    const result = makeResult({});
    expect(cachedOptionsMatch(result, baseOptions)).toBe(true);
  });

  it("returns false when cached has spec but current does not", () => {
    const result = makeResult({ specPaths: ["spec.md"] });
    expect(cachedOptionsMatch(result, baseOptions)).toBe(false);
  });

  it("returns false when current has spec but cached does not", () => {
    const result = makeResult({});
    const options = { ...baseOptions, spec: ["spec.md"] };
    expect(cachedOptionsMatch(result, options)).toBe(false);
  });

  it("returns false when spec path order differs (join order-sensitive)", () => {
    const result = makeResult({ specPaths: ["b.md", "a.md"] });
    const options = { ...baseOptions, spec: ["a.md", "b.md"] };
    expect(cachedOptionsMatch(result, options)).toBe(false);
  });

  it("returns true when both omit thinkingLevel (defaults to low)", () => {
    const result = makeResult({ thinkingLevel: undefined });
    const options = { ...baseOptions, thinkingLevel: undefined };
    expect(cachedOptionsMatch(result, options)).toBe(true);
  });

  it("returns true when cachedTimestamp is unparsable (skips freshness checks)", () => {
    const result = makeResult({});
    expect(cachedOptionsMatch(result, baseOptions, "bad-timestamp")).toBe(true);
  });
});

describe("formatCacheAge", () => {
  it("returns 'just now' for timestamps less than 1 minute ago", () => {
    const now = new Date().toISOString();
    expect(formatCacheAge(now)).toBe("just now");
  });

  it("returns minutes for timestamps less than 1 hour ago", () => {
    const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();
    expect(formatCacheAge(fiveMinAgo)).toBe("5 min ago");
  });

  it("returns hours for timestamps less than 1 day ago", () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
    expect(formatCacheAge(twoHoursAgo)).toBe("2h ago");
  });

  it("returns days for timestamps more than 1 day ago", () => {
    const threeDaysAgo = new Date(Date.now() - 3 * 86400_000).toISOString();
    expect(formatCacheAge(threeDaysAgo)).toBe("3d ago");
  });

  it("returns 'unknown time ago' for invalid timestamps", () => {
    expect(formatCacheAge("not-a-date")).toBe("unknown time ago");
    expect(formatCacheAge("")).toBe("unknown time ago");
  });
});
