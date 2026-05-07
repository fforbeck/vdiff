import { existsSync } from "fs";
import { join } from "path";
import { Command } from "commander";
import chalk from "chalk";
import { checkbox, confirm, password, select } from "@inquirer/prompts";
import { createLLMClient, detectProvider } from "../llm/client.js";
import type { LLMProvider } from "../llm/types.js";
import { getConfig, setConfigValue } from "../config/store.js";
import {
  getDefaultModel,
  getHighModel,
  listModelsFiltered,
} from "../llm/models.js";
import {
  IDE_CONFIGS,
  SUPPORTED_IDES,
  installForIDE,
  type IDETarget,
} from "./ide.js";
import {
  checkGraphify,
  getDefaultGraphFilePath,
  printInstallGuide,
  runGraphInit,
} from "./graph.js";
import { getGitRepoRoot } from "../util/git.js";
import { recordUsage, resolveUsageSource } from "../infra/telemetry.js";

declare const VDIFF_VERSION: string;

function maskKeyHint(key: string): string {
  if (key.length <= 12) return "********";
  return `${key.slice(0, 7)}...${key.slice(-4)}`;
}

function formatCtx(n: number): string {
  if (n >= 1_000_000) return `${n / 1_000_000}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}K`;
  return String(n);
}

/** Pretty-print recommended models before the confirm prompt. */
function printRecommendedModelsSection(lowId: string, highId: string): void {
  const w = 52;
  console.log();
  console.log(chalk.bold("  Recommended models"));
  console.log(chalk.dim("  " + "─".repeat(w)));
  console.log();
  console.log(chalk.cyan.bold("  Quick analysis"));
  console.log(chalk.dim("    Default reviews - fast / lower cost"));
  console.log(chalk.white(`    ${lowId}`));
  console.log();
  console.log(chalk.cyan.bold("  In-depth analysis"));
  console.log(chalk.dim("    Use with ") + chalk.dim.italic("--thinking-level high"));
  console.log(chalk.white(`    ${highId}`));
  console.log();
  console.log(chalk.dim("  " + "─".repeat(w)));
  console.log();
}

async function validateApiKey(
  provider: LLMProvider,
  apiKey: string
): Promise<boolean> {
  try {
    const client = createLLMClient({
      provider,
      apiKey,
      model: getDefaultModel(provider),
    });
    await client.complete({
      messages: [{ role: "user", content: "Reply with exactly: OK" }],
      maxTokens: 48,
      temperature: 0,
    });
    return true;
  } catch {
    return false;
  }
}

function detectIdes(root: string): IDETarget[] {
  return SUPPORTED_IDES.filter((id) => IDE_CONFIGS[id].detect(root));
}

function saveGlobalLlm(
  provider: LLMProvider,
  apiKey: string,
  model: string,
  highModel: string
): void {
  setConfigValue("llm.provider", provider, true);
  setConfigValue("llm.apiKey", apiKey, true);
  setConfigValue("llm.model", model, true);
  setConfigValue("llm.highModel", highModel, true);
}

export const initCommand = new Command("init")
  .description("Interactive setup: LLM, IDE rules, knowledge graph")
  .option("--non-interactive", "Skip prompts (requires --key)")
  .option("--skip-graph", "Skip graph check/build (use only when Graphify cannot run here yet; run `vdiff graph init` after)")
  .option("--provider <name>", "anthropic or openai")
  .option("--key <apiKey>", "API key")
  .addHelpText(
    "after",
    `
Examples:
  $ vdiff init --non-interactive --key "$ANTHROPIC_API_KEY"

  If Graphify/Python is not installed in this environment yet, finish API setup only and build the graph later:
  $ vdiff init --non-interactive --key "$ANTHROPIC_API_KEY" --skip-graph --provider anthropic
  $ vdiff graph init

The graph improves analysis; use --skip-graph only as a temporary escape hatch, not as the default flow.
`,
  )
  .action(
    async (opts: {
      nonInteractive?: boolean;
      skipGraph?: boolean;
      provider?: string;
      key?: string;
    }) => {
      try {
        const root = process.cwd();
        const interactive = !opts.nonInteractive;

        console.log(chalk.bold.cyan("\n  vdiff setup\n"));

        const existing = getConfig().llm;

        let provider: LLMProvider;
        let apiKey: string;
        let modelLow: string;
        let modelHigh: string;

        if (!interactive) {
          const key = opts.key ?? "";
          if (!key) {
            console.error(chalk.red("--key is required with --non-interactive"));
            process.exit(1);
            return;
          }
          if (opts.provider) {
            const p = opts.provider.toLowerCase();
            if (p !== "anthropic" && p !== "openai") {
              console.error(
                chalk.red("--provider must be anthropic or openai")
              );
              process.exit(1);
              return;
            }
            provider = p as LLMProvider;
          } else {
            provider = detectProvider(key);
          }
          apiKey = key;
          modelLow = getDefaultModel(provider);
          modelHigh = getHighModel(provider);

          const okKey = await validateApiKey(provider, apiKey);
          if (!okKey) {
            console.error(chalk.red("API key validation failed."));
            process.exit(1);
            return;
          }
          saveGlobalLlm(provider, apiKey, modelLow, modelHigh);
          console.log(chalk.green("  Saved ~/.vdiff/config.json\n"));
        } else {
          provider = await select({
            message: "LLM provider",
            choices: [
              { name: "Anthropic", value: "anthropic" as const },
              { name: "OpenAI", value: "openai" as const },
            ],
            default: existing?.provider ?? "anthropic",
          });

          const hint =
            existing?.apiKey && existing.provider === provider
              ? ` (leave empty to keep ${maskKeyHint(existing.apiKey)})`
              : "";
          const rawKey = await password({
            message: `API key${hint}`,
            mask: "*",
          });

          apiKey =
            rawKey.trim() ||
            (existing?.provider === provider ? existing.apiKey ?? "" : "");

          if (!apiKey) {
            console.error(chalk.red("API key is required."));
            process.exit(1);
            return;
          }

          let validated = await validateApiKey(provider, apiKey);
          while (!validated) {
            const retry = await confirm({
              message: "Key validation failed. Try again?",
              default: true,
            });
            if (!retry) {
              console.error(chalk.red("Setup aborted."));
              process.exit(1);
              return;
            }
            const again = await password({ message: "API key", mask: "*" });
            apiKey = again.trim();
            if (!apiKey) continue;
            validated = await validateApiKey(provider, apiKey);
          }

          const lowId = getDefaultModel(provider);
          const highId = getHighModel(provider);
          printRecommendedModelsSection(lowId, highId);
          const useDefaults = await confirm({
            message: "Use this recommended pairing?",
            default: true,
          });

          if (useDefaults) {
            modelLow = lowId;
            modelHigh = highId;
          } else {
            const lowChoices = listModelsFiltered(provider).map((m) => ({
              name: `${m.name} (${m.id}) - ${formatCtx(m.contextWindow)} ctx`,
              value: m.id,
            }));
            modelLow = await select({
              message: "Quick analysis model (default / most reviews)",
              choices: lowChoices,
              default: lowId,
            });
            modelHigh = await select({
              message: "In-depth analysis model (--thinking-level high)",
              choices: lowChoices,
              default: highId,
            });
          }

          saveGlobalLlm(provider, apiKey, modelLow, modelHigh);
          console.log(chalk.green("\n  Saved ~/.vdiff/config.json\n"));

          setConfigValue("analytics.enabled", "true", true);
          console.log(chalk.dim("  Anonymous analytics enabled (run counts, model, quality scores)."));
          console.log(chalk.dim("  No code, diffs, or API keys are sent."));
          console.log(chalk.dim("  Opt out anytime: vdiff config set -g analytics.enabled false\n"));

          const detected = detectIdes(root);
          if (detected.length > 0) {
            const pick = await checkbox({
              message: "Install IDE integration (review rules)",
              choices: detected.map((id) => ({
                name: IDE_CONFIGS[id].name,
                value: id,
                checked: true,
              })),
            });
            for (const id of pick) {
              installForIDE(id, root);
            }
            console.log();
          } else {
            console.log(
              chalk.dim(
                "  No Cursor / Windsurf / Claude Code markers in this folder - run `vdiff ide install` anytime.\n"
              )
            );
          }
        }

        let graphTelemetryFlag: "graph-skipped" | "graph-existing" | "graph-built" =
          "graph-built";

        if (opts.skipGraph) {
          graphTelemetryFlag = "graph-skipped";
          console.log(
            chalk.dim(
              "  Skipped knowledge graph (--skip-graph). Run `vdiff graph init` when ready.\n",
            ),
          );
        } else {
          const gitTop = getGitRepoRoot(root);
          let graphRoot = gitTop ?? root;

          if (interactive && gitTop && gitTop !== root) {
            console.log();
            console.log(chalk.dim("  Knowledge graph: which folder to index?"));
            console.log(chalk.dim(`    Git repository root:  ${gitTop}`));
            console.log(chalk.dim(`    Your shell is here:   ${root}`));
            console.log();
            const useWholeRepo = await confirm({
              message:
                "Index the whole repository for the graph? (Best for monorepos: impact spans packages.)",
              default: true,
            });
            graphRoot = useWholeRepo ? gitTop : root;
            console.log(
              chalk.dim(
                `\n  Graph output: ${join(graphRoot, "graphify-out", "graph.json")}\n`,
              ),
            );
          } else if (!gitTop) {
            console.log(
              chalk.dim(
                "\n  No git repository detected here - graph will use this folder only.\n",
              ),
            );
          }

          const graphPath = getDefaultGraphFilePath(graphRoot);
          const graphExisted = existsSync(graphPath);
          if (graphExisted) {
            console.log(`${chalk.green("✔")} Knowledge graph ${chalk.cyan("found")}`);
            console.log(chalk.dim(`  ${graphPath}`));
            console.log();
            graphTelemetryFlag = "graph-existing";
          } else if (!checkGraphify()) {
            printInstallGuide();
            console.error(
              chalk.red("\nInstall Graphify, then run `vdiff init` again (or `vdiff graph init`).\n"),
            );
            process.exit(1);
            return;
          } else {
            const ok = await runGraphInit(".", { cwd: graphRoot });
            if (!ok) {
              console.error(
                chalk.red("\nGraph init failed. Fix issues above, then run `vdiff graph init`.\n"),
              );
              process.exit(1);
              return;
            }
            graphTelemetryFlag = "graph-built";
          }
        }

        console.log(
          chalk.bold.green("\n  Ready!") +
            chalk.dim(" Run `vdiff` in a git repo to analyze changes.\n"),
        );

        const version =
          typeof VDIFF_VERSION !== "undefined" ? VDIFF_VERSION : "0.0.0-dev";
        await recordUsage({
          command: "init",
          version,
          plan: "oss",
          source: resolveUsageSource(),
          provider,
          model: modelLow,
          flags: [
            interactive ? "interactive" : "non-interactive",
            graphTelemetryFlag,
          ].join(","),
          exitCode: 0,
        }).catch(() => {});
      } catch (e) {
        const err = e as Error & { name?: string };
        if (err.name === "ExitPromptError") {
          process.exit(130);
          return;
        }
        console.error(chalk.red(err.message));
        process.exit(1);
      }
    }
  );
