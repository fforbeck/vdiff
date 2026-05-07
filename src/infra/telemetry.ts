/**
 * POSTs to the vdiff API when the user has not opted out of analytics
 * (`analytics.enabled !== false`). The CLI may prompt for optional feedback afterward;
 * that prompt is suppressed with `--no-feedback` / CI / JSON format, while usage events
 * still send with `feedback: -1` when the prompt did not collect an answer.
 */

import chalk from "chalk";
import { platform, arch, release } from "os";
import { getDeviceId } from "../config/device.js";
import { getConfig } from "../config/store.js";

declare const VDIFF_API_BASE_URL: string;

export type Feedback = 1 | 0 | -1;

/** Where the invocation was triggered from (analytics only). */
export type UsageExecutionSource = "cli" | "cursor-plugin";

/** Payload for POST /api/cli/usage (command runs, init, etc.). */
export interface UsageRecordMeta {
  command: string;
  version: string;
  /** How vdiff was started: CLI vs Cursor integrations. Omit on older payloads. */
  source?: UsageExecutionSource;
  plan?: string;
  feedback?: Feedback;
  durationMs?: number;
  diffLineCount?: number;
  fileCount?: number;
  language?: string;
  provider?: string;
  model?: string;
  thinkingLevel?: string;
  findingsHigh?: number;
  findingsMedium?: number;
  findingsLow?: number;
  verdict?: string;
  cached?: boolean;
  flags?: string;
  exitCode?: number;
  tokensIn?: number;
  tokensOut?: number;
  estimatedCostUsd?: number;
  qualitySignal?: number;
  qualityMod?: number;
  qualityAcy?: number;
  qualityDep?: number;
  qualityEq?: number;
  contextUsage?: number;
  verdictRisk?: number;
  impactLevel?: string;
  graphFiles?: number;
  graphDeps?: number;
  graphCommunities?: number;
  communitiesCrossed?: number;
  godNodesAffected?: number;
  totalDependents?: number;
}

function getApiBaseUrl(): string {
  if (typeof VDIFF_API_BASE_URL !== "undefined" && VDIFF_API_BASE_URL) {
    return VDIFF_API_BASE_URL;
  }
  return process.env.VDIFF_API_BASE_URL || "https://vdiff.app";
}

/** True when the user has turned off analytics (`vdiff config set -g analytics.enabled false`). */
export function hasOptedOut(): boolean {
  const config = getConfig();
  return config.analytics?.enabled === false;
}

/** CI or VDIFF_NON_INTERACTIVE=1 — skip stdin prompts (e.g. post-run feedback). */
export function isNonInteractiveEnv(): boolean {
  const ci = process.env.CI;
  if (ci !== undefined && ci !== "" && ci !== "0" && String(ci).toLowerCase() !== "false") {
    return true;
  }
  const v = process.env.VDIFF_NON_INTERACTIVE;
  return v === "1" || v === "true";
}

/**
 * Classifies the telemetry `source` field. Prefer setting **`VDIFF_SOURCE=cursor-plugin`**
 * when invoking vdiff from Cursor slash commands/skills/scripts so attribution is accurate.
 * If unset, we treat Cursor’s integrated terminal as plugin-sourced when `TERM_PROGRAM`
 * mentions “cursor” (best-effort; override with explicit `VDIFF_SOURCE=cli`).
 */
export function resolveUsageSource(): UsageExecutionSource {
  const explicit = process.env.VDIFF_SOURCE?.trim().toLowerCase();
  if (explicit === "cursor-plugin" || explicit === "cursor") return "cursor-plugin";
  if (explicit === "cli") return "cli";

  const term = process.env.TERM_PROGRAM?.toLowerCase() ?? "";
  if (term.includes("cursor")) return "cursor-plugin";

  return "cli";
}

export async function recordUsage(meta: UsageRecordMeta): Promise<void> {
  if (hasOptedOut()) return;
  const deviceId = getDeviceId();
  const baseUrl = getApiBaseUrl();

  await fetch(`${baseUrl}/api/cli/usage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      deviceId,
      action: "record",
      os: `${platform()}-${arch()}-${release()}`,
      nodeVersion: process.version,
      ...meta,
    }),
    signal: AbortSignal.timeout(5000),
  });
}

/** Interactive thumbs up/down after an analysis (TTY only). */
export async function promptFeedback(): Promise<Feedback> {
  if (isNonInteractiveEnv()) return -1;
  if (!process.stdout.isTTY || !process.stdin.isTTY) return -1;

  return new Promise((resolve) => {
    process.stderr.write(chalk.white("  Was this useful? [y/n] "));

    const onData = (buf: Buffer) => {
      const key = buf.toString().trim().toLowerCase();
      cleanup();
      if (key === "y") {
        process.stderr.write(`\r  Was this useful? ${chalk.white("\u{1F44D}")}    \n`);
        resolve(1);
      } else if (key === "n") {
        process.stderr.write(`\r  Was this useful? ${chalk.white("\u{1F44E}")}    \n`);
        resolve(0);
      } else {
        process.stderr.write(`\r  Was this useful? [y/n] ${chalk.dim("skipped")}\n`);
        resolve(-1);
      }
    };

    const cleanup = () => {
      process.stdin.removeListener("data", onData);
      if (wasRaw) process.stdin.setRawMode(false);
      process.stdin.pause();
    };

    let wasRaw = false;
    if (typeof process.stdin.setRawMode === "function") {
      wasRaw = process.stdin.isRaw ?? false;
      process.stdin.setRawMode(true);
    }
    process.stdin.resume();
    process.stdin.once("data", onData);
  });
}
