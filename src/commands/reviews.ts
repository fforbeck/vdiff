import { Command, Option } from "commander";
import chalk from "chalk";
import { select } from "@inquirer/prompts";
import { loadResult, listResults, type ResultEntry } from "../reviews/results.js";
import { formatOutput } from "../output/formatter.js";

function formatAge(date: Date): string {
  const ms = Date.now() - date.getTime();
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function verdictBadge(verdict?: string): string {
  if (verdict === "ready") return chalk.green("✔ ready");
  if (verdict === "caution") return chalk.yellow("⚠ caution");
  if (verdict === "not_ready") return chalk.red("✗ not ready");
  return chalk.dim("-");
}

function findingsSummary(entry: ResultEntry): string {
  const parts: string[] = [];
  if (entry.findingsHigh > 0) parts.push(chalk.red(`${entry.findingsHigh}H`));
  if (entry.findingsMedium > 0) parts.push(chalk.yellow(`${entry.findingsMedium}M`));
  if (entry.findingsLow > 0) parts.push(chalk.dim(`${entry.findingsLow}L`));
  return parts.length > 0 ? parts.join(" ") : chalk.green("clear");
}

function formatCost(cost?: number): string {
  if (cost === undefined) return "";
  return chalk.dim(`$${cost < 0.01 ? "<0.01" : cost.toFixed(2)}`);
}

function formatElapsed(ms?: number): string {
  if (ms === undefined) return "";
  if (ms < 1000) return chalk.dim(`${ms}ms`);
  return chalk.dim(`${(ms / 1000).toFixed(1)}s`);
}

function formatElapsedShort(ms?: number): string {
  if (ms === undefined) return "";
  if (ms < 1000) return `${ms}ms`;
  return `${Math.round(ms / 1000)}s`;
}

function buildChoiceLabel(entry: ResultEntry): string {
  const age = formatAge(entry.timestamp).padEnd(10);
  const verdict = verdictBadge(entry.verdict);
  const files = chalk.cyan(`${entry.filesChanged} files`);
  const delta = `(+${entry.linesAdded} -${entry.linesRemoved})`;
  const findings = findingsSummary(entry);
  const cost = formatCost(entry.cost);
  const elapsed = formatElapsedShort(entry.elapsedMs);
  const parts = [verdict, `${files} ${chalk.dim(delta)}`, findings, cost, elapsed].filter(Boolean);

  return `${age} ${entry.summary}\n${" ".repeat(10)} ${parts.join(chalk.dim(" · "))}`;
}

function showReview(index: number, options: { format?: string; verbose?: boolean; min?: string }): void {
  const stored = loadResult(index);
  if (!stored) {
    console.error(chalk.red(`No review at index ${index}.`));
    process.exitCode = 1;
    return;
  }

  const output = formatOutput(stored.result, {
    format: options.format,
    verbose: options.verbose,
    minSeverity: options.min as any,
  });
  console.log(output);
}

const QUIT_VALUE = -1;

const showCommand = new Command("show")
  .description("Show a specific review by index")
  .argument("<index>", "Review index (0 = latest, 1 = previous, etc.)")
  .option("--format <type>", "Output format: pretty (default), json, or markdown", "pretty")
  .option("-v, --verbose", "Show all severities and full reasoning")
  .addOption(new Option("--min <severity>", "Minimum severity to display").choices(["high", "medium", "low"]).default("low"))
  .action((indexArg: string, options: { format?: string; verbose?: boolean; min?: string }) => {
    const index = parseInt(indexArg, 10);
    if (isNaN(index) || index < 0) {
      console.error(chalk.red(`Invalid index: ${indexArg}`));
      process.exitCode = 1;
      return;
    }
    showReview(index, options);
  });

export const reviewsCommand = new Command("reviews")
  .description("Browse past reviews (TTY menu). Scripts/agents: use `reviews list` and `reviews show`.")
  .option("--format <type>", "Output format: pretty (default), json, or markdown", "pretty")
  .option("-v, --verbose", "Show all severities and full reasoning")
  .addOption(new Option("--min <severity>", "Minimum severity to display").choices(["high", "medium", "low"]).default("low"))
  .action(async (options: { format?: string; verbose?: boolean; min?: string }) => {
    const entries = listResults();
    if (entries.length === 0) {
      console.log(chalk.dim("No stored reviews. Run `vdiff` first."));
      return;
    }

    const choices = entries.map((entry) => ({
      name: buildChoiceLabel(entry),
      value: entry.index,
    }));

    choices.push({
      name: chalk.dim("  << quit >>"),
      value: QUIT_VALUE,
    });

    let chosen: number;
    try {
      chosen = await select({
        message: "Select a review",
        choices,
      });
    } catch {
      return;
    }

    if (chosen === QUIT_VALUE) return;

    showReview(chosen, options);
  });

function printReviewLine(entry: ResultEntry): void {
  const age = formatAge(entry.timestamp).padEnd(10);
  const idx = chalk.dim(`[${entry.index}]`.padEnd(5));
  const verdict = verdictBadge(entry.verdict);
  const files = chalk.cyan(`${entry.filesChanged} files`);
  const delta = chalk.dim(`(+${entry.linesAdded} -${entry.linesRemoved})`);
  const findings = findingsSummary(entry);
  const cost = formatCost(entry.cost);
  const elapsed = formatElapsedShort(entry.elapsedMs);
  const meta = [verdict, `${files} ${delta}`, findings, cost, elapsed].filter(Boolean).join(chalk.dim(" · "));

  console.log(`  ${idx} ${age} ${entry.summary}`);
  console.log(`        ${" ".repeat(10)} ${meta}`);
}

const listCommand = new Command("list")
  .description("List stored reviews without prompts (preferred for CI/agents)")
  .action(() => {
    const entries = listResults();
    if (entries.length === 0) {
      console.log(chalk.dim("No stored reviews. Run `vdiff` first."));
      return;
    }

    console.log();
    for (const entry of entries) {
      printReviewLine(entry);
      console.log();
    }
    console.log(chalk.dim(`  ${entries.length} review(s). Use \`vdiff reviews show <index>\` to view one.`));
    console.log();
  });

reviewsCommand.addHelpText(
  "after",
  `
Non-interactive (terminals/agents/automation — no TTY picker):
  $ vdiff reviews list
  $ vdiff reviews show 0 --format json

Interactive:
  $ vdiff reviews        # menu when stdin is a TTY
`,
);

reviewsCommand.addCommand(showCommand);
reviewsCommand.addCommand(listCommand);
