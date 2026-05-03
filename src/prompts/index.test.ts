import { describe, it, expect } from "vitest";
import { getSystemPrompt, getAnalysisPrompt } from "./index.js";

describe("getSystemPrompt", () => {
  it("default prompt instructs HIGH-only severity", () => {
    const prompt = getSystemPrompt();
    expect(prompt).toContain("only report HIGH severity");
    expect(prompt).toContain("Omit medium/low");
  });

  it("default prompt limits output volume", () => {
    const prompt = getSystemPrompt();
    expect(prompt).toContain("Limit facts to top 5");
    expect(prompt).toContain("Limit checklist to 3");
    expect(prompt).toContain("do not manufacture concerns");
  });

  it("default prompt enforces terse tone", () => {
    const prompt = getSystemPrompt();
    expect(prompt).toContain("Be terse");
    expect(prompt).toContain("1-2 sentences");
  });

  it("high mode prompt includes all severity levels", () => {
    const prompt = getSystemPrompt(true);
    expect(prompt).toContain("all severity levels");
    expect(prompt).toContain("medium and low confidence");
    expect(prompt).toContain("Be thorough");
  });

  it("high mode prompt does not limit output", () => {
    const prompt = getSystemPrompt(true);
    expect(prompt).not.toContain("Limit facts");
    expect(prompt).not.toContain("Limit checklist");
  });

  it("both modes share the same base", () => {
    const def = getSystemPrompt();
    const highPrompt = getSystemPrompt(true);
    expect(def).toContain("Separate facts from inferences");
    expect(highPrompt).toContain("Separate facts from inferences");
    expect(def).toContain("Do not hallucinate");
    expect(highPrompt).toContain("Do not hallucinate");
  });

  it("both modes include tone guidance", () => {
    const def = getSystemPrompt();
    const highPrompt = getSystemPrompt(true);
    for (const prompt of [def, highPrompt]) {
      expect(prompt).toContain('"may"');
      expect(prompt).toContain('"verify whether"');
      expect(prompt).toContain("not a prosecutor");
    }
  });
});

describe("getAnalysisPrompt", () => {
  const baseContext = {
    diff: "diff --git a/file.ts b/file.ts\n+added line",
    filesChanged: 1,
    linesAdded: 1,
    linesRemoved: 0,
  };

  it("includes diff content", () => {
    const prompt = getAnalysisPrompt(baseContext);
    expect(prompt).toContain("diff --git a/file.ts");
  });

  it("includes JSON schema", () => {
    const prompt = getAnalysisPrompt(baseContext);
    expect(prompt).toContain('"summary"');
    expect(prompt).toContain('"facts"');
    expect(prompt).toContain('"inferences"');
    expect(prompt).toContain('"missingEvidence"');
    expect(prompt).toContain('"checklist"');
    expect(prompt).toContain('"reviewFocus"');
  });

  it("includes severity rubric", () => {
    const prompt = getAnalysisPrompt(baseContext);
    expect(prompt).toContain("HIGH: security, data loss");
    expect(prompt).toContain("MEDIUM: behavioral");
    expect(prompt).toContain("LOW: performance");
  });

  it("includes claim phrasing examples", () => {
    const prompt = getAnalysisPrompt(baseContext);
    expect(prompt).toContain("Good:");
    expect(prompt).toContain("Bad:");
    expect(prompt).toContain("style nit");
  });

  it("includes file context rules when hasFileContext is true", () => {
    const prompt = getAnalysisPrompt({ ...baseContext, hasFileContext: true });
    expect(prompt).toContain("Full source files provided");
    expect(prompt).toContain("Do NOT flag");
  });

  it("includes doc rules when hasDocs is true", () => {
    const prompt = getAnalysisPrompt({ ...baseContext, hasDocs: true });
    expect(prompt).toContain("Spec/PRD documents provided");
    expect(prompt).toContain("Flag unimplemented");
  });

  it("includes custom rules", () => {
    const prompt = getAnalysisPrompt({ ...baseContext, customRules: "Always check for SQL injection" });
    expect(prompt).toContain("Project-specific rules:");
    expect(prompt).toContain("Always check for SQL injection");
  });

  it("substitutes diff stats into schema", () => {
    const prompt = getAnalysisPrompt({ ...baseContext, filesChanged: 7, linesAdded: 42, linesRemoved: 13 });
    expect(prompt).toContain('"filesChanged": 7');
    expect(prompt).toContain('"linesAdded": 42');
    expect(prompt).toContain('"linesRemoved": 13');
  });
});
