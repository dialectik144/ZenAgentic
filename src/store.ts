import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { PricingTable } from "./pricing.js";
import type { ProviderConfig, ProviderKind, Role } from "./types.js";

// ---------------------------------------------------------------------------
// Existing conversation types
// ---------------------------------------------------------------------------

export interface StoredMessage {
  id: number;
  role: Role;
  content: string;
  provider: string | null;
  model: string | null;
  createdAt: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

export interface Conversation extends ConversationSummary {
  messages: StoredMessage[];
}

// ---------------------------------------------------------------------------
// Workspace domain types
// ---------------------------------------------------------------------------

export const TASK_STATUSES = ["PENDING", "ACTIVE", "REVIEW", "COMPLETED", "FAILED"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  PENDING: ["ACTIVE", "FAILED"],
  ACTIVE: ["REVIEW", "PENDING", "FAILED"],
  REVIEW: ["COMPLETED", "ACTIVE", "FAILED"],
  COMPLETED: ["ACTIVE"],
  FAILED: ["ACTIVE", "PENDING"],
};

export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === "string" && (TASK_STATUSES as readonly string[]).includes(value);
}

export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  return from === to || TASK_TRANSITIONS[from].includes(to);
}

export const AGENT_ROLES = ["planner", "builder", "researcher", "reviewer"] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export function isAgentRole(value: unknown): value is AgentRole {
  return typeof value === "string" && (AGENT_ROLES as readonly string[]).includes(value);
}

export const INBOX_TYPES = [
  "task_completed",
  "task_failed",
  "error",
  "approval",
  "system",
] as const;
export type InboxType = (typeof INBOX_TYPES)[number];

export interface Project {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectWithCounts extends Project {
  taskCount: number;
  taskCounts: Record<TaskStatus, number>;
}

export interface Task {
  id: string;
  projectId: string | null;
  projectName: string | null;
  agentId: string | null;
  agentName: string | null;
  title: string;
  description: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
}

export interface TaskEvent {
  id: number;
  taskId: string;
  type: string;
  message: string;
  createdAt: string;
}

export interface TaskDetail extends Task {
  history: TaskEvent[];
}

export interface Agent {
  id: string;
  name: string;
  role: AgentRole;
  description: string;
  providerId: string;
  model: string;
  permissions: string[];
  createdAt: string;
  updatedAt: string;
}

export const MEMORY_VISIBILITIES = ["private", "project", "global"] as const;
export type MemoryVisibility = (typeof MEMORY_VISIBILITIES)[number];

export function isMemoryVisibility(value: unknown): value is MemoryVisibility {
  return typeof value === "string" && (MEMORY_VISIBILITIES as readonly string[]).includes(value);
}

export interface Memory {
  id: string;
  title: string;
  content: string;
  tags: string[];
  source: string;
  projectId: string | null;
  projectName: string | null;
  visibility: MemoryVisibility;
  createdAt: string;
  updatedAt: string;
}

export interface InboxNotification {
  id: string;
  type: InboxType;
  title: string;
  message: string;
  read: boolean;
  createdAt: string;
}

export interface UsageEvent {
  id: number;
  provider: string;
  model: string;
  source: string;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  estimatedCostUsd: number | null;
  createdAt: string;
}

export interface UsageByModel {
  provider: string;
  model: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  pricedRequests: number;
  estimatedCostUsd: number | null;
}

export interface UsageSummary {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  pricedRequests: number;
  estimatedCostUsd: number | null;
  byModel: UsageByModel[];
}

export interface ProviderConfigRecord {
  id: string;
  label: string;
  kind: ProviderKind;
  baseUrl: string;
  model: string;
  requiresApiKey: boolean;
  enabled: boolean;
  category: "local" | "cloud";
  description: string;
  apiKeyEnv: string | null;
  runtimeId: string | null;
  updatedAt: string;
}

export interface ErrorRecord {
  id: number;
  provider: string | null;
  status: number | null;
  message: string;
  createdAt: string;
}

export interface DashboardCounts {
  conversations: number;
  projects: number;
  tasks: number;
  tasksByStatus: Record<TaskStatus, number>;
  agents: number;
  memories: number;
  unreadInbox: number;
  inbox: number;
}

export interface CodingSessionRecord {
  id: string;
  title: string;
  directory: string;
  agent: string;
  providerId: string;
  modelId: string;
  status: string;
  latestPrompt: string;
  createdAt: string;
  updatedAt: string;
  recordedInputTokens: number;
  recordedOutputTokens: number;
  recordedCostUsd: number;
  timeoutMs: number;
  runStartedAt: string | null;
}

export const RUNTIME_KINDS = [
  "local",
  "lan",
  "cloud-api",
  "self-hosted-gpu",
  "opencode",
] as const;
export type RuntimeKind = (typeof RUNTIME_KINDS)[number];

export interface RuntimeRecord {
  id: string;
  name: string;
  kind: RuntimeKind;
  address: string;
  enabled: boolean;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface ModelRecord {
  id: string;
  providerId: string;
  modelId: string;
  label: string;
  enabled: boolean;
  capabilities: Record<string, unknown>;
  settings: Record<string, unknown>;
  tags: string[];
  inputPricePer1M: number | null;
  outputPricePer1M: number | null;
  runtimeId: string | null;
  createdAt: string;
  updatedAt: string;
}

export const TOOL_KINDS = ["builtin", "plugin", "mcp"] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

export interface ToolRecord {
  id: string;
  name: string;
  kind: ToolKind;
  enabled: boolean;
  permissions: Record<string, unknown>;
  config: Record<string, unknown>;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export const VERIFICATION_TRIGGERS = ["on_request", "on_code_change", "always"] as const;
export type VerificationTrigger = (typeof VERIFICATION_TRIGGERS)[number];

export interface VerificationPolicy {
  id: string;
  name: string;
  enabled: boolean;
  trigger: VerificationTrigger;
  modelRegistryId: string | null;
  reviewerAgentId: string | null;
  evidenceRequired: boolean;
  allowRemoteReview: boolean;
  timeoutMs: number;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface RoutingRule {
  id: string;
  taskType: string;
  agentId: string | null;
  modelRegistryId: string | null;
  enabled: boolean;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface OrchestrationSettings {
  id: string;
  maxParallelSessions: number;
  defaultTimeoutMs: number;
  spendingLimitUsd: number | null;
  updatedAt: string;
}

export interface ImportCounts {
  conversations: number;
  messages: number;
  projects: number;
  agents: number;
  tasks: number;
  taskEvents: number;
  memories: number;
  inbox: number;
  providerConfigs: number;
  usageEvents: number;
  errors: number;
  codingSessions: number;
  models: number;
  runtimes: number;
  tools: number;
  verificationPolicies: number;
  routingRules: number;
}

function importText(row: Record<string, unknown>, key: string, table: string): string {
  const value = row[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Invalid export data: ${table} entry is missing "${key}"`);
  }
  return value;
}

function importOptText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function importTextOr(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function importOptNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function importNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function importBoolInt(value: unknown, fallback = true): number {
  const bool = typeof value === "boolean" ? value : fallback;
  return bool ? 1 : 0;
}

function importJson(value: unknown, fallback: unknown): string {
  return JSON.stringify(value ?? fallback);
}

/** Current SQLite schema version stored in meta.schema_version. */
export const SCHEMA_VERSION = 2;

const DEFAULT_TITLE = "New conversation";
const MAX_TITLE_LENGTH = 80;

function normalizeTitle(title: string | undefined | null): string {
  const trimmed = (title ?? "").trim();
  return trimmed.length > 0 ? trimmed.slice(0, MAX_TITLE_LENGTH) : DEFAULT_TITLE;
}

function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === "string");
  } catch {
    return [];
  }
}

function emptyTaskCounts(): Record<TaskStatus, number> {
  return { PENDING: 0, ACTIVE: 0, REVIEW: 0, COMPLETED: 0, FAILED: 0 };
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* ignore malformed JSON */
  }
  return {};
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/**
 * Lightweight persistent workspace storage backed by Node's built-in
 * node:sqlite (no external dependency; works on Termux, Windows, macOS, Linux).
 */
export class ConversationStore {
  private readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    // Schema version guard: never open a database written by a newer,
    // unsupported ZenAgentic schema (which could corrupt data on write).
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    );
    const existingVersionRow = this.db
      .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
      .get() as { value: string } | undefined;
    if (existingVersionRow) {
      const existingVersion = Number.parseInt(existingVersionRow.value, 10);
      if (!Number.isInteger(existingVersion) || existingVersion < 1) {
        throw new Error(
          `Invalid ZenAgentic schema version in database: "${existingVersionRow.value}"`,
        );
      }
      if (existingVersion > SCHEMA_VERSION) {
        throw new Error(
          `Unsupported ZenAgentic database schema version ${existingVersion}; this build supports up to ${SCHEMA_VERSION}. Upgrade ZenAgentic before opening this database.`,
        );
      }
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant')),
        content TEXT NOT NULL,
        provider TEXT,
        model TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_messages_conversation
        ON messages (conversation_id, id);
      CREATE INDEX IF NOT EXISTS idx_conversations_updated
        ON conversations (updated_at DESC);

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('planner', 'builder', 'researcher', 'reviewer')),
        description TEXT NOT NULL DEFAULT '',
        provider_id TEXT NOT NULL DEFAULT 'local-qwen',
        model TEXT NOT NULL DEFAULT '',
        permissions TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        agent_id TEXT,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (status IN ('PENDING', 'ACTIVE', 'REVIEW', 'COMPLETED', 'FAILED')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks (project_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_updated ON tasks (updated_at DESC);

      CREATE TABLE IF NOT EXISTS task_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        type TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_task_events_task ON task_events (task_id, id);

      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        tags TEXT NOT NULL DEFAULT '[]',
        source TEXT NOT NULL DEFAULT '',
        project_id TEXT,
        visibility TEXT NOT NULL DEFAULT 'private',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memories_updated ON memories (updated_at DESC);

      CREATE TABLE IF NOT EXISTS inbox (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL DEFAULT '',
        read INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_inbox_created ON inbox (created_at DESC);

      CREATE TABLE IF NOT EXISTS provider_configs (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        kind TEXT NOT NULL,
        base_url TEXT NOT NULL,
        model TEXT NOT NULL,
        requires_api_key INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'cloud',
        description TEXT NOT NULL DEFAULT '',
        api_key_env TEXT,
        runtime_id TEXT
      );

      CREATE TABLE IF NOT EXISTS runtimes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('local', 'lan', 'cloud-api', 'self-hosted-gpu', 'opencode')),
        address TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS models (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        label TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        capabilities TEXT NOT NULL DEFAULT '{}',
        settings TEXT NOT NULL DEFAULT '{}',
        tags TEXT NOT NULL DEFAULT '[]',
        input_price_per_1m REAL,
        output_price_per_1m REAL,
        runtime_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_models_provider ON models (provider_id);

      CREATE TABLE IF NOT EXISTS tools (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('builtin', 'plugin', 'mcp')),
        enabled INTEGER NOT NULL DEFAULT 1,
        permissions TEXT NOT NULL DEFAULT '{}',
        config TEXT NOT NULL DEFAULT '{}',
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS verification_policies (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 0,
        trigger TEXT NOT NULL DEFAULT 'on_request' CHECK (trigger IN ('on_request', 'on_code_change', 'always')),
        model_registry_id TEXT,
        reviewer_agent_id TEXT,
        evidence_required INTEGER NOT NULL DEFAULT 1,
        allow_remote_review INTEGER NOT NULL DEFAULT 0,
        timeout_ms INTEGER NOT NULL DEFAULT 120000,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS routing_rules (
        id TEXT PRIMARY KEY,
        task_type TEXT NOT NULL,
        agent_id TEXT,
        model_registry_id TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS orchestration_settings (
        id TEXT PRIMARY KEY,
        max_parallel_sessions INTEGER NOT NULL DEFAULT 1,
        default_timeout_ms INTEGER NOT NULL DEFAULT 120000,
        spending_limit_usd REAL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS usage_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'chat',
        prompt_tokens INTEGER,
        completion_tokens INTEGER,
        total_tokens INTEGER,
        estimated_cost_usd REAL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_events (created_at DESC);

      CREATE TABLE IF NOT EXISTS error_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider TEXT,
        status INTEGER,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_errors_created ON error_records (created_at DESC);

      CREATE TABLE IF NOT EXISTS coding_sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        directory TEXT NOT NULL,
        agent TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'idle',
        latest_prompt TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        recorded_input_tokens INTEGER NOT NULL DEFAULT 0,
        recorded_output_tokens INTEGER NOT NULL DEFAULT 0,
        recorded_cost_usd REAL NOT NULL DEFAULT 0,
        timeout_ms INTEGER NOT NULL DEFAULT 120000,
        run_started_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_coding_sessions_updated ON coding_sessions (updated_at DESC);

      CREATE TABLE IF NOT EXISTS coding_permission_notices (
        request_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // Lightweight migrations for databases created by earlier versions.
    this.ensureColumn("provider_configs", "category", "TEXT NOT NULL DEFAULT 'cloud'");
    this.ensureColumn("provider_configs", "description", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("provider_configs", "api_key_env", "TEXT");
    this.ensureColumn("provider_configs", "runtime_id", "TEXT");
    this.ensureColumn("memories", "visibility", "TEXT NOT NULL DEFAULT 'private'");
    this.ensureColumn("coding_sessions", "timeout_ms", "INTEGER NOT NULL DEFAULT 120000");
    this.ensureColumn("coding_sessions", "run_started_at", "TEXT");
    const migrated = this.db
      .prepare("SELECT value FROM meta WHERE key = 'memory_visibility_migrated'")
      .get();
    if (!migrated) {
      this.db.exec(
        "UPDATE memories SET visibility = 'project' WHERE project_id IS NOT NULL AND visibility = 'private';",
      );
      this.db
        .prepare("INSERT INTO meta (key, value) VALUES ('memory_visibility_migrated', '1')")
        .run();
    }
    this.seedRegistries();
    this.seedDefaultAgents();
    this.seedRoutingRules();
    this.db
      .prepare(
        "INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(String(SCHEMA_VERSION));
  }

  get schemaVersion(): number {
    return SCHEMA_VERSION;
  }

  private ensureColumn(table: string, column: string, ddl: string): void {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!columns.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    }
  }

  close(): void {
    this.db.close();
  }

  // -------------------------------------------------------------------------
  // Conversations (existing functionality)
  // -------------------------------------------------------------------------

  createConversation(title?: string | null): Conversation {
    const id = randomUUID();
    const now = new Date().toISOString();
    const finalTitle = normalizeTitle(title);
    this.db
      .prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .run(id, finalTitle, now, now);
    return {
      id,
      title: finalTitle,
      createdAt: now,
      updatedAt: now,
      messageCount: 0,
      messages: [],
    };
  }

  listConversations(): ConversationSummary[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.title, c.created_at, c.updated_at,
                (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
         FROM conversations c
         ORDER BY c.updated_at DESC, c.created_at DESC`,
      )
      .all() as Array<{
      id: string;
      title: string;
      created_at: string;
      updated_at: string;
      message_count: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      messageCount: Number(r.message_count),
    }));
  }

  getConversation(id: string): Conversation | null {
    const row = this.db
      .prepare("SELECT id, title, created_at, updated_at FROM conversations WHERE id = ?")
      .get(id) as
      | { id: string; title: string; created_at: string; updated_at: string }
      | undefined;
    if (!row) return null;
    const messages = this.db
      .prepare(
        `SELECT id, role, content, provider, model, created_at
         FROM messages WHERE conversation_id = ? ORDER BY id ASC`,
      )
      .all(id) as Array<{
      id: number;
      role: Role;
      content: string;
      provider: string | null;
      model: string | null;
      created_at: string;
    }>;
    return {
      id: row.id,
      title: row.title,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messageCount: messages.length,
      messages: messages.map((m) => ({
        id: Number(m.id),
        role: m.role,
        content: m.content,
        provider: m.provider,
        model: m.model,
        createdAt: m.created_at,
      })),
    };
  }

  deleteConversation(id: string): boolean {
    const result = this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  /**
   * Atomically append one user message and one assistant reply. Only called
   * after the model has answered, so failed turns are never persisted.
   */
  appendTurn(
    conversationId: string,
    userContent: string,
    assistantContent: string,
    provider: string,
    model: string,
  ): { userMessageId: number; assistantMessageId: number } {
    const now = new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const existing = this.db
        .prepare("SELECT title FROM conversations WHERE id = ?")
        .get(conversationId) as { title: string } | undefined;
      if (!existing) {
        throw new Error(`Unknown conversation: ${conversationId}`);
      }
      const countRow = this.db
        .prepare("SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?")
        .get(conversationId) as { n: number };
      const insert = this.db.prepare(
        `INSERT INTO messages (conversation_id, role, content, provider, model, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      const userResult = insert.run(conversationId, "user", userContent, null, null, now);
      const assistantResult = insert.run(
        conversationId,
        "assistant",
        assistantContent,
        provider,
        model,
        now,
      );
      if (Number(countRow.n) === 0 && existing.title === DEFAULT_TITLE) {
        this.db
          .prepare("UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?")
          .run(normalizeTitle(userContent), now, conversationId);
      } else {
        this.db
          .prepare("UPDATE conversations SET updated_at = ? WHERE id = ?")
          .run(now, conversationId);
      }
      this.db.exec("COMMIT;");
      return {
        userMessageId: Number(userResult.lastInsertRowid),
        assistantMessageId: Number(assistantResult.lastInsertRowid),
      };
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  // -------------------------------------------------------------------------
  // Projects
  // -------------------------------------------------------------------------

  listProjects(): ProjectWithCounts[] {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.name, p.description, p.created_at, p.updated_at,
                (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS task_count
         FROM projects p
         ORDER BY p.updated_at DESC, p.created_at DESC`,
      )
      .all() as Array<{
      id: string;
      name: string;
      description: string;
      created_at: string;
      updated_at: string;
      task_count: number;
    }>;
    const taskRows = this.db
      .prepare("SELECT project_id, status, COUNT(*) AS n FROM tasks WHERE project_id IS NOT NULL GROUP BY project_id, status")
      .all() as Array<{ project_id: string; status: TaskStatus; n: number }>;
    const countsByProject = new Map<string, Record<TaskStatus, number>>();
    for (const row of taskRows) {
      const counts = countsByProject.get(row.project_id) ?? emptyTaskCounts();
      counts[row.status] = Number(row.n);
      countsByProject.set(row.project_id, counts);
    }
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      taskCount: Number(r.task_count),
      taskCounts: countsByProject.get(r.id) ?? emptyTaskCounts(),
    }));
  }

  getProject(id: string): ProjectWithCounts | null {
    return this.listProjects().find((p) => p.id === id) ?? null;
  }

  createProject(name: string, description = ""): Project {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO projects (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, name, description, now, now);
    return { id, name, description, createdAt: now, updatedAt: now };
  }

  updateProject(
    id: string,
    changes: { name?: string; description?: string },
  ): Project | null {
    const existing = this.db
      .prepare("SELECT id, name, description, created_at, updated_at FROM projects WHERE id = ?")
      .get(id) as
      | { id: string; name: string; description: string; created_at: string; updated_at: string }
      | undefined;
    if (!existing) return null;
    const name = changes.name ?? existing.name;
    const description = changes.description ?? existing.description;
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE projects SET name = ?, description = ?, updated_at = ? WHERE id = ?")
      .run(name, description, now, id);
    return {
      id,
      name,
      description,
      createdAt: existing.created_at,
      updatedAt: now,
    };
  }

  deleteProject(id: string): boolean {
    const result = this.db.prepare("DELETE FROM projects WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Tasks
  // -------------------------------------------------------------------------

  private mapTask(row: {
    id: string;
    project_id: string | null;
    project_name: string | null;
    agent_id: string | null;
    agent_name: string | null;
    title: string;
    description: string;
    status: TaskStatus;
    created_at: string;
    updated_at: string;
  }): Task {
    return {
      id: row.id,
      projectId: row.project_id,
      projectName: row.project_name,
      agentId: row.agent_id,
      agentName: row.agent_name,
      title: row.title,
      description: row.description,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private static TASK_SELECT = `
    SELECT t.id, t.project_id, p.name AS project_name, t.agent_id, a.name AS agent_name,
           t.title, t.description, t.status, t.created_at, t.updated_at
    FROM tasks t
    LEFT JOIN projects p ON p.id = t.project_id
    LEFT JOIN agents a ON a.id = t.agent_id
  `;

  listTasks(filters: { projectId?: string; status?: TaskStatus } = {}): Task[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filters.projectId !== undefined) {
      clauses.push("t.project_id = ?");
      params.push(filters.projectId);
    }
    if (filters.status !== undefined) {
      clauses.push("t.status = ?");
      params.push(filters.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`${ConversationStore.TASK_SELECT} ${where} ORDER BY t.updated_at DESC, t.created_at DESC`)
      .all(...params) as Array<Parameters<ConversationStore["mapTask"]>[0]>;
    return rows.map((row) => this.mapTask(row));
  }

  getTask(id: string): TaskDetail | null {
    const row = this.db
      .prepare(`${ConversationStore.TASK_SELECT} WHERE t.id = ?`)
      .get(id) as Parameters<ConversationStore["mapTask"]>[0] | undefined;
    if (!row) return null;
    const events = this.db
      .prepare(
        "SELECT id, task_id, type, message, created_at FROM task_events WHERE task_id = ? ORDER BY id ASC",
      )
      .all(id) as Array<{
      id: number;
      task_id: string;
      type: string;
      message: string;
      created_at: string;
    }>;
    return {
      ...this.mapTask(row),
      history: events.map((e) => ({
        id: Number(e.id),
        taskId: e.task_id,
        type: e.type,
        message: e.message,
        createdAt: e.created_at,
      })),
    };
  }

  createTask(input: {
    title: string;
    description?: string;
    projectId?: string | null;
    agentId?: string | null;
    status?: TaskStatus;
  }): TaskDetail {
    const id = randomUUID();
    const now = new Date().toISOString();
    const status = input.status ?? "PENDING";
    const projectId = input.projectId ?? null;
    const agentId = input.agentId ?? null;
    if (projectId && !this.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(projectId)) {
      throw new Error(`Unknown project: ${projectId}`);
    }
    if (agentId && !this.db.prepare("SELECT 1 FROM agents WHERE id = ?").get(agentId)) {
      throw new Error(`Unknown agent: ${agentId}`);
    }
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      this.db
        .prepare(
          `INSERT INTO tasks (id, project_id, agent_id, title, description, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, projectId, agentId, input.title, input.description ?? "", status, now, now);
      this.db
        .prepare("INSERT INTO task_events (task_id, type, message, created_at) VALUES (?, ?, ?, ?)")
        .run(id, "created", `Task created with status ${status}`, now);
      this.db.exec("COMMIT;");
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
    return this.getTask(id)!;
  }

  updateTask(
    id: string,
    changes: {
      title?: string;
      description?: string;
      projectId?: string | null;
      agentId?: string | null;
      status?: TaskStatus;
    },
  ): TaskDetail | null {
    const existing = this.getTask(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    if (changes.projectId) {
      if (!this.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(changes.projectId)) {
        throw new Error(`Unknown project: ${changes.projectId}`);
      }
    }
    if (changes.agentId) {
      if (!this.db.prepare("SELECT 1 FROM agents WHERE id = ?").get(changes.agentId)) {
        throw new Error(`Unknown agent: ${changes.agentId}`);
      }
    }
    const title = changes.title ?? existing.title;
    const description = changes.description ?? existing.description;
    const projectId = changes.projectId !== undefined ? changes.projectId : existing.projectId;
    const agentId = changes.agentId !== undefined ? changes.agentId : existing.agentId;
    const status = changes.status ?? existing.status;
    if (!canTransitionTask(existing.status, status)) {
      throw new Error(`Invalid task transition: ${existing.status} -> ${status}`);
    }
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      this.db
        .prepare(
          `UPDATE tasks SET project_id = ?, agent_id = ?, title = ?, description = ?, status = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(projectId, agentId, title, description, status, now, id);
      if (status !== existing.status) {
        const eventType = status === "REVIEW" ? "status_review" : status === "COMPLETED" ? "status_completed" : status === "FAILED" ? "status_failed" : "status_changed";
        this.db
          .prepare("INSERT INTO task_events (task_id, type, message, created_at) VALUES (?, ?, ?, ?)")
          .run(id, eventType, `Status changed: ${existing.status} -> ${status}`, now);
      } else if (title !== existing.title || description !== existing.description || projectId !== existing.projectId || agentId !== existing.agentId) {
        this.db
          .prepare("INSERT INTO task_events (task_id, type, message, created_at) VALUES (?, ?, ?, ?)")
          .run(id, "updated", "Task details updated", now);
      }
      if (projectId) {
        this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(now, projectId);
      }
      this.db.exec("COMMIT;");
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
    return this.getTask(id);
  }

  deleteTask(id: string): boolean {
    const result = this.db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  addTaskEvent(taskId: string, type: string, message: string): void {
    if (!this.db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(taskId)) {
      throw new Error(`Unknown task: ${taskId}`);
    }
    this.db
      .prepare("INSERT INTO task_events (task_id, type, message, created_at) VALUES (?, ?, ?, ?)")
      .run(taskId, type, message, new Date().toISOString());
  }

  // -------------------------------------------------------------------------
  // Agents
  // -------------------------------------------------------------------------

  private seedRegistries(): void {
    const now = new Date().toISOString();
    const runtimeStmt = this.db.prepare(
      `INSERT OR IGNORE INTO runtimes (id, name, kind, address, enabled, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
    );
    const defaultRuntimes: Array<[string, string, RuntimeKind, string, string]> = [
      [
        "runtime-local",
        "Local model server",
        "local",
        "http://127.0.0.1:8080/v1",
        "OpenAI-compatible server on this device (llama.cpp, Ollama, LM Studio, vLLM).",
      ],
      [
        "runtime-opencode",
        "OpenCode engine",
        "opencode",
        "",
        "Discovered at runtime from the OpenCode service registration (loopback only).",
      ],
      [
        "runtime-cloud",
        "Cloud inference APIs",
        "cloud-api",
        "",
        "Hosted provider APIs (DeepSeek, OpenAI, Anthropic Claude) configured in .env.",
      ],
    ];
    for (const [id, name, kind, address, notes] of defaultRuntimes) {
      runtimeStmt.run(id, name, kind, address, notes, now, now);
    }

    const toolStmt = this.db.prepare(
      `INSERT OR IGNORE INTO tools (id, name, kind, enabled, permissions, config, description, created_at, updated_at)
       VALUES (?, ?, 'builtin', ?, ?, '{}', ?, ?, ?)`,
    );
    const defaultTools: Array<[string, boolean, "allow" | "ask" | "deny", string]> = [
      ["read", true, "allow", "Read project files inside the selected workspace."],
      ["glob", true, "allow", "Find files by glob pattern."],
      ["grep", true, "allow", "Search text in project files."],
      ["edit", true, "ask", "Edit or write files in the selected workspace (approval required)."],
      ["shell", true, "ask", "Run shell commands and tests (approval required)."],
      ["webfetch", true, "ask", "Fetch a URL (approval required)."],
      ["websearch", true, "ask", "Search the web (approval required)."],
      ["subagent", false, "deny", "Delegate to a subagent (disabled by default)."],
      ["browser", false, "deny", "Browser automation (disabled by default)."],
      ["skill", false, "deny", "Load a skill (disabled by default)."],
      ["question", false, "deny", "Ask the user a blocking question (disabled by default)."],
      ["execute", false, "deny", "Code Mode execution (disabled by default)."],
      [
        "generate_image",
        false,
        "deny",
        "Image generation through a provider (disabled by default; may cost money).",
      ],
    ];
    for (const [name, enabled, effect, description] of defaultTools) {
      const permissions = JSON.stringify({
        effect,
        approval: effect === "allow" ? "never" : effect === "ask" ? "required" : "blocked",
      });
      toolStmt.run(name, name, enabled ? 1 : 0, permissions, description, now, now);
    }

    this.db
      .prepare(
        `INSERT OR IGNORE INTO orchestration_settings
           (id, max_parallel_sessions, default_timeout_ms, spending_limit_usd, updated_at)
         VALUES ('default', 1, 120000, NULL, ?)`,
      )
      .run(now);

    this.db
      .prepare(
        `INSERT OR IGNORE INTO verification_policies
           (id, name, enabled, trigger, model_registry_id, reviewer_agent_id, evidence_required, allow_remote_review, timeout_ms, notes, created_at, updated_at)
         VALUES ('verify-default', 'Independent verification (optional)', 0, 'on_request', NULL, NULL, 1, 0, 120000, ?, ?, ?)`,
      )
      .run(
        "When enabled, a separate model can check factual, logical or coding errors using evidence and test results. Off by default and does not require a frontier model.",
        now,
        now,
      );
  }

  private seedDefaultAgents(): void {
    const seeded = this.db.prepare("SELECT value FROM meta WHERE key = 'agents_seeded'").get();
    if (seeded) return;
    const existing = this.db.prepare("SELECT COUNT(*) AS n FROM agents").get() as { n: number };
    if (Number(existing.n) === 0) {
      const defaults: Array<{
        id: string;
        name: string;
        role: AgentRole;
        description: string;
        permissions: string[];
      }> = [
        {
          id: "agent-planner",
          name: "Planner",
          role: "planner",
          description: "Breaks objectives into concrete, ordered tasks.",
          permissions: ["read", "plan"],
        },
        {
          id: "agent-builder",
          name: "Builder",
          role: "builder",
          description: "Implements approved changes in the workspace.",
          permissions: ["read", "edit"],
        },
        {
          id: "agent-researcher",
          name: "Researcher",
          role: "researcher",
          description: "Investigates files, code and documentation.",
          permissions: ["read", "search"],
        },
        {
          id: "agent-reviewer",
          name: "Reviewer",
          role: "reviewer",
          description: "Checks completed work and identifies problems.",
          permissions: ["read", "review"],
        },
      ];
      for (const def of defaults) {
        this.createAgent({
          id: def.id,
          name: def.name,
          role: def.role,
          description: def.description,
          permissions: def.permissions,
        });
      }
    }
    this.db.prepare("INSERT INTO meta (key, value) VALUES ('agents_seeded', '1')").run();
  }

  private seedRoutingRules(): void {
    const routingCount = this.db.prepare("SELECT COUNT(*) AS n FROM routing_rules").get() as {
      n: number;
    };
    if (Number(routingCount.n) > 0) return;
    const roleToTask: Array<[AgentRole, string]> = [
      ["planner", "planning"],
      ["builder", "coding"],
      ["researcher", "research"],
      ["reviewer", "review"],
    ];
    const now = new Date().toISOString();
    for (const [role, taskType] of roleToTask) {
      const agent = this.listAgents().find((a) => a.role === role);
      this.db
        .prepare(
          `INSERT OR IGNORE INTO routing_rules (id, task_type, agent_id, model_registry_id, enabled, notes, created_at, updated_at)
           VALUES (?, ?, ?, NULL, 1, ?, ?, ?)`,
        )
        .run(
          `route-${taskType}`,
          taskType,
          agent?.id ?? null,
          `Default ${taskType} route (uses the agent's configured provider and model).`,
          now,
          now,
        );
    }
  }

  private mapAgent(row: {
    id: string;
    name: string;
    role: AgentRole;
    description: string;
    provider_id: string;
    model: string;
    permissions: string;
    created_at: string;
    updated_at: string;
  }): Agent {
    return {
      id: row.id,
      name: row.name,
      role: row.role,
      description: row.description,
      providerId: row.provider_id,
      model: row.model,
      permissions: parseStringArray(row.permissions),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listAgents(): Agent[] {
    const rows = this.db
      .prepare(
        "SELECT id, name, role, description, provider_id, model, permissions, created_at, updated_at FROM agents ORDER BY created_at ASC",
      )
      .all() as Array<Parameters<ConversationStore["mapAgent"]>[0]>;
    return rows.map((row) => this.mapAgent(row));
  }

  getAgent(id: string): Agent | null {
    const row = this.db
      .prepare(
        "SELECT id, name, role, description, provider_id, model, permissions, created_at, updated_at FROM agents WHERE id = ?",
      )
      .get(id) as Parameters<ConversationStore["mapAgent"]>[0] | undefined;
    return row ? this.mapAgent(row) : null;
  }

  createAgent(input: {
    id?: string;
    name: string;
    role: AgentRole;
    description?: string;
    providerId?: string;
    model?: string;
    permissions?: string[];
  }): Agent {
    const id = input.id ?? randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO agents (id, name, role, description, provider_id, model, permissions, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.role,
        input.description ?? "",
        input.providerId ?? "local-qwen",
        input.model ?? "",
        JSON.stringify(input.permissions ?? []),
        now,
        now,
      );
    return this.getAgent(id)!;
  }

  updateAgent(
    id: string,
    changes: {
      name?: string;
      role?: AgentRole;
      description?: string;
      providerId?: string;
      model?: string;
      permissions?: string[];
    },
  ): Agent | null {
    const existing = this.getAgent(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE agents SET name = ?, role = ?, description = ?, provider_id = ?, model = ?, permissions = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.name ?? existing.name,
        changes.role ?? existing.role,
        changes.description ?? existing.description,
        changes.providerId ?? existing.providerId,
        changes.model ?? existing.model,
        JSON.stringify(changes.permissions ?? existing.permissions),
        now,
        id,
      );
    return this.getAgent(id);
  }

  deleteAgent(id: string): boolean {
    const result = this.db.prepare("DELETE FROM agents WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Memory
  // -------------------------------------------------------------------------

  private mapMemory(row: {
    id: string;
    title: string;
    content: string;
    tags: string;
    source: string;
    project_id: string | null;
    project_name: string | null;
    visibility: MemoryVisibility;
    created_at: string;
    updated_at: string;
  }): Memory {
    return {
      id: row.id,
      title: row.title,
      content: row.content,
      tags: parseStringArray(row.tags),
      source: row.source,
      projectId: row.project_id,
      projectName: row.project_name,
      visibility: row.visibility,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private static MEMORY_SELECT = `
    SELECT m.id, m.title, m.content, m.tags, m.source, m.project_id, p.name AS project_name,
           m.visibility, m.created_at, m.updated_at
    FROM memories m
    LEFT JOIN projects p ON p.id = m.project_id
  `;

  listMemories(filters: { q?: string; tag?: string; projectId?: string } = {}): Memory[] {
    const rows = this.db
      .prepare(`${ConversationStore.MEMORY_SELECT} ORDER BY m.updated_at DESC, m.created_at DESC`)
      .all() as Array<Parameters<ConversationStore["mapMemory"]>[0]>;
    let memories = rows.map((row) => this.mapMemory(row));
    if (filters.projectId !== undefined) {
      memories = memories.filter((m) => m.projectId === filters.projectId);
    }
    if (filters.tag) {
      const tag = filters.tag.toLowerCase();
      memories = memories.filter((m) => m.tags.some((t) => t.toLowerCase() === tag));
    }
    if (filters.q) {
      const q = filters.q.toLowerCase();
      memories = memories.filter((m) =>
        [m.title, m.content, m.source, m.projectName ?? "", ...m.tags]
          .join("\n")
          .toLowerCase()
          .includes(q),
      );
    }
    return memories;
  }

  getMemory(id: string): Memory | null {
    const row = this.db
      .prepare(`${ConversationStore.MEMORY_SELECT} WHERE m.id = ?`)
      .get(id) as Parameters<ConversationStore["mapMemory"]>[0] | undefined;
    return row ? this.mapMemory(row) : null;
  }

  createMemory(input: {
    title: string;
    content: string;
    tags?: string[];
    source?: string;
    projectId?: string | null;
    visibility?: MemoryVisibility;
  }): Memory {
    if (input.projectId) {
      if (!this.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(input.projectId)) {
        throw new Error(`Unknown project: ${input.projectId}`);
      }
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    const visibility: MemoryVisibility =
      input.visibility ?? (input.projectId ? "project" : "private");
    this.db
      .prepare(
        `INSERT INTO memories (id, title, content, tags, source, project_id, visibility, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.title,
        input.content,
        JSON.stringify(input.tags ?? []),
        input.source ?? "",
        input.projectId ?? null,
        visibility,
        now,
        now,
      );
    return this.getMemory(id)!;
  }

  updateMemory(
    id: string,
    changes: {
      title?: string;
      content?: string;
      tags?: string[];
      source?: string;
      projectId?: string | null;
      visibility?: MemoryVisibility;
    },
  ): Memory | null {
    const existing = this.getMemory(id);
    if (!existing) return null;
    if (changes.projectId) {
      if (!this.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(changes.projectId)) {
        throw new Error(`Unknown project: ${changes.projectId}`);
      }
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE memories SET title = ?, content = ?, tags = ?, source = ?, project_id = ?, visibility = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.title ?? existing.title,
        changes.content ?? existing.content,
        JSON.stringify(changes.tags ?? existing.tags),
        changes.source ?? existing.source,
        changes.projectId !== undefined ? changes.projectId : existing.projectId,
        changes.visibility ?? existing.visibility,
        now,
        id,
      );
    return this.getMemory(id);
  }

  deleteMemory(id: string): boolean {
    const result = this.db.prepare("DELETE FROM memories WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  /**
   * Select memories that may be shared with a model for a task.
   * - global: always included
   * - project: only when the memory belongs to the requested project
   * - private: only for local targets, and only when it matches the project (or has none)
   * Remote providers/reviewers never receive private memories.
   */
  selectMemoryContext(input: {
    projectId?: string | null;
    target: "local" | "remote";
  }): Memory[] {
    const projectId = input.projectId ?? null;
    return this.listMemories().filter((m) => {
      if (m.visibility === "global") return true;
      if (m.visibility === "project") {
        return projectId !== null && m.projectId === projectId;
      }
      // private
      if (input.target === "remote") return false;
      return m.projectId === null || m.projectId === projectId;
    });
  }

  // -------------------------------------------------------------------------
  // Inbox
  // -------------------------------------------------------------------------

  private mapInbox(row: {
    id: string;
    type: InboxType;
    title: string;
    message: string;
    read: number;
    created_at: string;
  }): InboxNotification {
    return {
      id: row.id,
      type: row.type,
      title: row.title,
      message: row.message,
      read: Number(row.read) === 1,
      createdAt: row.created_at,
    };
  }

  listInbox(): InboxNotification[] {
    const rows = this.db
      .prepare("SELECT id, type, title, message, read, created_at FROM inbox ORDER BY created_at DESC, id DESC")
      .all() as Array<Parameters<ConversationStore["mapInbox"]>[0]>;
    return rows.map((row) => this.mapInbox(row));
  }

  unreadInboxCount(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE read = 0").get() as { n: number };
    return Number(row.n);
  }

  createInbox(type: InboxType, title: string, message = ""): InboxNotification {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO inbox (id, type, title, message, read, created_at) VALUES (?, ?, ?, ?, 0, ?)")
      .run(id, type, title, message, now);
    return { id, type, title, message, read: false, createdAt: now };
  }

  markInboxRead(id: string): InboxNotification | null {
    const res = this.db.prepare("UPDATE inbox SET read = 1 WHERE id = ?").run(id);
    if (Number(res.changes) === 0) return null;
    return this.listInbox().find((n) => n.id === id) ?? null;
  }

  markAllInboxRead(): number {
    const res = this.db.prepare("UPDATE inbox SET read = 1 WHERE read = 0").run();
    return Number(res.changes);
  }

  deleteInbox(id: string): boolean {
    const res = this.db.prepare("DELETE FROM inbox WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Provider configs (non-secret mirror)
  // -------------------------------------------------------------------------

  syncProviderConfigs(providers: ProviderConfig[]): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT INTO provider_configs (id, label, kind, base_url, model, requires_api_key, enabled, updated_at, category, description, api_key_env, runtime_id)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         label = excluded.label,
         kind = excluded.kind,
         base_url = excluded.base_url,
         model = excluded.model,
         requires_api_key = excluded.requires_api_key,
         category = excluded.category,
         description = excluded.description,
         api_key_env = excluded.api_key_env,
         updated_at = excluded.updated_at`,
    );
    for (const p of providers) {
      stmt.run(
        p.id,
        p.label,
        p.kind,
        p.baseUrl,
        p.model,
        p.requiresApiKey ? 1 : 0,
        now,
        p.category,
        p.description,
        p.apiKeyEnv ?? null,
        p.category === "local" ? "runtime-local" : "runtime-cloud",
      );
    }
  }

  listProviderConfigs(): ProviderConfigRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, label, kind, base_url, model, requires_api_key, enabled, category, description, api_key_env, runtime_id, updated_at
         FROM provider_configs ORDER BY id`,
      )
      .all() as Array<{
      id: string;
      label: string;
      kind: ProviderKind;
      base_url: string;
      model: string;
      requires_api_key: number;
      enabled: number;
      category: "local" | "cloud";
      description: string;
      api_key_env: string | null;
      runtime_id: string | null;
      updated_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      kind: r.kind,
      baseUrl: r.base_url,
      model: r.model,
      requiresApiKey: Number(r.requires_api_key) === 1,
      enabled: Number(r.enabled) === 1,
      category: r.category,
      description: r.description,
      apiKeyEnv: r.api_key_env,
      runtimeId: r.runtime_id,
      updatedAt: r.updated_at,
    }));
  }

  getProviderConfig(id: string): ProviderConfigRecord | null {
    return this.listProviderConfigs().find((p) => p.id === id) ?? null;
  }

  updateProviderConfig(id: string, changes: { enabled?: boolean }): ProviderConfigRecord | null {
    const existing = this.getProviderConfig(id);
    if (!existing) return null;
    if (changes.enabled !== undefined) {
      this.db
        .prepare("UPDATE provider_configs SET enabled = ?, updated_at = ? WHERE id = ?")
        .run(changes.enabled ? 1 : 0, new Date().toISOString(), id);
    }
    return this.getProviderConfig(id);
  }

  // -------------------------------------------------------------------------
  // Usage + errors
  // -------------------------------------------------------------------------

  recordUsage(input: {
    provider: string;
    model: string;
    source: string;
    promptTokens?: number | null;
    completionTokens?: number | null;
    totalTokens?: number | null;
    estimatedCostUsd?: number | null;
  }): UsageEvent {
    const now = new Date().toISOString();
    const prompt = input.promptTokens ?? null;
    const completion = input.completionTokens ?? null;
    const total =
      input.totalTokens ??
      (prompt !== null || completion !== null ? (prompt ?? 0) + (completion ?? 0) : null);
    const res = this.db
      .prepare(
        `INSERT INTO usage_events (provider, model, source, prompt_tokens, completion_tokens, total_tokens, estimated_cost_usd, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.provider,
        input.model,
        input.source,
        prompt,
        completion,
        total,
        input.estimatedCostUsd ?? null,
        now,
      );
    return {
      id: Number(res.lastInsertRowid),
      provider: input.provider,
      model: input.model,
      source: input.source,
      promptTokens: prompt,
      completionTokens: completion,
      totalTokens: total,
      estimatedCostUsd: input.estimatedCostUsd ?? null,
      createdAt: now,
    };
  }

  listUsageEvents(limit = 100): UsageEvent[] {
    const rows = this.db
      .prepare(
        `SELECT id, provider, model, source, prompt_tokens, completion_tokens, total_tokens, estimated_cost_usd, created_at
         FROM usage_events ORDER BY id DESC LIMIT ?`,
      )
      .all(limit) as Array<{
      id: number;
      provider: string;
      model: string;
      source: string;
      prompt_tokens: number | null;
      completion_tokens: number | null;
      total_tokens: number | null;
      estimated_cost_usd: number | null;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: Number(r.id),
      provider: r.provider,
      model: r.model,
      source: r.source,
      promptTokens: r.prompt_tokens === null ? null : Number(r.prompt_tokens),
      completionTokens: r.completion_tokens === null ? null : Number(r.completion_tokens),
      totalTokens: r.total_tokens === null ? null : Number(r.total_tokens),
      estimatedCostUsd: r.estimated_cost_usd === null ? null : Number(r.estimated_cost_usd),
      createdAt: r.created_at,
    }));
  }

  usageSummary(): UsageSummary {
    const events = this.listUsageEvents(1_000_000);
    const summary: UsageSummary = {
      requests: events.length,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      pricedRequests: 0,
      estimatedCostUsd: null,
      byModel: [],
    };
    const byModel = new Map<string, UsageByModel>();
    let costSum = 0;
    for (const e of events) {
      summary.promptTokens += e.promptTokens ?? 0;
      summary.completionTokens += e.completionTokens ?? 0;
      summary.totalTokens += e.totalTokens ?? 0;
      if (e.estimatedCostUsd !== null) {
        summary.pricedRequests += 1;
        costSum += e.estimatedCostUsd;
      }
      const key = `${e.provider}\u0000${e.model}`;
      const entry =
        byModel.get(key) ??
        ({
          provider: e.provider,
          model: e.model,
          requests: 0,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          pricedRequests: 0,
          estimatedCostUsd: null,
        } satisfies UsageByModel);
      entry.requests += 1;
      entry.promptTokens += e.promptTokens ?? 0;
      entry.completionTokens += e.completionTokens ?? 0;
      entry.totalTokens += e.totalTokens ?? 0;
      if (e.estimatedCostUsd !== null) {
        entry.pricedRequests += 1;
        entry.estimatedCostUsd = (entry.estimatedCostUsd ?? 0) + e.estimatedCostUsd;
      }
      byModel.set(key, entry);
    }
    summary.byModel = [...byModel.values()];
    summary.estimatedCostUsd = summary.pricedRequests > 0 ? costSum : null;
    return summary;
  }

  recordError(provider: string | null, status: number | null, message: string): ErrorRecord {
    const now = new Date().toISOString();
    const res = this.db
      .prepare("INSERT INTO error_records (provider, status, message, created_at) VALUES (?, ?, ?, ?)")
      .run(provider, status, message, now);
    return { id: Number(res.lastInsertRowid), provider, status, message, createdAt: now };
  }

  listErrors(limit = 50): ErrorRecord[] {
    const rows = this.db
      .prepare("SELECT id, provider, status, message, created_at FROM error_records ORDER BY id DESC LIMIT ?")
      .all(limit) as Array<{
      id: number;
      provider: string | null;
      status: number | null;
      message: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: Number(r.id),
      provider: r.provider,
      status: r.status === null ? null : Number(r.status),
      message: r.message,
      createdAt: r.created_at,
    }));
  }

  errorCount(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM error_records").get() as { n: number };
    return Number(row.n);
  }

  // -------------------------------------------------------------------------
  // Dashboard counts + export / backup
  // -------------------------------------------------------------------------

  dashboardCounts(): DashboardCounts {
    const count = (sql: string): number => {
      const row = this.db.prepare(sql).get() as { n: number };
      return Number(row.n);
    };
    const tasksByStatus = emptyTaskCounts();
    const statusRows = this.db
      .prepare("SELECT status, COUNT(*) AS n FROM tasks GROUP BY status")
      .all() as Array<{ status: TaskStatus; n: number }>;
    for (const row of statusRows) tasksByStatus[row.status] = Number(row.n);
    return {
      conversations: count("SELECT COUNT(*) AS n FROM conversations"),
      projects: count("SELECT COUNT(*) AS n FROM projects"),
      tasks: count("SELECT COUNT(*) AS n FROM tasks"),
      tasksByStatus,
      agents: count("SELECT COUNT(*) AS n FROM agents"),
      memories: count("SELECT COUNT(*) AS n FROM memories"),
      unreadInbox: count("SELECT COUNT(*) AS n FROM inbox WHERE read = 0"),
      inbox: count("SELECT COUNT(*) AS n FROM inbox"),
    };
  }

  // -------------------------------------------------------------------------
  // Coding agent sessions (OpenCode-backed)
  // -------------------------------------------------------------------------

  private mapCodingSession(row: {
    id: string;
    title: string;
    directory: string;
    agent: string;
    provider_id: string;
    model_id: string;
    status: string;
    latest_prompt: string;
    created_at: string;
    updated_at: string;
    recorded_input_tokens: number;
    recorded_output_tokens: number;
    recorded_cost_usd: number;
    timeout_ms: number;
    run_started_at: string | null;
  }): CodingSessionRecord {
    return {
      id: row.id,
      title: row.title,
      directory: row.directory,
      agent: row.agent,
      providerId: row.provider_id,
      modelId: row.model_id,
      status: row.status,
      latestPrompt: row.latest_prompt,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      recordedInputTokens: Number(row.recorded_input_tokens),
      recordedOutputTokens: Number(row.recorded_output_tokens),
      recordedCostUsd: Number(row.recorded_cost_usd),
      timeoutMs: Number(row.timeout_ms),
      runStartedAt: row.run_started_at,
    };
  }

  createCodingSession(input: {
    id: string;
    title: string;
    directory: string;
    agent: string;
    providerId: string;
    modelId: string;
    status?: string;
    latestPrompt?: string;
    timeoutMs?: number;
  }): CodingSessionRecord {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO coding_sessions (id, title, directory, agent, provider_id, model_id, status, latest_prompt, created_at, updated_at, timeout_ms, run_started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.title,
        input.directory,
        input.agent,
        input.providerId,
        input.modelId,
        input.status ?? "idle",
        input.latestPrompt ?? "",
        now,
        now,
        input.timeoutMs ?? 120000,
        now,
      );
    return this.getCodingSession(input.id)!;
  }

  getCodingSession(id: string): CodingSessionRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, title, directory, agent, provider_id, model_id, status, latest_prompt, created_at, updated_at,
                recorded_input_tokens, recorded_output_tokens, recorded_cost_usd, timeout_ms, run_started_at
         FROM coding_sessions WHERE id = ?`,
      )
      .get(id) as Parameters<ConversationStore["mapCodingSession"]>[0] | undefined;
    return row ? this.mapCodingSession(row) : null;
  }

  listCodingSessions(): CodingSessionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, title, directory, agent, provider_id, model_id, status, latest_prompt, created_at, updated_at,
                recorded_input_tokens, recorded_output_tokens, recorded_cost_usd, timeout_ms, run_started_at
         FROM coding_sessions ORDER BY updated_at DESC, created_at DESC`,
      )
      .all() as Array<Parameters<ConversationStore["mapCodingSession"]>[0]>;
    return rows.map((row) => this.mapCodingSession(row));
  }

  updateCodingSession(
    id: string,
    changes: {
      title?: string;
      status?: string;
      latestPrompt?: string;
      agent?: string;
      providerId?: string;
      modelId?: string;
      recordedInputTokens?: number;
      recordedOutputTokens?: number;
      recordedCostUsd?: number;
      timeoutMs?: number;
      runStartedAt?: string | null;
    },
  ): CodingSessionRecord | null {
    const existing = this.getCodingSession(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE coding_sessions
         SET title = ?, status = ?, latest_prompt = ?, agent = ?, provider_id = ?, model_id = ?,
             recorded_input_tokens = ?, recorded_output_tokens = ?, recorded_cost_usd = ?,
             timeout_ms = ?, run_started_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.title ?? existing.title,
        changes.status ?? existing.status,
        changes.latestPrompt ?? existing.latestPrompt,
        changes.agent ?? existing.agent,
        changes.providerId ?? existing.providerId,
        changes.modelId ?? existing.modelId,
        changes.recordedInputTokens ?? existing.recordedInputTokens,
        changes.recordedOutputTokens ?? existing.recordedOutputTokens,
        changes.recordedCostUsd ?? existing.recordedCostUsd,
        changes.timeoutMs ?? existing.timeoutMs,
        changes.runStartedAt !== undefined ? changes.runStartedAt : existing.runStartedAt,
        now,
        id,
      );
    return this.getCodingSession(id);
  }

  hasPermissionNotice(requestId: string): boolean {
    return Boolean(
      this.db.prepare("SELECT 1 FROM coding_permission_notices WHERE request_id = ?").get(requestId),
    );
  }

  markPermissionNotice(requestId: string, sessionId: string): boolean {
    if (this.hasPermissionNotice(requestId)) return false;
    this.db
      .prepare(
        "INSERT INTO coding_permission_notices (request_id, session_id, created_at) VALUES (?, ?, ?)",
      )
      .run(requestId, sessionId, new Date().toISOString());
    return true;
  }

  // -------------------------------------------------------------------------
  // Model registry
  // -------------------------------------------------------------------------

  seedModelsFromConfig(providers: ProviderConfig[], pricing: PricingTable): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO models
         (id, provider_id, model_id, label, enabled, capabilities, settings, tags,
          input_price_per_1m, output_price_per_1m, runtime_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, '{}', ?, ?, ?, ?, ?, ?)`,
    );
    for (const p of providers) {
      const id = `${p.id}:${p.model}`;
      const price = pricing[p.model];
      const tags =
        p.category === "local"
          ? ["local", "open-weight"]
          : p.id === "deepseek"
            ? ["cloud", "open-weight"]
            : ["cloud", "frontier"];
      stmt.run(
        id,
        p.id,
        p.model,
        `${p.label} (${p.model})`,
        JSON.stringify({ tools: true }),
        JSON.stringify(tags),
        price?.inputPer1M ?? null,
        price?.outputPer1M ?? null,
        p.category === "local" ? "runtime-local" : "runtime-cloud",
        now,
        now,
      );
    }
  }

  private mapModel(row: {
    id: string;
    provider_id: string;
    model_id: string;
    label: string;
    enabled: number;
    capabilities: string;
    settings: string;
    tags: string;
    input_price_per_1m: number | null;
    output_price_per_1m: number | null;
    runtime_id: string | null;
    created_at: string;
    updated_at: string;
  }): ModelRecord {
    return {
      id: row.id,
      providerId: row.provider_id,
      modelId: row.model_id,
      label: row.label,
      enabled: Number(row.enabled) === 1,
      capabilities: parseJsonObject(row.capabilities),
      settings: parseJsonObject(row.settings),
      tags: parseStringArray(row.tags),
      inputPricePer1M:
        row.input_price_per_1m === null ? null : Number(row.input_price_per_1m),
      outputPricePer1M:
        row.output_price_per_1m === null ? null : Number(row.output_price_per_1m),
      runtimeId: row.runtime_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listModels(): ModelRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, provider_id, model_id, label, enabled, capabilities, settings, tags,
                input_price_per_1m, output_price_per_1m, runtime_id, created_at, updated_at
         FROM models ORDER BY provider_id ASC, label ASC`,
      )
      .all() as Array<Parameters<ConversationStore["mapModel"]>[0]>;
    return rows.map((row) => this.mapModel(row));
  }

  getModel(id: string): ModelRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, provider_id, model_id, label, enabled, capabilities, settings, tags,
                input_price_per_1m, output_price_per_1m, runtime_id, created_at, updated_at
         FROM models WHERE id = ?`,
      )
      .get(id) as Parameters<ConversationStore["mapModel"]>[0] | undefined;
    return row ? this.mapModel(row) : null;
  }

  createModel(input: {
    providerId: string;
    modelId: string;
    label?: string;
    enabled?: boolean;
    capabilities?: Record<string, unknown>;
    settings?: Record<string, unknown>;
    tags?: string[];
    inputPricePer1M?: number | null;
    outputPricePer1M?: number | null;
    runtimeId?: string | null;
  }): ModelRecord {
    if (!this.db.prepare("SELECT 1 FROM provider_configs WHERE id = ?").get(input.providerId)) {
      throw new Error(`Unknown provider: ${input.providerId}`);
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO models
           (id, provider_id, model_id, label, enabled, capabilities, settings, tags,
            input_price_per_1m, output_price_per_1m, runtime_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.providerId,
        input.modelId,
        input.label?.trim() || `${input.providerId} / ${input.modelId}`,
        input.enabled === false ? 0 : 1,
        JSON.stringify(input.capabilities ?? {}),
        JSON.stringify(input.settings ?? {}),
        JSON.stringify(input.tags ?? []),
        input.inputPricePer1M ?? null,
        input.outputPricePer1M ?? null,
        input.runtimeId ?? null,
        now,
        now,
      );
    return this.getModel(id)!;
  }

  updateModel(
    id: string,
    changes: {
      providerId?: string;
      modelId?: string;
      label?: string;
      enabled?: boolean;
      capabilities?: Record<string, unknown>;
      settings?: Record<string, unknown>;
      tags?: string[];
      inputPricePer1M?: number | null;
      outputPricePer1M?: number | null;
      runtimeId?: string | null;
    },
  ): ModelRecord | null {
    const existing = this.getModel(id);
    if (!existing) return null;
    if (changes.providerId) {
      if (!this.db.prepare("SELECT 1 FROM provider_configs WHERE id = ?").get(changes.providerId)) {
        throw new Error(`Unknown provider: ${changes.providerId}`);
      }
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE models SET provider_id = ?, model_id = ?, label = ?, enabled = ?, capabilities = ?,
           settings = ?, tags = ?, input_price_per_1m = ?, output_price_per_1m = ?, runtime_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.providerId ?? existing.providerId,
        changes.modelId ?? existing.modelId,
        changes.label ?? existing.label,
        changes.enabled !== undefined ? (changes.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        JSON.stringify(changes.capabilities ?? existing.capabilities),
        JSON.stringify(changes.settings ?? existing.settings),
        JSON.stringify(changes.tags ?? existing.tags),
        changes.inputPricePer1M !== undefined ? changes.inputPricePer1M : existing.inputPricePer1M,
        changes.outputPricePer1M !== undefined ? changes.outputPricePer1M : existing.outputPricePer1M,
        changes.runtimeId !== undefined ? changes.runtimeId : existing.runtimeId,
        now,
        id,
      );
    return this.getModel(id);
  }

  deleteModel(id: string): boolean {
    const result = this.db.prepare("DELETE FROM models WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Runtime registry
  // -------------------------------------------------------------------------

  private mapRuntime(row: {
    id: string;
    name: string;
    kind: RuntimeKind;
    address: string;
    enabled: number;
    notes: string;
    created_at: string;
    updated_at: string;
  }): RuntimeRecord {
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      address: row.address,
      enabled: Number(row.enabled) === 1,
      notes: row.notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listRuntimes(): RuntimeRecord[] {
    const rows = this.db
      .prepare(
        "SELECT id, name, kind, address, enabled, notes, created_at, updated_at FROM runtimes ORDER BY created_at ASC, id ASC",
      )
      .all() as Array<Parameters<ConversationStore["mapRuntime"]>[0]>;
    return rows.map((row) => this.mapRuntime(row));
  }

  getRuntime(id: string): RuntimeRecord | null {
    const row = this.db
      .prepare(
        "SELECT id, name, kind, address, enabled, notes, created_at, updated_at FROM runtimes WHERE id = ?",
      )
      .get(id) as Parameters<ConversationStore["mapRuntime"]>[0] | undefined;
    return row ? this.mapRuntime(row) : null;
  }

  createRuntime(input: {
    name: string;
    kind: RuntimeKind;
    address?: string;
    enabled?: boolean;
    notes?: string;
  }): RuntimeRecord {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO runtimes (id, name, kind, address, enabled, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.kind,
        input.address ?? "",
        input.enabled === false ? 0 : 1,
        input.notes ?? "",
        now,
        now,
      );
    return this.getRuntime(id)!;
  }

  updateRuntime(
    id: string,
    changes: {
      name?: string;
      kind?: RuntimeKind;
      address?: string;
      enabled?: boolean;
      notes?: string;
    },
  ): RuntimeRecord | null {
    const existing = this.getRuntime(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE runtimes SET name = ?, kind = ?, address = ?, enabled = ?, notes = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        changes.name ?? existing.name,
        changes.kind ?? existing.kind,
        changes.address ?? existing.address,
        changes.enabled !== undefined ? (changes.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        changes.notes ?? existing.notes,
        now,
        id,
      );
    return this.getRuntime(id);
  }

  deleteRuntime(id: string): boolean {
    const result = this.db.prepare("DELETE FROM runtimes WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Tools / plugins / MCP registry
  // -------------------------------------------------------------------------

  private mapTool(row: {
    id: string;
    name: string;
    kind: ToolKind;
    enabled: number;
    permissions: string;
    config: string;
    description: string;
    created_at: string;
    updated_at: string;
  }): ToolRecord {
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      enabled: Number(row.enabled) === 1,
      permissions: parseJsonObject(row.permissions),
      config: parseJsonObject(row.config),
      description: row.description,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listTools(): ToolRecord[] {
    const rows = this.db
      .prepare(
        "SELECT id, name, kind, enabled, permissions, config, description, created_at, updated_at FROM tools ORDER BY created_at ASC, name ASC",
      )
      .all() as Array<Parameters<ConversationStore["mapTool"]>[0]>;
    return rows.map((row) => this.mapTool(row));
  }

  getTool(id: string): ToolRecord | null {
    const row = this.db
      .prepare(
        "SELECT id, name, kind, enabled, permissions, config, description, created_at, updated_at FROM tools WHERE id = ?",
      )
      .get(id) as Parameters<ConversationStore["mapTool"]>[0] | undefined;
    return row ? this.mapTool(row) : null;
  }

  createTool(input: {
    name: string;
    kind: ToolKind;
    enabled?: boolean;
    permissions?: Record<string, unknown>;
    config?: Record<string, unknown>;
    description?: string;
  }): ToolRecord {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO tools (id, name, kind, enabled, permissions, config, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.kind,
        input.enabled === false ? 0 : 1,
        JSON.stringify(input.permissions ?? {}),
        JSON.stringify(input.config ?? {}),
        input.description ?? "",
        now,
        now,
      );
    return this.getTool(id)!;
  }

  updateTool(
    id: string,
    changes: {
      name?: string;
      kind?: ToolKind;
      enabled?: boolean;
      permissions?: Record<string, unknown>;
      config?: Record<string, unknown>;
      description?: string;
    },
  ): ToolRecord | null {
    const existing = this.getTool(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE tools SET name = ?, kind = ?, enabled = ?, permissions = ?, config = ?, description = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.name ?? existing.name,
        changes.kind ?? existing.kind,
        changes.enabled !== undefined ? (changes.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        JSON.stringify(changes.permissions ?? existing.permissions),
        JSON.stringify(changes.config ?? existing.config),
        changes.description ?? existing.description,
        now,
        id,
      );
    return this.getTool(id);
  }

  deleteTool(id: string): boolean {
    const result = this.db.prepare("DELETE FROM tools WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Verification policies
  // -------------------------------------------------------------------------

  private mapVerificationPolicy(row: {
    id: string;
    name: string;
    enabled: number;
    trigger: VerificationTrigger;
    model_registry_id: string | null;
    reviewer_agent_id: string | null;
    evidence_required: number;
    allow_remote_review: number;
    timeout_ms: number;
    notes: string;
    created_at: string;
    updated_at: string;
  }): VerificationPolicy {
    return {
      id: row.id,
      name: row.name,
      enabled: Number(row.enabled) === 1,
      trigger: row.trigger,
      modelRegistryId: row.model_registry_id,
      reviewerAgentId: row.reviewer_agent_id,
      evidenceRequired: Number(row.evidence_required) === 1,
      allowRemoteReview: Number(row.allow_remote_review) === 1,
      timeoutMs: Number(row.timeout_ms),
      notes: row.notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private static VERIFICATION_SELECT = `
    SELECT id, name, enabled, trigger, model_registry_id, reviewer_agent_id,
           evidence_required, allow_remote_review, timeout_ms, notes, created_at, updated_at
    FROM verification_policies
  `;

  listVerificationPolicies(): VerificationPolicy[] {
    const rows = this.db
      .prepare(`${ConversationStore.VERIFICATION_SELECT} ORDER BY created_at ASC, id ASC`)
      .all() as Array<Parameters<ConversationStore["mapVerificationPolicy"]>[0]>;
    return rows.map((row) => this.mapVerificationPolicy(row));
  }

  getVerificationPolicy(id: string): VerificationPolicy | null {
    const row = this.db
      .prepare(`${ConversationStore.VERIFICATION_SELECT} WHERE id = ?`)
      .get(id) as Parameters<ConversationStore["mapVerificationPolicy"]>[0] | undefined;
    return row ? this.mapVerificationPolicy(row) : null;
  }

  createVerificationPolicy(input: {
    name: string;
    enabled?: boolean;
    trigger?: VerificationTrigger;
    modelRegistryId?: string | null;
    reviewerAgentId?: string | null;
    evidenceRequired?: boolean;
    allowRemoteReview?: boolean;
    timeoutMs?: number;
    notes?: string;
  }): VerificationPolicy {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO verification_policies
           (id, name, enabled, trigger, model_registry_id, reviewer_agent_id, evidence_required, allow_remote_review, timeout_ms, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.enabled ? 1 : 0,
        input.trigger ?? "on_request",
        input.modelRegistryId ?? null,
        input.reviewerAgentId ?? null,
        input.evidenceRequired === false ? 0 : 1,
        input.allowRemoteReview ? 1 : 0,
        input.timeoutMs ?? 120000,
        input.notes ?? "",
        now,
        now,
      );
    return this.getVerificationPolicy(id)!;
  }

  updateVerificationPolicy(
    id: string,
    changes: {
      name?: string;
      enabled?: boolean;
      trigger?: VerificationTrigger;
      modelRegistryId?: string | null;
      reviewerAgentId?: string | null;
      evidenceRequired?: boolean;
      allowRemoteReview?: boolean;
      timeoutMs?: number;
      notes?: string;
    },
  ): VerificationPolicy | null {
    const existing = this.getVerificationPolicy(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE verification_policies
         SET name = ?, enabled = ?, trigger = ?, model_registry_id = ?, reviewer_agent_id = ?,
             evidence_required = ?, allow_remote_review = ?, timeout_ms = ?, notes = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.name ?? existing.name,
        changes.enabled !== undefined ? (changes.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        changes.trigger ?? existing.trigger,
        changes.modelRegistryId !== undefined ? changes.modelRegistryId : existing.modelRegistryId,
        changes.reviewerAgentId !== undefined ? changes.reviewerAgentId : existing.reviewerAgentId,
        changes.evidenceRequired !== undefined
          ? changes.evidenceRequired
            ? 1
            : 0
          : existing.evidenceRequired
            ? 1
            : 0,
        changes.allowRemoteReview !== undefined
          ? changes.allowRemoteReview
            ? 1
            : 0
          : existing.allowRemoteReview
            ? 1
            : 0,
        changes.timeoutMs ?? existing.timeoutMs,
        changes.notes ?? existing.notes,
        now,
        id,
      );
    return this.getVerificationPolicy(id);
  }

  deleteVerificationPolicy(id: string): boolean {
    const result = this.db.prepare("DELETE FROM verification_policies WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Routing rules
  // -------------------------------------------------------------------------

  private mapRoutingRule(row: {
    id: string;
    task_type: string;
    agent_id: string | null;
    model_registry_id: string | null;
    enabled: number;
    notes: string;
    created_at: string;
    updated_at: string;
  }): RoutingRule {
    return {
      id: row.id,
      taskType: row.task_type,
      agentId: row.agent_id,
      modelRegistryId: row.model_registry_id,
      enabled: Number(row.enabled) === 1,
      notes: row.notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listRoutingRules(): RoutingRule[] {
    const rows = this.db
      .prepare(
        "SELECT id, task_type, agent_id, model_registry_id, enabled, notes, created_at, updated_at FROM routing_rules ORDER BY created_at ASC, id ASC",
      )
      .all() as Array<Parameters<ConversationStore["mapRoutingRule"]>[0]>;
    return rows.map((row) => this.mapRoutingRule(row));
  }

  getRoutingRule(id: string): RoutingRule | null {
    const row = this.db
      .prepare(
        "SELECT id, task_type, agent_id, model_registry_id, enabled, notes, created_at, updated_at FROM routing_rules WHERE id = ?",
      )
      .get(id) as Parameters<ConversationStore["mapRoutingRule"]>[0] | undefined;
    return row ? this.mapRoutingRule(row) : null;
  }

  createRoutingRule(input: {
    taskType: string;
    agentId?: string | null;
    modelRegistryId?: string | null;
    enabled?: boolean;
    notes?: string;
  }): RoutingRule {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO routing_rules (id, task_type, agent_id, model_registry_id, enabled, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.taskType,
        input.agentId ?? null,
        input.modelRegistryId ?? null,
        input.enabled === false ? 0 : 1,
        input.notes ?? "",
        now,
        now,
      );
    return this.getRoutingRule(id)!;
  }

  updateRoutingRule(
    id: string,
    changes: {
      taskType?: string;
      agentId?: string | null;
      modelRegistryId?: string | null;
      enabled?: boolean;
      notes?: string;
    },
  ): RoutingRule | null {
    const existing = this.getRoutingRule(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE routing_rules SET task_type = ?, agent_id = ?, model_registry_id = ?, enabled = ?, notes = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.taskType ?? existing.taskType,
        changes.agentId !== undefined ? changes.agentId : existing.agentId,
        changes.modelRegistryId !== undefined
          ? changes.modelRegistryId
          : existing.modelRegistryId,
        changes.enabled !== undefined
          ? changes.enabled
            ? 1
            : 0
          : existing.enabled
            ? 1
            : 0,
        changes.notes ?? existing.notes,
        now,
        id,
      );
    return this.getRoutingRule(id);
  }

  deleteRoutingRule(id: string): boolean {
    const result = this.db.prepare("DELETE FROM routing_rules WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Orchestration settings
  // -------------------------------------------------------------------------

  getOrchestrationSettings(): OrchestrationSettings {
    const row = this.db
      .prepare(
        "SELECT id, max_parallel_sessions, default_timeout_ms, spending_limit_usd, updated_at FROM orchestration_settings WHERE id = 'default'",
      )
      .get() as
      | {
          id: string;
          max_parallel_sessions: number;
          default_timeout_ms: number;
          spending_limit_usd: number | null;
          updated_at: string;
        }
      | undefined;
    if (!row) {
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT OR IGNORE INTO orchestration_settings (id, max_parallel_sessions, default_timeout_ms, spending_limit_usd, updated_at)
           VALUES ('default', 1, 120000, NULL, ?)`,
        )
        .run(now);
      return {
        id: "default",
        maxParallelSessions: 1,
        defaultTimeoutMs: 120000,
        spendingLimitUsd: null,
        updatedAt: now,
      };
    }
    return {
      id: row.id,
      maxParallelSessions: Number(row.max_parallel_sessions),
      defaultTimeoutMs: Number(row.default_timeout_ms),
      spendingLimitUsd:
        row.spending_limit_usd === null ? null : Number(row.spending_limit_usd),
      updatedAt: row.updated_at,
    };
  }

  updateOrchestrationSettings(changes: {
    maxParallelSessions?: number;
    defaultTimeoutMs?: number;
    spendingLimitUsd?: number | null;
  }): OrchestrationSettings {
    const existing = this.getOrchestrationSettings();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE orchestration_settings
         SET max_parallel_sessions = ?, default_timeout_ms = ?, spending_limit_usd = ?, updated_at = ?
         WHERE id = 'default'`,
      )
      .run(
        changes.maxParallelSessions ?? existing.maxParallelSessions,
        changes.defaultTimeoutMs ?? existing.defaultTimeoutMs,
        changes.spendingLimitUsd !== undefined
          ? changes.spendingLimitUsd
          : existing.spendingLimitUsd,
        now,
      );
    return this.getOrchestrationSettings();
  }

  /**
   * Safely import a ZenAgentic JSON export (the `data` object produced by
   * exportData). Never touches the database file itself; runs in one
   * transaction. "merge" keeps existing rows and inserts missing ones;
   * "replace" clears workspace data first (callers must require confirmation).
   */
  importData(
    data: Record<string, unknown>,
    options: { mode?: "merge" | "replace" } = {},
  ): { mode: "merge" | "replace"; counts: ImportCounts } {
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      throw new Error("Invalid export data: expected a JSON object");
    }
    if (data.schemaVersion !== undefined) {
      const version = data.schemaVersion;
      if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
        throw new Error('Invalid export data: "schemaVersion" must be a positive integer');
      }
      if (version > SCHEMA_VERSION) {
        throw new Error(
          `Unsupported export schema version ${version}; this build supports up to ${SCHEMA_VERSION}.`,
        );
      }
    }
    const knownKeys = [
      "conversations",
      "projects",
      "tasks",
      "agents",
      "memories",
      "inbox",
      "providerConfigs",
      "usageEvents",
      "errors",
      "codingSessions",
      "models",
      "runtimes",
      "tools",
      "verificationPolicies",
      "routingRules",
      "orchestrationSettings",
    ];
    if (!knownKeys.some((key) => key in data)) {
      throw new Error("Invalid export data: no recognized ZenAgentic collections found");
    }
    const mode: "merge" | "replace" = options.mode === "replace" ? "replace" : "merge";
    const collection = (key: string): Array<Record<string, unknown>> | null => {
      const value = data[key];
      if (value === undefined || value === null) return null;
      if (!Array.isArray(value)) {
        throw new Error(`Invalid export data: "${key}" must be an array`);
      }
      return value.map((entry) => {
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
          throw new Error(`Invalid export data: "${key}" entries must be objects`);
        }
        return entry as Record<string, unknown>;
      });
    };

    const counts: ImportCounts = {
      conversations: 0,
      messages: 0,
      projects: 0,
      agents: 0,
      tasks: 0,
      taskEvents: 0,
      memories: 0,
      inbox: 0,
      providerConfigs: 0,
      usageEvents: 0,
      errors: 0,
      codingSessions: 0,
      models: 0,
      runtimes: 0,
      tools: 0,
      verificationPolicies: 0,
      routingRules: 0,
    };

    const conversations = collection("conversations");
    const projects = collection("projects");
    const agents = collection("agents");
    const tasks = collection("tasks");
    const memories = collection("memories");
    const inbox = collection("inbox");
    const providerConfigs = collection("providerConfigs");
    const usageEvents = collection("usageEvents");
    const errors = collection("errors");
    const codingSessions = collection("codingSessions");
    const models = collection("models");
    const runtimes = collection("runtimes");
    const tools = collection("tools");
    const verificationPolicies = collection("verificationPolicies");
    const routingRules = collection("routingRules");

    this.db.exec("BEGIN IMMEDIATE;");
    try {
      if (mode === "replace") {
        this.db.exec(`
          DELETE FROM messages;
          DELETE FROM conversations;
          DELETE FROM task_events;
          DELETE FROM tasks;
          DELETE FROM projects;
          DELETE FROM memories;
          DELETE FROM inbox;
          DELETE FROM coding_permission_notices;
          DELETE FROM coding_sessions;
          DELETE FROM usage_events;
          DELETE FROM error_records;
          DELETE FROM agents;
        `);
        if (models !== null) this.db.exec("DELETE FROM models;");
        if (runtimes !== null) this.db.exec("DELETE FROM runtimes;");
        if (tools !== null) this.db.exec("DELETE FROM tools;");
        if (verificationPolicies !== null) this.db.exec("DELETE FROM verification_policies;");
        if (routingRules !== null) this.db.exec("DELETE FROM routing_rules;");
        if (providerConfigs !== null) this.db.exec("DELETE FROM provider_configs;");
      }

      // Runtimes
      if (runtimes) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO runtimes (id, name, kind, address, enabled, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of runtimes) {
          const id = importText(row, "id", "runtimes");
          const name = importText(row, "name", "runtimes");
          const kind = importText(row, "kind", "runtimes");
          if (!RUNTIME_KINDS.includes(kind as RuntimeKind)) {
            throw new Error(`Invalid export data: unknown runtime kind "${kind}"`);
          }
          const now = new Date().toISOString();
          counts.runtimes += Number(
            stmt.run(
              id,
              name,
              kind,
              importTextOr(row.address, ""),
              importBoolInt(row.enabled, true),
              importTextOr(row.notes, ""),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Provider configs (non-secret only; always upserted so enabled flags restore)
      if (providerConfigs) {
        const stmt = this.db.prepare(
          `INSERT INTO provider_configs
             (id, label, kind, base_url, model, requires_api_key, enabled, updated_at, category, description, api_key_env, runtime_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             label = excluded.label, kind = excluded.kind, base_url = excluded.base_url,
             model = excluded.model, requires_api_key = excluded.requires_api_key,
             enabled = excluded.enabled, updated_at = excluded.updated_at,
             category = excluded.category, description = excluded.description,
             api_key_env = excluded.api_key_env, runtime_id = excluded.runtime_id`,
        );
        for (const row of providerConfigs) {
          const id = importText(row, "id", "providerConfigs");
          const label = importText(row, "label", "providerConfigs");
          const kind = importText(row, "kind", "providerConfigs");
          if (kind !== "openai-compatible" && kind !== "anthropic") {
            throw new Error(`Invalid export data: unknown provider kind "${kind}"`);
          }
          const category = row.category === "local" ? "local" : "cloud";
          counts.providerConfigs += Number(
            stmt.run(
              id,
              label,
              kind,
              importText(row, "baseUrl", "providerConfigs"),
              importText(row, "model", "providerConfigs"),
              importBoolInt(row.requiresApiKey, false),
              importBoolInt(row.enabled, true),
              importTextOr(row.updatedAt, new Date().toISOString()),
              category,
              importTextOr(row.description, ""),
              importOptText(row.apiKeyEnv),
              importOptText(row.runtimeId),
            ).changes,
          );
        }
      }

      // Models
      if (models) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO models
             (id, provider_id, model_id, label, enabled, capabilities, settings, tags,
              input_price_per_1m, output_price_per_1m, runtime_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of models) {
          const now = new Date().toISOString();
          counts.models += Number(
            stmt.run(
              importText(row, "id", "models"),
              importText(row, "providerId", "models"),
              importText(row, "modelId", "models"),
              importText(row, "label", "models"),
              importBoolInt(row.enabled, true),
              importJson(row.capabilities, {}),
              importJson(row.settings, {}),
              importJson(Array.isArray(row.tags) ? row.tags : [], []),
              importOptNumber(row.inputPricePer1M),
              importOptNumber(row.outputPricePer1M),
              importOptText(row.runtimeId),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Agents
      if (agents) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO agents
             (id, name, role, description, provider_id, model, permissions, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of agents) {
          const id = importText(row, "id", "agents");
          const name = importText(row, "name", "agents");
          if (!isAgentRole(row.role)) {
            throw new Error(`Invalid export data: unknown agent role "${String(row.role)}"`);
          }
          const now = new Date().toISOString();
          counts.agents += Number(
            stmt.run(
              id,
              name,
              row.role,
              importTextOr(row.description, ""),
              importTextOr(row.providerId, "local-qwen"),
              importTextOr(row.model, ""),
              importJson(Array.isArray(row.permissions) ? row.permissions : [], []),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Conversations + messages
      if (conversations) {
        const convStmt = this.db.prepare(
          `INSERT OR IGNORE INTO conversations (id, title, created_at, updated_at)
           VALUES (?, ?, ?, ?)`,
        );
        const msgStmt = this.db.prepare(
          `INSERT INTO messages (conversation_id, role, content, provider, model, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const conv of conversations) {
          const id = importText(conv, "id", "conversations");
          const now = new Date().toISOString();
          const changes = Number(
            convStmt.run(
              id,
              importTextOr(conv.title, "New conversation"),
              importTextOr(conv.createdAt, now),
              importTextOr(conv.updatedAt, now),
            ).changes,
          );
          counts.conversations += changes;
          if (changes === 0) continue; // merge: keep existing conversation and its messages
          const msgs = Array.isArray(conv.messages) ? conv.messages : [];
          for (const rawMsg of msgs) {
            const msg = rawMsg as Record<string, unknown>;
            if (msg.role !== "user" && msg.role !== "assistant" && msg.role !== "system") {
              throw new Error("Invalid export data: unknown message role");
            }
            counts.messages += Number(
              msgStmt.run(
                id,
                msg.role,
                importText(msg, "content", "messages"),
                importOptText(msg.provider),
                importOptText(msg.model),
                importTextOr(msg.createdAt, now),
              ).changes,
            );
          }
        }
      }

      // Projects
      if (projects) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO projects (id, name, description, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        );
        for (const row of projects) {
          const now = new Date().toISOString();
          counts.projects += Number(
            stmt.run(
              importText(row, "id", "projects"),
              importText(row, "name", "projects"),
              importTextOr(row.description, ""),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Tasks + history
      if (tasks) {
        const taskStmt = this.db.prepare(
          `INSERT OR IGNORE INTO tasks
             (id, project_id, agent_id, title, description, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const eventStmt = this.db.prepare(
          `INSERT INTO task_events (task_id, type, message, created_at) VALUES (?, ?, ?, ?)`,
        );
        for (const row of tasks) {
          const id = importText(row, "id", "tasks");
          if (!isTaskStatus(row.status)) {
            throw new Error(`Invalid export data: unknown task status "${String(row.status)}"`);
          }
          const now = new Date().toISOString();
          const changes = Number(
            taskStmt.run(
              id,
              importOptText(row.projectId),
              importOptText(row.agentId),
              importText(row, "title", "tasks"),
              importTextOr(row.description, ""),
              row.status,
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
          counts.tasks += changes;
          if (changes === 0) continue;
          const history = Array.isArray(row.history) ? row.history : [];
          for (const rawEvent of history) {
            const ev = rawEvent as Record<string, unknown>;
            counts.taskEvents += Number(
              eventStmt.run(
                id,
                importTextOr(ev.type, "event"),
                importTextOr(ev.message, ""),
                importTextOr(ev.createdAt, now),
              ).changes,
            );
          }
        }
      }

      // Memories
      if (memories) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO memories
             (id, title, content, tags, source, project_id, visibility, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of memories) {
          const now = new Date().toISOString();
          const visibility = isMemoryVisibility(row.visibility) ? row.visibility : "private";
          counts.memories += Number(
            stmt.run(
              importText(row, "id", "memories"),
              importText(row, "title", "memories"),
              importText(row, "content", "memories"),
              importJson(Array.isArray(row.tags) ? row.tags : [], []),
              importTextOr(row.source, ""),
              importOptText(row.projectId),
              visibility,
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Inbox
      if (inbox) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO inbox (id, type, title, message, read, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const row of inbox) {
          const type = importText(row, "type", "inbox");
          if (!(INBOX_TYPES as readonly string[]).includes(type)) {
            throw new Error(`Invalid export data: unknown inbox type "${type}"`);
          }
          counts.inbox += Number(
            stmt.run(
              importText(row, "id", "inbox"),
              type,
              importText(row, "title", "inbox"),
              importTextOr(row.message, ""),
              importBoolInt(row.read, false),
              importTextOr(row.createdAt, new Date().toISOString()),
            ).changes,
          );
        }
      }

      // Coding sessions
      if (codingSessions) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO coding_sessions
             (id, title, directory, agent, provider_id, model_id, status, latest_prompt,
              created_at, updated_at, recorded_input_tokens, recorded_output_tokens,
              recorded_cost_usd, timeout_ms, run_started_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of codingSessions) {
          const now = new Date().toISOString();
          counts.codingSessions += Number(
            stmt.run(
              importText(row, "id", "codingSessions"),
              importText(row, "title", "codingSessions"),
              importText(row, "directory", "codingSessions"),
              importTextOr(row.agent, "build"),
              importTextOr(row.providerId, "opencode"),
              importTextOr(row.modelId, ""),
              importTextOr(row.status, "idle"),
              importTextOr(row.latestPrompt, ""),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
              importNumber(row.recordedInputTokens, 0),
              importNumber(row.recordedOutputTokens, 0),
              importNumber(row.recordedCostUsd, 0),
              importNumber(row.timeoutMs, 120000),
              importOptText(row.runStartedAt),
            ).changes,
          );
        }
      }

      // Usage events
      if (usageEvents) {
        const stmt = this.db.prepare(
          `INSERT INTO usage_events
             (provider, model, source, prompt_tokens, completion_tokens, total_tokens, estimated_cost_usd, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of usageEvents) {
          counts.usageEvents += Number(
            stmt.run(
              importText(row, "provider", "usageEvents"),
              importText(row, "model", "usageEvents"),
              importTextOr(row.source, "chat"),
              importOptNumber(row.promptTokens),
              importOptNumber(row.completionTokens),
              importOptNumber(row.totalTokens),
              importOptNumber(row.estimatedCostUsd),
              importTextOr(row.createdAt, new Date().toISOString()),
            ).changes,
          );
        }
      }

      // Error records
      if (errors) {
        const stmt = this.db.prepare(
          `INSERT INTO error_records (provider, status, message, created_at) VALUES (?, ?, ?, ?)`,
        );
        for (const row of errors) {
          counts.errors += Number(
            stmt.run(
              importOptText(row.provider),
              typeof row.status === "number" ? row.status : null,
              importText(row, "message", "errors"),
              importTextOr(row.createdAt, new Date().toISOString()),
            ).changes,
          );
        }
      }

      // Tools / plugins / MCP
      if (tools) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO tools
             (id, name, kind, enabled, permissions, config, description, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of tools) {
          const kind = importText(row, "kind", "tools");
          if (!TOOL_KINDS.includes(kind as ToolKind)) {
            throw new Error(`Invalid export data: unknown tool kind "${kind}"`);
          }
          const now = new Date().toISOString();
          counts.tools += Number(
            stmt.run(
              importText(row, "id", "tools"),
              importText(row, "name", "tools"),
              kind,
              importBoolInt(row.enabled, true),
              importJson(row.permissions, {}),
              importJson(row.config, {}),
              importTextOr(row.description, ""),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Verification policies
      if (verificationPolicies) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO verification_policies
             (id, name, enabled, trigger, model_registry_id, reviewer_agent_id,
              evidence_required, allow_remote_review, timeout_ms, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of verificationPolicies) {
          const trigger = importTextOr(row.trigger, "on_request");
          if (!VERIFICATION_TRIGGERS.includes(trigger as VerificationTrigger)) {
            throw new Error(`Invalid export data: unknown verification trigger "${trigger}"`);
          }
          const now = new Date().toISOString();
          counts.verificationPolicies += Number(
            stmt.run(
              importText(row, "id", "verificationPolicies"),
              importText(row, "name", "verificationPolicies"),
              importBoolInt(row.enabled, false),
              trigger,
              importOptText(row.modelRegistryId),
              importOptText(row.reviewerAgentId),
              importBoolInt(row.evidenceRequired, true),
              importBoolInt(row.allowRemoteReview, false),
              importNumber(row.timeoutMs, 120000),
              importTextOr(row.notes, ""),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Routing rules
      if (routingRules) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO routing_rules
             (id, task_type, agent_id, model_registry_id, enabled, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of routingRules) {
          const now = new Date().toISOString();
          counts.routingRules += Number(
            stmt.run(
              importText(row, "id", "routingRules"),
              importText(row, "taskType", "routingRules"),
              importOptText(row.agentId),
              importOptText(row.modelRegistryId),
              importBoolInt(row.enabled, true),
              importTextOr(row.notes, ""),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Orchestration settings
      if (
        typeof data.orchestrationSettings === "object" &&
        data.orchestrationSettings !== null &&
        !Array.isArray(data.orchestrationSettings)
      ) {
        const os = data.orchestrationSettings as Record<string, unknown>;
        const maxParallel = importNumber(os.maxParallelSessions, 1);
        const defaultTimeout = importNumber(os.defaultTimeoutMs, 120000);
        this.db
          .prepare(
            `UPDATE orchestration_settings
             SET max_parallel_sessions = ?, default_timeout_ms = ?, spending_limit_usd = ?, updated_at = ?
             WHERE id = 'default'`,
          )
          .run(
            maxParallel,
            defaultTimeout,
            importOptNumber(os.spendingLimitUsd),
            new Date().toISOString(),
          );
      }

      this.db.exec("COMMIT;");
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
    return { mode, counts };
  }

  exportData(): Record<string, unknown> {
    return {
      schemaVersion: SCHEMA_VERSION,
      conversations: this.listConversations().map((c) => this.getConversation(c.id)),
      projects: this.listProjects(),
      agents: this.listAgents(),
      tasks: this.listTasks().map((t) => this.getTask(t.id)),
      memories: this.listMemories(),
      inbox: this.listInbox(),
      providerConfigs: this.listProviderConfigs(),
      usageEvents: this.listUsageEvents(1_000_000),
      errors: this.listErrors(1_000_000),
      codingSessions: this.listCodingSessions(),
      runtimes: this.listRuntimes(),
      models: this.listModels(),
      tools: this.listTools(),
      verificationPolicies: this.listVerificationPolicies(),
      routingRules: this.listRoutingRules(),
      orchestrationSettings: this.getOrchestrationSettings(),
    };
  }

  /** Write a consistent SQLite snapshot to destPath using VACUUM INTO. */
  backupTo(destPath: string): void {
    mkdirSync(dirname(resolve(destPath)), { recursive: true });
    rmSync(destPath, { force: true });
    const escaped = destPath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}'`);
  }
}
