export function getSemanticPrompt(diff: string): string {
  return `Analyze this git diff and provide a semantic summary.

${diff}

Describe in 1-2 sentences what this change does in plain language.
Focus on the intent and impact, not the technical details.
Be specific about what functionality is affected.

Respond with just the summary text, no JSON or formatting.`;
}
