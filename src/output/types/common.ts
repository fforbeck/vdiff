export type Severity = "high" | "medium" | "low";

export const SEVERITY_ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

export type Confidence = "high" | "medium" | "low";

export const VALID_RISK_CATEGORIES = [
  "auth", "billing", "data", "test", "security", "performance",
  "logic", "config", "routing", "data_contract", "observability",
  "ui_state", "test_integrity", "other",
] as const;

export type RiskCategory = typeof VALID_RISK_CATEGORIES[number];

export const VALID_SKIP_SECTIONS = [
  "facts", "inferences", "missing_evidence", "checklist", "review_focus",
] as const;
