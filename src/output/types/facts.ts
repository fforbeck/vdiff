export interface Summary {
  description: string;
  systemImplication?: string;
  filesChanged: number;
  linesAdded: number;
  linesRemoved: number;
}

export interface Fact {
  file: string;
  observation: string;
  before?: string;
  after?: string;
}

export interface BehavioralChange {
  type:
    | "signature_changed"
    | "export_removed"
    | "export_added"
    | "error_handling_removed"
    | "error_handling_added"
    | "new_throw"
    | "throw_removed"
    | "new_cross_module_import"
    | "function_grew"
    | "no_test_co_change";
  file: string;
  symbol?: string;
  detail: string;
  before?: string;
  after?: string;
  isNewFile?: boolean;
}

export interface DiffStats {
  filesChanged: number;
  linesAdded: number;
  linesRemoved: number;
  files: string[];
}
