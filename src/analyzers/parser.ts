import type { AnalysisResult } from "../output/types/result.js";
import type { Fact } from "../output/types/facts.js";
import type { Inference, MissingEvidence } from "../output/types/findings.js";
import type { ChecklistItem, ReviewFocusItem } from "../output/types/review.js";

export function extractJSON(content: string): string {
  // Try code block extraction — require ``` on its own line to avoid
  // matching inline backticks inside JSON string values.
  const codeBlockMatch = content.match(/(?:^|\n)\s*```(?:json)?\s*\n([\s\S]*?)\n\s*```\s*(?:\n|$)/);
  if (codeBlockMatch) {
    return codeBlockMatch[1].trim();
  }

  // Brace matching — find the first { and its matching closing }
  const firstBrace = content.indexOf("{");
  if (firstBrace === -1) return content.trim();

  let depth = 0;
  let lastBrace = -1;
  for (let i = firstBrace; i < content.length; i++) {
    if (content[i] === "{") depth++;
    else if (content[i] === "}") {
      depth--;
      if (depth === 0) {
        lastBrace = i;
        break;
      }
    }
  }

  if (lastBrace === -1) return content.slice(firstBrace).trim();
  return content.slice(firstBrace, lastBrace + 1);
}

export function parseAnalysisResponse(
  content: string,
  stats: { filesChanged: number; linesAdded: number; linesRemoved: number }
): AnalysisResult {
  const jsonContent = extractJSON(content);

  try {
    const parsed = JSON.parse(jsonContent);
    return validateAndNormalize(parsed, stats);
  } catch (error) {
    console.error("Failed to parse LLM response as JSON:", error);
    console.error("Raw response (first 500 chars):", content.slice(0, 500));
    return createEmptyResult(stats);
  }
}

function validateAndNormalize(
  data: unknown,
  stats: { filesChanged: number; linesAdded: number; linesRemoved: number }
): AnalysisResult {
  const obj = data as Record<string, unknown>;
  const summary = obj.summary as Record<string, unknown> | undefined;

  const summaryDesc = typeof obj.summary === "string"
    ? (obj.summary as string) || "No summary available"
    : (summary?.description as string) || "No summary available";

  return {
    summary: {
      description: summaryDesc,
      filesChanged: stats.filesChanged,
      linesAdded: stats.linesAdded,
      linesRemoved: stats.linesRemoved,
    },
    facts: normalizeArray(obj.facts).map(normalizeFact).filter(f => f.observation.length > 0),
    inferences: normalizeArray(obj.inferences).map(normalizeInference).filter(i => i.claim.length > 0),
    missingEvidence: normalizeArray(obj.missingEvidence).map(normalizeMissingEvidence).filter(m => m.concern.length > 0),
    checklist: normalizeArray(obj.checklist).map(normalizeChecklistItem).filter(c => c.action.length > 0),
    reviewFocus: normalizeArray(obj.reviewFocus).map(normalizeFocus).filter(r => r.reason.length > 0),
  };
}

function normalizeArray(val: unknown): unknown[] {
  if (Array.isArray(val)) return val;
  return [];
}

function normalizeFact(fact: unknown): Fact {
  if (typeof fact === "string") {
    return { file: "", observation: fact };
  }
  const obj = fact as Record<string, unknown>;
  return {
    file: (obj.file as string) ?? "",
    observation: (obj.observation as string) ?? "",
  };
}

function normalizeInference(raw: unknown): Inference {
  const inf = raw as Record<string, unknown>;
  const confidence = (inf.confidence as Inference["confidence"]) ?? "medium";
  let confidenceReason = (inf.confidenceReason as string) ?? "";

  if (confidence !== "high" && !confidenceReason) {
    confidenceReason = "Confidence reduced — no specific reasoning provided by model";
  }

  return {
    severity: (inf.severity as Inference["severity"]) ?? "medium",
    confidence,
    category: (inf.category as Inference["category"]) ?? "other",
    file: (inf.file as string) ?? "unknown",
    lines: Array.isArray(inf.lines) ? inf.lines as number[] : [],
    claim: (inf.claim as string) ?? "",
    evidence: (inf.evidence as string) ?? "",
    confidenceReason,
  };
}

function normalizeMissingEvidence(raw: unknown): MissingEvidence {
  const me = raw as Record<string, unknown>;
  return {
    file: (me.file as string) ?? "unknown",
    concern: (me.concern as string) ?? "",
    whatIsMissing: (me.whatIsMissing as string) ?? "",
  };
}

function normalizeChecklistItem(raw: unknown): ChecklistItem {
  if (typeof raw === "string") {
    return { file: "", action: raw };
  }
  const item = raw as Record<string, unknown>;
  return {
    file: (item.file as string) ?? "",
    action: (item.action as string) ?? "",
  };
}

function normalizeFocus(raw: unknown): ReviewFocusItem {
  const focus = raw as Record<string, unknown>;
  return {
    priority: (focus.priority as number) ?? 999,
    file: (focus.file as string) ?? "unknown",
    lines: Array.isArray(focus.lines) ? focus.lines as number[] : [],
    reason: (focus.reason as string) ?? "",
  };
}

export function createEmptyResult(stats: { filesChanged: number; linesAdded: number; linesRemoved: number }): AnalysisResult {
  return {
    summary: {
      description: "Unable to analyze diff",
      filesChanged: stats.filesChanged,
      linesAdded: stats.linesAdded,
      linesRemoved: stats.linesRemoved,
    },
    facts: [],
    inferences: [],
    missingEvidence: [],
    checklist: [],
    reviewFocus: [],
  };
}
