import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { promisify } from "util";
import type { ExecFileException } from "child_process";

const execFileMock = vi.hoisted(() => vi.fn());

vi.mock("child_process", () => {
  const fn = execFileMock;
  (fn as any)[promisify.custom] = (...callArgs: unknown[]) =>
    new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      fn(...callArgs, (err: ExecFileException | null, stdout?: string, stderr?: string) => {
        if (err) reject(err);
        else resolve({ stdout: stdout ?? "", stderr: stderr ?? "" });
      });
    });
  return { execFile: fn };
});

function gitFailure(stderr?: string): ExecFileException {
  const err = new Error(stderr ?? "git failed") as ExecFileException;
  err.code = 1;
  err.stderr = stderr ?? "";
  return err;
}

/** Last argument is always the Node execFile callback: (err, stdout, stderr) => void */
function execCallback(rest: unknown[]): (err: ExecFileException | null, stdout?: string, stderr?: string) => void {
  const cb = rest[rest.length - 1];
  if (typeof cb !== "function") throw new Error("execFile: missing callback");
  return cb as (err: ExecFileException | null, stdout?: string, stderr?: string) => void;
}

describe("getDiff (git integration)", () => {
  beforeEach(() => {
    execFileMock.mockReset();
    vi.resetModules();
  });

  afterEach(() => {
    vi.resetModules();
  });

  it("uses merge-base then diff for options.base", async () => {
    execFileMock.mockImplementation((cmd: string, args: string[], ...rest: unknown[]) => {
      const cb = execCallback(rest);
      if (args[0] === "merge-base" && args[1] === "main" && args[2] === "HEAD") {
        cb(null, "abc123\n", "");
        return;
      }
      if (args[0] === "diff" && args[1] === "abc123..HEAD") {
        cb(null, "diff --git a/x b/x\n", "");
        return;
      }
      cb(gitFailure("unexpected"));
    });

    const { getDiff } = await import("./diff.js");
    const r = await getDiff({ base: "main" });
    expect(r.resolvedMode).toBe("branch");
    expect(r.diff).toContain("diff --git");
  });

  it("throws when merge-base fails for base", async () => {
    execFileMock.mockImplementation((_cmd: string, args: string[], ...rest: unknown[]) => {
      const cb = execCallback(rest);
      if (args[0] === "merge-base") {
        cb(gitFailure());
        return;
      }
      cb(gitFailure());
    });

    const { getDiff } = await import("./diff.js");
    await expect(getDiff({ base: "missing-branch" })).rejects.toThrow(/Cannot find merge-base/);
  });

  it("uses git show for options.commit", async () => {
    execFileMock.mockImplementation((cmd: string, args: string[], ...rest: unknown[]) => {
      const cb = execCallback(rest);
      if (args[0] === "show" && args[1] === "deadbeef" && args[2] === "--format=") {
        cb(null, "commit diff\n", "");
        return;
      }
      cb(gitFailure());
    });

    const { getDiff } = await import("./diff.js");
    const r = await getDiff({ commit: "deadbeef" });
    expect(r.resolvedMode).toBe("commit");
    expect(r.diff).toBe("commit diff\n");
  });

  it("uses diff HEAD for options.all", async () => {
    execFileMock.mockImplementation((_cmd: string, args: string[], ...rest: unknown[]) => {
      const cb = execCallback(rest);
      if (args[0] === "diff" && args[1] === "HEAD") {
        cb(null, "all diff\n", "");
        return;
      }
      cb(gitFailure());
    });

    const { getDiff } = await import("./diff.js");
    const r = await getDiff({ all: true });
    expect(r.resolvedMode).toBe("all");
    expect(r.diff).toBe("all diff\n");
  });

  it("uses diff --staged when options.staged", async () => {
    execFileMock.mockImplementation((_cmd: string, args: string[], ...rest: unknown[]) => {
      const cb = execCallback(rest);
      if (args[0] === "diff" && args[1] === "--staged") {
        cb(null, "staged diff\n", "");
        return;
      }
      cb(gitFailure());
    });

    const { getDiff } = await import("./diff.js");
    const r = await getDiff({ staged: true });
    expect(r.resolvedMode).toBe("staged");
    expect(r.diff).toBe("staged diff\n");
  });

  it("auto: staged changes → diff --staged and unstagedCount", async () => {
    execFileMock.mockImplementation((_cmd: string, args: string[], ...rest: unknown[]) => {
      const cb = execCallback(rest);
      if (args[0] === "diff" && args[1] === "--staged" && args[2] === "--quiet") {
        cb(gitFailure());
        return;
      }
      if (args[0] === "diff" && args[1] === "--name-only") {
        cb(null, "a.ts\nb.ts\n", "");
        return;
      }
      if (args[0] === "diff" && args[1] === "--staged" && args.length === 2) {
        cb(null, "staged hunk\n", "");
        return;
      }
      cb(gitFailure(`unexpected: ${args.join(" ")}`));
    });

    const { getDiff } = await import("./diff.js");
    const r = await getDiff({});
    expect(r.resolvedMode).toBe("staged");
    expect(r.unstagedCount).toBe(2);
    expect(r.diff).toBe("staged hunk\n");
  });

  it("auto: no staged changes → unstaged diff", async () => {
    execFileMock.mockImplementation((_cmd: string, args: string[], ...rest: unknown[]) => {
      const cb = execCallback(rest);
      if (args[0] === "diff" && args[1] === "--staged" && args[2] === "--quiet") {
        cb(null, "", "");
        return;
      }
      if (args[0] === "diff" && args.length === 1) {
        cb(null, "working tree\n", "");
        return;
      }
      cb(gitFailure());
    });

    const { getDiff } = await import("./diff.js");
    const r = await getDiff({});
    expect(r.resolvedMode).toBe("unstaged");
    expect(r.diff).toBe("working tree\n");
    expect(r.unstagedCount).toBeUndefined();
  });

  it("propagates stderr when final git diff fails", async () => {
    execFileMock.mockImplementation((_cmd: string, args: string[], ...rest: unknown[]) => {
      const cb = execCallback(rest);
      if (args[0] === "diff" && args[1] === "--staged" && args[2] === "--quiet") {
        cb(null, "", "");
        return;
      }
      if (args[0] === "diff" && args.length === 1) {
        const err = gitFailure("not a git repo");
        err.stderr = "not a git repo";
        cb(err);
        return;
      }
      cb(gitFailure());
    });

    const { getDiff } = await import("./diff.js");
    await expect(getDiff({})).rejects.toThrow(/Failed to get diff/);
  });
});
