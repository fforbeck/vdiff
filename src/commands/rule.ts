import { Command } from "commander";
import {
  writeFileSync,
  readFileSync,
  existsSync,
  mkdirSync,
} from "fs";
import { join } from "path";
import chalk from "chalk";

const RULES_DIR = ".vdiff/rules";
const LEARNED_FILE = "learned.md";
const HEADER = `# Learned Rules\n\n`;

function getRulesDir(): string {
  return join(process.cwd(), RULES_DIR);
}

function getLearnedPath(): string {
  return join(getRulesDir(), LEARNED_FILE);
}

function ensureRulesDir(): void {
  const dir = getRulesDir();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

export interface ParsedRule {
  index: number;
  text: string;
  scope: string | null;
  date: string;
}

function formatRule(rule: ParsedRule): string {
  const scopePart = rule.scope ? `[${rule.scope}] ` : "";
  return `- ${scopePart}${rule.text} [${rule.date}]`;
}

export function loadLearnedRules(): ParsedRule[] {
  const filePath = getLearnedPath();
  if (!existsSync(filePath)) return [];

  const content = readFileSync(filePath, "utf-8");
  const rules: ParsedRule[] = [];
  const lines = content.split("\n");

  let index = 1;
  for (const line of lines) {
    // Match: - [scope/pattern] rule text [2026-04-19]
    const scopedMatch = line.match(
      /^- \[([^\]]+)\]\s+(.+?)\s+\[(\d{4}-\d{2}-\d{2})\]$/
    );
    if (scopedMatch) {
      rules.push({
        index,
        scope: scopedMatch[1],
        text: scopedMatch[2].trim(),
        date: scopedMatch[3],
      });
      index++;
      continue;
    }

    // Match: - rule text [2026-04-19]  (no scope)
    const globalMatch = line.match(/^- (.+?)\s+\[(\d{4}-\d{2}-\d{2})\]$/);
    if (globalMatch) {
      // Avoid re-matching scoped lines
      if (!globalMatch[1].startsWith("[")) {
        rules.push({
          index,
          scope: null,
          text: globalMatch[1].trim(),
          date: globalMatch[2],
        });
        index++;
      }
    }
  }

  return rules;
}

function saveRules(rules: ParsedRule[]): void {
  ensureRulesDir();
  let content = HEADER;
  for (const rule of rules) {
    content += formatRule(rule) + "\n";
  }
  writeFileSync(getLearnedPath(), content);
}

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

export const ruleCommand = new Command("rule").description(
  "Manage learned review rules (.vdiff/rules/)"
);

ruleCommand
  .command("add")
  .description("Add a learned rule from a review decision")
  .option("-s, --scope <glob>", "File pattern this rule applies to (e.g. src/billing/**)")
  .argument("<text...>", "The rule text")
  .action((textParts: string[], options: { scope?: string }) => {
    const text = textParts.join(" ").trim();
    if (!text) {
      console.error(chalk.red("Rule text cannot be empty."));
      process.exit(1);
    }

    const scope = options.scope?.trim() || null;
    const rules = loadLearnedRules();

    const duplicate = rules.find(
      (r) =>
        r.text.toLowerCase() === text.toLowerCase() &&
        r.scope === scope
    );
    if (duplicate) {
      console.log(chalk.yellow(`\nRule already exists (#${duplicate.index}):`));
      if (duplicate.scope) console.log(chalk.dim(`  scope: ${duplicate.scope}`));
      console.log(chalk.dim(`  ${duplicate.text}\n`));
      return;
    }

    rules.push({
      index: rules.length + 1,
      text,
      scope,
      date: todayISO(),
    });
    saveRules(rules);

    console.log(chalk.green(`\nRule added (#${rules.length}):`));
    if (scope) console.log(chalk.dim(`  scope: ${scope}`));
    console.log(chalk.dim(`  ${text}`));
    console.log(
      chalk.dim(`\nThis rule will be included in future vdiff analyses.\n`)
    );
  });

ruleCommand
  .command("list")
  .description("List all learned rules")
  .action(() => {
    const rules = loadLearnedRules();

    if (rules.length === 0) {
      console.log(chalk.dim("\nNo learned rules yet."));
      console.log(chalk.dim('Add one with: vdiff rule add "your rule here"\n'));
      return;
    }

    console.log(chalk.bold(`\nLearned rules (${rules.length}):\n`));

    for (const rule of rules) {
      const scopeTag = rule.scope
        ? chalk.cyan(` [${rule.scope}]`)
        : chalk.dim(" [global]");
      console.log(
        `  ${chalk.dim(`#${rule.index}`)}${scopeTag} ${rule.text}`,
        chalk.dim(`[${rule.date}]`)
      );
    }

    console.log(chalk.dim(`\nStored in: ${getLearnedPath()}\n`));
  });

ruleCommand
  .command("remove")
  .description("Remove a learned rule by number")
  .argument("<number>", "Rule number to remove (from `vdiff rule list`)")
  .action((numStr: string) => {
    const num = parseInt(numStr, 10);
    if (isNaN(num) || num < 1) {
      console.error(chalk.red("Provide a valid rule number."));
      console.error(chalk.dim("See rule numbers with: vdiff rule list"));
      process.exit(1);
    }

    const rules = loadLearnedRules();
    if (num > rules.length) {
      console.error(
        chalk.red(`Rule #${num} not found. You have ${rules.length} rule(s).`)
      );
      process.exit(1);
    }

    const removed = rules.splice(num - 1, 1)[0];
    saveRules(rules);

    console.log(chalk.green(`\nRemoved rule #${num}:`));
    console.log(chalk.dim(`  ${removed.text}\n`));
  });

ruleCommand
  .command("clear")
  .description("Remove all learned rules")
  .action(() => {
    const rules = loadLearnedRules();

    if (rules.length === 0) {
      console.log(chalk.dim("\nNo learned rules to clear.\n"));
      return;
    }

    saveRules([]);
    console.log(chalk.green(`\nCleared ${rules.length} learned rule(s).\n`));
  });
