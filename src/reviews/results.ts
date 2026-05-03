import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync } from "fs";
import { join } from "path";
import type { AnalysisResult } from "../output/types/result.js";

const RESULTS_DIR = join(".vdiff", "reviews", "results");
const DEFAULT_HISTORY_LIMIT = 10;

export interface StoredResult {
  timestamp: string;
  filename: string;
  result: AnalysisResult;
}

function ensureResultsDir(): void {
  if (!existsSync(RESULTS_DIR)) {
    mkdirSync(RESULTS_DIR, { recursive: true });
  }
}

/** Higher rank = saved later when share-decoded timestamps collide (same-ms saves). */
function collisionSuffixRank(filename: string): number {
  const m = filename.match(/-(\d+)\.json$/);
  return m ? parseInt(m[1], 10) : 0;
}

function listResultFiles(): string[] {
  if (!existsSync(RESULTS_DIR)) return [];
  return readdirSync(RESULTS_DIR)
    .filter(f => f.endsWith(".json"))
    .sort((a, b) => {
      const ta = Date.parse(filenameToIso(a));
      const tb = Date.parse(filenameToIso(b));
      const na = Number.isNaN(ta) ? 0 : ta;
      const nb = Number.isNaN(tb) ? 0 : tb;
      if (nb !== na) return nb - na;
      return collisionSuffixRank(b) - collisionSuffixRank(a);
    });
}

export function saveResult(result: AnalysisResult, historyLimit?: number): string {
  ensureResultsDir();

  const now = new Date();
  const ts = now.toISOString().replace(/[:.]/g, "-");
  let filename = `${ts}.json`;
  let filepath = join(RESULTS_DIR, filename);
  let counter = 0;
  while (existsSync(filepath)) {
    counter++;
    filename = `${ts}-${counter}.json`;
    filepath = join(RESULTS_DIR, filename);
  }

  writeFileSync(filepath, JSON.stringify(result, null, 2), "utf-8");

  pruneResults(historyLimit ?? DEFAULT_HISTORY_LIMIT);

  return filepath;
}

function pruneResults(limit: number): void {
  const files = listResultFiles();
  if (files.length <= limit) return;

  for (const file of files.slice(limit)) {
    try {
      unlinkSync(join(RESULTS_DIR, file));
    } catch {}
  }
}

export function loadResult(index: number = 0): StoredResult | null {
  const files = listResultFiles();
  if (index < 0 || index >= files.length) return null;

  const filename = files[index];
  try {
    const raw = readFileSync(join(RESULTS_DIR, filename), "utf-8");
    const result = JSON.parse(raw) as AnalysisResult;
    const timestamp = filenameToIso(filename);
    return { timestamp, filename, result };
  } catch {
    return null;
  }
}

export interface ResultEntry {
  index: number;
  filename: string;
  timestamp: Date;
  filesChanged: number;
  linesAdded: number;
  linesRemoved: number;
  summary: string;
  verdict?: "ready" | "caution" | "not_ready";
  riskScore?: number;
  findingsHigh: number;
  findingsMedium: number;
  findingsLow: number;
  cost?: number;
  elapsedMs?: number;
  model?: string;
  diffMode?: string;
}

export function listResults(): ResultEntry[] {
  const files = listResultFiles();
  return files.map((filename, index) => {
    try {
      const raw = readFileSync(join(RESULTS_DIR, filename), "utf-8");
      const result = JSON.parse(raw) as AnalysisResult;
      const inferences = result.inferences ?? [];
      return {
        index,
        filename,
        timestamp: new Date(filenameToIso(filename)),
        filesChanged: result.summary?.filesChanged ?? 0,
        linesAdded: result.summary?.linesAdded ?? 0,
        linesRemoved: result.summary?.linesRemoved ?? 0,
        summary: truncate(result.summary?.description ?? "No summary", 60),
        verdict: result.verdict?.mergeReady,
        riskScore: result.verdict?.riskScore,
        findingsHigh: inferences.filter(i => i.severity === "high").length,
        findingsMedium: inferences.filter(i => i.severity === "medium").length,
        findingsLow: inferences.filter(i => i.severity === "low").length,
        cost: result.tokenUsage?.estimatedCost,
        elapsedMs: result.runMeta?.elapsedMs,
        model: result.tokenUsage?.model,
        diffMode: result.runMeta?.diffMode,
      };
    } catch {
      return {
        index,
        filename,
        timestamp: new Date(),
        filesChanged: 0,
        linesAdded: 0,
        linesRemoved: 0,
        summary: "(unreadable)",
        findingsHigh: 0,
        findingsMedium: 0,
        findingsLow: 0,
      };
    }
  });
}

export function findResultByDiffHash(diffHash: string): StoredResult | null {
  const files = listResultFiles();
  for (const filename of files) {
    try {
      const raw = readFileSync(join(RESULTS_DIR, filename), "utf-8");
      const result = JSON.parse(raw) as AnalysisResult;
      if (result.runMeta?.diffHash === diffHash) {
        const timestamp = filenameToIso(filename);
        return { timestamp, filename, result };
      }
    } catch {
      continue;
    }
  }
  return null;
}

// 2026-04-26T23-37-17-613Z.json → 2026-04-26T23:37:17.613Z
// Collision suffix: ...613Z-1.json (same-ms saves)
function filenameToIso(filename: string): string {
  let base = filename.replace(/\.json$/, "");
  base = base.replace(/^(.+\d{3}Z)-\d+$/, "$1");
  const [datePart, timePart] = base.split("T");
  if (!timePart) return base;
  const timePieces = timePart.replace("Z", "").split("-");
  const h = timePieces[0] ?? "00";
  const m = timePieces[1] ?? "00";
  const s = timePieces[2] ?? "00";
  const ms = timePieces[3] ?? "000";
  return `${datePart}T${h}:${m}:${s}.${ms}Z`;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max - 1) + "…";
}
