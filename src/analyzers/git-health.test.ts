import { describe, it, expect } from "vitest";
import { computeGitHealth } from "./git-health.js";

describe("computeGitHealth", () => {
  it("returns a result inside a git repo", () => {
    const result = computeGitHealth();
    expect(result).not.toBeNull();
    expect(result!.velocity).toBeDefined();
    expect(result!.velocity.commitsLast30d).toBeGreaterThanOrEqual(0);
    expect(result!.velocity.perWeek).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(result!.churn)).toBe(true);
    expect(Array.isArray(result!.busFactor)).toBe(true);
  });

  it("churn entries have expected shape", () => {
    const result = computeGitHealth();
    if (!result || result.churn.length === 0) return;

    const entry = result.churn[0];
    expect(typeof entry.file).toBe("string");
    expect(typeof entry.commits).toBe("number");
    expect(typeof entry.authors).toBe("number");
    expect(entry.commits).toBeGreaterThan(0);
    expect(entry.authors).toBeGreaterThan(0);
  });

  it("churn is sorted by commits descending", () => {
    const result = computeGitHealth();
    if (!result || result.churn.length < 2) return;

    for (let i = 1; i < result.churn.length; i++) {
      expect(result.churn[i - 1].commits).toBeGreaterThanOrEqual(result.churn[i].commits);
    }
  });

  it("returns null for non-git directory", () => {
    const result = computeGitHealth("/tmp");
    expect(result).toBeNull();
  });

  it("returns null for nonexistent cwd path", () => {
    const result = computeGitHealth("/nonexistent/path/that/does/not/exist");
    expect(result).toBeNull();
  });

  it("returns null for cwd pointing to a file instead of directory", () => {
    const result = computeGitHealth("/etc/hostname");
    expect(result).toBeNull();
  });

  it("bus factor entries have expected shape", () => {
    const result = computeGitHealth();
    if (!result || result.busFactor.length === 0) return;

    const entry = result.busFactor[0];
    expect(typeof entry.file).toBe("string");
    expect(typeof entry.author).toBe("string");
    expect(typeof entry.commits).toBe("number");
    expect(entry.commits).toBeGreaterThanOrEqual(3);
  });
});
