import type { FileContext } from "../parsers/context.js";

const DEFAULT_CONTEXT_WINDOW = 128_000;

const MODEL_CONTEXT_WINDOWS: Array<{ prefix: string; tokens: number }> = [
  { prefix: "claude-haiku-4-5", tokens: 200_000 },
  { prefix: "claude-sonnet-4-6", tokens: 200_000 },
  { prefix: "claude-sonnet-4-5", tokens: 200_000 },
  { prefix: "gpt-4o-mini", tokens: 128_000 },
  { prefix: "gpt-4o", tokens: 128_000 },
];

export function getContextWindow(model: string): number {
  const match = MODEL_CONTEXT_WINDOWS.find(m => model.startsWith(m.prefix));
  return match?.tokens ?? DEFAULT_CONTEXT_WINDOW;
}

export function estimateTokens(chars: number): number {
  return Math.ceil(chars / 4);
}

export interface ContextBudget {
  contextWindow: number;
  budgetTokens: number;
  usedTokens: number;
  trimmedFiles: number;
  droppedFiles: number;
}

export interface ManagedContextResult {
  fileContext: FileContext[];
  note?: string;
  budget?: ContextBudget;
}

/**
 * Adjusts file context to fit within the model's reliable context budget.
 *
 * @param fileContext  Full source files from --files
 * @param fixedChars  Total chars of everything else in the prompt (system + diff + facts + docs + rules + schema)
 * @param model       Model name (used to look up context window size)
 * @param threshold   Fraction of context window to target (0-1, default 1.0 = full window)
 */
export function manageContext(
  fileContext: FileContext[],
  fixedChars: number,
  model: string,
  threshold: number = 1.0,
): ManagedContextResult {
  const contextWindow = getContextWindow(model);
  const budgetTokens = Math.floor(contextWindow * threshold);
  const budgetChars = budgetTokens * 4;

  const makeBudget = (usedChars: number, trimmed: number, dropped: number): ContextBudget => ({
    contextWindow,
    budgetTokens,
    usedTokens: estimateTokens(usedChars),
    trimmedFiles: trimmed,
    droppedFiles: dropped,
  });

  if (fileContext.length === 0) {
    return { fileContext, budget: makeBudget(fixedChars, 0, 0) };
  }

  const availableChars = budgetChars - fixedChars;

  if (availableChars <= 0) {
    return {
      fileContext: [],
      note: `${fileContext.length} file sources dropped for accuracy`,
      budget: makeBudget(fixedChars, 0, fileContext.length),
    };
  }

  const currentFileChars = totalFileChars(fileContext);
  if (fixedChars + currentFileChars <= budgetChars) {
    return { fileContext, budget: makeBudget(fixedChars + currentFileChars, 0, 0) };
  }

  // Strategy 1: Truncate files to 200 lines
  const at200 = truncateAll(fileContext, 200);
  if (fixedChars + totalFileChars(at200) <= budgetChars) {
    return {
      fileContext: at200,
      note: "file sources trimmed to 200 lines for accuracy",
      budget: makeBudget(fixedChars + totalFileChars(at200), fileContext.length, 0),
    };
  }

  // Strategy 2: Truncate files to 50 lines
  const at50 = truncateAll(fileContext, 50);
  if (fixedChars + totalFileChars(at50) <= budgetChars) {
    return {
      fileContext: at50,
      note: "file sources trimmed to 50 lines for accuracy",
      budget: makeBudget(fixedChars + totalFileChars(at50), fileContext.length, 0),
    };
  }

  // Strategy 3: Keep only the smallest files that fit (drop largest first)
  const sorted = [...at50].sort((a, b) => a.content.length - b.content.length);
  const kept: FileContext[] = [];
  let usedChars = 0;

  for (const file of sorted) {
    const fileChars = formatOverhead(file) + file.content.length;
    if (usedChars + fileChars <= availableChars) {
      kept.push(file);
      usedChars += fileChars;
    }
  }

  if (kept.length > 0) {
    const dropped = fileContext.length - kept.length;
    return {
      fileContext: kept,
      note: `${dropped} file source${dropped > 1 ? "s" : ""} dropped, ${kept.length} retained for accuracy`,
      budget: makeBudget(fixedChars + usedChars, kept.length, dropped),
    };
  }

  // Strategy 4: Drop all file context
  return {
    fileContext: [],
    note: `${fileContext.length} file sources dropped for accuracy`,
    budget: makeBudget(fixedChars, 0, fileContext.length),
  };
}

function truncateAll(files: FileContext[], maxLines: number): FileContext[] {
  return files.map(f => {
    const lines = f.content.split("\n");
    if (lines.length <= maxLines) return f;
    const truncated = lines.slice(0, maxLines).join("\n")
      + `\n\n... (${lines.length - maxLines} more lines truncated)`;
    return { path: f.path, content: truncated };
  });
}

function totalFileChars(files: FileContext[]): number {
  return files.reduce((sum, f) => sum + formatOverhead(f) + f.content.length, 0);
}

function formatOverhead(file: FileContext): number {
  // Accounts for the markdown formatting added by formatContextForLLM:
  // "### {path}\n```\n{content}\n```\n\n"
  return file.path.length + 16;
}
