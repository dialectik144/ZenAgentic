import { ProviderError } from "./types.js";
import type {
  ChatMessage,
  ChatResult,
  ConnectionStatus,
  ProviderConfig,
  ProviderKind,
  ProviderStatus,
} from "./types.js";

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface Backend {
  kind: ProviderKind;
  chat(provider: ProviderConfig, messages: ChatMessage[], fetchImpl: FetchLike): Promise<ChatResult>;
  check(
    provider: ProviderConfig,
    fetchImpl: FetchLike,
  ): Promise<{ status: ConnectionStatus; message: string }>;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const CHECK_TIMEOUT_MS = 5_000;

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
function describeFetchError(err: unknown): { status: ConnectionStatus; message: string } {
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
  return { status: "error", message: `Unexpected error: ${String(err)}` };
}

function statusFromHttpError(res: Response, baseUrl: string): { status: ConnectionStatus; message: string } {
  if (res.status === 401 || res.status === 403) {
    return {
      status: "error",
      message: `The server at ${baseUrl} answered, but rejected the API key (HTTP ${res.status}). Check the key in .env.`,
    };
  }
  if (res.status === 404) {
    return {
      status: "error",
      message: `The server at ${baseUrl} answered, but the address does not look like a chat API (HTTP 404). Check the server address in .env.`,
    };
  }
  return {
    status: "error",
    message: `The server at ${baseUrl} answered with an error (HTTP ${res.status} ${res.statusText}).`,
  };
}

function unconfiguredMessage(provider: ProviderConfig): string {
  const envName = provider.apiKeyEnv ?? "API key";
  return `Not configured yet. Add ${envName}=... to your .env file to enable ${provider.label}.`;
}

export async function chatWithOpenAICompatible(
  provider: ProviderConfig,
  messages: ChatMessage[],
  fetchImpl: FetchLike = fetch,
): Promise<ChatResult> {
  const url = `${trimSlash(provider.baseUrl)}/chat/completions`;
  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${provider.apiKey}`,
    },
    body: JSON.stringify({ model: provider.model, messages, stream: false }),
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });
  if (!res.ok) throw new ProviderError(await readError(res), 502);
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
    model?: string;
  };
  const reply = data.choices?.[0]?.message?.content;
  if (typeof reply !== "string") {
    throw new ProviderError("Provider returned no message content", 502);
  }
  return { provider: provider.id, model: data.model ?? provider.model, reply };
}

export async function chatWithAnthropic(
  provider: ProviderConfig,
  messages: ChatMessage[],
  fetchImpl: FetchLike = fetch,
): Promise<ChatResult> {
  const url = `${trimSlash(provider.baseUrl)}/v1/messages`;
  const systemParts: string[] = [];
  const conversation: Array<{ role: "user" | "assistant"; content: string }> = [];
  for (const m of messages) {
    if (m.role === "system") systemParts.push(m.content);
    else conversation.push({ role: m.role, content: m.content });
  }
  if (conversation.length === 0) {
    throw new ProviderError("At least one user message is required", 400);
  }
  const body: Record<string, unknown> = {
    model: provider.model,
    max_tokens: 1024,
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
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });
  if (!res.ok) throw new ProviderError(await readError(res), 502);
  const data = (await res.json()) as {
    content?: Array<{ type?: string; text?: string }>;
    model?: string;
  };
  const reply = (data.content ?? [])
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("");
  if (!reply) {
    throw new ProviderError("Provider returned no text content", 502);
  }
  return { provider: provider.id, model: data.model ?? provider.model, reply };
}

export async function checkOpenAICompatible(
  provider: ProviderConfig,
  fetchImpl: FetchLike = fetch,
): Promise<{ status: ConnectionStatus; message: string }> {
  const base = trimSlash(provider.baseUrl);
  let res: Response;
  try {
    res = await fetchImpl(`${base}/models`, {
      method: "GET",
      headers: { authorization: `Bearer ${provider.apiKey}` },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
  } catch (err) {
    return describeFetchError(err);
  }
  if (res.ok) {
    return {
      status: "connected",
      message: `Connected. The model server at ${base} is reachable.`,
    };
  }
  return statusFromHttpError(res, base);
}

export async function checkAnthropic(
  provider: ProviderConfig,
  fetchImpl: FetchLike = fetch,
): Promise<{ status: ConnectionStatus; message: string }> {
  const base = trimSlash(provider.baseUrl);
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
    return describeFetchError(err);
  }
  if (res.ok) {
    return {
      status: "connected",
      message: `Connected. The Anthropic API at ${base} accepted the request.`,
    };
  }
  return statusFromHttpError(res, base);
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
): Promise<ChatResult> {
  if (!provider.available) {
    throw new ProviderError(
      `Provider "${provider.id}" is not configured. ${unconfiguredMessage(provider)}`,
      400,
    );
  }
  return getBackend(provider.kind).chat(provider, messages, fetchImpl);
}

export async function testProviderConnection(
  provider: ProviderConfig,
  fetchImpl: FetchLike = fetch,
): Promise<ProviderStatus> {
  if (!provider.available) {
    return {
      id: provider.id,
      status: "unconfigured",
      message: unconfiguredMessage(provider),
      checkedAt: new Date().toISOString(),
    };
  }
  const result = await getBackend(provider.kind).check(provider, fetchImpl);
  return {
    id: provider.id,
    status: result.status,
    message: result.message,
    checkedAt: new Date().toISOString(),
  };
}
