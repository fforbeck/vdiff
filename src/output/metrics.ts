import chalk from "chalk";
import type { MetricsResult, MetricResult, HotspotFile } from "../analyzers/metrics.js";
import type { GitHealthResult } from "../analyzers/git-health.js";

// ── Pretty format ──────────────────────────────────────────────────

export function formatMetricsPretty(result: MetricsResult): string {
  const sections: string[] = [];

  const line = chalk.cyan("─".repeat(50));

  // Header
  sections.push(`${line}\n${chalk.bold.cyan("  VDIFF METRICS")}\n${line}`);

  // Quality signal
  sections.push(formatQualitySignal(result.qualitySignal));

  // Metrics breakdown
  sections.push(formatMetricsBreakdown(result));

  // Hotspots
  if (result.hotspots.length > 0) {
    sections.push(formatHotspots(result.hotspots));
  }

  // Bottleneck chain
  if (result.chain.length > 1) {
    sections.push(formatChain(result.chain));
  }

  // Cycles
  if (result.cycles.length > 0) {
    sections.push(formatCycles(result.cycles));
  }

  // Git health
  if (result.gitHealth) {
    sections.push(formatGitHealth(result.gitHealth));
  }

  // Graph stats
  sections.push(formatGraphStats(result));

  // Footer
  const footerLines = [line];
  footerLines.push(chalk.dim(`  graph: ${result.graphPath}`));
  footerLines.push(line);
  sections.push(footerLines.join("\n"));

  return sections.join("\n\n");
}

function formatQualitySignal(signal: number): string {
  const lines: string[] = [];
  lines.push(chalk.bold.white("QUALITY SIGNAL") + chalk.dim(" (overall structural health, 0–100)"));
  lines.push("");

  const color = signal >= 70 ? chalk.green
    : signal >= 40 ? chalk.yellow
    : chalk.red;

  const barWidth = 20;
  const filled = Math.round((signal / 100) * barWidth);
  const empty = barWidth - filled;
  const bar = color("█".repeat(filled)) + chalk.dim("░".repeat(empty));

  lines.push(`  ${color.bold(String(signal))}  ${bar}`);

  return lines.join("\n");
}

function formatMetricsBreakdown(result: MetricsResult): string {
  const lines: string[] = [];
  lines.push(chalk.bold.white("STRUCTURAL METRICS") + chalk.dim(" (graph-based code health scores)"));
  lines.push("");

  const metrics: { name: string; metric: MetricResult; description: string }[] = [
    { name: "Modularity", metric: result.modularity, description: "Do files cluster into independent modules?" },
    { name: "Acyclicity", metric: result.acyclicity, description: "Are there circular dependencies?" },
    { name: "Depth",      metric: result.depth,      description: "How deep are dependency chains?" },
    { name: "Equality",   metric: result.equality,   description: "Is complexity evenly distributed?" },
  ];

  for (const { name, metric, description } of metrics) {
    const barWidth = 20;
    const filled = Math.round(metric.score * barWidth);
    const empty = barWidth - filled;

    const color = metric.score >= 0.7 ? chalk.green
      : metric.score >= 0.4 ? chalk.yellow
      : chalk.red;

    const bar = color("█".repeat(filled)) + chalk.dim("░".repeat(empty));
    const pct = (metric.score * 100).toFixed(0);

    lines.push(`  ${chalk.bold(name.padEnd(14))} ${bar}  ${color.bold(pct + "%")}`);
    lines.push(`  ${chalk.dim(description)}`);

    if (metric.detail) {
      lines.push(`  ${chalk.dim.italic(metric.detail)}`);
    }

    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

// ── Hotspots ────────────────────────────────────────────────────────

function formatHotspots(hotspots: HotspotFile[]): string {
  const lines: string[] = [];
  lines.push(chalk.bold.white("HOTSPOTS") + chalk.dim(" (most connected files by dependency count)"));
  lines.push("");

  const maxNameLen = Math.min(
    30,
    Math.max(...hotspots.map(h => h.file.length)),
  );

  lines.push(`  ${chalk.dim("file".padEnd(maxNameLen))}  ${chalk.dim("degree")}  ${chalk.dim("in")}  ${chalk.dim("out")}`);

  for (const h of hotspots) {
    const name = h.file.length > maxNameLen
      ? "…" + h.file.slice(-(maxNameLen - 1))
      : h.file.padEnd(maxNameLen);

    const color = h.degree >= 15 ? chalk.red : h.degree >= 8 ? chalk.yellow : chalk.white;
    lines.push(`  ${color(name)}  ${color.bold(String(h.degree).padStart(6))}  ${chalk.dim(String(h.inDegree).padStart(2))}  ${chalk.dim(String(h.outDegree).padStart(3))}`);
  }

  return lines.join("\n");
}

// ── Bottleneck chain ────────────────────────────────────────────────

function formatChain(chain: string[]): string {
  const lines: string[] = [];
  lines.push(chalk.bold.white("BOTTLENECK") + chalk.dim(" (longest dependency chain)"));
  lines.push("");

  const MAX_DISPLAY = 6;
  const display = chain.length <= MAX_DISPLAY
    ? chain
    : [...chain.slice(0, 3), "…", ...chain.slice(-2)];

  lines.push(`  ${chalk.dim("Depth:")} ${chalk.yellow.bold(String(chain.length - 1))} ${chalk.dim("levels")}`);
  lines.push(`  ${display.map(f => f === "…" ? chalk.dim("…") : chalk.cyan(f)).join(chalk.dim(" → "))}`);

  return lines.join("\n");
}

// ── Cycles ──────────────────────────────────────────────────────────

function formatCycles(cycles: string[][]): string {
  const lines: string[] = [];
  lines.push(chalk.bold.white("CYCLES") + chalk.dim(" (circular dependencies between files)"));
  lines.push("");

  lines.push(`  ${chalk.red.bold(String(cycles.length))} ${chalk.dim(`circular dependenc${cycles.length === 1 ? "y" : "ies"}`)}`);

  for (const cycle of cycles.slice(0, 3)) {
    const display = cycle.length <= 5
      ? cycle
      : [...cycle.slice(0, 4), `+${cycle.length - 4} more`];
    lines.push(`  ${chalk.red("⟳")} ${display.map(f => chalk.yellow(f)).join(chalk.dim(" ↔ "))}`);
  }

  if (cycles.length > 3) {
    lines.push(`  ${chalk.dim(`…and ${cycles.length - 3} more`)}`);
  }

  return lines.join("\n");
}

// ── Git health ──────────────────────────────────────────────────────

function formatGitHealth(git: GitHealthResult): string {
  const lines: string[] = [];
  lines.push(chalk.bold.white("GIT HEALTH") + chalk.dim(" (commit activity and ownership signals)"));
  lines.push("");

  // Velocity
  lines.push(`  ${chalk.dim("Velocity:")} ${chalk.bold(String(git.velocity.perWeek))} ${chalk.dim("commits/week")} ${chalk.dim(`(${git.velocity.commitsLast30d} in last 30d)`)}`);
  lines.push("");

  // Churn
  if (git.churn.length > 0) {
    lines.push(`  ${chalk.dim("Churn (last 90d)")}`);

    const maxNameLen = Math.min(
      35,
      Math.max(...git.churn.slice(0, 5).map(c => c.file.length)),
    );

    for (const entry of git.churn.slice(0, 5)) {
      const name = entry.file.length > maxNameLen
        ? "…" + entry.file.slice(-(maxNameLen - 1))
        : entry.file.padEnd(maxNameLen);

      const authorTag = entry.authors === 1
        ? chalk.red(" ⚠ bus factor")
        : chalk.dim(` ${entry.authors} authors`);

      lines.push(`  ${chalk.white(name)}  ${chalk.bold(String(entry.commits).padStart(3))} commits${authorTag}`);
    }
  }

  // Bus factor warnings
  if (git.busFactor.length > 0) {
    lines.push("");
    lines.push(`  ${chalk.red.bold("⚠ Bus Factor Risk")} ${chalk.dim(`(${git.busFactor.length} file${git.busFactor.length === 1 ? "" : "s"} with single author, ≥3 commits)`)}`);
    for (const entry of git.busFactor.slice(0, 3)) {
      const shortFile = entry.file.length > 35
        ? "…" + entry.file.slice(-34)
        : entry.file;
      lines.push(`  ${chalk.yellow(shortFile)} ${chalk.dim(`→ ${entry.author}`)}`);
    }
  }

  return lines.join("\n");
}

// ── Graph stats ────────────────────────────────────────────────────

function formatGraphStats(result: MetricsResult): string {
  const lines: string[] = [];
  lines.push(chalk.bold.white("GRAPH") + chalk.dim(" (dependency graph summary)"));
  lines.push("");

  const parts = [
    `${result.graph.files} files`,
    `${result.graph.dependencies} dependencies`,
    `${result.graph.communities} communities`,
    `${result.cycles.length} cycles`,
  ];

  lines.push(`  ${chalk.dim(parts.join(" · "))}`);

  return lines.join("\n");
}

// ── JSON format ────────────────────────────────────────────────────

export const METRICS_SCHEMA_VERSION = 2;

export function formatMetricsJSON(result: MetricsResult): string {
  return JSON.stringify({
    version: METRICS_SCHEMA_VERSION,
    quality_signal: result.qualitySignal,
    quality_signal_scale: 100,
    metrics: {
      modularity:  { score: result.modularity.score, raw: result.modularity.raw },
      acyclicity:  { score: result.acyclicity.score, raw: result.acyclicity.raw },
      depth:       { score: result.depth.score, raw: result.depth.raw },
      equality:    { score: result.equality.score, raw: result.equality.raw },
    },
    graph: result.graph,
    hotspots: result.hotspots,
    cycles: result.cycles,
    chain: result.chain,
    git_health: result.gitHealth ?? null,
  }, null, 2);
}
