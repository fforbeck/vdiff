import { readFileSync, statSync, existsSync } from "fs";
import { resolve } from "path";

// ── Types ──────────────────────────────────────────────────────────

interface RawGraphNode {
  id: string;
  label?: string;
  source_file?: string;
  source_location?: string;
  community?: number;
  [key: string]: unknown;
}

interface RawGraphEdge {
  source: string;
  target: string;
  relation?: string;
  [key: string]: unknown;
}

interface RawGraphData {
  nodes: RawGraphNode[];
  links?: RawGraphEdge[];
  edges?: RawGraphEdge[];
}

export interface FileNode {
  id: string;
  label: string;
  community: number;
}

export interface FileEdge {
  source: string;
  target: string;
}

export interface FileGraph {
  nodes: FileNode[];
  edges: FileEdge[];
  nodeIndex: Map<string, FileNode>;
}

export interface MetricResult {
  score: number;    // normalized [0, 1]
  raw: number;      // raw value before normalization
  detail?: string;
}

export interface HotspotFile {
  file: string;
  degree: number;
  inDegree: number;
  outDegree: number;
  community: number;
}

export interface MetricsResult {
  qualitySignal: number;  // 0–100
  modularity: MetricResult;
  acyclicity: MetricResult;
  depth: MetricResult;
  equality: MetricResult;
  graph: {
    files: number;
    dependencies: number;
    communities: number;
  };
  hotspots: HotspotFile[];
  cycles: string[][];
  chain: string[];
  graphPath: string;
  gitHealth?: import("./git-health.js").GitHealthResult;
}

// ── Graph loading ──────────────────────────────────────────────────

const MAX_GRAPH_BYTES = 50 * 1024 * 1024;

export function loadGraphForMetrics(graphPath: string): RawGraphData {
  const abs = resolve(process.cwd(), graphPath);

  if (!existsSync(abs)) {
    throw new Error(`Graph file not found: ${graphPath}`);
  }

  const size = statSync(abs).size;
  if (size > MAX_GRAPH_BYTES) {
    throw new Error(`Graph file exceeds 50 MB limit (${Math.round(size / 1024 / 1024)} MB)`);
  }

  const raw = readFileSync(abs, "utf-8");
  const parsed = JSON.parse(raw);

  if (!Array.isArray(parsed.nodes)) {
    throw new Error("Invalid graph.json: missing nodes array");
  }

  const edges: RawGraphEdge[] = parsed.links ?? parsed.edges ?? [];
  if (!Array.isArray(edges)) {
    throw new Error("Invalid graph.json: edges/links must be an array");
  }

  return { nodes: parsed.nodes, edges };
}

// ── File graph extraction ──────────────────────────────────────────

export function buildFileGraph(data: RawGraphData): FileGraph {
  const fileNodes: FileNode[] = [];
  const fileIds = new Set<string>();

  for (const n of data.nodes) {
    if (n.source_location !== "L1") continue;
    fileIds.add(n.id);
    fileNodes.push({
      id: n.id,
      label: n.label ?? n.id,
      community: n.community ?? 0,
    });
  }

  const edges = (data.edges ?? data.links ?? []);
  const fileEdges: FileEdge[] = [];
  const seen = new Set<string>();

  for (const e of edges) {
    if (e.relation !== "imports_from") continue;
    if (!fileIds.has(e.source) || !fileIds.has(e.target)) continue;
    if (e.source === e.target) continue;

    const key = `${e.source}→${e.target}`;
    if (seen.has(key)) continue;
    seen.add(key);

    fileEdges.push({ source: e.source, target: e.target });
  }

  const nodeIndex = new Map(fileNodes.map(n => [n.id, n]));

  return { nodes: fileNodes, edges: fileEdges, nodeIndex };
}

// ── Metric 1: Modularity (Newman Q) ───────────────────────────────

export function computeModularity(fg: FileGraph): MetricResult {
  const m = fg.edges.length;
  if (m === 0) return { score: 1, raw: 0, detail: "no edges — trivially modular" };

  const communities = new Set(fg.nodes.map(n => n.community));
  if (communities.size <= 1) return { score: 0.33, raw: 0, detail: "single community" };

  const degree = new Map<string, number>();
  for (const n of fg.nodes) degree.set(n.id, 0);

  for (const e of fg.edges) {
    degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
    degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
  }

  const m2 = 2 * m;
  let Q = 0;

  for (const e of fg.edges) {
    const ci = fg.nodeIndex.get(e.source)!.community;
    const cj = fg.nodeIndex.get(e.target)!.community;
    if (ci !== cj) continue;

    const ki = degree.get(e.source)!;
    const kj = degree.get(e.target)!;
    Q += 1 - (ki * kj) / m2;
  }

  Q /= m;

  // Normalize: Q ∈ [-0.5, 1] → [0, 1]
  const score = Math.max(0, Math.min(1, (Q + 0.5) / 1.5));

  return {
    score,
    raw: Q,
    detail: `${communities.size} communities, Q=${Q.toFixed(3)}`,
  };
}

// ── Metric 2: Acyclicity (Tarjan SCC) ─────────────────────────────

export function computeAcyclicity(fg: FileGraph): MetricResult {
  if (fg.nodes.length === 0) return { score: 1, raw: 0, detail: "no nodes" };

  const adj = new Map<string, string[]>();
  for (const n of fg.nodes) adj.set(n.id, []);
  for (const e of fg.edges) adj.get(e.source)!.push(e.target);

  // Tarjan's SCC
  let index = 0;
  const indices = new Map<string, number>();
  const lowlinks = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  function strongConnect(v: string): void {
    indices.set(v, index);
    lowlinks.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlinks.set(v, Math.min(lowlinks.get(v)!, lowlinks.get(w)!));
      } else if (onStack.has(w)) {
        lowlinks.set(v, Math.min(lowlinks.get(v)!, indices.get(w)!));
      }
    }

    if (lowlinks.get(v) === indices.get(v)) {
      const scc: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      sccs.push(scc);
    }
  }

  for (const n of fg.nodes) {
    if (!indices.has(n.id)) strongConnect(n.id);
  }

  const cycles = sccs.filter(scc => scc.length > 1);
  const cycleCount = cycles.length;

  // Normalize: sigmoid 1/(1 + cycles)
  const score = 1 / (1 + cycleCount);

  const detail = cycleCount === 0
    ? "no dependency cycles"
    : `${cycleCount} cycle${cycleCount > 1 ? "s" : ""} (${cycles.map(c => c.length + " files").join(", ")})`;

  return { score, raw: cycleCount, detail };
}

// ── Metric 3: Depth (DAG levelization) ────────────────────────────

export function computeDepth(fg: FileGraph): MetricResult {
  if (fg.nodes.length === 0) return { score: 1, raw: 0, detail: "no nodes" };

  // Condense SCCs first
  const adj = new Map<string, string[]>();
  for (const n of fg.nodes) adj.set(n.id, []);
  for (const e of fg.edges) adj.get(e.source)!.push(e.target);

  // Find SCCs via Tarjan
  let idx = 0;
  const indices = new Map<string, number>();
  const lowlinks = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const nodeToScc = new Map<string, number>();
  let sccId = 0;

  function strongConnect(v: string): void {
    indices.set(v, idx);
    lowlinks.set(v, idx);
    idx++;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlinks.set(v, Math.min(lowlinks.get(v)!, lowlinks.get(w)!));
      } else if (onStack.has(w)) {
        lowlinks.set(v, Math.min(lowlinks.get(v)!, indices.get(w)!));
      }
    }

    if (lowlinks.get(v) === indices.get(v)) {
      const id = sccId++;
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        nodeToScc.set(w, id);
      } while (w !== v);
    }
  }

  for (const n of fg.nodes) {
    if (!indices.has(n.id)) strongConnect(n.id);
  }

  // Build condensed DAG
  const dagAdj = new Map<number, Set<number>>();
  for (let i = 0; i < sccId; i++) dagAdj.set(i, new Set());

  for (const e of fg.edges) {
    const s = nodeToScc.get(e.source)!;
    const t = nodeToScc.get(e.target)!;
    if (s !== t) dagAdj.get(s)!.add(t);
  }

  // Longest path via topological DFS
  const memo = new Map<number, number>();

  function longestPath(node: number): number {
    if (memo.has(node)) return memo.get(node)!;
    let maxChild = 0;
    for (const child of dagAdj.get(node) ?? []) {
      maxChild = Math.max(maxChild, 1 + longestPath(child));
    }
    memo.set(node, maxChild);
    return maxChild;
  }

  let maxDepth = 0;
  for (let i = 0; i < sccId; i++) {
    maxDepth = Math.max(maxDepth, longestPath(i));
  }

  // Normalize: sigmoid with midpoint at depth 8
  const score = 1 / (1 + maxDepth / 8);

  return {
    score,
    raw: maxDepth,
    detail: `longest dependency chain: ${maxDepth} level${maxDepth !== 1 ? "s" : ""}`,
  };
}

// ── Metric 4: Equality (Gini coefficient on degrees) ──────────────

export function computeEquality(fg: FileGraph): MetricResult {
  if (fg.nodes.length === 0) return { score: 1, raw: 0, detail: "no nodes" };

  // Compute degree per node (in + out from imports_from)
  const degree = new Map<string, number>();
  for (const n of fg.nodes) degree.set(n.id, 0);

  for (const e of fg.edges) {
    degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
    degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
  }

  const values = [...degree.values()].sort((a, b) => a - b);
  const n = values.length;

  if (n <= 1) return { score: 1, raw: 0, detail: "single file" };

  const sum = values.reduce((a, b) => a + b, 0);
  if (sum === 0) return { score: 1, raw: 0, detail: "no dependencies — perfectly equal" };

  // Gini = (2 * sum_i(i * x_i)) / (n * sum) - (n + 1) / n
  let weightedSum = 0;
  for (let i = 0; i < n; i++) {
    weightedSum += (i + 1) * values[i];
  }
  const gini = (2 * weightedSum) / (n * sum) - (n + 1) / n;

  // Normalize: invert so 1 = perfectly equal
  const score = Math.max(0, Math.min(1, 1 - gini));

  const maxDeg = values[n - 1];
  const maxNode = [...degree.entries()].reduce((a, b) => b[1] > a[1] ? b : a);
  const maxLabel = fg.nodeIndex.get(maxNode[0])?.label ?? maxNode[0];

  return {
    score,
    raw: gini,
    detail: `Gini=${gini.toFixed(3)}, max degree=${maxDeg} (${maxLabel})`,
  };
}

// ── Quality Signal ─────────────────────────────────────────────────

export function computeQualitySignal(
  modularity: MetricResult,
  acyclicity: MetricResult,
  depth: MetricResult,
  equality: MetricResult,
): number {
  const product = modularity.score * acyclicity.score * depth.score * equality.score;
  return Math.round(Math.pow(product, 1 / 4) * 100);
}

// ── Hotspots (top-N by degree) ─────────────────────────────────────

export function computeHotspots(fg: FileGraph, topN = 5): HotspotFile[] {
  const inDeg = new Map<string, number>();
  const outDeg = new Map<string, number>();
  for (const n of fg.nodes) {
    inDeg.set(n.id, 0);
    outDeg.set(n.id, 0);
  }
  for (const e of fg.edges) {
    outDeg.set(e.source, (outDeg.get(e.source) ?? 0) + 1);
    inDeg.set(e.target, (inDeg.get(e.target) ?? 0) + 1);
  }

  return fg.nodes
    .map(n => ({
      file: n.label,
      degree: (inDeg.get(n.id) ?? 0) + (outDeg.get(n.id) ?? 0),
      inDegree: inDeg.get(n.id) ?? 0,
      outDegree: outDeg.get(n.id) ?? 0,
      community: n.community,
    }))
    .sort((a, b) => b.degree - a.degree)
    .slice(0, topN);
}

// ── Iterative Tarjan SCC (stack-safe for large graphs) ────────────

interface TarjanResult {
  sccs: string[][];
  nodeToScc: Map<string, number>;
  sccCount: number;
}

function tarjanIterative(
  nodeIds: string[],
  adj: Map<string, string[]>,
): TarjanResult {
  let index = 0;
  const indices = new Map<string, number>();
  const lowlinks = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];
  const nodeToScc = new Map<string, number>();
  let sccId = 0;

  for (const root of nodeIds) {
    if (indices.has(root)) continue;

    const callStack: { v: string; neighborIdx: number }[] = [{ v: root, neighborIdx: 0 }];
    indices.set(root, index);
    lowlinks.set(root, index);
    index++;
    stack.push(root);
    onStack.add(root);

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1];
      const neighbors = adj.get(frame.v) ?? [];

      if (frame.neighborIdx < neighbors.length) {
        const w = neighbors[frame.neighborIdx++];

        if (!indices.has(w)) {
          indices.set(w, index);
          lowlinks.set(w, index);
          index++;
          stack.push(w);
          onStack.add(w);
          callStack.push({ v: w, neighborIdx: 0 });
        } else if (onStack.has(w)) {
          lowlinks.set(frame.v, Math.min(lowlinks.get(frame.v)!, indices.get(w)!));
        }
      } else {
        if (lowlinks.get(frame.v) === indices.get(frame.v)) {
          const scc: string[] = [];
          const id = sccId++;
          let w: string;
          do {
            w = stack.pop()!;
            onStack.delete(w);
            scc.push(w);
            nodeToScc.set(w, id);
          } while (w !== frame.v);
          sccs.push(scc);
        }

        callStack.pop();
        if (callStack.length > 0) {
          const parent = callStack[callStack.length - 1];
          lowlinks.set(parent.v, Math.min(lowlinks.get(parent.v)!, lowlinks.get(frame.v)!));
        }
      }
    }
  }

  return { sccs, nodeToScc, sccCount: sccId };
}

// ── Cycle extraction ──────────────────────────────────────────────

export function extractCycles(fg: FileGraph): string[][] {
  if (fg.nodes.length === 0) return [];

  const adj = new Map<string, string[]>();
  for (const n of fg.nodes) adj.set(n.id, []);
  for (const e of fg.edges) adj.get(e.source)!.push(e.target);

  const { sccs } = tarjanIterative(fg.nodes.map(n => n.id), adj);

  return sccs
    .filter(scc => scc.length > 1)
    .map(scc => scc.map(id => fg.nodeIndex.get(id)?.label ?? id));
}

// ── Longest chain path ────────────────────────────────────────────

export function computeLongestChain(fg: FileGraph): string[] {
  if (fg.nodes.length === 0) return [];

  const adj = new Map<string, string[]>();
  for (const n of fg.nodes) adj.set(n.id, []);
  for (const e of fg.edges) adj.get(e.source)!.push(e.target);

  // Condense SCCs via iterative Tarjan
  const { nodeToScc, sccCount } = tarjanIterative(fg.nodes.map(n => n.id), adj);

  // Build condensed DAG
  const dagAdj = new Map<number, Set<number>>();
  for (let i = 0; i < sccCount; i++) dagAdj.set(i, new Set());
  for (const e of fg.edges) {
    const s = nodeToScc.get(e.source)!;
    const t = nodeToScc.get(e.target)!;
    if (s !== t) dagAdj.get(s)!.add(t);
  }

  // SCC → representative file label
  const sccToLabel = new Map<number, string>();
  for (const n of fg.nodes) {
    const s = nodeToScc.get(n.id)!;
    if (!sccToLabel.has(s)) sccToLabel.set(s, n.label);
  }

  // Longest path via iterative topological DFS
  const memo = new Map<number, number[]>();

  for (let i = 0; i < sccCount; i++) {
    if (memo.has(i)) continue;

    const dfsStack: { node: number; childIdx: number }[] = [{ node: i, childIdx: 0 }];
    while (dfsStack.length > 0) {
      const frame = dfsStack[dfsStack.length - 1];
      const children = [...(dagAdj.get(frame.node) ?? [])];

      if (frame.childIdx < children.length) {
        const child = children[frame.childIdx++];
        if (!memo.has(child)) {
          dfsStack.push({ node: child, childIdx: 0 });
        }
      } else {
        dfsStack.pop();
        let best: number[] = [frame.node];
        for (const child of children) {
          const childPath = memo.get(child)!;
          if (childPath.length + 1 > best.length) {
            best = [frame.node, ...childPath];
          }
        }
        memo.set(frame.node, best);
      }
    }
  }

  let bestPath: number[] = [];
  for (let i = 0; i < sccCount; i++) {
    const path = memo.get(i) ?? [i];
    if (path.length > bestPath.length) bestPath = path;
  }

  return bestPath.map(s => sccToLabel.get(s) ?? `scc-${s}`);
}

// ── Public API ─────────────────────────────────────────────────────

export function computeMetrics(graphPath: string): MetricsResult {
  const data = loadGraphForMetrics(graphPath);
  const fg = buildFileGraph(data);

  const modularity = computeModularity(fg);
  const acyclicity = computeAcyclicity(fg);
  const depth = computeDepth(fg);
  const equality = computeEquality(fg);

  const qualitySignal = computeQualitySignal(modularity, acyclicity, depth, equality);

  const communities = new Set(fg.nodes.map(n => n.community));

  return {
    qualitySignal,
    modularity,
    acyclicity,
    depth,
    equality,
    graph: {
      files: fg.nodes.length,
      dependencies: fg.edges.length,
      communities: communities.size,
    },
    hotspots: computeHotspots(fg),
    cycles: extractCycles(fg),
    chain: computeLongestChain(fg),
    graphPath,
  };
}
