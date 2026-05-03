import { Command } from "commander";
import chalk from "chalk";
import { getConfig } from "../config/store.js";
import type { LLMProvider } from "../llm/types.js";
import {
  getDefaultModel,
  getHighModel,
  listModelsFiltered,
  type ModelEntry,
} from "../llm/models.js";

function formatCtx(n: number): string {
  if (n >= 1_000_000) return `${n / 1_000_000}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}K`;
  return String(n);
}

function tagsFor(m: ModelEntry, curLow?: string, curHigh?: string): string {
  const parts: string[] = [];
  if (getDefaultModel(m.provider) === m.id) parts.push("default low");
  if (getHighModel(m.provider) === m.id) parts.push("default high");
  if (m.id === curLow) parts.push("config low");
  if (m.id === curHigh) parts.push("config high");
  return parts.length ? chalk.dim(` (${parts.join(", ")})`) : "";
}

export const modelsCommand = new Command("models")
  .description("List curated LLM models for vdiff")
  .option("--provider <name>", "Filter by provider: anthropic or openai")
  .action((opts: { provider?: string }) => {
    let filter: LLMProvider | undefined;
    if (opts.provider) {
      const p = opts.provider.toLowerCase();
      if (p !== "anthropic" && p !== "openai") {
        console.error(chalk.red(`Unknown provider: ${opts.provider} (use anthropic or openai)`));
        process.exitCode = 1;
        return;
      }
      filter = p as LLMProvider;
    }

    const cfg = getConfig();
    const curLow = cfg.llm?.model;
    const curHigh = cfg.llm?.highModel;

    const rows = listModelsFiltered(filter);

    console.log(chalk.bold("\n  Curated models\n"));
    for (const m of rows) {
      const star =
        m.id === curLow || m.id === curHigh ? chalk.green("* ") : "  ";
      console.log(
        `${star}${chalk.bold(m.provider.padEnd(10))} ${m.name.padEnd(22)} ${formatCtx(m.contextWindow).padStart(5)} ctx  ${m.costTier.padEnd(6)} ${m.recommendedLevel.padEnd(6)}${tagsFor(m, curLow, curHigh)}`
      );
      console.log(chalk.dim(`      ${m.id}`));
    }
    console.log(
      chalk.dim(
        "\n  * appears next to models referenced in merged config (global + local).\n"
      )
    );
  });
