export type Role = "system" | "user" | "assistant";

export interface ChatMessage {
  role: Role;
  content: string;
}

/** One transient image attachment for a single chat request (never persisted). */
export interface ChatImageAttachment {
  fileName: string;
  mediaType: string;
  dataBase64: string;
}

export type ProviderKind = "openai-compatible" | "anthropic";

export interface ProviderConfig {
  id: string;
  label: string;
  description: string;
  kind: ProviderKind;
  /** "local" for on-device/LAN model servers, "cloud" for hosted APIs. */
  category: "local" | "cloud";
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

/** Outcome of a connection check (network + credentials + model listing). */
export type ConnectionStatus = "connected" | "disconnected" | "error" | "unconfigured";

/**
 * Overall provider state.
 * - connected:     the server answered over the network
 * - authenticated: the server accepted our credentials / address
 * - inference-ready: a real test prompt returned a model reply
 */
export type ProviderState = ConnectionStatus | "authenticated" | "inference-ready";

export interface TokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface ProviderStatus {
  id: string;
  status: ProviderState;
  connected: boolean;
  authenticated: boolean;
  modelAvailable: boolean | null;
  inferenceReady: boolean;
  message: string;
  checkedAt: string;
  reply?: string;
  usage?: TokenUsage;
  availableModels?: string[];
}

export interface ChatResult {
  provider: string;
  model: string;
  reply: string;
  usage?: TokenUsage;
  /** Number of retries performed before success (omitted when 0). */
  retries?: number;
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
