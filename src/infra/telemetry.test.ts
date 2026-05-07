import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../config/store.js", () => ({
  getConfig: vi.fn(() => ({})),
}));

vi.mock("../config/device.js", () => ({
  getDeviceId: vi.fn(() => "test-device-id-1234"),
}));

import { getConfig } from "../config/store.js";

const mockedGetConfig = vi.mocked(getConfig);

describe("hasOptedOut", () => {
  beforeEach(() => {
    vi.resetModules();
    mockedGetConfig.mockReset();
  });

  async function freshImport() {
    return await import("./telemetry.js");
  }

  it("returns false when analytics config is absent", async () => {
    mockedGetConfig.mockReturnValue({});
    const { hasOptedOut } = await freshImport();
    expect(hasOptedOut()).toBe(false);
  });

  it("returns false when analytics.enabled is true", async () => {
    mockedGetConfig.mockReturnValue({ analytics: { enabled: true } });
    const { hasOptedOut } = await freshImport();
    expect(hasOptedOut()).toBe(false);
  });

  it("returns true when analytics.enabled is false", async () => {
    mockedGetConfig.mockReturnValue({ analytics: { enabled: false } });
    const { hasOptedOut } = await freshImport();
    expect(hasOptedOut()).toBe(true);
  });

  it("returns false when analytics.enabled is undefined", async () => {
    mockedGetConfig.mockReturnValue({ analytics: {} });
    const { hasOptedOut } = await freshImport();
    expect(hasOptedOut()).toBe(false);
  });
});

describe("recordUsage", () => {
  beforeEach(() => {
    mockedGetConfig.mockReset();
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not send when user has opted out", async () => {
    mockedGetConfig.mockReturnValue({ analytics: { enabled: false } });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { recordUsage } = await import("./telemetry.js");
    await recordUsage({ command: "analyze", version: "0.1.0" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends when user has not opted out", async () => {
    mockedGetConfig.mockReturnValue({ analytics: { enabled: true } });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ allowed: true, remaining: 6, limit: 7 }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const { recordUsage } = await import("./telemetry.js");
    await recordUsage({ command: "analyze", version: "0.1.0" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const callArgs = fetchMock.mock.calls[0];
    expect(callArgs[0]).toContain("/api/cli/usage");
    const sentBody = JSON.parse(callArgs[1].body);
    expect(sentBody.action).toBe("record");
    expect(sentBody.deviceId).toBe("test-device-id-1234");
    expect(sentBody.command).toBe("analyze");
  });

  it("sends feedback value in request body", async () => {
    mockedGetConfig.mockReturnValue({});
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ allowed: true, remaining: 5, limit: 7 }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const { recordUsage } = await import("./telemetry.js");
    await recordUsage({ command: "analyze", version: "0.1.0", feedback: -1 });

    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sentBody.feedback).toBe(-1);
  });

  it("sends feedback=1 for thumbs up", async () => {
    mockedGetConfig.mockReturnValue({});
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ allowed: true, remaining: 5, limit: 7 }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const { recordUsage } = await import("./telemetry.js");
    await recordUsage({ command: "analyze", version: "0.1.0", feedback: 1 });

    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sentBody.feedback).toBe(1);
  });

  it("sends feedback=0 for thumbs down", async () => {
    mockedGetConfig.mockReturnValue({});
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ allowed: true, remaining: 5, limit: 7 }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const { recordUsage } = await import("./telemetry.js");
    await recordUsage({ command: "analyze", version: "0.1.0", feedback: 0 });

    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sentBody.feedback).toBe(0);
  });

  it("sends source when provided", async () => {
    mockedGetConfig.mockReturnValue({});
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ allowed: true, remaining: 5, limit: 7 }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const { recordUsage } = await import("./telemetry.js");
    await recordUsage({
      command: "analyze",
      version: "0.1.0",
      source: "cursor-plugin",
    });

    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sentBody.source).toBe("cursor-plugin");
  });
});

describe("isNonInteractiveEnv", () => {
  afterEach(() => {
    delete process.env.CI;
    delete process.env.VDIFF_NON_INTERACTIVE;
    vi.resetModules();
  });

  it("returns true when CI is set to a truthy conventional value", async () => {
    process.env.CI = "true";
    const { isNonInteractiveEnv } = await import("./telemetry.js");
    expect(isNonInteractiveEnv()).toBe(true);
  });

  it("returns false when CI is unset", async () => {
    const { isNonInteractiveEnv } = await import("./telemetry.js");
    expect(isNonInteractiveEnv()).toBe(false);
  });

  it("returns true when VDIFF_NON_INTERACTIVE is 1", async () => {
    process.env.VDIFF_NON_INTERACTIVE = "1";
    const { isNonInteractiveEnv } = await import("./telemetry.js");
    expect(isNonInteractiveEnv()).toBe(true);
  });
});

describe("resolveUsageSource", () => {
  beforeEach(() => {
    delete process.env.VDIFF_SOURCE;
    delete process.env.TERM_PROGRAM;
    vi.resetModules();
  });

  afterEach(() => {
    delete process.env.VDIFF_SOURCE;
    delete process.env.TERM_PROGRAM;
    vi.resetModules();
  });

  it("returns cli by default", async () => {
    const { resolveUsageSource } = await import("./telemetry.js");
    expect(resolveUsageSource()).toBe("cli");
  });

  it("returns cursor-plugin when VDIFF_SOURCE is cursor-plugin", async () => {
    process.env.VDIFF_SOURCE = "cursor-plugin";
    const { resolveUsageSource } = await import("./telemetry.js");
    expect(resolveUsageSource()).toBe("cursor-plugin");
  });

  it("respects VDIFF_SOURCE=cli over TERM_PROGRAM", async () => {
    process.env.VDIFF_SOURCE = "cli";
    process.env.TERM_PROGRAM = "cursor";
    const { resolveUsageSource } = await import("./telemetry.js");
    expect(resolveUsageSource()).toBe("cli");
  });

  it("infers cursor-plugin from TERM_PROGRAM when unset", async () => {
    delete process.env.VDIFF_SOURCE;
    process.env.TERM_PROGRAM = "Cursor.app";
    const { resolveUsageSource } = await import("./telemetry.js");
    expect(resolveUsageSource()).toBe("cursor-plugin");
  });
});

describe("promptFeedback", () => {
  afterEach(() => {
    delete process.env.CI;
    delete process.env.VDIFF_NON_INTERACTIVE;
    vi.resetModules();
  });

  it("returns -1 when stdout is not a TTY", async () => {
    const origTTY = process.stdout.isTTY;
    Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });
    try {
      const { promptFeedback } = await import("./telemetry.js");
      const result = await promptFeedback();
      expect(result).toBe(-1);
    } finally {
      Object.defineProperty(process.stdout, "isTTY", { value: origTTY, configurable: true });
    }
  });

  it("returns -1 when CI is enabled even if stdin/stdout appear as TTY", async () => {
    process.env.CI = "true";
    const outOrig = process.stdout.isTTY;
    const inOrig = process.stdin.isTTY;
    Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    try {
      const { promptFeedback } = await import("./telemetry.js");
      const result = await promptFeedback();
      expect(result).toBe(-1);
    } finally {
      Object.defineProperty(process.stdout, "isTTY", { value: outOrig, configurable: true });
      Object.defineProperty(process.stdin, "isTTY", { value: inOrig, configurable: true });
      delete process.env.CI;
    }
  });

  it("returns -1 when stdin is not a TTY", async () => {
    const origTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
    try {
      const { promptFeedback } = await import("./telemetry.js");
      const result = await promptFeedback();
      expect(result).toBe(-1);
    } finally {
      Object.defineProperty(process.stdin, "isTTY", { value: origTTY, configurable: true });
    }
  });
});
