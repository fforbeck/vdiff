import { existsSync, readFileSync, statSync } from "fs";
import { execSync } from "child_process";
import { join, resolve } from "path";
import type { VdiffConfig } from "../config/store.js";

const DEFAULT_GRAPH_PATH = join("graphify-out", "graph.json");
const DEFAULT_MAX_GRAPH_CONTEXT_CHARS = 8192;
const MAX_DEPENDENTS_LISTED = 5;
const MAX_GRAPH_FILE_BYTES = 50 * 1024 * 1024; // 50 MB hard cap

interface GraphNode {
  id: string;
  label?: string;
  type?: string;
  source_file?: string;
  degree?: number;
  community?: number;
}

interface GraphEdge {
  source: string;
  target: string;
  relation?: string;
  confidence?: string;       // "EXTRACTED", "INFERRED", etc.
  confidence_score?: number;
}

interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface FileGraphInfo {
  file: string;
  nodeId: string;
  degree: number;
  community: number | null;
  isGodNode: boolean;
  dependents: string[];
  dependencies: string[];
}

export interface GraphContext {
  files: FileGraphInfo[];
  communitiesCrossed: number;
  godNodesAffected: number;
  totalDependents: number;
}

export function resolveGraphPath(config: VdiffConfig, cliPath?: string): string {
  const raw = cliPath ?? config.analysis?.graphPath ?? DEFAULT_GRAPH_PATH;
  const resolved = resolve(process.cwd(), raw);
  if (!resolved.endsWith(".json")) {
    throw new Error(`Graph path must point to a .json file: ${raw}`);
  }
  return resolved;
}

function loadGraphData(graphPath: string): GraphData | null {
  if (!existsSync(graphPath)) return null;

  try {
    const size = statSync(graphPath).size;
    if (size > MAX_GRAPH_FILE_BYTES) {
      console.error(`⚠ graph.json is ${Math.round(size / 1024 / 1024)} MB — exceeds 50 MB limit, skipping.`);
      return null;
    }
    const raw = readFileSync(graphPath, "utf-8");
    const parsed = JSON.parse(raw);

    if (!Array.isArray(parsed.nodes)) return null;

    const edges: GraphEdge[] = parsed.links ?? parsed.edges ?? [];
    if (!Array.isArray(edges)) return null;

    return { nodes: parsed.nodes, edges };
  } catch {
    return null;
  }
}

function identifyGodNodes(nodes: GraphNode[]): Set<string> {
  if (nodes.length === 0) return new Set();

  const degrees = nodes
    .filter(n => n.degree !== undefined)
    .map(n => n.degree!);

  if (degrees.length === 0) return new Set();

  degrees.sort((a, b) => b - a);
  const threshold = degrees[Math.floor(degrees.length * 0.1)] ?? degrees[0];

  const godNodes = new Set<string>();
  for (const node of nodes) {
    if (node.degree !== undefined && node.degree >= threshold) {
      godNodes.add(node.id);
    }
  }
  return godNodes;
}

function findNodeForFile(nodes: GraphNode[], filePath: string): GraphNode | null {
  const normalized = filePath.replace(/^\.\//, "");

  for (const node of nodes) {
    const nodeFile = (node.source_file ?? node.id).replace(/^\.\//, "");
    if (nodeFile === normalized || nodeFile.endsWith(`/${normalized}`) || normalized.endsWith(`/${nodeFile}`)) {
      return node;
    }
    if (node.label && node.label === normalized) return node;
  }
  return null;
}

function toRelativePath(absPath: string): string {
  const cwd = process.cwd();
  if (absPath.startsWith(cwd)) {
    return absPath.slice(cwd.length + 1);
  }
  const parts = absPath.split("/");
  const srcIdx = parts.findIndex(p => p === "src");
  if (srcIdx >= 0) return parts.slice(srcIdx).join("/");
  return parts.slice(-3).join("/");
}

function nodeLabel(node: GraphNode | undefined, fallback: string): string {
  if (!node) return fallback;
  const file = node.source_file;
  if (file) return toRelativePath(file);
  return node.label ?? fallback;
}

function getDependents(nodeId: string, edges: GraphEdge[], nodes: GraphNode[]): string[] {
  const dependents: string[] = [];
  for (const edge of edges) {
    if (edge.target === nodeId && edge.source !== nodeId) {
      const sourceNode = nodes.find(n => n.id === edge.source);
      dependents.push(nodeLabel(sourceNode, edge.source));
    }
  }
  return [...new Set(dependents)];
}

function getDependencies(nodeId: string, edges: GraphEdge[], nodes: GraphNode[]): string[] {
  const deps: string[] = [];
  for (const edge of edges) {
    if (edge.source === nodeId && edge.target !== nodeId) {
      const targetNode = nodes.find(n => n.id === edge.target);
      deps.push(nodeLabel(targetNode, edge.target));
    }
  }
  return [...new Set(deps)];
}

function getGitIgnored(paths: string[]): Set<string> {
  if (paths.length === 0) return new Set();
  try {
    const result = execSync("git check-ignore --stdin", {
      input: paths.join("\n"),
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 5_000,
    });
    return new Set(result.split("\n").map(l => l.trim()).filter(Boolean));
  } catch {
    // exit code 1 = none ignored, or git not available — both fine
    return new Set();
  }
}

export function extractGraphContext(
  changedFiles: string[],
  graph: GraphData,
): GraphContext {
  const godNodes = identifyGodNodes(graph.nodes);
  const fileInfos: FileGraphInfo[] = [];
  const communitiesHit = new Set<number>();
  let godNodesAffected = 0;
  let totalDependents = 0;

  const rawInfos: { file: string; node: GraphNode; dependents: string[]; dependencies: string[] }[] = [];
  const allRelatedPaths: string[] = [];

  for (const file of changedFiles) {
    const node = findNodeForFile(graph.nodes, file);
    if (!node) continue;

    const dependents = getDependents(node.id, graph.edges, graph.nodes);
    const dependencies = getDependencies(node.id, graph.edges, graph.nodes);
    allRelatedPaths.push(...dependents, ...dependencies);
    rawInfos.push({ file, node, dependents, dependencies });
  }

  const ignored = getGitIgnored([...new Set(allRelatedPaths)]);

  for (const { file, node, dependents, dependencies } of rawInfos) {
    const filteredDeps = dependents.filter(d => !ignored.has(d));
    const filteredDependencies = dependencies.filter(d => !ignored.has(d));
    const isGodNode = godNodes.has(node.id);
    const community = node.community ?? null;

    if (community !== null) communitiesHit.add(community);
    if (isGodNode) godNodesAffected++;
    totalDependents += filteredDeps.length;

    fileInfos.push({
      file,
      nodeId: node.id,
      degree: node.degree ?? 0,
      community,
      isGodNode,
      dependents: filteredDeps,
      dependencies: filteredDependencies,
    });
  }

  return {
    files: fileInfos,
    communitiesCrossed: communitiesHit.size,
    godNodesAffected,
    totalDependents,
  };
}

export function formatGraphContextForLLM(context: GraphContext): string {
  if (context.files.length === 0) return "";

  let out = "\n## Knowledge Graph Context (Graphify)\n\n";

  const highImpact = context.files.filter(f => f.dependents.length > 0 || f.isGodNode);
  if (highImpact.length > 0) {
    out += "### Blast Radius\n";
    for (const info of highImpact) {
      const godTag = info.isGodNode ? " (god node)" : "";
      out += `- \`${info.file}\` — degree ${info.degree}${godTag}, ${info.dependents.length} dependent(s)\n`;
      if (info.dependents.length > 0) {
        const shown = info.dependents.slice(0, MAX_DEPENDENTS_LISTED);
        out += `  - imported by: ${shown.join(", ")}`;
        if (info.dependents.length > MAX_DEPENDENTS_LISTED) {
          out += ` (+${info.dependents.length - MAX_DEPENDENTS_LISTED} more)`;
        }
        out += "\n";
      }
    }
    out += "\n";
  }

  if (context.communitiesCrossed > 1) {
    out += "### Community Boundaries\n";
    out += `- Changes span ${context.communitiesCrossed} communities:\n`;

    const byCommunity = new Map<number, string[]>();
    for (const info of context.files) {
      if (info.community !== null) {
        const list = byCommunity.get(info.community) ?? [];
        list.push(info.file);
        byCommunity.set(info.community, list);
      }
    }
    for (const [communityId, files] of byCommunity) {
      out += `  - Community ${communityId}: ${files.join(", ")}\n`;
    }
    out += "\n";
  }

  const signals: string[] = [];
  if (context.godNodesAffected > 0) {
    signals.push(`${context.godNodesAffected} god node(s) modified directly`);
  }
  const highDependentFiles = context.files.filter(f => f.dependents.length >= 5);
  if (highDependentFiles.length > 0) {
    signals.push(`${highDependentFiles.length} file(s) with 5+ dependents changed`);
  }
  if (context.communitiesCrossed > 1) {
    signals.push(`cross-community change (${context.communitiesCrossed} communities)`);
  }

  if (signals.length > 0) {
    out += "### Risk Signals\n";
    for (const s of signals) out += `- ${s}\n`;
    out += "\n";
  }

  return out;
}

const DEFAULT_STALE_COMMIT_THRESHOLD = 20;

function checkGraphStaleness(graphPath: string): number | null {
  try {
    const graphMtime = statSync(graphPath).mtime;
    const commitsSince = execSync(
      `git log --oneline --after="${graphMtime.toISOString()}" | wc -l`,
      { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 5_000 },
    ).trim();
    const count = parseInt(commitsSince, 10);
    return isNaN(count) ? null : count;
  } catch {
    return null;
  }
}

export interface GraphLoadResult {
  context: string;
  summary: GraphContext | null;
  truncated?: boolean;
  staleCommits?: number;
}

export async function loadGraphContext(
  changedFiles: string[],
  config: VdiffConfig,
  cliGraphPath?: string,
  noGraph?: boolean,
): Promise<GraphLoadResult> {
  if (noGraph) return { context: "", summary: null };

  const graphPath = resolveGraphPath(config, cliGraphPath);
  const graph = loadGraphData(graphPath);
  if (!graph) return { context: "", summary: null };

  const ctx = extractGraphContext(changedFiles, graph);
  if (ctx.files.length === 0) return { context: "", summary: null };

  let context = formatGraphContextForLLM(ctx);
  let truncated = false;

  const maxChars = config.analysis?.maxGraphContextChars ?? DEFAULT_MAX_GRAPH_CONTEXT_CHARS;
  if (maxChars > 0 && context.length > maxChars) {
    context = context.slice(0, maxChars) + "\n\n_(graph context truncated to " + maxChars + " chars)_\n";
    truncated = true;
  }

  const staleCommits = checkGraphStaleness(graphPath) ?? undefined;

  return { context, summary: ctx, truncated, staleCommits };
}
