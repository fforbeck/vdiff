export type MergeReadiness = "ready" | "caution" | "not_ready";

export type ActionPriority = "required" | "recommended" | "optional";

export interface Action {
  label: string;
  priority: ActionPriority;
  file?: string;
}

export interface Verdict {
  mergeReady: MergeReadiness;
  riskScore: number;
  keyRisks: string[];
  cautionReasons: string[];
  actions: Action[];
  actionRequired?: string;
}
