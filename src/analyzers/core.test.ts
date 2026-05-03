import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, writeFileSync, rmSync } from "fs";
import { join } from "path";
import { extractJSON, parseAnalysisResponse, findPricing, toLLMError, loadCustomRules } from "./core.js";

describe("extractJSON", () => {
  it("extracts plain JSON object", () => {
    const input = '{"summary": {"description": "test"}}';
    expect(JSON.parse(extractJSON(input))).toEqual({ summary: { description: "test" } });
  });

  it("extracts JSON from ```json code block", () => {
    const input = '```json\n{"key": "value"}\n```';
    expect(JSON.parse(extractJSON(input))).toEqual({ key: "value" });
  });

  it("extracts JSON from ``` code block without json tag", () => {
    const input = '```\n{"key": "value"}\n```';
    expect(JSON.parse(extractJSON(input))).toEqual({ key: "value" });
  });

  it("extracts JSON from code block with trailing text", () => {
    const input = '```json\n{"key": "value"}\n```\n\n---\n\nSome notes here...';
    expect(JSON.parse(extractJSON(input))).toEqual({ key: "value" });
  });

  it("extracts JSON from code block with leading text", () => {
    const input = 'Here is the analysis:\n\n```json\n{"key": "value"}\n```';
    expect(JSON.parse(extractJSON(input))).toEqual({ key: "value" });
  });

  it("extracts JSON embedded in prose using brace matching", () => {
    const input = 'Here is the result: {"key": "value"} and some more text';
    expect(JSON.parse(extractJSON(input))).toEqual({ key: "value" });
  });

  it("handles nested objects with brace matching", () => {
    const input = '{"outer": {"inner": {"deep": true}}, "list": [1, 2]}';
    const parsed = JSON.parse(extractJSON(input));
    expect(parsed.outer.inner.deep).toBe(true);
    expect(parsed.list).toEqual([1, 2]);
  });

  it("returns trimmed content when no JSON found", () => {
    const input = "  no json here  ";
    expect(extractJSON(input)).toBe("no json here");
  });

  it("handles truncated code block (no closing fence)", () => {
    const input = '```json\n{"summary": {"description": "truncated response"}, "facts": [{"file": "a.ts"';
    const extracted = extractJSON(input);
    expect(extracted).not.toContain("```");
    expect(extracted.startsWith("{")).toBe(true);
  });

  it("handles empty string", () => {
    expect(extractJSON("")).toBe("");
  });

  it("handles code block with complex JSON (real-world LLM response)", () => {
    const input = `\`\`\`json
{
  "summary": {"description": "test", "filesChanged": 3, "linesAdded": 10, "linesRemoved": 5},
  "facts": [{"file": "a.ts", "observation": "added function"}],
  "inferences": [],
  "missingEvidence": [],
  "checklist": [],
  "reviewFocus": []
}
\`\`\`

### Notes
This is additional commentary that should be ignored.`;
    const parsed = JSON.parse(extractJSON(input));
    expect(parsed.summary.description).toBe("test");
    expect(parsed.facts).toHaveLength(1);
  });

  it("handles JSON containing nested triple-backtick strings", () => {
    const inner = JSON.stringify({
      summary: { description: "test" },
      inferences: [{
        severity: "medium", confidence: "medium", category: "test",
        file: "a.ts", lines: [1, 5],
        claim: "Code contains ```example``` blocks",
        evidence: "Found ``` in source",
        confidenceReason: "Direct observation",
      }],
      facts: [], missingEvidence: [], checklist: [], reviewFocus: [],
    });
    // LLM wraps the JSON in a code block
    const input = `\`\`\`json\n${inner}\n\`\`\``;
    const extracted = extractJSON(input);
    const parsed = JSON.parse(extracted);
    expect(parsed.inferences[0].claim).toContain("```example```");
  });

  it("extracts JSON when evidence field contains code blocks via brace matching", () => {
    // If the code block regex fails, brace matching should still work
    const json = '{"summary": {"description": "ok"}, "facts": [], "inferences": [{"claim": "uses ```code```"}]}';
    const input = `Some text before\n${json}\nSome text after`;
    const parsed = JSON.parse(extractJSON(input));
    expect(parsed.summary.description).toBe("ok");
  });
});

describe("parseAnalysisResponse", () => {
  const stats = { filesChanged: 3, linesAdded: 10, linesRemoved: 5 };

  it("parses a well-formed response", () => {
    const content = JSON.stringify({
      summary: { description: "Added auth middleware" },
      facts: [{ file: "auth.ts", observation: "New middleware function" }],
      inferences: [{
        severity: "high", confidence: "high", category: "auth",
        file: "auth.ts", lines: [10, 20],
        claim: "May bypass auth", evidence: "No token check", confidenceReason: "Direct evidence",
      }],
      missingEvidence: [{ file: "auth.ts", concern: "No test", whatIsMissing: "Unit test for middleware" }],
      checklist: [{ file: "auth.ts", action: "Add auth test" }],
      reviewFocus: [{ priority: 1, file: "auth.ts", lines: [10], reason: "Auth bypass risk" }],
    });

    const result = parseAnalysisResponse(content, stats);

    expect(result.summary.description).toBe("Added auth middleware");
    expect(result.summary.filesChanged).toBe(3);
    expect(result.facts).toHaveLength(1);
    expect(result.inferences).toHaveLength(1);
    expect(result.inferences[0].severity).toBe("high");
    expect(result.inferences[0].confidence).toBe("high");
    expect(result.missingEvidence).toHaveLength(1);
    expect(result.checklist).toHaveLength(1);
    expect(result.reviewFocus).toHaveLength(1);
  });

  it("handles empty arrays gracefully", () => {
    const content = JSON.stringify({
      summary: { description: "Safe change" },
      facts: [], inferences: [], missingEvidence: [], checklist: [], reviewFocus: [],
    });
    const result = parseAnalysisResponse(content, stats);
    expect(result.facts).toEqual([]);
    expect(result.inferences).toEqual([]);
  });

  it("handles missing fields with defaults", () => {
    const content = JSON.stringify({ summary: { description: "test" } });
    const result = parseAnalysisResponse(content, stats);
    expect(result.facts).toEqual([]);
    expect(result.inferences).toEqual([]);
    expect(result.missingEvidence).toEqual([]);
    expect(result.checklist).toEqual([]);
    expect(result.reviewFocus).toEqual([]);
  });

  it("filters out facts with empty observations", () => {
    const content = JSON.stringify({
      summary: { description: "test" },
      facts: [
        { file: "a.ts", observation: "real observation" },
        { file: "b.ts", observation: "" },
        { file: "", observation: "" },
      ],
    });
    const result = parseAnalysisResponse(content, stats);
    expect(result.facts).toHaveLength(1);
    expect(result.facts[0].observation).toBe("real observation");
  });

  it("filters out inferences with empty claims", () => {
    const content = JSON.stringify({
      summary: { description: "test" },
      inferences: [
        { severity: "high", confidence: "high", category: "auth", file: "a.ts", lines: [], claim: "real claim", evidence: "e", confidenceReason: "r" },
        { severity: "low", confidence: "low", category: "other", file: "b.ts", lines: [], claim: "", evidence: "", confidenceReason: "" },
      ],
    });
    const result = parseAnalysisResponse(content, stats);
    expect(result.inferences).toHaveLength(1);
  });

  it("handles facts as plain strings", () => {
    const content = JSON.stringify({
      summary: { description: "test" },
      facts: ["3 files renamed", "New export added"],
    });
    const result = parseAnalysisResponse(content, stats);
    expect(result.facts).toHaveLength(2);
    expect(result.facts[0].observation).toBe("3 files renamed");
    expect(result.facts[0].file).toBe("");
  });

  it("handles checklist items as plain strings", () => {
    const content = JSON.stringify({
      summary: { description: "test" },
      checklist: ["Verify auth", "Check tests"],
    });
    const result = parseAnalysisResponse(content, stats);
    expect(result.checklist).toHaveLength(2);
    expect(result.checklist[0].action).toBe("Verify auth");
  });

  it("handles summary as plain string", () => {
    const content = JSON.stringify({ summary: "Just a string summary" });
    const result = parseAnalysisResponse(content, stats);
    expect(result.summary.description).toBe("Just a string summary");
  });

  it("defaults severity and confidence on inferences", () => {
    const content = JSON.stringify({
      summary: { description: "test" },
      inferences: [{ file: "a.ts", claim: "risky" }],
    });
    const result = parseAnalysisResponse(content, stats);
    expect(result.inferences[0].severity).toBe("medium");
    expect(result.inferences[0].confidence).toBe("medium");
    expect(result.inferences[0].category).toBe("other");
  });

  it("fills confidenceReason when confidence is not high and reason is missing", () => {
    const content = JSON.stringify({
      summary: { description: "test" },
      inferences: [
        { file: "a.ts", claim: "risky", confidence: "low", confidenceReason: "" },
        { file: "b.ts", claim: "maybe risky", confidence: "medium" },
        { file: "c.ts", claim: "definitely risky", confidence: "high" },
      ],
    });
    const result = parseAnalysisResponse(content, stats);
    expect(result.inferences[0].confidenceReason).toContain("no specific reasoning");
    expect(result.inferences[1].confidenceReason).toContain("no specific reasoning");
    expect(result.inferences[2].confidenceReason).toBe("");
  });

  it("preserves confidenceReason when provided by model", () => {
    const content = JSON.stringify({
      summary: { description: "test" },
      inferences: [{ file: "a.ts", claim: "risky", confidence: "low", confidenceReason: "Only partial evidence" }],
    });
    const result = parseAnalysisResponse(content, stats);
    expect(result.inferences[0].confidenceReason).toBe("Only partial evidence");
  });

  it("returns empty result on invalid JSON", () => {
    const result = parseAnalysisResponse("not json at all", stats);
    expect(result.summary.description).toBe("Unable to analyze diff");
    expect(result.facts).toEqual([]);
  });

  it("handles null values in fields without crashing", () => {
    const content = JSON.stringify({
      summary: { description: null },
      facts: [{ file: null, observation: null }],
      inferences: [{ severity: null, confidence: null, category: null, file: null, claim: null }],
    });
    const result = parseAnalysisResponse(content, stats);
    expect(result.summary.description).toBe("No summary available");
    expect(result.facts).toHaveLength(0); // filtered out: observation is empty
    expect(result.inferences).toHaveLength(0); // filtered out: claim is empty
  });

  it("extracts JSON from code block wrapper", () => {
    const content = '```json\n{"summary": {"description": "wrapped"}}\n```\n\nExtra text';
    const result = parseAnalysisResponse(content, stats);
    expect(result.summary.description).toBe("wrapped");
  });
});

describe("findPricing", () => {
  it("matches exact model names", () => {
    expect(findPricing("gpt-4o-mini")).toMatchObject({ input: 0.15, output: 0.60 });
    expect(findPricing("gpt-4o")).toMatchObject({ input: 2.50, output: 10.00 });
  });

  it("matches model names with date suffixes", () => {
    const pricing = findPricing("claude-haiku-4-5-20251001");
    expect(pricing).toBeDefined();
    expect(pricing!.input).toBe(0.80);
  });

  it("matches gpt-4o-mini before gpt-4o (longest prefix wins)", () => {
    const pricing = findPricing("gpt-4o-mini-2025-01-01");
    expect(pricing!.input).toBe(0.15);
  });

  it("returns undefined for unknown models", () => {
    expect(findPricing("llama-3-70b")).toBeUndefined();
    expect(findPricing("unknown-model")).toBeUndefined();
  });

  it("matches claude-sonnet variants", () => {
    expect(findPricing("claude-sonnet-4-6")).toBeDefined();
    expect(findPricing("claude-sonnet-4-5-20250514")).toBeDefined();
  });

  it("does not confuse gpt-4o-mini-turbo with gpt-4o", () => {
    const pricing = findPricing("gpt-4o-mini-turbo");
    expect(pricing).toBeDefined();
    expect(pricing!.input).toBe(0.15); // should match gpt-4o-mini, not gpt-4o
  });

  it("matches gpt-4o with arbitrary suffix", () => {
    const pricing = findPricing("gpt-4o-2025-03-01");
    expect(pricing).toBeDefined();
    expect(pricing!.input).toBe(2.50);
  });
});

describe("toLLMError", () => {
  it("maps 401 status to auth error", () => {
    const err = Object.assign(new Error("Unauthorized"), { status: 401 });
    const result = toLLMError(err, "anthropic");
    expect(result.message).toContain("Authentication failed");
    expect(result.message).toContain("anthropic");
  });

  it("maps authentication keyword to auth error", () => {
    const err = new Error("invalid authentication credentials");
    const result = toLLMError(err, "anthropic");
    expect(result.message).toContain("Authentication failed");
  });

  it("maps Incorrect API key to auth error", () => {
    const err = new Error("Incorrect API key provided: sk-...abc");
    const result = toLLMError(err, "openai");
    expect(result.message).toContain("Authentication failed");
    expect(result.message).toContain("openai");
  });

  it("maps invalid api_key to auth error", () => {
    const err = new Error("invalid x-api_key");
    const result = toLLMError(err, "anthropic");
    expect(result.message).toContain("Authentication failed");
  });

  it("maps 429 status to rate limit error", () => {
    const err = Object.assign(new Error("Too many requests"), { status: 429 });
    const result = toLLMError(err, "openai");
    expect(result.message).toContain("Rate limit exceeded");
  });

  it("maps rate_limit keyword to rate limit error", () => {
    const err = new Error("rate_limit_exceeded");
    const result = toLLMError(err, "openai");
    expect(result.message).toContain("Rate limit exceeded");
  });

  it("maps 402 status to billing error", () => {
    const err = Object.assign(new Error("Payment required"), { status: 402 });
    const result = toLLMError(err, "anthropic");
    expect(result.message).toContain("Insufficient credits");
  });

  it("maps credit balance keyword to billing error", () => {
    const err = new Error("Your credit balance is too low");
    const result = toLLMError(err, "anthropic");
    expect(result.message).toContain("Insufficient credits");
  });

  it("maps insufficient_quota to billing error", () => {
    const err = new Error("insufficient_quota");
    const result = toLLMError(err, "openai");
    expect(result.message).toContain("Insufficient credits");
  });

  it("maps 404 status to model-not-found error", () => {
    const err = Object.assign(new Error("Not found"), { status: 404 });
    const result = toLLMError(err, "anthropic");
    expect(result.message).toContain("Model not found");
  });

  it("maps not_found_error keyword to model-not-found", () => {
    const err = new Error("not_found_error: model claude-old does not exist");
    const result = toLLMError(err, "anthropic");
    expect(result.message).toContain("Model not found");
  });

  it("maps ENOTFOUND to network error", () => {
    const err = new Error("getaddrinfo ENOTFOUND api.anthropic.com");
    const result = toLLMError(err, "anthropic");
    expect(result.message).toContain("Network error");
  });

  it("maps ECONNREFUSED to network error", () => {
    const err = new Error("connect ECONNREFUSED 127.0.0.1:443");
    const result = toLLMError(err, "openai");
    expect(result.message).toContain("Network error");
  });

  it("maps ETIMEDOUT to timeout error", () => {
    const err = new Error("connect ETIMEDOUT");
    const result = toLLMError(err, "openai");
    expect(result.message).toContain("timed out");
  });

  it("maps timeout keyword to timeout error", () => {
    const err = new Error("Request timeout after 30000ms");
    const result = toLLMError(err, "anthropic");
    expect(result.message).toContain("timed out");
  });

  it("falls back to generic error for unknown messages", () => {
    const err = new Error("Something unexpected happened");
    const result = toLLMError(err, "openai");
    expect(result.message).toContain("LLM error (openai)");
    expect(result.message).toContain("Something unexpected happened");
  });

  it("handles non-Error objects", () => {
    const result = toLLMError("raw string error", "anthropic");
    expect(result.message).toContain("LLM error (anthropic)");
  });
});

describe("loadCustomRules", () => {
  const tmpDir = join(process.cwd(), ".vdiff-test-rules");

  beforeEach(() => {
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns empty result when directory does not exist", () => {
    const result = loadCustomRules("/nonexistent-path-xyz");
    expect(result.rulesText).toBeUndefined();
    expect(result.skipCategories.size).toBe(0);
    expect(result.skipSections.size).toBe(0);
    expect(result.warnings).toEqual([]);
  });

  it("returns empty result when directory is empty", () => {
    const result = loadCustomRules(tmpDir);
    expect(result.rulesText).toBeUndefined();
    expect(result.skipCategories.size).toBe(0);
  });

  it("loads .md rule files as text", () => {
    writeFileSync(join(tmpDir, "security.md"), "Always validate user input");
    const result = loadCustomRules(tmpDir);
    expect(result.rulesText).toContain("Always validate user input");
  });

  it("loads .txt rule files as text", () => {
    writeFileSync(join(tmpDir, "perf.txt"), "Watch for N+1 queries");
    const result = loadCustomRules(tmpDir);
    expect(result.rulesText).toContain("Watch for N+1 queries");
  });

  it("ignores non-md/txt files", () => {
    writeFileSync(join(tmpDir, "notes.json"), '{"key": "value"}');
    const result = loadCustomRules(tmpDir);
    expect(result.rulesText).toBeUndefined();
  });

  it("parses valid skip categories", () => {
    writeFileSync(join(tmpDir, "skips.md"), "skip: auth\nskip: billing\nskip: performance");
    const result = loadCustomRules(tmpDir);
    expect(result.skipCategories.has("auth")).toBe(true);
    expect(result.skipCategories.has("billing")).toBe(true);
    expect(result.skipCategories.has("performance")).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it("parses valid skip sections", () => {
    writeFileSync(join(tmpDir, "skips.md"), "skip: facts\nskip: checklist\nskip: review_focus");
    const result = loadCustomRules(tmpDir);
    expect(result.skipSections.has("facts")).toBe(true);
    expect(result.skipSections.has("checklist")).toBe(true);
    expect(result.skipSections.has("review_focus")).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it("warns on unknown skip values (typos)", () => {
    writeFileSync(join(tmpDir, "bad.md"), "skip: autth\nskip: securty");
    const result = loadCustomRules(tmpDir);
    expect(result.skipCategories.size).toBe(0);
    expect(result.skipSections.size).toBe(0);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toContain("autth");
    expect(result.warnings[1]).toContain("securty");
    expect(result.warnings[0]).toContain("Valid:");
  });

  it("handles mixed skip directives and regular rules", () => {
    const content = `skip: auth
Always check for SQL injection
skip: facts
Never ignore error returns`;
    writeFileSync(join(tmpDir, "mixed.md"), content);
    const result = loadCustomRules(tmpDir);
    expect(result.skipCategories.has("auth")).toBe(true);
    expect(result.skipSections.has("facts")).toBe(true);
    expect(result.rulesText).toContain("Always check for SQL injection");
    expect(result.rulesText).toContain("Never ignore error returns");
    expect(result.rulesText).not.toContain("skip:");
  });

  it("is case-insensitive for skip directives", () => {
    writeFileSync(join(tmpDir, "case.md"), "Skip: Auth\nSKIP: BILLING\nskip: Data");
    const result = loadCustomRules(tmpDir);
    expect(result.skipCategories.has("auth")).toBe(true);
    expect(result.skipCategories.has("billing")).toBe(true);
    expect(result.skipCategories.has("data")).toBe(true);
  });

  it("loads multiple files sorted alphabetically", () => {
    writeFileSync(join(tmpDir, "b-rules.md"), "Rule B");
    writeFileSync(join(tmpDir, "a-rules.md"), "Rule A");
    const result = loadCustomRules(tmpDir);
    const idx_a = result.rulesText!.indexOf("Rule A");
    const idx_b = result.rulesText!.indexOf("Rule B");
    expect(idx_a).toBeLessThan(idx_b);
  });

  it("skips empty files", () => {
    writeFileSync(join(tmpDir, "empty.md"), "");
    writeFileSync(join(tmpDir, "real.md"), "Actual rule");
    const result = loadCustomRules(tmpDir);
    expect(result.rulesText).toBe("Actual rule");
  });

  it("handles all valid risk categories", () => {
    const categories = [
      "auth", "billing", "data", "test", "security", "performance",
      "logic", "config", "routing", "data_contract", "observability",
      "ui_state", "test_integrity", "other",
    ];
    const content = categories.map(c => `skip: ${c}`).join("\n");
    writeFileSync(join(tmpDir, "all.md"), content);
    const result = loadCustomRules(tmpDir);
    expect(result.skipCategories.size).toBe(categories.length);
    expect(result.warnings).toEqual([]);
  });

  it("handles all valid skip sections", () => {
    const sections = ["facts", "inferences", "missing_evidence", "checklist", "review_focus"];
    const content = sections.map(s => `skip: ${s}`).join("\n");
    writeFileSync(join(tmpDir, "all-sections.md"), content);
    const result = loadCustomRules(tmpDir);
    expect(result.skipSections.size).toBe(sections.length);
    expect(result.warnings).toEqual([]);
  });
});

describe("parseAnalysisResponse — additional edge cases", () => {
  const stats = { filesChanged: 1, linesAdded: 5, linesRemoved: 2 };

  it("normalizes missingEvidence with defaults for missing fields", () => {
    const content = JSON.stringify({
      summary: { description: "test" },
      missingEvidence: [
        { file: "a.ts", concern: "No auth", whatIsMissing: "Auth test" },
        { concern: "Also valid" },
      ],
    });
    const result = parseAnalysisResponse(content, stats);
    expect(result.missingEvidence).toHaveLength(2);
    expect(result.missingEvidence[1].file).toBe("unknown");
    expect(result.missingEvidence[1].whatIsMissing).toBe("");
  });

  it("filters reviewFocus items with empty reason", () => {
    const content = JSON.stringify({
      summary: { description: "test" },
      reviewFocus: [
        { priority: 1, file: "a.ts", lines: [10, 20], reason: "High risk" },
        { priority: 2, file: "b.ts" },
      ],
    });
    const result = parseAnalysisResponse(content, stats);
    expect(result.reviewFocus).toHaveLength(1);
    expect(result.reviewFocus[0].reason).toBe("High risk");
  });

  it("normalizes reviewFocus items with all fields", () => {
    const content = JSON.stringify({
      summary: { description: "test" },
      reviewFocus: [
        { priority: 1, file: "a.ts", reason: "Check this" },
      ],
    });
    const result = parseAnalysisResponse(content, stats);
    expect(result.reviewFocus).toHaveLength(1);
    expect(result.reviewFocus[0].lines).toEqual([]);
  });

  it("handles deeply malformed JSON gracefully", () => {
    const content = '{ "summary": "test", "inferences": "not-an-array" }';
    const result = parseAnalysisResponse(content, stats);
    expect(result.inferences).toEqual([]);
  });

  it("handles response with only summary field", () => {
    const content = '{"summary": {"description": "Minor whitespace cleanup"}}';
    const result = parseAnalysisResponse(content, stats);
    expect(result.summary.description).toBe("Minor whitespace cleanup");
    expect(result.facts).toEqual([]);
    expect(result.inferences).toEqual([]);
    expect(result.missingEvidence).toEqual([]);
  });

  it("filters checklist items with empty actions", () => {
    const content = JSON.stringify({
      summary: { description: "test" },
      checklist: [
        { file: "a.ts", action: "Verify auth" },
        { file: "b.ts", action: "" },
      ],
    });
    const result = parseAnalysisResponse(content, stats);
    expect(result.checklist).toHaveLength(1);
    expect(result.checklist[0].action).toBe("Verify auth");
  });

  it("filters missingEvidence with empty concern", () => {
    const content = JSON.stringify({
      summary: { description: "test" },
      missingEvidence: [
        { file: "a.ts", concern: "Real concern", whatIsMissing: "Test" },
        { file: "b.ts", concern: "", whatIsMissing: "Something" },
      ],
    });
    const result = parseAnalysisResponse(content, stats);
    expect(result.missingEvidence).toHaveLength(1);
  });

  it("handles number values where strings expected", () => {
    const content = JSON.stringify({
      summary: { description: 42, filesChanged: "not-a-number" },
      facts: [{ file: 123, observation: true }],
    });
    const result = parseAnalysisResponse(content, stats);
    expect(result.summary.filesChanged).toBe(1);
  });
});
