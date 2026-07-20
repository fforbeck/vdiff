/**
 * @4bk/vdiff/core - Programmatic API for vdiff
 *
 * Use this entry point to integrate vdiff into GitHub Apps, Actions,
 * or other automation tools.
 *
 * @example
 * ```typescript
 * import { analyze, formatMarkdown } from '@4bk/vdiff/core';
 *
 * const config = { llm: { provider: 'anthropic', apiKey: process.env.ANTHROPIC_API_KEY } };
 * const result = await analyze(diff, config, { thinkingLevel: 'low' });
 * const markdown = formatMarkdown(result);
 * ```
 */

// Core analyzer
export { analyze } from "../analyzers/core.js";
export type { AnalyzeContext } from "../analyzers/core.js";

// Output formatters
export { formatMarkdown } from "../output/markdown.js";
export { formatOutput } from "../output/formatter.js";

// Types
export type { AnalysisResult, TokenUsage, RunMeta, FindingCaps } from "../output/types/result.js";
export type { Summary, Fact, BehavioralChange, DiffStats } from "../output/types/facts.js";
export type { Inference, MissingEvidence } from "../output/types/findings.js";
export type { Verdict } from "../output/types/verdict.js";
export type { ChecklistItem, ReviewFocusItem, SpecAlignment } from "../output/types/review.js";
export type { Severity, Confidence, RiskCategory } from "../output/types/common.js";

// Config types
export type { VdiffConfig } from "../config/store.js";
export type { LLMProvider } from "../llm/types.js";

// Diff parsing utilities
export { parseDiffStats } from "../parsers/diff.js";
