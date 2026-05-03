import type { AnalysisResult, FindingCaps } from "./types/result.js";
import type { Severity } from "./types/common.js";
import { formatPretty } from "./pretty.js";
import { formatMarkdown } from "./markdown.js";

export type OutputFormat = "pretty" | "json" | "markdown";

export interface OutputOptions {
  format?: OutputFormat | string;
  verbose?: boolean;
  minSeverity?: Severity;
  findingCaps?: FindingCaps;
}

export function formatOutput(
  result: AnalysisResult,
  options: OutputOptions = {},
): string {
  const { format = "pretty", verbose = false, minSeverity = verbose ? "low" : "high" } = options;
  const formatOpts = { verbose, minSeverity, findingCaps: options.findingCaps };

  switch (format) {
    case "json":
      return JSON.stringify(result, null, 2);
    case "markdown":
      return formatMarkdown(result, formatOpts);
    case "pretty":
    default:
      return formatPretty(result, formatOpts);
  }
}
