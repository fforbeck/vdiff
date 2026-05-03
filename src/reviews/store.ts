import { createHash } from "crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, statSync } from "fs";
import { join } from "path";
import type { Inference } from "../output/types/findings.js";
import { SEVERITY_ORDER } from "../output/types/common.js";
import type {
  Finding, FindingState, FindingRegistry, FindingDelta,
  ReviewSession, DeltaEntry,
} from "./types.js";
import { emptyRegistry, createFindingFromInference } from "./types.js";

const REGISTRY_DIR = join(".vdiff", "reviews");
const REGISTRY_FILE = join(REGISTRY_DIR, "registry.json");
const LOCK_FILE = join(REGISTRY_DIR, "registry.lock");
const LOCK_STALE_MS = 10_000;
const MAX_SESSIONS = 20;
const MAX_STALE_SESSIONS = 5;
const MAX_RESOLVED_AGE_SESSIONS = 10;
const MAX_PRIOR_INJECTED = 5;

// ── Fingerprinting ──────────────────────────────────────────────────────────

export function fingerprintInference(f: Inference): string {
  const claimWords = f.claim.toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .split(/\s+/)
    .filter(w => w.length > 3)
    .slice(0, 8)
    .sort()
    .join(",");
  return createHash("sha256")
    .update(`${f.file}|${f.category}|${f.severity}|${claimWords}`)
    .digest("hex")
    .slice(0, 16);
}

export function hashDiff(diff: string): string {
  return createHash("sha256").update(diff).digest("hex").slice(0, 16);
}

// ── File locking ────────────────────────────────────────────────────────────

function acquireLock(): void {
  if (!existsSync(REGISTRY_DIR)) {
    mkdirSync(REGISTRY_DIR, { recursive: true });
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(LOCK_FILE, `${process.pid}\n${Date.now()}`, { flag: "wx" });
      return;
    } catch (e: any) {
      if (e.code !== "EEXIST") throw e;
      if (attempt === 1) {
        throw new Error("Could not acquire registry lock. Is another vdiff process running?");
      }
      try {
        const stat = statSync(LOCK_FILE);
        if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
          unlinkSync(LOCK_FILE);
        } else {
          throw new Error("Another vdiff process is writing to the registry. Try again shortly.");
        }
      } catch (inner: any) {
        if (inner.message.includes("vdiff")) throw inner;
      }
    }
  }
}

function releaseLock(): void {
  try { unlinkSync(LOCK_FILE); } catch {}
}

export function withRegistryLock<T>(fn: () => T): T {
  acquireLock();
  try {
    return fn();
  } finally {
    releaseLock();
  }
}

// ── Load / Save ─────────────────────────────────────────────────────────────

export function loadRegistry(): FindingRegistry {
  if (!existsSync(REGISTRY_FILE)) return emptyRegistry();
  try {
    const raw = readFileSync(REGISTRY_FILE, "utf-8");
    const parsed = JSON.parse(raw);
    if (parsed.version !== 1 || !Array.isArray(parsed.sessions) || !Array.isArray(parsed.findings)) {
      return emptyRegistry();
    }
    return parsed as FindingRegistry;
  } catch {
    return emptyRegistry();
  }
}

export function saveRegistry(registry: FindingRegistry): void {
  if (!existsSync(REGISTRY_DIR)) {
    mkdirSync(REGISTRY_DIR, { recursive: true });
  }
  writeFileSync(REGISTRY_FILE, JSON.stringify(registry, null, 2), "utf-8");
}

// ── Session management ──────────────────────────────────────────────────────

export function createSession(diffHash: string, diffScope: string, files: string[]): ReviewSession {
  const id = `s_${Date.now().toString(36)}`;
  return {
    id,
    timestamp: new Date().toISOString(),
    diffHash,
    diffScope,
    files,
  };
}

// ── State transitions ───────────────────────────────────────────────────────

export function reconcileFindings(
  registry: FindingRegistry,
  currentInferences: Inference[],
  session: ReviewSession,
): FindingDelta {
  const currentFingerprints = new Map<string, Inference>();
  for (const inf of currentInferences) {
    currentFingerprints.set(fingerprintInference(inf), inf);
  }

  const delta: FindingDelta = {
    resolved: [],
    reopened: [],
    open: [],
    newFindings: [],
    dismissed: [],
    priorSessionTimestamp: registry.sessions.length > 0
      ? registry.sessions[registry.sessions.length - 1].timestamp
      : undefined,
  };

  const matchedFingerprints = new Set<string>();
  const changedFiles = new Set(session.files);

  for (const finding of registry.findings) {
    if (finding.state === "dismissed") {
      delta.dismissed.push(finding);
      continue;
    }

    const currentMatch = currentFingerprints.get(finding.fingerprint);
    const previousState = finding.state;

    if (currentMatch) {
      matchedFingerprints.add(finding.fingerprint);

      if (finding.state === "resolved") {
        finding.state = "open";
        finding.lastSeen = session.id;
        finding.resolvedIn = undefined;
        finding.resolutionReason = undefined;
        delta.reopened.push({ finding, previousState, currentState: "open" });
      } else {
        if (finding.state === "new") finding.state = "open";
        finding.lastSeen = session.id;
        finding.claim = currentMatch.claim;
        finding.lines = currentMatch.lines;
        delta.open.push({ finding, previousState, currentState: finding.state });
      }
    } else {
      if (finding.state === "resolved") continue;

      if (changedFiles.has(finding.file)) {
        const prev = finding.state;
        finding.state = "resolved";
        finding.resolvedIn = session.id;
        finding.resolutionReason = "auto: file changed, not re-flagged";
        delta.resolved.push({ finding, previousState: prev, currentState: "resolved" });
      } else {
        delta.open.push({ finding, previousState, currentState: finding.state });
      }
    }
  }

  for (const [fp, inf] of currentFingerprints) {
    if (matchedFingerprints.has(fp)) continue;

    const oldResolved = registry.findings.find(f => f.fingerprint === fp && f.state === "resolved");
    if (oldResolved) {
      oldResolved.state = "open";
      oldResolved.lastSeen = session.id;
      oldResolved.resolvedIn = undefined;
      oldResolved.resolutionReason = undefined;
      delta.reopened.push({ finding: oldResolved, previousState: "resolved", currentState: "open" });
      continue;
    }

    const newFinding = createFindingFromInference(inf, fp, session.id, registry.nextId++);
    registry.findings.push(newFinding);
    delta.newFindings.push(newFinding);
  }

  registry.sessions.push(session);

  pruneRegistry(registry);

  return delta;
}

// ── Pruning / Expiry ────────────────────────────────────────────────────────

function pruneRegistry(registry: FindingRegistry): void {
  if (registry.sessions.length > MAX_SESSIONS) {
    registry.sessions = registry.sessions.slice(-MAX_SESSIONS);
  }

  const recentSessionIds = new Set(registry.sessions.map(s => s.id));
  const recentFiles = new Set<string>();
  const recentSessions = registry.sessions.slice(-MAX_STALE_SESSIONS);
  for (const s of recentSessions) {
    for (const f of s.files) recentFiles.add(f);
  }

  registry.findings = registry.findings.filter(f => {
    if (f.state === "resolved" || f.state === "dismissed") {
      const resolvedSession = f.resolvedIn ?? f.lastSeen;
      const sessionIdx = registry.sessions.findIndex(s => s.id === resolvedSession);
      if (sessionIdx >= 0 && registry.sessions.length - sessionIdx > MAX_RESOLVED_AGE_SESSIONS) {
        return false;
      }
    }

    if ((f.state === "open" || f.state === "new") && !recentFiles.has(f.file)) {
      if (!recentSessionIds.has(f.lastSeen)) {
        return false;
      }
    }

    return true;
  });
}

// ── Prior findings for LLM injection ────────────────────────────────────────

export function getRelevantPriorFindings(
  registry: FindingRegistry,
  currentFiles: string[],
): Finding[] {
  const fileSet = new Set(currentFiles);

  return registry.findings
    .filter(f =>
      (f.state === "open" || f.state === "new") &&
      fileSet.has(f.file)
    )
    .sort((a, b) => {
      const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
      if (sevDiff !== 0) return sevDiff;
      return b.id - a.id;
    })
    .slice(0, MAX_PRIOR_INJECTED);
}

export function formatPriorFindingsForLLM(findings: Finding[]): string {
  if (findings.length === 0) return "";

  let out = "\n## Prior Review Findings (verify or dismiss)\n";
  out += "These issues were flagged in previous reviews and remain open.\n";
  out += "For EACH one: verify against the current diff and full source.\n";
  out += "- If the code now addresses it: do NOT re-flag it.\n";
  out += "- If still present: re-flag with updated evidence.\n\n";

  for (const f of findings) {
    out += `- [${f.severity.toUpperCase()}][${f.category}] ${f.file}: "${f.claim}"\n`;
  }

  return out;
}

// ── Dismiss ─────────────────────────────────────────────────────────────────

export function dismissFinding(
  registry: FindingRegistry,
  findingId: number,
  reason?: string,
): Finding | null {
  const finding = registry.findings.find(f => f.id === findingId);
  if (!finding) return null;
  if (finding.state === "dismissed") return finding;

  finding.state = "dismissed";
  finding.dismissReason = reason ?? "user dismissed";
  return finding;
}

export function dismissAll(registry: FindingRegistry): number {
  let count = 0;
  for (const f of registry.findings) {
    if (f.state === "open" || f.state === "new") {
      f.state = "dismissed";
      f.dismissReason = "user dismissed all";
      count++;
    }
  }
  return count;
}

// ── Delta helpers ───────────────────────────────────────────────────────────

export function hasMeaningfulDelta(delta: FindingDelta): boolean {
  return delta.resolved.length > 0 ||
    delta.reopened.length > 0 ||
    delta.open.length > 0;
}

export function filesWithPriorHighFindings(
  registry: FindingRegistry,
  currentFiles: string[],
): string[] {
  const fileSet = new Set(currentFiles);
  const highFiles = new Set<string>();

  for (const f of registry.findings) {
    if ((f.state === "open" || f.state === "new") &&
        f.severity === "high" &&
        fileSet.has(f.file)) {
      highFiles.add(f.file);
    }
  }

  return [...highFiles];
}
