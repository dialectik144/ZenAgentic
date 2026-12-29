import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parsePricing } from "./pricing.js";
import type { PricingTable } from "./pricing.js";
import type { ProviderConfig } from "./types.js";

export interface AppConfig {
  host: string;
  port: number;
  defaultProvider: string;
  /** Directory for persistent data (SQLite database). Defaults to ./data. */
  dataDir: string;
  /** Optional per-model token pricing (USD per 1M tokens) from MODEL_PRICING. */
  pricing: PricingTable;
  /**
   * Optional allowlist of directories the coding agent may operate in
   * (WORKSPACE_ROOTS, comma or semicolon separated). Empty means any
   * existing directory can be selected (server binds to 127.0.0.1 by default).
   */
  workspaceRoots: string[];
  /**
   * Optional personal playbook library folder outside the repository
   * (PLAYBOOK_DIR). Empty = library disabled. Playbook Markdown files are
   * discovered here and never stored in the repository.
   */
  playbookDir: string;
  /** Optional bearer token protecting /api/* (ZENAGENTIC_AUTH_TOKEN). Empty = no token auth. */
  authToken: string;
  /** Must be explicitly true to bind a non-loopback HOST. */
  allowNonLoopback: boolean;
  /** Optional enrolment token allowing a new worker to self-register as pending. */
  workerEnrolmentToken: string;
  /** Remote-task lease duration in ms (ZENAGENTIC_WORKER_LEASE_MS, default 60000). */
  workerLeaseMs: number;
  /**
   * Merged .env + process environment (kept server-side only; used to resolve
   * API keys for custom registry providers by environment variable name).
   */
  env: Env;
  providers: ProviderConfig[];
}

export type Env = Record<string, string | undefined>;

/**
 * Minimal .env parser (no dependency). Supports KEY=VALUE, optional quotes,
 * comments and blank lines. Existing process env values win.
 */
export function parseDotEnv(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().replace(/^export\s+/, "");
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key) out[key] = value;
  }
  return out;
}

export function loadDotEnv(dir = process.cwd(), filename = ".env"): Record<string, string> {
  const path = resolve(dir, filename);
  if (!existsSync(path)) return {};
  return parseDotEnv(readFileSync(path, "utf8"));
}

function value(env: Env, key: string, fallback = ""): string {
  const v = env[key];
  return v === undefined || v === "" ? fallback : v;
}

export function buildProviderConfigs(env: Env): ProviderConfig[] {
  const localBase = value(env, "LOCAL_BASE_URL", "http://127.0.0.1:8080/v1");
  const ollamaBase = value(env, "OLLAMA_BASE_URL", "http://127.0.0.1:11434/v1");
  const deepseekKey = value(env, "DEEPSEEK_API_KEY");
  const openaiKey = value(env, "OPENAI_API_KEY");
  const claudeDirectKey = value(env, "CLAUDE_API_KEY");
  const anthropicAliasKey = value(env, "ANTHROPIC_API_KEY");
  const claudeKey = claudeDirectKey || anthropicAliasKey;
  const claudeKeyEnv = claudeDirectKey
    ? "CLAUDE_API_KEY"
    : anthropicAliasKey
      ? "ANTHROPIC_API_KEY"
      : "CLAUDE_API_KEY";

  return [
    {
      id: "local-qwen",
      label: "Local Qwen",
      description:
        "Runs on your own machine or local network through an OpenAI-compatible server such as llama.cpp, Ollama or LM Studio. No API key needed.",
      kind: "openai-compatible",
      category: "local",
      baseUrl: localBase,
      model: value(env, "LOCAL_MODEL", "qwen2.5-7b-instruct"),
      apiKey: value(env, "LOCAL_API_KEY", "not-needed"),
      requiresApiKey: false,
      available: true,
    },
    {
      id: "ollama",
      label: "Ollama (local)",
      description:
        "Local models served by Ollama through its OpenAI-compatible endpoint. No API key needed.",
      kind: "openai-compatible",
      category: "local",
      baseUrl: ollamaBase,
      model: value(env, "OLLAMA_MODEL", "qwen2.5:7b"),
      apiKey: value(env, "OLLAMA_API_KEY", "not-needed"),
      requiresApiKey: false,
      available: true,
    },
    {
      id: "deepseek",
      label: "DeepSeek",
      description: "Cloud-hosted DeepSeek model via its OpenAI-compatible API. Requires an API key.",
      kind: "openai-compatible",
      category: "cloud",
      baseUrl: value(env, "DEEPSEEK_BASE_URL", "https://api.deepseek.com"),
      model: value(env, "DEEPSEEK_MODEL", "deepseek-chat"),
      apiKey: deepseekKey,
      requiresApiKey: true,
      apiKeyEnv: "DEEPSEEK_API_KEY",
      available: deepseekKey.length > 0,
    },
    {
      id: "openai",
      label: "OpenAI",
      description: "Optional OpenAI cloud models. Requires an API key.",
      kind: "openai-compatible",
      category: "cloud",
      baseUrl: value(env, "OPENAI_BASE_URL", "https://api.openai.com/v1"),
      model: value(env, "OPENAI_MODEL", "gpt-4o-mini"),
      apiKey: openaiKey,
      requiresApiKey: true,
      apiKeyEnv: "OPENAI_API_KEY",
      available: openaiKey.length > 0,
    },
    {
      id: "claude",
      label: "Claude (Anthropic)",
      description: "Optional Anthropic Claude models via the Messages API. Requires an API key.",
      kind: "anthropic",
      category: "cloud",
      baseUrl: value(env, "CLAUDE_BASE_URL", "https://api.anthropic.com"),
      model: value(env, "CLAUDE_MODEL", "claude-3-5-haiku-latest"),
      apiKey: claudeKey,
      requiresApiKey: true,
      apiKeyEnv: claudeKeyEnv,
      available: claudeKey.length > 0,
    },
  ];
}

export function loadConfig(env: Env = process.env): AppConfig {
  const dotEnv = loadDotEnv();
  const merged: Env = { ...dotEnv };
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && (v !== "" || !(k in merged) || merged[k] === "")) {
      merged[k] = v;
    }
  }
  const providers = buildProviderConfigs(merged);
  const portRaw = value(merged, "PORT", "3000");
  const port = Number.parseInt(portRaw, 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT: ${portRaw}`);
  }
  const defaultProvider = value(merged, "DEFAULT_PROVIDER", providers[0]!.id);
  return {
    host: value(merged, "HOST", "127.0.0.1"),
    port,
    defaultProvider,
    dataDir: value(merged, "DATA_DIR", resolve(process.cwd(), "data")),
    pricing: parsePricing(merged.MODEL_PRICING),
    workspaceRoots: value(merged, "WORKSPACE_ROOTS", "")
      .split(/[;,]/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .map((s) => resolve(s)),
    playbookDir: (() => {
      const raw = value(merged, "PLAYBOOK_DIR", "").trim();
      return raw ? resolve(raw) : "";
    })(),
    authToken: value(merged, "ZENAGENTIC_AUTH_TOKEN", ""),
    allowNonLoopback: value(merged, "ALLOW_NON_LOOPBACK", "false").toLowerCase() === "true",
    workerEnrolmentToken: value(merged, "ZENAGENTIC_WORKER_ENROLMENT_TOKEN", ""),
    workerLeaseMs: (() => {
      const n = Number.parseInt(value(merged, "ZENAGENTIC_WORKER_LEASE_MS", "60000"), 10);
      return Number.isInteger(n) && n >= 1000 && n <= 600000 ? n : 60000;
    })(),
    env: merged,
    providers,
  };
}

/** Safe shape exposed to the browser (never includes API keys). */
export function publicProviders(config: AppConfig) {
  return config.providers.map((p) => ({
    id: p.id,
    label: p.label,
    description: p.description,
    kind: p.kind,
    category: p.category,
    model: p.model,
    baseUrl: p.baseUrl,
    available: p.available,
    requiresApiKey: p.requiresApiKey,
    apiKeyEnv: p.apiKeyEnv ?? null,
    hasApiKey: p.requiresApiKey && p.apiKey.length > 0,
  }));
}
