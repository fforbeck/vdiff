import { execFile } from "child_process";
import { promisify } from "util";
import type { DiffStats } from "../output/types/facts.js";

const execFileAsync = promisify(execFile);

const SAFE_GIT_REF = /^[a-zA-Z0-9_.\/\-~^@{}]+$/;

export function assertSafeRef(ref: string): void {
  if (!SAFE_GIT_REF.test(ref)) {
    throw new Error(`Invalid git ref: "${ref}". Refs must only contain alphanumeric characters, '.', '/', '-', '_', '~', '^', '@', '{', '}'.`);
  }
}

export interface GetDiffOptions {
  staged?: boolean;
  commit?: string;
  all?: boolean;
  base?: string;
}

async function getMergeBase(base: string): Promise<string> {
  assertSafeRef(base);
  try {
    const { stdout } = await execFileAsync("git", ["merge-base", base, "HEAD"]);
    return stdout.trim();
  } catch {
    throw new Error(
      `Cannot find merge-base for '${base}'. Make sure the branch exists and you have a common ancestor.`
    );
  }
}

async function hasStagedChanges(): Promise<boolean> {
  try {
    await execFileAsync("git", ["diff", "--staged", "--quiet"]);
    return false;
  } catch {
    return true;
  }
}

export type ResolvedDiffMode = "staged" | "unstaged" | "commit" | "all" | "branch";

export interface GetDiffResult {
  diff: string;
  resolvedMode: ResolvedDiffMode;
  unstagedCount?: number;
}

async function countUnstagedFiles(): Promise<number> {
  try {
    const { stdout } = await execFileAsync("git", ["diff", "--name-only"]);
    return stdout.trim() ? stdout.trim().split("\n").length : 0;
  } catch {
    return 0;
  }
}

export async function getDiff(options: GetDiffOptions): Promise<GetDiffResult> {
  let args: string[];
  let resolvedMode: ResolvedDiffMode;
  let unstagedCount: number | undefined;

  if (options.base) {
    const mergeBase = await getMergeBase(options.base);
    args = ["diff", `${mergeBase}..HEAD`];
    resolvedMode = "branch";
  } else if (options.commit) {
    assertSafeRef(options.commit);
    args = ["show", options.commit, "--format="];
    resolvedMode = "commit";
  } else if (options.all) {
    args = ["diff", "HEAD"];
    resolvedMode = "all";
  } else if (options.staged) {
    args = ["diff", "--staged"];
    resolvedMode = "staged";
  } else {
    const staged = await hasStagedChanges();
    if (staged) {
      args = ["diff", "--staged"];
      resolvedMode = "staged";
      unstagedCount = await countUnstagedFiles();
    } else {
      args = ["diff"];
      resolvedMode = "unstaged";
    }
  }

  try {
    const { stdout } = await execFileAsync("git", args);
    return { diff: stdout, resolvedMode, unstagedCount };
  } catch (error) {
    const err = error as Error & { stderr?: string };
    throw new Error(`Failed to get diff: ${err.stderr || err.message}`);
  }
}

export function parseDiffStats(diff: string): DiffStats {
  const lines = diff.split("\n");
  const files = new Set<string>();
  let linesAdded = 0;
  let linesRemoved = 0;

  for (const line of lines) {
    if (line.startsWith("diff --git")) {
      const match = line.match(/diff --git a\/(.*) b\/(.*)/);
      if (match) {
        files.add(match[2]);
      }
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      linesAdded++;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      linesRemoved++;
    }
  }

  return {
    filesChanged: files.size,
    linesAdded,
    linesRemoved,
    files: Array.from(files),
  };
}

export interface DiffHunk {
  file: string;
  startLine: number;
  endLine: number;
  content: string;
  additions: string[];
  deletions: string[];
}

export function parseDiffHunks(diff: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  const lines = diff.split("\n");
  
  let currentFile = "";
  let currentHunk: DiffHunk | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith("diff --git")) {
      const match = line.match(/diff --git a\/(.*) b\/(.*)/);
      if (match) {
        currentFile = match[2];
      }
      continue;
    }

    if (line.startsWith("@@")) {
      if (currentHunk) {
        hunks.push(currentHunk);
      }

      const hunkMatch = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
      if (hunkMatch) {
        const startLine = parseInt(hunkMatch[2], 10);
        const lineCount = hunkMatch[3] ? parseInt(hunkMatch[3], 10) : 1;
        
        currentHunk = {
          file: currentFile,
          startLine,
          endLine: startLine + lineCount - 1,
          content: "",
          additions: [],
          deletions: [],
        };
      }
      continue;
    }

    if (currentHunk) {
      currentHunk.content += line + "\n";

      if (line.startsWith("+") && !line.startsWith("+++")) {
        currentHunk.additions.push(line.slice(1));
      } else if (line.startsWith("-") && !line.startsWith("---")) {
        currentHunk.deletions.push(line.slice(1));
      }
    }
  }

  if (currentHunk) {
    hunks.push(currentHunk);
  }

  return hunks;
}

export function formatDiffForLLM(diff: string): string {
  const stats = parseDiffStats(diff);
  const hunks = parseDiffHunks(diff);

  let formatted = `## Diff Summary\n`;
  formatted += `Files changed: ${stats.filesChanged}\n`;
  formatted += `Lines added: ${stats.linesAdded}\n`;
  formatted += `Lines removed: ${stats.linesRemoved}\n`;
  formatted += `Files: ${stats.files.join(", ")}\n\n`;

  formatted += `## Changes\n\n`;

  for (const hunk of hunks) {
    formatted += `### ${hunk.file} (lines ${hunk.startLine}-${hunk.endLine})\n`;
    formatted += "```diff\n";
    formatted += hunk.content;
    formatted += "```\n\n";
  }

  return formatted;
}
