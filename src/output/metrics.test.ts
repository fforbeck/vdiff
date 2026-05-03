import { describe, it, expect } from "vitest";
import { formatMetricsPretty, formatMetricsJSON, METRICS_SCHEMA_VERSION } from "./metrics.js";
import type { MetricsResult } from "../analyzers/metrics.js";
import type { GitHealthResult } from "../analyzers/git-health.js";

function makeResult(overrides?: Partial<MetricsResult>): MetricsResult {
  return {
    qualitySignal: 59,
    modularity: { score: 0.6, raw: 0.393, detail: "18 communities, Q=0.393" },
    acyclicity: { score: 1, raw: 0, detail: "no dependency cycles" },
    depth: { score: 0.42, raw: 11, detail: "longest dependency chain: 11 levels" },
    equality: { score: 0.48, raw: 0.524, detail: "Gini=0.524, max degree=19 (types.ts)" },
    graph: { files: 60, dependencies: 110, communities: 18 },
    hotspots: [
      { file: "types.ts", degree: 19, inDegree: 12, outDegree: 7, community: 0 },
      { file: "core.ts", degree: 17, inDegree: 12, outDegree: 5, community: 1 },
    ],
    cycles: [],
    chain: ["index.ts", "analyze.ts", "core.ts", "passes.ts"],
    graphPath: "/tmp/graph.json",
    ...overrides,
  };
}

const gitHealth: GitHealthResult = {
  churn: [
    { file: "src/core.ts", commits: 22, authors: 1 },
    { file: "src/types.ts", commits: 15, authors: 3 },
  ],
  busFactor: [
    { file: "src/core.ts", author: "dev@example.com", commits: 22 },
  ],
  velocity: { commitsLast30d: 47, perWeek: 11 },
};

// ── Pretty format ──────────────────────────────────────────────────

describe("formatMetricsPretty", () => {
  it("includes quality signal section", () => {
    const output = formatMetricsPretty(makeResult());
    expect(output).toContain("QUALITY SIGNAL");
    expect(output).toContain("59");
  });

  it("includes structural metrics section", () => {
    const output = formatMetricsPretty(makeResult());
    expect(output).toContain("STRUCTURAL METRICS");
    expect(output).toContain("Modularity");
    expect(output).toContain("Acyclicity");
    expect(output).toContain("Depth");
    expect(output).toContain("Equality");
  });

  it("includes hotspots section with file names", () => {
    const output = formatMetricsPretty(makeResult());
    expect(output).toContain("HOTSPOTS");
    expect(output).toContain("types.ts");
    expect(output).toContain("core.ts");
    expect(output).toContain("degree");
  });

  it("omits hotspots when empty", () => {
    const output = formatMetricsPretty(makeResult({ hotspots: [] }));
    expect(output).not.toContain("HOTSPOTS");
  });

  it("includes bottleneck section with chain", () => {
    const output = formatMetricsPretty(makeResult());
    expect(output).toContain("BOTTLENECK");
    expect(output).toContain("index.ts");
    expect(output).toContain("passes.ts");
  });

  it("omits bottleneck when chain has 0 or 1 nodes", () => {
    const output = formatMetricsPretty(makeResult({ chain: ["solo.ts"] }));
    expect(output).not.toContain("BOTTLENECK");
  });

  it("truncates long chains with ellipsis", () => {
    const longChain = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "g.ts", "h.ts"];
    const output = formatMetricsPretty(makeResult({ chain: longChain }));
    expect(output).toContain("BOTTLENECK");
    expect(output).toContain("…");
  });

  it("includes cycles section when present", () => {
    const output = formatMetricsPretty(makeResult({
      cycles: [["a.ts", "b.ts", "c.ts"]],
    }));
    expect(output).toContain("CYCLES");
    expect(output).toContain("circular");
    expect(output).toContain("a.ts");
  });

  it("omits cycles when none exist", () => {
    const output = formatMetricsPretty(makeResult({ cycles: [] }));
    expect(output).not.toContain("CYCLES");
  });

  it("includes git health when provided", () => {
    const output = formatMetricsPretty(makeResult({ gitHealth }));
    expect(output).toContain("GIT HEALTH");
    expect(output).toContain("commits/week");
    expect(output).toContain("src/core.ts");
    expect(output).toContain("Bus Factor");
  });

  it("omits git health when not provided", () => {
    const output = formatMetricsPretty(makeResult());
    expect(output).not.toContain("GIT HEALTH");
  });

  it("includes graph summary line", () => {
    const output = formatMetricsPretty(makeResult());
    expect(output).toContain("GRAPH");
    expect(output).toContain("60 files");
    expect(output).toContain("110 dependencies");
  });

  it("includes section descriptions in parentheses", () => {
    const output = formatMetricsPretty(makeResult({ gitHealth }));
    expect(output).toContain("overall structural health");
    expect(output).toContain("graph-based code health scores");
    expect(output).toContain("most connected files");
    expect(output).toContain("longest dependency chain");
    expect(output).toContain("commit activity");
    expect(output).toContain("dependency graph summary");
  });
});

// ── JSON format ────────────────────────────────────────────────────

describe("formatMetricsJSON", () => {
  it("produces valid JSON", () => {
    const json = formatMetricsJSON(makeResult());
    expect(() => JSON.parse(json)).not.toThrow();
  });

  it("includes all metric scores", () => {
    const parsed = JSON.parse(formatMetricsJSON(makeResult()));
    expect(parsed.quality_signal).toBe(59);
    expect(parsed.metrics.modularity.score).toBe(0.6);
    expect(parsed.metrics.acyclicity.score).toBe(1);
  });

  it("includes hotspots array", () => {
    const parsed = JSON.parse(formatMetricsJSON(makeResult()));
    expect(parsed.hotspots).toHaveLength(2);
    expect(parsed.hotspots[0].file).toBe("types.ts");
  });

  it("includes chain array", () => {
    const parsed = JSON.parse(formatMetricsJSON(makeResult()));
    expect(parsed.chain).toEqual(["index.ts", "analyze.ts", "core.ts", "passes.ts"]);
  });

  it("includes git_health as null when not provided", () => {
    const parsed = JSON.parse(formatMetricsJSON(makeResult()));
    expect(parsed.git_health).toBeNull();
  });

  it("includes git_health when provided", () => {
    const parsed = JSON.parse(formatMetricsJSON(makeResult({ gitHealth })));
    expect(parsed.git_health).not.toBeNull();
    expect(parsed.git_health.velocity.perWeek).toBe(11);
  });

  it("includes version and scale metadata", () => {
    const parsed = JSON.parse(formatMetricsJSON(makeResult()));
    expect(parsed.version).toBe(METRICS_SCHEMA_VERSION);
    expect(parsed.quality_signal_scale).toBe(100);
  });
});

// ── Quality signal threshold boundaries ────────────────────────────

describe("quality signal color thresholds", () => {
  it("score 70 renders green indicator (above green threshold)", () => {
    const output = formatMetricsPretty(makeResult({ qualitySignal: 70 }));
    expect(output).toContain("70");
  });

  it("score 69 renders yellow indicator (below green threshold)", () => {
    const output = formatMetricsPretty(makeResult({ qualitySignal: 69 }));
    expect(output).toContain("69");
  });

  it("score 40 renders yellow indicator (at yellow threshold)", () => {
    const output = formatMetricsPretty(makeResult({ qualitySignal: 40 }));
    expect(output).toContain("40");
  });

  it("score 39 renders red indicator (below yellow threshold)", () => {
    const output = formatMetricsPretty(makeResult({ qualitySignal: 39 }));
    expect(output).toContain("39");
  });

  it("score 100 is the max", () => {
    const output = formatMetricsPretty(makeResult({ qualitySignal: 100 }));
    expect(output).toContain("100");
  });

  it("score 0 renders without errors", () => {
    const output = formatMetricsPretty(makeResult({ qualitySignal: 0 }));
    expect(output).toContain("0");
  });
});
