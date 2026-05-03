import type { Summary, Fact, BehavioralChange } from "./facts.js";
import type { Inference, MissingEvidence } from "./findings.js";
import type { ChecklistItem, ReviewFocusItem, SpecAlignment } from "./review.js";
import type { Verdict } from "./verdict.js";

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCost?: number;
  model?: string;
}

export interface RunMeta {
  elapsedMs?: number;
  specPaths?: string[];
  graphPath?: string;
  thinkingLevel?: "low" | "high";
  includeContext?: boolean;
  baseRef?: string;
  baseBranch?: string;
  diffMode?: "staged" | "unstaged" | "commit" | "all" | "branch";
  unstagedCount?: number;
  diffHash?: string;
}

export interface FindingCaps {
  high: number | null;
  medium: number | null;
  low: number | null;
}

export const DEFAULT_FINDING_CAPS: FindingCaps = {
  high: null,
  medium: 10,
  low: 5,
};

export interface AnalysisResult {
  summary: Summary;
  facts: Fact[];
  inferences: Inference[];
  missingEvidence: MissingEvidence[];
  checklist: ChecklistItem[];
  reviewFocus: ReviewFocusItem[];
  verdict?: Verdict;
  specAlignments?: SpecAlignment[];
  behavioralChanges?: BehavioralChange[];
  graphContext?: import("../../parsers/graph.js").GraphContext;
  graphStaleCommits?: number;
  structuralMetrics?: import("../../analyzers/metrics.js").MetricsResult;
  findingDelta?: import("../../reviews/types.js").FindingDelta;
  tokenUsage?: TokenUsage;
  truncated?: boolean;
  contextNote?: string;
  contextBudget?: import("../../context/manager.js").ContextBudget;
  runMeta?: RunMeta;
}
