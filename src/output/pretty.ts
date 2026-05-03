import chalk from "chalk";
import type { AnalysisResult, FindingCaps } from "./types/result.js";
import type { Fact, BehavioralChange } from "./types/facts.js";
import type { Inference, MissingEvidence } from "./types/findings.js";
import type { Verdict } from "./types/verdict.js";
import type { SpecAlignment, ReviewFocusItem } from "./types/review.js";
import type { Severity, Confidence } from "./types/common.js";
import { SEVERITY_ORDER } from "./types/common.js";
import { DEFAULT_FINDING_CAPS } from "./types/result.js";
import type { FindingDelta } from "../reviews/types.js";
import { hasMeaningfulDelta } from "../reviews/store.js";
import type { GraphContext } from "../parsers/graph.js";
import type { MetricsResult } from "../analyzers/metrics.js";

const CATEGORY_DESCRIPTIONS: Record<string, string> = {
  auth: "authentication or authorization logic",
  billing: "payment, subscription, or pricing logic",
  data: "data integrity, validation, or persistence",
  test: "test coverage or assertions",
  security: "security-sensitive operations",
  performance: "performance-critical code paths",
  logic: "core business logic",
  config: "configuration or environment settings",
  routing: "navigation or route handling",
  data_contract: "schema, API contract, or payload shape",
  observability: "logging, monitoring, or error visibility",
  ui_state: "UI state management or rendering",
  test_integrity: "test reliability or assertion strength",
  other: "general concern",
};

export interface FormatOptions {
  verbose?: boolean;
  minSeverity?: Severity;
  findingCaps?: FindingCaps;
}

function aboveThreshold(severity: Severity, min: Severity): boolean {
  return SEVERITY_ORDER[severity] <= SEVERITY_ORDER[min];
}

export function formatPretty(result: AnalysisResult, options: FormatOptions = {}): string {
  const { verbose = false, minSeverity = verbose ? "low" : "high" } = options;
  const caps = verbose ? undefined : (options.findingCaps ?? DEFAULT_FINDING_CAPS);
  const sections: string[] = [];

  const visibleInferences = result.inferences.filter(i => aboveThreshold(i.severity, minSeverity));
  const hiddenInferences = result.inferences.length - visibleInferences.length;
  const visibleME = result.missingEvidence;
  const hasVisibleFindings = visibleInferences.length > 0 || visibleME.length > 0;

  // HEADER + VERDICT + SUMMARY (always full)
  sections.push(formatHeader());
  if (result.verdict) {
    sections.push(formatVerdict(result.verdict, verbose, result.specAlignments));
  }
  sections.push(formatSummary(result, verbose));

  // ACTIONS — verbose only as separate section; compact shows inline in verdict
  if (verbose && result.verdict && result.verdict.actions.length > 0) {
    sections.push(formatActions(result.verdict.actions, verbose));
  }

  // IMPACT — compact: stats + top 1; verbose: all dependents
  if (result.graphContext) {
    const impactSection = formatImpact(result.graphContext, result.summary.filesChanged, verbose);
    if (impactSection) sections.push(impactSection);
  }

  // STRUCTURAL HEALTH — verbose only (quality signal shown in footer for compact)
  if (verbose && result.structuralMetrics) {
    sections.push(formatStructuralHealth(result.structuralMetrics, verbose));
  }

  // SPEC ALIGNMENT — compact: bar + stats + top 1; verbose: all items
  if (result.specAlignments) {
    sections.push(formatSpecAlignment(result.specAlignments, verbose));
  }

  // FINDINGS — compact: stats + top 1; verbose: all findings
  // Skip findings section when not_ready is solely due to spec contradictions (no high-severity inferences)
  const hasHighInference = result.inferences.some(i => i.severity === "high");
  const hasContradictedSpec = result.specAlignments?.some(s => s.status === "contradicted");
  const specDrivesNotReady = result.verdict?.mergeReady === "not_ready" && hasContradictedSpec && !hasHighInference;

  if (specDrivesNotReady) {
    // Spec contradiction is the finding — no need for redundant FINDINGS section
  } else if (hasVisibleFindings) {
    sections.push(formatFindings(visibleInferences, visibleME, verbose, caps));
  } else if (result.inferences.length === 0 && result.missingEvidence.length === 0) {
    if (verbose && result.verdict?.cautionReasons && result.verdict.cautionReasons.length > 0) {
      sections.push(formatCautionReasons(result.verdict.cautionReasons));
    } else if (result.verdict?.mergeReady === "ready") {
      sections.push(chalk.green.bold("  No risks or missing evidence detected."));
    }
  }

  // DELTA — verbose only (compact shows summary in footer)
  if (verbose && result.findingDelta && hasMeaningfulDelta(result.findingDelta)) {
    sections.push(formatDelta(result.findingDelta, verbose));
  }

  // CHANGES + FOCUS — verbose only
  if (verbose) {
    const hasFacts = result.facts.length > 0;
    const hasAST = result.behavioralChanges && result.behavioralChanges.length > 0;
    if (hasFacts || hasAST) {
      sections.push(formatChanges(result.facts, result.behavioralChanges ?? []));
    }
    if (hasVisibleFindings && result.reviewFocus.length > 0) {
      sections.push(formatReviewFocus(result.reviewFocus));
    }
  }

  sections.push(formatFooter(result, visibleInferences, visibleME, hiddenInferences, verbose, caps));

  return sections.join("\n\n");
}

function formatHeader(): string {
  const line = chalk.cyan("─".repeat(50));
  return `${line}\n${chalk.bold.cyan("  VDIFF ANALYSIS")}\n${line}`;
}

export function formatVerdict(verdict: Verdict, verbose = false, specAlignments?: SpecAlignment[]): string {
  const lines: string[] = [];

  const readinessConfig = {
    ready:     { icon: "\u2713", color: chalk.green, label: "Ready to merge" },
    caution:   { icon: "\u26A0", color: chalk.yellow, label: "Merge with caution" },
    not_ready: { icon: "\u2717", color: chalk.red, label: "Not ready to merge" },
  } as const;

  const cfg = readinessConfig[verdict.mergeReady];
  lines.push(chalk.bold.blue("VERDICT"));
  lines.push("");
  lines.push(`  ${cfg.color.bold(cfg.icon)} ${cfg.color.bold(cfg.label)}`);

  // Show contradicted specs prominently for not_ready verdicts
  if (verdict.mergeReady === "not_ready" && specAlignments) {
    const contradicted = specAlignments.filter(s => s.status === "contradicted");
    for (const spec of contradicted) {
      lines.push(`  ${chalk.red("✗")} ${chalk.red("Spec contradicted:")} ${spec.requirement}`);
    }
  }

  // Show first caution reason under the verdict line
  if (verdict.mergeReady === "caution" && verdict.cautionReasons && verdict.cautionReasons.length > 0) {
    lines.push(`  ${chalk.dim(verdict.cautionReasons[0])}`);
  }

  lines.push("");

  const barDots = 5;
  const filled = verdict.riskScore === 0 ? 0
    : Math.min(Math.ceil(verdict.riskScore / 20), barDots);
  const empty = barDots - filled;
  const riskLevel = filled <= 1 ? "low" : filled <= 3 ? "moderate" : "high";
  const dotColor = riskLevel === "low" ? chalk.green : riskLevel === "moderate" ? chalk.yellow : chalk.red;
  const bar = dotColor("\u25CF".repeat(filled)) + chalk.dim("\u25CB".repeat(empty));

  const riskLabels = [
    riskLevel === "low" ? chalk.green.bold("[Low]") : chalk.dim("Low"),
    riskLevel === "moderate" ? chalk.yellow.bold("[Moderate]") : chalk.dim("Moderate"),
    riskLevel === "high" ? chalk.red.bold("[High]") : chalk.dim("High"),
  ].join(chalk.dim(" \u00B7 "));

  lines.push(`  ${chalk.bold("Risk:")}  ${bar}  ${riskLabels}`);

  if (verdict.keyRisks.length > 0) {
    lines.push(`  ${chalk.dim(`${verdict.keyRisks.length} risk${verdict.keyRisks.length !== 1 ? "s" : ""} identified — see FINDINGS section below`)}`);
  }

  // In compact mode, show top actions on separate lines (truncated); in verbose mode, full ACTIONS section is shown separately
  if (!verbose && verdict.actions && verdict.actions.length > 0) {
    lines.push("");
    const topActions = verdict.actions.slice(0, 3);
    for (const action of topActions) {
      const icon = action.priority === "required" ? chalk.red("!") : chalk.yellow("→");
      const label = action.label.length > 65 ? action.label.slice(0, 62) + "..." : action.label;
      lines.push(`  ${icon} ${label}`);
    }
    if (verdict.actions.length > 3) {
      lines.push(chalk.dim(`  ... ${verdict.actions.length - 3} more (use -v to expand)`));
    }
  }

  return lines.join("\n");
}

function formatCautionReasons(reasons: string[]): string {
  const lines: string[] = [];
  lines.push(chalk.yellow.bold("  ⚠ Review recommended"));
  lines.push("");
  for (const reason of reasons) {
    lines.push(`    ${chalk.yellow("•")} ${chalk.dim(reason)}`);
  }
  return lines.join("\n");
}

function formatActions(actions: import("./types.js").Action[], verbose = false): string {
  const lines: string[] = [];
  lines.push(chalk.bold.hex("#00CED1")("ACTIONS"));
  lines.push("");

  const priorityConfig = {
    required: { icon: "!", color: chalk.red, label: "required" },
    recommended: { icon: "→", color: chalk.yellow, label: "recommended" },
    optional: { icon: "○", color: chalk.dim, label: "optional" },
  } as const;

  const showActions = verbose ? actions : actions.slice(0, 3);

  for (const action of showActions) {
    const cfg = priorityConfig[action.priority];
    const icon = cfg.color(cfg.icon);
    const label = action.label;
    lines.push(`  ${icon} ${label}`);
  }

  if (!verbose && actions.length > 3) {
    lines.push(chalk.dim(`  ... ${actions.length - 3} more (use -v to expand)`));
  }

  return lines.join("\n");
}

function formatSummary(result: AnalysisResult, verbose = false): string {
  const { summary } = result;
  const stats = chalk.dim(`${summary.filesChanged} files`) +
    chalk.green(` +${summary.linesAdded}`) +
    chalk.red(` -${summary.linesRemoved}`);

  const lines = [
    chalk.bold.white("CHANGE"),
    "",
    `  ${summary.description}`,
  ];

  if (verbose && summary.systemImplication) {
    lines.push("");
    lines.push(`  ${chalk.cyan("Implication:")} ${chalk.dim.italic(summary.systemImplication)}`);
  }

  lines.push("");
  lines.push(`  ${stats}`);

  return lines.join("\n");
}

const GOD_NODE_THRESHOLD = 0.10;
const SHARED_DEP_THRESHOLD = 3;
const HIGH_DEPENDENT_THRESHOLD = 15;
const MODERATE_DEPENDENT_THRESHOLD = 5;

type ImpactLevel = "high" | "moderate" | "low";

export function computeImpactLevel(gc: GraphContext): ImpactLevel {
  if (gc.godNodesAffected > 0 || gc.totalDependents >= HIGH_DEPENDENT_THRESHOLD) return "high";
  const hasShared = gc.files.some(f => f.dependents.length >= SHARED_DEP_THRESHOLD);
  if (hasShared || gc.totalDependents >= MODERATE_DEPENDENT_THRESHOLD) return "moderate";
  return "low";
}

export function formatImpact(gc: GraphContext, filesChanged: number, verbose = false): string | null {
  if (gc.files.length === 0) return null;

  const level = computeImpactLevel(gc);

  const lines: string[] = [];
  lines.push(chalk.hex("#FF8C00").bold("IMPACT"));
  lines.push("");

  const levelIndex = level === "low" ? 1 : level === "moderate" ? 3 : 5;
  const barDots = 5;
  const filled = Math.min(levelIndex, barDots);
  const empty = barDots - filled;
  const dotColor = level === "low" ? chalk.green : level === "moderate" ? chalk.yellow : chalk.red;
  const bar = dotColor("●".repeat(filled)) + chalk.dim("○".repeat(empty));

  const labels = [
    level === "low" ? chalk.green.bold("[Low]") : chalk.dim("Low"),
    level === "moderate" ? chalk.yellow.bold("[Moderate]") : chalk.dim("Moderate"),
    level === "high" ? chalk.red.bold("[High]") : chalk.dim("High"),
  ].join(chalk.dim(" · "));

  lines.push(`  ${bar}  ${labels}`);

  const summary = level === "low" && gc.totalDependents === 0
    ? `You changed ${filesChanged} file${filesChanged !== 1 ? "s" : ""}. All leaf files, no shared dependencies.`
    : `You changed ${filesChanged} file${filesChanged !== 1 ? "s" : ""}. ${gc.totalDependents} other file${gc.totalDependents !== 1 ? "s" : ""} depend on them.`;
  lines.push(`  ${chalk.dim(summary)}`);

  if (level !== "low") {
    const tagged = gc.files
      .filter(f => f.dependents.length > 0)
      .sort((a, b) => b.dependents.length - a.dependents.length);

    const showFiles = verbose ? tagged : tagged.slice(0, 1);
    if (showFiles.length > 0) lines.push("");

    for (const file of showFiles) {
      const tag = file.isGodNode
        ? chalk.red("[core]  ")
        : file.dependents.length >= SHARED_DEP_THRESHOLD
          ? chalk.yellow("[shared]")
          : chalk.dim("[leaf]  ");
      const depCount = chalk.dim(`\u2192 ${file.dependents.length} dependent${file.dependents.length !== 1 ? "s" : ""}`);
      lines.push(`  ${tag}  ${chalk.dim(file.file)}  ${depCount}`);
    }

    if (!verbose && tagged.length > 1) {
      lines.push(chalk.dim(`  ... ${tagged.length - 1} more (use -v to expand)`));
    }
  }

  return lines.join("\n");
}

// ── Structural Health ────────────────────────────────────────────────────────

function metricBar(score: number, width: number = 10): string {
  const filled = Math.round(score * width);
  const empty = width - filled;
  const color = score >= 0.7 ? chalk.green : score >= 0.4 ? chalk.yellow : chalk.red;
  return color("█".repeat(filled)) + chalk.dim("░".repeat(empty));
}

function getMetricRiskNote(metricName: string, score: number, metrics: MetricsResult): string | undefined {
  if (score >= 0.5) return undefined;

  switch (metricName) {
    case "Modularity":
      return score < 0.3
        ? "High coupling: refactors will likely ripple across modules"
        : "Moderate coupling: consider extracting shared code into modules";
    case "Acyclicity":
      return "Circular dependencies detected: can cause build/test issues";
    case "Depth":
      return score < 0.3
        ? `Deep chains (${metrics.depth.raw} levels): debugging and testing are harder`
        : "Moderate depth: consider flattening some dependency chains";
    case "Equality": {
      const detail = metrics.equality.detail ?? "";
      const maxMatch = detail.match(/max degree=(\d+)\s*\(([^)]+)\)/);
      if (maxMatch) {
        const [, degree, file] = maxMatch;
        return `${file} is a bottleneck (${degree} dependents) - changes here ripple widely`;
      }
      return "Uneven distribution: some files have disproportionate coupling";
    }
    default:
      return undefined;
  }
}

function formatStructuralHealth(metrics: MetricsResult, verbose = false): string {
  const lines: string[] = [];

  const signalColor = metrics.qualitySignal >= 70 ? chalk.green
    : metrics.qualitySignal >= 40 ? chalk.yellow
    : chalk.red;

  lines.push(chalk.bold.white("STRUCTURAL HEALTH"));
  lines.push("");

  const barWidth = 20;
  const filled = Math.round((metrics.qualitySignal / 100) * barWidth);
  const empty = barWidth - filled;
  const signalBar = signalColor("█".repeat(filled)) + chalk.dim("░".repeat(empty));

  if (verbose) {
    lines.push(`  ${signalColor.bold(String(metrics.qualitySignal))}  ${signalBar}`);
    lines.push("");

    const items: { name: string; score: number; description: string; detail?: string }[] = [
      { name: "Modularity", score: metrics.modularity.score, description: "Do files cluster into independent modules?", detail: metrics.modularity.detail },
      { name: "Acyclicity", score: metrics.acyclicity.score, description: "Are there circular dependencies?", detail: metrics.acyclicity.detail },
      { name: "Depth",      score: metrics.depth.score,      description: "How deep are dependency chains?", detail: metrics.depth.detail },
      { name: "Equality",   score: metrics.equality.score,   description: "Is complexity evenly distributed?", detail: metrics.equality.detail },
    ];

    for (const item of items) {
      const color = item.score >= 0.7 ? chalk.green : item.score >= 0.4 ? chalk.yellow : chalk.red;
      const pct = (item.score * 100).toFixed(0);
      lines.push(`  ${chalk.bold(item.name.padEnd(14))} ${metricBar(item.score, 20)}  ${color.bold(pct + "%")}`);
      lines.push(`  ${chalk.dim(item.description)}`);

      const riskNote = getMetricRiskNote(item.name, item.score, metrics);
      if (riskNote) {
        lines.push(`  ${chalk.yellow("→")} ${chalk.yellow.italic(riskNote)}`);
      } else if (item.detail) {
        lines.push(`  ${chalk.dim.italic(item.detail)}`);
      }
      lines.push("");
    }

    lines.push(`  ${chalk.dim(`${metrics.graph.files} files · ${metrics.graph.dependencies} dependencies · ${metrics.graph.communities} communities`)}`);
  } else {
    // Compact: one line with quality bar + risk note + hint
    const items = [
      { name: "Modularity", score: metrics.modularity.score },
      { name: "Acyclicity", score: metrics.acyclicity.score },
      { name: "Depth", score: metrics.depth.score },
      { name: "Equality", score: metrics.equality.score },
    ];
    const worst = items.reduce((a, b) => a.score < b.score ? a : b);
    const riskNote = getMetricRiskNote(worst.name, worst.score, metrics);

    let compactLine = `  ${signalColor.bold(String(metrics.qualitySignal))}  ${signalBar}`;
    if (riskNote) {
      compactLine += ` ${chalk.dim("·")} ${chalk.yellow.italic(riskNote)}`;
    }
    compactLine += ` ${chalk.dim("· use -v to expand")}`;
    lines.push(compactLine);
  }

  return lines.join("\n");
}

const SPEC_STATUS_CONFIG: Record<string, { icon: string; color: typeof chalk }> = {
  implemented: { icon: "✓", color: chalk.green },
  partial: { icon: "◐", color: chalk.yellow },
  not_addressed: { icon: "–", color: chalk.dim },
  contradicted: { icon: "✗", color: chalk.red },
};

function formatSpecAlignment(alignments: SpecAlignment[], verbose = false): string {
  const lines: string[] = [];

  if (alignments.length === 0) {
    lines.push(chalk.bold.yellow("SPEC ALIGNMENT"));
    lines.push("");
    lines.push(chalk.dim("  No requirements matched the changed files."));
    return lines.join("\n");
  }

  const counts = { implemented: 0, partial: 0, not_addressed: 0, contradicted: 0 };
  for (const a of alignments) counts[a.status]++;

  // Compact mode: collapse to single line when 100% implemented (no issues)
  const allImplemented = counts.implemented === alignments.length;
  if (!verbose && allImplemented) {
    return `${chalk.bold.yellow("SPEC")}  ${chalk.green("✓")} ${chalk.green.bold(`${alignments.length}/${alignments.length} addressed`)}`;
  }

  lines.push(chalk.bold.yellow("SPEC ALIGNMENT") + chalk.dim(`  (${alignments.length} requirement${alignments.length !== 1 ? "s" : ""} checked)`));
  lines.push("");

  const total = alignments.length;
  const addressed = counts.implemented;
  const barWidth = 20;
  const filledGreen = Math.round((counts.implemented / total) * barWidth);
  const filledYellow = Math.round((counts.partial / total) * barWidth);
  const filled = Math.min(filledGreen + filledYellow, barWidth);
  const empty = barWidth - filled;
  const bar = chalk.green("█".repeat(filledGreen))
    + chalk.yellow("█".repeat(filledYellow))
    + chalk.dim("░".repeat(empty));
  const pct = Math.round((addressed / total) * 100);
  lines.push(`  ${bar} ${addressed}/${total} addressed (${pct}%)`);
  lines.push("");

  const parts: string[] = [];
  if (counts.implemented > 0) parts.push(chalk.green(`${counts.implemented} implemented`));
  if (counts.partial > 0) parts.push(chalk.yellow(`${counts.partial} partial`));
  if (counts.not_addressed > 0) parts.push(chalk.dim(`${counts.not_addressed} not addressed`));
  if (counts.contradicted > 0) parts.push(chalk.red(`${counts.contradicted} contradicted`));
  lines.push(`  ${parts.join(chalk.dim(" · "))}`);

  const itemsToShow = verbose ? alignments : pickTopSpecItems(alignments, 1);

  if (itemsToShow.length > 0) lines.push("");

  for (const a of itemsToShow) {
    const config = SPEC_STATUS_CONFIG[a.status] ?? SPEC_STATUS_CONFIG.not_addressed;
    const badge = config.color(`[${a.status.replace("_", " ")}]`);
    const icon = config.color(config.icon);

    lines.push(`  ${icon} ${badge}  ${a.requirement}`);
    if (a.file) {
      lines.push(`      ${chalk.dim(a.file)}`);
    }
    lines.push(`      ${chalk.dim(a.evidence)}`);
    lines.push("");
  }

  if (!verbose && alignments.length > itemsToShow.length) {
    lines.push(chalk.dim(`  ... ${alignments.length - itemsToShow.length} more (use -v to expand)`));
  }

  return lines.join("\n").trimEnd();
}

const SPEC_STATUS_PRIORITY: Record<string, number> = {
  contradicted: 0,
  partial: 1,
  not_addressed: 2,
  implemented: 3,
};

function pickTopSpecItems(alignments: SpecAlignment[], count: number): SpecAlignment[] {
  return [...alignments]
    .sort((a, b) => (SPEC_STATUS_PRIORITY[a.status] ?? 3) - (SPEC_STATUS_PRIORITY[b.status] ?? 3))
    .slice(0, count);
}

const SECURITY_STDLIB = new Set([
  "child_process", "cluster", "crypto", "dgram", "dns",
  "http", "http2", "https", "inspector", "net",
  "tls", "vm", "worker_threads",
]);

const MUNDANE_STDLIB = new Set([
  "assert", "async_hooks", "buffer", "console", "constants",
  "diagnostics_channel", "domain", "events", "fs", "module",
  "os", "path", "perf_hooks", "process", "punycode", "querystring",
  "readline", "repl", "stream", "string_decoder", "sys", "timers",
  "trace_events", "tty", "url", "util", "v8", "wasi", "zlib",
]);

function parseImportSource(change: BehavioralChange): string | null {
  if (change.type !== "new_cross_module_import") return null;
  const match = change.detail.match(/^New external import: "(.+)"$/);
  if (!match) return null;
  return match[1].replace(/^node:/, "").split("/")[0];
}

function isMundaneStdlibImport(change: BehavioralChange): boolean {
  const source = parseImportSource(change);
  if (!source) return false;
  return MUNDANE_STDLIB.has(source) && !SECURITY_STDLIB.has(source);
}

function summarizeNewFileChanges(changes: BehavioralChange[]): string {
  let exports = 0, tryCatch = 0, throws = 0;
  const importSources: string[] = [];
  let mundaneCount = 0;

  for (const c of changes) {
    switch (c.type) {
      case "export_added": exports++; break;
      case "new_cross_module_import": {
        const source = parseImportSource(c);
        if (source && MUNDANE_STDLIB.has(source)) {
          mundaneCount++;
        } else if (source) {
          importSources.push(source);
        } else {
          importSources.push(c.detail.replace(/^New external import: "(.+)"$/, "$1"));
        }
        break;
      }
      case "error_handling_added": tryCatch++; break;
      case "new_throw": throws++; break;
    }
  }

  const parts: string[] = [];
  if (exports > 0) parts.push(`${exports} export${exports > 1 ? "s" : ""}`);
  if (tryCatch > 0) parts.push(`${tryCatch} try/catch`);
  if (throws > 0) parts.push(`${throws} throw${throws > 1 ? "s" : ""}`);

  if (importSources.length > 0) {
    let importStr = `imports: ${importSources.join(", ")}`;
    if (mundaneCount > 0) importStr += ` (+${mundaneCount} stdlib)`;
    parts.push(importStr);
  } else if (mundaneCount > 0) {
    parts.push(`${mundaneCount} stdlib import${mundaneCount > 1 ? "s" : ""}`);
  }

  return parts.join(", ") || "no structural signals";
}

const BREAKING_TYPES = new Set([
  "signature_changed", "export_removed", "error_handling_removed", "throw_removed", "function_grew",
]);

const CHANGE_TYPE_LABELS: Record<string, string> = {
  signature_changed: "sig",
  export_removed: "exp-",
  error_handling_removed: "err-",
  throw_removed: "throw-",
  function_grew: "grew",
};

function buildStructuralSummary(changes: BehavioralChange[]): string {
  let exports = 0, sigChanges = 0, errRemoved = 0, newImports = 0, throwChanges = 0, functionsGrew = 0, noTestCoChange = 0;
  for (const c of changes) {
    if (c.isNewFile) continue;
    if (isMundaneStdlibImport(c)) continue;
    switch (c.type) {
      case "export_added": exports++; break;
      case "export_removed": exports--; break;
      case "signature_changed": sigChanges++; break;
      case "error_handling_removed": errRemoved++; break;
      case "error_handling_added": break;
      case "new_cross_module_import": newImports++; break;
      case "new_throw": throwChanges++; break;
      case "throw_removed": throwChanges++; break;
      case "function_grew": functionsGrew++; break;
      case "no_test_co_change": noTestCoChange++; break;
    }
  }

  const parts: string[] = [];
  if (exports > 0) parts.push(`${exports} new export${exports !== 1 ? "s" : ""}`);
  if (exports < 0) parts.push(`${Math.abs(exports)} export${exports !== -1 ? "s" : ""} removed`);
  if (sigChanges > 0) parts.push(`${sigChanges} signature${sigChanges !== 1 ? "s" : ""} changed`);
  if (errRemoved > 0) parts.push(`${errRemoved} error path${errRemoved !== 1 ? "s" : ""} removed`);
  if (newImports > 0) parts.push(`${newImports} new import${newImports !== 1 ? "s" : ""}`);
  if (throwChanges > 0) parts.push(`${throwChanges} throw change${throwChanges !== 1 ? "s" : ""}`);
  if (functionsGrew > 0) parts.push(`${functionsGrew} function${functionsGrew !== 1 ? "s" : ""} grew`);
  if (noTestCoChange > 0) parts.push(`${noTestCoChange} file${noTestCoChange !== 1 ? "s" : ""} without test changes`);

  const newFiles = new Set(changes.filter(c => c.isNewFile).map(c => c.file)).size;
  if (newFiles > 0) parts.push(`${newFiles} new file${newFiles !== 1 ? "s" : ""}`);

  return parts.join(" \u00b7 ");
}

function formatChanges(facts: Fact[], changes: BehavioralChange[]): string {
  const noTestCount = changes.filter(c => c.type === "no_test_co_change").length;
  const structSummary = changes.length > 0 ? buildStructuralSummary(changes) : "";

  const lines = [
    chalk.bold.white("CHANGES"),
    "",
  ];

  if (noTestCount > 0) {
    lines.push(`  ${chalk.yellow.bold("⚠")} ${chalk.yellow.bold(`${noTestCount} file${noTestCount !== 1 ? "s" : ""} changed without test changes`)}`);
    lines.push("");
  }

  const summaryWithoutTests = changes.length > 0
    ? buildStructuralSummary(changes.filter(c => c.type !== "no_test_co_change"))
    : "";
  if (summaryWithoutTests) {
    lines.push(`  ${chalk.dim(summaryWithoutTests)}`);
    lines.push("");
  }

  // Group facts and breaking AST changes by file
  const factsByFile = new Map<string, Fact[]>();
  const noFile: Fact[] = [];
  for (const fact of facts) {
    const key = fact.file && fact.file !== "unknown" ? fact.file : "";
    if (key) {
      const group = factsByFile.get(key) ?? [];
      group.push(fact);
      factsByFile.set(key, group);
    } else {
      noFile.push(fact);
    }
  }

  const breakingByFile = new Map<string, BehavioralChange[]>();
  const newFileSet = new Set<string>();
  for (const change of changes) {
    if (change.isNewFile) {
      newFileSet.add(change.file);
      continue;
    }
    if (!BREAKING_TYPES.has(change.type)) continue;
    const group = breakingByFile.get(change.file) ?? [];
    group.push(change);
    breakingByFile.set(change.file, group);
  }

  // All files that appear in either facts or breaking changes
  const allFiles = [...new Set([...factsByFile.keys(), ...breakingByFile.keys()])];
  // New files that have no facts
  const orphanNewFiles = [...newFileSet].filter(f => !allFiles.includes(f));

  let fileNum = 0;
  for (const file of allFiles) {
    fileNum++;
    const isNew = newFileSet.has(file);
    const prefix = isNew ? `${chalk.magenta("[new]")} ` : "";
    const num = chalk.dim(`${fileNum}.`);
    lines.push(`  ${num} ${prefix}${chalk.bold(file)}`);

    const observations = factsByFile.get(file) ?? [];
    for (const fact of observations) {
      lines.push(`     ${chalk.dim("\u2013")} ${fact.observation}`);
      if (fact.before && fact.after) {
        lines.push(chalk.red(`           was: ${fact.before}`));
        lines.push(chalk.green(`           now: ${fact.after}`));
      } else if (fact.before) {
        lines.push(chalk.red(`           was: ${fact.before}`));
      } else if (fact.after) {
        lines.push(chalk.green(`           now: ${fact.after}`));
      }
    }

    const breaking = breakingByFile.get(file) ?? [];
    for (const change of breaking) {
      const label = chalk.red(`[${CHANGE_TYPE_LABELS[change.type] ?? change.type}]`);
      let line = `     ${label}`;
      if (change.symbol) line += ` ${chalk.white(change.symbol)}`;
      line += ` ${chalk.dim("\u2014")} ${change.detail}`;
      lines.push(line);

      if (change.before && change.after) {
        lines.push(chalk.red(`           was: ${change.before}`));
        lines.push(chalk.green(`           now: ${change.after}`));
      } else if (change.before) {
        lines.push(chalk.red(`           was: ${change.before}`));
      }
    }

    lines.push("");
  }

  for (const file of orphanNewFiles) {
    fileNum++;
    const num = chalk.dim(`${fileNum}.`);
    const fileChanges = changes.filter(c => c.file === file);
    const summary = summarizeNewFileChanges(fileChanges);
    lines.push(`  ${num} ${chalk.magenta("[new]")} ${chalk.dim(file)} ${chalk.dim("\u2014")} ${summary}`);
    lines.push("");
  }

  for (const fact of noFile) {
    lines.push(`  ${chalk.dim("\u2013")} ${fact.observation}`);
    if (fact.before && fact.after) {
      lines.push(chalk.red(`       was: ${fact.before}`));
      lines.push(chalk.green(`       now: ${fact.after}`));
    } else if (fact.before) {
      lines.push(chalk.red(`       was: ${fact.before}`));
    } else if (fact.after) {
      lines.push(chalk.green(`       now: ${fact.after}`));
    }
  }

  return lines.join("\n");
}

function formatDelta(delta: FindingDelta, verbose = false): string {
  const lines: string[] = [];

  const ago = delta.priorSessionTimestamp
    ? formatTimeAgo(delta.priorSessionTimestamp)
    : "previous review";

  lines.push(chalk.bold.cyan("REVIEW DELTA") + chalk.dim(`  (vs ${ago})`));
  lines.push("");

  const deltaParts: string[] = [];
  if (delta.resolved.length > 0) deltaParts.push(chalk.green(`${delta.resolved.length} resolved`));
  if (delta.reopened.length > 0) deltaParts.push(chalk.red(`${delta.reopened.length} reopened`));
  if (delta.open.length > 0) deltaParts.push(chalk.yellow(`${delta.open.length} open`));

  if (deltaParts.length > 0) {
    lines.push(`  ${deltaParts.join(chalk.dim(" · "))}`);
    lines.push("");
  }

  const allEntries = [
    ...delta.resolved.map(e => ({ ...e, type: "resolved" as const })),
    ...delta.reopened.map(e => ({ ...e, type: "reopened" as const })),
    ...delta.open.map(e => ({ ...e, type: "open" as const })),
  ];

  const showEntries = verbose ? allEntries : allEntries.slice(0, 1);

  for (const entry of showEntries) {
    const f = entry.finding;
    if (entry.type === "resolved") {
      lines.push(`  ${chalk.green("[resolved]")}  ${chalk.dim(`#${f.id}`)} ${f.claim}`);
      lines.push(`                ${chalk.dim(`\u2014 ${f.resolutionReason ?? "resolved"}`)}`);
    } else if (entry.type === "reopened") {
      lines.push(`  ${chalk.red("[reopened]")}  ${chalk.dim(`#${f.id}`)} ${f.claim}`);
    } else {
      lines.push(`  ${chalk.yellow("[open]")}      ${chalk.dim(`#${f.id}`)} ${f.claim}`);
    }
  }

  if (!verbose && allEntries.length > 1) {
    lines.push(chalk.dim(`  ... ${allEntries.length - 1} more (use -v to expand)`));
  }

  if (allEntries.length > 0) {
    lines.push("");
    lines.push(chalk.dim("  Dismiss: vdiff dismiss <#>"));
  }

  return lines.join("\n");
}

function formatTimeAgo(isoTimestamp: string): string {
  const diff = Date.now() - new Date(isoTimestamp).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function formatReviewFocus(items: ReviewFocusItem[]): string {
  const visible = items.slice(0, 5);
  const uniqueFiles = new Set(visible.map(i => i.file)).size;

  const lines = [
    chalk.bold.green("FOCUS"),
    "",
    `  ${chalk.dim(`${visible.length} target${visible.length !== 1 ? "s" : ""} across ${uniqueFiles} file${uniqueFiles !== 1 ? "s" : ""}`)}`,
    "",
  ];

  for (const item of visible) {
    const lineInfo = item.lines.length > 0 ? `:${item.lines[0]}` : "";
    const num = chalk.dim(`${item.priority}.`);
    lines.push(`  ${num} ${chalk.bold(item.file)}${chalk.dim(lineInfo)}`);
    lines.push(`     ${chalk.dim("\u2014")} ${item.reason}`);
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

function applyCaps(inferences: Inference[], caps?: FindingCaps): { shown: Inference[]; overflow: Record<Severity, number> } {
  const overflow: Record<Severity, number> = { high: 0, medium: 0, low: 0 };
  if (!caps) return { shown: inferences, overflow };

  const byLevel: Record<Severity, Inference[]> = { high: [], medium: [], low: [] };
  for (const inf of inferences) byLevel[inf.severity].push(inf);

  const shown: Inference[] = [];
  for (const sev of ["high", "medium", "low"] as const) {
    const cap = caps[sev];
    if (cap === null || cap === undefined) {
      shown.push(...byLevel[sev]);
    } else {
      shown.push(...byLevel[sev].slice(0, cap));
      overflow[sev] = Math.max(0, byLevel[sev].length - cap);
    }
  }

  shown.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  return { shown, overflow };
}

function formatFindings(inferences: Inference[], missingEvidence: MissingEvidence[], verbose: boolean, caps?: FindingCaps): string {
  const lines: string[] = [];

  const highCount = inferences.filter(i => i.severity === "high").length;
  const medCount = inferences.filter(i => i.severity === "medium").length;
  const lowCount = inferences.filter(i => i.severity === "low").length;
  const gapCount = missingEvidence.length;

  lines.push(chalk.bold.magenta("FINDINGS"));
  lines.push("");

  const statParts: string[] = [];
  if (highCount > 0) statParts.push(chalk.red.bold(`${highCount} high severity`));
  if (medCount > 0) statParts.push(chalk.yellow(`${medCount} medium severity`));
  if (lowCount > 0) statParts.push(chalk.blue(`${lowCount} low severity`));
  if (gapCount > 0) statParts.push(chalk.magenta(`${gapCount} unknown${gapCount !== 1 ? "s" : ""}`));

  if (statParts.length > 0) {
    lines.push(`  ${statParts.join(chalk.dim(" · "))}`, "");
  }

  const sorted = [...inferences].sort((a, b) => {
    return SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
  });

  const { shown: cappedInferences, overflow } = verbose
    ? { shown: sorted, overflow: { high: 0, medium: 0, low: 0 } }
    : applyCaps(sorted, caps);

  const showInferences = verbose ? cappedInferences : cappedInferences.slice(0, 1);
  const showME = verbose ? missingEvidence : missingEvidence.slice(0, 1);

  if (showInferences.length > 0) {
    for (const inf of showInferences) {
      const severityColor = getSeverityColor(inf.severity);
      const severityBadge = severityColor.bold(`[${inf.severity.toUpperCase()}]`);
      const verifyBadge = inf.verified === true
        ? inf.sourceAvailable === false
          ? ` ${chalk.cyan("[verified·evidence-only]")}`
          : ` ${chalk.green("[verified]")}`
        : inf.verified === false
          ? ` ${chalk.yellow("[unverified]")}`
          : "";
      const clickablePath = inf.lines.length > 0 ? `${inf.file}:${inf.lines[0]}` : inf.file;

      lines.push(`  ${severityBadge}${verifyBadge}  ${chalk.bold(clickablePath)}`);
      lines.push(`  ${chalk.dim("›")} ${inf.claim}`);
      lines.push("");

      if (verbose) {
        if (inf.evidence) {
          lines.push(`    ${chalk.cyan("Evidence:")}   ${chalk.dim.italic(inf.evidence)}`);
        }
        lines.push(`    ${chalk.cyan("Confidence:")} ${formatConfidenceDots(inf.confidence)}`);
        if (inf.confidenceReason) {
          lines.push(`    ${chalk.dim.italic(inf.confidenceReason)}`);
        }
        lines.push(`    ${chalk.cyan("Category:")}   ${chalk.dim(`[${inf.category}]`)} ${chalk.dim.italic(CATEGORY_DESCRIPTIONS[inf.category] || "")}`);
      } else {
        if (inf.evidence) {
          lines.push(`    ${chalk.cyan("Evidence:")}  ${chalk.dim.italic(truncate(inf.evidence, 80))}`);
        }
        lines.push(`    ${chalk.cyan("Confidence:")} ${formatConfidenceDots(inf.confidence)}  ${chalk.dim("·")}  ${chalk.cyan("Category:")} ${chalk.dim(`[${inf.category}]`)}`);
      }

      lines.push("");
    }
  }

  const hiddenByCompact = (cappedInferences.length - showInferences.length) + (missingEvidence.length - showME.length);
  const totalOverflow = overflow.high + overflow.medium + overflow.low;

  if (showME.length > 0) {
    for (const item of showME) {
      lines.push(`  ${chalk.magenta.bold("[UNKNOWN]")}  ${chalk.bold(item.file)}`);
      lines.push(`  ${chalk.dim("›")} ${item.concern}`);
      if (item.whatIsMissing) {
        lines.push(`    ${chalk.hex("#FF8C00")("Missing:")} ${chalk.dim.italic(item.whatIsMissing)}`);
      }
      lines.push("");
    }
  }

  if (!verbose && (hiddenByCompact > 0 || totalOverflow > 0)) {
    const total = hiddenByCompact + totalOverflow;
    lines.push(chalk.dim(`  ... ${total} more (use -v to expand)`));
  }

  return lines.join("\n").trimEnd();
}

function formatFooter(
  result: AnalysisResult,
  visibleInferences: Inference[],
  visibleME: MissingEvidence[],
  hiddenInferences: number,
  verbose = false,
  caps?: FindingCaps,
): string {
  const line = chalk.cyan("─".repeat(50));
  const footerLines: string[] = [line];

  // ── Verdict ──
  if (result.verdict) {
    const v = result.verdict;
    const vConfig = {
      ready:     { label: "Ready", color: chalk.green },
      caution:   { label: "Caution", color: chalk.yellow },
      not_ready: { label: "Not ready", color: chalk.red },
    } as const;
    const vc = vConfig[v.mergeReady];
    const firstReason = v.cautionReasons && v.cautionReasons.length > 0 ? v.cautionReasons[0] : null;
    if (firstReason && v.mergeReady !== "ready") {
      footerLines.push(`  ${chalk.bold("Verdict:")}  ${vc.color.bold(vc.label)} ${chalk.dim(`(${firstReason})`)}`);
    } else {
      footerLines.push(`  ${chalk.bold("Verdict:")}  ${vc.color.bold(vc.label)}`);
    }
  }

  // ── Findings summary with overflow counts ──
  const { overflow: overflowCounts } = verbose
    ? { overflow: { high: 0, medium: 0, low: 0 } }
    : applyCaps(visibleInferences, caps);

  const findingParts: string[] = [];
  if (visibleInferences.length > 0) {
    const highCount = visibleInferences.filter((i) => i.severity === "high").length;
    const medCount = visibleInferences.filter((i) => i.severity === "medium").length;
    const lowCount = visibleInferences.filter((i) => i.severity === "low").length;
    if (highCount > 0) {
      let part = chalk.red.bold(`${highCount} HIGH`);
      if (overflowCounts.high > 0) part += chalk.dim(` (${overflowCounts.high} more)`);
      findingParts.push(part);
    }
    if (medCount > 0) {
      let part = chalk.yellow(`${medCount} MEDIUM`);
      if (overflowCounts.medium > 0) part += chalk.dim(` (${overflowCounts.medium} more)`);
      findingParts.push(part);
    }
    if (lowCount > 0) {
      let part = chalk.blue(`${lowCount} LOW`);
      if (overflowCounts.low > 0) part += chalk.dim(` (${overflowCounts.low} more)`);
      findingParts.push(part);
    }
  }
  if (visibleME.length > 0) {
    findingParts.push(chalk.magenta(`${visibleME.length} unknown${visibleME.length > 1 ? "s" : ""}`));
  }

  // ── Impact ──
  if (result.graphContext && result.graphContext.files.length > 0) {
    const impactLevel = computeImpactLevel(result.graphContext);
    const impactColor = impactLevel === "high" ? chalk.red : impactLevel === "moderate" ? chalk.yellow : chalk.green;
    const label = impactLevel.charAt(0).toUpperCase() + impactLevel.slice(1);
    footerLines.push(`  ${chalk.bold("Impact:")}   ${impactColor.bold(label)} ${chalk.dim(`(${result.graphContext.totalDependents} dependents)`)}`);
  }

  // ── Quality ──
  if (result.structuralMetrics) {
    const sm = result.structuralMetrics;
    const qColor = sm.qualitySignal >= 70 ? chalk.green : sm.qualitySignal >= 40 ? chalk.yellow : chalk.red;
    const parts = [
      `Mod ${(sm.modularity.score * 100).toFixed(0)}%`,
      `Acy ${(sm.acyclicity.score * 100).toFixed(0)}%`,
      `Dep ${(sm.depth.score * 100).toFixed(0)}%`,
      `Eq ${(sm.equality.score * 100).toFixed(0)}%`,
    ];
    footerLines.push(`  ${chalk.bold("Quality:")}  ${qColor.bold(String(sm.qualitySignal))} ${chalk.dim(`(${parts.join(" · ")})`)}`);
  }

  // ── Findings ──
  const trueAllClear = findingParts.length === 0 && hiddenInferences === 0;
  const hasCautionReasons = result.verdict?.cautionReasons && result.verdict.cautionReasons.length > 0;
  if (findingParts.length > 0) {
    footerLines.push(`  ${chalk.bold("Findings:")} ${findingParts.join(chalk.dim(" | "))}`);
  } else if (trueAllClear && hasCautionReasons) {
    const firstReason = result.verdict!.cautionReasons[0];
    footerLines.push(`  ${chalk.bold("Findings:")} ${chalk.yellow.bold("Review needed")} ${chalk.dim(`(${firstReason})`)}`);
  } else if (trueAllClear) {
    footerLines.push(`  ${chalk.bold("Findings:")} ${chalk.green.bold("All clear")}`);
  }

  if (hiddenInferences > 0) {
    footerLines.push(chalk.dim(`             ${hiddenInferences} inference${hiddenInferences > 1 ? "s" : ""} below threshold — use -v to show`));
  }

  // ── Spec alignment summary ──
  if (result.specAlignments && result.specAlignments.length > 0) {
    const counts = { implemented: 0, partial: 0, not_addressed: 0, contradicted: 0 };
    for (const a of result.specAlignments) counts[a.status]++;
    const addressed = counts.implemented;
    const total = result.specAlignments.length;
    const pct = Math.round((addressed / total) * 100);
    const pctColor = pct >= 80 ? chalk.green : pct >= 50 ? chalk.yellow : chalk.red;
    footerLines.push(`  ${chalk.bold("Spec:")}     ${pctColor.bold(`${pct}%`)} ${chalk.dim(`(${addressed}/${total} addressed)`)}`);
  }

  // ── Changes ──
  const { filesChanged } = result.summary;
  const noTestFiles = result.behavioralChanges?.filter(c => c.type === "no_test_co_change").length ?? 0;
  const testedFiles = filesChanged - noTestFiles;
  const changesLine = `  ${chalk.bold("Changes:")}  ${chalk.dim(`${filesChanged} file${filesChanged !== 1 ? "s" : ""} changed`)}`
    + chalk.dim(", ")
    + (testedFiles > 0
      ? chalk.green(`${testedFiles} test${testedFiles !== 1 ? "s" : ""} updated`)
      : chalk.yellow(`0 tests updated`));
  footerLines.push(changesLine);

  // ── Delta summary ──
  if (result.findingDelta && hasMeaningfulDelta(result.findingDelta)) {
    const d = result.findingDelta;
    const deltaParts: string[] = [];
    if (d.resolved.length > 0) deltaParts.push(chalk.green(`${d.resolved.length} resolved`));
    if (d.reopened.length > 0) deltaParts.push(chalk.red(`${d.reopened.length} reopened`));
    if (d.open.length > 0) deltaParts.push(chalk.yellow(`${d.open.length} open`));
    if (deltaParts.length > 0) {
      const suffix = verbose ? "" : chalk.dim(" (since last review)");
      footerLines.push(`  ${chalk.bold("Delta:")}    ${deltaParts.join(chalk.dim(" · "))}${suffix}`);
    }
  }

  // ── Warnings ──
  if (result.graphStaleCommits !== undefined && result.graphStaleCommits >= 20) {
    footerLines.push(chalk.yellow(`  ⚠ Graph is ~${result.graphStaleCommits} commits behind — run \`vdiff graph init\` to refresh`));
  }
  if (result.contextNote) {
    footerLines.push(chalk.dim(`  Context: ${result.contextNote}`));
  }
  if (result.truncated) {
    footerLines.push(chalk.yellow.bold("  ⚠ Output may be incomplete (token limit reached)"));
  }

  footerLines.push("");

  // ── Diff context ──
  if (result.runMeta?.baseRef) {
    const mode = result.runMeta.diffMode ?? "unstaged";
    if (mode === "branch" && result.runMeta.baseBranch) {
      footerLines.push(chalk.dim(`  compared: HEAD vs ${result.runMeta.baseBranch} (${result.runMeta.baseRef})`));
    } else {
      const modeLabel = mode === "staged" ? "staged vs" : mode === "commit" ? "commit" : mode === "all" ? "all vs" : "unstaged vs";
      let compared = chalk.dim(`  compared: ${modeLabel} ${result.runMeta.baseRef}`);
      if (result.runMeta.unstagedCount && result.runMeta.unstagedCount > 0 && mode === "staged") {
        compared += chalk.yellow(` (${result.runMeta.unstagedCount} unstaged file${result.runMeta.unstagedCount !== 1 ? "s" : ""} not included)`);
      }
      footerLines.push(compared);
    }
  }

  // ── Input files ──
  if (result.runMeta?.graphPath) {
    footerLines.push(chalk.dim(`  graph: ${result.runMeta.graphPath}`));
  }
  if (result.runMeta?.specPaths && result.runMeta.specPaths.length > 0) {
    footerLines.push(chalk.dim(`  spec:  ${result.runMeta.specPaths.join(", ")}`));
  }

  // ── Dense stats line ──
  if (result.tokenUsage) {
    const parts: string[] = [];
    parts.push(`↑${formatTokenCount(result.tokenUsage.promptTokens)}`);
    parts.push(`↓${formatTokenCount(result.tokenUsage.completionTokens)}`);
    if (result.tokenUsage.estimatedCost && result.tokenUsage.estimatedCost > 0) {
      const cost = result.tokenUsage.estimatedCost < 0.01 ? "<$0.01" : `~$${result.tokenUsage.estimatedCost.toFixed(2)}`;
      parts.push(cost);
    }

    if (result.contextBudget) {
      const b = result.contextBudget;
      const pct = b.budgetTokens > 0 ? Math.round((b.usedTokens / b.budgetTokens) * 100) : 0;
      let ctxPart: string;
      if (b.budgetTokens < b.contextWindow) {
        ctxPart = `${pct}%/(${formatTokenCount(b.budgetTokens)} of ${formatTokenCount(b.contextWindow)})`;
      } else {
        ctxPart = `${pct}%/${formatTokenCount(b.budgetTokens)}`;
      }
      if (b.trimmedFiles > 0) ctxPart += ` (${b.trimmedFiles} trimmed)`;
      if (b.droppedFiles > 0) ctxPart += ` (${b.droppedFiles} dropped)`;
      parts.push(ctxPart);
    }

    parts.push(result.tokenUsage.model ?? "unknown");
    parts.push(result.runMeta?.thinkingLevel ?? "low");

    if (result.runMeta?.elapsedMs) {
      const secs = (result.runMeta.elapsedMs / 1000).toFixed(1);
      parts.push(`${secs}s`);
    }

    footerLines.push(chalk.dim(`  ${parts.join(" · ")}`));
  }

  if (!verbose) {
    footerLines.push("");
    footerLines.push(chalk.dim("  Run vdiff -v to expand all sections"));
    if (!result.specAlignments || result.specAlignments.length === 0) {
      footerLines.push(chalk.dim("  Tip: add -s <spec.md> to verify against requirements"));
    }
  }

  footerLines.push(line);
  return footerLines.join("\n");
}


function getSeverityColor(severity: Severity): typeof chalk {
  switch (severity) {
    case "high": return chalk.red;
    case "medium": return chalk.yellow;
    case "low": return chalk.blue;
    default: return chalk.white;
  }
}

function formatConfidenceDots(confidence: Confidence): string {
  const dots = 3;
  const filled = confidence === "high" ? 3 : confidence === "medium" ? 2 : 1;
  const empty = dots - filled;
  const color = confidence === "high" ? chalk.green : confidence === "medium" ? chalk.yellow : chalk.red;
  const bar = color("●".repeat(filled)) + chalk.dim("○".repeat(empty));
  const label = confidence === "high" ? chalk.green("[Strong]")
    : confidence === "medium" ? chalk.yellow("[Moderate]")
    : chalk.red("[Weak]");
  return `${bar} ${label}`;
}

function truncate(str: string, maxLength: number): string {
  if (str.length <= maxLength) return str;
  return str.slice(0, maxLength - 3) + "...";
}

function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}
