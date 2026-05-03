import type { Severity, Confidence, RiskCategory } from "./common.js";

export interface Inference {
  severity: Severity;
  confidence: Confidence;
  category: RiskCategory;
  file: string;
  lines: number[];
  claim: string;
  evidence: string;
  confidenceReason: string;
  verified?: boolean;
  sourceAvailable?: boolean;
}

export interface MissingEvidence {
  file: string;
  concern: string;
  whatIsMissing: string;
}
