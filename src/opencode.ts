import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { detectEnvironment, openCodeStateDirs } from "./platform.js";

export { detectEnvironment, openCodeStateDirs } from "./platform.js";
export type { SystemEnvironment } from "./platform.js";

/**
 * ZenAgentic ↔ OpenCode integration.
 *
 * Uses the documented OpenCode v2 HTTP API (OpenAPI 3.1 document served at
 * `/openapi.json` on an authenticated OpenCode server).
 *
 * Authentication: HTTP Basic with fixed username `opencode` and the password
 * from the running OpenCode service registration file, or from
 * OPENCODE_PASSWORD / OPENCODE_SERVER_PASSWORD. Secrets are read at runtime,
 * held in memory only, never logged, never returned to the browser and never
 * written to the ZenAgentic database.
 */

export interface OpenCodeService {
  url: string;
  password: string;
  version?: string;
  pid?: number;
  source: string;
}

export class OpenCodeError extends Error {
  readonly status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "OpenCodeError";
    this.status = status;
  }
}

export interface PermissionRule {
  action: string;
  resource: string;
  effect: "allow" | "ask" | "deny";
}

/**
 * Session permission ruleset applied on top of the OpenCode agent rules
 * (last match wins). It allows reading/searching the selected workspace and
 * asks for edits and commands, while blocking access outside the workspace,
 * subagents, browser/image generation and network fetches by default.
 */
export const CODING_PERMISSIONS: PermissionRule[] = [
  { action: "*", resource: "*", effect: "deny" },
  { action: "read", resource: "*", effect: "allow" },
  { action: "read", resource: "*.env.example", effect: "allow" },
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "glob", resource: "*", effect: "allow" },
  { action: "grep", resource: "*", effect: "allow" },
  { action: "edit", resource: "*", effect: "ask" },
  { action: "shell", resource: "*", effect: "ask" },
  { action: "shell", resource: "git status *", effect: "allow" },
  { action: "shell", resource: "git diff *", effect: "allow" },
  { action: "shell", resource: "git log *", effect: "allow" },
  { action: "shell", resource: "git show *", effect: "allow" },
  { action: "external_directory", resource: "*", effect: "deny" },
  { action: "webfetch", resource: "*", effect: "ask" },
  { action: "websearch", resource: "*", effect: "ask" },
  { action: "subagent", resource: "*", effect: "deny" },
  { action: "question", resource: "*", effect: "deny" },
  { action: "skill", resource: "*", effect: "deny" },
  { action: "browser", resource: "*", effect: "deny" },
  { action: "execute", resource: "*", effect: "deny" },
  { action: "generate_image", resource: "*", effect: "deny" },
];

const SENSITIVE_PATH =
  /(^|\/)(\.env(\..*)?|[^/]*\.pem|[^/]*\.key|id_rsa[^/]*|id_ed25519[^/]*|[^/]*credentials[^/]*|[^/]*secret[^/]*|\.ssh|\.gnupg|[^/]*keystore[^/]*)$/i;

const DANGEROUS_SHELL =
  /\b(rm|rmdir|dd|mkfs|sudo|chmod|chown|shutdown|reboot|kill|pkill)\b|\bgit\s+(push|reset\s+--hard|clean)\b|\bnpm\s+publish\b|\b(docker|kubectl|terraform|aws|gcloud|az|vercel|netlify|heroku|fly|railway|ssh|scp)\b|(\bcurl\b|\bwget\b)|>\s*\//i;

function pathEscapesWorkspace(raw: string, workspace: string): boolean {
  const value = raw.trim().replace(/^["']|["']$/g, "");
  if (!value) return false;
  if (
    /(^|[^A-Za-z0-9_])~(\/|\\|$)/.test(value) ||
    /\$\{?HOME\}?/i.test(value) ||
    /%USERPROFILE%/i.test(value)
  ) {
    return true;
  }
  if (/^[A-Za-z]:[\\/]/.test(value)) {
    if (process.platform !== "win32") return true;
    const ws = resolve(workspace);
    const rel = relative(ws, resolve(value));
    if (rel.startsWith("..") || isAbsolute(rel)) return true;
  } else if (value.startsWith("/")) {
    const ws = resolve(workspace);
    const rel = relative(ws, resolve(value));
    if (rel.startsWith("..") || isAbsolute(rel)) return true;
  }
  // Any parent traversal token is conservatively blocked: shell cwd changes
  // make its real target ambiguous, so approval must not assume it is safe.
  if (value.split(/[\\/]/).includes("..")) return true;
  // Existing symlinks are resolved too: a symlink inside the workspace that
  // points outside must not be usable through an approved request.
  try {
    const ws = existsSync(workspace) ? realpathSync(workspace) : resolve(workspace);
    const candidate = isAbsolute(value) ? value : resolve(workspace, value);
    if (existsSync(candidate)) {
      const real = realpathSync(candidate);
      const rel = relative(ws, real);
      if (rel.startsWith("..") || isAbsolute(rel)) return true;
    }
  } catch {
    /* unreadable/broken target is not usable */
  }
  return false;
}

function shellReferencesOutsideWorkspace(command: string, workspace: string): boolean {
  const tokens = command.match(/(?:[^\s"'`<>|;&()]+|"[^"]*"|'[^']*')/g) ?? [];
  for (const rawToken of tokens) {
    const token = rawToken.replace(/^["']|["']$/g, "");
    const candidates = [token];
    if (token.includes("=")) {
      candidates.push(token.slice(token.indexOf("=") + 1));
    }
    for (const candidate of candidates) {
      if (pathEscapesWorkspace(candidate, workspace)) return true;
    }
  }
  return false;
}

/**
 * Classify a pending permission request for the approval UI.
 * Risk classification is advisory except `blocked`: when a workspace directory
 * is given, requests referencing paths outside it are blocked from approval
 * (server-enforced in the permission reply route). The underlying permission
 * gate for other actions is still enforced by OpenCode using CODING_PERMISSIONS.
 */
export function assessPermission(
  request: {
    action?: string;
    resources?: string[];
  },
  workspaceDir?: string,
): { risk: "high" | "normal"; reason: string; blocked: boolean } {
  const action = request.action ?? "";
  const resources = request.resources ?? [];
  const joined = resources.join(" ");

  if (action === "external_directory") {
    return {
      risk: "high",
      reason: "Access outside the selected workspace is blocked",
      blocked: true,
    };
  }
  if (workspaceDir && (action === "read" || action === "edit")) {
    if (resources.some((r) => pathEscapesWorkspace(r, workspaceDir))) {
      return {
        risk: "high",
        reason: "Requested path is outside the selected workspace; approval is blocked",
        blocked: true,
      };
    }
  }
  if (workspaceDir && action === "shell") {
    if (resources.some((r) => shellReferencesOutsideWorkspace(r, workspaceDir))) {
      return {
        risk: "high",
        reason: "Command references a path outside the selected workspace; approval is blocked",
        blocked: true,
      };
    }
  }
  if (action === "read" || action === "edit") {
    if (resources.some((r) => SENSITIVE_PATH.test(r.replace(/\\/g, "/")))) {
      return { risk: "high", reason: "Sensitive file access", blocked: false };
    }
  }
  if (action === "generate_image") {
    return { risk: "high", reason: "May incur provider charges", blocked: false };
  }
  if (action === "shell") {
    if (DANGEROUS_SHELL.test(joined)) {
      return {
        risk: "high",
        reason: "Potentially destructive command or external/deployment action",
        blocked: false,
      };
    }
    return { risk: "normal", reason: "Runs a command in the selected workspace", blocked: false };
  }
  if (action === "edit") {
    return { risk: "normal", reason: "Changes files in the selected workspace", blocked: false };
  }
  if (action === "webfetch" || action === "websearch") {
    return { risk: "normal", reason: "Requests information from the internet", blocked: false };
  }
  if (action === "read") {
    return { risk: "normal", reason: "Reads a project file", blocked: false };
  }
  return { risk: "normal", reason: "", blocked: false };
}

/** Candidate OpenCode service registration files, in priority order. */
export function candidateServiceFiles(env: NodeJS.ProcessEnv = process.env): string[] {
  const files: string[] = [];
  const addDir = (dir: string) => {
    if (!dir || !existsSync(dir)) return;
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    const matching = entries.filter((name) => /^service(-.*)?\.json$/.test(name));
    matching.sort((a, b) => {
      if (a === "service.json") return -1;
      if (b === "service.json") return 1;
      return a.localeCompare(b);
    });
    for (const name of matching) {
      try {
        const full = join(dir, name);
        if (statSync(full).isFile()) files.push(full);
      } catch {
        /* ignore unreadable entries */
      }
    }
  };

  for (const dir of openCodeStateDirs(env)) addDir(dir);
  return [...new Set(files)];
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function parseServiceFile(file: string): OpenCodeService | null {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    if (typeof raw.url !== "string") return null;
    let parsed: URL;
    try {
      parsed = new URL(raw.url);
    } catch {
      return null;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!isLoopbackHost(parsed.hostname)) return null;
    return {
      url: raw.url.replace(/\/+$/, ""),
      password: typeof raw.password === "string" ? raw.password : "",
      version: typeof raw.version === "string" ? raw.version : undefined,
      pid: typeof raw.pid === "number" ? raw.pid : undefined,
      source: file,
    };
  } catch {
    return null;
  }
}

function authHeaders(password: string): Record<string, string> {
  if (!password) return {};
  const token = Buffer.from(`opencode:${password}`, "utf8").toString("base64");
  return { authorization: `Basic ${token}` };
}

export function extractErrorMessage(data: unknown, fallback: string): string {
  if (typeof data === "string" && data.trim()) return data.trim().slice(0, 300);
  if (typeof data === "object" && data !== null) {
    const obj = data as Record<string, unknown>;
    if (typeof obj.message === "string" && obj.message) return obj.message;
    if (typeof obj.error === "string") return obj.error;
    if (typeof obj.error === "object" && obj.error !== null) {
      const inner = obj.error as Record<string, unknown>;
      if (typeof inner.message === "string") return inner.message;
    }
  }
  return fallback;
}

export class OpenCodeClient {
  readonly baseUrl: string;
  private readonly password: string;

  constructor(service: { url: string; password?: string }) {
    this.baseUrl = service.url.replace(/\/+$/, "");
    this.password = service.password ?? "";
  }

  get auth(): Record<string, string> {
    return authHeaders(this.password);
  }

  async request<T = unknown>(
    method: string,
    path: string,
    options: { query?: Record<string, string | undefined>; body?: unknown; timeoutMs?: number } = {},
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    if (options.query) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined) url.searchParams.set(key, value);
      }
    }
    const headers: Record<string, string> = { ...this.auth };
    if (options.body !== undefined) headers["content-type"] = "application/json";
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new OpenCodeError(`Could not reach OpenCode service: ${reason}`, 503);
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!res.ok) {
      const message = extractErrorMessage(data, `HTTP ${res.status}`);
      throw new OpenCodeError(`OpenCode API error (${res.status}): ${message}`, res.status);
    }
    return data as T;
  }

  info(): Promise<{
    version?: string;
    pid?: number;
    urls?: string[];
    capabilities?: Record<string, unknown>;
  }> {
    return this.request("GET", "/api/info", { timeoutMs: 3_000 });
  }

  listProjects(): Promise<Array<Record<string, unknown>>> {
    return this.request("GET", "/api/project");
  }

  private loc(directory: string): Record<string, string> {
    return { "location[directory]": directory };
  }

  listAgents(directory: string): Promise<{ data?: Array<Record<string, unknown>> }> {
    return this.request("GET", "/api/agent", { query: this.loc(directory) });
  }

  listModels(directory: string): Promise<{ data?: Array<Record<string, unknown>> }> {
    return this.request("GET", "/api/model", { query: this.loc(directory) });
  }

  getDefaultModel(directory: string): Promise<{ data?: Record<string, unknown> | null }> {
    return this.request("GET", "/api/model/default", { query: this.loc(directory) });
  }

  createSession(input: {
    title: string;
    agent: string;
    model: { providerID: string; id: string };
    directory: string;
    permissions: PermissionRule[];
    metadata?: Record<string, unknown>;
  }): Promise<{ data: Record<string, unknown> }> {
    return this.request("POST", "/api/session", {
      body: {
        title: input.title,
        agent: input.agent,
        model: input.model,
        location: { directory: input.directory },
        permissions: input.permissions,
        metadata: input.metadata ?? { zenagentic: true },
      },
    });
  }

  getSession(sessionId: string): Promise<{ data: Record<string, unknown> }> {
    return this.request("GET", `/api/session/${encodeURIComponent(sessionId)}`);
  }

  listActiveSessions(): Promise<{ data?: Record<string, unknown> }> {
    return this.request("GET", "/api/session/active");
  }

  prompt(sessionId: string, text: string): Promise<{ data?: Record<string, unknown> }> {
    return this.request("POST", `/api/session/${encodeURIComponent(sessionId)}/prompt`, {
      body: { text },
    });
  }

  listMessages(sessionId: string): Promise<{ data?: Array<Record<string, unknown>> }> {
    return this.request(
      "GET",
      `/api/session/${encodeURIComponent(sessionId)}/message`,
      { query: { order: "asc", limit: "200" } },
    );
  }

  listPermissions(sessionId: string): Promise<{ data?: Array<Record<string, unknown>> }> {
    return this.request("GET", `/api/session/${encodeURIComponent(sessionId)}/permission`);
  }

  replyPermission(
    sessionId: string,
    requestId: string,
    decision: "once" | "reject",
    message?: string,
  ): Promise<void> {
    const body: Record<string, unknown> = { decision };
    if (message) body.message = message;
    return this.request(
      "POST",
      `/api/session/${encodeURIComponent(sessionId)}/permission/${encodeURIComponent(requestId)}/reply`,
      { body },
    );
  }

  interrupt(sessionId: string): Promise<{ interrupted: boolean }> {
    return this.request(
      "POST",
      `/api/session/${encodeURIComponent(sessionId)}/interrupt`,
      { query: { resume: "false" } },
    );
  }

  getSessionDiff(sessionId: string): Promise<{ data?: Array<Record<string, unknown>> }> {
    return this.request("GET", `/api/session/${encodeURIComponent(sessionId)}/diff`);
  }

  vcsStatus(directory: string): Promise<{ data?: Array<Record<string, unknown>> }> {
    return this.request("GET", "/api/vcs/status", { query: this.loc(directory) });
  }

  vcsDiff(directory: string, mode = "working"): Promise<{ data?: Array<Record<string, unknown>> }> {
    return this.request("GET", "/api/vcs/diff", {
      query: { ...this.loc(directory), mode },
    });
  }
}

async function serviceAnswers(service: OpenCodeService, timeoutMs = 2500): Promise<boolean> {
  try {
    const client = new OpenCodeClient(service);
    const info = await client.info();
    if (service.version === undefined && typeof info.version === "string") {
      service.version = info.version;
    }
    if (service.pid === undefined && typeof info.pid === "number") {
      service.pid = info.pid;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Find the already-running OpenCode service. Checks explicit environment
 * variables first, then the standard OpenCode registration files (Linux,
 * Termux, macOS, Windows). Never starts or restarts OpenCode.
 */
/**
 * Positive-result discovery cache (10s TTL). Discovery probes candidates
 * over the network (`serviceAnswers` calls `/api/info`), so uncached
 * discovery repeats a loopback round-trip on every execution preflight.
 * Only successes are cached (a service that just started is found
 * immediately), keyed by a hash of every env input that can change the
 * candidate set — different env, different key, no cross-talk. Callers
 * that must report live truth (integration Test, status surfaces) pass
 * `{ fresh: true }`. A stale positive can outlive a dead service by at
 * most the TTL; actual API calls then fail with their own clear errors.
 */
export const OPENCODE_DISCOVERY_TTL_MS = 10_000;
let discoveryCache: { key: string; at: number; service: OpenCodeService } | null = null;

export function clearOpenCodeDiscoveryCache(): void {
  discoveryCache = null;
}

function discoveryCacheKey(env: NodeJS.ProcessEnv): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        env.OPENCODE_SERVER_URL ?? "",
        env.OPENCODE_PASSWORD ?? env.OPENCODE_SERVER_PASSWORD ?? "",
        env.OPENCODE_SERVICE_FILE ?? "",
        env.XDG_STATE_HOME ?? "",
        env.HOME ?? "",
        env.LOCALAPPDATA ?? "",
        env.APPDATA ?? "",
        env.USERPROFILE ?? "",
      ]),
      "utf8",
    )
    .digest("hex");
}

export async function discoverOpenCodeService(
  env: NodeJS.ProcessEnv = process.env,
  opts: { fresh?: boolean } = {},
): Promise<OpenCodeService | null> {
  const cacheKey = discoveryCacheKey(env);
  if (
    !opts.fresh &&
    discoveryCache !== null &&
    discoveryCache.key === cacheKey &&
    Date.now() - discoveryCache.at < OPENCODE_DISCOVERY_TTL_MS
  ) {
    return { ...discoveryCache.service };
  }
  const candidates: OpenCodeService[] = [];
  if (env.OPENCODE_SERVER_URL) {
    candidates.push({
      url: env.OPENCODE_SERVER_URL.replace(/\/+$/, ""),
      password: env.OPENCODE_PASSWORD || env.OPENCODE_SERVER_PASSWORD || "",
      source: "environment",
    });
  }
  if (env.OPENCODE_SERVICE_FILE) {
    const fromFile = parseServiceFile(env.OPENCODE_SERVICE_FILE);
    if (fromFile) candidates.push(fromFile);
  }
  for (const file of candidateServiceFiles(env)) {
    const parsed = parseServiceFile(file);
    if (!parsed) continue;
    if (candidates.some((c) => c.url === parsed.url && c.password === parsed.password)) continue;
    candidates.push(parsed);
  }
  for (const candidate of candidates) {
    try {
      const parsed = new URL(candidate.url);
      if (!isLoopbackHost(parsed.hostname)) continue;
    } catch {
      continue;
    }
    if (await serviceAnswers(candidate)) {
      discoveryCache = { key: cacheKey, at: Date.now(), service: { ...candidate } };
      return candidate;
    }
  }
  return null;
}


