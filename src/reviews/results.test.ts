import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import type { AnalysisResult } from "../output/types/result.js";
import {
  saveResult,
  loadResult,
  listResults,
  findResultByDiffHash,
} from "./results.js";

const RESULTS_REL = join(".vdiff", "reviews", "results");

function minimalResult(overrides: Partial<AnalysisResult> = {}): AnalysisResult {
  return {
    summary: {
      description: "Test summary for listing",
      filesChanged: 2,
      linesAdded: 5,
      linesRemoved: 1,
    },
    facts: [],
    inferences: [],
    missingEvidence: [],
    checklist: [],
    reviewFocus: [],
    verdict: { mergeReady: "caution", riskScore: 3, keyRisks: ["x"], cautionReasons: [], actions: [] },
    tokenUsage: { promptTokens: 1, completionTokens: 2, totalTokens: 3, model: "test-model" },
    runMeta: { elapsedMs: 100, diffMode: "staged", diffHash: "hash-abc" },
    ...overrides,
  };
}

describe("results storage", () => {
  const origCwd = process.cwd();
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "vdiff-results-"));
    process.chdir(tmpDir);
  });

  afterEach(() => {
    process.chdir(origCwd);
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("saveResult writes JSON and returns path under .vdiff/reviews/results", () => {
    const savedPath = saveResult(minimalResult(), 10);
    expect(savedPath.replace(/\\/g, "/")).toMatch(/\.vdiff\/reviews\/results\/.*\.json$/);
    expect(existsSync(resolve(savedPath))).toBe(true);
  });

  it("loadResult returns newest file at index 0", () => {
    saveResult(minimalResult({ summary: { description: "first", filesChanged: 1, linesAdded: 1, linesRemoved: 0 } }), 10);
    saveResult(minimalResult({ summary: { description: "second", filesChanged: 2, linesAdded: 2, linesRemoved: 0 } }), 10);

    const loaded = loadResult(0);
    expect(loaded).not.toBeNull();
    expect(loaded!.result.summary.description).toBe("second");
  });

  it("loadResult returns null for out-of-range index", () => {
    expect(loadResult(0)).toBeNull();
    saveResult(minimalResult(), 10);
    expect(loadResult(5)).toBeNull();
    expect(loadResult(-1)).toBeNull();
  });

  it("loadResult returns null for invalid JSON", () => {
    mkdirSync(RESULTS_REL, { recursive: true });
    writeFileSync(join(RESULTS_REL, "2026-01-01T00-00-00-000Z.json"), "{not json", "utf-8");
    expect(loadResult(0)).toBeNull();
  });

  it("pruneResults removes older files beyond historyLimit", () => {
    saveResult(minimalResult({ runMeta: { diffHash: "a" } }), 2);
    saveResult(minimalResult({ runMeta: { diffHash: "b" } }), 2);
    saveResult(minimalResult({ runMeta: { diffHash: "c" } }), 2);

    const dir = join(tmpDir, RESULTS_REL);
    const jsonFiles = () => readdirSync(dir).filter((f: string) => f.endsWith(".json"));
    expect(jsonFiles().length).toBeLessThanOrEqual(2);
  });

  it("listResults maps summary, verdict, findings counts, and meta", () => {
    saveResult(
      minimalResult({
        summary: { description: "Hello world description text", filesChanged: 3, linesAdded: 4, linesRemoved: 2 },
        inferences: [
          { severity: "high", confidence: "high", category: "security", file: "f.ts", lines: [1], claim: "c", evidence: "e", confidenceReason: "r" },
          { severity: "medium", confidence: "medium", category: "logic", file: "g.ts", lines: [2], claim: "c2", evidence: "e2", confidenceReason: "r2" },
          { severity: "low", confidence: "low", category: "test", file: "h.ts", lines: [3], claim: "c3", evidence: "e3", confidenceReason: "r3" },
        ],
      }),
      10
    );

    const rows = listResults();
    expect(rows).toHaveLength(1);
    expect(rows[0].filesChanged).toBe(3);
    expect(rows[0].verdict).toBe("caution");
    expect(rows[0].findingsHigh).toBe(1);
    expect(rows[0].findingsMedium).toBe(1);
    expect(rows[0].findingsLow).toBe(1);
    expect(rows[0].model).toBe("test-model");
    expect(rows[0].diffMode).toBe("staged");
    expect(rows[0].summary.length).toBeLessThanOrEqual(60);
  });

  it("listResults uses fallback row for unreadable file", () => {
    mkdirSync(RESULTS_REL, { recursive: true });
    writeFileSync(join(RESULTS_REL, "2026-02-02T12-00-00-000Z.json"), "{broken", "utf-8");

    const rows = listResults();
    expect(rows).toHaveLength(1);
    expect(rows[0].summary).toBe("(unreadable)");
    expect(rows[0].filesChanged).toBe(0);
  });

  it("findResultByDiffHash returns matching stored result", () => {
    saveResult(minimalResult({ runMeta: { diffHash: "wanted-hash" } }), 10);
    saveResult(minimalResult({ runMeta: { diffHash: "other" } }), 10);

    const found = findResultByDiffHash("wanted-hash");
    expect(found).not.toBeNull();
    expect(found!.result.runMeta?.diffHash).toBe("wanted-hash");
  });

  it("findResultByDiffHash returns null when no match", () => {
    saveResult(minimalResult({ runMeta: { diffHash: "only" } }), 10);
    expect(findResultByDiffHash("missing")).toBeNull();
  });

  it("saveResult adds numeric suffix when timestamp filename already exists", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2030-06-01T12:00:00.000Z"));
    try {
      saveResult(minimalResult({ summary: { description: "first", filesChanged: 1, linesAdded: 1, linesRemoved: 0 } }), 10);
      saveResult(minimalResult({ summary: { description: "second", filesChanged: 1, linesAdded: 1, linesRemoved: 0 } }), 10);
      const names = readdirSync(join(tmpDir, RESULTS_REL)).filter((f) => f.endsWith(".json"));
      expect(names.length).toBe(2);
      expect(names.some((n) => /-\d+\.json$/.test(n))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
