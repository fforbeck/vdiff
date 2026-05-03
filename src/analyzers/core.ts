import { readFileSync, existsSync, readdirSync } from "fs";
import { join } from "path";
import chalk from "chalk";
import { createLLMClient, detectProvider } from "../llm/client.js";
import { getHighModel } from "../llm/models.js";
import { parseDiffStats, formatDiffForLLM } from "../parsers/diff.js";
import { loadChangedFiles, loadDocs, type FileContext } from "../parsers/context.js";
import { detectBehavioralChanges, detectTestCoChanges, formatBehavioralChangesForLLM } from "../parsers/ast.js";
import { loadGraphContext } from "../parsers/graph.js";
import { computeMetrics } from "./metrics.js";
import type { MetricsResult } from "./metrics.js";
import {
  loadRegistry, saveRegistry, createSession, hashDiff,
  reconcileFindings, getRelevantPriorFindings, formatPriorFindingsForLLM,
  filesWithPriorHighFindings, withRegistryLock,
} from "../reviews/store.js";
import {
  loadReviewPolicy, getGlobalSkips, applyScopedSkips, applyScopedSectionSkips,
  getScopedRulesText, type ReviewPolicy,
} from "../config/policy.js";
import type { AnalysisResult } from "../output/types/result.js";
import type { BehavioralChange } from "../output/types/facts.js";
import { VALID_RISK_CATEGORIES, VALID_SKIP_SECTIONS } from "../output/types/common.js";
import { computeVerdict } from "../output/verdict.js";
import type { VdiffConfig } from "../config/store.js";
import { runMultiPassAnalysis } from "./passes.js";
import { estimateCost, findPricing } from "./llm-utils.js";

export interface AnalyzeContext {
  thinkingLevel?: "low" | "high";
  includeContext?: boolean;
  docPaths?: string[];
  debug?: boolean;
  commitRef?: string;
  graphPath?: string;
  noGraph?: boolean;
  fresh?: boolean;
  verify?: boolean;
}

export async function analyze(diff: string, config: VdiffConfig, ctx: AnalyzeContext = {}): Promise<AnalysisResult> {
  const stats = parseDiffStats(diff);
  const formattedDiff = formatDiffForLLM(diff);

  const provider = config.llm?.provider ?? detectProvider(config.llm?.apiKey ?? "");
  
  const isHigh = ctx.thinkingLevel === "high";
  const model = isHigh 
    ? (config.llm?.highModel ?? getHighModel(provider))
    : config.llm?.model;
  
  const client = createLLMClient({
    provider,
    apiKey: config.llm?.apiKey ?? "",
    model,
  });

  let fileContext: FileContext[] = [];
  let docsContext: FileContext[] = [];

  if (ctx.includeContext) {
    fileContext = loadChangedFiles(diff);
  }

  if (ctx.docPaths && ctx.docPaths.length > 0) {
    docsContext = loadDocs(ctx.docPaths);
  }

  const policy = loadReviewPolicy();
  const { skipCategories, skipSections } = getGlobalSkips(policy);

  const scopedRulesExtra = getScopedRulesText(policy.rulesScoped, stats.files);
  const customRules = [policy.rulesText, scopedRulesExtra].filter(Boolean).join("\n") || undefined;
  const severityCalibration = policy.severityText;

  for (const w of policy.warnings) {
    console.error(chalk.yellow(`Warning: ${w}`));
  }
  const initialWarningCount = policy.warnings.length;

  // AST behavioral changes (deterministic, pre-LLM)
  let behavioralChanges: BehavioralChange[] = [];
  try {
    behavioralChanges = await detectBehavioralChanges(diff, stats, ctx.commitRef);
    if (behavioralChanges.length > 0 && ctx.debug) {
      console.error(chalk.bold("Behavioral changes detected:"), chalk.dim(`${behavioralChanges.length} structural change(s)`));
      console.error("");
    }
  } catch {
    // Fail open: AST parsing is optional
  }

  const testCoChanges = detectTestCoChanges(stats.files);
  behavioralChanges.push(...testCoChanges);

  const behavioralContext = formatBehavioralChangesForLLM(behavioralChanges);

  // Knowledge graph context (from Graphify)
  let graphContextStr = "";
  let graphSummary: import("../parsers/graph.js").GraphContext | null = null;
  let graphStaleCommits: number | undefined;
  try {
    const { context: graphCtx, summary: gSummary, truncated: graphTruncated, staleCommits } = await loadGraphContext(
      stats.files, config, ctx.graphPath, ctx.noGraph,
    );
    graphContextStr = graphCtx;
    graphSummary = gSummary;
    graphStaleCommits = staleCommits;
    if (graphTruncated) {
      const maxChars = config.analysis?.maxGraphContextChars ?? 8192;
      console.error(chalk.yellow(
        `\n⚠ Graph context truncated to ${maxChars} chars. ` +
        `Increase with: vdiff config set analysis.maxGraphContextChars <value> (0 = unlimited)\n`
      ));
    }
  } catch {
    // Fail open: graph context is optional
  }

  // Structural metrics (deterministic, from graph.json)
  let structuralMetrics: MetricsResult | undefined;
  if (!ctx.noGraph) {
    try {
      const metricsGraphPath = ctx.graphPath ?? config.analysis?.graphPath ?? "graphify-out/graph.json";
      structuralMetrics = computeMetrics(metricsGraphPath);
    } catch {
      // Fail open: metrics are optional
    }
  }

  // Finding registry: load prior findings, diff-hash guard
  const registry = ctx.fresh ? undefined : loadRegistry();
  const diffHashValue = hashDiff(diff);
  const diffScope = ctx.commitRef ? `commit:${ctx.commitRef}` : "staged";
  let priorFindingsContext = "";
  let priorFindingsCount = 0;

  const lastSession = registry?.sessions[registry.sessions.length - 1];
  const sameDiff = lastSession?.diffHash === diffHashValue;

  if (registry) {
    const priorFindings = getRelevantPriorFindings(registry, stats.files);
    priorFindingsContext = formatPriorFindingsForLLM(priorFindings);
    priorFindingsCount = priorFindings.length;

    if (priorFindings.length > 0 && ctx.debug) {
      console.error(chalk.bold("Prior findings:"), chalk.dim(`${priorFindings.length} open finding(s) injected for verification`));
      console.error("");
    }

    const highFiles = filesWithPriorHighFindings(registry, stats.files);
    if (highFiles.length > 0 && !ctx.includeContext) {
      for (const f of highFiles) {
        if (!fileContext.some(fc => fc.path === f)) {
          try {
            const content = readFileSync(f, "utf-8");
            fileContext.push({ path: f, content });
          } catch { /* skip unreadable files */ }
        }
      }
      if (ctx.debug) {
        console.error(chalk.bold("Auto-loaded source:"), chalk.dim(`${highFiles.length} file(s) with prior HIGH findings`));
        console.error("");
      }
    }
  }

  const contextThreshold = config.analysis?.contextThreshold ?? 1.0;
  const result = await runMultiPassAnalysis(client, formattedDiff, stats, fileContext, docsContext, isHigh, customRules, ctx.debug, contextThreshold, behavioralContext, graphContextStr, priorFindingsContext, ctx.verify, severityCalibration);
  result.behavioralChanges = behavioralChanges.length > 0 ? behavioralChanges : undefined;
  if (graphSummary) result.graphContext = graphSummary;
  if (graphStaleCommits !== undefined) result.graphStaleCommits = graphStaleCommits;
  if (structuralMetrics) result.structuralMetrics = structuralMetrics;

  // Reconcile findings with registry
  if (registry && !sameDiff) {
    withRegistryLock(() => {
      const freshRegistry = loadRegistry();
      const session = createSession(diffHashValue, diffScope, stats.files);
      const delta = reconcileFindings(freshRegistry, result.inferences, session);
      result.findingDelta = delta;
      saveRegistry(freshRegistry);
    });
  } else if (registry && sameDiff) {
    // Same diff re-run: compute delta read-only (no new session, no save)
    const snapshot = structuredClone(registry);
    const priorDiffSession = [...snapshot.sessions].reverse().find(s => s.diffHash !== diffHashValue);
    if (priorDiffSession) {
      const session = createSession(diffHashValue, diffScope, stats.files);
      const delta = reconcileFindings(snapshot, result.inferences, session);
      delta.priorSessionTimestamp = priorDiffSession.timestamp;
      result.findingDelta = delta;
    }
  } else if (!registry) {
    withRegistryLock(() => {
      const newRegistry = { version: 1 as const, sessions: [] as import("../reviews/types.js").ReviewSession[], findings: [] as import("../reviews/types.js").Finding[], nextId: 1 };
      const session = createSession(diffHashValue, diffScope, stats.files);
      reconcileFindings(newRegistry, result.inferences, session);
      saveRegistry(newRegistry);
    });
  }

  let suppressed = 0;
  if (skipCategories.size > 0) {
    const before = result.inferences.length;
    result.inferences = result.inferences.filter(i => !skipCategories.has(i.category));
    suppressed += before - result.inferences.length;
  }
  if (policy.skipScoped.length > 0) {
    const { filtered, suppressed: scopedSuppressed } = applyScopedSkips(result.inferences, policy.skipScoped, policy.warnings);
    result.inferences = filtered;
    suppressed += scopedSuppressed;
  }
  if (skipSections.has("facts")) { suppressed += result.facts.length; result.facts = []; }
  if (skipSections.has("inferences")) { suppressed += result.inferences.length; result.inferences = []; }
  if (skipSections.has("missing_evidence")) { suppressed += result.missingEvidence.length; result.missingEvidence = []; }
  if (skipSections.has("checklist")) { suppressed += result.checklist.length; result.checklist = []; }
  if (skipSections.has("review_focus")) { suppressed += result.reviewFocus.length; result.reviewFocus = []; }

  if (policy.skipScoped.length > 0) {
    for (const [section, key] of [
      ["facts", "facts"], ["missing_evidence", "missingEvidence"],
      ["checklist", "checklist"], ["review_focus", "reviewFocus"],
    ] as const) {
      const arr = result[key] as { file: string }[];
      const { filtered, suppressed: n } = applyScopedSectionSkips(arr, policy.skipScoped, section, policy.warnings);
      (result as any)[key] = filtered;
      suppressed += n;
    }
  }

  for (const w of policy.warnings.slice(initialWarningCount)) {
    console.error(chalk.yellow(`Warning: ${w}`));
  }

  if (suppressed > 0 && ctx.debug) {
    console.error(chalk.dim(`  Skip directives suppressed ${suppressed} finding${suppressed > 1 ? "s" : ""}`));
  }

  result.verdict = computeVerdict(result);

  if (result.tokenUsage) {
    result.tokenUsage.model = client.model;
    result.tokenUsage.estimatedCost = estimateCost(
      result.tokenUsage.promptTokens,
      result.tokenUsage.completionTokens,
      client.provider,
      client.model,
    );
  }

  if (ctx.debug && result.tokenUsage) {
    const parts: string[] = [
      client.model,
      `${result.tokenUsage.promptTokens.toLocaleString()} tokens in`,
      `${result.tokenUsage.completionTokens.toLocaleString()} out`,
    ];
    if (graphSummary) parts.push("graph loaded");
    if (priorFindingsCount > 0) parts.push(`${priorFindingsCount} prior finding${priorFindingsCount !== 1 ? "s" : ""}`);
    console.error(chalk.dim(`[debug] ${parts.join(" \u00b7 ")}`));
    console.error("");
  }

  return result;
}

const RULES_DIR = ".vdiff/rules";

export interface CustomRulesResult {
  rulesText?: string;
  skipCategories: Set<string>;
  skipSections: Set<string>;
  warnings: string[];
}

export function loadCustomRules(rulesDir: string = RULES_DIR): CustomRulesResult {
  const result: CustomRulesResult = { skipCategories: new Set(), skipSections: new Set(), warnings: [] };
  if (!existsSync(rulesDir)) return result;

  try {
    const files = readdirSync(rulesDir)
      .filter(f => f.endsWith(".md") || f.endsWith(".txt"))
      .sort();

    if (files.length === 0) return result;

    const rules: string[] = [];
    for (const file of files) {
      try {
        const content = readFileSync(join(rulesDir, file), "utf-8").trim();
        if (!content) continue;

        for (const line of content.split("\n")) {
          const trimmed = line.trim().toLowerCase();
          if (trimmed.startsWith("skip:")) {
            const value = trimmed.slice(5).trim();
            if ((VALID_SKIP_SECTIONS as readonly string[]).includes(value)) {
              result.skipSections.add(value);
            } else if ((VALID_RISK_CATEGORIES as readonly string[]).includes(value)) {
              result.skipCategories.add(value);
            } else {
              result.warnings.push(`Unknown skip value "${value}" in ${file}. Valid: ${[...VALID_RISK_CATEGORIES, ...VALID_SKIP_SECTIONS].join(", ")}`);
            }
          }
        }

        const nonSkipLines = content.split("\n").filter(l => !l.trim().toLowerCase().startsWith("skip:")).join("\n").trim();
        if (nonSkipLines) rules.push(nonSkipLines);
      } catch {
        // skip unreadable files
      }
    }

    result.rulesText = rules.length > 0 ? rules.join("\n") : undefined;
    return result;
  } catch {
    return result;
  }
}

// Re-export utilities that may be used externally
export { extractJSON, parseAnalysisResponse } from "./parser.js";
export { findPricing, toLLMError } from "./llm-utils.js";
