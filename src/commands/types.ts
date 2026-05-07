import type { Severity } from "../output/types/common.js";

export interface AnalyzeOptions {
  staged?: boolean;
  all?: boolean;
  commit?: string;
  base?: string;
  format: "pretty" | "json" | "markdown";

  verbose?: boolean;
  thinkingLevel?: "low" | "high";
  files?: boolean;
  spec?: string[];
  path?: string;
  debug?: boolean;
  min?: Severity;
  graph?: string;
  noGraph?: boolean;
  fresh?: boolean;
  strict?: boolean;
  verify?: boolean;
  feedback?: boolean;
  dryRun?: boolean;
}
