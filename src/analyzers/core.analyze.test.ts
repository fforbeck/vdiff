import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { MetricsResult } from "./metrics.js";

const completeMock = vi.hoisted(() => vi.fn());

const loadGraphContextMock = vi.hoisted(() =>
  vi.fn(
    async (
      _changedFiles: string[],
      _config: import("../config/store.js").VdiffConfig,
      _cliGraphPath?: string,
      _noGraph?: boolean,
    ) =>
      ({
        context: "",
        summary: null as import("../parsers/graph.js").GraphContext | null,
        truncated: false,
        staleCommits: undefined as number | undefined,
      }),
  ),
);

const computeMetricsMock = vi.hoisted(() =>
  vi.fn((_graphPath: string): MetricsResult => {
    throw new Error("no graph fixture");
  }),
);

const detectBehavioralChangesMock = vi.hoisted(() =>
  vi.fn(
    async (
      _diff: string,
      _stats: import("../output/types.js").DiffStats,
      _commitRef?: string,
    ): Promise<import("../output/types.js").BehavioralChange[]> => [],
  ),
);

const loadReviewPolicyMock = vi.hoisted(() =>
  vi.fn((): import("../config/policy.js").ReviewPolicy => ({
    caps: {},
    rulesText: "",
    rulesScoped: [],
    skipGlobal: [],
    skipScoped: [],
    severityText: "",
    warnings: [],
  })),
);

const getGlobalSkipsMock = vi.hoisted(() =>
  vi.fn(() => ({
    skipCategories: new Set<string>(),
    skipSections: new Set<string>(),
  })),
);

const applyScopedSkipsMock = vi.hoisted(() =>
  vi.fn(
    (
      inferences: import("../output/types.js").Inference[],
      _scopedSkips: import("../config/policy.js").ScopedSkip[],
      _warnings?: string[],
    ) => ({ filtered: inferences, suppressed: 0 }),
  ),
);

const applyScopedSectionSkipsMock = vi.hoisted(() =>
  vi.fn(
    (
      items: { file: string }[],
      _scopedSkips: import("../config/policy.js").ScopedSkip[],
      _section: string,
      _warnings?: string[],
    ) => ({ filtered: items, suppressed: 0 }),
  ),
);

vi.mock("../llm/client.js", () => ({
  createLLMClient: vi.fn(() => ({
    complete: completeMock,
    model: "claude-haiku-4-5-20251001",
    provider: "anthropic",
  })),
  detectProvider: vi.fn(() => "anthropic" as const),
}));

vi.mock("../parsers/ast.js", () => ({
  detectBehavioralChanges: (
    diff: string,
    stats: import("../output/types.js").DiffStats,
    commitRef?: string,
  ) => detectBehavioralChangesMock(diff, stats, commitRef),
  detectTestCoChanges: vi.fn(() => []),
  formatBehavioralChangesForLLM: vi.fn(() => ""),
}));

vi.mock("../parsers/graph.js", () => ({
  loadGraphContext: (
    changedFiles: string[],
    config: import("../config/store.js").VdiffConfig,
    cliGraphPath?: string,
    noGraph?: boolean,
  ) => loadGraphContextMock(changedFiles, config, cliGraphPath, noGraph),
}));

vi.mock("./metrics.js", () => ({
  computeMetrics: (graphPath: string) => computeMetricsMock(graphPath),
}));

const loadDocsMock = vi.hoisted(() =>
  vi.fn((paths: string[]) => paths.map((p) => ({ path: p, content: "# Spec\nRequirement one." }))),
);

vi.mock("../parsers/context.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../parsers/context.js")>();
  return {
    ...actual,
    loadDocs: loadDocsMock,
  };
});

vi.mock("../config/policy.js", () => ({
  loadReviewPolicy: () => loadReviewPolicyMock(),
  getGlobalSkips: () => getGlobalSkipsMock(),
  applyScopedSkips: (
    inferences: import("../output/types.js").Inference[],
    scopedSkips: import("../config/policy.js").ScopedSkip[],
    warnings?: string[],
  ) => applyScopedSkipsMock(inferences, scopedSkips, warnings),
  applyScopedSectionSkips: <T extends { file: string }>(
    items: T[],
    scopedSkips: import("../config/policy.js").ScopedSkip[],
    section: string,
    warnings?: string[],
  ) => applyScopedSectionSkipsMock(items, scopedSkips, section, warnings),
  getScopedRulesText: vi.fn(() => ""),
}));

import { analyze } from "./core.js";
import { hashDiff } from "../reviews/store.js";

const usage = {
  promptTokens: 10,
  completionTokens: 20,
  totalTokens: 30,
};

const stubMetrics = (): MetricsResult => ({
  qualitySignal: 50,
  modularity: { score: 0.5, raw: 1, detail: "t" },
  acyclicity: { score: 0.5, raw: 1, detail: "t" },
  depth: { score: 0.5, raw: 1, detail: "t" },
  equality: { score: 0.5, raw: 1, detail: "t" },
  graph: { files: 2, dependencies: 1, communities: 1 },
  hotspots: [],
  cycles: [],
  chain: [],
  graphPath: "graphify-out/graph.json",
});

function wrapFacts(summary = "Integration smoke summary") {
  return "```json\n" + JSON.stringify({
    summary,
    facts: [{ file: "a.ts", observation: "Handler updated" }],
  }) + "\n```";
}

function wrapRisks(inferences: unknown[], missingEvidence: unknown[] = []) {
  const body = JSON.stringify({ inferences, missingEvidence });
  return `<output>\n\`\`\`json\n${body}\n\`\`\`\n</output>`;
}

function wrapSynthesis() {
  return "```json\n" + JSON.stringify({
    checklist: [{ file: "a.ts", action: "Sanity-check auth path" }],
    reviewFocus: [{ priority: 1, file: "a.ts", lines: [1], reason: "Cross-check tokens" }],
  }) + "\n```";
}

function wrapSpecAlignments() {
  return "```json\n" + JSON.stringify({
    alignments: [
      { requirement: "Secure login", status: "implemented", evidence: "Guard added", file: "a.ts" },
    ],
  }) + "\n```";
}

function wrapVerify() {
  return "```json\n" + JSON.stringify({
    verifications: [{ index: 0, verified: true, reason: "Source confirms risk", sourceAvailable: true }],
  }) + "\n```";
}

const inferenceHigh = {
  severity: "high",
  confidence: "high",
  category: "security",
  file: "a.ts",
  lines: [1],
  claim: "Session fixation risk",
  evidence: "Cookie flags unset",
  confidenceReason: "Direct read",
};

function resetPolicyAndGraphMocks() {
  loadReviewPolicyMock.mockImplementation(() => ({
    caps: {},
    rulesText: "",
    rulesScoped: [],
    skipGlobal: [],
    skipScoped: [],
    severityText: "",
    warnings: [],
  }));
  getGlobalSkipsMock.mockImplementation(() => ({
    skipCategories: new Set<string>(),
    skipSections: new Set<string>(),
  }));
  applyScopedSkipsMock.mockImplementation((inferences, _scopedSkips, _warnings) => ({
    filtered: inferences,
    suppressed: 0,
  }));
  applyScopedSectionSkipsMock.mockImplementation((items, _scopedSkips, _section, _warnings) => ({
    filtered: items,
    suppressed: 0,
  }));
  loadGraphContextMock.mockImplementation(() =>
    Promise.resolve({
      context: "",
      summary: null,
      truncated: false,
      staleCommits: undefined,
    }),
  );
  computeMetricsMock.mockImplementation((_graphPath: string) => {
    throw new Error("no graph fixture");
  });
  detectBehavioralChangesMock.mockImplementation(() => Promise.resolve([]));
}

describe("analyze() integration smoke", () => {
  const origCwd = process.cwd();
  let tmpDir: string;

  const baseConfig = {
    llm: {
      apiKey: "sk-ant-integration-test",
      provider: "anthropic" as const,
      model: "claude-haiku-4-5-20251001",
      highModel: "claude-sonnet-4-5-20250929",
    },
  };

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "vdiff-core-analyze-"));
    process.chdir(tmpDir);
    completeMock.mockReset();
    loadDocsMock.mockClear();
    computeMetricsMock.mockClear();
    loadGraphContextMock.mockClear();
    resetPolicyAndGraphMocks();
  });

  afterEach(() => {
    process.chdir(origCwd);
    rmSync(tmpDir, { recursive: true, force: true });
  });

  const diffSample = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n";

  it("runs facts → risks → synthesis with mocked LLM", async () => {
    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "stop" as const, usage })
      .mockResolvedValueOnce({
        content: wrapRisks([inferenceHigh]),
        finishReason: "stop",
        usage,
      })
      .mockResolvedValueOnce({ content: wrapSynthesis(), finishReason: "stop", usage });

    const result = await analyze(diffSample, baseConfig, { fresh: true });

    expect(completeMock).toHaveBeenCalledTimes(3);
    expect(result.summary.description).toBe("Integration smoke summary");
    expect(result.facts).toHaveLength(1);
    expect(result.inferences[0]?.claim).toContain("Session");
    expect(result.checklist.length).toBeGreaterThan(0);
    expect(result.specAlignments).toBeUndefined();
    expect(result.tokenUsage?.totalTokens).toBe(90);
    expect(result.verdict?.mergeReady).toBeDefined();
    expect(result.tokenUsage?.estimatedCost).toBeGreaterThan(0);
  });

  it("runs spec alignment pass when docPaths are provided", async () => {
    completeMock
      .mockResolvedValueOnce({ content: wrapFacts("With spec context"), finishReason: "stop", usage })
      .mockResolvedValueOnce({ content: wrapSpecAlignments(), finishReason: "stop", usage })
      .mockResolvedValueOnce({
        content: wrapRisks([inferenceHigh]),
        finishReason: "stop",
        usage,
      })
      .mockResolvedValueOnce({ content: wrapSynthesis(), finishReason: "stop", usage });

    const result = await analyze(diffSample, baseConfig, {
      fresh: true,
      docPaths: ["requirements.md"],
    });

    expect(loadDocsMock).toHaveBeenCalledWith(["requirements.md"]);
    expect(completeMock).toHaveBeenCalledTimes(4);
    expect(result.specAlignments).toHaveLength(1);
  });

  it("runs verify pass when verify flag set and high findings exist", async () => {
    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "stop", usage })
      .mockResolvedValueOnce({
        content: wrapRisks([inferenceHigh]),
        finishReason: "stop",
        usage,
      })
      .mockResolvedValueOnce({ content: wrapVerify(), finishReason: "stop", usage })
      .mockResolvedValueOnce({ content: wrapSynthesis(), finishReason: "stop", usage });

    const result = await analyze(diffSample, baseConfig, { fresh: true, verify: true });

    expect(completeMock).toHaveBeenCalledTimes(4);
    expect(result.inferences[0]?.verified).toBe(true);
  });

  it("skips synthesis when risks return no findings", async () => {
    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "stop", usage })
      .mockResolvedValueOnce({
        content: wrapRisks([], []),
        finishReason: "stop",
        usage,
      });

    const result = await analyze(diffSample, baseConfig, { fresh: true });

    expect(completeMock).toHaveBeenCalledTimes(2);
    expect(result.inferences).toHaveLength(0);
    expect(result.checklist).toHaveLength(0);
  });

  it("maps LLM timeout to friendly error", async () => {
    completeMock.mockRejectedValueOnce(new Error("ETIMEDOUT connection"));

    await expect(analyze(diffSample, baseConfig, { fresh: true })).rejects.toThrow(/timed out/i);
  });

  it("logs truncation warning when finishReason is length", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "length", usage })
      .mockResolvedValueOnce({
        content: wrapRisks([inferenceHigh]),
        finishReason: "stop",
        usage,
      })
      .mockResolvedValueOnce({ content: wrapSynthesis(), finishReason: "stop", usage });

    await analyze(diffSample, baseConfig, { fresh: true });

    expect(errSpy.mock.calls.some((c) => String(c[0]).includes("truncated"))).toBe(true);
    errSpy.mockRestore();
  });

  it("continues when spec alignment LLM fails", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "stop", usage })
      .mockRejectedValueOnce(new Error("spec pass failed"))
      .mockResolvedValueOnce({
        content: wrapRisks([inferenceHigh]),
        finishReason: "stop",
        usage,
      })
      .mockResolvedValueOnce({ content: wrapSynthesis(), finishReason: "stop", usage });

    const result = await analyze(diffSample, baseConfig, {
      fresh: true,
      docPaths: ["s.md"],
    });

    expect(result.specAlignments).toBeUndefined();
    expect(errSpy.mock.calls.some((c) => String(c[0]).includes("Spec alignment"))).toBe(true);
    errSpy.mockRestore();
  });

  it("does not call computeMetrics when noGraph is true", async () => {
    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "stop", usage })
      .mockResolvedValueOnce({ content: wrapRisks([], []), finishReason: "stop", usage });

    await analyze(diffSample, baseConfig, { fresh: true, noGraph: true });

    expect(computeMetricsMock).not.toHaveBeenCalled();
  });

  it("attaches structuralMetrics when computeMetrics succeeds", async () => {
    computeMetricsMock.mockImplementation(() => stubMetrics());

    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "stop", usage })
      .mockResolvedValueOnce({ content: wrapRisks([], []), finishReason: "stop", usage });

    const result = await analyze(diffSample, baseConfig, { fresh: true });

    expect(result.structuralMetrics?.qualitySignal).toBe(50);
    expect(computeMetricsMock).toHaveBeenCalled();
  });

  it("logs graph context truncation when loadGraphContext reports truncated", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    loadGraphContextMock.mockResolvedValue({
      context: "x".repeat(100),
      summary: null,
      truncated: true,
      staleCommits: undefined,
    });

    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "stop", usage })
      .mockResolvedValueOnce({ content: wrapRisks([], []), finishReason: "stop", usage });

    await analyze(diffSample, baseConfig, { fresh: true });

    expect(errSpy.mock.calls.some((c) => String(c.join(" ")).includes("Graph context truncated"))).toBe(true);
    errSpy.mockRestore();
  });

  it("sets graphContext and graphStaleCommits from loadGraphContext summary", async () => {
    const summary = {
      files: [
        {
          file: "a.ts",
          nodeId: "n1",
          degree: 1,
          community: 0,
          isGodNode: false,
          dependents: [] as string[],
          dependencies: [] as string[],
        },
      ],
      communitiesCrossed: 1,
      godNodesAffected: 0,
      totalDependents: 0,
    };
    loadGraphContextMock.mockResolvedValue({
      context: "## Graph\n",
      summary,
      truncated: false,
      staleCommits: 3,
    });

    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "stop", usage })
      .mockResolvedValueOnce({ content: wrapRisks([], []), finishReason: "stop", usage });

    const result = await analyze(diffSample, baseConfig, { fresh: true });

    expect(result.graphContext).toEqual(summary);
    expect(result.graphStaleCommits).toBe(3);
  });

  it("logs behavioral AST hint when debug and structural changes exist", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    detectBehavioralChangesMock.mockResolvedValue([
      { type: "export_added", file: "a.ts", detail: "New export" },
    ]);

    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "stop", usage })
      .mockResolvedValueOnce({ content: wrapRisks([], []), finishReason: "stop", usage });

    await analyze(diffSample, baseConfig, { fresh: true, debug: true });

    expect(errSpy.mock.calls.some((c) => String(c.join(" ")).includes("Behavioral changes"))).toBe(true);
    errSpy.mockRestore();
  });

  it("prints policy warnings from loadReviewPolicy", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    loadReviewPolicyMock.mockImplementation(() => ({
      caps: {},
      rulesText: "",
      rulesScoped: [],
      skipGlobal: [],
      skipScoped: [],
      severityText: "",
      warnings: ["Unknown skip in rules file"],
    }));

    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "stop", usage })
      .mockResolvedValueOnce({ content: wrapRisks([], []), finishReason: "stop", usage });

    await analyze(diffSample, baseConfig, { fresh: true });

    expect(errSpy.mock.calls.some((c) => String(c[0]).includes("Unknown skip"))).toBe(true);
    errSpy.mockRestore();
  });

  it("suppresses inferences matching global skip category", async () => {
    getGlobalSkipsMock.mockImplementation(() => ({
      skipCategories: new Set(["security"]),
      skipSections: new Set<string>(),
    }));

    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "stop", usage })
      .mockResolvedValueOnce({
        content: wrapRisks([inferenceHigh]),
        finishReason: "stop",
        usage,
      })
      .mockResolvedValueOnce({ content: wrapSynthesis(), finishReason: "stop", usage });

    const result = await analyze(diffSample, baseConfig, { fresh: true });

    expect(result.inferences).toHaveLength(0);
  });

  it("clears facts when skipSections includes facts", async () => {
    getGlobalSkipsMock.mockImplementation(() => ({
      skipCategories: new Set<string>(),
      skipSections: new Set(["facts"]),
    }));

    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "stop", usage })
      .mockResolvedValueOnce({ content: wrapRisks([], []), finishReason: "stop", usage });

    const result = await analyze(diffSample, baseConfig, { fresh: true });

    expect(result.facts).toHaveLength(0);
  });

  it("applies scoped skip suppression", async () => {
    loadReviewPolicyMock.mockImplementation(() => ({
      caps: {},
      rulesText: "",
      rulesScoped: [],
      skipGlobal: [],
      skipScoped: [
        { globs: ["*.ts"], directives: [{ type: "category" as const, value: "security" }] },
      ],
      severityText: "",
      warnings: [],
    }));
    applyScopedSkipsMock.mockImplementation(() => ({
      filtered: [],
      suppressed: 2,
    }));

    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "stop", usage })
      .mockResolvedValueOnce({
        content: wrapRisks([inferenceHigh]),
        finishReason: "stop",
        usage,
      })
      .mockResolvedValueOnce({ content: wrapSynthesis(), finishReason: "stop", usage });

    const result = await analyze(diffSample, baseConfig, { fresh: true });

    expect(result.inferences).toHaveLength(0);
    expect(applyScopedSkipsMock).toHaveBeenCalled();
  });

  it("emits debug summary line when debug and tokenUsage present", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const summary = {
      files: [
        {
          file: "a.ts",
          nodeId: "n1",
          degree: 1,
          community: null,
          isGodNode: false,
          dependents: [] as string[],
          dependencies: [] as string[],
        },
      ],
      communitiesCrossed: 0,
      godNodesAffected: 0,
      totalDependents: 0,
    };
    loadGraphContextMock.mockResolvedValue({
      context: "",
      summary,
      truncated: false,
      staleCommits: undefined,
    });

    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "stop", usage })
      .mockResolvedValueOnce({
        content: wrapRisks([inferenceHigh]),
        finishReason: "stop",
        usage,
      })
      .mockResolvedValueOnce({ content: wrapSynthesis(), finishReason: "stop", usage });

    await analyze(diffSample, baseConfig, { fresh: true, debug: true });

    expect(errSpy.mock.calls.some((c) => String(c.join(" ")).includes("tokens in"))).toBe(true);
    expect(errSpy.mock.calls.some((c) => String(c.join(" ")).includes("graph loaded"))).toBe(true);
    errSpy.mockRestore();
  });

  it("reconciles registry when fresh is false (writes under cwd .vdiff)", async () => {
    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "stop", usage })
      .mockResolvedValueOnce({
        content: wrapRisks([inferenceHigh]),
        finishReason: "stop",
        usage,
      })
      .mockResolvedValueOnce({ content: wrapSynthesis(), finishReason: "stop", usage });

    const result = await analyze(diffSample, baseConfig, {});

    expect(result.findingDelta).toBeDefined();
    const regPath = join(tmpDir, ".vdiff", "reviews", "registry.json");
    expect(existsSync(regPath)).toBe(true);
  });

  it("sameDiff re-run computes read-only delta without saving new session", async () => {
    mkdirSync(join(tmpDir, ".vdiff", "reviews"), { recursive: true });
    const diffHash = hashDiff(diffSample);
    const registry = {
      version: 1 as const,
      sessions: [
        {
          id: "s_old",
          timestamp: new Date().toISOString(),
          diffHash: "other-hash",
          diffScope: "staged",
          files: ["a.ts"],
        },
        {
          id: "s_same",
          timestamp: new Date().toISOString(),
          diffHash,
          diffScope: "staged",
          files: ["a.ts"],
        },
      ],
      findings: [],
      nextId: 1,
    };
    writeFileSync(join(tmpDir, ".vdiff", "reviews", "registry.json"), JSON.stringify(registry));

    completeMock
      .mockResolvedValueOnce({ content: wrapFacts(), finishReason: "stop", usage })
      .mockResolvedValueOnce({
        content: wrapRisks([inferenceHigh]),
        finishReason: "stop",
        usage,
      })
      .mockResolvedValueOnce({ content: wrapSynthesis(), finishReason: "stop", usage });

    const result = await analyze(diffSample, baseConfig, {});

    expect(result.findingDelta?.priorSessionTimestamp).toBe(registry.sessions[0].timestamp);
  });
});
