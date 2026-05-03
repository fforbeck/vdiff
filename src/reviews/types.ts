import type { Severity, RiskCategory } from "../output/types/common.js";
import type { Inference } from "../output/types/findings.js";

export type FindingState = "new" | "open" | "resolved" | "dismissed";

export interface Finding {
  id: number;
  fingerprint: string;
  state: FindingState;
  severity: Severity;
  category: RiskCategory;
  file: string;
  lines: number[];
  claim: string;
  firstSeen: string;   // session id
  lastSeen: string;     // session id
  resolvedIn?: string;  // session id
  resolutionReason?: string;
  dismissReason?: string;
}

export interface ReviewSession {
  id: string;
  timestamp: string;
  diffHash: string;
  diffScope: string;    // "staged", "unstaged", "commit:<ref>", etc.
  files: string[];
}

export interface FindingRegistry {
  version: number;
  sessions: ReviewSession[];
  findings: Finding[];
  nextId: number;
}

export interface DeltaEntry {
  finding: Finding;
  previousState: FindingState;
  currentState: FindingState;
}

export interface FindingDelta {
  resolved: DeltaEntry[];
  reopened: DeltaEntry[];
  open: DeltaEntry[];     // still open from prior sessions
  newFindings: Finding[];  // first time seen
  dismissed: Finding[];
  priorSessionTimestamp?: string;
}

export function emptyRegistry(): FindingRegistry {
  return { version: 1, sessions: [], findings: [], nextId: 1 };
}

export function createFindingFromInference(
  inf: Inference,
  fingerprint: string,
  sessionId: string,
  id: number,
): Finding {
  return {
    id,
    fingerprint,
    state: "new",
    severity: inf.severity,
    category: inf.category,
    file: inf.file,
    lines: inf.lines,
    claim: inf.claim,
    firstSeen: sessionId,
    lastSeen: sessionId,
  };
}
