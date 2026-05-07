declare const VDIFF_VERSION: string;

import chalk from "chalk";
import { existsSync } from "fs";
import { execFile } from "child_process";
import { promisify } from "util";
import { getDiff, assertSafeRef, parseDiffStats } from "../parsers/diff.js";
import { resolveGraphPath } from "../parsers/graph.js";
import { filterDiffByPath } from "../parsers/context.js";
import { analyze } from "../analyzers/core.js";
import { formatOutput } from "../output/formatter.js";
import { getConfig } from "../config/store.js";
import type { LLMProvider } from "../llm/types.js";
import { getDefaultModel, getHighModel } from "../llm/models.js";
import { recordUsage, promptFeedback, resolveUsageSource } from "../infra/telemetry.js";
import type { AnalyzeOptions } from "./types.js";
import type { AnalysisResult, RunMeta, FindingCaps } from "../output/types/result.js";
import { DEFAULT_FINDING_CAPS } from "../output/types/result.js";
import { saveResult, findResultByDiffHash } from "../reviews/results.js";
import { hashDiff } from "../reviews/store.js";
import { loadReviewPolicy } from "../config/policy.js";
import { computeImpactLevel } from "../output/pretty.js";

const execFileAsync = promisify(execFile);

/** Shown after each analysis for human-readable formats; skipped for JSON pipelines. */
function printLicenseFooter(format: AnalyzeOptions["format"]): void {
  if (format === "json") return;
  console.error(
    chalk.dim(
      "  Licensing: free for personal (non-commercial) use. Commercial use requires a license (contato@4bk.com.br). " +
        "See LICENSE for details.",
    ),
  );
}

function detectPrimaryLanguage(result: AnalysisResult): string | undefined {
  const exts: Record<string, number> = {};
  for (const fact of result.facts ?? []) {
    const ext = fact.file?.split(".").pop();
    if (ext && ext.length <= 10) exts[ext] = (exts[ext] ?? 0) + 1;
  }
  const sorted = Object.entries(exts).sort((a, b) => b[1] - a[1]);
  return sorted[0]?.[0];
}

function resolveCap(
  policyCap: number | null | undefined,
  configCap: number | null | undefined,
  defaultCap: number | null,
): number | null {
  if (policyCap !== undefined) return policyCap;
  return configCap ?? defaultCap;
}

async function getHeadRef(): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--short", "HEAD"]);
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

async function getMergeBaseShort(base: string): Promise<string | undefined> {
  assertSafeRef(base);
  try {
    const { stdout } = await execFileAsync("git", ["merge-base", "--short", base, "HEAD"]);
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

function dryRunEmit(
  options: AnalyzeOptions & { stdinData?: string },
  params: {
    diffMode: RunMeta["diffMode"];
    diffHash: string;
    stats: ReturnType<typeof parseDiffStats>;
    wouldUseCache: boolean;
    graph:
      | { skipped: true }
      | { resolved: string; relative: string; exists: boolean }
      | { error: string };
    provider: LLMProvider;
    modelId: string;
  },
): void {
  const hasKey = !!(getConfig().llm?.apiKey ?? "");
  const base = {
    dryRun: true,
    diffMode: params.diffMode,
    diffHash: params.diffHash,
    stats: params.stats,
    thinkingLevel: options.thinkingLevel ?? "low",
    includesFullFiles: !!options.files,
    verifyPass: !!options.verify,
    specPaths: options.spec ?? [],
    graph: params.graph,
    wouldUseCachedResult: params.wouldUseCache,
    configuredApiKey: hasKey,
    wouldCallLlm: hasKey && !params.wouldUseCache,
    provider: params.provider,
    model: params.modelId,
    formatRequested: options.format,
  };

  if (options.format === "json") {
    console.log(JSON.stringify(base, null, 2));
    return;
  }

  if (options.format === "markdown") {
    const lines = [
      "## vdiff dry-run",
      "",
      `- **diff mode:** ${params.diffMode}`,
      `- **files:** ${params.stats.filesChanged} (+${params.stats.linesAdded} / -${params.stats.linesRemoved})`,
      `- **thinking level:** ${options.thinkingLevel ?? "low"}`,
      `- **model:** ${params.modelId}`,
      `- **provider:** ${params.provider}`,
      `- **full files:** ${options.files ? "yes" : "no"}`,
      `- **verify pass:** ${options.verify ? "yes" : "no"}`,
      `- **spec paths:** ${(options.spec ?? []).join(", ") || "(none)"}`,
      `- **cached replay:** ${params.wouldUseCache ? "yes (no LLM)" : "no"}`,
      `- **API key:** ${hasKey ? "configured" : "missing (set before real run)"}`,
      `- **would invoke LLM:** ${base.wouldCallLlm ? "yes" : "no"}`,
      "",
      "### Knowledge graph",
    ];
    if ("skipped" in params.graph && params.graph.skipped) {
      lines.push("- skipped (`--no-graph`)");
    } else if ("error" in params.graph) {
      lines.push(`- error: ${params.graph.error}`);
    } else if ("resolved" in params.graph) {
      lines.push(`- ${params.graph.exists ? "found" : "missing"} → \`${params.graph.resolved}\``);
    }
    console.log(lines.join("\n"));
    return;
  }

  console.log(chalk.bold("  Dry-run — no LLM calls\n"));
  console.log(chalk.dim("  Diff mode"), params.diffMode);
  console.log(
    chalk.dim("  Stats"),
    `${params.stats.filesChanged} files (+${params.stats.linesAdded} / -${params.stats.linesRemoved})`,
  );
  console.log(chalk.dim("  Thinking level"), options.thinkingLevel ?? "low");
  console.log(chalk.dim("  Model"), params.modelId, chalk.dim(`(${params.provider})`));
  if ("skipped" in params.graph && params.graph.skipped) {
    console.log(chalk.dim("  Graph"), "skipped (--no-graph)");
  } else if ("error" in params.graph) {
    console.log(chalk.yellow("  Graph"), params.graph.error);
  } else if ("resolved" in params.graph) {
    console.log(
      chalk.dim("  Graph"),
      params.graph.exists ? chalk.green("found") : chalk.yellow("missing"),
      chalk.dim(params.graph.resolved),
    );
  }
  console.log(chalk.dim("  Would replay cache"), params.wouldUseCache ? chalk.green("yes") : "no");
  console.log(chalk.dim("  Would call LLM"), base.wouldCallLlm ? chalk.cyan("yes") : chalk.dim("no"));
  if (!hasKey) {
    console.log(chalk.yellow("\n  No API key — configure with vdiff config set --global llm.apiKey …\n"));
  } else {
    console.log();
  }
}

function buildAnalyzeFlags(options: AnalyzeOptions): string {
  return [
    options.spec?.length ? "--spec" : "",
    options.graph ? "--graph" : "",
    options.verify ? "--verify" : "",
    options.strict ? "--strict" : "",
    options.files ? "--files" : "",
    options.fresh ? "--fresh" : "",
    options.base ? "--base" : "",
    options.commit ? "--commit" : "",
    options.feedback === false ? "--no-feedback" : "",
  ]
    .filter(Boolean)
    .join(",");
}

async function finishAnalyzeUsageAndFooter(
  options: AnalyzeOptions & { stdinData?: string },
  result: AnalysisResult,
  diffContent: string,
  elapsed: number,
  config: ReturnType<typeof getConfig>,
  cached: boolean,
): Promise<void> {
  const showFeedback =
    options.feedback !== false && options.format === "pretty" && !options.stdinData;
  const feedback = showFeedback ? await promptFeedback() : (-1 as const);

  if (options.format === "pretty" && result.inferences.length > 0) {
    console.error(chalk.dim(`  Tip: suppress known findings with: vdiff rule add "your rule here"\n`));
  }

  recordUsage({
    command: "analyze",
    version: typeof VDIFF_VERSION !== "undefined" ? VDIFF_VERSION : "0.0.0-dev",
    plan: "oss",
    source: resolveUsageSource(),
    feedback,
    durationMs: elapsed,
    diffLineCount: diffContent.split("\n").length,
    fileCount: result.summary?.filesChanged,
    language: detectPrimaryLanguage(result),
    provider: config.llm?.provider,
    model: result.tokenUsage?.model ?? config.llm?.model,
    thinkingLevel: options.thinkingLevel,
    findingsHigh: result.inferences.filter((i) => i.severity === "high").length,
    findingsMedium: result.inferences.filter((i) => i.severity === "medium").length,
    findingsLow: result.inferences.filter((i) => i.severity === "low").length,
    verdict: result.verdict?.mergeReady,
    cached,
    flags: buildAnalyzeFlags(options) || undefined,
    exitCode: Number(process.exitCode ?? 0),
    tokensIn: result.tokenUsage?.promptTokens,
    tokensOut: result.tokenUsage?.completionTokens,
    estimatedCostUsd: result.tokenUsage?.estimatedCost,
    qualitySignal: result.structuralMetrics?.qualitySignal,
    qualityMod: result.structuralMetrics?.modularity?.score,
    qualityAcy: result.structuralMetrics?.acyclicity?.score,
    qualityDep: result.structuralMetrics?.depth?.score,
    qualityEq: result.structuralMetrics?.equality?.score,
    contextUsage: result.contextBudget?.budgetTokens
      ? result.contextBudget.usedTokens / result.contextBudget.budgetTokens
      : undefined,
    verdictRisk: result.verdict?.riskScore,
    impactLevel: result.graphContext ? computeImpactLevel(result.graphContext) : undefined,
    graphFiles: result.structuralMetrics?.graph?.files,
    graphDeps: result.structuralMetrics?.graph?.dependencies,
    graphCommunities: result.structuralMetrics?.graph?.communities,
    communitiesCrossed: result.graphContext?.communitiesCrossed,
    godNodesAffected: result.graphContext?.godNodesAffected,
    totalDependents: result.graphContext?.totalDependents,
  }).catch(() => {});

  printLicenseFooter(options.format);
}

export async function analyzeCommand(options: AnalyzeOptions & { stdinData?: string }): Promise<void> {
  const startTime = Date.now();

  const config = getConfig();

  const policy = loadReviewPolicy();
  const findingCaps: FindingCaps = {
    high: resolveCap(policy.caps?.high, config.analysis?.maxFindings?.high, DEFAULT_FINDING_CAPS.high),
    medium: resolveCap(policy.caps?.medium, config.analysis?.maxFindings?.medium, DEFAULT_FINDING_CAPS.medium),
    low: resolveCap(policy.caps?.low, config.analysis?.maxFindings?.low, DEFAULT_FINDING_CAPS.low),
  };

  let diffContent: string;
  let resolvedMode: RunMeta["diffMode"] = "unstaged";
  let unstagedCount: number | undefined;

  if (options.stdinData) {
    diffContent = options.stdinData;
  } else {
    const result = await getDiff(options);
    diffContent = result.diff;
    resolvedMode = result.resolvedMode;
    unstagedCount = result.unstagedCount;
  }

  if (options.path) {
    diffContent = filterDiffByPath(diffContent, options.path);
  }

  if (!diffContent.trim()) {
    if (options.path) {
      console.log(`No changes matching pattern: ${options.path}`);
    } else if (resolvedMode === "staged") {
      console.log("No staged changes to analyze.");
      console.log("\nTip: Use 'vdiff' without --staged to analyze unstaged changes,");
      console.log("     or stage files with 'git add <file>' first.");
    } else if (options.commit) {
      console.log(`No changes found in commit ${options.commit}.`);
    } else if (options.base) {
      console.log(`No changes between current branch and ${options.base}.`);
    } else {
      console.log("No staged or unstaged changes to analyze.");
      console.log("\nTip: Stage changes with 'git add <file>', or use:");
      console.log("  vdiff --commit HEAD    # Analyze last commit");
      console.log("  vdiff --base main      # Compare branch against main");
    }
    return;
  }

  const diffHashValue = hashDiff(diffContent);
  const stats = parseDiffStats(diffContent);

  const provider = (config.llm?.provider ?? "anthropic") as LLMProvider;
  const modelId =
    options.thinkingLevel === "high"
      ? (config.llm?.highModel ?? getHighModel(provider))
      : (config.llm?.model ?? getDefaultModel(provider));

  let graphBlock:
    | { skipped: true }
    | { resolved: string; relative: string; exists: boolean }
    | { error: string };
  if (options.noGraph) {
    graphBlock = { skipped: true };
  } else {
    try {
      const resolved = resolveGraphPath(config, options.graph);
      const relative = options.graph ?? config.analysis?.graphPath ?? "graphify-out/graph.json";
      graphBlock = { resolved, relative, exists: existsSync(resolved) };
    } catch (e) {
      graphBlock = { error: (e as Error).message };
    }
  }

  const cached = findResultByDiffHash(diffHashValue);
  const wouldUseCache =
    !!(cached && !options.fresh && cachedOptionsMatch(cached.result, options, cached.timestamp));

  if (options.dryRun) {
    dryRunEmit(options, {
      diffMode: resolvedMode,
      diffHash: diffHashValue,
      stats,
      wouldUseCache,
      graph: graphBlock,
      provider,
      modelId,
    });
    return;
  }

  if (!config.llm?.apiKey) {
    console.error("Error: No LLM API key configured.\n");
    console.error("Get started:");
    console.error("  vdiff config set --global llm.provider anthropic   # or openai");
    console.error("  vdiff config set --global llm.apiKey <your-key>");
    console.error("\nThen run:");
    console.error("  vdiff              # analyze changes (staged if any, else unstaged)");
    console.error("  vdiff --staged     # force staged changes only");
    console.error("  vdiff -f           # include full source files for accuracy");
    console.error("  vdiff --thinking-level high  # deep analysis (better model + files)");
    console.error("  vdiff -s spec.md   # verify changes against a spec/PRD");
    console.error("  Tip: Preview without LLM:");
    console.error("  vdiff --dry-run");
    process.exit(1);
  }

  if (cached && !options.fresh && cachedOptionsMatch(cached.result, options, cached.timestamp)) {
    const output = formatOutput(cached.result, {
      format: options.format,
      verbose: options.verbose,
      minSeverity: options.min ?? (options.verbose || options.thinkingLevel === "high" ? "low" : "high"),
      findingCaps,
    });
    console.log(output);
    console.log(chalk.dim(`  (cached from ${formatCacheAge(cached.timestamp)} - no LLM calls)`));

    if (cached.result.verdict) {
      if (cached.result.verdict.mergeReady === "not_ready") {
        process.exitCode = 1;
      } else if (options.strict && cached.result.verdict.mergeReady === "caution") {
        process.exitCode = 1;
      }
    }
    await finishAnalyzeUsageAndFooter(
      options,
      cached.result,
      diffContent,
      Date.now() - startTime,
      config,
      true,
    );
    return;
  }

  if (options.thinkingLevel === "high") {
    console.error(chalk.yellow("  \u26A0 Deep analysis mode: it may take several minutes on large diffs"));
    console.error("");
  }

  if (!options.spec || options.spec.length === 0) {
    console.error(chalk.dim(`  Tip: add -s <spec.md> to verify against requirements`));
    console.error("");
  }

  const result = await analyze(diffContent, config, {
    thinkingLevel: options.thinkingLevel,
    includeContext: options.files,
    docPaths: options.spec,
    debug: options.debug,
    commitRef: options.commit,
    graphPath: options.graph,
    noGraph: options.noGraph,
    fresh: options.fresh,
    verify: options.verify,
  });

  const elapsed = Date.now() - startTime;
  const headRef = await getHeadRef();

  let baseRef = headRef;
  let baseBranch: string | undefined;
  if (options.base) {
    const mergeBaseHash = await getMergeBaseShort(options.base);
    baseRef = mergeBaseHash && headRef ? `${mergeBaseHash}...${headRef}` : headRef;
    baseBranch = options.base;
  }

  result.runMeta = {
    elapsedMs: elapsed,
    specPaths: options.spec,
    graphPath: options.graph,
    thinkingLevel: options.thinkingLevel,
    includeContext: options.files,
    baseRef,
    baseBranch,
    diffMode: resolvedMode,
    unstagedCount,
    diffHash: diffHashValue,
  };

  const output = formatOutput(result, {
    format: options.format,
    verbose: options.verbose,
    minSeverity: options.min ?? (options.verbose || options.thinkingLevel === "high" ? "low" : "high"),
    findingCaps,
  });
  console.log(output);

  if (result.verdict) {
    if (result.verdict.mergeReady === "not_ready") {
      process.exitCode = 1;
    } else if (options.strict && result.verdict.mergeReady === "caution") {
      process.exitCode = 1;
    }
  }

  saveResult(result, config.review?.historyLimit);

  await finishAnalyzeUsageAndFooter(options, result, diffContent, elapsed, config, false);
}

export function cachedOptionsMatch(
  result: import("../output/types.js").AnalysisResult,
  options: AnalyzeOptions,
  cachedTimestamp?: string,
): boolean {
  const meta = result.runMeta;
  if (!meta) return false;

  const cachedSpec = meta.specPaths?.join(",") ?? "";
  const currentSpec = options.spec?.join(",") ?? "";
  if (cachedSpec !== currentSpec) return false;

  if ((meta.thinkingLevel ?? "low") !== (options.thinkingLevel ?? "low")) return false;
  if (!!meta.includeContext !== !!options.files) return false;

  const cachedGraph = meta.graphPath ?? "";
  const currentGraph = options.graph ?? "";
  if (cachedGraph !== currentGraph) return false;

  if (cachedTimestamp) {
    const cachedAt = new Date(cachedTimestamp);
    if (!isNaN(cachedAt.getTime())) {
      if (filesModifiedSince(options.spec, cachedAt)) return false;
      if (options.graph && filesModifiedSince([options.graph], cachedAt)) return false;
    }
  }

  return true;
}

function filesModifiedSince(paths: string[] | undefined, since: Date): boolean {
  if (!paths || paths.length === 0) return false;
  try {
    const { statSync } = require("fs");
    for (const p of paths) {
      try {
        const stat = statSync(p);
        if (stat.mtimeMs > since.getTime()) return true;
      } catch {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function formatCacheAge(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp).getTime();
  if (isNaN(parsed)) return "unknown time ago";
  const diff = Date.now() - parsed;
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
