import { describe, it, expect } from "vitest";
import { execFileSync } from "child_process";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "vdiff-stop-reminder.js");

function runHook(stdin: string): string {
  return execFileSync(process.execPath, [SCRIPT], {
    input: stdin,
    encoding: "utf-8",
    maxBuffer: 1_000_000,
  }).trimEnd();
}

describe("vdiff-stop-reminder.js (Cursor stop hook)", () => {
  it("emits followup_message when status is completed and loop_count is 0", () => {
    const parsed = JSON.parse(runHook(JSON.stringify({ status: "completed", loop_count: 0 })));
    expect(parsed.followup_message).toContain("vdiff");
    expect(parsed.followup_message).toContain("--staged");
    expect(parsed.followup_message).toContain("--dry-run");
  });

  it("treats missing loop_count as 0", () => {
    const parsed = JSON.parse(runHook(JSON.stringify({ status: "completed" })));
    expect(parsed.followup_message).toBeDefined();
    expect(parsed.followup_message.length).toBeGreaterThan(0);
  });

  it("does not emit followup_message when loop_count > 0", () => {
    const parsed = JSON.parse(
      runHook(JSON.stringify({ status: "completed", loop_count: 1 })),
    );
    expect(parsed).toEqual({});
  });

  it("does not emit followup_message when status is not completed", () => {
    for (const status of ["pending", "failed", "", undefined]) {
      const parsed = JSON.parse(
        runHook(JSON.stringify({ status, loop_count: 0 })),
      );
      expect(parsed).toEqual({});
    }
  });

  it("outputs {} for invalid JSON", () => {
    expect(runHook("{not-json")).toBe("{}");
    expect(runHook("{")).toBe("{}");
  });

  it("outputs {} when stdin is empty", () => {
    expect(runHook("")).toBe("{}");
  });

  it("defaults non-numeric loop_count to 0 (same as omitting loop_count)", () => {
    const parsed = JSON.parse(
      runHook(JSON.stringify({ status: "completed", loop_count: "not-a-number" })),
    );
    expect(parsed.followup_message).toBeDefined();
  });
});
