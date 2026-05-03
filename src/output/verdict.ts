import type { AnalysisResult } from "./types/result.js";
import type { Verdict, MergeReadiness, Action } from "./types/verdict.js";
import type { GraphContext } from "../parsers/graph.js";
import { computeImpactLevel } from "./pretty.js";

const RISK_WEIGHTS = { high: 30, medium: 10, low: 3 } as const;
const SPEC_CONTRADICTED_WEIGHT = 15;
const SPEC_NOT_ADDRESSED_WEIGHT = 5;
const MISSING_EVIDENCE_WEIGHT = 5;
const REOPENED_WEIGHT = 10;
const IMPACT_BASE = { high: 15, moderate: 5, low: 0 } as const;
const IMPACT_MULTIPLIERS = { high: 1.5, moderate: 1.2, low: 1.0 } as const;
const MAX_KEY_RISKS = 3;
const MAX_ACTIONS = 5;



export function computeVerdict(result: AnalysisResult): Verdict {
  const { mergeReady, cautionReasons } = computeMergeReadiness(result);
  const riskScore = computeRiskScore(result);
  const keyRisks = computeKeyRisks(result);
  const actions = computeActions(result);
  const actionRequired = computeAction(mergeReady, keyRisks, result);

  return { mergeReady, riskScore, keyRisks, cautionReasons, actions, actionRequired };
}

interface ReadinessResult {
  mergeReady: MergeReadiness;
  cautionReasons: string[];
}

function computeMergeReadiness(result: AnalysisResult): ReadinessResult {
  const reasons: string[] = [];

  const hasHighInference = result.inferences.some(i => i.severity === "high");
  const hasContradictedSpec = result.specAlignments?.some(s => s.status === "contradicted");
  const hasReopenedHigh = result.findingDelta?.reopened.some(
    e => e.finding.severity === "high",
  );

  if (hasHighInference || hasContradictedSpec || hasReopenedHigh) {
    if (hasHighInference) {
      const count = result.inferences.filter(i => i.severity === "high").length;
      reasons.push(`${count} high-severity finding${count !== 1 ? "s" : ""} require attention`);
    }
    if (hasContradictedSpec) {
      const count = result.specAlignments!.filter(s => s.status === "contradicted").length;
      reasons.push(`${count} spec requirement${count !== 1 ? "s" : ""} contradicted`);
    }
    if (hasReopenedHigh) {
      const count = result.findingDelta!.reopened.filter(e => e.finding.severity === "high").length;
      reasons.push(`${count} high-severity finding${count !== 1 ? "s" : ""} reopened`);
    }
    return { mergeReady: "not_ready", cautionReasons: reasons };
  }

  const hasMediumInference = result.inferences.some(i => i.severity === "medium");
  const hasPartialSpec = result.specAlignments?.some(
    s => s.status === "partial",
  );
  const hasMissingEvidence = result.missingEvidence.length > 0;
  const hasHighImpact = result.graphContext
    ? computeImpactLevel(result.graphContext) === "high"
    : false;

  if (hasMediumInference || hasPartialSpec || hasMissingEvidence || hasHighImpact) {
    if (hasHighImpact && result.graphContext) {
      const deps = result.graphContext.totalDependents;
      const godNodes = result.graphContext.godNodesAffected;
      if (godNodes > 0) {
        reasons.push(`${godNodes} core file${godNodes !== 1 ? "s" : ""} modified (high coupling)`);
      } else {
        reasons.push(`High impact: ${deps} file${deps !== 1 ? "s" : ""} depend on changes`);
      }
    }
    if (hasMediumInference) {
      const count = result.inferences.filter(i => i.severity === "medium").length;
      reasons.push(`${count} medium-severity finding${count !== 1 ? "s" : ""} to review`);
    }
    if (hasPartialSpec) {
      const count = result.specAlignments!.filter(s => s.status === "partial").length;
      reasons.push(`${count} spec requirement${count !== 1 ? "s" : ""} partially implemented`);
    }
    if (hasMissingEvidence) {
      const count = result.missingEvidence.length;
      reasons.push(`${count} area${count !== 1 ? "s" : ""} with missing evidence`);
    }
    return { mergeReady: "caution", cautionReasons: reasons };
  }

  return { mergeReady: "ready", cautionReasons: [] };
}

function computeRiskScore(result: AnalysisResult): number {
  let score = 0;

  for (const inf of result.inferences) {
    score += RISK_WEIGHTS[inf.severity];
  }

  if (result.specAlignments) {
    for (const spec of result.specAlignments) {
      if (spec.status === "contradicted") score += SPEC_CONTRADICTED_WEIGHT;
      else if (spec.status === "not_addressed") score += SPEC_NOT_ADDRESSED_WEIGHT;
    }
  }

  score += result.missingEvidence.length * MISSING_EVIDENCE_WEIGHT;

  if (result.findingDelta) {
    score += result.findingDelta.reopened.length * REOPENED_WEIGHT;
  }

  if (result.graphContext) {
    const impactLevel = computeImpactLevel(result.graphContext);
    score += IMPACT_BASE[impactLevel];
    score = Math.round(score * IMPACT_MULTIPLIERS[impactLevel]);
  }

  return Math.min(score, 100);
}

function computeKeyRisks(result: AnalysisResult): string[] {
  const risks: string[] = [];

  const sorted = [...result.inferences].sort((a, b) => {
    const severityOrder = { high: 0, medium: 1, low: 2 };
    return severityOrder[a.severity] - severityOrder[b.severity];
  });

  for (const inf of sorted) {
    if (risks.length >= MAX_KEY_RISKS) break;
    risks.push(inf.claim);
  }

  if (result.specAlignments) {
    const contradicted = result.specAlignments.filter(s => s.status === "contradicted");
    for (const spec of contradicted) {
      if (risks.length >= MAX_KEY_RISKS) break;
      risks.push(`Spec contradicted: ${spec.requirement}`);
    }
  }

  if (risks.length < MAX_KEY_RISKS && result.behavioralChanges) {
    const errRemoved = result.behavioralChanges.some(c => c.type === "error_handling_removed");
    if (errRemoved) risks.push("Error handling removed");

    const godNode = result.graphContext?.files.some(f => f.isGodNode);
    if (godNode && risks.length < MAX_KEY_RISKS) risks.push("Core dependency modified");
  }

  return risks;
}

function computeActions(result: AnalysisResult): Action[] {
  const actions: Action[] = [];

  // High-severity findings require fixes
  const highFindings = result.inferences.filter(i => i.severity === "high");
  for (const finding of highFindings) {
    if (actions.length >= MAX_ACTIONS) break;
    actions.push({ label: `Fix: ${finding.claim}`, priority: "required", file: finding.file });
  }

  // Contradicted specs require resolution
  if (result.specAlignments) {
    const contradicted = result.specAlignments.filter(s => s.status === "contradicted");
    for (const spec of contradicted) {
      if (actions.length >= MAX_ACTIONS) break;
      actions.push({ label: `Resolve spec: ${spec.requirement}`, priority: "required", file: spec.file });
    }
  }

  // Missing evidence needs verification
  for (const me of result.missingEvidence) {
    if (actions.length >= MAX_ACTIONS) break;
    actions.push({ label: `Verify: ${me.concern}`, priority: "recommended", file: me.file });
  }

  // Files changed without tests need test coverage
  if (result.behavioralChanges) {
    const noTestFiles = result.behavioralChanges.filter(c => c.type === "no_test_co_change");
    const uniqueFiles = [...new Set(noTestFiles.map(c => c.file))];
    for (const file of uniqueFiles) {
      if (actions.length >= MAX_ACTIONS) break;
      actions.push({ label: `Add tests for ${file}`, priority: "recommended", file });
    }
  }

  // Error handling removed needs verification
  if (result.behavioralChanges) {
    const errRemoved = result.behavioralChanges.filter(c => c.type === "error_handling_removed");
    for (const change of errRemoved) {
      if (actions.length >= MAX_ACTIONS) break;
      actions.push({ label: `Verify error handling removal in ${change.symbol || change.file}`, priority: "recommended", file: change.file });
    }
  }

  // High impact suggests feature flag consideration
  if (result.graphContext) {
    const impactLevel = computeImpactLevel(result.graphContext);
    if (impactLevel === "high" && actions.length < MAX_ACTIONS) {
      actions.push({ label: "Consider feature flag for gradual rollout", priority: "optional" });
    }
  }

  // Medium-severity findings should be reviewed
  const mediumFindings = result.inferences.filter(i => i.severity === "medium");
  for (const finding of mediumFindings) {
    if (actions.length >= MAX_ACTIONS) break;
    actions.push({ label: `Review: ${finding.claim}`, priority: "recommended", file: finding.file });
  }

  return actions;
}

function computeAction(
  readiness: MergeReadiness,
  keyRisks: string[],
  result: AnalysisResult,
): string | undefined {
  if (readiness === "ready") return undefined;

  if (readiness === "not_ready") {
    if (keyRisks.length > 0) {
      return `Fix: ${keyRisks[0]}`;
    }
    return "Address high-severity findings before merging";
  }

  const medCount = result.inferences.filter(i => i.severity === "medium").length;
  if (medCount > 0) {
    return `Review ${medCount} medium-severity finding${medCount !== 1 ? "s" : ""} before merging`;
  }

  return "Review flagged concerns before merging";
}

