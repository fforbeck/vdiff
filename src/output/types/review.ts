export interface ChecklistItem {
  file: string;
  action: string;
}

export interface ReviewFocusItem {
  priority: number;
  file: string;
  lines: number[];
  reason: string;
}

export type SpecAlignmentStatus = "implemented" | "partial" | "not_addressed" | "contradicted";

export interface SpecAlignment {
  requirement: string;
  status: SpecAlignmentStatus;
  evidence: string;
  file?: string;
}
