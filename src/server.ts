import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { readFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, publicProviders } from "./config.js";
import type { AppConfig } from "./config.js";
import { estimateCostUsd } from "./pricing.js";
import { chat, testProviderConnection, testProviderInference } from "./providers.js";
import type { FetchLike } from "./providers.js";
import {
  AGENT_ROLES,
  ConversationStore,
  isAgentRole,
  isTaskStatus,
  TASK_STATUSES,
} from "./store.js";
import type { AgentRole, TaskStatus } from "./store.js";
import { isChatMessage, ProviderError } from "./types.js";
import type { ChatMessage, ChatResult } from "./types.js";

const MAX_BODY_BYTES = 1_000_000;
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

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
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
): Promise<Record<string, unknown> | null> {
  const raw = await readBody(req);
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

async function serveStatic(
  res: ServerResponse,
  publicDir: string,
  urlPath: string,
): Promise<void> {
  const decoded = decodeURIComponent(urlPath);
  const rel = decoded === "/" ? "/index.html" : decoded;
  const root = resolve(publicDir);
  const target = resolve(root, `.${normalize(rel)}`);
  if (target !== root && !target.startsWith(root + sep)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }
  try {
    const data = await readFile(target);
    res.writeHead(200, {
      "content-type": MIME[extname(target).toLowerCase()] ?? "application/octet-stream",
      "content-length": data.length,
      "cache-control": "no-cache",
    });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: "Not found" });
  }
}

export function createApp(config: AppConfig, options: AppOptions = {}): Server {
  const publicDir = options.publicDir ?? DEFAULT_PUBLIC_DIR;
  const fetchImpl = options.fetchImpl ?? fetch;
  const ownsStore = options.store === undefined;
  const store: ConversationStore =
    options.store ?? new ConversationStore(join(config.dataDir, "zenagentic.db"));
  store.syncProviderConfigs(config.providers);

  const enrichAgent = (agent: ReturnType<ConversationStore["getAgent"]> & object) => {
    const provider = config.providers.find((p) => p.id === agent.providerId);
    return {
      ...agent,
      providerLabel: provider ? provider.label : agent.providerId,
      effectiveModel: agent.model.length > 0 ? agent.model : (provider?.model ?? ""),
    };
  };

  const server = createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof ProviderError) {
        sendJson(res, err.status, { error: err.message });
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

    // --- Health ---------------------------------------------------------
    if (path === "/api/health" && method === "GET") {
      sendJson(res, 200, { ok: true, name: "ZenAgentic", version: APP_VERSION });
      return;
    }

    // --- Providers ------------------------------------------------------
    if (path === "/api/providers" && method === "GET") {
      sendJson(res, 200, {
        defaultProvider: config.defaultProvider,
        providers: publicProviders(config),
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

    // --- Dashboard ------------------------------------------------------
    if (path === "/api/dashboard" && method === "GET") {
      const usage = store.usageSummary();
      sendJson(res, 200, {
        app: "ZenAgentic",
        version: APP_VERSION,
        counts: store.dashboardCounts(),
        providers: publicProviders(config),
        defaultProvider: config.defaultProvider,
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

    if (path === "/api/memories" && method === "POST") {
      const body = await readJsonObject(req, res);
      if (body === null) return;
      const title = getString(body, "title", { required: true, max: 160 })!;
      const content = getString(body, "content", { required: true, max: 20000 })!;
      const tags = getStringArray(body, "tags") ?? [];
      const source = getString(body, "source", { max: 240 }) ?? "";
      const projectId = getNullableId(body, "projectId") ?? null;
      try {
        sendJson(res, 201, store.createMemory({ title, content, tags, source, projectId }));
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
