declare const VDIFF_VERSION: string;

import chalk from "chalk";
import { execFile } from "child_process";
import { promisify } from "util";
import { getDiff, assertSafeRef } from "../parsers/diff.js";
import { filterDiffByPath } from "../parsers/context.js";
import { analyze } from "../analyzers/core.js";
import { formatOutput } from "../output/formatter.js";
import { getConfig } from "../config/store.js";
import { recordUsage, promptFeedback } from "../infra/telemetry.js";
import type { AnalyzeOptions } from "./types.js";
import type { RunMeta, FindingCaps } from "../output/types/result.js";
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

function detectPrimaryLanguage(result: import("../output/types.js").AnalysisResult): string | undefined {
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

async function getBranchName(): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
    const name = stdout.trim();
    return name && name !== "HEAD" ? name : undefined;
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

export async function analyzeCommand(options: AnalyzeOptions & { stdinData?: string }): Promise<void> {
  const startTime = Date.now();

  const config = getConfig();

  const policy = loadReviewPolicy();
  const findingCaps: FindingCaps = {
    high: resolveCap(policy.caps?.high, config.analysis?.maxFindings?.high, DEFAULT_FINDING_CAPS.high),
    medium: resolveCap(policy.caps?.medium, config.analysis?.maxFindings?.medium, DEFAULT_FINDING_CAPS.medium),
    low: resolveCap(policy.caps?.low, config.analysis?.maxFindings?.low, DEFAULT_FINDING_CAPS.low),
  };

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
    process.exit(1);
  }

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

  const cached = findResultByDiffHash(diffHashValue);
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
    printLicenseFooter(options.format);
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

  const showFeedback =
    options.feedback !== false &&
    options.format === "pretty" &&
    !options.stdinData;
  const feedback = showFeedback ? await promptFeedback() : (-1 as const);

  if (options.format === "pretty" && result.inferences.length > 0) {
    console.error(chalk.dim(`  Tip: suppress known findings with: vdiff rule add "your rule here"\n`));
  }

  const flags = [
    options.spec?.length ? "--spec" : "",
    options.graph ? "--graph" : "",
    options.verify ? "--verify" : "",
    options.strict ? "--strict" : "",
    options.files ? "--files" : "",
    options.fresh ? "--fresh" : "",
    options.base ? "--base" : "",
    options.commit ? "--commit" : "",
  ].filter(Boolean).join(",");

  recordUsage({
    command: "analyze",
    version: typeof VDIFF_VERSION !== "undefined" ? VDIFF_VERSION : "0.0.0-dev",
    plan: "oss",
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
    cached: false,
    flags: flags || undefined,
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
    impactLevel: result.graphContext
      ? computeImpactLevel(result.graphContext)
      : undefined,
    graphFiles: result.structuralMetrics?.graph?.files,
    graphDeps: result.structuralMetrics?.graph?.dependencies,
    graphCommunities: result.structuralMetrics?.graph?.communities,
    communitiesCrossed: result.graphContext?.communitiesCrossed,
    godNodesAffected: result.graphContext?.godNodesAffected,
    totalDependents: result.graphContext?.totalDependents,
  }).catch(() => {});

  printLicenseFooter(options.format);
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
