import { Command, Option } from "commander";
import chalk from "chalk";
import { loadResult, listResults } from "../reviews/results.js";
import { formatOutput } from "../output/formatter.js";

export const lastCommand = new Command("last")
  .description("Show a previous review (deprecated: use `vdiff reviews`)")
  .argument("[index]", "Review index (0 = latest, 1 = previous, etc.)", "0")
  .option("--list", "List all stored reviews")
  .option("--format <type>", "Output format: pretty (default) or json", "pretty")
  .option("-v, --verbose", "Show all severities and full reasoning")
  .addOption(new Option("--min <severity>", "Minimum severity to display").choices(["high", "medium", "low"]).default("low"))
  .action((indexArg: string, options: { list?: boolean; format?: string; verbose?: boolean; min?: string }) => {
    console.error(chalk.yellow("  ⚠ `vdiff last` is deprecated. Use `vdiff reviews` instead.\n"));

    if (options.list) {
      const entries = listResults();
      if (entries.length === 0) {
        console.log(chalk.dim("No stored reviews. Run `vdiff` first."));
        return;
      }

      console.log(chalk.bold(`\n  Review history (${entries.length} stored)\n`));
      for (const entry of entries) {
        const age = formatAge(entry.timestamp);
        const idx = chalk.dim(`[${entry.index}]`);
        const files = chalk.cyan(`${entry.filesChanged} files`);
        const summary = chalk.dim(entry.summary);
        console.log(`  ${idx} ${age}  ${files}  ${summary}`);
      }
      console.log(chalk.dim(`\n  Tip: use \`vdiff reviews\` for an interactive browser\n`));
      return;
    }

    const index = parseInt(indexArg, 10);
    if (isNaN(index) || index < 0) {
      console.error(chalk.red(`Invalid index: ${indexArg}`));
      process.exitCode = 1;
      return;
    }

    const stored = loadResult(index);
    if (!stored) {
      const entries = listResults();
      if (entries.length === 0) {
        console.log(chalk.dim("No stored reviews. Run `vdiff` first."));
      } else {
        console.error(chalk.red(`No review at index ${index}. Available: 0-${entries.length - 1}`));
        console.error(chalk.dim("Tip: use `vdiff reviews list` to see all stored reviews"));
      }
      return;
    }

    const output = formatOutput(stored.result, {
      format: options.format,
      verbose: options.verbose,
      minSeverity: options.min as any,
    });
    console.log(output);
  });

function formatAge(date: Date): string {
  const ms = Date.now() - date.getTime();
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return chalk.yellow("just now");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return chalk.yellow(`${minutes}m ago`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return chalk.yellow(`${hours}h ago`);
  const days = Math.floor(hours / 24);
  return chalk.yellow(`${days}d ago`);
}
