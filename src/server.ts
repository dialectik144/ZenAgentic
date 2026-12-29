import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, publicProviders } from "./config.js";
import type { AppConfig } from "./config.js";
import {
  assessPermission,
  CODING_PERMISSIONS,
  detectEnvironment,
  discoverOpenCodeService,
  extractErrorMessage,
  OpenCodeClient,
  OpenCodeError,
} from "./opencode.js";
import type { PermissionRule } from "./opencode.js";
import { estimateCostUsd } from "./pricing.js";
import { chat, testProviderConnection, testProviderInference } from "./providers.js";
import type { FetchLike } from "./providers.js";
import {
  AGENT_ROLES,
  ConversationStore,
  isAgentRole,
  isMemoryVisibility,
  isTaskStatus,
  RUNTIME_KINDS,
  TASK_STATUSES,
  TOOL_KINDS,
  VERIFICATION_TRIGGERS,
} from "./store.js";
import type {
  AgentRole,
  CodingSessionRecord,
  RuntimeKind,
  TaskStatus,
  ToolKind,
  VerificationTrigger,
} from "./store.js";
import { isChatMessage, ProviderError } from "./types.js";
import type { ChatMessage, ChatResult } from "./types.js";

const MAX_BODY_BYTES = 1_000_000;
const MAX_RESTORE_BYTES = 50_000_000;
const APP_VERSION = "0.1.0";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const DEFAULT_PUBLIC_DIR = resolve(
  fileURLToPath(new URL("..", import.meta.url)),
  "..",
  "public",
);

export interface AppOptions {
  publicDir?: string;
  fetchImpl?: FetchLike;
  store?: ConversationStore;
}

function applySecurityHeaders(res: ServerResponse): void {
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("permissions-policy", "geolocation=(), microphone=(), camera=()");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  applySecurityHeaders(res);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function parseHostHeader(raw: string | undefined): string {
  if (!raw) return "";
  try {
    return new URL(`http://${raw}`).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

async function readBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new ProviderError("Request body too large", 413);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJsonObject(
  req: IncomingMessage,
  res: ServerResponse,
  allowEmpty = false,
  maxBytes = MAX_BODY_BYTES,
): Promise<Record<string, unknown> | null> {
  const raw = await readBody(req, maxBytes);
  if (raw.trim() === "") {
    if (allowEmpty) return {};
    sendJson(res, 400, { error: "Invalid JSON body" });
    return null;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    sendJson(res, 400, { error: "Invalid JSON body" });
    return null;
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    sendJson(res, 400, { error: "Body must be a JSON object" });
    return null;
  }
  return payload as Record<string, unknown>;
}

function decodeParam(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function getString(
  body: Record<string, unknown>,
  field: string,
  opts: { required?: boolean; max?: number } = {},
): string | undefined {
  const raw = body[field];
  if (raw === undefined) {
    if (opts.required) throw new ProviderError(`Field "${field}" is required`, 400);
    return undefined;
  }
  if (typeof raw !== "string") {
    throw new ProviderError(`Field "${field}" must be a string`, 400);
  }
  const trimmed = raw.trim();
  if (opts.required && trimmed.length === 0) {
    throw new ProviderError(`Field "${field}" must not be empty`, 400);
  }
  const max = opts.max ?? 4000;
  if (trimmed.length > max) {
    throw new ProviderError(`Field "${field}" is too long (max ${max} characters)`, 400);
  }
  return trimmed;
}

function getNullableId(
  body: Record<string, unknown>,
  field: string,
): string | null | undefined {
  if (body[field] === undefined) return undefined;
  const raw = body[field];
  if (raw === null || raw === "") return null;
  if (typeof raw !== "string") {
    throw new ProviderError(`Field "${field}" must be a string or null`, 400);
  }
  const trimmed = raw.trim();
  if (trimmed.length > 200) throw new ProviderError(`Field "${field}" is too long`, 400);
  return trimmed;
}

function getStringArray(
  body: Record<string, unknown>,
  field: string,
): string[] | undefined {
  const raw = body[field];
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || !raw.every((v) => typeof v === "string")) {
    throw new ProviderError(`Field "${field}" must be an array of strings`, 400);
  }
  const cleaned: string[] = [];
  for (const item of raw as string[]) {
    const value = item.trim();
    if (value.length === 0) continue;
    if (value.length > 100) {
      throw new ProviderError(`Each entry in "${field}" must be at most 100 characters`, 400);
    }
    if (!cleaned.includes(value)) cleaned.push(value);
  }
  if (cleaned.length > 50) {
    throw new ProviderError(`Field "${field}" can have at most 50 entries`, 400);
  }
  return cleaned;
}

function getBooleanField(body: Record<string, unknown>, field: string): boolean | undefined {
  if (body[field] === undefined) return undefined;
  if (typeof body[field] !== "boolean") {
    throw new ProviderError(`Field "${field}" must be a boolean`, 400);
  }
  return body[field] as boolean;
}

function getObjectField(
  body: Record<string, unknown>,
  field: string,
): Record<string, unknown> | undefined {
  if (body[field] === undefined) return undefined;
  const raw = body[field];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ProviderError(`Field "${field}" must be a JSON object`, 400);
  }
  return raw as Record<string, unknown>;
}

function getNumberField(
  body: Record<string, unknown>,
  field: string,
  opts: { min?: number; max?: number; integer?: boolean; allowNull?: boolean } = {},
): number | null | undefined {
  if (body[field] === undefined) return undefined;
  const raw = body[field];
  if (raw === null) {
    if (opts.allowNull) return null;
    throw new ProviderError(`Field "${field}" must be a number`, 400);
  }
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    throw new ProviderError(`Field "${field}" must be a finite number`, 400);
  }
  const min = opts.min ?? 0;
  const max = opts.max ?? 1_000_000_000;
  if (raw < min || raw > max) {
    throw new ProviderError(`Field "${field}" must be between ${min} and ${max}`, 400);
  }
  if (opts.integer && !Number.isInteger(raw)) {
    throw new ProviderError(`Field "${field}" must be an integer`, 400);
  }
  return raw;
}

function sanitizeMessage(message: string): string {
  return message
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer [redacted]")
    .replace(/sk-[A-Za-z0-9_\-]{6,}/g, "sk-[redacted]")
    .slice(0, 1000);
}

function recordUsageFor(
  store: ConversationStore,
  config: AppConfig,
  result: ChatResult,
  source: string,
): void {
  const usage = result.usage;
  const totalTokens =
    usage?.totalTokens !== undefined
      ? usage.totalTokens
      : usage && (usage.promptTokens !== undefined || usage.completionTokens !== undefined)
        ? (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0)
        : undefined;
  store.recordUsage({
    provider: result.provider,
    model: result.model,
    source,
    promptTokens: usage?.promptTokens ?? null,
    completionTokens: usage?.completionTokens ?? null,
    totalTokens: totalTokens ?? null,
    estimatedCostUsd: estimateCostUsd(result.model, usage, config.pricing),
  });
}

function recordProviderFailure(
  store: ConversationStore,
  providerId: string,
  status: number,
  message: string,
): void {
  const clean = sanitizeMessage(message);
  store.recordError(providerId, status, clean);
  store.createInbox("error", `Model request failed (${providerId})`, clean);
}

// ---------------------------------------------------------------------------
// Coding Agent helpers (OpenCode-backed)
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, any> {
  return typeof value === "object" && value !== null ? (value as Record<string, any>) : {};
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isInsideRoot(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Resolve a workspace directory to its canonical real path, rejecting
 * non-existent paths, non-directories and symlink escapes outside the
 * optional WORKSPACE_ROOTS allowlist.
 */
function resolveWorkspaceDirectory(input: unknown, roots: string[]): string {
  if (typeof input !== "string" || input.trim() === "" || input.includes("\0")) {
    throw new ProviderError('Field "directory" is required', 400);
  }
  const requested = resolve(input.trim());
  let canonical: string;
  try {
    canonical = realpathSync(requested);
  } catch {
    throw new ProviderError(`Workspace directory does not exist: ${requested}`, 400);
  }
  if (!isDirectory(canonical)) {
    throw new ProviderError(`Workspace path is not a directory: ${canonical}`, 400);
  }
  if (roots.length > 0) {
    const allowed = roots.some((root) => {
      let realRoot: string;
      try {
        realRoot = realpathSync(root);
      } catch {
        return false;
      }
      return isInsideRoot(realRoot, canonical);
    });
    if (!allowed) {
      throw new ProviderError(
        `Workspace directory is outside WORKSPACE_ROOTS (including symlinks): ${canonical}`,
        403,
      );
    }
  }
  return canonical;
}

async function requireOpenCodeClient(): Promise<OpenCodeClient> {
  const service = await discoverOpenCodeService();
  if (!service) {
    throw new ProviderError(
      "OpenCode service not found. Start OpenCode, or set OPENCODE_SERVER_URL and OPENCODE_PASSWORD.",
      503,
    );
  }
  return new OpenCodeClient(service);
}

function normalizeOpenCodeSession(session: Record<string, any>) {
  return {
    id: session.id ?? null,
    title: session.title ?? "",
    projectID: session.projectID ?? null,
    agent: session.agent ?? null,
    model: session.model ?? null,
    outcome: session.outcome ?? null,
    cost: typeof session.cost === "number" ? session.cost : 0,
    tokens: session.tokens ?? null,
    time: session.time ?? null,
    metadata: session.metadata ?? null,
  };
}

function normalizeOpenCodeMessages(raw: unknown): Array<Record<string, any>> {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    const m = asRecord(entry);
    const base = {
      id: m.id ?? null,
      type: m.type ?? "unknown",
      createdAt: m.time?.created ?? null,
    };
    if (m.type === "user") {
      return { ...base, role: "user", text: typeof m.text === "string" ? m.text : "" };
    }
    if (m.type === "assistant") {
      const parts: Record<string, any>[] = Array.isArray(m.content)
        ? m.content.map((p: unknown) => asRecord(p))
        : [];
      const text = parts
        .filter((p) => p.type === "text")
        .map((p) => String(p.text ?? ""))
        .join("\n")
        .trim();
      const tools = parts
        .filter((p) => p.type === "tool")
        .map((p) => {
          const st = asRecord(p.state);
          let output: string | null = null;
          let error: string | null = null;
          if (st.status === "error") {
            error = extractErrorMessage(st.error ?? st.content, "Tool failed");
          } else if (Array.isArray(st.content)) {
            output = st.content
              .map((c: unknown) => {
                const cc = asRecord(c);
                if (cc.type === "text") return String(cc.text ?? "");
                if (cc.type === "file") {
                  return `[file attachment: ${String(cc.filename ?? cc.name ?? "file")}]`;
                }
                return JSON.stringify(c);
              })
              .join("\n")
              .slice(0, 20_000);
          }
          return {
            id: p.id ?? null,
            name: p.name ?? "tool",
            status: st.status ?? "unknown",
            input: st.input ?? null,
            output,
            error,
          };
        });
      return {
        ...base,
        role: "assistant",
        text,
        tools,
        agent: m.agent ?? null,
        model: m.model ?? null,
        cost: typeof m.cost === "number" ? m.cost : null,
        tokens: m.tokens ?? null,
        finish: m.finish ?? null,
      };
    }
    if (m.type === "shell") {
      const out = asRecord(m.output);
      return {
        ...base,
        role: "shell",
        command: m.command ?? "",
        status: m.status ?? "unknown",
        exit: m.exit ?? null,
        output: typeof out.output === "string" ? out.output.slice(0, 20_000) : "",
      };
    }
    if (m.type === "idle") {
      return { ...base, role: "idle", outcome: m.outcome ?? "unknown", error: m.error ?? null };
    }
    if (m.type === "system" || m.type === "synthetic") {
      return {
        ...base,
        role: m.type,
        text: m.text ?? "",
        description: m.description ?? "",
      };
    }
    return { ...base, role: String(m.type ?? "unknown") };
  });
}

function deriveCodingStatus(
  active: boolean,
  sessionInfo: Record<string, any>,
  rawMessages: unknown[],
  pendingPermissions: number,
): string {
  const lastIdle = [...rawMessages]
    .reverse()
    .map((m) => asRecord(m))
    .find((m) => m.type === "idle");
  if (active) return pendingPermissions > 0 ? "waiting_approval" : "running";
  const outcome = lastIdle?.outcome ?? sessionInfo.outcome;
  if (outcome === "failed") return "failed";
  if (outcome === "interrupted") return "interrupted";
  if (outcome === "succeeded") return "completed";
  if (pendingPermissions > 0) return "waiting_approval";
  return "idle";
}

async function serveStatic(
  res: ServerResponse,
  publicDir: string,
  urlPath: string,
): Promise<void> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    sendJson(res, 400, { error: "Invalid path encoding" });
    return;
  }
  const rel = decoded === "/" ? "/index.html" : decoded;
  const root = resolve(publicDir);
  const target = resolve(root, `.${normalize(rel)}`);
  if (target !== root && !target.startsWith(root + sep)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }
  try {
    const realRoot = realpathSync(root);
    const realTarget = realpathSync(target);
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
      sendJson(res, 403, { error: "Forbidden" });
      return;
    }
    const data = await readFile(realTarget);
    applySecurityHeaders(res);
    res.writeHead(200, {
      "content-type": MIME[extname(realTarget).toLowerCase()] ?? "application/octet-stream",
      "content-length": data.length,
      "cache-control": "no-cache",
    });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: "Not found" });
  }
}

export function createApp(config: AppConfig, options: AppOptions = {}): Server {
  if (!isLoopbackHostname(config.host) && !config.allowNonLoopback) {
    throw new Error(
      `Refusing to bind to non-loopback HOST "${config.host}" without ALLOW_NON_LOOPBACK=true`,
    );
  }
  const publicDir = options.publicDir ?? DEFAULT_PUBLIC_DIR;
  const fetchImpl = options.fetchImpl ?? fetch;
  const ownsStore = options.store === undefined;
  const store: ConversationStore =
    options.store ?? new ConversationStore(join(config.dataDir, "zenagentic.db"));
  store.syncProviderConfigs(config.providers);
  store.seedModelsFromConfig(config.providers, config.pricing);

  const enrichAgent = (agent: ReturnType<ConversationStore["getAgent"]> & object) => {
    const provider = config.providers.find((p) => p.id === agent.providerId);
    return {
      ...agent,
      providerLabel: provider ? provider.label : agent.providerId,
      effectiveModel: agent.model.length > 0 ? agent.model : (provider?.model ?? ""),
    };
  };

  async function getCodingOptions(client: OpenCodeClient, directory: string) {
    const [modelsResp, agentsResp, defaultResp, providersResp] = await Promise.all([
      client.listModels(directory),
      client.listAgents(directory),
      client.getDefaultModel(directory).catch(() => ({ data: null })),
      client
        .request<{ data?: Array<Record<string, any>> }>("GET", "/api/provider", {
          query: { "location[directory]": directory },
        })
        .catch(() => ({ data: [] })),
    ]);
    const providerNames = new Map<string, string>();
    for (const p of providersResp.data ?? []) {
      const pr = asRecord(p);
      if (typeof pr.id === "string") {
        providerNames.set(pr.id, typeof pr.name === "string" ? pr.name : pr.id);
      }
    }
    let rawModels = modelsResp.data ?? [];
    let rawAgents = agentsResp.data ?? [];
    // OpenCode builds per-location model and agent snapshots asynchronously;
    // the first requests for a brand-new directory can be empty. Retry until
    // both lists are populated (bounded to ~3 seconds).
    for (
      let attempt = 0;
      (rawModels.length === 0 || rawAgents.length === 0) && attempt < 10;
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      const [retryModels, retryAgents] = await Promise.all([
        rawModels.length === 0
          ? client.listModels(directory).catch(() => ({ data: [] }))
          : Promise.resolve({ data: rawModels }),
        rawAgents.length === 0
          ? client.listAgents(directory).catch(() => ({ data: [] }))
          : Promise.resolve({ data: rawAgents }),
      ]);
      rawModels = retryModels.data ?? rawModels;
      rawAgents = retryAgents.data ?? rawAgents;
    }
    const models = rawModels
      .map((m) => asRecord(m))
      .filter(
        (m) =>
          m.enabled !== false &&
          m.type === "chat" &&
          typeof m.providerID === "string" &&
          typeof m.id === "string",
      )
      .map((m) => ({
        providerID: String(m.providerID),
        providerName: providerNames.get(String(m.providerID)) ?? String(m.providerID),
        id: String(m.id),
        modelID: String(m.modelID ?? m.id),
        name: String(m.name ?? m.id),
        free:
          Array.isArray(m.cost) &&
          m.cost.length > 0 &&
          m.cost.every(
            (c: unknown) =>
              Number(asRecord(c).input ?? 0) === 0 && Number(asRecord(c).output ?? 0) === 0,
          ),
      }));
    const agents = rawAgents
      .map((a) => asRecord(a))
      .filter(
        (a) =>
          a.mode === "primary" &&
          !a.hidden &&
          !["title", "summary", "compaction"].includes(String(a.id)),
      )
      .map((a) => ({
        id: String(a.id),
        name: String(a.name ?? a.id),
        mode: String(a.mode),
        description: String(a.description ?? ""),
      }));
    const def = defaultResp?.data ? asRecord(defaultResp.data) : null;
    const defaultModel =
      def && typeof def.providerID === "string" && typeof def.id === "string"
        ? { providerID: def.providerID, id: def.id, name: String(def.name ?? def.id) }
        : null;
    return { models, agents, defaultModel };
  }

  function isProviderEnabled(providerId: string): boolean {
    const record = store.getProviderConfig(providerId);
    return record ? record.enabled : true;
  }

  function isModelEnabled(providerId: string, modelId: string): boolean {
    const matches = store
      .listModels()
      .filter((m) => m.providerId === providerId && m.modelId === modelId);
    if (matches.length === 0) return true;
    return matches.some((m) => m.enabled);
  }

  function enforceSpendingLimit(): void {
    const settings = store.getOrchestrationSettings();
    if (settings.spendingLimitUsd === null) return;
    const spent = store.usageSummary().estimatedCostUsd ?? 0;
    if (spent >= settings.spendingLimitUsd) {
      throw new ProviderError(
        `Spending limit reached ($${spent.toFixed(4)} of $${settings.spendingLimitUsd.toFixed(4)}). Increase or clear spendingLimitUsd in Settings before making more model calls.`,
        402,
      );
    }
  }

  /** Overlay built-in tool registry state onto the baseline OpenCode ruleset. */
  function buildEffectiveCodingPermissions(): PermissionRule[] {
    const rules: PermissionRule[] = CODING_PERMISSIONS.map((r) => ({ ...r }));
    const hasRule = (rule: PermissionRule): boolean =>
      rules.some(
        (r) => r.action === rule.action && r.resource === rule.resource && r.effect === rule.effect,
      );
    for (const tool of store.listTools()) {
      if (tool.kind !== "builtin") continue;
      let effect: "allow" | "ask" | "deny" | null = null;
      if (!tool.enabled) {
        effect = "deny";
      } else {
        const configured = tool.permissions?.effect;
        if (configured === "allow" || configured === "ask" || configured === "deny") {
          effect = configured;
        }
      }
      if (!effect) continue;
      const rule: PermissionRule = { action: tool.name, resource: "*", effect };
      if (!hasRule(rule)) rules.push(rule);
    }
    return rules;
  }

  function isModelRemote(modelRegistryId: string | null | undefined): boolean {
    if (!modelRegistryId) return false;
    const model = store.getModel(modelRegistryId);
    if (!model) return false;
    const provider = store.getProviderConfig(model.providerId);
    const runtime = model.runtimeId
      ? store.getRuntime(model.runtimeId)
      : provider?.runtimeId
        ? store.getRuntime(provider.runtimeId)
        : null;
    if (runtime && runtime.kind !== "local" && runtime.kind !== "opencode") return true;
    return provider ? provider.category === "cloud" : false;
  }

  function validateVerificationRefs(
    modelRegistryId: string | null | undefined,
    reviewerAgentId: string | null | undefined,
    allowRemoteReview: boolean | undefined,
  ): void {
    if (modelRegistryId) {
      if (!store.getModel(modelRegistryId)) {
        throw new ProviderError(`Unknown model in registry: ${modelRegistryId}`, 400);
      }
      if (isModelRemote(modelRegistryId) && allowRemoteReview !== true) {
        throw new ProviderError(
          "The selected verification model runs remotely. Set allowRemoteReview=true to explicitly allow review context to be sent to it.",
          400,
        );
      }
    }
    if (reviewerAgentId && !store.getAgent(reviewerAgentId)) {
      throw new ProviderError(`Unknown agent: ${reviewerAgentId}`, 400);
    }
  }

  function validateRoutingRefs(
    agentId: string | null | undefined,
    modelRegistryId: string | null | undefined,
  ): void {
    if (agentId && !store.getAgent(agentId)) {
      throw new ProviderError(`Unknown agent: ${agentId}`, 400);
    }
    if (modelRegistryId && !store.getModel(modelRegistryId)) {
      throw new ProviderError(`Unknown model in registry: ${modelRegistryId}`, 400);
    }
  }

  function resolveRoute(taskType: string) {
    const rules = store.listRoutingRules().filter((r) => r.taskType === taskType);
    const rule = rules.find((r) => r.enabled) ?? null;
    if (!rule) {
      return {
        taskType,
        rule: null,
        agent: null,
        model: null,
        provider: null,
        local: false,
        usable: false,
        reasons: [`No enabled routing rule for task type "${taskType}".`],
        message: `No enabled routing rule for task type "${taskType}".`,
      };
    }
    const agent = rule.agentId ? store.getAgent(rule.agentId) : null;
    const model = rule.modelRegistryId ? store.getModel(rule.modelRegistryId) : null;
    const providerId = model?.providerId ?? agent?.providerId ?? null;
    const provider = providerId ? store.getProviderConfig(providerId) : null;
    const reasons: string[] = [];
    if (rule.agentId && !agent) reasons.push("Assigned agent no longer exists");
    if (rule.modelRegistryId && !model) reasons.push("Assigned model no longer exists");
    if (model && !model.enabled) reasons.push("Model is disabled in the model registry");
    if (provider && !provider.enabled) reasons.push("Provider is disabled in the provider registry");
    const modelId = model?.modelId ?? agent?.model ?? null;
    const local = provider ? provider.category === "local" : false;
    return {
      taskType,
      rule,
      agent,
      model,
      provider,
      resolvedProviderId: providerId,
      resolvedModelId: modelId,
      local,
      usable: reasons.length === 0,
      reasons,
      message:
        reasons.length === 0
          ? "Route resolved (configuration only; automatic orchestration is not implemented yet)."
          : reasons.join("; "),
    };
  }

  async function reconcileCodingSessions(): Promise<void> {
    const nonTerminal = store
      .listCodingSessions()
      .filter((s) => ["starting", "running", "waiting_approval"].includes(s.status));
    if (nonTerminal.length === 0) return;
    const service = await discoverOpenCodeService();
    if (!service) return;
    const client = new OpenCodeClient(service);
    const activeResp = await client.listActiveSessions().catch(() => ({ data: {} }));
    const activeMap = asRecord(activeResp.data);
    for (const session of nonTerminal) {
      if (Object.prototype.hasOwnProperty.call(activeMap, session.id)) continue;
      try {
        const infoResp = await client.getSession(session.id);
        const info = asRecord(infoResp.data);
        let outcome = info.outcome;
        if (!outcome) {
          const msgs = await client.listMessages(session.id).catch(() => ({ data: [] }));
          const lastIdle = [...(msgs.data ?? [])]
            .reverse()
            .map((m) => asRecord(m))
            .find((m) => m.type === "idle");
          outcome = lastIdle?.outcome;
        }
        const next =
          outcome === "succeeded"
            ? "completed"
            : outcome === "failed"
              ? "failed"
              : outcome === "interrupted"
                ? "interrupted"
                : "idle";
        store.updateCodingSession(session.id, { status: next, runStartedAt: null });
      } catch (err) {
        if (err instanceof OpenCodeError && err.status === 404) {
          store.updateCodingSession(session.id, { status: "interrupted", runStartedAt: null });
        }
      }
    }
  }

  function syncCodingSession(
    stored: CodingSessionRecord,
    status: string,
    sessionInfo: Record<string, any>,
    permissions: Array<Record<string, any>>,
    errorDetail: string,
    stopReason?: string,
  ): void {
    for (const perm of permissions) {
      const permId = String(perm.id ?? "");
      if (!permId) continue;
      if (store.markPermissionNotice(permId, stored.id)) {
        const action = String(perm.action ?? "action");
        const resources = Array.isArray(perm.resources) ? perm.resources.map(String) : [];
        const assessment = assessPermission({ action, resources });
        store.createInbox(
          "approval",
          `Approval needed: ${action}`,
          `${stored.title}\n${resources.join(", ") || "(no resource)"}${
            assessment.risk === "high" ? `\nHIGH RISK: ${assessment.reason}` : ""
          }`,
        );
      }
    }
    if (status === stored.status) return;
    if (status === "completed" || status === "failed" || status === "interrupted") {
      const totalIn = Number(sessionInfo?.tokens?.input ?? 0);
      const totalOut = Number(sessionInfo?.tokens?.output ?? 0);
      const totalCost = Number(sessionInfo?.cost ?? 0);
      const dIn = Math.max(0, totalIn - stored.recordedInputTokens);
      const dOut = Math.max(0, totalOut - stored.recordedOutputTokens);
      const dCost = Math.max(0, totalCost - stored.recordedCostUsd);
      if (dIn > 0 || dOut > 0 || dCost > 0) {
        store.recordUsage({
          provider: stored.providerId,
          model: stored.modelId,
          source: "opencode-coding-agent",
          promptTokens: dIn,
          completionTokens: dOut,
          totalTokens: dIn + dOut,
          estimatedCostUsd: dCost,
        });
        store.updateCodingSession(stored.id, {
          recordedInputTokens: totalIn,
          recordedOutputTokens: totalOut,
          recordedCostUsd: totalCost,
        });
      }
      if (status === "completed") {
        store.createInbox(
          "task_completed",
          `Coding agent finished: ${stored.title}`,
          `Model: ${stored.providerId}/${stored.modelId}`,
        );
      } else if (status === "failed") {
        const clean = sanitizeMessage(errorDetail);
        store.createInbox("task_failed", `Coding agent failed: ${stored.title}`, clean);
        store.recordError(stored.providerId, 502, clean);
      } else {
        store.createInbox(
          "system",
          `Coding agent stopped: ${stored.title}`,
          stopReason ?? "The session was interrupted.",
        );
      }
    }
    const terminal = status === "completed" || status === "failed" || status === "interrupted";
    store.updateCodingSession(
      stored.id,
      terminal ? { status, runStartedAt: null } : { status },
    );
  }

  const server = createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof ProviderError) {
        sendJson(res, err.status, { error: err.message });
      } else if (err instanceof OpenCodeError) {
        const status = err.status >= 400 && err.status < 500 ? err.status : 502;
        sendJson(res, status, { error: sanitizeMessage(err.message) });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        sendJson(res, 500, { error: message });
      }
    });
  });

  if (ownsStore) {
    server.on("close", () => store.close());
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;

    // Host allowlist: reject DNS-rebinding / non-local Host headers unless
    // non-loopback binding was explicitly enabled.
    const hostName = parseHostHeader(req.headers.host);
    if (!hostName || (!config.allowNonLoopback && !isLoopbackHostname(hostName))) {
      sendJson(res, 403, { error: "Host not allowed (localhost only)" });
      return;
    }

    // Browser origin / cross-site request protection for state-changing calls.
    if (method === "POST" || method === "PATCH" || method === "PUT" || method === "DELETE") {
      const origin = req.headers.origin;
      if (typeof origin === "string") {
        let originHost = "";
        try {
          originHost = new URL(origin).host;
        } catch {
          originHost = "";
        }
        if (!originHost || originHost.toLowerCase() !== (req.headers.host ?? "").toLowerCase()) {
          sendJson(res, 403, { error: "Cross-origin request rejected" });
          return;
        }
      }
      if (req.headers["sec-fetch-site"] === "cross-site") {
        sendJson(res, 403, { error: "Cross-site request rejected" });
        return;
      }
    }

    // Optional server-side authentication for /api/* (ZENAGENTIC_AUTH_TOKEN).
    if (config.authToken && path.startsWith("/api/")) {
      const authHeader =
        typeof req.headers.authorization === "string" ? req.headers.authorization : "";
      const tokenHeader =
        typeof req.headers["x-zenagentic-token"] === "string"
          ? req.headers["x-zenagentic-token"]
          : "";
      let provided = "";
      if (authHeader.toLowerCase().startsWith("bearer ")) {
        provided = authHeader.slice(7).trim();
      } else if (tokenHeader) {
        provided = tokenHeader.trim();
      }
      if (!provided || !timingSafeEqualStrings(provided, config.authToken)) {
        res.setHeader("www-authenticate", "Bearer");
        sendJson(res, 401, { error: "Authentication required" });
        return;
      }
    }

    // --- Health ---------------------------------------------------------
    if (path === "/api/health" && method === "GET") {
      sendJson(res, 200, { ok: true, name: "ZenAgentic", version: APP_VERSION });
      return;
    }

    // --- Providers ------------------------------------------------------
    if (path === "/api/providers" && method === "GET") {
      const registry = new Map(store.listProviderConfigs().map((p) => [p.id, p]));
      sendJson(res, 200, {
        defaultProvider: config.defaultProvider,
        providers: publicProviders(config).map((p) => ({
          ...p,
          enabled: registry.get(p.id)?.enabled ?? true,
        })),
      });
      return;
    }

    if (path === "/api/providers/status" && (method === "POST" || method === "GET")) {
      const statuses = await Promise.all(
        config.providers.map((p) => testProviderConnection(p, fetchImpl)),
      );
      sendJson(res, 200, { statuses });
      return;
    }

    const providerAction = /^\/api\/providers\/([^/]+)\/(test|status|infer)$/.exec(path);
    if (providerAction) {
      const providerId = decodeParam(providerAction[1]!);
      const action = providerAction[2]!;
      if (providerId === null) {
        sendJson(res, 400, { error: "Invalid provider id" });
        return;
      }
      if (action === "infer" ? method !== "POST" : method !== "POST" && method !== "GET") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      const provider = config.providers.find((p) => p.id === providerId);
      if (!provider) {
        sendJson(res, 404, { error: `Unknown provider: ${providerId}` });
        return;
      }
      if (action === "infer") {
        if (!provider.available) {
          sendJson(res, 200, await testProviderInference(provider, fetchImpl));
          return;
        }
        if (!isProviderEnabled(provider.id)) {
          throw new ProviderError(`Provider "${provider.id}" is disabled in the provider registry.`, 400);
        }
        if (!isModelEnabled(provider.id, provider.model)) {
          throw new ProviderError(
            `Model "${provider.id}/${provider.model}" is disabled in the model registry.`,
            400,
          );
        }
        enforceSpendingLimit();
        const result = await testProviderInference(provider, fetchImpl);
        if (result.status === "inference-ready") {
          recordUsageFor(
            store,
            config,
            {
              provider: provider.id,
              model: provider.model,
              reply: result.reply ?? "",
              ...(result.usage ? { usage: result.usage } : {}),
            },
            "inference-test",
          );
        } else if (result.status === "error" || result.status === "disconnected") {
          recordProviderFailure(store, provider.id, 502, result.message);
        }
        sendJson(res, 200, result);
        return;
      }
      sendJson(res, 200, await testProviderConnection(provider, fetchImpl));
      return;
    }

    // --- Universal orchestration registries -----------------------------
    if (path === "/api/registry" && method === "GET") {
      sendJson(res, 200, {
        providers: store.listProviderConfigs(),
        models: store.listModels(),
        runtimes: store.listRuntimes(),
        tools: store.listTools(),
        verificationPolicies: store.listVerificationPolicies(),
        routingRules: store.listRoutingRules(),
        orchestration: store.getOrchestrationSettings(),
      });
      return;
    }

    const registryProviderMatch = /^\/api\/registry\/providers\/([^/]+)$/.exec(path);
    if (registryProviderMatch && method === "PATCH") {
      const id = decodeParam(registryProviderMatch[1]!);
      if (id === null) throw new ProviderError("Invalid provider id", 400);
      const body = await readJsonObject(req, res);
      if (body === null) return;
      const enabled = getBooleanField(body, "enabled");
      if (enabled === undefined) {
        throw new ProviderError('Field "enabled" is required', 400);
      }
      const updated = store.updateProviderConfig(id, { enabled });
      if (!updated) {
        sendJson(res, 404, { error: `Unknown provider: ${id}` });
        return;
      }
      sendJson(res, 200, updated);
      return;
    }

    if (path === "/api/registry/models" && method === "GET") {
      sendJson(res, 200, { models: store.listModels() });
      return;
    }

    if (path === "/api/registry/models" && method === "POST") {
      const body = await readJsonObject(req, res);
      if (body === null) return;
      const providerId = getString(body, "providerId", { required: true, max: 120 })!;
      const modelId = getString(body, "modelId", { required: true, max: 200 })!;
      const label = getString(body, "label", { max: 160 });
      const enabled = getBooleanField(body, "enabled");
      const capabilities = getObjectField(body, "capabilities");
      const settings = getObjectField(body, "settings");
      const tags = getStringArray(body, "tags");
      const inputPricePer1M = getNumberField(body, "inputPricePer1M", { allowNull: true });
      const outputPricePer1M = getNumberField(body, "outputPricePer1M", { allowNull: true });
      const runtimeId = getNullableId(body, "runtimeId");
      if (runtimeId && !store.getRuntime(runtimeId)) {
        throw new ProviderError(`Unknown runtime: ${runtimeId}`, 400);
      }
      try {
        const created = store.createModel({
          providerId,
          modelId,
          label,
          enabled,
          capabilities,
          settings,
          tags,
          inputPricePer1M,
          outputPricePer1M,
          runtimeId,
        });
        sendJson(res, 201, created);
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("Unknown provider")) {
          throw new ProviderError(err.message, 400);
        }
        throw err;
      }
      return;
    }

    const registryModelMatch = /^\/api\/registry\/models\/([^/]+)$/.exec(path);
    if (registryModelMatch) {
      const id = decodeParam(registryModelMatch[1]!);
      if (id === null) throw new ProviderError("Invalid model id", 400);
      if (method === "GET") {
        const model = store.getModel(id);
        if (!model) {
          sendJson(res, 404, { error: `Unknown model: ${id}` });
          return;
        }
        sendJson(res, 200, model);
        return;
      }
      if (method === "PATCH") {
        const body = await readJsonObject(req, res);
        if (body === null) return;
        const changes: Parameters<ConversationStore["updateModel"]>[1] = {};
        if (body.providerId !== undefined) {
          changes.providerId = getString(body, "providerId", { required: true, max: 120 });
        }
        if (body.modelId !== undefined) {
          changes.modelId = getString(body, "modelId", { required: true, max: 200 });
        }
        if (body.label !== undefined) {
          changes.label = getString(body, "label", { required: true, max: 160 });
        }
        if (body.enabled !== undefined) changes.enabled = getBooleanField(body, "enabled");
        if (body.capabilities !== undefined) changes.capabilities = getObjectField(body, "capabilities");
        if (body.settings !== undefined) changes.settings = getObjectField(body, "settings");
        if (body.tags !== undefined) changes.tags = getStringArray(body, "tags") ?? [];
        if (body.inputPricePer1M !== undefined) {
          changes.inputPricePer1M = getNumberField(body, "inputPricePer1M", { allowNull: true });
        }
        if (body.outputPricePer1M !== undefined) {
          changes.outputPricePer1M = getNumberField(body, "outputPricePer1M", { allowNull: true });
        }
        if (body.runtimeId !== undefined) {
          const runtimeId = getNullableId(body, "runtimeId");
          if (runtimeId && !store.getRuntime(runtimeId)) {
            throw new ProviderError(`Unknown runtime: ${runtimeId}`, 400);
          }
          changes.runtimeId = runtimeId;
        }
        try {
          const updated = store.updateModel(id, changes);
          if (!updated) {
            sendJson(res, 404, { error: `Unknown model: ${id}` });
            return;
          }
          sendJson(res, 200, updated);
        } catch (err) {
          if (err instanceof Error && err.message.startsWith("Unknown provider")) {
            throw new ProviderError(err.message, 400);
          }
          throw err;
        }
        return;
      }
      if (method === "DELETE") {
        if (!store.deleteModel(id)) {
          sendJson(res, 404, { error: `Unknown model: ${id}` });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    if (path === "/api/registry/runtimes" && method === "GET") {
      sendJson(res, 200, { runtimes: store.listRuntimes() });
      return;
    }

    if (path === "/api/registry/runtimes" && method === "POST") {
      const body = await readJsonObject(req, res);
      if (body === null) return;
      const name = getString(body, "name", { required: true, max: 120 })!;
      if (!RUNTIME_KINDS.includes(body.kind as RuntimeKind)) {
        throw new ProviderError(`Field "kind" must be one of: ${RUNTIME_KINDS.join(", ")}`, 400);
      }
      const kind = body.kind as RuntimeKind;
      const address = getString(body, "address", { max: 300 }) ?? "";
      const notes = getString(body, "notes", { max: 1000 }) ?? "";
      const enabled = getBooleanField(body, "enabled");
      sendJson(res, 201, store.createRuntime({ name, kind, address, notes, enabled }));
      return;
    }

    const registryRuntimeMatch = /^\/api\/registry\/runtimes\/([^/]+)$/.exec(path);
    if (registryRuntimeMatch) {
      const id = decodeParam(registryRuntimeMatch[1]!);
      if (id === null) throw new ProviderError("Invalid runtime id", 400);
      if (method === "PATCH") {
        const body = await readJsonObject(req, res);
        if (body === null) return;
        const changes: Parameters<ConversationStore["updateRuntime"]>[1] = {};
        if (body.name !== undefined) {
          changes.name = getString(body, "name", { required: true, max: 120 });
        }
        if (body.kind !== undefined) {
          if (!RUNTIME_KINDS.includes(body.kind as RuntimeKind)) {
            throw new ProviderError(`Field "kind" must be one of: ${RUNTIME_KINDS.join(", ")}`, 400);
          }
          changes.kind = body.kind as RuntimeKind;
        }
        if (body.address !== undefined) {
          changes.address = getString(body, "address", { max: 300 });
        }
        if (body.notes !== undefined) {
          changes.notes = getString(body, "notes", { max: 1000 });
        }
        if (body.enabled !== undefined) changes.enabled = getBooleanField(body, "enabled");
        const updated = store.updateRuntime(id, changes);
        if (!updated) {
          sendJson(res, 404, { error: `Unknown runtime: ${id}` });
          return;
        }
        sendJson(res, 200, updated);
        return;
      }
      if (method === "DELETE") {
        if (!store.deleteRuntime(id)) {
          sendJson(res, 404, { error: `Unknown runtime: ${id}` });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    if (path === "/api/registry/tools" && method === "GET") {
      sendJson(res, 200, { tools: store.listTools() });
      return;
    }

    if (path === "/api/registry/tools" && method === "POST") {
      const body = await readJsonObject(req, res);
      if (body === null) return;
      const name = getString(body, "name", { required: true, max: 100 })!;
      if (!TOOL_KINDS.includes(body.kind as ToolKind)) {
        throw new ProviderError(`Field "kind" must be one of: ${TOOL_KINDS.join(", ")}`, 400);
      }
      const kind = body.kind as ToolKind;
      const enabled = getBooleanField(body, "enabled");
      const permissions = getObjectField(body, "permissions") ?? {};
      const toolConfig = getObjectField(body, "config") ?? {};
      const description = getString(body, "description", { max: 1000 }) ?? "";
      const created = store.createTool({
        name,
        kind,
        enabled,
        permissions,
        config: toolConfig,
        description,
      });
      sendJson(res, 201, created);
      return;
    }

    const registryToolMatch = /^\/api\/registry\/tools\/([^/]+)$/.exec(path);
    if (registryToolMatch) {
      const id = decodeParam(registryToolMatch[1]!);
      if (id === null) throw new ProviderError("Invalid tool id", 400);
      if (method === "PATCH") {
        const body = await readJsonObject(req, res);
        if (body === null) return;
        const changes: Parameters<ConversationStore["updateTool"]>[1] = {};
        if (body.name !== undefined) {
          changes.name = getString(body, "name", { required: true, max: 100 });
        }
        if (body.kind !== undefined) {
          if (!TOOL_KINDS.includes(body.kind as ToolKind)) {
            throw new ProviderError(`Field "kind" must be one of: ${TOOL_KINDS.join(", ")}`, 400);
          }
          changes.kind = body.kind as ToolKind;
        }
        if (body.enabled !== undefined) changes.enabled = getBooleanField(body, "enabled");
        if (body.permissions !== undefined) changes.permissions = getObjectField(body, "permissions");
        if (body.config !== undefined) changes.config = getObjectField(body, "config");
        if (body.description !== undefined) {
          changes.description = getString(body, "description", { max: 1000 });
        }
        const updated = store.updateTool(id, changes);
        if (!updated) {
          sendJson(res, 404, { error: `Unknown tool: ${id}` });
          return;
        }
        sendJson(res, 200, updated);
        return;
      }
      if (method === "DELETE") {
        if (!store.deleteTool(id)) {
          sendJson(res, 404, { error: `Unknown tool: ${id}` });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    if (path === "/api/registry/verification-policies" && method === "GET") {
      sendJson(res, 200, { policies: store.listVerificationPolicies() });
      return;
    }

    if (path === "/api/registry/verification-policies" && method === "POST") {
      const body = await readJsonObject(req, res);
      if (body === null) return;
      const name = getString(body, "name", { required: true, max: 120 })!;
      if (body.trigger !== undefined && !VERIFICATION_TRIGGERS.includes(body.trigger as VerificationTrigger)) {
        throw new ProviderError(
          `Field "trigger" must be one of: ${VERIFICATION_TRIGGERS.join(", ")}`,
          400,
        );
      }
      const trigger = (body.trigger as VerificationTrigger | undefined) ?? "on_request";
      const modelRegistryId = getNullableId(body, "modelRegistryId") ?? null;
      const reviewerAgentId = getNullableId(body, "reviewerAgentId") ?? null;
      const allowRemoteReview = getBooleanField(body, "allowRemoteReview");
      validateVerificationRefs(modelRegistryId, reviewerAgentId, allowRemoteReview);
      const evidenceRequired = getBooleanField(body, "evidenceRequired");
      const timeoutMs = getNumberField(body, "timeoutMs", { min: 100, max: 86_400_000, integer: true });
      const notes = getString(body, "notes", { max: 4000 }) ?? "";
      const enabled = getBooleanField(body, "enabled");
      const created = store.createVerificationPolicy({
        name,
        enabled,
        trigger,
        modelRegistryId,
        reviewerAgentId,
        evidenceRequired,
        allowRemoteReview,
        timeoutMs: timeoutMs ?? undefined,
        notes,
      });
      sendJson(res, 201, created);
      return;
    }

    const registryVerificationMatch =
      /^\/api\/registry\/verification-policies\/([^/]+)$/.exec(path);
    if (registryVerificationMatch) {
      const id = decodeParam(registryVerificationMatch[1]!);
      if (id === null) throw new ProviderError("Invalid verification policy id", 400);
      if (method === "PATCH") {
        const body = await readJsonObject(req, res);
        if (body === null) return;
        const existing = store.getVerificationPolicy(id);
        if (!existing) {
          sendJson(res, 404, { error: `Unknown verification policy: ${id}` });
          return;
        }
        const changes: Parameters<ConversationStore["updateVerificationPolicy"]>[1] = {};
        if (body.name !== undefined) {
          changes.name = getString(body, "name", { required: true, max: 120 });
        }
        if (body.enabled !== undefined) changes.enabled = getBooleanField(body, "enabled");
        if (body.trigger !== undefined) {
          if (!VERIFICATION_TRIGGERS.includes(body.trigger as VerificationTrigger)) {
            throw new ProviderError(
              `Field "trigger" must be one of: ${VERIFICATION_TRIGGERS.join(", ")}`,
              400,
            );
          }
          changes.trigger = body.trigger as VerificationTrigger;
        }
        if (body.modelRegistryId !== undefined) {
          changes.modelRegistryId = getNullableId(body, "modelRegistryId");
        }
        if (body.reviewerAgentId !== undefined) {
          changes.reviewerAgentId = getNullableId(body, "reviewerAgentId");
        }
        if (body.evidenceRequired !== undefined) {
          changes.evidenceRequired = getBooleanField(body, "evidenceRequired");
        }
        if (body.allowRemoteReview !== undefined) {
          changes.allowRemoteReview = getBooleanField(body, "allowRemoteReview");
        }
        if (body.timeoutMs !== undefined) {
          changes.timeoutMs = getNumberField(body, "timeoutMs", {
            min: 100,
            max: 86_400_000,
            integer: true,
          }) ?? undefined;
        }
        if (body.notes !== undefined) {
          changes.notes = getString(body, "notes", { max: 4000 });
        }
        const finalModel =
          changes.modelRegistryId !== undefined ? changes.modelRegistryId : existing.modelRegistryId;
        const finalAllow =
          changes.allowRemoteReview !== undefined
            ? changes.allowRemoteReview
            : existing.allowRemoteReview;
        const finalAgent =
          changes.reviewerAgentId !== undefined
            ? changes.reviewerAgentId
            : existing.reviewerAgentId;
        validateVerificationRefs(finalModel, finalAgent, finalAllow);
        const updated = store.updateVerificationPolicy(id, changes);
        if (!updated) {
          sendJson(res, 404, { error: `Unknown verification policy: ${id}` });
          return;
        }
        sendJson(res, 200, updated);
        return;
      }
      if (method === "DELETE") {
        if (!store.deleteVerificationPolicy(id)) {
          sendJson(res, 404, { error: `Unknown verification policy: ${id}` });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    if (path === "/api/registry/routing-rules" && method === "GET") {
      sendJson(res, 200, { routingRules: store.listRoutingRules() });
      return;
    }

    if (path === "/api/registry/routing-rules" && method === "POST") {
      const body = await readJsonObject(req, res);
      if (body === null) return;
      const taskType = getString(body, "taskType", { required: true, max: 80 })!;
      const agentId = getNullableId(body, "agentId") ?? null;
      const modelRegistryId = getNullableId(body, "modelRegistryId") ?? null;
      validateRoutingRefs(agentId, modelRegistryId);
      const enabled = getBooleanField(body, "enabled");
      const notes = getString(body, "notes", { max: 1000 }) ?? "";
      sendJson(
        res,
        201,
        store.createRoutingRule({ taskType, agentId, modelRegistryId, enabled, notes }),
      );
      return;
    }

    const registryRoutingMatch = /^\/api\/registry\/routing-rules\/([^/]+)$/.exec(path);
    if (registryRoutingMatch) {
      const id = decodeParam(registryRoutingMatch[1]!);
      if (id === null) throw new ProviderError("Invalid routing rule id", 400);
      if (method === "PATCH") {
        const body = await readJsonObject(req, res);
        if (body === null) return;
        const changes: Parameters<ConversationStore["updateRoutingRule"]>[1] = {};
        if (body.taskType !== undefined) {
          changes.taskType = getString(body, "taskType", { required: true, max: 80 });
        }
        if (body.agentId !== undefined) changes.agentId = getNullableId(body, "agentId");
        if (body.modelRegistryId !== undefined) {
          changes.modelRegistryId = getNullableId(body, "modelRegistryId");
        }
        if (body.enabled !== undefined) changes.enabled = getBooleanField(body, "enabled");
        if (body.notes !== undefined) changes.notes = getString(body, "notes", { max: 1000 });
        const existing = store.getRoutingRule(id);
        if (!existing) {
          sendJson(res, 404, { error: `Unknown routing rule: ${id}` });
          return;
        }
        validateRoutingRefs(
          changes.agentId !== undefined ? changes.agentId : existing.agentId,
          changes.modelRegistryId !== undefined
            ? changes.modelRegistryId
            : existing.modelRegistryId,
        );
        sendJson(res, 200, store.updateRoutingRule(id, changes));
        return;
      }
      if (method === "DELETE") {
        if (!store.deleteRoutingRule(id)) {
          sendJson(res, 404, { error: `Unknown routing rule: ${id}` });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    if (path === "/api/routing/resolve" && method === "GET") {
      const taskType = url.searchParams.get("taskType");
      if (!taskType) throw new ProviderError('Query "taskType" is required', 400);
      sendJson(res, 200, resolveRoute(taskType.slice(0, 80)));
      return;
    }

    if (path === "/api/registry/orchestration" && method === "GET") {
      sendJson(res, 200, store.getOrchestrationSettings());
      return;
    }

    if (path === "/api/registry/orchestration" && method === "PATCH") {
      const body = await readJsonObject(req, res);
      if (body === null) return;
      const changes: Parameters<ConversationStore["updateOrchestrationSettings"]>[0] = {};
      if (body.maxParallelSessions !== undefined) {
        changes.maxParallelSessions =
          getNumberField(body, "maxParallelSessions", { min: 1, max: 32, integer: true }) ??
          undefined;
      }
      if (body.defaultTimeoutMs !== undefined) {
        changes.defaultTimeoutMs =
          getNumberField(body, "defaultTimeoutMs", {
            min: 100,
            max: 86_400_000,
            integer: true,
          }) ?? undefined;
      }
      if (body.spendingLimitUsd !== undefined) {
        changes.spendingLimitUsd = getNumberField(body, "spendingLimitUsd", {
          allowNull: true,
          min: 0,
          max: 1_000_000,
        });
      }
      sendJson(res, 200, store.updateOrchestrationSettings(changes));
      return;
    }

    // --- Dashboard ------------------------------------------------------
    if (path === "/api/dashboard" && method === "GET") {
      const usage = store.usageSummary();
      sendJson(res, 200, {
        app: "ZenAgentic",
        version: APP_VERSION,
        counts: store.dashboardCounts(),
        providers: publicProviders(config).map((p) => ({
          ...p,
          enabled: store.getProviderConfig(p.id)?.enabled ?? true,
        })),
        defaultProvider: config.defaultProvider,
        orchestration: store.getOrchestrationSettings(),
        recentConversations: store.listConversations().slice(0, 5),
        recentTasks: store.listTasks().slice(0, 5),
        projects: store.listProjects().slice(0, 5),
        agents: store.listAgents(),
        usage: {
          ...usage,
          pricingModels: Object.keys(config.pricing),
        },
        recentErrors: store.listErrors(5),
        errorCount: store.errorCount(),
      });
      return;
    }

    // --- Projects -------------------------------------------------------
    if (path === "/api/projects" && method === "GET") {
      sendJson(res, 200, { projects: store.listProjects() });
      return;
    }

    if (path === "/api/projects" && method === "POST") {
      const body = await readJsonObject(req, res);
      if (body === null) return;
      const name = getString(body, "name", { required: true, max: 120 })!;
      const description = getString(body, "description", { max: 4000 }) ?? "";
      sendJson(res, 201, store.createProject(name, description));
      return;
    }

    const projectMatch = /^\/api\/projects\/([^/]+)$/.exec(path);
    if (projectMatch) {
      const id = decodeParam(projectMatch[1]!);
      if (id === null) {
        sendJson(res, 400, { error: "Invalid project id" });
        return;
      }
      if (method === "GET") {
        const project = store.getProject(id);
        if (!project) {
          sendJson(res, 404, { error: `Unknown project: ${id}` });
          return;
        }
        sendJson(res, 200, project);
        return;
      }
      if (method === "PATCH") {
        const body = await readJsonObject(req, res);
        if (body === null) return;
        const name = getString(body, "name", { max: 120 });
        const description = getString(body, "description", { max: 4000 });
        if (name !== undefined && name.length === 0) {
          throw new ProviderError('Field "name" must not be empty', 400);
        }
        const updated = store.updateProject(id, { name, description });
        if (!updated) {
          sendJson(res, 404, { error: `Unknown project: ${id}` });
          return;
        }
        sendJson(res, 200, updated);
        return;
      }
      if (method === "DELETE") {
        if (!store.deleteProject(id)) {
          sendJson(res, 404, { error: `Unknown project: ${id}` });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    // --- Tasks ----------------------------------------------------------
    if (path === "/api/tasks" && method === "GET") {
      const projectId = url.searchParams.get("projectId") ?? undefined;
      const statusParam = url.searchParams.get("status") ?? undefined;
      let status: TaskStatus | undefined;
      if (statusParam !== undefined) {
        if (!isTaskStatus(statusParam)) {
          sendJson(res, 400, {
            error: `Invalid status. Use one of: ${TASK_STATUSES.join(", ")}`,
          });
          return;
        }
        status = statusParam;
      }
      sendJson(res, 200, { tasks: store.listTasks({ projectId, status }) });
      return;
    }

    if (path === "/api/tasks" && method === "POST") {
      const body = await readJsonObject(req, res);
      if (body === null) return;
      const title = getString(body, "title", { required: true, max: 200 })!;
      const description = getString(body, "description", { max: 4000 }) ?? "";
      const projectId = getNullableId(body, "projectId") ?? null;
      const agentId = getNullableId(body, "agentId") ?? null;
      let status: TaskStatus = "PENDING";
      if (body.status !== undefined) {
        if (!isTaskStatus(body.status)) {
          throw new ProviderError(`Invalid status. Use one of: ${TASK_STATUSES.join(", ")}`, 400);
        }
        status = body.status;
      }
      try {
        sendJson(
          res,
          201,
          store.createTask({ title, description, projectId, agentId, status }),
        );
      } catch (err) {
        if (err instanceof Error && /^Unknown (project|agent)/.test(err.message)) {
          throw new ProviderError(err.message, 400);
        }
        throw err;
      }
      return;
    }

    const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(path);
    if (taskMatch) {
      const id = decodeParam(taskMatch[1]!);
      if (id === null) {
        sendJson(res, 400, { error: "Invalid task id" });
        return;
      }
      if (method === "GET") {
        const task = store.getTask(id);
        if (!task) {
          sendJson(res, 404, { error: `Unknown task: ${id}` });
          return;
        }
        sendJson(res, 200, task);
        return;
      }
      if (method === "PATCH") {
        const body = await readJsonObject(req, res);
        if (body === null) return;
        const changes: {
          title?: string;
          description?: string;
          projectId?: string | null;
          agentId?: string | null;
          status?: TaskStatus;
        } = {};
        if (body.title !== undefined) {
          changes.title = getString(body, "title", { required: true, max: 200 });
        }
        if (body.description !== undefined) {
          changes.description = getString(body, "description", { max: 4000 });
        }
        if (body.projectId !== undefined) {
          changes.projectId = getNullableId(body, "projectId");
        }
        if (body.agentId !== undefined) {
          changes.agentId = getNullableId(body, "agentId");
        }
        if (body.status !== undefined) {
          if (!isTaskStatus(body.status)) {
            throw new ProviderError(`Invalid status. Use one of: ${TASK_STATUSES.join(", ")}`, 400);
          }
          changes.status = body.status;
        }
        let updated;
        try {
          updated = store.updateTask(id, changes);
        } catch (err) {
          if (err instanceof Error && /^(Unknown (project|agent)|Invalid task transition)/.test(err.message)) {
            throw new ProviderError(err.message, 400);
          }
          throw err;
        }
        if (!updated) {
          sendJson(res, 404, { error: `Unknown task: ${id}` });
          return;
        }
        if (changes.status !== undefined) {
          if (changes.status === "REVIEW") {
            store.createInbox(
              "approval",
              `Task ready for review: ${updated.title}`,
              "The task was moved to REVIEW and is waiting for approval or completion.",
            );
          } else if (changes.status === "COMPLETED") {
            store.createInbox(
              "task_completed",
              `Task completed: ${updated.title}`,
              updated.projectName ? `Project: ${updated.projectName}` : "No project assigned.",
            );
          } else if (changes.status === "FAILED") {
            store.createInbox(
              "task_failed",
              `Task failed: ${updated.title}`,
              updated.projectName ? `Project: ${updated.projectName}` : "No project assigned.",
            );
          }
        }
        sendJson(res, 200, updated);
        return;
      }
      if (method === "DELETE") {
        if (!store.deleteTask(id)) {
          sendJson(res, 404, { error: `Unknown task: ${id}` });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    // --- Agents ---------------------------------------------------------
    if (path === "/api/agents" && method === "GET") {
      sendJson(res, 200, { agents: store.listAgents().map(enrichAgent) });
      return;
    }

    if (path === "/api/agents" && method === "POST") {
      const body = await readJsonObject(req, res);
      if (body === null) return;
      const name = getString(body, "name", { required: true, max: 80 })!;
      if (!isAgentRole(body.role)) {
        throw new ProviderError(`Field "role" must be one of: ${AGENT_ROLES.join(", ")}`, 400);
      }
      const role: AgentRole = body.role;
      const description = getString(body, "description", { max: 2000 }) ?? "";
      const providerId = getString(body, "providerId", { max: 80 }) ?? "local-qwen";
      if (!config.providers.some((p) => p.id === providerId)) {
        throw new ProviderError(`Unknown provider: ${providerId}`, 400);
      }
      const model = getString(body, "model", { max: 120 }) ?? "";
      const permissions = getStringArray(body, "permissions") ?? [];
      const created = store.createAgent({
        name,
        role,
        description,
        providerId,
        model,
        permissions,
      });
      sendJson(res, 201, enrichAgent(created));
      return;
    }

    const agentMatch = /^\/api\/agents\/([^/]+)$/.exec(path);
    if (agentMatch) {
      const id = decodeParam(agentMatch[1]!);
      if (id === null) {
        sendJson(res, 400, { error: "Invalid agent id" });
        return;
      }
      if (method === "GET") {
        const agent = store.getAgent(id);
        if (!agent) {
          sendJson(res, 404, { error: `Unknown agent: ${id}` });
          return;
        }
        sendJson(res, 200, enrichAgent(agent));
        return;
      }
      if (method === "PATCH") {
        const body = await readJsonObject(req, res);
        if (body === null) return;
        const changes: {
          name?: string;
          role?: AgentRole;
          description?: string;
          providerId?: string;
          model?: string;
          permissions?: string[];
        } = {};
        if (body.name !== undefined) {
          changes.name = getString(body, "name", { required: true, max: 80 });
        }
        if (body.role !== undefined) {
          if (!isAgentRole(body.role)) {
            throw new ProviderError(`Field "role" must be one of: ${AGENT_ROLES.join(", ")}`, 400);
          }
          changes.role = body.role;
        }
        if (body.description !== undefined) {
          changes.description = getString(body, "description", { max: 2000 });
        }
        if (body.providerId !== undefined) {
          const providerId = getString(body, "providerId", { required: true, max: 80 })!;
          if (!config.providers.some((p) => p.id === providerId)) {
            throw new ProviderError(`Unknown provider: ${providerId}`, 400);
          }
          changes.providerId = providerId;
        }
        if (body.model !== undefined) {
          changes.model = getString(body, "model", { max: 120 });
        }
        if (body.permissions !== undefined) {
          changes.permissions = getStringArray(body, "permissions") ?? [];
        }
        const updated = store.updateAgent(id, changes);
        if (!updated) {
          sendJson(res, 404, { error: `Unknown agent: ${id}` });
          return;
        }
        sendJson(res, 200, enrichAgent(updated));
        return;
      }
      if (method === "DELETE") {
        if (!store.deleteAgent(id)) {
          sendJson(res, 404, { error: `Unknown agent: ${id}` });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    // --- Memory ---------------------------------------------------------
    if (path === "/api/memories" && method === "GET") {
      const q = url.searchParams.get("q") ?? undefined;
      const tag = url.searchParams.get("tag") ?? undefined;
      const projectId = url.searchParams.get("projectId") ?? undefined;
      sendJson(res, 200, { memories: store.listMemories({ q, tag, projectId }) });
      return;
    }

    if (path === "/api/memories/context" && method === "GET") {
      const projectId = url.searchParams.get("projectId") || null;
      const target = url.searchParams.get("target") || "local";
      if (target !== "local" && target !== "remote") {
        throw new ProviderError('Query "target" must be "local" or "remote"', 400);
      }
      const memories = store.selectMemoryContext({ projectId, target });
      sendJson(res, 200, { projectId, target, memories });
      return;
    }

    if (path === "/api/memories" && method === "POST") {
      const body = await readJsonObject(req, res);
      if (body === null) return;
      const title = getString(body, "title", { required: true, max: 160 })!;
      const content = getString(body, "content", { required: true, max: 20000 })!;
      const tags = getStringArray(body, "tags") ?? [];
      const source = getString(body, "source", { max: 240 }) ?? "";
      const projectId = getNullableId(body, "projectId") ?? null;
      let visibility: Parameters<ConversationStore["createMemory"]>[0]["visibility"];
      if (body.visibility !== undefined) {
        if (!isMemoryVisibility(body.visibility)) {
          throw new ProviderError('Field "visibility" must be one of: private, project, global', 400);
        }
        visibility = body.visibility;
      }
      try {
        sendJson(
          res,
          201,
          store.createMemory({ title, content, tags, source, projectId, visibility }),
        );
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("Unknown project")) {
          throw new ProviderError(err.message, 400);
        }
        throw err;
      }
      return;
    }

    const memoryMatch = /^\/api\/memories\/([^/]+)$/.exec(path);
    if (memoryMatch) {
      const id = decodeParam(memoryMatch[1]!);
      if (id === null) {
        sendJson(res, 400, { error: "Invalid memory id" });
        return;
      }
      if (method === "GET") {
        const memory = store.getMemory(id);
        if (!memory) {
          sendJson(res, 404, { error: `Unknown memory: ${id}` });
          return;
        }
        sendJson(res, 200, memory);
        return;
      }
      if (method === "PATCH") {
        const body = await readJsonObject(req, res);
        if (body === null) return;
        const changes: {
          title?: string;
          content?: string;
          tags?: string[];
          source?: string;
          projectId?: string | null;
          visibility?: "private" | "project" | "global";
        } = {};
        if (body.title !== undefined) {
          changes.title = getString(body, "title", { required: true, max: 160 });
        }
        if (body.content !== undefined) {
          changes.content = getString(body, "content", { required: true, max: 20000 });
        }
        if (body.tags !== undefined) {
          changes.tags = getStringArray(body, "tags") ?? [];
        }
        if (body.source !== undefined) {
          changes.source = getString(body, "source", { max: 240 });
        }
        if (body.projectId !== undefined) {
          changes.projectId = getNullableId(body, "projectId");
        }
        if (body.visibility !== undefined) {
          if (!isMemoryVisibility(body.visibility)) {
            throw new ProviderError('Field "visibility" must be one of: private, project, global', 400);
          }
          changes.visibility = body.visibility;
        }
        try {
          const updated = store.updateMemory(id, changes);
          if (!updated) {
            sendJson(res, 404, { error: `Unknown memory: ${id}` });
            return;
          }
          sendJson(res, 200, updated);
        } catch (err) {
          if (err instanceof Error && err.message.startsWith("Unknown project")) {
            throw new ProviderError(err.message, 400);
          }
          throw err;
        }
        return;
      }
      if (method === "DELETE") {
        if (!store.deleteMemory(id)) {
          sendJson(res, 404, { error: `Unknown memory: ${id}` });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    // --- Inbox ----------------------------------------------------------
    if (path === "/api/inbox" && method === "GET") {
      sendJson(res, 200, {
        notifications: store.listInbox(),
        unreadCount: store.unreadInboxCount(),
      });
      return;
    }

    if (path === "/api/inbox/read-all" && method === "POST") {
      sendJson(res, 200, { ok: true, updated: store.markAllInboxRead() });
      return;
    }

    const inboxMatch = /^\/api\/inbox\/([^/]+)$/.exec(path);
    if (inboxMatch) {
      const id = decodeParam(inboxMatch[1]!);
      if (id === null) {
        sendJson(res, 400, { error: "Invalid inbox id" });
        return;
      }
      if (method === "PATCH") {
        const body = await readJsonObject(req, res);
        if (body === null) return;
        if (body.read !== true) {
          throw new ProviderError('Field "read" must be true (marking as read only)', 400);
        }
        const updated = store.markInboxRead(id);
        if (!updated) {
          sendJson(res, 404, { error: `Unknown notification: ${id}` });
          return;
        }
        sendJson(res, 200, updated);
        return;
      }
      if (method === "DELETE") {
        if (!store.deleteInbox(id)) {
          sendJson(res, 404, { error: `Unknown notification: ${id}` });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    // --- Usage + errors -------------------------------------------------
    if (path === "/api/usage" && method === "GET") {
      sendJson(res, 200, {
        ...store.usageSummary(),
        pricingModels: Object.keys(config.pricing),
      });
      return;
    }

    if (path === "/api/errors" && method === "GET") {
      sendJson(res, 200, { errors: store.listErrors(), count: store.errorCount() });
      return;
    }

    // --- Restore from JSON export ----------------------------------------
    if (path === "/api/restore" && method === "POST") {
      const body = await readJsonObject(req, res, false, MAX_RESTORE_BYTES);
      if (body === null) return;
      const mode = body.mode === undefined ? "merge" : body.mode;
      if (mode !== "merge" && mode !== "replace") {
        throw new ProviderError('Field "mode" must be "merge" or "replace"', 400);
      }
      if (mode === "replace" && body.confirm !== "REPLACE") {
        throw new ProviderError('Replace mode requires confirm: "REPLACE"', 400);
      }
      const exported = body.export;
      if (typeof exported !== "object" || exported === null || Array.isArray(exported)) {
        throw new ProviderError('Field "export" must be a JSON object', 400);
      }
      const wrapper = exported as Record<string, unknown>;
      if (wrapper.app !== undefined && wrapper.app !== "ZenAgentic") {
        throw new ProviderError('Field "export.app" must be "ZenAgentic"', 400);
      }
      const data =
        typeof wrapper.data === "object" &&
        wrapper.data !== null &&
        !Array.isArray(wrapper.data)
          ? (wrapper.data as Record<string, unknown>)
          : wrapper;
      let result;
      try {
        result = store.importData(data, { mode });
      } catch (err) {
        throw new ProviderError(err instanceof Error ? err.message : String(err), 400);
      }
      store.createInbox(
        "system",
        "Workspace restored",
        `Restored from JSON export (${mode}): ${result.counts.conversations} conversation(s), ${result.counts.projects} project(s), ${result.counts.tasks} task(s), ${result.counts.agents} agent(s), ${result.counts.memories} memory note(s).`,
      );
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    // --- Export + backup ------------------------------------------------
    if (path === "/api/export" && method === "GET") {
      const payload = JSON.stringify(
        {
          app: "ZenAgentic",
          version: APP_VERSION,
          exportedAt: new Date().toISOString(),
          data: store.exportData(),
        },
        null,
        2,
      );
      const filename = `zenagentic-export-${new Date().toISOString().slice(0, 10)}.json`;
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}"`,
        "content-length": Buffer.byteLength(payload),
        "cache-control": "no-store",
      });
      res.end(payload);
      return;
    }

    if (path === "/api/backup" && method === "GET") {
      const tmpPath = join(tmpdir(), `zenagentic-backup-${process.pid}-${Date.now()}.db`);
      try {
        store.backupTo(tmpPath);
        const data = await readFile(tmpPath);
        store.createInbox(
          "system",
          "Backup downloaded",
          `SQLite backup created (${data.length} bytes).`,
        );
        const filename = `zenagentic-backup-${new Date().toISOString().slice(0, 10)}.db`;
        res.writeHead(200, {
          "content-type": "application/vnd.sqlite3",
          "content-disposition": `attachment; filename="${filename}"`,
          "content-length": data.length,
          "cache-control": "no-store",
        });
        res.end(data);
      } finally {
        await unlink(tmpPath).catch(() => {});
      }
      return;
    }

    // --- Conversations --------------------------------------------------
    if (path === "/api/conversations" && method === "GET") {
      sendJson(res, 200, { conversations: store.listConversations() });
      return;
    }

    if (path === "/api/conversations" && method === "POST") {
      const body = await readJsonObject(req, res, true);
      if (body === null) return;
      let title: string | undefined;
      if (body.title !== undefined && body.title !== null) {
        if (typeof body.title !== "string") {
          sendJson(res, 400, { error: 'Field "title" must be a string' });
          return;
        }
        title = body.title;
      }
      sendJson(res, 201, store.createConversation(title));
      return;
    }

    const conversationMatch = /^\/api\/conversations\/([^/]+)$/.exec(path);
    if (conversationMatch) {
      const id = decodeParam(conversationMatch[1]!);
      if (id === null) {
        sendJson(res, 400, { error: "Invalid conversation id" });
        return;
      }
      if (method === "GET") {
        const conversation = store.getConversation(id);
        if (!conversation) {
          sendJson(res, 404, { error: `Unknown conversation: ${id}` });
          return;
        }
        sendJson(res, 200, conversation);
        return;
      }
      if (method === "DELETE") {
        if (!store.deleteConversation(id)) {
          sendJson(res, 404, { error: `Unknown conversation: ${id}` });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    // --- Chat ------------------------------------------------------------
    if (path === "/api/chat" && method === "POST") {
      const body = await readJsonObject(req, res);
      if (body === null) return;
      const messages = body.messages;
      if (!Array.isArray(messages) || messages.length === 0 || !messages.every(isChatMessage)) {
        sendJson(res, 400, {
          error: 'Field "messages" must be a non-empty array of { role, content }',
        });
        return;
      }
      const typedMessages = messages as ChatMessage[];

      let conversationId: string | undefined;
      if (body.conversationId !== undefined && body.conversationId !== null) {
        if (typeof body.conversationId !== "string" || body.conversationId.length === 0) {
          sendJson(res, 400, { error: 'Field "conversationId" must be a non-empty string' });
          return;
        }
        if (!store.getConversation(body.conversationId)) {
          sendJson(res, 404, { error: `Unknown conversation: ${body.conversationId}` });
          return;
        }
        const last = typedMessages[typedMessages.length - 1];
        if (!last || last.role !== "user") {
          sendJson(res, 400, {
            error: 'The last message must have role "user" when saving to a conversation',
          });
          return;
        }
        conversationId = body.conversationId;
      }

      const providerId =
        typeof body.provider === "string" && body.provider.length > 0
          ? body.provider
          : config.defaultProvider;
      const provider = config.providers.find((p) => p.id === providerId);
      if (!provider) {
        sendJson(res, 400, { error: `Unknown provider: ${providerId}` });
        return;
      }
      if (!isProviderEnabled(provider.id)) {
        throw new ProviderError(`Provider "${provider.id}" is disabled in the provider registry.`, 400);
      }
      if (!isModelEnabled(provider.id, provider.model)) {
        throw new ProviderError(
          `Model "${provider.id}/${provider.model}" is disabled in the model registry.`,
          400,
        );
      }
      enforceSpendingLimit();
      try {
        const result = await chat(provider, typedMessages, fetchImpl);
        recordUsageFor(store, config, result, "chat");
        if (conversationId) {
          const lastUser = typedMessages[typedMessages.length - 1]!;
          try {
            store.appendTurn(
              conversationId,
              lastUser.content,
              result.reply,
              result.provider,
              result.model,
            );
          } catch (err) {
            if (err instanceof Error && err.message.startsWith("Unknown conversation")) {
              sendJson(res, 404, { error: err.message });
              return;
            }
            throw err;
          }
          sendJson(res, 200, { ...result, conversationId });
        } else {
          sendJson(res, 200, result);
        }
      } catch (err) {
        if (err instanceof ProviderError) {
          if (provider.available) {
            recordProviderFailure(store, provider.id, err.status, err.message);
          }
          throw err;
        }
        const message = err instanceof Error ? err.message : String(err);
        const wrapped = `Provider request failed: ${message}`;
        if (provider.available) {
          recordProviderFailure(store, provider.id, 502, wrapped);
        }
        throw new ProviderError(wrapped, 502);
      }
      return;
    }

    // --- System info ----------------------------------------------------
    if (path === "/api/system" && method === "GET") {
      sendJson(res, 200, detectEnvironment());
      return;
    }

    // --- Coding Agent (OpenCode integration) ----------------------------
    if (path === "/api/coding/status" && method === "GET") {
      const environment = detectEnvironment();
      const service = await discoverOpenCodeService();
      if (service) {
        sendJson(res, 200, {
          available: true,
          version: service.version ?? null,
          pid: service.pid ?? null,
          source: service.source === "environment" ? "environment" : "service registration",
          environment,
        });
      } else {
        sendJson(res, 200, {
          available: false,
          version: null,
          pid: null,
          source: null,
          message:
            "OpenCode service not found. Start OpenCode (for example: opencode serve) or set OPENCODE_SERVER_URL and OPENCODE_PASSWORD.",
          environment,
        });
      }
      return;
    }

    if (path === "/api/coding/workspaces" && method === "GET") {
      const environment = detectEnvironment();
      const service = await discoverOpenCodeService();
      const isAllowed = (dir: string): boolean =>
        config.workspaceRoots.length === 0 ||
        config.workspaceRoots.some((root) => {
          const rel = relative(root, dir);
          return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
        });
      const workspaces: Array<{ directory: string; vcs: string | null }> = [];
      if (service) {
        try {
          const projects = await new OpenCodeClient(service).listProjects();
          for (const p of Array.isArray(projects) ? projects : []) {
            const pr = asRecord(p);
            if (
              typeof pr.canonical === "string" &&
              isDirectory(pr.canonical) &&
              isAllowed(pr.canonical)
            ) {
              workspaces.push({
                directory: pr.canonical,
                vcs: typeof pr.vcs === "string" ? pr.vcs : null,
              });
            }
          }
        } catch {
          /* project list failure is non-fatal; default directory is still shown */
        }
      }
      const cwd = resolve(process.cwd());
      const defaultDirectory =
        isAllowed(cwd) && isDirectory(cwd) ? cwd : (config.workspaceRoots[0] ?? cwd);
      if (
        isDirectory(defaultDirectory) &&
        !workspaces.some((w) => w.directory === defaultDirectory)
      ) {
        workspaces.unshift({ directory: defaultDirectory, vcs: null });
      }
      sendJson(res, 200, {
        opencodeAvailable: Boolean(service),
        workspaces,
        defaultDirectory,
        workspaceRoots: config.workspaceRoots,
        environment,
      });
      return;
    }

    if (path === "/api/coding/options" && method === "GET") {
      const directory = resolveWorkspaceDirectory(
        url.searchParams.get("directory"),
        config.workspaceRoots,
      );
      const client = await requireOpenCodeClient();
      const optionsData = await getCodingOptions(client, directory);
      sendJson(res, 200, { directory, ...optionsData });
      return;
    }

    if (path === "/api/coding/sessions" && method === "GET") {
      await reconcileCodingSessions();
      sendJson(res, 200, { sessions: store.listCodingSessions() });
      return;
    }

    if (path === "/api/coding/sessions" && method === "POST") {
      const body = await readJsonObject(req, res);
      if (body === null) return;
      const directory = resolveWorkspaceDirectory(body.directory, config.workspaceRoots);
      const promptText = getString(body, "prompt", { required: true, max: 20000 })!;
      const providerID = getString(body, "providerID", { required: true, max: 120 })!;
      const modelId = getString(body, "modelId", { required: true, max: 200 })!;
      const agent = getString(body, "agent", { max: 80 }) || "build";
      const client = await requireOpenCodeClient();
      const optionsData = await getCodingOptions(client, directory);
      const model = optionsData.models.find(
        (m) => m.providerID === providerID && m.id === modelId,
      );
      if (!model) {
        throw new ProviderError(
          `Model not available for this workspace: ${providerID}/${modelId}`,
          400,
        );
      }
      if (!optionsData.agents.some((a) => a.id === agent)) {
        throw new ProviderError(`Agent not available: ${agent}`, 400);
      }
      enforceSpendingLimit();
      const orchestration = store.getOrchestrationSettings();
      const activeResp = await client.listActiveSessions().catch(() => ({ data: {} }));
      const activeMap = asRecord(activeResp.data);
      const activeCount = store
        .listCodingSessions()
        .filter((s) => Object.prototype.hasOwnProperty.call(activeMap, s.id)).length;
      if (activeCount >= orchestration.maxParallelSessions) {
        throw new ProviderError(
          `Concurrency limit reached (${activeCount}/${orchestration.maxParallelSessions} active coding sessions). Wait for one to finish or increase maxParallelSessions in Settings.`,
          429,
        );
      }
      const title = promptText.replace(/\s+/g, " ").trim().slice(0, 80);
      const created = await client.createSession({
        title,
        agent,
        model: { providerID: model.providerID, id: model.id },
        directory,
        permissions: buildEffectiveCodingPermissions(),
        metadata: { zenagentic: true },
      });
      const ocSession = asRecord(created.data);
      const sessionId = String(ocSession.id ?? "");
      if (!sessionId) throw new ProviderError("OpenCode did not return a session id", 502);
      const stored = store.createCodingSession({
        id: sessionId,
        title: typeof ocSession.title === "string" && ocSession.title ? ocSession.title : title,
        directory,
        agent,
        providerId: model.providerID,
        modelId: model.id,
        status: "starting",
        latestPrompt: promptText,
        timeoutMs: orchestration.defaultTimeoutMs,
      });
      try {
        await client.prompt(sessionId, promptText);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        store.updateCodingSession(sessionId, { status: "failed" });
        store.recordError(model.providerID, 502, sanitizeMessage(message));
        store.createInbox(
          "task_failed",
          `Coding agent failed to start: ${stored.title}`,
          sanitizeMessage(message),
        );
        throw err;
      }
      store.updateCodingSession(sessionId, { status: "running" });
      sendJson(res, 201, { id: sessionId, session: store.getCodingSession(sessionId) });
      return;
    }

    const codingSessionMatch = /^\/api\/coding\/sessions\/([^/]+)$/.exec(path);
    if (codingSessionMatch && method === "GET") {
      const id = decodeParam(codingSessionMatch[1]!);
      if (id === null) throw new ProviderError("Invalid coding session id", 400);
      const stored = store.getCodingSession(id);
      if (!stored) {
        sendJson(res, 404, { error: `Unknown coding session: ${id}` });
        return;
      }
      const client = await requireOpenCodeClient();
      let [sessionResp, activeResp, msgResp, permResp, diffResp] = await Promise.all([
        client.getSession(id),
        client.listActiveSessions().catch(() => ({ data: {} })),
        client.listMessages(id),
        client.listPermissions(id).catch(() => ({ data: [] })),
        client.getSessionDiff(id).catch(() => ({ data: [] })),
      ]);
      let sessionInfo = asRecord(sessionResp.data);
      let activeMap = asRecord(activeResp.data);
      let active = Object.prototype.hasOwnProperty.call(activeMap, id);
      let rawMessages: unknown[] = Array.isArray(msgResp.data) ? msgResp.data : [];
      let rawPermissions: Array<Record<string, any>> = Array.isArray(permResp.data)
        ? permResp.data.map((p) => asRecord(p))
        : [];
      let status = deriveCodingStatus(
        active,
        sessionInfo,
        rawMessages,
        rawPermissions.length,
      );
      let stopReason: string | undefined;
      if (
        (status === "running" || status === "waiting_approval") &&
        stored.runStartedAt &&
        Date.now() - Date.parse(stored.runStartedAt) > stored.timeoutMs
      ) {
        await client.interrupt(id).catch(() => {});
        for (const perm of rawPermissions) {
          const permId = String(perm.id ?? "");
          if (permId) {
            await client.replyPermission(id, permId, "reject", "Timed out").catch(() => {});
          }
        }
        stopReason = `Timed out after ${stored.timeoutMs} ms and was interrupted.`;
        const [s2, a2, m2, p2, d2] = await Promise.all([
          client.getSession(id).catch(() => sessionResp),
          client.listActiveSessions().catch(() => activeResp),
          client.listMessages(id).catch(() => msgResp),
          client.listPermissions(id).catch(() => ({ data: [] })),
          client.getSessionDiff(id).catch(() => diffResp),
        ]);
        sessionResp = s2;
        activeResp = a2;
        msgResp = m2;
        permResp = p2;
        diffResp = d2;
        sessionInfo = asRecord(sessionResp.data);
        activeMap = asRecord(activeResp.data);
        active = Object.prototype.hasOwnProperty.call(activeMap, id);
        rawMessages = Array.isArray(msgResp.data) ? msgResp.data : [];
        rawPermissions = Array.isArray(permResp.data)
          ? permResp.data.map((p) => asRecord(p))
          : [];
        status = deriveCodingStatus(active, sessionInfo, rawMessages, rawPermissions.length);
        if (status === "running" || status === "waiting_approval") status = "interrupted";
      }
      const lastIdle = [...rawMessages]
        .reverse()
        .map((m) => asRecord(m))
        .find((m) => m.type === "idle");
      const errorDetail = lastIdle?.error
        ? extractErrorMessage(lastIdle.error, "OpenCode session failed")
        : "OpenCode session failed";
      syncCodingSession(stored, status, sessionInfo, rawPermissions, errorDetail, stopReason);
      const updated = store.getCodingSession(id) ?? stored;
      const permissions = rawPermissions.map((perm) => {
        const action = typeof perm.action === "string" ? perm.action : "";
        const resources = Array.isArray(perm.resources) ? perm.resources.map(String) : [];
        const assessment = assessPermission({ action, resources });
        return {
          id: perm.id,
          sessionID: perm.sessionID,
          action: perm.action,
          resources: perm.resources ?? [],
          save: perm.save ?? [],
          metadata: perm.metadata ?? null,
          message: perm.message ?? "",
          risk: assessment.risk,
          riskReason: assessment.reason,
        };
      });
      sendJson(res, 200, {
        session: updated,
        opencode: {
          id,
          title: sessionInfo.title ?? updated.title,
          agent: sessionInfo.agent ?? updated.agent,
          model: sessionInfo.model ?? { providerID: updated.providerId, id: updated.modelId },
          outcome: sessionInfo.outcome ?? null,
          cost: typeof sessionInfo.cost === "number" ? sessionInfo.cost : 0,
          tokens: sessionInfo.tokens ?? null,
          active,
          status,
          messages: normalizeOpenCodeMessages(rawMessages),
          permissions,
          diff: Array.isArray(diffResp.data) ? diffResp.data : [],
          checkedAt: new Date().toISOString(),
        },
      });
      return;
    }

    const codingPromptMatch = /^\/api\/coding\/sessions\/([^/]+)\/prompt$/.exec(path);
    if (codingPromptMatch && method === "POST") {
      const id = decodeParam(codingPromptMatch[1]!);
      if (id === null) throw new ProviderError("Invalid coding session id", 400);
      const stored = store.getCodingSession(id);
      if (!stored) {
        sendJson(res, 404, { error: `Unknown coding session: ${id}` });
        return;
      }
      const body = await readJsonObject(req, res);
      if (body === null) return;
      const text = getString(body, "text", { required: true, max: 20000 })!;
      enforceSpendingLimit();
      const client = await requireOpenCodeClient();
      await client.prompt(id, text);
      store.updateCodingSession(id, {
        status: "running",
        latestPrompt: text,
        runStartedAt: new Date().toISOString(),
      });
      sendJson(res, 200, { ok: true, id, session: store.getCodingSession(id) });
      return;
    }

    const codingPermissionMatch =
      /^\/api\/coding\/sessions\/([^/]+)\/permissions\/([^/]+)$/.exec(path);
    if (codingPermissionMatch && method === "POST") {
      const id = decodeParam(codingPermissionMatch[1]!);
      const requestId = decodeParam(codingPermissionMatch[2]!);
      if (id === null || requestId === null) {
        throw new ProviderError("Invalid permission request id", 400);
      }
      const stored = store.getCodingSession(id);
      if (!stored) {
        sendJson(res, 404, { error: `Unknown coding session: ${id}` });
        return;
      }
      const body = await readJsonObject(req, res);
      if (body === null) return;
      const decision = body.decision;
      if (decision !== "once" && decision !== "reject") {
        throw new ProviderError('Field "decision" must be "once" or "reject"', 400);
      }
      let message: string | undefined;
      if (body.message !== undefined && body.message !== null) {
        if (typeof body.message !== "string") {
          throw new ProviderError('Field "message" must be a string', 400);
        }
        message = body.message.slice(0, 1000);
      }
      const client = await requireOpenCodeClient();
      await client.replyPermission(id, requestId, decision, message);
      sendJson(res, 200, { ok: true, decision, requestId });
      return;
    }

    const codingInterruptMatch = /^\/api\/coding\/sessions\/([^/]+)\/interrupt$/.exec(path);
    if (codingInterruptMatch && method === "POST") {
      const id = decodeParam(codingInterruptMatch[1]!);
      if (id === null) throw new ProviderError("Invalid coding session id", 400);
      const stored = store.getCodingSession(id);
      if (!stored) {
        sendJson(res, 404, { error: `Unknown coding session: ${id}` });
        return;
      }
      const client = await requireOpenCodeClient();
      const result = await client.interrupt(id);
      let rejectedPermissions = 0;
      // Always clear any pending approvals so a cancelled run cannot stay
      // parked on a permission prompt (real OpenCode usually clears them
      // itself, but this covers races and alternate backends).
      const pending = await client.listPermissions(id).catch(() => ({ data: [] }));
      for (const perm of pending.data ?? []) {
        const permId = String(asRecord(perm).id ?? "");
        if (!permId) continue;
        try {
          await client.replyPermission(id, permId, "reject", "Interrupted by user");
          rejectedPermissions += 1;
        } catch {
          /* permission may already be resolved */
        }
      }
      sendJson(res, 200, { interrupted: Boolean(result.interrupted), rejectedPermissions });
      return;
    }

    const codingDiffMatch = /^\/api\/coding\/sessions\/([^/]+)\/diff$/.exec(path);
    if (codingDiffMatch && method === "GET") {
      const id = decodeParam(codingDiffMatch[1]!);
      if (id === null) throw new ProviderError("Invalid coding session id", 400);
      if (!store.getCodingSession(id)) {
        sendJson(res, 404, { error: `Unknown coding session: ${id}` });
        return;
      }
      const client = await requireOpenCodeClient();
      const diff = await client.getSessionDiff(id);
      sendJson(res, 200, { diff: Array.isArray(diff.data) ? diff.data : [] });
      return;
    }

    const codingGitMatch = /^\/api\/coding\/sessions\/([^/]+)\/git\/(status|diff)$/.exec(path);
    if (codingGitMatch && method === "GET") {
      const id = decodeParam(codingGitMatch[1]!);
      if (id === null) throw new ProviderError("Invalid coding session id", 400);
      const stored = store.getCodingSession(id);
      if (!stored) {
        sendJson(res, 404, { error: `Unknown coding session: ${id}` });
        return;
      }
      const client = await requireOpenCodeClient();
      if (codingGitMatch[2] === "status") {
        const data = await client.vcsStatus(stored.directory);
        sendJson(res, 200, { status: Array.isArray(data.data) ? data.data : [] });
      } else {
        const mode = url.searchParams.get("mode") ?? "working";
        if (!["working", "branch", "committed"].includes(mode)) {
          throw new ProviderError('Query "mode" must be working, branch or committed', 400);
        }
        const data = await client.vcsDiff(stored.directory, mode);
        sendJson(res, 200, { mode, diff: Array.isArray(data.data) ? data.data : [] });
      }
      return;
    }

    if (path.startsWith("/api/")) {
      sendJson(res, 404, { error: "Unknown API endpoint" });
      return;
    }

    if (method !== "GET" && method !== "HEAD") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    await serveStatic(res, publicDir, path);
  }

  return server;
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const config = loadConfig();
  const server = createApp(config);
  server.listen(config.port, config.host, () => {
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : config.port;
    console.log(`ZenAgentic listening on http://${config.host}:${port}`);
    console.log(`Default provider: ${config.defaultProvider}`);
    console.log(`Data directory: ${config.dataDir}`);
  });
  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
