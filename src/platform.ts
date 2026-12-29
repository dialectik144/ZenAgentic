import { accessSync, constants as fsConstants, existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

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

/**
 * Locate an executable on this platform without running it. Used for
 * integration discovery/safety checks (local executables, stdio MCP servers).
 */
export function findExecutable(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const first = command.trim().split(/\s+/)[0] ?? "";
  if (!first) return null;
  const candidates: string[] = [];
  const looksLikePath =
    first.includes("/") || first.includes("\\") || /^[A-Za-z]:/.test(first);
  if (looksLikePath) {
    candidates.push(first);
  } else {
    const pathValue = env.PATH || env.Path || process.env.PATH || process.env.Path || "";
    const exts =
      process.platform === "win32"
        ? (env.PATHEXT || ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)
        : [""];
    for (const dir of pathValue.split(delimiter)) {
      if (!dir) continue;
      for (const ext of exts.length > 0 ? exts : [""]) {
        candidates.push(join(dir, first + (first.toLowerCase().endsWith(ext.toLowerCase()) ? "" : ext)));
      }
      candidates.push(join(dir, first));
    }
  }
  const mode = process.platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK;
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) {
        accessSync(candidate, mode);
        return candidate;
      }
    } catch {
      /* try next */
    }
  }
  return null;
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
