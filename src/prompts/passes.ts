import type { Fact } from "../output/types/facts.js";
import type { Inference, MissingEvidence } from "../output/types/findings.js";
import type { SpecAlignment } from "../output/types/review.js";

// ── Pass 1: Facts ────────────────────────────────────────────────────────────

export function getFactsSystemPrompt(): string {
  return `Extract factual observations from git diffs. Report only what is directly observable. No interpretation, no risk assessment, no opinions.
Respond as valid JSON only.`;
}

export interface FactsPromptContext {
  diff: string;
  filesChanged: number;
  linesAdded: number;
  linesRemoved: number;
  high?: boolean;
}

export function getFactsPrompt(ctx: FactsPromptContext): string {
  const limit = ctx.high
    ? "List all observable changes."
    : "Limit to the 8 most significant changes.";

  return `${ctx.diff}

Respond with this exact JSON structure:
{
  "summary": "string — 1-2 sentences: what changed and why it matters",
  "systemImplication": "string — 1 sentence: what this means for the system as a whole",
  "facts": [
    { "file": "src/example.ts", "observation": "string — one behavioral change", "before": "optional", "after": "optional" }
  ]
}

Rules:
- summary is REQUIRED. Describe intent and impact in plain language.
- systemImplication is REQUIRED. One sentence that helps the reviewer rebuild their mental model of the system after this change. Do NOT restate the summary — the summary says WHAT changed, the systemImplication says HOW THE SYSTEM IS DIFFERENT NOW.
  Good: "The auth boundary now includes third-party OAuth, increasing attack surface."
  Good: "Result persistence creates a cache invalidation concern that didn't exist before."
  Bad: "Added caching and progressive disclosure" (restates the summary)
  Bad: "The system now implements progressive disclosure" (same as summary, different words)
  Bad: "Changes were made to improve the codebase" (vacuous)
- Only report what is directly visible in the diff. No judgment, no risk language.
- Describe BEHAVIOR, not implementation. Say what the system does differently, never name functions or imports.
  Good: "Review output no longer includes a checklist section"
  Good: "Inferences and gaps now display as a single combined section"
  Bad: "Removed formatChecklist() function and ChecklistItem import"
  Bad: "formatInferences() and formatMissingEvidence() combined into formatFindings()"
- For changes with a clear before/after (config values, thresholds, text, permissions), include "before" and "after" fields.
  Good: { "observation": "License changed from employee-count to personal-use", "before": "free for ≤10 employees", "after": "personal use only" }
  Good: { "observation": "Rate limit increased", "before": "100 req/min", "after": "500 req/min" }
  Skip before/after for: new features, pure deletions, refactors with no semantic change.
- One observation per array entry. Do not combine multiple changes with semicolons.
- ${limit}
- Return ONLY the JSON object.`;
}

export interface FactsPassResult {
  summary: string;
  systemImplication?: string;
  facts: Fact[];
}

export function parseFactsResponse(content: string): FactsPassResult {
  const json = extractPassJSON(content);
  try {
    const parsed = JSON.parse(json);
    let summary = typeof parsed.summary === "string" && parsed.summary.trim().length > 0
      ? parsed.summary
      : "";

    const systemImplication = typeof parsed.systemImplication === "string" && parsed.systemImplication.trim().length > 0
      ? parsed.systemImplication
      : undefined;

    const facts: Fact[] = normalizePassArray(parsed.facts).map((f: unknown) => {
      if (typeof f === "string") return { file: "", observation: f };
      const obj = f as Record<string, unknown>;
      return {
        file: (obj.file as string) ?? "",
        observation: (obj.observation as string) ?? "",
        before: typeof obj.before === "string" && obj.before.trim() ? obj.before.trim() : undefined,
        after: typeof obj.after === "string" && obj.after.trim() ? obj.after.trim() : undefined,
      };
    }).filter((f: Fact) => f.observation.length > 0);

    if (!summary && facts.length > 0) {
      summary = facts.slice(0, 2).map(f => f.observation).join(". ") + ".";
    }

    return { summary: summary || "Code changes across multiple files", systemImplication, facts };
  } catch {
    return { summary: "Code changes detected", facts: [] };
  }
}

// ── Pass 1.5: Spec Alignment ─────────────────────────────────────────────────

export function getSpecAlignmentSystemPrompt(): string {
  return `Check whether code changes align with specification/requirement documents. Report alignment status for each identifiable requirement. No risk assessment — only alignment.
Respond as valid JSON only.`;
}

export interface SpecAlignmentPromptContext {
  diff: string;
  facts: Fact[];
  specContent: string;
}

export function getSpecAlignmentPrompt(ctx: SpecAlignmentPromptContext): string {
  const factsBlock = ctx.facts.length > 0
    ? ctx.facts.map(f => `- ${f.file ? `[${f.file}] ` : ""}${f.observation}`).join("\n")
    : "No significant changes observed.";

  return `## Specification / Requirements
${ctx.specContent}

## What changed (facts)
${factsBlock}

## Diff
${ctx.diff}

Respond with EXACTLY this JSON structure — use these exact key names:
{
  "alignments": [
    { "requirement": "...", "status": "...", "evidence": "...", "file": "..." }
  ]
}

Example response:
{"alignments":[{"requirement":"Users can log in with email","status":"implemented","evidence":"LoginForm component handles email input and calls auth endpoint","file":"src/auth/login.ts"},{"requirement":"Password must be hashed before storage","status":"not_addressed","evidence":"No hashing logic found in the diff","file":"src/auth/login.ts"}]}

Status values (use exactly one per entry):
- implemented: the diff clearly implements this requirement
- partial: the diff partially addresses the requirement but key aspects are missing
- not_addressed: no evidence of this requirement being addressed in the diff
- contradicted: the diff actively contradicts or breaks this requirement

Rules:
- The root key MUST be "alignments". Each entry MUST have "requirement", "status", "evidence", and optionally "file".
- Extract requirements from the spec documents. Each distinct requirement gets one entry.
- Only check requirements that are relevant to the files/areas changed in the diff.
- For "not_addressed": the evidence field should explain what is missing.
- For "contradicted": cite the specific code that conflicts.
- If the spec is vague or has no clear requirements, return {"alignments": []}.
- Limit to the 15 most relevant requirements.
- Return ONLY the JSON object.`;
}

export interface SpecAlignmentPassResult {
  alignments: SpecAlignment[];
}

export function parseSpecAlignmentResponse(content: string): SpecAlignmentPassResult {
  const json = extractPassJSON(content);
  try {
    const parsed = JSON.parse(json);
    const rawArray = normalizePassArray(
      parsed.alignments ?? findFirstArray(parsed)
    );
    const validStatuses = ["implemented", "partial", "not_addressed", "contradicted"];
    const alignments: SpecAlignment[] = rawArray.map((raw: unknown) => {
      const a = raw as Record<string, unknown>;
      const status = (a.status as string) ?? "not_addressed";
      return {
        requirement: firstString(a, "requirement", "requirement_text", "name", "description") ?? "",
        status: (validStatuses.includes(status) ? status : "not_addressed") as SpecAlignment["status"],
        evidence: firstString(a, "evidence", "details", "reasoning", "explanation") ?? "",
        file: (a.file as string) || undefined,
      };
    }).filter((a: SpecAlignment) => a.requirement.length > 0).slice(0, 15);

    return { alignments };
  } catch {
    return { alignments: [] };
  }
}

// ── Pass 2: Risks ────────────────────────────────────────────────────────────

export function getRisksSystemPrompt(high?: boolean, severityCalibration?: string): string {
  const base = `Analyze code changes for risks. You are given factual observations and the raw diff. Assess what could go wrong.

IMPORTANT: First, reason through the diff step by step inside <thinking> tags. Consider:
- What changed and why might it matter?
- What could go wrong? What edge cases exist?
- What are you uncertain about?
- Is there enough evidence to support each concern?

Then, output your structured analysis inside <output> tags as valid JSON.

Do not hallucinate. Only flag issues with evidence. If the changes are safe, return empty arrays.
Tone: use "may", "verify whether", "no evidence that" for uncertain claims.`;

  let prompt: string;
  if (high) {
    prompt = base + `
Include all severity levels (high, medium, low). Include findings with medium and low confidence. Explain why confidence is limited.`;
  } else {
    prompt = base + `
Be terse in the JSON output. 1-2 sentences per field.
Only report HIGH severity (security, data loss, auth bypass, financial risk). Omit medium/low severity and speculative claims.
For missingEvidence: only report when risky behavior genuinely lacks proof. Omit style nits and test coverage nagging.
If the diff is safe, return empty arrays — do not manufacture concerns.`;
  }

  if (severityCalibration) {
    prompt += `\n\nReview policy (follow strictly):\n${severityCalibration}`;
  }

  return prompt;
}

export interface RisksPromptContext {
  diff: string;
  facts: Fact[];
  extraContext?: string;
  hasFileContext?: boolean;
  hasDocs?: boolean;
  hasGraphContext?: boolean;
  customRules?: string;
  hasPriorFindings?: boolean;
}

export function getRisksPrompt(ctx: RisksPromptContext): string {
  const factsBlock = ctx.facts.length > 0
    ? ctx.facts.map(f => `- ${f.file ? `[${f.file}] ` : ""}${f.observation}`).join("\n")
    : "No significant changes observed.";

  let contextRules = "";

  if (ctx.hasFileContext) {
    contextRules += `
- Full source files provided. Verify findings against them before reporting.
- Do NOT flag "file might not exist" or "cannot verify" when source is visible.
- Only report issues confirmed from source + diff combined.`;
  }

  if (ctx.hasDocs) {
    contextRules += `
- Spec/PRD documents provided. Check alignment with requirements.
- Flag unimplemented or contradicted requirements.`;
  }

  if (ctx.customRules) {
    contextRules += `\n\nProject-specific rules:\n${ctx.customRules}`;
  }

  if (ctx.hasGraphContext) {
    contextRules += `
- A Knowledge Graph section is provided showing blast radius, community boundaries, and risk signals.
- Use it to assess cross-module impact: flag risks where high-degree nodes or god nodes are modified.
- If changes span multiple communities, consider boundary-crossing risks (API contracts, shared state).
- Weight graph signals alongside diff evidence — a change to a node with 10+ dependents is riskier than an isolated leaf file.`;
  }

  if (ctx.hasPriorFindings) {
    contextRules += `
- Prior review findings are provided in the context. You MUST address each one:
  - If addressed by current code or diff: do NOT re-flag it.
  - If still present and unmitigated: re-flag with updated evidence.
  - Do NOT re-flag an issue that has clear mitigation visible in the source or diff.`;
  }

  return `## Factual observations
${factsBlock}

## Diff
${ctx.diff}${ctx.extraContext ?? ""}

JSON schema:
{
  "inferences": [{ "severity": "high|medium|low", "confidence": "high|medium|low", "category": "auth|billing|data|test|security|performance|logic|config|routing|data_contract|observability|ui_state|test_integrity|other", "file": "string", "lines": [start, end], "claim": "what the model believes is risky", "evidence": "specific code or change that supports the claim", "confidenceReason": "why confidence is high/medium/low" }],
  "missingEvidence": [{ "file": "string", "concern": "what risky behavior lacks proof", "whatIsMissing": "what evidence or test would resolve this — be specific" }]
}

Severity rubric:
- HIGH: security, data loss, financial risk, or auth bypass with direct evidence
- MEDIUM: behavioral or maintainability risk needing human review
- LOW: performance, observability, or robustness concerns

Claim phrasing (follow this tone):
- Good: "This change may bypass rate limiting if the middleware is not applied upstream"
- Good: "No evidence that the new route validates user ownership before deletion"
- Bad: "This will cause a security breach" (too assertive without full context)
- Bad: "You should add tests" (style nit, not a risk-backed concern)

Rules:
- Each inference must include evidence and confidence reasoning.
- missingEvidence = uncertainty about risky behavior, not style suggestions.${contextRules}

Response format:
<thinking>
[your reasoning here]
</thinking>

<output>
{json}
</output>`;
}

export interface RisksPassResult {
  inferences: Inference[];
  missingEvidence: MissingEvidence[];
}

export function parseRisksResponse(content: string): RisksPassResult {
  const json = extractRisksJSON(content);
  try {
    const parsed = JSON.parse(json);

    const inferences: Inference[] = normalizePassArray(parsed.inferences).map((raw: unknown) => {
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
    }).filter((i: Inference) => i.claim.length > 0);

    const missingEvidence: MissingEvidence[] = normalizePassArray(parsed.missingEvidence).map((raw: unknown) => {
      const me = raw as Record<string, unknown>;
      return {
        file: (me.file as string) ?? "unknown",
        concern: (me.concern as string) ?? "",
        whatIsMissing: (me.whatIsMissing as string) ?? "",
      };
    }).filter((m: MissingEvidence) => m.concern.length > 0);

    return { inferences, missingEvidence };
  } catch {
    return { inferences: [], missingEvidence: [] };
  }
}

// ── Pass 3: Synthesis ────────────────────────────────────────────────────────

export function getSynthesisSystemPrompt(): string {
  return `Generate review focus areas from analysis findings. Respond as valid JSON only.`;
}

export function getSynthesisPrompt(
  facts: Fact[],
  inferences: Inference[],
  missingEvidence: MissingEvidence[],
  high?: boolean,
): string {
  const factsBlock = facts.map(f =>
    `- ${f.file ? `[${f.file}] ` : ""}${f.observation}`
  ).join("\n");

  const inferencesBlock = inferences.map(i => {
    const lineRange = i.lines.length > 0 ? `:${i.lines.join("-")}` : "";
    return `- [${i.severity}/${i.confidence}] [${i.file}${lineRange}] ${i.claim}`;
  }).join("\n");

  const missingBlock = missingEvidence.map(m =>
    `- [${m.file}] ${m.concern}`
  ).join("\n");

  const limit = high
    ? "Include all relevant focus areas."
    : "Limit reviewFocus to top 3.";

  return `## Facts
${factsBlock || "None"}

## Risk Inferences
${inferencesBlock || "None"}

## Missing Evidence
${missingBlock || "None"}

JSON schema:
{
  "reviewFocus": [{ "priority": 1, "file": "string", "lines": [start, end], "reason": "concise one-line risk summary, max 15 words" }]
}

Rules:
- reviewFocus: files/lines to inspect first, sorted by risk (priority 1 = highest).
- lines: use the line numbers from the inferences above. If no line number is available, omit the lines array.
- reason: name the specific risk concisely. Example: "registry I/O has no file locking; fingerprint may collide"
- If no inferences or missing evidence, return empty arrays.
- ${limit}
- Return ONLY the JSON object.`;
}

export interface SynthesisPassResult {
  checklist: Array<{ file: string; action: string }>;
  reviewFocus: Array<{ priority: number; file: string; lines: number[]; reason: string }>;
}

export function parseSynthesisResponse(content: string): SynthesisPassResult {
  const json = extractPassJSON(content);
  try {
    const parsed = JSON.parse(json);

    const checklist = normalizePassArray(parsed.checklist).map((raw: unknown) => {
      if (typeof raw === "string") return { file: "", action: raw };
      const item = raw as Record<string, unknown>;
      return {
        file: (item.file as string) ?? "",
        action: (item.action as string) ?? "",
      };
    }).filter((c: { action: string }) => c.action.length > 0);

    const reviewFocus = normalizePassArray(parsed.reviewFocus).map((raw: unknown) => {
      const focus = raw as Record<string, unknown>;
      return {
        priority: (focus.priority as number) ?? 999,
        file: (focus.file as string) ?? "unknown",
        lines: Array.isArray(focus.lines) ? focus.lines as number[] : [],
        reason: (focus.reason as string) ?? "",
      };
    }).filter((r: { reason: string }) => r.reason.length > 0);

    return { checklist, reviewFocus };
  } catch {
    return { checklist: [], reviewFocus: [] };
  }
}

// ── Shared helpers ───────────────────────────────────────────────────────────

function extractRisksJSON(content: string): string {
  // First try to extract from <output> tags (chain-of-thought format)
  const outputMatch = content.match(/<output>\s*([\s\S]*?)\s*<\/output>/);
  if (outputMatch) {
    return extractPassJSON(outputMatch[1]);
  }
  // Fall back to standard extraction if model didn't use tags
  return extractPassJSON(content);
}

function extractPassJSON(content: string): string {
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

function normalizePassArray(val: unknown): unknown[] {
  return Array.isArray(val) ? val : [];
}

function findFirstArray(obj: Record<string, unknown>): unknown[] | undefined {
  for (const key of Object.keys(obj)) {
    if (Array.isArray(obj[key])) return obj[key] as unknown[];
  }
  return undefined;
}

function firstString(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.length > 0) return val;
  }
  return undefined;
}
