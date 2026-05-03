import { Command } from "commander";
import { execSync, spawn } from "child_process";
import { existsSync, readFileSync, statSync } from "fs";
import { join, resolve } from "path";
import chalk from "chalk";
import { getConfig, setConfigValue } from "../config/store.js";

const DEFAULT_GRAPH_DIR = "graphify-out";
const DEFAULT_GRAPH_FILE = "graph.json";
const SPAWN_TIMEOUT_MS = 120_000; // 2 minutes max for graphify operations
const EXEC_TIMEOUT_MS = 10_000;   // 10 seconds for quick checks (--help, --version)

function getGraphPath(): string {
  const config = getConfig();
  return config.analysis?.graphPath ?? join(DEFAULT_GRAPH_DIR, DEFAULT_GRAPH_FILE);
}

function checkPython(): { ok: boolean; version?: string } {
  try {
    const result = execSync("python3 --version", { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: EXEC_TIMEOUT_MS });
    const match = result.match(/Python (\d+\.\d+)/);
    if (match) {
      const [major, minor] = match[1].split(".").map(Number);
      if (major >= 3 && minor >= 10) {
        return { ok: true, version: match[1] };
      }
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

export function checkGraphify(): boolean {
  const cmd = findGraphifyCmd();
  try {
    execSync([...cmd, "--help"].join(" "), { stdio: ["pipe", "pipe", "pipe"], timeout: EXEC_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
}

export function printInstallGuide(): void {
  const python = checkPython();

  console.error(chalk.red("\nGraphify not found.\n"));

  if (!python.ok) {
    console.error(chalk.bold("Step 1: Install Python 3.10+"));
    console.error(chalk.dim("  https://www.python.org/downloads/\n"));
    console.error(chalk.bold("Step 2: Install Graphify"));
  } else {
    console.error(chalk.bold("Install Graphify:"));
  }
  console.error(chalk.dim("  pip install graphifyy\n"));
  console.error(chalk.dim("More info: https://graphify.net\n"));
}

function findGraphifyCmd(): string[] {
  const cwd = process.cwd();
  const candidates = [
    ["graphify"],
    [join(cwd, ".venv", "bin", "graphify")],
    [join(cwd, "..", ".venv", "bin", "graphify")],
    ["python3", "-m", "graphify"],
    [join(cwd, ".venv", "bin", "python3"), "-m", "graphify"],
    [join(cwd, "..", ".venv", "bin", "python3"), "-m", "graphify"],
  ];
  for (const parts of candidates) {
    try {
      execSync([...parts, "--help"].join(" "), { stdio: ["pipe", "pipe", "pipe"], timeout: EXEC_TIMEOUT_MS });
      return parts;
    } catch {
      continue;
    }
  }
  return ["graphify"];
}

/**
 * Run Graphify quietly: suppress stdout, capture stderr.
 * On failure stderr is printed so the user can debug.
 */
function runGraphifyQuiet(
  args: string[],
  cwd: string = process.cwd()
): Promise<{ ok: boolean; stderr: string }> {
  return new Promise((res) => {
    const parts = findGraphifyCmd();
    const child = spawn(parts[0], [...parts.slice(1), ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env },
    });

    const chunks: Buffer[] = [];
    child.stderr?.on("data", (d: Buffer) => chunks.push(d));
    child.stdout?.resume();

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      res({ ok: false, stderr: Buffer.concat(chunks).toString("utf-8") });
    }, SPAWN_TIMEOUT_MS);

    child.on("close", (code) => {
      clearTimeout(timer);
      res({ ok: code === 0, stderr: Buffer.concat(chunks).toString("utf-8") });
    });
    child.on("error", () => {
      clearTimeout(timer);
      res({ ok: false, stderr: Buffer.concat(chunks).toString("utf-8") });
    });
  });
}

/** Resolved path to the default `graphify-out/graph.json` for a repo root. */
export function getDefaultGraphFilePath(root: string = process.cwd()): string {
  return join(root, DEFAULT_GRAPH_DIR, DEFAULT_GRAPH_FILE);
}

/** Absolute directory Graphify indexes (`scanPath` relative to `cwd`). */
function resolvedScanRoot(cwd: string, scanPath: string): string {
  return resolve(cwd, scanPath);
}

export interface RunGraphInitOptions {
  /**
   * Working directory for Graphify (where `graphify-out/graph.json` is written).
   * Defaults to `process.cwd()`.
   */
  cwd?: string;
}

export async function runGraphInit(
  scanPath: string = ".",
  options: RunGraphInitOptions = {}
): Promise<boolean> {
  const cwd = options.cwd ?? process.cwd();

  if (!checkGraphify()) {
    printInstallGuide();
    return false;
  }

  const indexedRoot = resolvedScanRoot(cwd, scanPath);

  const { ok, stderr } = await runGraphifyQuiet(["update", scanPath], cwd);

  if (!ok) {
    console.error(
      chalk.red(`\u2717 Knowledge graph \u2014 build failed.\n`)
    );
    if (stderr.trim()) {
      console.error(chalk.dim(stderr.trim()));
      console.error();
    }
    return false;
  }

  const graphPathAbs = resolve(cwd, DEFAULT_GRAPH_DIR, DEFAULT_GRAPH_FILE);
  if (existsSync(graphPathAbs)) {
    const summary = loadGraphSummary(graphPathAbs);
    if (summary) {
      console.log(`${chalk.green("\u2714")} Knowledge graph ${chalk.cyan("built")}`);
      console.log(
        chalk.dim(
          `  ${summary.nodes} nodes \u00b7 ${summary.edges} edges \u00b7 ${summary.communities} communities`
        )
      );
      console.log(chalk.dim(`  Indexed: ${indexedRoot}`));
      console.log(chalk.dim(`  Output:  ${graphPathAbs}`));
    }

    try {
      setConfigValue("analysis.graphPath", graphPathAbs, false);
    } catch {
      // Config write is optional
    }
  }

  console.log();
  return true;
}

function loadGraphSummary(graphPath: string): { nodes: number; edges: number; communities: number } | null {
  try {
    const raw = readFileSync(graphPath, "utf-8");
    const graph = JSON.parse(raw);

    if (!Array.isArray(graph.nodes)) return null;

    const nodes = graph.nodes.length;
    const edgeArray = graph.links ?? graph.edges ?? [];
    const edges = Array.isArray(edgeArray) ? edgeArray.length : 0;

    const communityIds = new Set<number>();
    for (const node of graph.nodes) {
      if (node.community !== undefined) communityIds.add(node.community);
    }

    return { nodes, edges, communities: communityIds.size };
  } catch {
    return null;
  }
}

export const graphCommand = new Command("graph").description(
  "Manage knowledge graph (powered by Graphify)"
);

graphCommand
  .command("init")
  .description("Build a knowledge graph for the project")
  .argument("[path]", "Directory to scan (default: current directory)", ".")
  .action(async (scanPath: string) => {
    const ok = await runGraphInit(scanPath);
    if (!ok) process.exit(1);
  });

graphCommand
  .command("update")
  .description("Incrementally update the graph with changed files")
  .argument("[path]", "Directory to scan (default: current directory)", ".")
  .action(async (scanPath: string) => {
    if (!checkGraphify()) {
      printInstallGuide();
      process.exit(1);
    }

    const graphPath = getGraphPath();
    if (!existsSync(graphPath)) {
      console.error(chalk.yellow("\nNo existing graph found. Run `vdiff graph init` first.\n"));
      process.exit(1);
    }

    const ind = "  ";
    const indexed = resolve(process.cwd(), scanPath);
    console.log(chalk.bold(`\n${ind}Knowledge graph update`));
    console.log(chalk.dim(`${ind}Indexing: ${indexed}\n`));

    const { ok, stderr } = await runGraphifyQuiet(["update", scanPath]);

    if (!ok) {
      console.error(chalk.red(`\n${ind}Graph update failed.\n`));
      if (stderr.trim()) {
        console.error(chalk.dim(stderr.trim()));
        console.error();
      }
      process.exit(1);
    }

    if (existsSync(graphPath)) {
      const summary = loadGraphSummary(graphPath);
      if (summary) {
        console.log(chalk.green(`\n${ind}\u2713 Graph updated`));
        console.log(
          chalk.dim(
            `${ind}  ${summary.nodes} nodes \u00b7 ${summary.edges} edges \u00b7 ${summary.communities} communities\n`
          )
        );
      }
    }
  });

graphCommand
  .command("status")
  .description("Check knowledge graph status")
  .action(() => {
    const graphPath = getGraphPath();

    console.log(chalk.bold("\nKnowledge graph status:\n"));

    if (!existsSync(graphPath)) {
      console.log(chalk.dim("  No graph found."));
      console.log(chalk.dim(`  Expected at: ${graphPath}`));
      console.log(chalk.dim(`\n  Build one with: vdiff graph init\n`));
      return;
    }

    const stat = statSync(graphPath);
    const modified = stat.mtime.toISOString().slice(0, 19).replace("T", " ");
    const sizeKB = Math.round(stat.size / 1024);

    const summary = loadGraphSummary(graphPath);
    if (summary) {
      console.log(chalk.green("  Graph found:"));
      console.log(chalk.dim(`  Path: ${graphPath}`));
      console.log(chalk.dim(`  Size: ${sizeKB} KB`));
      console.log(chalk.dim(`  Last updated: ${modified}`));
      console.log(chalk.dim(`  Nodes: ${summary.nodes}`));
      console.log(chalk.dim(`  Edges: ${summary.edges}`));
      console.log(chalk.dim(`  Communities: ${summary.communities}`));
    } else {
      console.log(chalk.yellow("  Graph file exists but could not be parsed."));
      console.log(chalk.dim(`  Path: ${graphPath}`));
    }

    const graphifyInstalled = checkGraphify();
    console.log("");
    if (graphifyInstalled) {
      console.log(chalk.dim("  Graphify: installed"));
      console.log(chalk.dim("  Update with: vdiff graph update"));
    } else {
      console.log(chalk.dim("  Graphify: not installed (graph is read-only)"));
      console.log(chalk.dim("  Install with: pip install graphifyy"));
    }
    console.log("");
  });
