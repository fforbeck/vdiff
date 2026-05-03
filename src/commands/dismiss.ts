import { Command } from "commander";
import chalk from "chalk";
import { loadRegistry, saveRegistry, dismissFinding, dismissAll, withRegistryLock } from "../reviews/store.js";

export const dismissCommand = new Command("dismiss")
  .description("Dismiss a finding from the review registry")
  .argument("[id]", "Finding number (#) to dismiss, or omit with --all")
  .option("--all", "Dismiss all open findings")
  .option("--reason <text>", "Reason for dismissal")
  .action((id: string | undefined, options: { all?: boolean; reason?: string }) => {
    if (!options.all && !id) {
      const registry = loadRegistry();
      console.error(chalk.red("Provide a finding number to dismiss, or use --all."));
      console.error(chalk.dim("\nOpen findings:"));
      for (const f of registry.findings) {
        if (f.state === "open" || f.state === "new") {
          console.error(chalk.dim(`  #${f.id} [${f.severity}][${f.category}] ${f.file}: ${f.claim}`));
        }
      }
      process.exitCode = 1;
      return;
    }

    if (id && isNaN(parseInt(id, 10))) {
      console.error(chalk.red(`Invalid finding number: ${id}`));
      process.exitCode = 1;
      return;
    }

    withRegistryLock(() => {
      const registry = loadRegistry();

      if (registry.findings.length === 0) {
        console.log(chalk.dim("No findings in registry."));
        return;
      }

      if (options.all) {
        const count = dismissAll(registry);
        if (count === 0) {
          console.log(chalk.dim("No open findings to dismiss."));
          return;
        }
        saveRegistry(registry);
        console.log(chalk.green(`Dismissed ${count} finding(s).`));
        return;
      }

      const findingId = parseInt(id!, 10);
      const result = dismissFinding(registry, findingId, options.reason);
      if (!result) {
        console.error(chalk.red(`Finding #${findingId} not found.`));
        const openIds = registry.findings
          .filter(f => f.state === "open" || f.state === "new")
          .map(f => `#${f.id}`);
        if (openIds.length > 0) {
          console.error(chalk.dim(`Available: ${openIds.join(", ")}`));
        }
        return;
      }

      saveRegistry(registry);
      console.log(chalk.green(`Dismissed #${findingId}: ${result.claim}`));
    });
  });
