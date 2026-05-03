import { describe, it, expect } from "vitest";
import {
  buildFileGraph,
  computeModularity,
  computeAcyclicity,
  computeDepth,
  computeEquality,
  computeQualitySignal,
  computeHotspots,
  extractCycles,
  computeLongestChain,
} from "./metrics.js";
import type { FileGraph } from "./metrics.js";

// ── Helpers ────────────────────────────────────────────────────────

function makeRawGraph(
  nodes: { id: string; community?: number }[],
  edges: { source: string; target: string }[],
) {
  return {
    nodes: nodes.map(n => ({
      id: n.id,
      label: n.id,
      source_location: "L1" as const,
      community: n.community ?? 0,
    })),
    edges: edges.map(e => ({
      source: e.source,
      target: e.target,
      relation: "imports_from" as const,
    })),
  };
}

function graphFromRaw(
  nodes: { id: string; community?: number }[],
  edges: { source: string; target: string }[],
): FileGraph {
  return buildFileGraph(makeRawGraph(nodes, edges));
}

// ── buildFileGraph ─────────────────────────────────────────────────

describe("buildFileGraph", () => {
  it("filters to file-level nodes and imports_from edges", () => {
    const data = {
      nodes: [
        { id: "a", source_location: "L1", community: 0 },
        { id: "b", source_location: "L1", community: 1 },
        { id: "func1", source_location: "L5", community: 0 },
      ],
      edges: [
        { source: "a", target: "b", relation: "imports_from" },
        { source: "a", target: "func1", relation: "contains" },
        { source: "func1", target: "b", relation: "calls" },
      ],
    };

    const fg = buildFileGraph(data);
    expect(fg.nodes).toHaveLength(2);
    expect(fg.edges).toHaveLength(1);
    expect(fg.edges[0]).toEqual({ source: "a", target: "b" });
  });

  it("deduplicates edges", () => {
    const data = makeRawGraph(
      [{ id: "a" }, { id: "b" }],
      [{ source: "a", target: "b" }, { source: "a", target: "b" }],
    );
    const fg = buildFileGraph(data);
    expect(fg.edges).toHaveLength(1);
  });

  it("filters self-loops", () => {
    const data = makeRawGraph(
      [{ id: "a" }],
      [{ source: "a", target: "a" }],
    );
    const fg = buildFileGraph(data);
    expect(fg.edges).toHaveLength(0);
  });
});

// ── Modularity ─────────────────────────────────────────────────────

describe("computeModularity", () => {
  it("returns score=1 for empty graph", () => {
    const fg = graphFromRaw([], []);
    const result = computeModularity(fg);
    expect(result.score).toBe(1);
  });

  it("returns high score when edges are within communities", () => {
    // Two communities, edges only within
    const fg = graphFromRaw(
      [
        { id: "a", community: 0 }, { id: "b", community: 0 },
        { id: "c", community: 1 }, { id: "d", community: 1 },
      ],
      [
        { source: "a", target: "b" },
        { source: "c", target: "d" },
      ],
    );
    const result = computeModularity(fg);
    expect(result.score).toBeGreaterThan(0.5);
  });

  it("returns low score when all edges cross communities", () => {
    const fg = graphFromRaw(
      [
        { id: "a", community: 0 }, { id: "b", community: 1 },
        { id: "c", community: 2 }, { id: "d", community: 3 },
      ],
      [
        { source: "a", target: "b" },
        { source: "c", target: "d" },
      ],
    );
    const result = computeModularity(fg);
    expect(result.score).toBeLessThan(0.5);
  });
});

// ── Acyclicity ─────────────────────────────────────────────────────

describe("computeAcyclicity", () => {
  it("returns score=1 for a DAG (no cycles)", () => {
    // a → b → c (line)
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }],
      [{ source: "a", target: "b" }, { source: "b", target: "c" }],
    );
    const result = computeAcyclicity(fg);
    expect(result.score).toBe(1);
    expect(result.raw).toBe(0);
  });

  it("detects a simple cycle", () => {
    // a → b → c → a
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }],
      [
        { source: "a", target: "b" },
        { source: "b", target: "c" },
        { source: "c", target: "a" },
      ],
    );
    const result = computeAcyclicity(fg);
    expect(result.score).toBe(0.5);
    expect(result.raw).toBe(1);
  });

  it("detects multiple cycles", () => {
    // a ↔ b, c ↔ d
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
      [
        { source: "a", target: "b" }, { source: "b", target: "a" },
        { source: "c", target: "d" }, { source: "d", target: "c" },
      ],
    );
    const result = computeAcyclicity(fg);
    expect(result.raw).toBe(2);
    expect(result.score).toBeCloseTo(1 / 3, 2);
  });
});

// ── Depth ──────────────────────────────────────────────────────────

describe("computeDepth", () => {
  it("returns depth 0 for isolated nodes", () => {
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }],
      [],
    );
    const result = computeDepth(fg);
    expect(result.raw).toBe(0);
    expect(result.score).toBe(1);
  });

  it("computes depth for a chain", () => {
    // a → b → c → d (depth = 3)
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
      [
        { source: "a", target: "b" },
        { source: "b", target: "c" },
        { source: "c", target: "d" },
      ],
    );
    const result = computeDepth(fg);
    expect(result.raw).toBe(3);
    expect(result.score).toBeCloseTo(1 / (1 + 3 / 8), 2);
  });

  it("handles cyclic graph by condensing SCCs", () => {
    // a → b → c → a, a → d (SCC of {a,b,c} → d: depth=1)
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
      [
        { source: "a", target: "b" },
        { source: "b", target: "c" },
        { source: "c", target: "a" },
        { source: "a", target: "d" },
      ],
    );
    const result = computeDepth(fg);
    expect(result.raw).toBe(1);
  });
});

// ── Equality ───────────────────────────────────────────────────────

describe("computeEquality", () => {
  it("returns perfect equality for a star graph", () => {
    // All nodes have degree 1 except center with degree 3
    // center → a, center → b, center → c
    const fg = graphFromRaw(
      [{ id: "center" }, { id: "a" }, { id: "b" }, { id: "c" }],
      [
        { source: "center", target: "a" },
        { source: "center", target: "b" },
        { source: "center", target: "c" },
      ],
    );
    const result = computeEquality(fg);
    // star has some inequality (center has degree 3, leaves have degree 1)
    expect(result.score).toBeLessThan(1);
    expect(result.score).toBeGreaterThan(0);
  });

  it("returns 1 for nodes with no edges", () => {
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }],
      [],
    );
    const result = computeEquality(fg);
    expect(result.score).toBe(1);
  });

  it("returns high equality for uniform degree graph", () => {
    // a → b, b → c, c → a (all nodes have degree 2)
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }],
      [
        { source: "a", target: "b" },
        { source: "b", target: "c" },
        { source: "c", target: "a" },
      ],
    );
    const result = computeEquality(fg);
    expect(result.score).toBeGreaterThan(0.9);
  });
});

// ── Quality Signal ─────────────────────────────────────────────────

describe("computeQualitySignal", () => {
  it("returns 100 for perfect scores", () => {
    const signal = computeQualitySignal(
      { score: 1, raw: 0 },
      { score: 1, raw: 0 },
      { score: 1, raw: 0 },
      { score: 1, raw: 0 },
    );
    expect(signal).toBe(100);
  });

  it("returns 0 if any metric is 0", () => {
    const signal = computeQualitySignal(
      { score: 1, raw: 0 },
      { score: 0, raw: 5 },
      { score: 1, raw: 0 },
      { score: 1, raw: 0 },
    );
    expect(signal).toBe(0);
  });

  it("computes geometric mean correctly", () => {
    const signal = computeQualitySignal(
      { score: 0.8, raw: 0.4 },
      { score: 1.0, raw: 0 },
      { score: 0.7, raw: 3 },
      { score: 0.9, raw: 0.1 },
    );
    const expected = Math.round(Math.pow(0.8 * 1.0 * 0.7 * 0.9, 1 / 4) * 100);
    expect(signal).toBe(expected);
  });
});

// ── Hotspots ────────────────────────────────────────────────────────

describe("computeHotspots", () => {
  it("returns empty for empty graph", () => {
    const fg = graphFromRaw([], []);
    expect(computeHotspots(fg)).toEqual([]);
  });

  it("ranks nodes by total degree (in + out)", () => {
    // hub imports a, b, c; d imports hub
    const fg = graphFromRaw(
      [{ id: "hub" }, { id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
      [
        { source: "hub", target: "a" },
        { source: "hub", target: "b" },
        { source: "hub", target: "c" },
        { source: "d", target: "hub" },
      ],
    );
    const result = computeHotspots(fg);
    expect(result[0].file).toBe("hub");
    expect(result[0].degree).toBe(4);
    expect(result[0].outDegree).toBe(3);
    expect(result[0].inDegree).toBe(1);
  });

  it("respects topN limit", () => {
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
      [
        { source: "a", target: "b" },
        { source: "a", target: "c" },
        { source: "a", target: "d" },
      ],
    );
    const result = computeHotspots(fg, 2);
    expect(result).toHaveLength(2);
  });
});

// ── Cycle extraction ────────────────────────────────────────────────

describe("extractCycles", () => {
  it("returns empty for a DAG", () => {
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }],
      [{ source: "a", target: "b" }, { source: "b", target: "c" }],
    );
    expect(extractCycles(fg)).toEqual([]);
  });

  it("returns cycle members for a simple cycle", () => {
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }],
      [
        { source: "a", target: "b" },
        { source: "b", target: "c" },
        { source: "c", target: "a" },
      ],
    );
    const cycles = extractCycles(fg);
    expect(cycles).toHaveLength(1);
    expect(cycles[0].sort()).toEqual(["a", "b", "c"]);
  });

  it("detects multiple independent cycles", () => {
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
      [
        { source: "a", target: "b" }, { source: "b", target: "a" },
        { source: "c", target: "d" }, { source: "d", target: "c" },
      ],
    );
    const cycles = extractCycles(fg);
    expect(cycles).toHaveLength(2);
  });

  it("returns empty for single-node graph", () => {
    const fg = graphFromRaw([{ id: "a" }], []);
    expect(extractCycles(fg)).toEqual([]);
  });

  it("returns empty for two-node DAG", () => {
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }],
      [{ source: "a", target: "b" }],
    );
    expect(extractCycles(fg)).toEqual([]);
  });

  it("handles cycle embedded in larger DAG", () => {
    // a → b → c → b (cycle), a → d (no cycle)
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
      [
        { source: "a", target: "b" },
        { source: "b", target: "c" },
        { source: "c", target: "b" },
        { source: "a", target: "d" },
      ],
    );
    const cycles = extractCycles(fg);
    expect(cycles).toHaveLength(1);
    expect(cycles[0].sort()).toEqual(["b", "c"]);
  });

  it("detects large SCC with multiple members", () => {
    // a → b → c → d → a (4-node cycle)
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
      [
        { source: "a", target: "b" },
        { source: "b", target: "c" },
        { source: "c", target: "d" },
        { source: "d", target: "a" },
      ],
    );
    const cycles = extractCycles(fg);
    expect(cycles).toHaveLength(1);
    expect(cycles[0]).toHaveLength(4);
  });

  it("handles disconnected components with separate cycles", () => {
    // Component 1: a ↔ b, Component 2: c → d → e → c, Component 3: f (isolated)
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }, { id: "f" }],
      [
        { source: "a", target: "b" }, { source: "b", target: "a" },
        { source: "c", target: "d" }, { source: "d", target: "e" }, { source: "e", target: "c" },
      ],
    );
    const cycles = extractCycles(fg);
    expect(cycles).toHaveLength(2);
    const sizes = cycles.map(c => c.length).sort();
    expect(sizes).toEqual([2, 3]);
  });
});

// ── Longest chain ───────────────────────────────────────────────────

describe("computeLongestChain", () => {
  it("returns empty for empty graph", () => {
    expect(computeLongestChain(graphFromRaw([], []))).toEqual([]);
  });

  it("returns single node for isolated nodes", () => {
    const fg = graphFromRaw([{ id: "a" }, { id: "b" }], []);
    const chain = computeLongestChain(fg);
    expect(chain).toHaveLength(1);
  });

  it("traces the full path of a linear chain", () => {
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
      [
        { source: "a", target: "b" },
        { source: "b", target: "c" },
        { source: "c", target: "d" },
      ],
    );
    const chain = computeLongestChain(fg);
    expect(chain).toEqual(["a", "b", "c", "d"]);
  });

  it("picks the longest branch in a diamond", () => {
    // a → b → d, a → c → d → e
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }],
      [
        { source: "a", target: "b" },
        { source: "a", target: "c" },
        { source: "b", target: "d" },
        { source: "c", target: "d" },
        { source: "d", target: "e" },
      ],
    );
    const chain = computeLongestChain(fg);
    expect(chain).toHaveLength(4);
    expect(chain[0]).toBe("a");
    expect(chain[chain.length - 1]).toBe("e");
  });

  it("handles single node graph", () => {
    const fg = graphFromRaw([{ id: "only" }], []);
    const chain = computeLongestChain(fg);
    expect(chain).toHaveLength(1);
    expect(chain[0]).toBe("only");
  });

  it("handles two-node graph", () => {
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }],
      [{ source: "a", target: "b" }],
    );
    const chain = computeLongestChain(fg);
    expect(chain).toEqual(["a", "b"]);
  });

  it("handles disconnected components picking the longest", () => {
    // Component 1: a → b; Component 2: c → d → e → f
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }, { id: "f" }],
      [
        { source: "a", target: "b" },
        { source: "c", target: "d" },
        { source: "d", target: "e" },
        { source: "e", target: "f" },
      ],
    );
    const chain = computeLongestChain(fg);
    expect(chain).toHaveLength(4);
    expect(chain[0]).toBe("c");
    expect(chain[chain.length - 1]).toBe("f");
  });

  it("condenses cycles into single chain nodes", () => {
    // a → b → c → b (cycle), c → d
    const fg = graphFromRaw(
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
      [
        { source: "a", target: "b" },
        { source: "b", target: "c" },
        { source: "c", target: "b" },
        { source: "c", target: "d" },
      ],
    );
    const chain = computeLongestChain(fg);
    // a → SCC{b,c} → d = 3 condensed nodes
    expect(chain.length).toBeGreaterThanOrEqual(2);
    expect(chain[chain.length - 1]).toBe("d");
  });
});
