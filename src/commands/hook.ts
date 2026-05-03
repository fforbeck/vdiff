import { Command } from "commander";
import { writeFileSync, readFileSync, existsSync, unlinkSync, chmodSync } from "fs";
import { execSync } from "child_process";
import { join } from "path";
import chalk from "chalk";
import { getConfig } from "../config/store.js";

const HOOK_MARKER = "# vdiff-hook-v2";
const HOOK_MARKER_V1 = "# vdiff-hook";

function getGitRoot(): string {
  try {
    return execSync("git rev-parse --show-toplevel", { encoding: "utf-8" }).trim();
  } catch {
    throw new Error("Not a git repository. Run this from inside a git project.");
  }
}

function getHookPath(): string {
  const gitRoot = getGitRoot();
  return join(gitRoot, ".git", "hooks", "pre-commit");
}

function generateHookScript(blockOn: string[]): string {
  const blockSeveritiesSpaced = blockOn.join(" ");
  const blockLabel = blockOn.length > 0 ? blockOn.join(", ") : "none";

  if (blockOn.length === 0) {
    return `#!/bin/sh
${HOOK_MARKER}
# vdiff pre-commit hook - informational only (no blocking configured).
# Installed by: vdiff hook install
# Remove with:  vdiff hook remove
# To enable blocking: vdiff config set hook.blockOn '["high"]'

if ! command -v vdiff >/dev/null 2>&1; then
  echo "vdiff: command not found, skipping pre-commit analysis"
  exit 0
fi

echo ""
vdiff --staged --no-feedback
exit 0
`;
  }

  return `#!/bin/sh
${HOOK_MARKER}
# vdiff pre-commit hook - blocks on: ${blockLabel}
# Installed by: vdiff hook install
# Remove with:  vdiff hook remove
# Bypass with:  git commit --no-verify
# Configure:    vdiff config set hook.blockOn '["high"]'

if ! command -v vdiff >/dev/null 2>&1; then
  echo "vdiff: command not found, skipping pre-commit analysis"
  exit 0
fi

echo ""

VDIFF_OUTPUT=$(vdiff --staged --format json --no-feedback 2>/dev/null)
VDIFF_EXIT=$?

if [ $VDIFF_EXIT -ne 0 ] && [ -z "$VDIFF_OUTPUT" ]; then
  echo "vdiff: analysis failed, allowing commit"
  exit 0
fi

# Check verdict
VERDICT=$(echo "$VDIFF_OUTPUT" | grep -o '"mergeReady":"[^"]*"' | head -1 | cut -d'"' -f4)

# Count findings by severity
BLOCK_COUNT=0
for SEV in ${blockSeveritiesSpaced}; do
  COUNT=$(echo "$VDIFF_OUTPUT" | grep -o '"severity":"'$SEV'"' | wc -l)
  BLOCK_COUNT=$((BLOCK_COUNT + COUNT))
done

# Show pretty output for the developer
vdiff --staged --no-feedback

if [ "$BLOCK_COUNT" -gt 0 ]; then
  echo ""
  echo "  ✖ Commit blocked: $BLOCK_COUNT finding(s) at severity [${blockLabel}]"
  echo "  Fix the issues above, or bypass with: git commit --no-verify"
  echo ""
  exit 1
fi

exit 0
`;
}

export const hookCommand = new Command("hook")
  .description("Manage git hook integration");

hookCommand
  .command("install")
  .description("Install vdiff as a git pre-commit hook")
  .option("--block-on <severities>", "Comma-separated severities to block on (e.g. high,medium)")
  .action((options: { blockOn?: string }) => {
    const hookPath = getHookPath();
    const config = getConfig();

    let blockOn: string[] = [];
    if (options.blockOn) {
      if (options.blockOn === "none") {
        blockOn = [];
      } else {
        blockOn = options.blockOn.split(",").map(s => s.trim().toLowerCase())
          .filter(s => ["high", "medium", "low"].includes(s));
      }
    } else if (config.hook?.blockOn && config.hook.blockOn.length > 0) {
      blockOn = config.hook.blockOn;
    } else {
      blockOn = ["high"];
    }

    if (existsSync(hookPath)) {
      const existing = readFileSync(hookPath, "utf-8");
      if (existing.includes(HOOK_MARKER) || existing.includes(HOOK_MARKER_V1)) {
        writeFileSync(hookPath, generateHookScript(blockOn));
        chmodSync(hookPath, 0o755);
        if (blockOn.length > 0) {
          console.log(chalk.green(`Updated vdiff pre-commit hook. Blocking on: ${blockOn.join(", ")}`));
        } else {
          console.log(chalk.green("Updated vdiff pre-commit hook (informational, no blocking)."));
        }
        console.log(chalk.dim(`  ${hookPath}`));
        return;
      }
      console.error(chalk.red("A pre-commit hook already exists and was not created by vdiff."));
      console.error(chalk.dim(`  ${hookPath}`));
      console.error(chalk.dim("\nTo avoid overwriting it, add vdiff manually to your existing hook:"));
      console.error(chalk.dim("  vdiff --staged"));
      return;
    }

    writeFileSync(hookPath, generateHookScript(blockOn));
    chmodSync(hookPath, 0o755);

    if (blockOn.length > 0) {
      console.log(chalk.green(`Installed vdiff pre-commit hook. Blocking on: ${blockOn.join(", ")}`));
      console.log(chalk.dim("\nCommits with findings at those severities will be rejected."));
      console.log(chalk.dim("Bypass with: git commit --no-verify"));
    } else {
      console.log(chalk.green("Installed vdiff pre-commit hook (informational, no blocking)."));
    }
    console.log(chalk.dim(`\n  ${hookPath}`));
    console.log(chalk.dim("Remove with: vdiff hook remove"));
  });

hookCommand
  .command("remove")
  .description("Remove the vdiff pre-commit hook")
  .action(() => {
    const hookPath = getHookPath();

    if (!existsSync(hookPath)) {
      console.log(chalk.yellow("No pre-commit hook found."));
      return;
    }

    const content = readFileSync(hookPath, "utf-8");
    if (!content.includes(HOOK_MARKER) && !content.includes(HOOK_MARKER_V1)) {
      console.error(chalk.red("Pre-commit hook exists but was not created by vdiff. Not removing."));
      console.error(chalk.dim(`  ${hookPath}`));
      return;
    }

    unlinkSync(hookPath);
    console.log(chalk.green("Removed vdiff pre-commit hook."));
  });

hookCommand
  .command("status")
  .description("Check if the vdiff pre-commit hook is installed")
  .action(() => {
    try {
      const hookPath = getHookPath();
      const config = getConfig();

      if (!existsSync(hookPath)) {
        console.log(chalk.dim("Not installed."));
        console.log(chalk.dim("Run: vdiff hook install"));
        return;
      }

      const content = readFileSync(hookPath, "utf-8");
      if (content.includes(HOOK_MARKER) || content.includes(HOOK_MARKER_V1)) {
        console.log(chalk.green("Installed."));
        console.log(chalk.dim(`  ${hookPath}`));

        const blockOn = config.hook?.blockOn;
        if (blockOn && blockOn.length > 0) {
          console.log(chalk.dim(`  Blocking on: ${blockOn.join(", ")}`));
        } else {
          const hasV2Block = content.includes("BLOCK_COUNT");
          if (hasV2Block) {
            console.log(chalk.dim("  Blocking (configured in hook script)"));
          } else {
            console.log(chalk.dim("  Informational only (no blocking)"));
            console.log(chalk.dim("  Enable: vdiff hook install --block-on high"));
          }
        }
      } else {
        console.log(chalk.yellow("A pre-commit hook exists but is not managed by vdiff."));
      }
    } catch (err) {
      console.error(chalk.red((err as Error).message));
    }
  });
