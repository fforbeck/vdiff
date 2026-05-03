import chalk from "chalk";
import type { LLMClient } from "../llm/types.js";
import type { TokenUsage } from "../output/types/result.js";

export interface PassCallResult {
  content: string;
  truncated: boolean;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  elapsedMs: number;
}

export async function callLLM(
  client: LLMClient,
  systemPrompt: string,
  userPrompt: string,
  activityLabel: string,
): Promise<PassCallResult> {
  const interactive = process.stderr.isTTY === true;
  const spinner = interactive ? startSpinner(activityLabel) : null;
  if (!interactive) {
    process.stderr.write(chalk.dim(`${activityLabel}\n`));
  }

  const callStart = Date.now();
  let response;
  try {
    response = await client.complete({
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.1,
      maxTokens: 8192,
    });
  } catch (err) {
    throw toLLMError(err, client.provider);
  } finally {
    if (spinner) stopSpinner(spinner);
  }

  const isTruncated = response.finishReason === "length";
  if (isTruncated) {
    console.error(chalk.yellow(
      `\n⚠ Response truncated — model hit the token limit. Output may be incomplete.`
    ));
  }

  return {
    content: response.content,
    truncated: isTruncated,
    usage: response.usage,
    elapsedMs: Date.now() - callStart,
  };
}

export function formatTokenK(tokens: number): string {
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

export function printPassDebug(label: string, result: PassCallResult, model: string): void {
  if (!result.usage) return;
  const inT = formatTokenK(result.usage.promptTokens);
  const outT = formatTokenK(result.usage.completionTokens);
  const secs = (result.elapsedMs / 1000).toFixed(1);
  const pricing = findPricing(model);
  let line = `[debug] ${label}: ${inT} in / ${outT} out · ${secs}s`;
  if (pricing) {
    const cost = (result.usage.promptTokens / 1_000_000) * pricing.input
      + (result.usage.completionTokens / 1_000_000) * pricing.output;
    line += ` · ~$${cost.toFixed(3)}`;
  }
  console.error(chalk.dim(line));
}

export function accumulateUsage(
  total: TokenUsage,
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number },
): void {
  if (!usage) return;
  total.promptTokens += usage.promptTokens;
  total.completionTokens += usage.completionTokens;
  total.totalTokens += usage.totalTokens;
}

export function printAnalysisStep(step: number, total: number): void {
  console.error(chalk.dim(`  Analyzing... (${step}/${total})`));
}

// Sorted by prefix length descending so "gpt-4o-mini" matches before "gpt-4o"
const COST_PER_MILLION_TOKENS: Array<{ prefix: string; input: number; output: number }> = [
  { prefix: "claude-sonnet-4-6", input: 3.00, output: 15.00 },
  { prefix: "claude-sonnet-4-5", input: 3.00, output: 15.00 },
  { prefix: "claude-haiku-4-5", input: 0.80, output: 4.00 },
  { prefix: "gpt-4o-mini", input: 0.15, output: 0.60 },
  { prefix: "gpt-4o", input: 2.50, output: 10.00 },
];

export function findPricing(model: string): { input: number; output: number } | undefined {
  return COST_PER_MILLION_TOKENS.find(p => model.startsWith(p.prefix));
}

export function estimateCost(
  promptTokens: number,
  completionTokens: number,
  _provider: string,
  model: string,
): number {
  const pricing = findPricing(model);
  if (!pricing) return 0;

  return (promptTokens / 1_000_000) * pricing.input
       + (completionTokens / 1_000_000) * pricing.output;
}

export function toLLMError(err: unknown, provider: string): Error {
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as Record<string, unknown>)?.status as number | undefined;

  if (status === 401 || msg.includes("authentication") || (msg.includes("invalid") && msg.includes("api_key")) || msg.includes("Incorrect API key")) {
    return new Error(
      `Authentication failed (${provider}). Check your API key:\n` +
      `  vdiff config set llm.apiKey <your-key> --global`
    );
  }

  if (status === 429 || msg.includes("rate_limit") || msg.includes("Rate limit")) {
    return new Error(
      `Rate limit exceeded (${provider}). Wait a moment and try again, or use a different model.`
    );
  }

  if (status === 402 || msg.includes("credit") || msg.includes("billing") || msg.includes("insufficient_quota")) {
    return new Error(
      `Insufficient credits (${provider}). Add billing credits to your ${provider} account.`
    );
  }

  if (status === 404 || msg.includes("not_found") || msg.includes("does not exist")) {
    return new Error(
      `Model not found (${provider}). The configured model may be deprecated or invalid.\n` +
      `  Check: vdiff config list`
    );
  }

  if (msg.includes("ENOTFOUND") || msg.includes("ECONNREFUSED") || msg.includes("fetch failed") || msg.includes("network")) {
    return new Error(
      `Network error — cannot reach ${provider} API. Check your internet connection.`
    );
  }

  if (msg.includes("timeout") || msg.includes("ETIMEDOUT")) {
    return new Error(
      `Request timed out (${provider}). The diff may be too large, or the API is slow. Try again or use a smaller diff.`
    );
  }

  return new Error(`LLM error (${provider}): ${msg}`);
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export function startSpinner(message: string): NodeJS.Timeout {
  let i = 0;
  const start = Date.now();
  const ELAPSED_THRESHOLD_MS = 5_000;
  process.stderr.write(chalk.dim(`${SPINNER_FRAMES[0]} ${message}`));
  return setInterval(() => {
    i = (i + 1) % SPINNER_FRAMES.length;
    const elapsed = Date.now() - start;
    const label = elapsed >= ELAPSED_THRESHOLD_MS
      ? `${message} (${Math.floor(elapsed / 1000)}s)`
      : message;
    process.stderr.write(`\r${chalk.dim(`${SPINNER_FRAMES[i]} ${label}`)}`);
  }, 80);
}

export function stopSpinner(timer: NodeJS.Timeout): void {
  clearInterval(timer);
  process.stderr.write("\r" + " ".repeat(80) + "\r");
}
