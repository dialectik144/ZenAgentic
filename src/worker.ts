import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, relative, resolve } from "node:path";
import type { FetchLike } from "./providers.js";
import type { RemoteTaskRecord } from "./store.js";

/**
 * Reference remote worker for ZenAgentic Mission Control.
 *
 * Security model: the worker holds only its own per-worker token and explicit
 * configuration (allowed workspace roots, optional local inference endpoint).
 * It never receives Mission Control credentials, never runs arbitrary shell
 * commands, and only executes the fixed task kinds below within its roots.
 * Everything it reports back is untrusted data from Mission Control's view.
 */

export type WorkerTaskKind = RemoteTaskRecord["kind"];

export interface WorkerInferenceConfig {
  baseUrl: string;
  apiKey?: string;
  model?: string;
}

export interface RemoteWorkerConfig {
  /** Mission Control base URL, e.g. http://127.0.0.1:3000 or a Tailscale URL. */
  baseUrl: string;
  workerId: string;
  token: string;
  fetchImpl?: FetchLike;
  /** Worker-local directories the worker may list/read. Empty = no filesystem tasks. */
  workspaceRoots?: string[];
  /** Optional OpenAI-compatible inference endpoint running on/near this worker. */
  inference?: WorkerInferenceConfig;
  /** Extra delay hook used by tests to simulate slow execution. */
  executeDelayMs?: number;
}

const MAX_TEXT_BYTES = 64 * 1024;
const MAX_ENTRIES = 500;
const SECRET_BASENAME = /^\.env(\..*)?$|\.key$|\.pem$|credentials|service\.json$/i;

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/** Resolve `input` inside one of the allowed roots, rejecting escapes/symlinks/secrets. */
export function resolveInsideRoots(roots: string[], input: string): string {
  if (typeof input !== "string" || input.trim().length === 0) {
    throw new Error("Field \"path\" is required");
  }
  if (isAbsolute(input)) throw new Error("Absolute paths are not allowed; use a path relative to an allowed workspace root");
  let chosen: string | null = null;
  for (const root of roots) {
    let realRoot: string;
    try {
      realRoot = realpathSync(root);
    } catch {
      continue;
    }
    const target = resolve(realRoot, input.trim());
    const r = relative(realRoot, target);
    if (r === "" || (!r.startsWith("..") && !isAbsolute(r))) {
      chosen = target;
      break;
    }
  }
  if (!chosen) throw new Error("Path is outside the worker's allowed workspace roots");
  if (SECRET_BASENAME.test(basename(chosen))) throw new Error("Refusing to access a secret/credential file");
  let realTarget: string;
  try {
    realTarget = realpathSync(chosen);
  } catch {
    throw new Error(`Path does not exist: ${input}`);
  }
  for (const root of roots) {
    let realRoot: string;
    try {
      realRoot = realpathSync(root);
    } catch {
      continue;
    }
    const r = relative(realRoot, realTarget);
    if (r === "" || (!r.startsWith("..") && !isAbsolute(r))) return realTarget;
  }
  throw new Error("Path resolves outside the worker's allowed workspace roots (symlink)");
}

export class RemoteWorker {
  readonly config: RemoteWorkerConfig;
  private readonly fetchImpl: FetchLike;

  constructor(config: RemoteWorkerConfig) {
    this.config = config;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  get capabilities(): WorkerTaskKind[] {
    const caps: WorkerTaskKind[] = ["echo"];
    if ((this.config.workspaceRoots ?? []).length > 0) caps.push("workspace-list", "workspace-read");
    if (this.config.inference) caps.push("inference");
    return caps;
  }

  private url(path: string): string {
    return `${trimSlash(this.config.baseUrl)}${path}`;
  }

  private headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      authorization: `Bearer ${this.config.token}`,
    };
  }

  private async request(path: string, init: RequestInit): Promise<any> {
    const res = await this.fetchImpl(this.url(path), {
      ...init,
      headers: { ...this.headers(), ...(init.headers as Record<string, string> | undefined) },
    });
    const text = await res.text().catch(() => "");
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      const message = typeof data?.error === "string" ? data.error : `HTTP ${res.status}`;
      throw new Error(message);
    }
    return data;
  }

  async heartbeat(resources: Record<string, unknown> = {}): Promise<any> {
    return this.request(`/api/workers/${encodeURIComponent(this.config.workerId)}/heartbeat`, {
      method: "POST",
      body: JSON.stringify({
        resources: {
          uptimeSeconds: Math.round(process.uptime()),
          ...resources,
        },
      }),
    });
  }

  async lease(): Promise<RemoteTaskRecord | null> {
    const data = await this.request(`/api/workers/${encodeURIComponent(this.config.workerId)}/tasks/lease`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    return (data?.task ?? null) as RemoteTaskRecord | null;
  }

  async reportEvent(taskId: string, type: string, message: string, progress?: number): Promise<any> {
    return this.request(`/api/workers/${encodeURIComponent(this.config.workerId)}/tasks/${encodeURIComponent(taskId)}/events`, {
      method: "POST",
      body: JSON.stringify({ type, message, progress: progress ?? null }),
    });
  }

  async checkCancel(taskId: string): Promise<boolean> {
    const data = await this.request(
      `/api/workers/${encodeURIComponent(this.config.workerId)}/tasks/${encodeURIComponent(taskId)}/cancel-check`,
      { method: "GET" },
    );
    return data?.cancelRequested === true;
  }

  async reportResult(taskId: string, result: {
    status: "completed" | "failed" | "cancelled" | "timed_out";
    result?: unknown;
    evidence?: unknown;
    usage?: Record<string, unknown>;
    error?: string;
  }): Promise<any> {
    return this.request(`/api/workers/${encodeURIComponent(this.config.workerId)}/tasks/${encodeURIComponent(taskId)}/result`, {
      method: "POST",
      body: JSON.stringify(result),
    });
  }

  /**
   * Execute one leased task: report "started" before doing any work, enforce
   * the task timeout, poll for cancellation, then report exactly one result.
   */
  async runTask(task: RemoteTaskRecord): Promise<void> {
    const startedAt = Date.now();
    await this.reportEvent(task.id, "started", `Worker started ${task.kind} task`, 0);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), task.timeoutMs);
    let cancelled = false;
    let finished = false;
    const cancelPoll = (async () => {
      while (!finished && !controller.signal.aborted) {
        await new Promise((r) => setTimeout(r, 200));
        if (finished || controller.signal.aborted) return;
        try {
          if (await this.checkCancel(task.id)) {
            cancelled = true;
            controller.abort();
            return;
          }
        } catch {
          /* transient network errors: keep polling until timeout */
        }
      }
    })();
    try {
      if (this.config.executeDelayMs) {
        await new Promise((resolve, reject) => {
          const t = setTimeout(resolve, this.config.executeDelayMs);
          controller.signal.addEventListener("abort", () => {
            clearTimeout(t);
            reject(new Error("aborted"));
          });
        });
      }
      const { result, usage } = await this.execute(task, controller.signal);
      if (cancelled) throw new Error("cancelled");
      await this.reportResult(task.id, {
        status: "completed",
        result,
        evidence: { untrusted: true, workerId: this.config.workerId, completedAt: new Date().toISOString() },
        usage: { ...usage, durationMs: Date.now() - startedAt },
      });
    } catch (err) {
      const aborted = controller.signal.aborted;
      const message = err instanceof Error ? err.message : String(err);
      // Distinguish our own cancel abort from a timeout abort: check MC state.
      let status: "cancelled" | "timed_out" | "failed" = "failed";
      if (cancelled || message === "cancelled" || message === "aborted") {
        try {
          status = (await this.checkCancel(task.id)) ? "cancelled" : "timed_out";
        } catch {
          status = aborted ? "timed_out" : "failed";
        }
      }
      if (message.startsWith("Timed out") || message.includes("aborted") && !cancelled) status = aborted && !cancelled ? "timed_out" : status;
      try {
        await this.reportResult(task.id, {
          status,
          error: status === "timed_out" ? `Task timed out after ${task.timeoutMs}ms` : message.slice(0, 1000),
          usage: { durationMs: Date.now() - startedAt },
        });
      } catch {
        /* MC unreachable: lease will expire into uncertain, never auto-rerun */
      }
    } finally {
      finished = true;
      clearTimeout(timer);
      void cancelPoll;
    }
  }

  private async execute(task: RemoteTaskRecord, signal: AbortSignal): Promise<{ result: unknown; usage: Record<string, unknown> }> {
    const payload = task.payload ?? {};
    switch (task.kind) {
      case "echo": {
        const text = typeof payload.text === "string" ? payload.text.slice(0, 100_000) : "";
        return { result: { echo: text }, usage: {} };
      }
      case "workspace-list": {
        const dir = resolveInsideRoots(this.config.workspaceRoots ?? [], String(payload.path ?? "."));
        const stat = statSync(dir);
        if (!stat.isDirectory()) throw new Error("workspace-list path is not a directory");
        const entries = readdirSync(dir, { withFileTypes: true })
          .slice(0, MAX_ENTRIES)
          .map((e) => ({ name: e.name, kind: e.isDirectory() ? "directory" : e.isFile() ? "file" : "other" }));
        return { result: { path: String(payload.path ?? "."), entries, truncated: entries.length >= MAX_ENTRIES }, usage: {} };
      }
      case "workspace-read": {
        const file = resolveInsideRoots(this.config.workspaceRoots ?? [], String(payload.path ?? ""));
        const stat = statSync(file);
        if (!stat.isFile()) throw new Error("workspace-read path is not a file");
        if (stat.size > MAX_TEXT_BYTES * 4) throw new Error("File is too large to read as text evidence");
        const buf = readFileSync(file);
        const text = buf.toString("utf8").slice(0, MAX_TEXT_BYTES);
        return {
          result: {
            path: String(payload.path),
            bytes: stat.size,
            truncated: text.length < stat.size,
            sha256: createHash("sha256").update(buf).digest("hex"),
            content: text,
          },
          usage: {},
        };
      }
      case "inference": {
        const inference = this.config.inference;
        if (!inference) throw new Error("Worker has no inference endpoint configured");
        const messages = payload.messages;
        if (!Array.isArray(messages) || messages.length === 0 || messages.length > 50) {
          throw new Error("inference payload.messages must be a non-empty array (max 50)");
        }
        for (const m of messages as any[]) {
          if (!m || typeof m !== "object" || !["system", "user", "assistant"].includes(m.role) || typeof m.content !== "string" || m.content.length > 100_000) {
            throw new Error("inference payload.messages entries must be {role, content} with bounded content");
          }
        }
        const model = typeof payload.model === "string" && payload.model ? payload.model : inference.model;
        if (!model) throw new Error("inference requires a model (payload.model or worker config)");
        const res = await this.fetchImpl(`${trimSlash(inference.baseUrl)}/chat/completions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(inference.apiKey ? { authorization: `Bearer ${inference.apiKey}` } : {}),
          },
          body: JSON.stringify({ model, messages, stream: false }),
          signal,
        });
        if (!res.ok) throw new Error(`Inference endpoint returned HTTP ${res.status}`);
        const data = (await res.json()) as any;
        const reply = data?.choices?.[0]?.message?.content;
        if (typeof reply !== "string") throw new Error("Inference endpoint returned no message content");
        const usage: Record<string, unknown> = { model: typeof data.model === "string" ? data.model : model };
        if (data.usage?.prompt_tokens !== undefined) usage.promptTokens = data.usage.prompt_tokens;
        if (data.usage?.completion_tokens !== undefined) usage.completionTokens = data.usage.completion_tokens;
        if (data.usage?.total_tokens !== undefined) usage.totalTokens = data.usage.total_tokens;
        return { result: { reply, model: usage.model }, usage };
      }
      default:
        throw new Error(`Unsupported task kind: ${String(task.kind)}`);
    }
  }

  /** One heartbeat + lease + execute cycle. Returns true if a task ran. */
  async pollOnce(): Promise<boolean> {
    await this.heartbeat();
    const task = await this.lease();
    if (!task) return false;
    await this.runTask(task);
    return true;
  }

  /**
   * Bounded-backoff loop: consecutive failures back off exponentially up to
   * 30s and reset on success. Stops when the AbortSignal fires.
   */
  async runLoop(signal?: AbortSignal, pollIntervalMs = 1000): Promise<void> {
    let failures = 0;
    while (!signal?.aborted) {
      try {
        const ran = await this.pollOnce();
        failures = 0;
        if (!ran) await sleep(pollIntervalMs, signal);
      } catch (err) {
        failures += 1;
        const backoff = Math.min(30_000, 1000 * 2 ** Math.min(failures - 1, 5));
        if (!signal?.aborted) {
          // eslint-disable-next-line no-console
          console.error(`[worker] loop error (failure ${failures}, backing off ${backoff}ms): ${err instanceof Error ? err.message : String(err)}`);
        }
        await sleep(backoff, signal);
      }
    }
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });
}
