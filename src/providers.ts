import { ProviderError } from "./types.js";
import type { ChatMessage, ChatResult, ProviderConfig } from "./types.js";

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

const DEFAULT_TIMEOUT_MS = 120_000;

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

export async function chat(
  provider: ProviderConfig,
  messages: ChatMessage[],
  fetchImpl: FetchLike = fetch,
): Promise<ChatResult> {
  if (!provider.available) {
    throw new ProviderError(
      `Provider "${provider.id}" is not configured (missing API key)`,
      400,
    );
  }
  if (provider.kind === "anthropic") {
    return chatWithAnthropic(provider, messages, fetchImpl);
  }
  return chatWithOpenAICompatible(provider, messages, fetchImpl);
}
