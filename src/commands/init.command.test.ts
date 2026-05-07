import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  getConfig: vi.fn(() => ({})),
  setConfigValue: vi.fn(),
  recordUsage: vi.fn(() => Promise.resolve()),
  resolveUsageSource: vi.fn(() => "cli" as const),
  complete: vi.fn(() => Promise.resolve({ text: "OK" })),
  detectProvider: vi.fn(() => "anthropic" as const),
  existsSync: vi.fn((_path: Parameters<typeof import("fs").existsSync>[0]) => false),
  getGitRepoRoot: vi.fn(() => "/tmp/vdiff-test-repo" as string | null),
}));

vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs")>();
  return {
    ...actual,
    existsSync: ((...args: Parameters<typeof actual.existsSync>) =>
      h.existsSync(...args)) as typeof actual.existsSync,
  };
});

vi.mock("../config/store.js", () => ({
  getConfig: h.getConfig,
  setConfigValue: h.setConfigValue,
}));

vi.mock("../infra/telemetry.js", () => ({
  recordUsage: h.recordUsage,
  resolveUsageSource: h.resolveUsageSource,
}));

vi.mock("../llm/client.js", () => ({
  createLLMClient: vi.fn(() => ({ complete: h.complete })),
  detectProvider: h.detectProvider,
}));

vi.mock("../util/git.js", () => ({
  getGitRepoRoot: h.getGitRepoRoot,
}));

vi.mock("@inquirer/prompts", () => ({
  select: vi.fn(),
  password: vi.fn(),
  confirm: vi.fn(),
  checkbox: vi.fn(),
}));

import { initCommand } from "./init.js";
import type { UsageRecordMeta } from "../infra/telemetry.js";

describe("initCommand (--non-interactive)", () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    h.getConfig.mockReturnValue({});
    h.complete.mockResolvedValue({ text: "OK" });
    h.detectProvider.mockReturnValue("anthropic");
    h.existsSync.mockReturnValue(false);
    h.getGitRepoRoot.mockReturnValue("/tmp/vdiff-test-repo");
    process.exitCode = 0;
    exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    exitSpy?.mockRestore();
    process.exitCode = 0;
  });

  async function parseInit(extraArgs: string[]) {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await initCommand.parseAsync(extraArgs, { from: "user" });
    } finally {
      log.mockRestore();
      err.mockRestore();
    }
  }

  it("requires --key with --non-interactive", async () => {
    await parseInit(["--non-interactive"]);
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(h.recordUsage).not.toHaveBeenCalled();
  });

  it("rejects invalid --provider", async () => {
    await parseInit(["--non-interactive", "--key", "sk-test-key", "--provider", "mistral"]);
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(h.setConfigValue).not.toHaveBeenCalled();
  });

  it("exits when API key validation fails", async () => {
    h.complete.mockRejectedValueOnce(new Error("invalid key"));
    await parseInit(["--non-interactive", "--key", "bad-key", "--skip-graph"]);
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(h.recordUsage).not.toHaveBeenCalled();
  });

  it("saves LLM config and records usage when key validates with --skip-graph", async () => {
    await parseInit(["--non-interactive", "--key", "sk-ant-test123456789012", "--skip-graph", "--provider", "anthropic"]);

    expect(h.setConfigValue).toHaveBeenCalledWith("llm.provider", "anthropic", true);
    expect(h.setConfigValue).toHaveBeenCalledWith("llm.apiKey", "sk-ant-test123456789012", true);
    expect(h.recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "init",
        exitCode: 0,
        source: "cli",
      }),
    );
    const calls = h.recordUsage.mock.calls as unknown as [UsageRecordMeta][];
    const payload = calls[0]?.[0];
    expect(payload).toBeDefined();
    expect(String(payload!.flags)).toContain("non-interactive");
    expect(String(payload!.flags)).toContain("graph-skipped");
  });

  it("records graph-existing when skip-graph omitted and graph file exists", async () => {
    h.existsSync.mockReturnValue(true);
    await parseInit(["--non-interactive", "--key", "sk-ant-test123456789012"]);

    expect(h.recordUsage).toHaveBeenCalled();
    const calls = h.recordUsage.mock.calls as unknown as [UsageRecordMeta][];
    const payload = calls[0]?.[0];
    expect(payload).toBeDefined();
    expect(String(payload!.flags)).toContain("graph-existing");
    expect(String(payload!.flags)).not.toContain("graph-skipped");
  });
});
