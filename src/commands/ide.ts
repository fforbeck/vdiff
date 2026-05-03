import { Command } from "commander";
import {
  writeFileSync,
  readFileSync,
  existsSync,
  unlinkSync,
  mkdirSync,
} from "fs";
import { join } from "path";
import chalk from "chalk";

const MARKER = "<!-- vdiff-ide-rule -->";

export type IDETarget = "cursor" | "windsurf" | "claude-code";

export const SUPPORTED_IDES: IDETarget[] = ["cursor", "windsurf", "claude-code"];

interface IDEConfig {
  name: string;
  filePath: (root: string) => string;
  generate: () => string;
  detect: (root: string) => boolean;
  appendMode: boolean;
}

const REVIEW_INSTRUCTIONS = `
When asked to review code, verify changes, or check code quality, use the \`vdiff\` CLI.

## IMPORTANT: Cost control

NEVER use \`--thinking-level high\` unless the user explicitly asks for "deep review" or "thorough review".
Default mode (low) is fast and cheap (~$0.01). High mode uses a stronger model and costs ~20x more.

- Commits: always use low (default)
- PRs: always use low unless the user asks for deep/thorough
- "review my changes" = low (default)
- "deep review" or "thorough review" = high (only these exact phrases)

## Commands

| Intent | Command |
|--------|---------|
| Review unstaged changes | \`vdiff analyze --format json --min low\` |
| Review staged changes | \`vdiff analyze --staged --format json --min low\` |
| Review all changes | \`vdiff analyze --all --format json --min low\` |
| Review last commit | \`vdiff analyze --commit HEAD --format json --min low\` |
| Review PR (vs base branch) | \`vdiff analyze --base main --format json --min low\` |
| Review specific path | \`vdiff analyze --path "src/**" --format json --min low\` |
| Review against spec/PRD | \`vdiff analyze --spec docs/spec.md --format json --min low\` |
| Deep review (ONLY when explicitly asked) | \`vdiff analyze --thinking-level high -f --format json --min low\` |
| Verify HIGH findings against source | \`vdiff analyze --verify --format json --min low\` |

Always use \`--format json\` to parse the structured output.

### Useful flags

- \`-f, --files\`: include full source of changed files (better accuracy, more tokens)
- \`--verify\`: cross-reference HIGH severity findings against source code (extra LLM call)
- \`--fresh\`: ignore previous review memory, start clean
- \`--strict\`: exit non-zero on caution verdict (useful in CI)

## Output structure

The JSON output contains:
- **verdict**: merge readiness (ready/caution/not_ready) + risk score + key risks
- **summary**: what changed (description, system implication, files, lines added/removed)
- **inferences**: risks with severity/confidence/category/evidence/file/lines
- **missingEvidence**: things that can't be confirmed from the diff alone
- **reviewFocus**: prioritized files/lines to look at first
- **behavioralChanges**: structural code changes (exports, signatures, error handling)
- **specAlignments**: requirement coverage (when --spec is used)
- **findingDelta**: resolved/reopened/open findings vs previous review

## Presenting results

1. Start with the verdict and risk level
2. HIGH severity inferences first, then MEDIUM, then LOW
3. Highlight missing evidence items (blind spots)
4. Mention resolved/reopened findings if delta exists
5. End with review focus as actionable next steps
6. If no findings, say so clearly

## Saving review decisions

When the user agrees with a finding or says "remember this", "save this rule",
"don't let this happen again", or similar: save it as a learned rule:

\`\`\`bash
# Global rule (applies to all diffs)
vdiff rule add "description of the rule"

# Scoped rule (only applies when matching files are in the diff)
vdiff rule add --scope "src/billing/**" "description of the rule"
\`\`\`

Examples:
- \`vdiff rule add "API routes must validate request body before processing"\`
- \`vdiff rule add --scope "src/billing/**" "Do not import from orders directly, use the event bridge"\`
- \`vdiff rule add --scope "src/db/**" "All mutations must call auditLog()"\`

When the review finding is about a specific module or directory, always use \`--scope\`.
When it's a general principle, omit the scope.

To see existing rules: \`vdiff rule list\`
To remove a rule: \`vdiff rule remove <number>\`

These rules are automatically included in future vdiff analyses.

## Trigger phrases

"review my changes", "review this", "check my code", "what could go wrong",
"review before commit", "deep review", "thorough review", "review last commit",
"review this PR", "compare against main",
"remember this rule", "save this as a rule", "don't let this happen again"
`.trim();

export const IDE_CONFIGS: Record<IDETarget, IDEConfig> = {
  cursor: {
    name: "Cursor",
    filePath: (root) => join(root, ".cursor", "rules", "vdiff-review.mdc"),
    detect: (root) => existsSync(join(root, ".cursor")),
    appendMode: false,
    generate: () =>
      `---
description: Use vdiff CLI to review code changes when asked to review, verify, or check code quality
alwaysApply: false
---

# Code Review with vdiff
${MARKER}

${REVIEW_INSTRUCTIONS}
`,
  },

  windsurf: {
    name: "Windsurf",
    filePath: (root) => join(root, ".windsurf", "rules", "vdiff-review.md"),
    detect: (root) => existsSync(join(root, ".windsurf")),
    appendMode: false,
    generate: () =>
      `---
trigger: review
---

# Code Review with vdiff
${MARKER}

${REVIEW_INSTRUCTIONS}
`,
  },

  "claude-code": {
    name: "Claude Code",
    filePath: (root) => join(root, "CLAUDE.md"),
    detect: (root) => existsSync(join(root, "CLAUDE.md")),
    appendMode: true,
    generate: () =>
      `

## Code Review with vdiff
${MARKER}

${REVIEW_INSTRUCTIONS}
`,
  },
};

function resolveTargets(ide: string | undefined): IDETarget[] {
  if (!ide || ide === "all") return [...SUPPORTED_IDES];

  const normalized = ide.toLowerCase() as IDETarget;
  if (!SUPPORTED_IDES.includes(normalized)) {
    throw new Error(
      `Unknown IDE: "${ide}". Supported: ${SUPPORTED_IDES.join(", ")}, all`
    );
  }
  return [normalized];
}

function ensureParentDir(filePath: string): void {
  const dir = filePath.substring(0, filePath.lastIndexOf("/"));
  if (dir && !existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

function isInstalled(config: IDEConfig, root: string): boolean {
  const filePath = config.filePath(root);
  if (!existsSync(filePath)) return false;
  const content = readFileSync(filePath, "utf-8");
  return content.includes(MARKER);
}

export function isInstalledForIDE(target: IDETarget, root: string): boolean {
  return isInstalled(IDE_CONFIGS[target], root);
}

export function installForIDE(target: IDETarget, root: string): void {
  const config = IDE_CONFIGS[target];
  const filePath = config.filePath(root);

  if (isInstalled(config, root)) {
    console.log(
      chalk.yellow(`  ${config.name}: already installed`),
      chalk.dim(`(${filePath})`)
    );
    return;
  }

  if (config.appendMode && existsSync(filePath)) {
    const existing = readFileSync(filePath, "utf-8");
    writeFileSync(filePath, existing + config.generate());
  } else {
    ensureParentDir(filePath);
    writeFileSync(filePath, config.generate());
  }

  console.log(
    chalk.green(`  ${config.name}: installed`),
    chalk.dim(`(${filePath})`)
  );
}

function removeForIDE(target: IDETarget, root: string): void {
  const config = IDE_CONFIGS[target];
  const filePath = config.filePath(root);

  if (!isInstalled(config, root)) {
    console.log(chalk.dim(`  ${config.name}: not installed`));
    return;
  }

  if (config.appendMode) {
    const content = readFileSync(filePath, "utf-8");
    const markerIdx = content.indexOf(`## Code Review with vdiff`);
    if (markerIdx > 0) {
      const cleaned = content.substring(0, markerIdx).trimEnd() + "\n";
      if (cleaned.trim().length === 0) {
        unlinkSync(filePath);
      } else {
        writeFileSync(filePath, cleaned);
      }
    }
  } else {
    unlinkSync(filePath);
  }

  console.log(chalk.green(`  ${config.name}: removed`));
}

function statusForIDE(target: IDETarget, root: string): void {
  const config = IDE_CONFIGS[target];
  const installed = isInstalled(config, root);

  if (installed) {
    console.log(
      chalk.green(`  ${config.name}: installed`),
      chalk.dim(`(${config.filePath(root)})`)
    );
  } else {
    console.log(chalk.dim(`  ${config.name}: not installed`));
  }
}

export const ideCommand = new Command("ide").description(
  "Install vdiff review rules for AI coding assistants"
);

ideCommand
  .command("install")
  .description("Install vdiff review rule for an IDE")
  .argument("[ide]", `IDE target: ${SUPPORTED_IDES.join(", ")}, or all`)
  .action((ide: string | undefined) => {
    try {
      const root = process.cwd();
      const targets = resolveTargets(ide);

      console.log(chalk.bold("\nInstalling vdiff review rules...\n"));

      for (const target of targets) {
        installForIDE(target, root);
      }

      console.log(
        chalk.dim(
          '\nAsk your AI assistant to "review my changes" and it will use vdiff.'
        )
      );
      console.log(chalk.dim("Remove with: vdiff ide remove\n"));
    } catch (err) {
      console.error(chalk.red((err as Error).message));
      process.exit(1);
    }
  });

ideCommand
  .command("remove")
  .description("Remove vdiff review rule from an IDE")
  .argument("[ide]", `IDE target: ${SUPPORTED_IDES.join(", ")}, or all`)
  .action((ide: string | undefined) => {
    try {
      const root = process.cwd();
      const targets = resolveTargets(ide);

      console.log(chalk.bold("\nRemoving vdiff review rules...\n"));

      for (const target of targets) {
        removeForIDE(target, root);
      }

      console.log();
    } catch (err) {
      console.error(chalk.red((err as Error).message));
      process.exit(1);
    }
  });

ideCommand
  .command("status")
  .description("Check which IDEs have vdiff review rules installed")
  .action(() => {
    try {
      const root = process.cwd();

      console.log(chalk.bold("\nvdiff IDE integration status:\n"));

      for (const target of SUPPORTED_IDES) {
        statusForIDE(target, root);
      }

      console.log();
    } catch (err) {
      console.error(chalk.red((err as Error).message));
      process.exit(1);
    }
  });
