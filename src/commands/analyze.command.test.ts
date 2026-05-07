import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { AnalysisResult } from "../output/types/result.js";
import type { StoredResult } from "../reviews/results.js";

const h = vi.hoisted(() => ({
  getConfig: vi.fn(),
  getDiff: vi.fn(),
  analyze: vi.fn(),
  formatOutput: vi.fn(() => "FORMATTED"),
  findResultByDiffHash: vi.fn((_hash: string): StoredResult | null => null),
  saveResult: vi.fn(),
  filterDiffByPath: vi.fn((d: string) => d),
  recordUsage: vi.fn(() => Promise.resolve()),
  promptFeedback: vi.fn(() => Promise.resolve(-1 as const)),
  loadReviewPolicy: vi.fn(() => ({ caps: {} })),
}));

vi.mock("../config/store.js", () => ({ getConfig: h.getConfig }));

vi.mock("../parsers/diff.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../parsers/diff.js")>();
  return { ...actual, getDiff: h.getDiff };
});

vi.mock("../parsers/context.js", () => ({ filterDiffByPath: h.filterDiffByPath }));
vi.mock("../analyzers/core.js", () => ({ analyze: h.analyze }));
vi.mock("../output/formatter.js", () => ({ formatOutput: h.formatOutput }));
vi.mock("../reviews/results.js", () => ({
  saveResult: h.saveResult,
  findResultByDiffHash: h.findResultByDiffHash,
}));
vi.mock("../config/policy.js", () => ({ loadReviewPolicy: h.loadReviewPolicy }));
vi.mock("../infra/telemetry.js", () => ({
  recordUsage: h.recordUsage,
  promptFeedback: h.promptFeedback,
  resolveUsageSource: () => "cli" as const,
}));

import { analyzeCommand } from "./analyze.js";

function baseAnalysis(overrides: Partial<AnalysisResult> = {}): AnalysisResult {
  return {
    summary: { description: "ok", filesChanged: 1, linesAdded: 1, linesRemoved: 0 },
    facts: [],
    inferences: [],
    missingEvidence: [],
    checklist: [],
    reviewFocus: [],
    verdict: { mergeReady: "ready", riskScore: 0, keyRisks: [], cautionReasons: [], actions: [] },
    ...overrides,
  };
}

const defaultOpts = { format: "json" as const };

describe("analyzeCommand", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.getConfig.mockReturnValue({
      llm: { apiKey: "sk-ant-test", provider: "anthropic" },
    });
    h.getDiff.mockResolvedValue({ diff: "diff --git a/f b/f\n", resolvedMode: "unstaged" });
    h.analyze.mockResolvedValue(baseAnalysis());
    h.findResultByDiffHash.mockReturnValue(null);
  });

  afterEach(() => {
    process.exitCode = 0;
  });

  it("exits with code 1 when no API key is configured", async () => {
    h.getConfig.mockReturnValue({ llm: { provider: "anthropic" } });
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    await analyzeCommand({ ...defaultOpts, format: "pretty" });

    expect(exit).toHaveBeenCalledWith(1);
    expect(err.mock.calls[0]?.[0]).toMatch(/No LLM API key/);
    exit.mockRestore();
    err.mockRestore();
  });

  it("prints guidance and returns when diff is empty (unstaged mode)", async () => {
    h.getDiff.mockResolvedValue({ diff: "  \n", resolvedMode: "unstaged" });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await analyzeCommand({ ...defaultOpts, format: "pretty" });

    expect(h.analyze).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("No staged or unstaged changes"));
    log.mockRestore();
  });

  it("uses stdinData without calling getDiff", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await analyzeCommand({
      ...defaultOpts,
      format: "json",
      stdinData: "diff --git a/x b/x\n",
    });

    expect(h.getDiff).not.toHaveBeenCalled();
    expect(h.analyze).toHaveBeenCalled();
    log.mockRestore();
  });

  it("--dry-run prints JSON and skips analyze without an API key", async () => {
    h.getConfig.mockReturnValue({ llm: { provider: "anthropic" } });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await analyzeCommand({
      ...defaultOpts,
      format: "json",
      dryRun: true,
    });

    expect(h.analyze).not.toHaveBeenCalled();
    const payload = JSON.parse(String(log.mock.calls[0]?.[0]));
    expect(payload.dryRun).toBe(true);
    expect(payload.diffMode).toBe("unstaged");
    log.mockRestore();
  });

  it("--dry-run does not persist results or call analyze when key configured", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await analyzeCommand({
      ...defaultOpts,
      format: "json",
      dryRun: true,
    });

    expect(h.analyze).not.toHaveBeenCalled();
    expect(h.saveResult).not.toHaveBeenCalled();
    expect(JSON.parse(String(log.mock.calls[0]?.[0])).wouldCallLlm).toBe(true);
    log.mockRestore();
  });

  it("runs analyze, logs formatted output, and saves result", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await analyzeCommand({ ...defaultOpts, format: "json" });

    expect(h.analyze).toHaveBeenCalled();
    expect(h.formatOutput).toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("FORMATTED");
    expect(h.saveResult).toHaveBeenCalled();
    expect(h.recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({ command: "analyze", cached: false, feedback: -1 }),
    );
    log.mockRestore();
  });

  it("serves cache when findResultByDiffHash matches and options match", async () => {
    const cached: AnalysisResult = {
      ...baseAnalysis(),
      runMeta: {
        specPaths: undefined,
        graphPath: undefined,
        thinkingLevel: "low",
        includeContext: false,
        diffHash: "will-be-replaced",
      },
    };
    h.findResultByDiffHash.mockReturnValue({
      timestamp: new Date().toISOString(),
      filename: "x.json",
      result: cached,
    });

    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await analyzeCommand({ ...defaultOpts, format: "json" });

    expect(h.analyze).not.toHaveBeenCalled();
    expect(h.formatOutput).toHaveBeenCalled();
    expect(log.mock.calls.some((c) => String(c[0]).includes("cached"))).toBe(true);
    expect(h.recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "analyze",
        cached: true,
        feedback: -1,
      }),
    );
    log.mockRestore();
  });

  it("sets exitCode 1 when verdict is not_ready", async () => {
    h.analyze.mockResolvedValue(
      baseAnalysis({ verdict: { mergeReady: "not_ready", riskScore: 9, keyRisks: ["x"], cautionReasons: [], actions: [] } })
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await analyzeCommand({ ...defaultOpts, format: "json" });

    expect(process.exitCode).toBe(1);
    log.mockRestore();
  });

  it("leaves exitCode 0 when verdict is ready", async () => {
    h.analyze.mockResolvedValue(
      baseAnalysis({ verdict: { mergeReady: "ready", riskScore: 5, keyRisks: [], cautionReasons: [], actions: [] } })
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await analyzeCommand({ ...defaultOpts, format: "json" });

    expect(process.exitCode).toBe(0);
    log.mockRestore();
  });

  it("leaves exitCode 0 when verdict is caution without --strict", async () => {
    h.analyze.mockResolvedValue(
      baseAnalysis({
        verdict: { mergeReady: "caution", riskScore: 6, keyRisks: [], cautionReasons: ["review"], actions: [] },
      })
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await analyzeCommand({ ...defaultOpts, format: "json", strict: false });

    expect(process.exitCode).toBe(0);
    log.mockRestore();
  });

  it("sets exitCode 1 when verdict is caution with --strict", async () => {
    h.analyze.mockResolvedValue(
      baseAnalysis({
        verdict: { mergeReady: "caution", riskScore: 6, keyRisks: [], cautionReasons: ["review"], actions: [] },
      })
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await analyzeCommand({ ...defaultOpts, format: "json", strict: true });

    expect(process.exitCode).toBe(1);
    log.mockRestore();
  });

  it("cached replay sets exitCode 1 for not_ready", async () => {
    const cached = {
      ...baseAnalysis({ verdict: { mergeReady: "not_ready", riskScore: 10, keyRisks: ["x"], cautionReasons: [], actions: [] } }),
      runMeta: {
        specPaths: undefined,
        graphPath: undefined,
        thinkingLevel: "low" as const,
        includeContext: false,
      },
    };
    h.findResultByDiffHash.mockReturnValue({
      timestamp: new Date().toISOString(),
      filename: "x.json",
      result: cached,
    });

    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await analyzeCommand({ ...defaultOpts, format: "json" });

    expect(h.analyze).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    log.mockRestore();
  });

  it("cached replay leaves exitCode 0 for caution without --strict", async () => {
    const cached = {
      ...baseAnalysis({
        verdict: { mergeReady: "caution", riskScore: 4, keyRisks: [], cautionReasons: [], actions: [] },
      }),
      runMeta: {
        specPaths: undefined,
        graphPath: undefined,
        thinkingLevel: "low" as const,
        includeContext: false,
      },
    };
    h.findResultByDiffHash.mockReturnValue({
      timestamp: new Date().toISOString(),
      filename: "x.json",
      result: cached,
    });

    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await analyzeCommand({ ...defaultOpts, format: "json" });

    expect(process.exitCode).toBe(0);
    log.mockRestore();
  });

  it("cached replay sets exitCode 1 for caution with --strict", async () => {
    const cached = {
      ...baseAnalysis({
        verdict: { mergeReady: "caution", riskScore: 4, keyRisks: [], cautionReasons: [], actions: [] },
      }),
      runMeta: {
        specPaths: undefined,
        graphPath: undefined,
        thinkingLevel: "low" as const,
        includeContext: false,
      },
    };
    h.findResultByDiffHash.mockReturnValue({
      timestamp: new Date().toISOString(),
      filename: "x.json",
      result: cached,
    });

    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await analyzeCommand({ ...defaultOpts, format: "json", strict: true });

    expect(process.exitCode).toBe(1);
    log.mockRestore();
  });

  it("--dry-run leaves exitCode 0 when API key is configured", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await analyzeCommand({ ...defaultOpts, format: "json", dryRun: true });

    expect(process.exitCode).toBe(0);
    log.mockRestore();
  });

  it("leaves exitCode 0 when diff is empty", async () => {
    h.getDiff.mockResolvedValue({ diff: "", resolvedMode: "staged" });

    await analyzeCommand({ ...defaultOpts, format: "json", staged: true });

    expect(process.exitCode).toBe(0);
  });

  it("applies filterDiffByPath before empty check", async () => {
    h.filterDiffByPath.mockReturnValue("");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await analyzeCommand({ ...defaultOpts, format: "pretty", path: "*.ts" });

    expect(h.filterDiffByPath).toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/No changes matching pattern/));
    log.mockRestore();
  });
});
