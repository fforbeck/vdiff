import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../analyzers/metrics.js", () => ({
  computeMetrics: vi.fn(() => ({
    qualitySignal: 59,
    modularity: { score: 0.6, raw: 0.393 },
    acyclicity: { score: 1, raw: 0 },
    depth: { score: 0.42, raw: 11 },
    equality: { score: 0.48, raw: 0.524 },
    graph: { files: 10, dependencies: 15, communities: 3 },
    hotspots: [],
    cycles: [],
    chain: [],
    graphPath: "graphify-out/graph.json",
  })),
}));

vi.mock("../analyzers/git-health.js", () => ({
  computeGitHealth: vi.fn(() => ({
    churn: [{ file: "a.ts", commits: 5, authors: 2 }],
    busFactor: [],
    velocity: { commitsLast30d: 10, perWeek: 2 },
  })),
}));

vi.mock("../config/store.js", () => ({
  getConfig: vi.fn(() => ({})),
}));

import { metricsCommand } from "./metrics.js";
import { computeGitHealth } from "../analyzers/git-health.js";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("metricsCommand --no-git flag", () => {
  it("calls computeGitHealth when --no-git is not set", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await metricsCommand.parseAsync(["node", "metrics", "--graph", "graphify-out/graph.json"]);
    expect(computeGitHealth).toHaveBeenCalled();
    log.mockRestore();
  });

  it("does not call computeGitHealth when --no-git is set", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await metricsCommand.parseAsync(["node", "metrics", "--graph", "graphify-out/graph.json", "--no-git"]);
    expect(computeGitHealth).not.toHaveBeenCalled();
    log.mockRestore();
  });
});
