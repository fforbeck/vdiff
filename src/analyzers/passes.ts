import chalk from "chalk";
import type { LLMClient } from "../llm/types.js";
import { formatContextForLLM, type FileContext } from "../parsers/context.js";
import { getSystemPrompt, getAnalysisPrompt } from "../prompts/index.js";
import {
  getFactsSystemPrompt, getFactsPrompt, parseFactsResponse,
  getSpecAlignmentSystemPrompt, getSpecAlignmentPrompt, parseSpecAlignmentResponse,
  getRisksSystemPrompt, getRisksPrompt, parseRisksResponse,
  getSynthesisSystemPrompt, getSynthesisPrompt, parseSynthesisResponse,
} from "../prompts/passes.js";
import {
  getVerifySystemPrompt, getVerifyPrompt, parseVerifyResponse, applyVerifications,
} from "../prompts/verify.js";
import { manageContext } from "../context/manager.js";
import type { AnalysisResult, TokenUsage } from "../output/types/result.js";
import type { Severity } from "../output/types/common.js";
import type { ChecklistItem, ReviewFocusItem, SpecAlignment } from "../output/types/review.js";
import {
  callLLM, accumulateUsage, printPassDebug, printAnalysisStep,
  startSpinner, stopSpinner, toLLMError,
} from "./llm-utils.js";
import { parseAnalysisResponse } from "./parser.js";

export async function runMultiPassAnalysis(
  client: LLMClient,
  formattedDiff: string,
  stats: { filesChanged: number; linesAdded: number; linesRemoved: number },
  fileContext: FileContext[],
  docsContext: FileContext[],
  high?: boolean,
  customRules?: string,
  debug?: boolean,
  contextThreshold: number = 1.0,
  behavioralContext: string = "",
  graphContext: string = "",
  priorFindingsContext: string = "",
  verify?: boolean,
  severityCalibration?: string,
): Promise<AnalysisResult> {
  const totalUsage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let truncated = false;
  const hasVerify = !!verify;
  const totalSteps = 2 + (docsContext.length > 0 ? 1 : 0) + (hasVerify ? 1 : 0) + 1;
  let currentStep = 0;

  // ── Facts ──────────────────────────────────────────────────────────────
  const factsSystem = getFactsSystemPrompt();
  const factsUser = getFactsPrompt({
    diff: formattedDiff,
    filesChanged: stats.filesChanged,
    linesAdded: stats.linesAdded,
    linesRemoved: stats.linesRemoved,
    high,
  });

  if (debug) {
    printAnalysisStep(++currentStep, totalSteps);
  }

  const factsResponse = await callLLM(client, factsSystem, factsUser, "Reading...");
  truncated = truncated || factsResponse.truncated;
  accumulateUsage(totalUsage, factsResponse.usage);
  if (debug) printPassDebug("Facts", factsResponse, client.model);
  const { summary, systemImplication, facts } = parseFactsResponse(factsResponse.content);

  // ── Spec Alignment (only when spec docs provided) ──────────────────────
  let specAlignments: SpecAlignment[] | undefined;

  if (docsContext.length > 0) {
    try {
      const specContent = docsContext.map(d => `### ${d.path}\n${d.content}`).join("\n\n");
      const specSystem = getSpecAlignmentSystemPrompt();
      const specUser = getSpecAlignmentPrompt({
        diff: formattedDiff,
        facts,
        specContent,
      });

      if (debug) {
        printAnalysisStep(++currentStep, totalSteps);
      }

      const specResponse = await callLLM(client, specSystem, specUser, "Learning...");
      truncated = truncated || specResponse.truncated;
      accumulateUsage(totalUsage, specResponse.usage);
      if (debug) printPassDebug("Spec", specResponse, client.model);
      const { alignments } = parseSpecAlignmentResponse(specResponse.content);
      specAlignments = alignments;
      if (alignments.length === 0 && debug) {
        console.error(chalk.dim("  No spec alignments matched."));
      }
    } catch (err) {
      console.error(chalk.yellow("⚠ Spec alignment check failed, continuing without alignment results."));
      console.error(chalk.dim(`  ${err instanceof Error ? err.message : String(err)}`));
    }
  }

  // ── Risks ──────────────────────────────────────────────────────────────
  const risksSystem = getRisksSystemPrompt(high, severityCalibration);
  let docsExtra = "";
  if (docsContext.length > 0) {
    docsExtra = formatContextForLLM(docsContext, "Requirements / Specification Documents");
  }

  const fixedChars = risksSystem.length + formattedDiff.length + docsExtra.length
    + (customRules?.length ?? 0)
    + behavioralContext.length + graphContext.length + priorFindingsContext.length
    + facts.reduce((sum, f) => sum + f.file.length + f.observation.length + 10, 0)
    + 1500;

  const managed = manageContext(fileContext, fixedChars, client.model, contextThreshold);

  if (managed.note && debug) {
    const dim = chalk.dim;
    const bold = chalk.bold;
    console.error(bold("Managed context:"), dim(managed.note));
    console.error("");
  }

  let extraContext = "";
  if (managed.fileContext.length > 0) {
    extraContext += formatContextForLLM(managed.fileContext, "Full Source of Changed Files");
  }
  if (docsExtra) {
    extraContext += docsExtra;
  }
  if (behavioralContext) {
    extraContext += behavioralContext;
  }
  if (graphContext) {
    extraContext += graphContext;
  }
  if (priorFindingsContext) {
    extraContext += priorFindingsContext;
  }

  const risksUser = getRisksPrompt({
    diff: formattedDiff,
    facts,
    extraContext: extraContext || undefined,
    hasFileContext: managed.fileContext.length > 0,
    hasDocs: docsContext.length > 0,
    hasGraphContext: graphContext.length > 0,
    customRules,
    hasPriorFindings: priorFindingsContext.length > 0,
  });

  if (debug) {
    printAnalysisStep(++currentStep, totalSteps);
  }

  const risksResponse = await callLLM(client, risksSystem, risksUser, "Reasoning...");
  truncated = truncated || risksResponse.truncated;
  accumulateUsage(totalUsage, risksResponse.usage);
  if (debug) printPassDebug("Risks", risksResponse, client.model);
  let { inferences, missingEvidence } = parseRisksResponse(risksResponse.content);

  // ── Verification ───────────────────────────────────────────────────────
  const targetSeverities: Severity[] = high
    ? ["high", "medium"]
    : ["high"];
  const findingsToVerify = inferences.filter(inf => targetSeverities.includes(inf.severity));

  if (hasVerify && findingsToVerify.length > 0) {
    if (debug) {
      printAnalysisStep(++currentStep, totalSteps);
    }

    try {
      const verifySystem = getVerifySystemPrompt();
      const { prompt: verifyUser, sourceAvailability } = getVerifyPrompt({ findings: findingsToVerify });
      const verifyResponse = await callLLM(client, verifySystem, verifyUser, "Verifying...");
      truncated = truncated || verifyResponse.truncated;
      accumulateUsage(totalUsage, verifyResponse.usage);
      if (debug) printPassDebug("Verify", verifyResponse, client.model);

      const { verifications } = parseVerifyResponse(verifyResponse.content, sourceAvailability);
      if (verifications.length > 0) {
        inferences = applyVerifications(inferences, verifications, targetSeverities);
      }
    } catch (err) {
      if (debug) {
        console.error(chalk.yellow(`  Verification failed (fail-open): ${err instanceof Error ? err.message : String(err)}`));
      }
    }
  }

  // ── Synthesis ──────────────────────────────────────────────────────────
  let checklist: ChecklistItem[] = [];
  let reviewFocus: ReviewFocusItem[] = [];

  if (inferences.length > 0 || missingEvidence.length > 0) {
    const synthesisSystem = getSynthesisSystemPrompt();
    const synthesisUser = getSynthesisPrompt(facts, inferences, missingEvidence, high);

    if (debug) {
      printAnalysisStep(++currentStep, totalSteps);
    }

    const synthesisResponse = await callLLM(client, synthesisSystem, synthesisUser, "Preparing report...");
    truncated = truncated || synthesisResponse.truncated;
    accumulateUsage(totalUsage, synthesisResponse.usage);
    if (debug) printPassDebug("Synthesis", synthesisResponse, client.model);
    const synthesis = parseSynthesisResponse(synthesisResponse.content);
    checklist = synthesis.checklist;
    reviewFocus = synthesis.reviewFocus;
  }

  return {
    summary: {
      description: summary,
      systemImplication,
      filesChanged: stats.filesChanged,
      linesAdded: stats.linesAdded,
      linesRemoved: stats.linesRemoved,
    },
    facts,
    inferences,
    missingEvidence,
    checklist,
    reviewFocus,
    specAlignments,
    tokenUsage: totalUsage,
    truncated,
    contextNote: managed.note,
    contextBudget: managed.budget,
  };
}

// ── Legacy single-pass (preserved for reference / fallback) ──────────────

export async function runSinglePassAnalysis(
  client: LLMClient,
  formattedDiff: string,
  stats: { filesChanged: number; linesAdded: number; linesRemoved: number },
  fileContext: FileContext[],
  docsContext: FileContext[],
  high?: boolean,
  customRules?: string,
  debug?: boolean,
): Promise<AnalysisResult> {
  const systemPrompt = getSystemPrompt(high);

  let extraContext = "";
  if (fileContext.length > 0) {
    extraContext += formatContextForLLM(fileContext, "Full Source of Changed Files");
  }
  if (docsContext.length > 0) {
    extraContext += formatContextForLLM(docsContext, "Requirements / Specification Documents");
  }

  const analysisPrompt = getAnalysisPrompt({
    diff: formattedDiff,
    filesChanged: stats.filesChanged,
    linesAdded: stats.linesAdded,
    linesRemoved: stats.linesRemoved,
    extraContext,
    hasFileContext: fileContext.length > 0,
    hasDocs: docsContext.length > 0,
    customRules,
  });

  if (debug) {
    printDebugInfo(client, systemPrompt, analysisPrompt, fileContext, docsContext, customRules);
  }

  const interactive = process.stderr.isTTY === true;
  const spinner = interactive ? startSpinner(`Analyzing with ${client.model}...`) : null;
  if (!interactive) {
    process.stderr.write(chalk.dim(`Analyzing with ${client.model}...\n`));
  }

  let response;
  try {
    response = await client.complete({
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: analysisPrompt },
      ],
      temperature: 0.1,
      maxTokens: 16384,
    });
  } catch (err) {
    throw toLLMError(err, client.provider);
  } finally {
    if (spinner) stopSpinner(spinner);
  }

  const isTruncated = response.finishReason === "length";
  if (isTruncated) {
    console.error(chalk.yellow(
      "\n⚠ Response truncated — the model hit the token limit. " +
      "Output may be incomplete. Try a smaller diff or run without --files."
    ));
  }

  const parsed = parseAnalysisResponse(response.content, stats);
  parsed.truncated = isTruncated;

  if (response.usage) {
    parsed.tokenUsage = {
      promptTokens: response.usage.promptTokens,
      completionTokens: response.usage.completionTokens,
      totalTokens: response.usage.totalTokens,
    };
  }

  return parsed;
}

function printDebugInfo(
  client: LLMClient,
  _systemPrompt: string,
  analysisPrompt: string,
  fileContext: FileContext[],
  docsContext: FileContext[],
  customRules?: string,
): void {
  const dim = chalk.dim;
  const bold = chalk.bold;

  const contextParts: string[] = [`${client.provider}/${client.model}`, `${analysisPrompt.length} chars`];
  if (fileContext.length > 0) contextParts.push(`${fileContext.length} files`);
  if (docsContext.length > 0) contextParts.push(`${docsContext.length} spec docs`);
  if (customRules) contextParts.push("custom rules");

  console.error(bold("[debug]"), dim(contextParts.join(" · ")));
  console.error("");
}
