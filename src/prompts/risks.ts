export function getRisksPrompt(diff: string): string {
  return `Analyze this git diff for potential risks.

${diff}

Look for:
- Authentication/authorization changes
- Billing or payment logic changes
- Data validation changes
- Security-sensitive operations
- Error handling changes
- Configuration changes
- Performance-impacting changes

For each risk found, provide:
- severity: high, medium, or low
- category: auth, billing, data, test, security, performance, logic, config, or other
- file: the file path
- lines: [start, end] line numbers
- reason: why this is a risk
- suggestion: what to verify

Respond with a JSON array of risks. If no risks, return [].`;
}
