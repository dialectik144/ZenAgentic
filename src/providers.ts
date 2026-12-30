import { createHash } from "node:crypto";
import { ProviderError } from "./types.js";
import { isRetryableFailure } from "./failure.js";
import type {
  ChatImageAttachment,
  ChatMessage,
  ChatResult,
  ConnectionStatus,
  ProviderConfig,
  ProviderKind,
  ProviderStatus,
  TokenUsage,
} from "./types.js";

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface ChatOptions {
  maxTokens?: number;
  /** Transient image attached to the last user message for this request only. */
  image?: ChatImageAttachment | null;
  /** Per-request timeout in milliseconds (default 120000). */
  timeoutMs?: number;
  /** Bounded retry count used by the registry facade `chat()` (default 0). */
  maxRetries?: number;
}

export interface CheckResult {
  status: ConnectionStatus | "authenticated";
  connected: boolean;
  authenticated: boolean;
  modelAvailable: boolean | null;
  message: string;
  availableModels?: string[];
}

export interface Backend {
  kind: ProviderKind;
  chat(
    provider: ProviderConfig,
    messages: ChatMessage[],
    fetchImpl: FetchLike,
    options?: ChatOptions,
  ): Promise<ChatResult>;
  check(provider: ProviderConfig, fetchImpl: FetchLike): Promise<CheckResult>;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const CHECK_TIMEOUT_MS = 5_000;
const MAX_LISTED_MODELS = 20;
const TEST_PROMPT = "Reply with the single word: OK";

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

async function readError(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  if (!text) return `${res.status} ${res.statusText}`;
  try {
    const data = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
    const err = data.error;
    if (typeof err === "string") return `${res.status}: ${err}`;
    if (err && typeof err.message === "string") return `${res.status}: ${err.message}`;
    if (typeof data.message === "string") return `${res.status}: ${data.message}`;
  } catch {
    /* fall through to raw text */
  }
  return `${res.status}: ${text.slice(0, 300)}`;
}

/** Extract a short, human-readable reason from a failed fetch(). */
function describeFetchError(err: unknown): { status: "disconnected"; message: string } {
  if (err instanceof Error) {
    const cause = (err as Error & { cause?: { code?: string; message?: string } }).cause;
    const code = cause?.code ?? "";
    if (err.name === "TimeoutError" || err.name === "AbortError" || code === "UND_ERR_HEADERS_TIMEOUT") {
      return {
        status: "disconnected",
        message: `Timed out after ${CHECK_TIMEOUT_MS / 1000}s. The server did not answer.`,
      };
    }
    const detail = cause?.code ?? cause?.message ?? err.message;
    return {
      status: "disconnected",
      message: `Could not reach the server (${detail}). Is it running and is the address correct?`,
    };
  }
  return { status: "disconnected", message: `Could not reach the server: ${String(err)}` };
}

function unconfiguredMessage(provider: ProviderConfig): string {
  const envName = provider.apiKeyEnv ?? "API key";
  return `Not configured yet. Add ${envName}=... to your .env file to enable ${provider.label}.`;
}

function modelMatches(available: string[], wanted: string): boolean {
  const target = wanted.trim().toLowerCase();
  if (!target) return false;
  return available.some((id) => {
    const lower = id.trim().toLowerCase();
    return lower === target || lower === `openai/${target}` || lower === `models/${target}`;
  });
}

function extractModelIds(data: unknown): string[] {
  if (typeof data !== "object" || data === null) return [];
  const obj = data as Record<string, unknown>;
  const ids: string[] = [];
  const pushId = (value: unknown) => {
    if (typeof value === "string" && value.trim().length > 0) ids.push(value.trim());
  };
  if (Array.isArray(obj.data)) {
    for (const item of obj.data) {
      if (typeof item === "object" && item !== null) {
        const entry = item as Record<string, unknown>;
        pushId(entry.id);
        if (typeof entry.id !== "string") pushId(entry.model);
      }
    }
  }
  if (Array.isArray(obj.models)) {
    for (const item of obj.models) {
      if (typeof item === "string") pushId(item);
      else if (typeof item === "object" && item !== null) {
        const entry = item as Record<string, unknown>;
        pushId(entry.name);
        pushId(entry.model);
        pushId(entry.id);
      }
    }
  }
  return [...new Set(ids)];
}

function httpFailure(
  res: Response,
  baseUrl: string,
  provider: ProviderConfig,
): CheckResult {
  if (res.status === 401 || res.status === 403) {
    return {
      status: "error",
      connected: true,
      authenticated: false,
      modelAvailable: null,
      message: `The server at ${baseUrl} answered, but rejected the API key (HTTP ${res.status}). Check the key in .env.`,
    };
  }
  if (res.status === 404) {
    return {
      status: "error",
      connected: true,
      authenticated: false,
      modelAvailable: null,
      message: `The server at ${baseUrl} answered, but the address does not look like a chat API (HTTP 404). Check the server address in .env.`,
    };
  }
  return {
    status: "error",
    connected: true,
    authenticated: false,
    modelAvailable: null,
    message: `The server at ${baseUrl} answered with an error (HTTP ${res.status} ${res.statusText}). Check the ${provider.label} settings in .env.`,
  };
}

function evaluateModels(
  models: string[],
  provider: ProviderConfig,
  baseUrl: string,
): CheckResult {
  if (models.length === 0) {
    return {
      status: "authenticated",
      connected: true,
      authenticated: true,
      modelAvailable: null,
      message: `Connected and authenticated at ${baseUrl}. The server did not list its models; use "Test Prompt" to verify inference.`,
    };
  }
  const found = modelMatches(models, provider.model);
  const listed = models.slice(0, MAX_LISTED_MODELS);
  if (found) {
    return {
      status: "authenticated",
      connected: true,
      authenticated: true,
      modelAvailable: true,
      message: `Connected and authenticated at ${baseUrl}. Model "${provider.model}" is available.`,
      // Full discovered list (display in messages stays capped via `listed`).
      availableModels: models,
    };
  }
  return {
    status: "error",
    connected: true,
    authenticated: true,
    modelAvailable: false,
    message: `Connected and authenticated at ${baseUrl}, but model "${provider.model}" was not found. Available models: ${listed.join(", ")}${models.length > listed.length ? ", …" : ""}. Check the model name in .env.`,
    availableModels: models,
  };
}

export async function chatWithOpenAICompatible(
  provider: ProviderConfig,
  messages: ChatMessage[],
  fetchImpl: FetchLike = fetch,
  options: ChatOptions = {},
): Promise<ChatResult> {
  const url = `${trimSlash(provider.baseUrl)}/chat/completions`;
  const image = options.image;
  const payloadMessages: unknown[] = image
    ? messages.map((m, i) =>
        i === messages.length - 1 && m.role === "user"
          ? {
              role: m.role,
              content: [
                ...(m.content ? [{ type: "text", text: m.content }] : []),
                {
                  type: "image_url",
                  image_url: {
                    url: `data:${image.mediaType};base64,${image.dataBase64}`,
                  },
                },
              ],
            }
          : m,
      )
    : messages;
  const body: Record<string, unknown> = {
    model: provider.model,
    messages: payloadMessages,
    stream: false,
  };
  if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens;

  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${provider.apiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  });
  if (!res.ok) throw new ProviderError(await readError(res), 502);
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
    model?: string;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    };
  };
  const reply = data.choices?.[0]?.message?.content;
  if (typeof reply !== "string") {
    throw new ProviderError("Provider returned no message content", 502);
  }
  const result: ChatResult = { provider: provider.id, model: data.model ?? provider.model, reply };
  if (data.usage) {
    const usage: TokenUsage = {};
    if (typeof data.usage.prompt_tokens === "number") usage.promptTokens = data.usage.prompt_tokens;
    if (typeof data.usage.completion_tokens === "number") {
      usage.completionTokens = data.usage.completion_tokens;
    }
    if (typeof data.usage.total_tokens === "number") usage.totalTokens = data.usage.total_tokens;
    if (Object.keys(usage).length > 0) result.usage = usage;
  }
  return result;
}

export async function chatWithAnthropic(
  provider: ProviderConfig,
  messages: ChatMessage[],
  fetchImpl: FetchLike = fetch,
  options: ChatOptions = {},
): Promise<ChatResult> {
  const base = trimSlash(provider.baseUrl).replace(/\/v1$/i, "");
  const url = `${base}/v1/messages`;
  const systemParts: string[] = [];
  const conversation: Array<{ role: "user" | "assistant"; content: string | unknown[] }> = [];
  for (const m of messages) {
    if (m.role === "system") systemParts.push(m.content);
    else conversation.push({ role: m.role, content: m.content });
  }
  if (options.image && conversation.length > 0) {
    const last = conversation[conversation.length - 1]!;
    if (last.role === "user") {
      const text = typeof last.content === "string" ? last.content : "";
      last.content = [
        {
          type: "image",
          source: { type: "base64", media_type: options.image.mediaType, data: options.image.dataBase64 },
        },
        ...(text ? [{ type: "text", text }] : []),
      ];
    }
  }
  if (conversation.length === 0) {
    throw new ProviderError("At least one user message is required", 400);
  }
  const body: Record<string, unknown> = {
    model: provider.model,
    max_tokens: options.maxTokens ?? 1024,
    messages: conversation,
  };
  if (systemParts.length > 0) body.system = systemParts.join("\n\n");

  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": provider.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  });
  if (!res.ok) throw new ProviderError(await readError(res), 502);
  const data = (await res.json()) as {
    content?: Array<{ type?: string; text?: string }>;
    model?: string;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  const reply = (data.content ?? [])
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("");
  if (!reply) {
    throw new ProviderError("Provider returned no text content", 502);
  }
  const result: ChatResult = { provider: provider.id, model: data.model ?? provider.model, reply };
  if (data.usage) {
    const usage: TokenUsage = {};
    if (typeof data.usage.input_tokens === "number") usage.promptTokens = data.usage.input_tokens;
    if (typeof data.usage.output_tokens === "number") {
      usage.completionTokens = data.usage.output_tokens;
    }
    if (usage.promptTokens !== undefined || usage.completionTokens !== undefined) {
      usage.totalTokens = (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0);
    }
    if (Object.keys(usage).length > 0) result.usage = usage;
  }
  return result;
}

export async function checkOpenAICompatible(
  provider: ProviderConfig,
  fetchImpl: FetchLike = fetch,
): Promise<CheckResult> {
  const base = trimSlash(provider.baseUrl);
  let res: Response;
  try {
    res = await fetchImpl(`${base}/models`, {
      method: "GET",
      headers: { authorization: `Bearer ${provider.apiKey}` },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
  } catch (err) {
    return {
      status: "disconnected",
      connected: false,
      authenticated: false,
      modelAvailable: null,
      message: describeFetchError(err).message,
    };
  }
  if (!res.ok) return httpFailure(res, base, provider);
  const data = await res.json().catch(() => null);
  return evaluateModels(extractModelIds(data), provider, base);
}

export async function checkAnthropic(
  provider: ProviderConfig,
  fetchImpl: FetchLike = fetch,
): Promise<CheckResult> {
  const base = trimSlash(provider.baseUrl).replace(/\/v1$/i, "");
  let res: Response;
  try {
    res = await fetchImpl(`${base}/v1/models`, {
      method: "GET",
      headers: {
        "x-api-key": provider.apiKey,
        "anthropic-version": "2023-06-01",
      },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
  } catch (err) {
    return {
      status: "disconnected",
      connected: false,
      authenticated: false,
      modelAvailable: null,
      message: describeFetchError(err).message,
    };
  }
  if (!res.ok) return httpFailure(res, base, provider);
  const data = await res.json().catch(() => null);
  return evaluateModels(extractModelIds(data), provider, base);
}

/**
 * Backend registry keyed by provider kind. New model backends can be added with
 * registerBackend() without touching the server or UI.
 */
const backends: Partial<Record<ProviderKind, Backend>> = {};

export function registerBackend(backend: Backend): void {
  backends[backend.kind] = backend;
}

export function getBackend(kind: ProviderKind): Backend {
  const backend = backends[kind];
  if (!backend) throw new ProviderError(`Unsupported provider kind: ${kind}`, 400);
  return backend;
}

registerBackend({
  kind: "openai-compatible",
  chat: chatWithOpenAICompatible,
  check: checkOpenAICompatible,
});

registerBackend({
  kind: "anthropic",
  chat: chatWithAnthropic,
  check: checkAnthropic,
});

export async function chat(
  provider: ProviderConfig,
  messages: ChatMessage[],
  fetchImpl: FetchLike = fetch,
  options: ChatOptions = {},
): Promise<ChatResult> {
  if (!provider.available) {
    throw new ProviderError(
      `Provider "${provider.id}" is not configured. ${unconfiguredMessage(provider)}`,
      400,
    );
  }
  const maxRetries = Math.max(0, Math.min(3, Math.floor(options.maxRetries ?? 0)));
  let attempt = 0;
  for (;;) {
    try {
      const result = await getBackend(provider.kind).chat(provider, messages, fetchImpl, options);
      if (attempt > 0) result.retries = attempt;
      return result;
    } catch (err) {
      const retryable = attempt < maxRetries && isRetryableFailure(err);
      if (!retryable) throw err;
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
    }
  }
}

function unconfiguredStatus(provider: ProviderConfig): ProviderStatus {
  return {
    id: provider.id,
    status: "unconfigured",
    connected: false,
    authenticated: false,
    modelAvailable: null,
    inferenceReady: false,
    message: unconfiguredMessage(provider),
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Short-lived connection-check cache (15s TTL). Preflights (chat model
 * availability, reviewer readiness, routing) otherwise re-list `/models`
 * on every request. The key hashes the full provider identity incl. the
 * API key, so any config change misses. Explicit user test actions pass
 * `{ fresh: true }` and always re-check live. Inference is never cached.
 */
export const PROVIDER_CONNECTION_CACHE_TTL_MS = 15_000;
const connectionCache = new Map<string, { at: number; status: ProviderStatus }>();

export function clearProviderConnectionCache(): void {
  connectionCache.clear();
}

function connectionCacheKey(provider: ProviderConfig): string {
  return createHash("sha256")
    .update(
      JSON.stringify([provider.id, provider.kind, provider.baseUrl, provider.model, provider.apiKey ?? ""]),
      "utf8",
    )
    .digest("hex");
}

/** Connection test: reachability + authentication + configured model availability. No tokens spent. */
export async function testProviderConnection(
  provider: ProviderConfig,
  fetchImpl: FetchLike = fetch,
  opts: { fresh?: boolean } = {},
): Promise<ProviderStatus> {
  if (!provider.available) return unconfiguredStatus(provider);
  const key = connectionCacheKey(provider);
  const hit = connectionCache.get(key);
  if (!opts.fresh && hit && Date.now() - hit.at < PROVIDER_CONNECTION_CACHE_TTL_MS) {
    return { ...hit.status };
  }
  const result = await getBackend(provider.kind).check(provider, fetchImpl);
  const status: ProviderStatus = {
    id: provider.id,
    status: result.status,
    connected: result.connected,
    authenticated: result.authenticated,
    modelAvailable: result.modelAvailable,
    inferenceReady: false,
    message: result.message,
    checkedAt: new Date().toISOString(),
    ...(result.availableModels
      ? { availableModels: result.availableModels }
      : {}),
  };
  if (connectionCache.size > 128) connectionCache.clear();
  connectionCache.set(key, { at: Date.now(), status });
  return status;
}

/** Inference test: sends a minimal prompt and verifies a real model response. */
export async function testProviderInference(
  provider: ProviderConfig,
  fetchImpl: FetchLike = fetch,
): Promise<ProviderStatus> {
  if (!provider.available) return unconfiguredStatus(provider);
  try {
    const result = await getBackend(provider.kind).chat(
      provider,
      [{ role: "user", content: TEST_PROMPT }],
      fetchImpl,
      { maxTokens: 8 },
    );
    return {
      id: provider.id,
      status: "inference-ready",
      connected: true,
      authenticated: true,
      modelAvailable: true,
      inferenceReady: true,
      reply: result.reply,
      ...(result.usage ? { usage: result.usage } : {}),
      message: `Inference ready. Model "${result.model}" replied: ${JSON.stringify(result.reply)}`,
      checkedAt: new Date().toISOString(),
    };
  } catch (err) {
    // On failure, run the lighter connection check to report the most accurate state.
    const fallback = provider.available
      ? await testProviderConnection(provider, fetchImpl, { fresh: true })
      : unconfiguredStatus(provider);
    const reason = err instanceof Error ? err.message : String(err);
    const status =
      fallback.status === "unconfigured" || fallback.status === "disconnected"
        ? fallback.status
        : "error";
    return {
      ...fallback,
      status,
      inferenceReady: false,
      message: `Inference test failed: ${reason}. ${fallback.message}`,
    };
  }
}
