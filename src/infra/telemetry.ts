/**
 * POSTs to the VDIFF API when the user has not opted out of analytics
 * (`analytics.enabled !== false`). Includes the post-analyze feedback prompt.
 */

import chalk from "chalk";
import { platform, arch, release } from "os";
import { getDeviceId } from "../config/device.js";
import { getConfig } from "../config/store.js";

declare const VDIFF_API_BASE_URL: string;

export type Feedback = 1 | 0 | -1;

/** Payload for POST /api/cli/usage (command runs, init, etc.). */
export interface UsageRecordMeta {
  command: string;
  version: string;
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
