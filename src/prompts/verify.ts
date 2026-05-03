import { readFileSync } from "fs";
import type { Inference } from "../output/types/findings.js";
import type { Severity } from "../output/types/common.js";

// ── System prompt ────────────────────────────────────────────────────────────

export function getVerifySystemPrompt(): string {
  return `You verify code review findings against actual source code.
For each finding you are given, determine whether the claim is factually accurate
by cross-referencing with the provided source code snippet.

Rules:
- Only mark verified=false when the source code contradicts the claim.
- If the source supports the concern (even partially), mark verified=true.
- If source is unavailable, you CANNOT verify. Always set verified=false and explain that source was not accessible.
- Always set sourceAvailable to reflect whether you had actual source code to check.
- suggestedSeverity is optional. Only include it if you believe the severity should change.

Respond as valid JSON only.`;
}

// ── User prompt builder ──────────────────────────────────────────────────────

export interface VerifyPromptContext {
  findings: Inference[];
  diff?: string;
}

export interface VerifyPromptResult {
  prompt: string;
  sourceAvailability: boolean[];
}

export function getVerifyPrompt(ctx: VerifyPromptContext): VerifyPromptResult {
  const sourceAvailability: boolean[] = [];

  const blocks = ctx.findings.map((f, i) => {
    const lineRange = f.lines.length > 0 ? `:${f.lines.join("-")}` : "";
    const { text: source, sourceAvailable } = loadSourceSnippet(f.file, f.lines);
    sourceAvailability.push(sourceAvailable);

    const sourceTag = sourceAvailable ? "" : "\n⚠ Source code was NOT available for this finding.";

    return `### Finding ${i + 1}
File: ${f.file}${lineRange}
Severity: ${f.severity}
Claim: "${f.claim}"
Evidence: "${f.evidence}"
${source}${sourceTag}`;
  });

  const prompt = `## Findings to verify

${blocks.join("\n\n")}

Respond with this exact JSON structure:
{
  "verifications": [
    {
      "index": 0,
      "verified": true,
      "reason": "string — why verified or not",
      "sourceAvailable": true
    }
  ]
}

Rules:
- One entry per finding, using the 0-based index matching the order above.
- "reason" should be 1-2 sentences explaining your determination.
- "sourceAvailable" must be true if you had actual source code to check, false if you only had the evidence text.
- Optionally include "suggestedSeverity": "high|medium|low" if you believe the severity is wrong.
- Return ONLY the JSON object.`;

  return { prompt, sourceAvailability };
}

// ── Response parser ──────────────────────────────────────────────────────────

export interface VerificationResult {
  index: number;
  verified: boolean;
  reason: string;
  suggestedSeverity?: Severity;
  sourceAvailable: boolean;
}

export interface VerifyPassResult {
  verifications: VerificationResult[];
}

export function parseVerifyResponse(content: string, sourceAvailability?: boolean[]): VerifyPassResult {
  const json = extractJSON(content);
  try {
    const parsed = JSON.parse(json);
    const raw = Array.isArray(parsed.verifications) ? parsed.verifications : [];

    const verifications: VerificationResult[] = raw
      .map((v: Record<string, unknown>) => {
        const verified = v.verified;
        if (typeof verified !== "boolean") return null;

        const index = typeof v.index === "number" ? v.index : -1;
        const llmSays = typeof v.sourceAvailable === "boolean" ? v.sourceAvailable : undefined;
        const groundTruth = sourceAvailability && index >= 0 ? sourceAvailability[index] : undefined;

        const result: VerificationResult = {
          index,
          verified,
          reason: typeof v.reason === "string" ? v.reason : "",
          sourceAvailable: groundTruth ?? llmSays ?? true,
        };

        const suggested = v.suggestedSeverity as string | undefined;
        if (suggested && ["high", "medium", "low"].includes(suggested)) {
          result.suggestedSeverity = suggested as Severity;
        }

        return result;
      })
      .filter((v: VerificationResult | null): v is VerificationResult => v !== null && v.index >= 0);

    return { verifications };
  } catch {
    return { verifications: [] };
  }
}

// ── Apply verification results to findings ───────────────────────────────────

export function applyVerifications(
  inferences: Inference[],
  verifications: VerificationResult[],
  targetSeverities: Severity[],
): Inference[] {
  const verifyMap = new Map<number, VerificationResult>();
  for (const v of verifications) {
    verifyMap.set(v.index, v);
  }

  return inferences.map((inf, i) => {
    if (!targetSeverities.includes(inf.severity)) return inf;

    const v = verifyMap.get(i);
    if (!v) return inf;

    const updated = { ...inf, verified: v.verified, sourceAvailable: v.sourceAvailable };

    if (!v.verified && inf.severity === "high") {
      updated.severity = v.suggestedSeverity ?? "medium";
      updated.confidenceReason = `[unverified] ${v.reason}${inf.confidenceReason ? ` — ${inf.confidenceReason}` : ""}`;
    }

    if (v.verified && v.suggestedSeverity && v.suggestedSeverity !== inf.severity) {
      updated.severity = v.suggestedSeverity;
    }

    return updated;
  });
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const SNIPPET_PADDING = 10;

interface SnippetResult {
  text: string;
  sourceAvailable: boolean;
}

function loadSourceSnippet(filePath: string, lines: number[]): SnippetResult {
  try {
    const content = readFileSync(filePath, "utf-8");
    const allLines = content.split("\n");

    if (lines.length === 0) {
      const preview = allLines.slice(0, 40);
      return {
        text: `\nSource (first 40 lines):\n\`\`\`\n${preview.join("\n")}\n\`\`\``,
        sourceAvailable: true,
      };
    }

    const start = Math.max(0, Math.min(...lines) - 1 - SNIPPET_PADDING);
    const end = Math.min(allLines.length, Math.max(...lines) + SNIPPET_PADDING);
    const snippet = allLines.slice(start, end);

    return {
      text: `\nSource (lines ${start + 1}-${end}):\n\`\`\`\n${snippet.join("\n")}\n\`\`\``,
      sourceAvailable: true,
    };
  } catch {
    return {
      text: "\nSource: (file not accessible)",
      sourceAvailable: false,
    };
  }
}

function extractJSON(content: string): string {
  const codeBlockMatch = content.match(/(?:^|\n)\s*```(?:json)?\s*\n([\s\S]*?)\n\s*```\s*(?:\n|$)/);
  if (codeBlockMatch) return codeBlockMatch[1].trim();

  const firstBrace = content.indexOf("{");
  if (firstBrace === -1) return content.trim();

  let depth = 0;
  let lastBrace = -1;
  for (let i = firstBrace; i < content.length; i++) {
    if (content[i] === "{") depth++;
    else if (content[i] === "}") {
      depth--;
      if (depth === 0) { lastBrace = i; break; }
    }
  }

  if (lastBrace === -1) return content.slice(firstBrace).trim();
  return content.slice(firstBrace, lastBrace + 1);
}
