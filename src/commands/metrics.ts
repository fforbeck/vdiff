import { Command } from "commander";
import chalk from "chalk";
import { computeMetrics } from "../analyzers/metrics.js";
import { computeGitHealth } from "../analyzers/git-health.js";
import { formatMetricsPretty, formatMetricsJSON } from "../output/metrics.js";
import { getConfig } from "../config/store.js";

const DEFAULT_GRAPH_PATH = "graphify-out/graph.json";

export const metricsCommand = new Command("metrics")
  .description("Compute structural health metrics from the knowledge graph")
  .option("-g, --graph <path>", "Path to graph.json", DEFAULT_GRAPH_PATH)
  .option("--format <type>", "Output format: pretty (default) or json", "pretty")
  .option("--no-git", "Skip git history analysis")
  .action((options: { graph: string; format: string; git: boolean }) => {
    try {
      const config = getConfig();
      const graphPath = options.graph !== DEFAULT_GRAPH_PATH
        ? options.graph
        : config.analysis?.graphPath ?? DEFAULT_GRAPH_PATH;

      const result = computeMetrics(graphPath);

      if (options.git !== false) {
        result.gitHealth = computeGitHealth() ?? undefined;
      }

      const output = options.format === "json"
        ? formatMetricsJSON(result)
        : formatMetricsPretty(result);

      console.log(output);
    } catch (err) {
      const error = err as Error;
      console.error(chalk.red(`Error: ${error.message}`));
      process.exitCode = 1;
    }
  });
