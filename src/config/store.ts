import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "fs";
import { homedir, platform } from "os";
import { join } from "path";
import type { LLMProvider } from "../llm/types.js";

const GLOBAL_CONFIG_DIR = join(homedir(), ".vdiff");
const GLOBAL_CONFIG_FILE = join(GLOBAL_CONFIG_DIR, "config.json");
const LOCAL_CONFIG_DIR = ".vdiff";
const LOCAL_CONFIG_FILE = join(LOCAL_CONFIG_DIR, "config.json");

function getConfigPaths(global: boolean): { dir: string; file: string } {
  if (global) {
    return { dir: GLOBAL_CONFIG_DIR, file: GLOBAL_CONFIG_FILE };
  }
  return { dir: LOCAL_CONFIG_DIR, file: LOCAL_CONFIG_FILE };
}

export interface VdiffConfig {
  llm?: {
    provider?: LLMProvider;
    apiKey?: string;
    model?: string;          // default model (fast/cheap)
    highModel?: string;      // high-depth model (-t flag)
  };
  output?: {
    format?: "pretty" | "json";
    verbose?: boolean;
  };
  analysis?: {
    contextThreshold?: number;     // 0-1, fraction of context window to use (default 1.0 = full window)
    graphPath?: string;            // path to graphify-out/graph.json
    maxGraphContextChars?: number; // max chars of graph context injected into LLM (default 8192, 0 = unlimited)
    maxFindings?: {                // per-severity display caps (null = uncapped, default: high=null, medium=10, low=5)
      high?: number | null;
      medium?: number | null;
      low?: number | null;
    };
  };
  review?: {
    historyLimit?: number;         // max stored review results for `vdiff reviews` (default 10)
  };
  analytics?: {
    enabled?: boolean;
  };
  hook?: {
    blockOn?: string[];   // severities that block commits: ["high"], ["high", "medium"], etc.
  };
}

function ensureConfigDir(global: boolean): void {
  const { dir } = getConfigPaths(global);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

export function getConfig(): VdiffConfig {
  // Try local first, then fall back to global
  const localConfig = loadConfigFile(false);
  const globalConfig = loadConfigFile(true);
  
  // Merge: local overrides global
  return mergeConfigs(globalConfig, localConfig);
}

function loadConfigFile(global: boolean): VdiffConfig {
  const { file } = getConfigPaths(global);
  
  if (!existsSync(file)) {
    return {};
  }

  try {
    const content = readFileSync(file, "utf-8");
    const raw = JSON.parse(content);
    return normalizeConfig(raw);
  } catch {
    return {};
  }
}

function mergeConfigs(base: VdiffConfig, override: VdiffConfig): VdiffConfig {
  const merged: VdiffConfig = { ...base };
  
  if (override.llm) {
    merged.llm = { ...base.llm, ...override.llm };
  }
  if (override.output) {
    merged.output = { ...base.output, ...override.output };
  }
  if (override.analysis) {
    merged.analysis = { ...base.analysis, ...override.analysis };
  }
  if (override.review) {
    merged.review = { ...base.review, ...override.review };
  }
  if (override.analytics) {
    merged.analytics = { ...base.analytics, ...override.analytics };
  }
  if (override.hook) {
    merged.hook = { ...base.hook, ...override.hook };
  }
  
  return merged;
}

function normalizeConfig(raw: Record<string, unknown>): VdiffConfig {
  const config: VdiffConfig = {};
  
  if (raw.llm && typeof raw.llm === "object") {
    const llm = raw.llm as Record<string, unknown>;
    config.llm = {};
    
    if (llm.provider) config.llm.provider = llm.provider as LLMProvider;
    if (llm.apiKey || llm.api_key) config.llm.apiKey = (llm.apiKey ?? llm.api_key) as string;
    if (llm.model) config.llm.model = llm.model as string;
    if (llm.highModel || llm.high_model || llm.thoroughModel || llm.thorough_model) {
      config.llm.highModel = (llm.highModel ?? llm.high_model ?? llm.thoroughModel ?? llm.thorough_model) as string;
    }
  }
  
  if (raw.output && typeof raw.output === "object") {
    const output = raw.output as Record<string, unknown>;
    config.output = {};
    
    if (output.format) config.output.format = output.format as "pretty" | "json";
    if (output.verbose !== undefined) config.output.verbose = output.verbose as boolean;
  }

  if (raw.analysis && typeof raw.analysis === "object") {
    const analysis = raw.analysis as Record<string, unknown>;
    config.analysis = {};

    const threshold = analysis.contextThreshold ?? analysis.context_threshold;
    if (threshold !== undefined) {
      const parsed = typeof threshold === "number" ? threshold : parseFloat(String(threshold));
      if (!isNaN(parsed) && parsed > 0 && parsed <= 1) {
        config.analysis.contextThreshold = parsed;
      }
    }

    const gp = analysis.graphPath ?? analysis.graph_path;
    if (typeof gp === "string" && gp.length > 0) {
      config.analysis.graphPath = gp;
    }

    const mgcc = analysis.maxGraphContextChars ?? analysis.max_graph_context_chars;
    if (mgcc !== undefined) {
      const parsed = typeof mgcc === "number" ? mgcc : parseInt(String(mgcc), 10);
      if (!isNaN(parsed) && parsed >= 0) {
        config.analysis.maxGraphContextChars = Math.min(parsed, 100_000);
      }
    }

    const mf = analysis.maxFindings ?? analysis.max_findings;
    if (mf && typeof mf === "object") {
      const caps = mf as Record<string, unknown>;
      config.analysis.maxFindings = {};
      for (const sev of ["high", "medium", "low"] as const) {
        if (sev in caps) {
          const v = caps[sev];
          if (v === null) {
            config.analysis.maxFindings[sev] = null;
          } else {
            const n = typeof v === "number" ? v : parseInt(String(v), 10);
            if (!isNaN(n) && n >= 0) config.analysis.maxFindings[sev] = n;
          }
        }
      }
    }
  }
  
  if (raw.analytics && typeof raw.analytics === "object") {
    const analytics = raw.analytics as Record<string, unknown>;
    config.analytics = {};
    if (analytics.enabled !== undefined) {
      config.analytics.enabled =
        analytics.enabled === true || analytics.enabled === "true";
    }
  }

  if (raw.review && typeof raw.review === "object") {
    const review = raw.review as Record<string, unknown>;
    config.review = {};

    const limit = review.historyLimit ?? review.history_limit;
    if (limit !== undefined) {
      const parsed = typeof limit === "number" ? limit : parseInt(String(limit), 10);
      if (!isNaN(parsed) && parsed > 0) {
        config.review.historyLimit = Math.min(parsed, 100);
      }
    }
  }

  if (raw.hook && typeof raw.hook === "object") {
    const hook = raw.hook as Record<string, unknown>;
    config.hook = {};

    const blockOn = hook.blockOn ?? hook.block_on;
    if (Array.isArray(blockOn)) {
      const valid = ["high", "medium", "low"];
      config.hook.blockOn = blockOn
        .map(v => String(v).toLowerCase())
        .filter(v => valid.includes(v));
    }
  }

  return config;
}

export function saveConfig(config: VdiffConfig, global: boolean = false): void {
  ensureConfigDir(global);
  const { file } = getConfigPaths(global);
  writeFileSync(file, JSON.stringify(config, null, 2));
  if (config.llm?.apiKey && platform() !== "win32") {
    try { chmodSync(file, 0o600); } catch { /* best effort */ }
  }
}

export function setConfigValue(key: string, value: string, global: boolean = false): void {
  const config = loadConfigFile(global) as Record<string, unknown>;
  const parts = key.split(".");

  let current: Record<string, unknown> = config;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (!(part in current) || typeof current[part] !== "object") {
      current[part] = {};
    }
    current = current[part] as Record<string, unknown>;
  }

  const finalKey = parts[parts.length - 1];
  current[finalKey] = value;

  saveConfig(config as VdiffConfig, global);
}

export function getConfigValue(key: string, global: boolean = false): string | undefined {
  const config = (global ? loadConfigFile(true) : getConfig()) as Record<string, unknown>;
  const parts = key.split(".");

  let current: Record<string, unknown> = config;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (!(part in current) || typeof current[part] !== "object") {
      return undefined;
    }
    current = current[part] as Record<string, unknown>;
  }

  const finalKey = parts[parts.length - 1];
  const value = current[finalKey];
  
  return typeof value === "string" ? value : undefined;
}

export function listConfig(global: boolean = false): Record<string, string> {
  const config = (global ? loadConfigFile(true) : getConfig()) as Record<string, unknown>;
  const result: Record<string, string> = {};

  function flatten(obj: Record<string, unknown>, prefix: string = ""): void {
    for (const [key, value] of Object.entries(obj)) {
      const fullKey = prefix ? `${prefix}.${key}` : key;
      if (typeof value === "object" && value !== null) {
        flatten(value as Record<string, unknown>, fullKey);
      } else {
        result[fullKey] = String(value);
      }
    }
  }

  flatten(config);
  return result;
}

export function getConfigPath(global: boolean = false): string {
  return getConfigPaths(global).file;
}
