import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface SystemEnvironment {
  platform: NodeJS.Platform;
  arch: string;
  node: string;
  environment: "windows" | "termux" | "termux-proot" | "linux" | "macos";
  termux: boolean;
  proot: boolean;
  description: string;
}

/**
 * Lightweight platform adapter: all OS-specific path/environment probes live
 * here so the rest of the application stays cross-platform.
 */
export function openCodeStateDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env.HOME || env.USERPROFILE || homedir();
  const dirs: string[] = [];
  if (env.XDG_STATE_HOME) dirs.push(join(env.XDG_STATE_HOME, "opencode"));
  dirs.push(join(home, ".local", "state", "opencode"));
  if (env.LOCALAPPDATA) {
    dirs.push(join(env.LOCALAPPDATA, "opencode", "state"));
    dirs.push(join(env.LOCALAPPDATA, "opencode"));
  }
  if (env.APPDATA) dirs.push(join(env.APPDATA, "opencode"));
  // Legacy OpenCode config directory (password only in old versions).
  dirs.push(join(home, ".config", "opencode"));
  return [...new Set(dirs)];
}

export function detectEnvironment(env: NodeJS.ProcessEnv = process.env): SystemEnvironment {
  const platform = process.platform;
  const termux = existsSync("/data/data/com.termux") || Boolean(env.TERMUX_VERSION || env.PREFIX);
  let proot = false;
  try {
    const release = readFileSync("/proc/version", "utf8");
    proot = /proot/i.test(release);
  } catch {
    /* not linux */
  }
  let environment: SystemEnvironment["environment"];
  if (platform === "win32") environment = "windows";
  else if (platform === "darwin") environment = "macos";
  else if (termux && proot) environment = "termux-proot";
  else if (termux) environment = "termux";
  else environment = "linux";
  const descriptions: Record<SystemEnvironment["environment"], string> = {
    windows: "Windows",
    termux: "Android Termux",
    "termux-proot": "Android Termux (Ubuntu proot)",
    linux: "Linux",
    macos: "macOS",
  };
  return {
    platform,
    arch: process.arch,
    node: process.version,
    environment,
    termux,
    proot,
    description: descriptions[environment],
  };
}
