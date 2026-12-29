export type Role = "system" | "user" | "assistant";

export interface ChatMessage {
  role: Role;
  content: string;
}

export type ProviderKind = "openai-compatible" | "anthropic";

export interface ProviderConfig {
  id: string;
  label: string;
  description: string;
  kind: ProviderKind;
  baseUrl: string;
  model: string;
  apiKey: string;
  /** True when this provider needs an API key (cloud providers). */
  requiresApiKey: boolean;
  /** Environment variable that supplies the API key, if any. */
  apiKeyEnv?: string;
  /** True when the provider has everything it needs to be used. */
  available: boolean;
}

export type ConnectionStatus = "connected" | "disconnected" | "error" | "unconfigured";

export interface ProviderStatus {
  id: string;
  status: ConnectionStatus;
  message: string;
  checkedAt: string;
}

export interface ChatResult {
  provider: string;
  model: string;
  reply: string;
}

export class ProviderError extends Error {
  readonly status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
  }
}

export function isRole(value: unknown): value is Role {
  return value === "system" || value === "user" || value === "assistant";
}

export function isChatMessage(value: unknown): value is ChatMessage {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return isRole(v.role) && typeof v.content === "string";
}
