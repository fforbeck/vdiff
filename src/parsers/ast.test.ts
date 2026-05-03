import { describe, it, expect } from "vitest";
import {
  detectTestCoChanges,
  formatBehavioralChangesForLLM,
  detectBehavioralChanges,
} from "./ast.js";
import type { BehavioralChange } from "./ast.js";

describe("detectTestCoChanges", () => {
  it("returns empty when no source files", () => {
    expect(detectTestCoChanges([])).toEqual([]);
    expect(detectTestCoChanges(["pkg/readme.md"])).toEqual([]);
  });

  it("flags source files without a matching test in the diff", () => {
    const changes = detectTestCoChanges(["src/auth/login.ts", "src/other.test.ts"]);
    expect(changes).toHaveLength(1);
    expect(changes[0].type).toBe("no_test_co_change");
    expect(changes[0].file).toBe("src/auth/login.ts");
  });

  it("does not flag when paired test file is present", () => {
    expect(
      detectTestCoChanges(["src/auth/login.ts", "src/auth/login.test.ts"])
    ).toEqual([]);
  });
});

describe("formatBehavioralChangesForLLM", () => {
  it("returns empty string for no changes", () => {
    expect(formatBehavioralChangesForLLM([])).toBe("");
  });

  it("formats entries with optional symbol and before/after", () => {
    const changes: BehavioralChange[] = [
      {
        type: "signature_changed",
        file: "api.ts",
        symbol: "fetchUser",
        detail: "Return type narrowed",
        before: "Promise<User | null>",
        after: "Promise<User>",
      },
      {
        type: "export_removed",
        file: "legacy.ts",
        detail: "Removed default export",
        before: "default",
      },
    ];
    const out = formatBehavioralChangesForLLM(changes);
    expect(out).toContain("Behavioral Changes");
    expect(out).toContain("fetchUser");
    expect(out).toContain("Promise<User>");
    expect(out).toContain("(was:");
  });
});

describe("detectBehavioralChanges", () => {
  it("returns empty when no parsable language extensions", async () => {
    const out = await detectBehavioralChanges(
      "diff --git a/README.md b/README.md",
      {
        filesChanged: 1,
        linesAdded: 1,
        linesRemoved: 0,
        files: ["README.md"],
      }
    );
    expect(out).toEqual([]);
  });
});
