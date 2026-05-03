import { describe, it, expect } from "vitest";
import { extractGraphContext, formatGraphContextForLLM } from "./graph.js";
import type { GraphContext } from "./graph.js";

function makeGraph(overrides: { nodes?: any[]; edges?: any[] } = {}) {
  return {
    nodes: overrides.nodes ?? [
      { id: "n1", source_file: "src/auth/middleware.ts", degree: 23, community: 0 },
      { id: "n2", source_file: "src/routes/api.ts", degree: 8, community: 1 },
      { id: "n3", source_file: "src/config/index.ts", degree: 31, community: 0 },
      { id: "n4", source_file: "src/utils/logger.ts", degree: 3, community: 2 },
      { id: "n5", source_file: "src/db/client.ts", degree: 5, community: 2 },
    ],
    edges: overrides.edges ?? [
      { source: "n2", target: "n1", relation: "imports" },
      { source: "n2", target: "n3", relation: "imports" },
      { source: "n4", target: "n1", relation: "imports" },
      { source: "n5", target: "n3", relation: "imports" },
      { source: "n5", target: "n4", relation: "imports" },
    ],
  };
}

// ── extractGraphContext ──────────────────────────────────────────────────────

describe("extractGraphContext", () => {
  it("returns empty context when no changed files match graph nodes", () => {
    const ctx = extractGraphContext(["src/unknown.ts"], makeGraph());
    expect(ctx.files).toHaveLength(0);
    expect(ctx.communitiesCrossed).toBe(0);
    expect(ctx.godNodesAffected).toBe(0);
    expect(ctx.totalDependents).toBe(0);
  });

  it("finds matching nodes for changed files and collects dependents", () => {
    const ctx = extractGraphContext(["src/auth/middleware.ts"], makeGraph());
    expect(ctx.files).toHaveLength(1);
    expect(ctx.files[0].file).toBe("src/auth/middleware.ts");
    expect(ctx.files[0].nodeId).toBe("n1");
    expect(ctx.files[0].dependents.length).toBeGreaterThan(0);
  });

  it("identifies god nodes (top 10% by degree)", () => {
    const ctx = extractGraphContext(["src/config/index.ts"], makeGraph());
    expect(ctx.files[0].isGodNode).toBe(true);
    expect(ctx.godNodesAffected).toBe(1);
  });

  it("does not flag low-degree nodes as god nodes", () => {
    const ctx = extractGraphContext(["src/utils/logger.ts"], makeGraph());
    expect(ctx.files[0].isGodNode).toBe(false);
    expect(ctx.godNodesAffected).toBe(0);
  });

  it("counts communities crossed when files span multiple communities", () => {
    const ctx = extractGraphContext(
      ["src/auth/middleware.ts", "src/utils/logger.ts"],
      makeGraph(),
    );
    expect(ctx.communitiesCrossed).toBe(2);
  });

  it("counts 1 community when all files are in the same community", () => {
    const ctx = extractGraphContext(
      ["src/auth/middleware.ts", "src/config/index.ts"],
      makeGraph(),
    );
    expect(ctx.communitiesCrossed).toBe(1);
  });

  it("finds dependencies (outgoing edges from changed file)", () => {
    const ctx = extractGraphContext(["src/db/client.ts"], makeGraph());
    expect(ctx.files[0].dependencies.length).toBeGreaterThan(0);
  });

  it("handles files with leading ./ prefix", () => {
    const ctx = extractGraphContext(["./src/auth/middleware.ts"], makeGraph());
    expect(ctx.files).toHaveLength(1);
    expect(ctx.files[0].nodeId).toBe("n1");
  });

  it("works with nodes that have no degree", () => {
    const graph = makeGraph({
      nodes: [{ id: "n1", source_file: "src/foo.ts" }],
      edges: [],
    });
    const ctx = extractGraphContext(["src/foo.ts"], graph);
    expect(ctx.files).toHaveLength(1);
    expect(ctx.files[0].degree).toBe(0);
    expect(ctx.files[0].isGodNode).toBe(false);
  });

  it("works with nodes that have no community", () => {
    const graph = makeGraph({
      nodes: [{ id: "n1", source_file: "src/foo.ts", degree: 5 }],
      edges: [],
    });
    const ctx = extractGraphContext(["src/foo.ts"], graph);
    expect(ctx.files[0].community).toBeNull();
    expect(ctx.communitiesCrossed).toBe(0);
  });
});

// ── formatGraphContextForLLM ─────────────────────────────────────────────────

describe("formatGraphContextForLLM", () => {
  it("returns empty string when no files in context", () => {
    const ctx: GraphContext = { files: [], communitiesCrossed: 0, godNodesAffected: 0, totalDependents: 0 };
    expect(formatGraphContextForLLM(ctx)).toBe("");
  });

  it("includes Blast Radius section when files have dependents", () => {
    const ctx: GraphContext = {
      files: [{
        file: "src/core.ts", nodeId: "n1", degree: 15, community: 0,
        isGodNode: true, dependents: ["src/a.ts", "src/b.ts"], dependencies: [],
      }],
      communitiesCrossed: 1, godNodesAffected: 1, totalDependents: 2,
    };
    const out = formatGraphContextForLLM(ctx);
    expect(out).toContain("Blast Radius");
    expect(out).toContain("src/core.ts");
    expect(out).toContain("god node");
    expect(out).toContain("degree 15");
    expect(out).toContain("src/a.ts");
  });

  it("does not include Blast Radius section when no dependents and no god nodes", () => {
    const ctx: GraphContext = {
      files: [{
        file: "src/leaf.ts", nodeId: "n1", degree: 1, community: 0,
        isGodNode: false, dependents: [], dependencies: ["src/core.ts"],
      }],
      communitiesCrossed: 1, godNodesAffected: 0, totalDependents: 0,
    };
    const out = formatGraphContextForLLM(ctx);
    expect(out).not.toContain("Blast Radius");
  });

  it("includes Community Boundaries when changes span multiple communities", () => {
    const ctx: GraphContext = {
      files: [
        { file: "src/a.ts", nodeId: "n1", degree: 5, community: 0, isGodNode: false, dependents: ["x"], dependencies: [] },
        { file: "src/b.ts", nodeId: "n2", degree: 5, community: 1, isGodNode: false, dependents: ["y"], dependencies: [] },
      ],
      communitiesCrossed: 2, godNodesAffected: 0, totalDependents: 2,
    };
    const out = formatGraphContextForLLM(ctx);
    expect(out).toContain("Community Boundaries");
    expect(out).toContain("2 communities");
    expect(out).toContain("Community 0");
    expect(out).toContain("Community 1");
  });

  it("does not include Community Boundaries when only one community", () => {
    const ctx: GraphContext = {
      files: [{
        file: "src/a.ts", nodeId: "n1", degree: 10, community: 0,
        isGodNode: false, dependents: ["x"], dependencies: [],
      }],
      communitiesCrossed: 1, godNodesAffected: 0, totalDependents: 1,
    };
    const out = formatGraphContextForLLM(ctx);
    expect(out).not.toContain("Community Boundaries");
  });

  it("includes Risk Signals for god nodes and high-dependent files", () => {
    const ctx: GraphContext = {
      files: [{
        file: "src/core.ts", nodeId: "n1", degree: 20, community: 0,
        isGodNode: true,
        dependents: ["a", "b", "c", "d", "e", "f"],
        dependencies: [],
      }],
      communitiesCrossed: 1, godNodesAffected: 1, totalDependents: 6,
    };
    const out = formatGraphContextForLLM(ctx);
    expect(out).toContain("Risk Signals");
    expect(out).toContain("god node");
    expect(out).toContain("5+ dependents");
  });

  it("truncates dependents list beyond MAX_DEPENDENTS_LISTED (5)", () => {
    const ctx: GraphContext = {
      files: [{
        file: "src/core.ts", nodeId: "n1", degree: 20, community: 0,
        isGodNode: true,
        dependents: ["a", "b", "c", "d", "e", "f", "g"],
        dependencies: [],
      }],
      communitiesCrossed: 1, godNodesAffected: 1, totalDependents: 7,
    };
    const out = formatGraphContextForLLM(ctx);
    expect(out).toContain("+2 more");
  });
});
