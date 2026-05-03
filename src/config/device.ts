import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from "fs";
import { homedir, hostname, platform, arch, userInfo } from "os";
import { join } from "path";
import { createHash, randomBytes } from "crypto";

const DEVICE_DIR = join(homedir(), ".vdiff");
const DEVICE_FILE = join(DEVICE_DIR, "device.json");

interface DeviceInfo {
  deviceId: string;
  createdAt: string;
}

let cachedId: string | null = null;

function computeDeviceId(): string {
  let username = "";
  try {
    username = userInfo().username;
  } catch {
    username = homedir();
  }
  const salt = randomBytes(8).toString("hex");
  const raw = `vdiff:${hostname()}:${platform()}:${arch()}:${username}:${salt}`;
  return createHash("sha256").update(raw).digest("hex").slice(0, 32);
}

export function getDeviceId(): string {
  if (cachedId) return cachedId;

  if (existsSync(DEVICE_FILE)) {
    try {
      const data = JSON.parse(readFileSync(DEVICE_FILE, "utf-8")) as DeviceInfo;
      if (data.deviceId) {
        cachedId = data.deviceId;
        return cachedId;
      }
    } catch {
      /* regenerate */
    }
  }

  const deviceId = computeDeviceId();

  const info: DeviceInfo = {
    deviceId,
    createdAt: new Date().toISOString(),
  };

  if (!existsSync(DEVICE_DIR)) {
    mkdirSync(DEVICE_DIR, { recursive: true, mode: 0o700 });
  }
  writeFileSync(DEVICE_FILE, JSON.stringify(info, null, 2), { mode: 0o600 });

  cachedId = deviceId;
  return deviceId;
}
