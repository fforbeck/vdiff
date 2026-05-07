#!/usr/bin/env node
/**
 * Cursor `stop` hook: after a completed agent turn, inject one optional follow-up
 * user message suggesting vdiff. See https://cursor.com/docs/hooks.md (stop hook).
 *
 * Emits followup_message only when status === "completed" and loop_count === 0
 * so we do not chain reminders. Hook loop_limit should stay low (see hooks.json).
 */

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => {
  buf += c;
});
process.stdin.on("end", () => {
  let out = {};
  try {
    const j = JSON.parse(buf || "{}");
    const status = j.status;
    const loop = typeof j.loop_count === "number" ? j.loop_count : 0;
    if (status === "completed" && loop === 0) {
      out = {
        followup_message:
          "Reminder: If you changed code in this repo, consider verifying the diff with vdiff (`vdiff --staged --format json --no-feedback` or `vdiff --dry-run --format json`; requires `vdiff` on PATH and CLI config). See `cli/AGENTS.md`.",
      };
    }
  } catch {
    out = {};
  }
  process.stdout.write(JSON.stringify(out));
});
