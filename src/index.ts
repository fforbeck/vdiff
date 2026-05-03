#!/usr/bin/env node

import { Command, Option } from "commander";
import { analyzeCommand } from "./commands/analyze.js";
import { configCommand } from "./commands/config.js";
import { hookCommand } from "./commands/hook.js";
import { ideCommand } from "./commands/ide.js";
import { ruleCommand } from "./commands/rule.js";
import { graphCommand } from "./commands/graph.js";
import { dismissCommand } from "./commands/dismiss.js";
import { reviewsCommand } from "./commands/reviews.js";
import { lastCommand } from "./commands/last.js";
import { initCommand } from "./commands/init.js";
import { modelsCommand } from "./commands/models.js";
import { metricsCommand } from "./commands/metrics.js";

declare const VDIFF_VERSION: string;

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf-8").trim();
}

async function main() {
  const program = new Command();

  program
    .name("vdiff")
    .description("vdiff - Verification layer for AI-generated code")
    .version(typeof VDIFF_VERSION !== "undefined" ? VDIFF_VERSION : "0.0.0-dev");

  program
    .command("analyze", { isDefault: true })
    .description("Analyze a git diff for risks and validation gaps")
    .option("--staged", "Analyze staged changes only")
    .option("--all", "Analyze both staged and unstaged changes")
    .option("--commit <ref>", "Analyze a specific commit")
    .option("--base <branch>", "Compare current branch against a target branch (e.g. main)")
    .option("-f, --files", "Include full source of changed files for better accuracy")
    .option("-s, --spec <files...>", "Verify changes against spec/PRD/task files")
    .option("-p, --path <glob>", "Only analyze files matching pattern")
    .addOption(new Option("--thinking-level <level>", "Analysis depth: low (fast/cheap) or high (better model + files)").choices(["low", "high"]).default("low"))
    .option("--format <type>", "Output format: pretty (default), json, or markdown", "pretty")

    .option("-v, --verbose", "Show all severities and full reasoning")
    .addOption(new Option("--min <severity>", "Minimum severity to display").choices(["high", "medium", "low"]).default("low"))
    .option("-d, --debug", "Show prompts, context stats, and LLM request details")
    .option("-g, --graph <path>", "Use a specific graph.json for knowledge graph context")
    .option("--no-graph", "Skip knowledge graph context even if graph.json exists")
    .option("--fresh", "Ignore finding registry, start a clean review")
    .option("--strict", "Exit non-zero on caution verdict (default: only on not_ready)")
    .option("--verify", "Cross-reference HIGH severity findings against source code (extra LLM call)")
    .option("--no-feedback", "Skip the feedback prompt after analysis")
    .option("--stdin", "Read diff from stdin")
    .action(async (options) => {
      try {
        if (options.thinkingLevel === "high") {
          options.files = true;
        }
        if (options.stdin) {
          const stdinData = await readStdin();
          await analyzeCommand({ ...options, stdinData });
        } else {
          await analyzeCommand(options);
        }
      } catch (err) {
        const error = err as Error;
        console.error("Error:", error.message);
        process.exit(1);
      }
    });

  program.addCommand(configCommand);
  program.addCommand(hookCommand);
  program.addCommand(ideCommand);
  program.addCommand(ruleCommand);
  program.addCommand(graphCommand);
  program.addCommand(dismissCommand);
  program.addCommand(reviewsCommand);
  program.addCommand(lastCommand);
  program.addCommand(initCommand);
  program.addCommand(modelsCommand);
  program.addCommand(metricsCommand);

  await program.parseAsync();
}

main();
