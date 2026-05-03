export function getGapsPrompt(diff: string): string {
  return `Analyze this git diff for validation gaps.

${diff}

Look for:
- New code without corresponding tests
- Removed or weakened test assertions
- Missing input validation
- Missing error handling
- Missing edge case handling
- Incomplete error messages

For each gap found, provide:
- file: the file path
- change: what was added or changed
- missingValidation: what validation or test is missing

Also identify suspicious patterns:
- weakened_test: test assertions made less strict
- removed_assertion: assertions removed entirely
- removed_validation: input validation removed
- removed_error_handling: try/catch or error checks removed
- hardcoded_secret: credentials or keys in code
- debug_code: console.log, debugger statements
- commented_code: large blocks of commented code
- silent_catch: empty catch blocks

Respond with a JSON object:
{
  "validationGaps": [...],
  "suspiciousPatterns": [...]
}

If none found, return empty arrays.`;
}
