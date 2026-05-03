import { describe, it, expect } from "vitest";
import {
  getFactsSystemPrompt, getFactsPrompt, parseFactsResponse,
  getSpecAlignmentSystemPrompt, getSpecAlignmentPrompt, parseSpecAlignmentResponse,
  getRisksSystemPrompt, getRisksPrompt, parseRisksResponse,
  getSynthesisSystemPrompt, getSynthesisPrompt, parseSynthesisResponse,
} from "./passes.js";

// ── Facts pass ───────────────────────────────────────────────────────────────

describe("getFactsSystemPrompt", () => {
  it("instructs objective extraction only", () => {
    const prompt = getFactsSystemPrompt();
    expect(prompt).toContain("factual observations");
    expect(prompt).toContain("No interpretation");
    expect(prompt).toContain("no risk assessment");
    expect(prompt).toContain("JSON");
  });

  it("does not contain risk language", () => {
    const prompt = getFactsSystemPrompt();
    expect(prompt).not.toContain("severity");
    expect(prompt).not.toContain("security");
    expect(prompt).not.toContain("prosecutor");
  });
});

describe("getFactsPrompt", () => {
  const baseCtx = { diff: "diff --git a/f.ts b/f.ts\n+line", filesChanged: 1, linesAdded: 1, linesRemoved: 0 };

  it("includes diff content", () => {
    const prompt = getFactsPrompt(baseCtx);
    expect(prompt).toContain("diff --git a/f.ts");
  });

  it("includes JSON schema for facts and systemImplication", () => {
    const prompt = getFactsPrompt(baseCtx);
    expect(prompt).toContain('"summary"');
    expect(prompt).toContain('"systemImplication"');
    expect(prompt).toContain('"facts"');
    expect(prompt).toContain('"observation"');
  });

  it("does not contain risk categories or severity", () => {
    const prompt = getFactsPrompt(baseCtx);
    expect(prompt).not.toContain("severity");
    expect(prompt).not.toContain("auth|billing");
    expect(prompt).not.toContain("inferences");
  });

  it("limits output in default mode", () => {
    const prompt = getFactsPrompt(baseCtx);
    expect(prompt).toContain("Limit to the 8 most significant");
  });

  it("does not limit output in high mode", () => {
    const prompt = getFactsPrompt({ ...baseCtx, high: true });
    expect(prompt).toContain("List all observable changes");
    expect(prompt).not.toContain("Limit to the 8");
  });
});

describe("parseFactsResponse", () => {
  it("parses well-formed response", () => {
    const content = JSON.stringify({
      summary: "Added auth middleware",
      facts: [{ file: "auth.ts", observation: "New function exported" }],
    });
    const result = parseFactsResponse(content);
    expect(result.summary).toBe("Added auth middleware");
    expect(result.facts).toHaveLength(1);
    expect(result.facts[0].file).toBe("auth.ts");
  });

  it("handles summary as missing", () => {
    const content = JSON.stringify({ facts: [] });
    const result = parseFactsResponse(content);
    expect(result.summary).toBe("Code changes across multiple files");
  });

  it("handles facts as plain strings", () => {
    const content = JSON.stringify({
      summary: "test",
      facts: ["File renamed", "New export added"],
    });
    const result = parseFactsResponse(content);
    expect(result.facts).toHaveLength(2);
    expect(result.facts[0].observation).toBe("File renamed");
    expect(result.facts[0].file).toBe("");
  });

  it("filters facts with empty observations", () => {
    const content = JSON.stringify({
      summary: "test",
      facts: [
        { file: "a.ts", observation: "real" },
        { file: "b.ts", observation: "" },
      ],
    });
    const result = parseFactsResponse(content);
    expect(result.facts).toHaveLength(1);
  });

  it("handles JSON in code block", () => {
    const content = '```json\n{"summary": "wrapped", "facts": []}\n```';
    const result = parseFactsResponse(content);
    expect(result.summary).toBe("wrapped");
  });

  it("returns fallback on invalid JSON", () => {
    const result = parseFactsResponse("not json");
    expect(result.summary).toBe("Code changes detected");
    expect(result.facts).toEqual([]);
  });

  it("handles null values", () => {
    const content = JSON.stringify({ summary: null, facts: [{ file: null, observation: null }] });
    const result = parseFactsResponse(content);
    expect(result.summary).toBe("Code changes across multiple files");
    expect(result.facts).toHaveLength(0);
  });

  it("extracts systemImplication when present", () => {
    const content = JSON.stringify({
      summary: "Added caching layer",
      systemImplication: "System now relies on Redis for session state, introducing an external runtime dependency.",
      facts: [{ file: "cache.ts", observation: "New cache module" }],
    });
    const result = parseFactsResponse(content);
    expect(result.systemImplication).toBe("System now relies on Redis for session state, introducing an external runtime dependency.");
  });

  it("returns undefined systemImplication when absent", () => {
    const content = JSON.stringify({
      summary: "Minor fix",
      facts: [],
    });
    const result = parseFactsResponse(content);
    expect(result.systemImplication).toBeUndefined();
  });

  it("returns undefined systemImplication for empty string", () => {
    const content = JSON.stringify({
      summary: "Fix",
      systemImplication: "  ",
      facts: [],
    });
    const result = parseFactsResponse(content);
    expect(result.systemImplication).toBeUndefined();
  });
});

// ── Spec Alignment pass ──────────────────────────────────────────────────────

describe("getSpecAlignmentSystemPrompt", () => {
  it("instructs alignment checking only", () => {
    const prompt = getSpecAlignmentSystemPrompt();
    expect(prompt).toContain("align");
    expect(prompt).toContain("requirement");
    expect(prompt).toContain("No risk assessment");
    expect(prompt).toContain("JSON");
  });

  it("does not contain severity or risk language", () => {
    const prompt = getSpecAlignmentSystemPrompt();
    expect(prompt).not.toContain("severity");
    expect(prompt).not.toContain("security");
  });
});

describe("getSpecAlignmentPrompt", () => {
  const baseCtx = {
    diff: "diff --git a/f.ts b/f.ts\n+line",
    facts: [{ file: "f.ts", observation: "New function added" }],
    specContent: "### spec.md\nUsers must be able to log in with email.",
  };

  it("includes spec content", () => {
    const prompt = getSpecAlignmentPrompt(baseCtx);
    expect(prompt).toContain("Users must be able to log in with email");
  });

  it("includes facts as grounding context", () => {
    const prompt = getSpecAlignmentPrompt(baseCtx);
    expect(prompt).toContain("[f.ts] New function added");
  });

  it("includes diff content", () => {
    const prompt = getSpecAlignmentPrompt(baseCtx);
    expect(prompt).toContain("diff --git a/f.ts");
  });

  it("includes JSON schema with alignment fields", () => {
    const prompt = getSpecAlignmentPrompt(baseCtx);
    expect(prompt).toContain('"alignments"');
    expect(prompt).toContain('"requirement"');
    expect(prompt).toContain('"status"');
    expect(prompt).toContain('"evidence"');
  });

  it("includes all four status definitions", () => {
    const prompt = getSpecAlignmentPrompt(baseCtx);
    expect(prompt).toContain("implemented");
    expect(prompt).toContain("partial");
    expect(prompt).toContain("not_addressed");
    expect(prompt).toContain("contradicted");
  });

  it("limits to 10 most relevant requirements", () => {
    const prompt = getSpecAlignmentPrompt(baseCtx);
    expect(prompt).toContain("15 most relevant");
  });

  it("handles empty facts gracefully", () => {
    const prompt = getSpecAlignmentPrompt({ ...baseCtx, facts: [] });
    expect(prompt).toContain("No significant changes observed");
  });
});

describe("parseSpecAlignmentResponse", () => {
  it("parses well-formed response", () => {
    const content = JSON.stringify({
      alignments: [{
        requirement: "Users can log in",
        status: "implemented",
        evidence: "Login function added",
        file: "auth.ts",
      }],
    });
    const result = parseSpecAlignmentResponse(content);
    expect(result.alignments).toHaveLength(1);
    expect(result.alignments[0].requirement).toBe("Users can log in");
    expect(result.alignments[0].status).toBe("implemented");
    expect(result.alignments[0].file).toBe("auth.ts");
  });

  it("handles all valid statuses", () => {
    const statuses = ["implemented", "partial", "not_addressed", "contradicted"] as const;
    for (const status of statuses) {
      const content = JSON.stringify({
        alignments: [{ requirement: "req", status, evidence: "ev" }],
      });
      const result = parseSpecAlignmentResponse(content);
      expect(result.alignments[0].status).toBe(status);
    }
  });

  it("defaults invalid status to not_addressed", () => {
    const content = JSON.stringify({
      alignments: [{ requirement: "req", status: "invalid_status", evidence: "ev" }],
    });
    const result = parseSpecAlignmentResponse(content);
    expect(result.alignments[0].status).toBe("not_addressed");
  });

  it("filters empty requirements", () => {
    const content = JSON.stringify({
      alignments: [
        { requirement: "real req", status: "implemented", evidence: "ev" },
        { requirement: "", status: "implemented", evidence: "ev" },
      ],
    });
    const result = parseSpecAlignmentResponse(content);
    expect(result.alignments).toHaveLength(1);
  });

  it("handles missing file field", () => {
    const content = JSON.stringify({
      alignments: [{ requirement: "req", status: "implemented", evidence: "ev" }],
    });
    const result = parseSpecAlignmentResponse(content);
    expect(result.alignments[0].file).toBeUndefined();
  });

  it("converts empty file string to undefined", () => {
    const content = JSON.stringify({
      alignments: [{ requirement: "req", status: "implemented", evidence: "ev", file: "" }],
    });
    const result = parseSpecAlignmentResponse(content);
    expect(result.alignments[0].file).toBeUndefined();
  });

  it("handles empty alignments array", () => {
    const content = JSON.stringify({ alignments: [] });
    const result = parseSpecAlignmentResponse(content);
    expect(result.alignments).toEqual([]);
  });

  it("handles JSON in code block", () => {
    const content = '```json\n{"alignments": [{"requirement": "req", "status": "partial", "evidence": "ev"}]}\n```';
    const result = parseSpecAlignmentResponse(content);
    expect(result.alignments).toHaveLength(1);
    expect(result.alignments[0].status).toBe("partial");
  });

  it("returns fallback on invalid JSON", () => {
    const result = parseSpecAlignmentResponse("not json at all");
    expect(result.alignments).toEqual([]);
  });

  it("handles null values gracefully", () => {
    const content = JSON.stringify({
      alignments: [{ requirement: null, status: null, evidence: null }],
    });
    const result = parseSpecAlignmentResponse(content);
    expect(result.alignments).toHaveLength(0);
  });

  it("handles missing alignments key", () => {
    const content = JSON.stringify({ something: "else" });
    const result = parseSpecAlignmentResponse(content);
    expect(result.alignments).toEqual([]);
  });

  it("handles alternative array keys (requirements_checked)", () => {
    const content = JSON.stringify({
      requirements_checked: [{
        requirement_text: "Users can log in",
        status: "implemented",
        evidence: "Login added",
        file: "auth.ts",
      }],
    });
    const result = parseSpecAlignmentResponse(content);
    expect(result.alignments).toHaveLength(1);
    expect(result.alignments[0].requirement).toBe("Users can log in");
    expect(result.alignments[0].status).toBe("implemented");
  });

  it("handles alternative array keys (requirements)", () => {
    const content = JSON.stringify({
      requirements: [{ requirement: "Pagination", status: "partial", evidence: "Half done" }],
    });
    const result = parseSpecAlignmentResponse(content);
    expect(result.alignments).toHaveLength(1);
    expect(result.alignments[0].requirement).toBe("Pagination");
  });

  it("handles alternative field names (name/details)", () => {
    const content = JSON.stringify({
      requirements_alignment: [{
        name: "IMPACT always visible",
        status: "not_addressed",
        details: "No changes to formatImpact",
      }],
    });
    const result = parseSpecAlignmentResponse(content);
    expect(result.alignments).toHaveLength(1);
    expect(result.alignments[0].requirement).toBe("IMPACT always visible");
    expect(result.alignments[0].evidence).toBe("No changes to formatImpact");
  });

  it("caps alignments at 15 entries", () => {
    const items = Array.from({ length: 20 }, (_, i) => ({
      requirement: `Req ${i + 1}`, status: "implemented", evidence: "Done",
    }));
    const content = JSON.stringify({ alignments: items });
    const result = parseSpecAlignmentResponse(content);
    expect(result.alignments).toHaveLength(15);
  });
});

// ── Risks pass ───────────────────────────────────────────────────────────────

describe("getRisksSystemPrompt", () => {
  it("default mode restricts to HIGH severity", () => {
    const prompt = getRisksSystemPrompt();
    expect(prompt).toContain("Only report HIGH severity");
    expect(prompt).toContain("Omit medium/low");
  });

  it("high mode includes all severities", () => {
    const prompt = getRisksSystemPrompt(true);
    expect(prompt).toContain("all severity levels");
    expect(prompt).toContain("medium and low confidence");
  });

  it("both modes include tone guidance", () => {
    for (const high of [false, true]) {
      const prompt = getRisksSystemPrompt(high);
      expect(prompt).toContain('"may"');
      expect(prompt).toContain('"verify whether"');
    }
  });

  it("does not contain facts extraction instructions", () => {
    const prompt = getRisksSystemPrompt();
    expect(prompt).not.toContain("deterministic observation");
    expect(prompt).not.toContain("renames, deletions");
  });
});

describe("getRisksPrompt", () => {
  const baseFacts = [
    { file: "auth.ts", observation: "New middleware function added" },
    { file: "routes.ts", observation: "New /admin route added" },
  ];

  it("includes facts as grounding context", () => {
    const prompt = getRisksPrompt({ diff: "diff content", facts: baseFacts });
    expect(prompt).toContain("Factual observations");
    expect(prompt).toContain("[auth.ts] New middleware function added");
    expect(prompt).toContain("[routes.ts] New /admin route added");
  });

  it("includes diff content", () => {
    const prompt = getRisksPrompt({ diff: "diff --git a/x.ts", facts: [] });
    expect(prompt).toContain("diff --git a/x.ts");
  });

  it("includes severity rubric", () => {
    const prompt = getRisksPrompt({ diff: "", facts: [] });
    expect(prompt).toContain("HIGH: security, data loss");
    expect(prompt).toContain("MEDIUM: behavioral");
    expect(prompt).toContain("LOW: performance");
  });

  it("includes file context rules when provided", () => {
    const prompt = getRisksPrompt({ diff: "", facts: [], hasFileContext: true });
    expect(prompt).toContain("Full source files provided");
  });

  it("includes doc rules when provided", () => {
    const prompt = getRisksPrompt({ diff: "", facts: [], hasDocs: true });
    expect(prompt).toContain("Spec/PRD documents provided");
  });

  it("includes custom rules", () => {
    const prompt = getRisksPrompt({ diff: "", facts: [], customRules: "Never bypass auth" });
    expect(prompt).toContain("Project-specific rules:");
    expect(prompt).toContain("Never bypass auth");
  });

  it("handles empty facts", () => {
    const prompt = getRisksPrompt({ diff: "diff", facts: [] });
    expect(prompt).toContain("No significant changes observed");
  });
});

describe("parseRisksResponse", () => {
  it("parses well-formed response", () => {
    const content = JSON.stringify({
      inferences: [{
        severity: "high", confidence: "high", category: "auth",
        file: "auth.ts", lines: [10, 20],
        claim: "May bypass auth", evidence: "No token check", confidenceReason: "Direct evidence",
      }],
      missingEvidence: [{ file: "auth.ts", concern: "No test", whatIsMissing: "Unit test" }],
    });
    const result = parseRisksResponse(content);
    expect(result.inferences).toHaveLength(1);
    expect(result.inferences[0].claim).toBe("May bypass auth");
    expect(result.missingEvidence).toHaveLength(1);
  });

  it("handles empty arrays", () => {
    const content = JSON.stringify({ inferences: [], missingEvidence: [] });
    const result = parseRisksResponse(content);
    expect(result.inferences).toEqual([]);
    expect(result.missingEvidence).toEqual([]);
  });

  it("defaults severity and confidence", () => {
    const content = JSON.stringify({
      inferences: [{ file: "a.ts", claim: "risky" }],
    });
    const result = parseRisksResponse(content);
    expect(result.inferences[0].severity).toBe("medium");
    expect(result.inferences[0].confidence).toBe("medium");
    expect(result.inferences[0].category).toBe("other");
  });

  it("fills confidenceReason when confidence is not high", () => {
    const content = JSON.stringify({
      inferences: [{ file: "a.ts", claim: "risky", confidence: "low" }],
    });
    const result = parseRisksResponse(content);
    expect(result.inferences[0].confidenceReason).toContain("no specific reasoning");
  });

  it("preserves confidenceReason when provided", () => {
    const content = JSON.stringify({
      inferences: [{ file: "a.ts", claim: "risky", confidence: "low", confidenceReason: "Partial evidence" }],
    });
    const result = parseRisksResponse(content);
    expect(result.inferences[0].confidenceReason).toBe("Partial evidence");
  });

  it("filters empty claims", () => {
    const content = JSON.stringify({
      inferences: [
        { file: "a.ts", claim: "real claim" },
        { file: "b.ts", claim: "" },
      ],
    });
    const result = parseRisksResponse(content);
    expect(result.inferences).toHaveLength(1);
  });

  it("filters empty concerns", () => {
    const content = JSON.stringify({
      missingEvidence: [
        { file: "a.ts", concern: "real", whatIsMissing: "test" },
        { file: "b.ts", concern: "" },
      ],
    });
    const result = parseRisksResponse(content);
    expect(result.missingEvidence).toHaveLength(1);
  });

  it("returns fallback on invalid JSON", () => {
    const result = parseRisksResponse("garbage");
    expect(result.inferences).toEqual([]);
    expect(result.missingEvidence).toEqual([]);
  });

  it("extracts JSON from <output> tags (chain-of-thought format)", () => {
    const content = `<thinking>
The diff shows a new admin route being added. I notice there's no auth middleware applied.
This could be a security issue if the route handles sensitive operations.
Let me check the evidence carefully before flagging this.
</thinking>

<output>
{
  "inferences": [{
    "severity": "high",
    "confidence": "high",
    "category": "auth",
    "file": "routes.ts",
    "lines": [10, 15],
    "claim": "New admin route may lack authentication",
    "evidence": "No auth middleware in route definition",
    "confidenceReason": "Direct observation in diff"
  }],
  "missingEvidence": []
}
</output>`;
    const result = parseRisksResponse(content);
    expect(result.inferences).toHaveLength(1);
    expect(result.inferences[0].claim).toBe("New admin route may lack authentication");
  });

  it("handles <output> tags with code block inside", () => {
    const content = `<thinking>Analyzing...</thinking>
<output>
\`\`\`json
{"inferences": [], "missingEvidence": []}
\`\`\`
</output>`;
    const result = parseRisksResponse(content);
    expect(result.inferences).toEqual([]);
    expect(result.missingEvidence).toEqual([]);
  });

  it("falls back to standard extraction when no <output> tags", () => {
    const content = JSON.stringify({
      inferences: [{ file: "a.ts", claim: "risk" }],
      missingEvidence: [],
    });
    const result = parseRisksResponse(content);
    expect(result.inferences).toHaveLength(1);
  });
});

// ── Synthesis pass ───────────────────────────────────────────────────────────

describe("getSynthesisSystemPrompt", () => {
  it("instructs focus area generation", () => {
    const prompt = getSynthesisSystemPrompt();
    expect(prompt).toContain("focus");
    expect(prompt).toContain("JSON");
  });
});

describe("getSynthesisPrompt", () => {
  const facts = [{ file: "a.ts", observation: "New function" }];
  const inferences = [{
    severity: "high" as const, confidence: "high" as const, category: "auth" as const,
    file: "a.ts", lines: [10, 20], claim: "May bypass auth",
    evidence: "No check", confidenceReason: "Direct",
  }];
  const missing = [{ file: "a.ts", concern: "No test", whatIsMissing: "Unit test" }];

  it("includes facts, inferences, and missing evidence", () => {
    const prompt = getSynthesisPrompt(facts, inferences, missing);
    expect(prompt).toContain("New function");
    expect(prompt).toContain("May bypass auth");
    expect(prompt).toContain("No test");
  });

  it("includes JSON schema with reviewFocus", () => {
    const prompt = getSynthesisPrompt(facts, inferences, missing);
    expect(prompt).toContain('"reviewFocus"');
    expect(prompt).toContain('"priority"');
  });

  it("limits output in default mode", () => {
    const prompt = getSynthesisPrompt(facts, inferences, missing);
    expect(prompt).toContain("Limit reviewFocus to top 3");
  });

  it("does not limit in high mode", () => {
    const prompt = getSynthesisPrompt(facts, inferences, missing, true);
    expect(prompt).toContain("all relevant focus areas");
    expect(prompt).not.toContain("Limit reviewFocus to top 3");
  });

  it("shows None for empty sections", () => {
    const prompt = getSynthesisPrompt([], [], []);
    expect(prompt).toContain("None");
  });
});

describe("parseSynthesisResponse", () => {
  it("parses well-formed response", () => {
    const content = JSON.stringify({
      checklist: [{ file: "a.ts", action: "Verify auth" }],
      reviewFocus: [{ priority: 1, file: "a.ts", lines: [10, 20], reason: "Auth bypass" }],
    });
    const result = parseSynthesisResponse(content);
    expect(result.checklist).toHaveLength(1);
    expect(result.checklist[0].action).toBe("Verify auth");
    expect(result.reviewFocus).toHaveLength(1);
    expect(result.reviewFocus[0].priority).toBe(1);
  });

  it("handles checklist as plain strings", () => {
    const content = JSON.stringify({
      checklist: ["Check auth", "Run tests"],
      reviewFocus: [],
    });
    const result = parseSynthesisResponse(content);
    expect(result.checklist).toHaveLength(2);
    expect(result.checklist[0].action).toBe("Check auth");
    expect(result.checklist[0].file).toBe("");
  });

  it("filters empty actions", () => {
    const content = JSON.stringify({
      checklist: [{ file: "a.ts", action: "real" }, { file: "b.ts", action: "" }],
      reviewFocus: [],
    });
    const result = parseSynthesisResponse(content);
    expect(result.checklist).toHaveLength(1);
  });

  it("filters empty reasons in reviewFocus", () => {
    const content = JSON.stringify({
      checklist: [],
      reviewFocus: [
        { priority: 1, file: "a.ts", reason: "real" },
        { priority: 2, file: "b.ts", reason: "" },
      ],
    });
    const result = parseSynthesisResponse(content);
    expect(result.reviewFocus).toHaveLength(1);
  });

  it("defaults missing lines to empty array", () => {
    const content = JSON.stringify({
      checklist: [],
      reviewFocus: [{ priority: 1, file: "a.ts", reason: "check" }],
    });
    const result = parseSynthesisResponse(content);
    expect(result.reviewFocus[0].lines).toEqual([]);
  });

  it("defaults missing priority to 999", () => {
    const content = JSON.stringify({
      checklist: [],
      reviewFocus: [{ file: "a.ts", reason: "check" }],
    });
    const result = parseSynthesisResponse(content);
    expect(result.reviewFocus[0].priority).toBe(999);
  });

  it("handles empty arrays", () => {
    const content = JSON.stringify({ checklist: [], reviewFocus: [] });
    const result = parseSynthesisResponse(content);
    expect(result.checklist).toEqual([]);
    expect(result.reviewFocus).toEqual([]);
  });

  it("returns fallback on invalid JSON", () => {
    const result = parseSynthesisResponse("not json");
    expect(result.checklist).toEqual([]);
    expect(result.reviewFocus).toEqual([]);
  });
});
