import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { existsSync, readFileSync, rmSync, mkdirSync } from "fs";
import { join } from "path";
import { homedir } from "os";

const DEVICE_DIR = join(homedir(), ".vdiff");
const DEVICE_FILE = join(DEVICE_DIR, "device.json");

let savedDevice: string | null = null;

function backupFile(path: string): string | null {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}

function restoreFile(path: string, content: string | null): void {
  const { writeFileSync } = require("fs");
  if (content === null) {
    try { rmSync(path); } catch { /* noop */ }
  } else {
    writeFileSync(path, content);
  }
}

beforeEach(() => {
  savedDevice = backupFile(DEVICE_FILE);
  vi.resetModules();
});

afterEach(() => {
  restoreFile(DEVICE_FILE, savedDevice);
});

describe("getDeviceId", () => {
  it("returns a 32-character hex string", async () => {
    try { rmSync(DEVICE_FILE); } catch { /* noop */ }
    const { getDeviceId } = await import("./device.js");
    const id = getDeviceId();
    expect(id).toMatch(/^[a-f0-9]{32}$/);
  });

  it("persists to device.json on first call", async () => {
    try { rmSync(DEVICE_FILE); } catch { /* noop */ }
    const { getDeviceId } = await import("./device.js");
    const id = getDeviceId();

    expect(existsSync(DEVICE_FILE)).toBe(true);
    const data = JSON.parse(readFileSync(DEVICE_FILE, "utf-8"));
    expect(data.deviceId).toBe(id);
    expect(data.createdAt).toBeDefined();
  });

  it("returns the same ID on subsequent calls (cached)", async () => {
    try { rmSync(DEVICE_FILE); } catch { /* noop */ }
    const { getDeviceId } = await import("./device.js");
    const first = getDeviceId();
    const second = getDeviceId();
    expect(first).toBe(second);
  });

  it("reads existing device.json instead of regenerating", async () => {
    const existing = { deviceId: "a".repeat(32), createdAt: "2026-01-01T00:00:00Z" };
    mkdirSync(DEVICE_DIR, { recursive: true });
    const { writeFileSync } = require("fs");
    writeFileSync(DEVICE_FILE, JSON.stringify(existing));

    const { getDeviceId } = await import("./device.js");
    const id = getDeviceId();
    expect(id).toBe("a".repeat(32));
  });

  it("regenerates if device.json is corrupted", async () => {
    mkdirSync(DEVICE_DIR, { recursive: true });
    const { writeFileSync } = require("fs");
    writeFileSync(DEVICE_FILE, "not json");

    const { getDeviceId } = await import("./device.js");
    const id = getDeviceId();
    expect(id).toMatch(/^[a-f0-9]{32}$/);
  });

  it("regenerates if device.json has no deviceId field", async () => {
    mkdirSync(DEVICE_DIR, { recursive: true });
    const { writeFileSync } = require("fs");
    writeFileSync(DEVICE_FILE, JSON.stringify({ createdAt: "2026-01-01" }));

    const { getDeviceId } = await import("./device.js");
    const id = getDeviceId();
    expect(id).toMatch(/^[a-f0-9]{32}$/);
  });
});
