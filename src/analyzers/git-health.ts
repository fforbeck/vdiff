import { execFileSync } from "child_process";
import { existsSync, statSync } from "fs";
import { resolve } from "path";

export interface GitChurnEntry {
  file: string;
  commits: number;
  authors: number;
}

export interface BusFactorEntry {
  file: string;
  author: string;
  commits: number;
}

export interface GitHealthResult {
  churn: GitChurnEntry[];
  busFactor: BusFactorEntry[];
  velocity: { commitsLast30d: number; perWeek: number };
}

function validateCwd(cwd?: string): string | undefined {
  if (!cwd) return undefined;
  const abs = resolve(cwd);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) return undefined;
  return abs;
}

function isGitRepo(cwd?: string): boolean {
  try {
    execFileSync("git", ["rev-parse", "--git-dir"], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });
    return true;
  } catch {
    return false;
  }
}

function parseChurnLog(cwd?: string): {
  churn: GitChurnEntry[];
  busFactor: BusFactorEntry[];
} {
  let raw: string;
  try {
    raw = execFileSync(
      "git",
      ["log", "--since=90 days ago", "--format=COMMIT:%ae", "--name-only"],
      { cwd, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 10 * 1024 * 1024 },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("maxBuffer")) {
      console.error("⚠ Git history too large for churn analysis (>10MB). Skipping git health.");
    }
    return { churn: [], busFactor: [] };
  }

  const fileAuthors = new Map<string, Set<string>>();
  const fileCount = new Map<string, number>();
  let currentAuthor = "";

  for (const line of raw.split("\n")) {
    if (line.startsWith("COMMIT:")) {
      currentAuthor = line.slice(7).trim();
    } else if (line.trim() && currentAuthor) {
      const file = line.trim();
      if (!fileAuthors.has(file)) fileAuthors.set(file, new Set());
      fileAuthors.get(file)!.add(currentAuthor);
      fileCount.set(file, (fileCount.get(file) ?? 0) + 1);
    }
  }

  const churn = [...fileCount.entries()]
    .map(([file, commits]) => ({
      file,
      commits,
      authors: fileAuthors.get(file)?.size ?? 0,
    }))
    .sort((a, b) => b.commits - a.commits)
    .slice(0, 10);

  const busFactor = [...fileAuthors.entries()]
    .filter(([, authors]) => authors.size === 1)
    .filter(([file]) => (fileCount.get(file) ?? 0) >= 3)
    .map(([file, authors]) => ({
      file,
      author: [...authors][0],
      commits: fileCount.get(file) ?? 0,
    }))
    .sort((a, b) => b.commits - a.commits)
    .slice(0, 5);

  return { churn, busFactor };
}

function computeVelocity(cwd?: string): { commitsLast30d: number; perWeek: number } {
  try {
    const raw = execFileSync(
      "git",
      ["rev-list", "--count", "--since=30 days ago", "HEAD"],
      { cwd, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
    );
    const count = parseInt(raw.trim(), 10) || 0;
    return { commitsLast30d: count, perWeek: Math.round((count / 30) * 7) };
  } catch {
    return { commitsLast30d: 0, perWeek: 0 };
  }
}

/**
 * Git health signals are optional enrichment for `vdiff metrics`.
 * Failures in git commands are intentionally silenced — when git data is
 * unavailable (permissions, shallow clone, missing history) the metrics
 * report simply omits the GIT HEALTH section rather than failing the run.
 */
export function computeGitHealth(cwd?: string): GitHealthResult | null {
  const safeCwd = validateCwd(cwd);
  if (cwd && !safeCwd) return null;

  if (!isGitRepo(safeCwd)) return null;

  const { churn, busFactor } = parseChurnLog(safeCwd);
  const velocity = computeVelocity(safeCwd);

  return { churn, busFactor, velocity };
}
