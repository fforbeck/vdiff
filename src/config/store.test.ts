import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "fs";
import { join } from "path";
import { homedir } from "os";

const GLOBAL_DIR = join(homedir(), ".vdiff");
const GLOBAL_FILE = join(GLOBAL_DIR, "config.json");
const LOCAL_DIR = ".vdiff";
const LOCAL_FILE = join(LOCAL_DIR, "config.json");

let savedGlobal: string | null = null;
let savedLocal: string | null = null;

function backupFile(path: string): string | null {
  try {
    const { readFileSync } = require("fs");
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}

function restoreFile(path: string, content: string | null): void {
  if (content === null) {
    try { rmSync(path); } catch { /* noop */ }
  } else {
    writeFileSync(path, content);
  }
}

beforeEach(() => {
  savedGlobal = backupFile(GLOBAL_FILE);
  savedLocal = backupFile(LOCAL_FILE);
  vi.resetModules();
});

afterEach(() => {
  restoreFile(GLOBAL_FILE, savedGlobal);
  restoreFile(LOCAL_FILE, savedLocal);
});

async function freshImport() {
  return await import("./store.js");
}

describe("normalizeConfig — analytics", () => {
  it("normalizes analytics.enabled boolean true", async () => {
    writeFileSync(GLOBAL_FILE, JSON.stringify({ analytics: { enabled: true } }));
    try { rmSync(LOCAL_FILE); } catch { /* noop */ }
    const { getConfig } = await freshImport();
    const config = getConfig();
    expect(config.analytics?.enabled).toBe(true);
  });

  it("normalizes analytics.enabled string 'true' to boolean true", async () => {
    writeFileSync(GLOBAL_FILE, JSON.stringify({ analytics: { enabled: "true" } }));
    try { rmSync(LOCAL_FILE); } catch { /* noop */ }
    const { getConfig } = await freshImport();
    const config = getConfig();
    expect(config.analytics?.enabled).toBe(true);
  });

  it("normalizes analytics.enabled boolean false", async () => {
    writeFileSync(GLOBAL_FILE, JSON.stringify({ analytics: { enabled: false } }));
    try { rmSync(LOCAL_FILE); } catch { /* noop */ }
    const { getConfig } = await freshImport();
    const config = getConfig();
    expect(config.analytics?.enabled).toBe(false);
  });

  it("normalizes analytics.enabled string 'false' to boolean false", async () => {
    writeFileSync(GLOBAL_FILE, JSON.stringify({ analytics: { enabled: "false" } }));
    try { rmSync(LOCAL_FILE); } catch { /* noop */ }
    const { getConfig } = await freshImport();
    const config = getConfig();
    expect(config.analytics?.enabled).toBe(false);
  });

  it("returns undefined analytics when not present in config", async () => {
    writeFileSync(GLOBAL_FILE, JSON.stringify({ llm: { provider: "anthropic" } }));
    try { rmSync(LOCAL_FILE); } catch { /* noop */ }
    const { getConfig } = await freshImport();
    const config = getConfig();
    expect(config.analytics).toBeUndefined();
  });

  it("local analytics overrides global analytics", async () => {
    writeFileSync(GLOBAL_FILE, JSON.stringify({ analytics: { enabled: true } }));
    mkdirSync(LOCAL_DIR, { recursive: true });
    writeFileSync(LOCAL_FILE, JSON.stringify({ analytics: { enabled: false } }));
    const { getConfig } = await freshImport();
    const config = getConfig();
    expect(config.analytics?.enabled).toBe(false);
  });
});

describe("setConfigValue — analytics", () => {
  it("sets analytics.enabled via setConfigValue", async () => {
    writeFileSync(GLOBAL_FILE, JSON.stringify({}));
    try { rmSync(LOCAL_FILE); } catch { /* noop */ }
    const { setConfigValue, getConfig } = await freshImport();
    setConfigValue("analytics.enabled", "false", true);
    const config = getConfig();
    expect(config.analytics?.enabled).toBe(false);
  });

  it("round-trips analytics.enabled through set and get", async () => {
    writeFileSync(GLOBAL_FILE, JSON.stringify({}));
    try { rmSync(LOCAL_FILE); } catch { /* noop */ }
    const { setConfigValue, getConfig } = await freshImport();

    setConfigValue("analytics.enabled", "true", true);
    expect(getConfig().analytics?.enabled).toBe(true);

    setConfigValue("analytics.enabled", "false", true);
    expect(getConfig().analytics?.enabled).toBe(false);
  });
});

describe("getConfig merge and helpers", () => {
  it("merges local llm over global", async () => {
    writeFileSync(
      GLOBAL_FILE,
      JSON.stringify({ llm: { provider: "openai", model: "gpt-global" } }),
    );
    mkdirSync(LOCAL_DIR, { recursive: true });
    writeFileSync(
      LOCAL_FILE,
      JSON.stringify({ llm: { model: "gpt-local" } }),
    );
    const { getConfig } = await freshImport();
    const config = getConfig();
    expect(config.llm?.provider).toBe("openai");
    expect(config.llm?.model).toBe("gpt-local");
  });

  it("ignores invalid JSON so getConfig still merges cleanly", async () => {
    writeFileSync(GLOBAL_FILE, "{not json");
    try { rmSync(LOCAL_FILE); } catch { /* noop */ }
    const { getConfig } = await freshImport();
    expect(getConfig()).toEqual({});
  });

  it("getConfigValue reads nested keys", async () => {
    writeFileSync(GLOBAL_FILE, JSON.stringify({ llm: { apiKey: "secret" } }));
    try { rmSync(LOCAL_FILE); } catch { /* noop */ }
    const { getConfigValue } = await freshImport();
    expect(getConfigValue("llm.apiKey", true)).toBe("secret");
    expect(getConfigValue("llm.missing", true)).toBeUndefined();
  });

  it("listConfig flattens nested objects", async () => {
    writeFileSync(
      GLOBAL_FILE,
      JSON.stringify({ llm: { provider: "anthropic" }, output: { format: "json" } }),
    );
    try { rmSync(LOCAL_FILE); } catch { /* noop */ }
    const { listConfig } = await freshImport();
    const flat = listConfig(true);
    expect(flat["llm.provider"]).toBe("anthropic");
    expect(flat["output.format"]).toBe("json");
  });
});
