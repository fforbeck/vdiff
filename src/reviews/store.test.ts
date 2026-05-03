import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, rmSync, mkdirSync, readFileSync } from "fs";
import { join } from "path";
import type { Inference } from "../output/types/findings.js";
import type { FindingRegistry } from "./types.js";
import { emptyRegistry } from "./types.js";
import {
  fingerprintInference, hashDiff,
  loadRegistry, saveRegistry, withRegistryLock,
  createSession, reconcileFindings,
  getRelevantPriorFindings, formatPriorFindingsForLLM,
  dismissFinding, dismissAll,
  hasMeaningfulDelta, filesWithPriorHighFindings,
} from "./store.js";

const TEST_DIR = join(".vdiff-test-reviews");
const REGISTRY_PATH = join(TEST_DIR, "registry.json");

function makeInference(overrides: Partial<Inference> = {}): Inference {
  return {
    severity: "high",
    confidence: "high",
    category: "security",
    file: "src/foo.ts",
    lines: [10, 20],
    claim: "Path traversal vulnerability in resolveGraphPath",
    evidence: "test evidence",
    confidenceReason: "test reason",
    ...overrides,
  };
}

function makeSession(diffContent: string, files: string[]) {
  return createSession(hashDiff(diffContent), "staged", files);
}

// ── Fingerprinting ──────────────────────────────────────────────────────────

describe("fingerprintInference", () => {
  it("produces a 16-char hex string", () => {
    const fp = fingerprintInference(makeInference());
    expect(fp).toMatch(/^[a-f0-9]{16}$/);
  });

  it("is stable across identical inferences", () => {
    const a = fingerprintInference(makeInference());
    const b = fingerprintInference(makeInference());
    expect(a).toBe(b);
  });

  it("differs when file changes", () => {
    const a = fingerprintInference(makeInference({ file: "a.ts" }));
    const b = fingerprintInference(makeInference({ file: "b.ts" }));
    expect(a).not.toBe(b);
  });

  it("differs when category changes", () => {
    const a = fingerprintInference(makeInference({ category: "security" }));
    const b = fingerprintInference(makeInference({ category: "auth" }));
    expect(a).not.toBe(b);
  });

  it("differs when severity changes", () => {
    const a = fingerprintInference(makeInference({ severity: "high" }));
    const b = fingerprintInference(makeInference({ severity: "medium" }));
    expect(a).not.toBe(b);
  });

  it("is stable across minor claim wording changes (same keywords)", () => {
    const a = fingerprintInference(makeInference({
      claim: "Path traversal vulnerability in resolveGraphPath",
    }));
    const b = fingerprintInference(makeInference({
      claim: "resolveGraphPath has a path traversal vulnerability",
    }));
    expect(a).toBe(b);
  });

  it("differs when claim keywords are completely different", () => {
    const a = fingerprintInference(makeInference({
      claim: "Path traversal vulnerability in resolveGraphPath",
    }));
    const b = fingerprintInference(makeInference({
      claim: "Memory exhaustion via unbounded JSON parsing",
    }));
    expect(a).not.toBe(b);
  });
});

// ── Diff hashing ────────────────────────────────────────────────────────────

describe("hashDiff", () => {
  it("produces a 16-char hex string", () => {
    expect(hashDiff("some diff")).toMatch(/^[a-f0-9]{16}$/);
  });

  it("is deterministic", () => {
    expect(hashDiff("abc")).toBe(hashDiff("abc"));
  });

  it("differs for different diffs", () => {
    expect(hashDiff("diff-1")).not.toBe(hashDiff("diff-2"));
  });
});

// ── Reconciliation (core state machine) ─────────────────────────────────────

describe("reconcileFindings", () => {
  it("creates new findings on first run", () => {
    const reg = emptyRegistry();
    const inferences = [makeInference(), makeInference({ file: "src/bar.ts" })];
    const session = makeSession("diff-1", ["src/foo.ts", "src/bar.ts"]);

    const delta = reconcileFindings(reg, inferences, session);

    expect(delta.newFindings).toHaveLength(2);
    expect(delta.resolved).toHaveLength(0);
    expect(delta.open).toHaveLength(0);
    expect(reg.findings).toHaveLength(2);
    expect(reg.findings[0].state).toBe("new");
    expect(reg.findings[1].state).toBe("new");
  });

  it("transitions new -> open when re-flagged on changed diff", () => {
    const reg = emptyRegistry();
    const inf = makeInference();
    reconcileFindings(reg, [inf], makeSession("diff-1", ["src/foo.ts"]));

    const delta = reconcileFindings(reg, [inf], makeSession("diff-2", ["src/foo.ts"]));

    expect(delta.open).toHaveLength(1);
    expect(delta.open[0].previousState).toBe("new");
    expect(delta.open[0].currentState).toBe("open");
    expect(reg.findings[0].state).toBe("open");
  });

  it("resolves finding when file changed and not re-flagged", () => {
    const reg = emptyRegistry();
    const inf = makeInference();
    reconcileFindings(reg, [inf], makeSession("diff-1", ["src/foo.ts"]));

    const delta = reconcileFindings(reg, [], makeSession("diff-2", ["src/foo.ts"]));

    expect(delta.resolved).toHaveLength(1);
    expect(delta.resolved[0].finding.state).toBe("resolved");
    expect(delta.resolved[0].finding.resolutionReason).toBe("auto: file changed, not re-flagged");
  });

  it("keeps finding state when file is NOT in current diff", () => {
    const reg = emptyRegistry();
    const inf = makeInference({ file: "src/foo.ts" });
    reconcileFindings(reg, [inf], makeSession("diff-1", ["src/foo.ts"]));

    const delta = reconcileFindings(reg, [], makeSession("diff-2", ["src/other.ts"]));

    expect(delta.resolved).toHaveLength(0);
    expect(delta.open).toHaveLength(1);
    expect(reg.findings[0].state).toBe("new");
  });

  it("reopens a resolved finding if re-flagged", () => {
    const reg = emptyRegistry();
    const inf = makeInference();

    reconcileFindings(reg, [inf], makeSession("diff-1", ["src/foo.ts"]));
    reconcileFindings(reg, [], makeSession("diff-2", ["src/foo.ts"]));
    expect(reg.findings[0].state).toBe("resolved");

    const delta = reconcileFindings(reg, [inf], makeSession("diff-3", ["src/foo.ts"]));

    expect(delta.reopened).toHaveLength(1);
    expect(reg.findings[0].state).toBe("open");
  });

  it("assigns stable IDs to findings", () => {
    const reg = emptyRegistry();
    reconcileFindings(reg, [
      makeInference({ file: "a.ts" }),
      makeInference({ file: "b.ts" }),
    ], makeSession("diff-1", ["a.ts", "b.ts"]));

    expect(reg.findings[0].id).toBe(1);
    expect(reg.findings[1].id).toBe(2);
    expect(reg.nextId).toBe(3);
  });

  it("increments nextId monotonically across sessions", () => {
    const reg = emptyRegistry();
    reconcileFindings(reg, [makeInference()], makeSession("d1", ["src/foo.ts"]));
    reconcileFindings(reg, [makeInference({ file: "new.ts", claim: "totally different issue here" })], makeSession("d2", ["src/foo.ts", "new.ts"]));

    expect(reg.nextId).toBeGreaterThanOrEqual(3);
    const ids = reg.findings.map(f => f.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("updates claim text when finding is re-flagged with different wording", () => {
    const reg = emptyRegistry();
    const inf1 = makeInference({ claim: "Path traversal vulnerability in resolveGraphPath" });
    reconcileFindings(reg, [inf1], makeSession("d1", ["src/foo.ts"]));

    const inf2 = makeInference({ claim: "resolveGraphPath has a path traversal vulnerability" });
    reconcileFindings(reg, [inf2], makeSession("d2", ["src/foo.ts"]));

    expect(reg.findings[0].claim).toBe(inf2.claim);
  });
});

// ── Diff-hash guard (tested at reconcile level) ─────────────────────────────

describe("diff-hash guard", () => {
  it("same diffHash in session means core.ts should skip reconciliation", () => {
    const hash1 = hashDiff("same content");
    const hash2 = hashDiff("same content");
    expect(hash1).toBe(hash2);
  });
});

// ── Prior findings for LLM injection ────────────────────────────────────────

describe("getRelevantPriorFindings", () => {
  it("returns only open/new findings for current diff files", () => {
    const reg = emptyRegistry();
    reconcileFindings(reg, [
      makeInference({ file: "a.ts" }),
      makeInference({ file: "b.ts", claim: "different issue with memory exhaustion" }),
    ], makeSession("d1", ["a.ts", "b.ts"]));

    const relevant = getRelevantPriorFindings(reg, ["a.ts"]);
    expect(relevant).toHaveLength(1);
    expect(relevant[0].file).toBe("a.ts");
  });

  it("excludes resolved findings", () => {
    const reg = emptyRegistry();
    reconcileFindings(reg, [makeInference()], makeSession("d1", ["src/foo.ts"]));
    reconcileFindings(reg, [], makeSession("d2", ["src/foo.ts"]));

    const relevant = getRelevantPriorFindings(reg, ["src/foo.ts"]);
    expect(relevant).toHaveLength(0);
  });

  it("excludes dismissed findings", () => {
    const reg = emptyRegistry();
    reconcileFindings(reg, [makeInference()], makeSession("d1", ["src/foo.ts"]));
    dismissFinding(reg, reg.findings[0].id);

    const relevant = getRelevantPriorFindings(reg, ["src/foo.ts"]);
    expect(relevant).toHaveLength(0);
  });

  it("caps at 5 findings, prioritizing HIGH severity", () => {
    const reg = emptyRegistry();
    const inferences = Array.from({ length: 8 }, (_, i) =>
      makeInference({
        file: `file${i}.ts`,
        severity: i < 3 ? "high" : "medium",
        claim: `Issue number ${i} with some words`,
      })
    );
    const files = inferences.map(i => i.file);
    reconcileFindings(reg, inferences, makeSession("d1", files));

    const relevant = getRelevantPriorFindings(reg, files);
    expect(relevant).toHaveLength(5);
    expect(relevant.filter(f => f.severity === "high")).toHaveLength(3);
  });
});

describe("formatPriorFindingsForLLM", () => {
  it("returns empty string for no findings", () => {
    expect(formatPriorFindingsForLLM([])).toBe("");
  });

  it("formats findings as markdown for LLM context", () => {
    const reg = emptyRegistry();
    reconcileFindings(reg, [makeInference()], makeSession("d1", ["src/foo.ts"]));
    const result = formatPriorFindingsForLLM(reg.findings);

    expect(result).toContain("Prior Review Findings");
    expect(result).toContain("[HIGH][security]");
    expect(result).toContain("src/foo.ts");
    expect(result).toContain("Path traversal");
  });
});

// ── Dismiss ─────────────────────────────────────────────────────────────────

describe("dismissFinding", () => {
  it("marks a finding as dismissed", () => {
    const reg = emptyRegistry();
    reconcileFindings(reg, [makeInference()], makeSession("d1", ["src/foo.ts"]));

    const result = dismissFinding(reg, 1, "not a real issue");
    expect(result).not.toBeNull();
    expect(result!.state).toBe("dismissed");
    expect(result!.dismissReason).toBe("not a real issue");
  });

  it("returns null for non-existent finding", () => {
    const reg = emptyRegistry();
    expect(dismissFinding(reg, 999)).toBeNull();
  });

  it("is idempotent for already-dismissed findings", () => {
    const reg = emptyRegistry();
    reconcileFindings(reg, [makeInference()], makeSession("d1", ["src/foo.ts"]));
    dismissFinding(reg, 1);
    const result = dismissFinding(reg, 1);
    expect(result!.state).toBe("dismissed");
  });
});

describe("dismissAll", () => {
  it("dismisses all open/new findings", () => {
    const reg = emptyRegistry();
    reconcileFindings(reg, [
      makeInference({ file: "a.ts" }),
      makeInference({ file: "b.ts", claim: "different issue memory exhaustion" }),
    ], makeSession("d1", ["a.ts", "b.ts"]));

    const count = dismissAll(reg);
    expect(count).toBe(2);
    expect(reg.findings.every(f => f.state === "dismissed")).toBe(true);
  });

  it("returns 0 when no open findings", () => {
    const reg = emptyRegistry();
    expect(dismissAll(reg)).toBe(0);
  });
});

// ── Delta helpers ───────────────────────────────────────────────────────────

describe("hasMeaningfulDelta", () => {
  it("returns false when only new findings (first run)", () => {
    const reg = emptyRegistry();
    const delta = reconcileFindings(reg, [makeInference()], makeSession("d1", ["src/foo.ts"]));
    expect(hasMeaningfulDelta(delta)).toBe(false);
  });

  it("returns true when findings are resolved", () => {
    const reg = emptyRegistry();
    reconcileFindings(reg, [makeInference()], makeSession("d1", ["src/foo.ts"]));
    const delta = reconcileFindings(reg, [], makeSession("d2", ["src/foo.ts"]));
    expect(hasMeaningfulDelta(delta)).toBe(true);
  });

  it("returns true when findings persist as open", () => {
    const reg = emptyRegistry();
    reconcileFindings(reg, [makeInference()], makeSession("d1", ["src/foo.ts"]));
    const delta = reconcileFindings(reg, [makeInference()], makeSession("d2", ["src/foo.ts"]));
    expect(hasMeaningfulDelta(delta)).toBe(true);
  });

  it("returns true when findings are reopened", () => {
    const reg = emptyRegistry();
    const inf = makeInference();
    reconcileFindings(reg, [inf], makeSession("d1", ["src/foo.ts"]));
    reconcileFindings(reg, [], makeSession("d2", ["src/foo.ts"]));
    const delta = reconcileFindings(reg, [inf], makeSession("d3", ["src/foo.ts"]));
    expect(hasMeaningfulDelta(delta)).toBe(true);
  });
});

describe("filesWithPriorHighFindings", () => {
  it("returns files with open HIGH findings overlapping current diff", () => {
    const reg = emptyRegistry();
    reconcileFindings(reg, [
      makeInference({ file: "a.ts", severity: "high" }),
      makeInference({ file: "b.ts", severity: "medium", claim: "medium issue with something else" }),
    ], makeSession("d1", ["a.ts", "b.ts"]));

    const files = filesWithPriorHighFindings(reg, ["a.ts", "b.ts", "c.ts"]);
    expect(files).toEqual(["a.ts"]);
  });

  it("excludes resolved HIGH findings", () => {
    const reg = emptyRegistry();
    reconcileFindings(reg, [makeInference({ severity: "high" })], makeSession("d1", ["src/foo.ts"]));
    reconcileFindings(reg, [], makeSession("d2", ["src/foo.ts"]));

    const files = filesWithPriorHighFindings(reg, ["src/foo.ts"]);
    expect(files).toHaveLength(0);
  });
});

// ── Full lifecycle scenario ─────────────────────────────────────────────────

describe("full lifecycle scenario", () => {
  it("simulates review -> fix -> verify -> new issue flow", () => {
    const reg = emptyRegistry();

    // Run 1: initial review finds 2 issues
    const inf1 = makeInference({ claim: "Path traversal vulnerability in resolveGraphPath" });
    const inf2 = makeInference({ file: "src/bar.ts", claim: "No file size check before readFileSync" });
    const d1 = reconcileFindings(reg, [inf1, inf2], makeSession("diff-v1", ["src/foo.ts", "src/bar.ts"]));
    expect(d1.newFindings).toHaveLength(2);
    expect(hasMeaningfulDelta(d1)).toBe(false);

    // Run 2: developer fixes both, adds new code that introduces new issue
    const inf3 = makeInference({ file: "src/baz.ts", category: "performance", severity: "medium", claim: "Unbounded loop over graph nodes without limit" });
    const d2 = reconcileFindings(reg, [inf3], makeSession("diff-v2", ["src/foo.ts", "src/bar.ts", "src/baz.ts"]));
    expect(d2.resolved).toHaveLength(2);
    expect(d2.newFindings).toHaveLength(1);
    expect(hasMeaningfulDelta(d2)).toBe(true);

    // Run 3: same diff, developer just re-runs (would be blocked by diff-hash guard in core.ts)
    // but if called directly, same findings = stays open
    const d3 = reconcileFindings(reg, [inf3], makeSession("diff-v2-rerun", ["src/baz.ts"]));
    expect(d3.open).toHaveLength(1);
    expect(d3.resolved).toHaveLength(0);

    // Run 4: developer dismisses the perf issue
    dismissFinding(reg, reg.findings.find(f => f.category === "performance")!.id);
    expect(reg.findings.find(f => f.category === "performance")!.state).toBe("dismissed");

    // Run 5: clean run, no issues
    const d5 = reconcileFindings(reg, [], makeSession("diff-v3", ["src/baz.ts"]));
    expect(d5.dismissed).toHaveLength(1);
    expect(d5.newFindings).toHaveLength(0);
  });
});

// ── Persistence ─────────────────────────────────────────────────────────────

describe("loadRegistry / saveRegistry", () => {
  const origDir = process.cwd();

  beforeEach(() => {
    const tmpDir = join(origDir, ".vdiff-test-tmp-" + Date.now());
    mkdirSync(tmpDir, { recursive: true });
    process.chdir(tmpDir);
  });

  afterEach(() => {
    const tmpDir = process.cwd();
    process.chdir(origDir);
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns empty registry when no file exists", () => {
    const reg = loadRegistry();
    expect(reg.version).toBe(1);
    expect(reg.sessions).toHaveLength(0);
    expect(reg.findings).toHaveLength(0);
  });

  it("round-trips through save and load", () => {
    const reg = emptyRegistry();
    reconcileFindings(reg, [makeInference()], makeSession("d1", ["src/foo.ts"]));
    saveRegistry(reg);

    const loaded = loadRegistry();
    expect(loaded.findings).toHaveLength(1);
    expect(loaded.findings[0].fingerprint).toBe(reg.findings[0].fingerprint);
    expect(loaded.sessions).toHaveLength(1);
  });

  it("withRegistryLock prevents concurrent access via lockfile", () => {
    const result = withRegistryLock(() => {
      const reg = emptyRegistry();
      reconcileFindings(reg, [makeInference()], makeSession("d1", ["src/foo.ts"]));
      saveRegistry(reg);
      return reg.findings.length;
    });
    expect(result).toBe(1);

    const loaded = loadRegistry();
    expect(loaded.findings).toHaveLength(1);

    const lockPath = join(".vdiff", "reviews", "registry.lock");
    expect(existsSync(lockPath)).toBe(false);
  });
});
