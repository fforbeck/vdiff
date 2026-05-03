import { execSync } from "child_process";

const GIT_TIMEOUT_MS = 10_000;

/**
 * Returns the absolute path to the git repository root containing `cwd`,
 * or `null` if `cwd` is not inside a git work tree.
 */
export function getGitRepoRoot(cwd: string): string | null {
  try {
    const out = execSync("git rev-parse --show-toplevel", {
      encoding: "utf-8",
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: GIT_TIMEOUT_MS,
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}
