import type { AnalysisResult, FindingCaps } from "./types/result.js";
import type { Fact, BehavioralChange } from "./types/facts.js";
import type { Inference, MissingEvidence } from "./types/findings.js";
import type { Verdict } from "./types/verdict.js";
import type { ReviewFocusItem, SpecAlignment } from "./types/review.js";
import type { Severity, Confidence } from "./types/common.js";
import { SEVERITY_ORDER } from "./types/common.js";
import { DEFAULT_FINDING_CAPS } from "./types/result.js";
import type { FindingDelta } from "../reviews/types.js";
import { hasMeaningfulDelta } from "../reviews/store.js";
import type { GraphContext } from "../parsers/graph.js";
import type { FormatOptions } from "./pretty.js";

const SEVERITY_EMOJI: Record<Severity, string> = {
  high: "🔴",
  medium: "🟡",
  low: "🔵",
};

const CONFIDENCE_LABEL: Record<Confidence, string> = {
  high: "Strong",
  medium: "Moderate",
  low: "Weak",
};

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

function aboveThreshold(severity: Severity, min: Severity): boolean {
  return SEVERITY_ORDER[severity] <= SEVERITY_ORDER[min];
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

export function formatMarkdown(result: AnalysisResult, options: FormatOptions = {}): string {
  const { verbose = false, minSeverity = verbose ? "low" : "high" } = options;
  const caps = verbose ? undefined : (options.findingCaps ?? DEFAULT_FINDING_CAPS);
  const sections: string[] = [];

  const visibleInferences = result.inferences.filter(i => aboveThreshold(i.severity, minSeverity));
  const visibleME = result.missingEvidence;
  const hasVisibleFindings = visibleInferences.length > 0 || visibleME.length > 0;

  sections.push("## vdiff Analysis");

  if (result.verdict) {
    sections.push(mdVerdict(result.verdict));
  }

  sections.push(mdSummary(result));

  if (result.graphContext) {
    const impact = mdImpact(result.graphContext, result.summary.filesChanged, verbose);
    if (impact) sections.push(impact);
  }

  if (result.specAlignments) {
    sections.push(mdSpecAlignment(result.specAlignments, verbose));
  }

  if (hasVisibleFindings) {
    sections.push(mdFindings(visibleInferences, visibleME, verbose, caps));
  }

  if (!hasVisibleFindings && result.inferences.length === 0 && result.missingEvidence.length === 0) {
    sections.push("✅ **No risks or missing evidence detected.**");
  }

  if (result.findingDelta && hasMeaningfulDelta(result.findingDelta)) {
    sections.push(mdDelta(result.findingDelta, verbose));
  }

  if (verbose) {
    const hasFacts = result.facts.length > 0;
    const hasAST = result.behavioralChanges && result.behavioralChanges.length > 0;
    if (hasFacts || hasAST) {
      sections.push(mdChanges(result.facts, result.behavioralChanges ?? []));
    }
    if (hasVisibleFindings && result.reviewFocus.length > 0) {
      sections.push(mdReviewFocus(result.reviewFocus));
    }
  }

  sections.push(mdFooter(result, visibleInferences, visibleME, verbose, caps));

  return sections.join("\n\n---\n\n");
}

function mdVerdict(verdict: Verdict): string {
  const config: Record<string, { emoji: string; label: string }> = {
    ready:     { emoji: "🟢", label: "Ready to merge" },
    caution:   { emoji: "🟡", label: "Merge with caution" },
    not_ready: { emoji: "🔴", label: "Not ready to merge" },
  };

  const cfg = config[verdict.mergeReady];
  const lines: string[] = [];
  lines.push("### Verdict");
  lines.push("");
  lines.push(`${cfg.emoji} **${cfg.label}**`);

  if (verdict.keyRisks.length > 0) {
    lines.push("");
    lines.push("**Key risks:**");
    for (const risk of verdict.keyRisks) {
      lines.push(`- ${risk}`);
    }
  }

  if (verdict.actionRequired) {
    lines.push("");
    lines.push(`**Action:** ${verdict.actionRequired}`);
  }

  return lines.join("\n");
}

function mdSummary(result: AnalysisResult): string {
  const { summary } = result;
  const lines: string[] = [];
  lines.push("### Change");
  lines.push("");
  lines.push(summary.description);

  if (summary.systemImplication) {
    lines.push("");
    lines.push(`*Implication: ${summary.systemImplication}*`);
  }

  lines.push("");
  lines.push(`${summary.filesChanged} files · +${summary.linesAdded} -${summary.linesRemoved}`);

  return lines.join("\n");
}

const GOD_NODE_THRESHOLD = 0.10;
const SHARED_DEP_THRESHOLD = 3;
const HIGH_DEPENDENT_THRESHOLD = 15;
const MODERATE_DEPENDENT_THRESHOLD = 5;

type ImpactLevel = "high" | "moderate" | "low";

function computeImpactLevel(gc: GraphContext): ImpactLevel {
  if (gc.godNodesAffected > 0 || gc.totalDependents >= HIGH_DEPENDENT_THRESHOLD) return "high";
  const hasShared = gc.files.some(f => f.dependents.length >= SHARED_DEP_THRESHOLD);
  if (hasShared || gc.totalDependents >= MODERATE_DEPENDENT_THRESHOLD) return "moderate";
  return "low";
}

function mdImpact(gc: GraphContext, filesChanged: number, verbose: boolean): string | null {
  if (gc.files.length === 0) return null;

  const level = computeImpactLevel(gc);
  const emoji = level === "high" ? "🔴" : level === "moderate" ? "🟡" : "🟢";
  const label = level.charAt(0).toUpperCase() + level.slice(1);

  const lines: string[] = [];
  lines.push("### Impact");
  lines.push("");

  const summary = level === "low" && gc.totalDependents === 0
    ? `${emoji} **${label}** — ${filesChanged} file${filesChanged !== 1 ? "s" : ""} changed. All leaf files, no shared dependencies.`
    : `${emoji} **${label}** — ${filesChanged} file${filesChanged !== 1 ? "s" : ""} changed. ${gc.totalDependents} other file${gc.totalDependents !== 1 ? "s" : ""} depend on them.`;
  lines.push(summary);

  if (level !== "low") {
    const tagged = gc.files
      .filter(f => f.dependents.length > 0)
      .sort((a, b) => b.dependents.length - a.dependents.length);

    const showFiles = verbose ? tagged : tagged.slice(0, 1);

    if (showFiles.length > 0) {
      lines.push("");
      for (const file of showFiles) {
        const tag = file.isGodNode ? "**[core]**" : file.dependents.length >= SHARED_DEP_THRESHOLD ? "[shared]" : "[leaf]";
        lines.push(`- ${tag} \`${file.file}\` → ${file.dependents.length} dependent${file.dependents.length !== 1 ? "s" : ""}`);
      }
    }

    if (!verbose && tagged.length > 1) {
      lines.push(`- *... ${tagged.length - 1} more (use -v to expand)*`);
    }
  }

  return lines.join("\n");
}

const SPEC_STATUS_EMOJI: Record<string, string> = {
  implemented: "✅",
  partial: "🟡",
  not_addressed: "➖",
  contradicted: "❌",
};

function mdSpecAlignment(alignments: SpecAlignment[], verbose: boolean): string {
  const lines: string[] = [];

  if (alignments.length === 0) {
    lines.push("### Spec Alignment");
    lines.push("");
    lines.push("*No requirements matched the changed files.*");
    return lines.join("\n");
  }

  const counts = { implemented: 0, partial: 0, not_addressed: 0, contradicted: 0 };
  for (const a of alignments) counts[a.status]++;

  const addressed = counts.implemented;
  const total = alignments.length;
  const pct = Math.round((addressed / total) * 100);

  lines.push(`### Spec Alignment (${total} requirement${total !== 1 ? "s" : ""} checked)`);
  lines.push("");
  lines.push(`**${pct}%** addressed (${addressed}/${total})`);
  lines.push("");

  const parts: string[] = [];
  if (counts.implemented > 0) parts.push(`${counts.implemented} implemented`);
  if (counts.partial > 0) parts.push(`${counts.partial} partial`);
  if (counts.not_addressed > 0) parts.push(`${counts.not_addressed} not addressed`);
  if (counts.contradicted > 0) parts.push(`${counts.contradicted} contradicted`);
  lines.push(parts.join(" · "));

  const itemsToShow = verbose ? alignments : pickTopSpecItems(alignments, 1);

  if (itemsToShow.length > 0) {
    lines.push("");
    for (const a of itemsToShow) {
      const emoji = SPEC_STATUS_EMOJI[a.status] ?? "➖";
      const statusLabel = a.status.replace("_", " ");
      lines.push(`${emoji} **[${statusLabel}]** ${a.requirement}`);
      if (a.file) lines.push(`  \`${a.file}\``);
      lines.push(`  ${a.evidence}`);
      lines.push("");
    }
  }

  if (!verbose && alignments.length > itemsToShow.length) {
    lines.push(`*... ${alignments.length - itemsToShow.length} more (use -v to expand)*`);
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

function mdFindings(inferences: Inference[], missingEvidence: MissingEvidence[], verbose: boolean, caps?: FindingCaps): string {
  const lines: string[] = [];

  const highCount = inferences.filter(i => i.severity === "high").length;
  const medCount = inferences.filter(i => i.severity === "medium").length;
  const lowCount = inferences.filter(i => i.severity === "low").length;
  const gapCount = missingEvidence.length;

  lines.push("### Findings");
  lines.push("");

  const statParts: string[] = [];
  if (highCount > 0) statParts.push(`**${highCount} high severity**`);
  if (medCount > 0) statParts.push(`${medCount} medium severity`);
  if (lowCount > 0) statParts.push(`${lowCount} low severity`);
  if (gapCount > 0) statParts.push(`${gapCount} unknown${gapCount !== 1 ? "s" : ""}`);

  if (statParts.length > 0) {
    lines.push(statParts.join(" · "));
    lines.push("");
  }

  const sorted = [...inferences].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

  const { shown: cappedInferences, overflow } = verbose
    ? { shown: sorted, overflow: { high: 0, medium: 0, low: 0 } }
    : applyCaps(sorted, caps);

  const showInferences = verbose ? cappedInferences : cappedInferences.slice(0, 1);
  const showME = verbose ? missingEvidence : missingEvidence.slice(0, 1);

  if (showInferences.length > 1) {
    lines.push("| Severity | Category | File | Issue |");
    lines.push("|----------|----------|------|-------|");
    for (const inf of showInferences) {
      const emoji = SEVERITY_EMOJI[inf.severity];
      const verifyMark = inf.verified === true
        ? inf.sourceAvailable === false ? " 🔍" : " ✅"
        : inf.verified === false ? " ⚠️" : "";
      const path = inf.lines.length > 0 ? `\`${inf.file}:${inf.lines[0]}\`` : `\`${inf.file}\``;
      lines.push(`| ${emoji} ${inf.severity.toUpperCase()}${verifyMark} | ${inf.category} | ${path} | ${inf.claim} |`);
    }
    lines.push("");
    lines.push("#### Details");
    lines.push("");
  }

  for (const inf of showInferences) {
    const emoji = SEVERITY_EMOJI[inf.severity];
    const path = inf.lines.length > 0 ? `${inf.file}:${inf.lines.join("-")}` : inf.file;

    const verifyTag = inf.verified === true
      ? inf.sourceAvailable === false ? " 🔍 evidence-only" : " ✅"
      : inf.verified === false ? " ⚠️ unverified" : "";
    lines.push(`**${emoji} [${inf.severity.toUpperCase()}] [${inf.category}] ${path}**${verifyTag}`);
    lines.push(`> ${inf.claim}`);

    if (verbose) {
      if (inf.evidence) lines.push(`Evidence: ${inf.evidence}`);
      lines.push(`Confidence: ${CONFIDENCE_LABEL[inf.confidence]}`);
      if (inf.confidenceReason) lines.push(`*${inf.confidenceReason}*`);
    } else {
      if (inf.evidence) lines.push(`Evidence: ${truncate(inf.evidence, 100)}`);
      lines.push(`Confidence: ${CONFIDENCE_LABEL[inf.confidence]} · Category: ${inf.category}`);
    }

    lines.push("");
  }

  const hiddenByCompact = (cappedInferences.length - showInferences.length) + (missingEvidence.length - showME.length);
  const totalOverflow = overflow.high + overflow.medium + overflow.low;

  if (showME.length > 0) {
    if (showInferences.length > 0) {
      lines.push("#### Missing Evidence");
      lines.push("");
    }
    for (const item of showME) {
      lines.push(`- **${item.file}** — ${item.concern}`);
      if (item.whatIsMissing) {
        lines.push(`  Missing: ${item.whatIsMissing}`);
      }
    }
    lines.push("");
  }

  if (!verbose && (hiddenByCompact > 0 || totalOverflow > 0)) {
    const total = hiddenByCompact + totalOverflow;
    lines.push(`*... ${total} more (use -v to expand)*`);
  }

  return lines.join("\n").trimEnd();
}

function mdDelta(delta: FindingDelta, verbose: boolean): string {
  const lines: string[] = [];

  const ago = delta.priorSessionTimestamp
    ? formatTimeAgo(delta.priorSessionTimestamp)
    : "previous review";

  lines.push(`### Review Delta (vs ${ago})`);
  lines.push("");

  const parts: string[] = [];
  if (delta.resolved.length > 0) parts.push(`✅ ${delta.resolved.length} resolved`);
  if (delta.reopened.length > 0) parts.push(`🔄 ${delta.reopened.length} reopened`);
  if (delta.open.length > 0) parts.push(`⚠️ ${delta.open.length} open`);

  if (parts.length > 0) {
    lines.push(parts.join(" · "));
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
      lines.push(`- ✅ **[resolved]** #${f.id} ${f.claim}`);
    } else if (entry.type === "reopened") {
      lines.push(`- 🔄 **[reopened]** #${f.id} ${f.claim}`);
    } else {
      lines.push(`- ⚠️ **[open]** #${f.id} ${f.claim}`);
    }
  }

  if (!verbose && allEntries.length > 1) {
    lines.push(`- *... ${allEntries.length - 1} more (use -v to expand)*`);
  }

  return lines.join("\n").trimEnd();
}

function mdChanges(facts: Fact[], changes: BehavioralChange[]): string {
  const noTestCount = changes.filter(c => c.type === "no_test_co_change").length;

  const lines: string[] = [];
  lines.push("### Changes");
  lines.push("");

  if (noTestCount > 0) {
    lines.push(`⚠️ **${noTestCount} file${noTestCount !== 1 ? "s" : ""} changed without test changes**`);
    lines.push("");
  }

  const factsByFile = new Map<string, string[]>();
  const noFile: string[] = [];
  for (const fact of facts) {
    const key = fact.file && fact.file !== "unknown" ? fact.file : "";
    if (key) {
      const group = factsByFile.get(key) ?? [];
      group.push(fact.observation);
      factsByFile.set(key, group);
    } else {
      noFile.push(fact.observation);
    }
  }

  const breakingByFile = new Map<string, BehavioralChange[]>();
  const newFileSet = new Set<string>();
  const BREAKING_TYPES = new Set([
    "signature_changed", "export_removed", "error_handling_removed", "throw_removed", "function_grew",
  ]);

  for (const change of changes) {
    if (change.isNewFile) { newFileSet.add(change.file); continue; }
    if (!BREAKING_TYPES.has(change.type)) continue;
    const group = breakingByFile.get(change.file) ?? [];
    group.push(change);
    breakingByFile.set(change.file, group);
  }

  const allFiles = [...new Set([...factsByFile.keys(), ...breakingByFile.keys()])];

  for (const file of allFiles) {
    const isNew = newFileSet.has(file);
    const prefix = isNew ? "**[new]** " : "";
    lines.push(`**${prefix}\`${file}\`**`);

    const observations = factsByFile.get(file) ?? [];
    for (const obs of observations) {
      lines.push(`- ${obs}`);
    }

    const breaking = breakingByFile.get(file) ?? [];
    for (const change of breaking) {
      let line = `- ⚠️ \`${change.type}\``;
      if (change.symbol) line += ` **${change.symbol}**`;
      line += ` — ${change.detail}`;
      lines.push(line);
    }

    lines.push("");
  }

  for (const obs of noFile) {
    lines.push(`- ${obs}`);
  }

  return lines.join("\n").trimEnd();
}

function mdReviewFocus(items: ReviewFocusItem[]): string {
  const visible = items.slice(0, 5);
  const uniqueFiles = new Set(visible.map(i => i.file)).size;

  const lines: string[] = [];
  lines.push("### Focus");
  lines.push("");
  lines.push(`${visible.length} target${visible.length !== 1 ? "s" : ""} across ${uniqueFiles} file${uniqueFiles !== 1 ? "s" : ""}`);
  lines.push("");

  for (const item of visible) {
    const lineInfo = item.lines.length > 0 ? `:${item.lines[0]}` : "";
    lines.push(`${item.priority}. **\`${item.file}${lineInfo}\`**`);
    lines.push(`   ${item.reason}`);
  }

  return lines.join("\n").trimEnd();
}

function mdFooter(
  result: AnalysisResult,
  visibleInferences: Inference[],
  visibleME: MissingEvidence[],
  verbose: boolean,
  caps?: FindingCaps,
): string {
  const lines: string[] = [];

  if (result.verdict) {
    const labels: Record<string, string> = { ready: "Ready", caution: "Caution", not_ready: "Not ready" };
    lines.push(`**Verdict:** ${labels[result.verdict.mergeReady]}`);
  }

  const { overflow: overflowCounts } = verbose
    ? { overflow: { high: 0, medium: 0, low: 0 } }
    : applyCaps(visibleInferences, caps);

  const findingParts: string[] = [];
  if (visibleInferences.length > 0) {
    const highCount = visibleInferences.filter(i => i.severity === "high").length;
    const medCount = visibleInferences.filter(i => i.severity === "medium").length;
    const lowCount = visibleInferences.filter(i => i.severity === "low").length;
    if (highCount > 0) {
      let part = `${highCount} HIGH`;
      if (overflowCounts.high > 0) part += ` (${overflowCounts.high} more)`;
      findingParts.push(part);
    }
    if (medCount > 0) {
      let part = `${medCount} MEDIUM`;
      if (overflowCounts.medium > 0) part += ` (${overflowCounts.medium} more)`;
      findingParts.push(part);
    }
    if (lowCount > 0) {
      let part = `${lowCount} LOW`;
      if (overflowCounts.low > 0) part += ` (${overflowCounts.low} more)`;
      findingParts.push(part);
    }
  }
  if (visibleME.length > 0) {
    findingParts.push(`${visibleME.length} unknown${visibleME.length > 1 ? "s" : ""}`);
  }

  if (findingParts.length > 0) {
    lines.push(`**Findings:** ${findingParts.join(" | ")}`);
  } else if (visibleInferences.length === 0 && result.inferences.length === 0) {
    lines.push("**Findings:** All clear");
  }

  if (result.runMeta?.baseRef) {
    const mode = result.runMeta.diffMode ?? "unstaged";
    if (mode === "branch" && result.runMeta.baseBranch) {
      lines.push(`compared: HEAD vs ${result.runMeta.baseBranch} (${result.runMeta.baseRef})`);
    } else {
      const modeLabel = mode === "staged" ? "staged vs" : mode === "commit" ? "commit" : mode === "all" ? "all vs" : "unstaged vs";
      lines.push(`compared: ${modeLabel} ${result.runMeta.baseRef}`);
    }
  }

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

    lines.push(`*${parts.join(" · ")}*`);
  }

  if (!verbose) {
    lines.push("");
    lines.push("*Run `vdiff -v` to expand all sections*");
  }

  return lines.join("  \n");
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

function truncate(str: string, maxLength: number): string {
  if (str.length <= maxLength) return str;
  return str.slice(0, maxLength - 3) + "...";
}

function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}
