import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

export interface Memory {
  id: string;
  title: string;
  content: string;
  tags: string[];
  source: string;
  projectId: string | null;
  projectName: string | null;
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
}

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
        recorded_cost_usd REAL NOT NULL DEFAULT 0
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

    this.seedDefaultAgents();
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

  private seedDefaultAgents(): void {
    const seeded = this.db.prepare("SELECT value FROM meta WHERE key = 'agents_seeded'").get();
    if (seeded) return;
    const existing = this.db.prepare("SELECT COUNT(*) AS n FROM agents").get() as { n: number };
    if (Number(existing.n) === 0) {
      const defaults: Array<{
        name: string;
        role: AgentRole;
        description: string;
        permissions: string[];
      }> = [
        {
          name: "Planner",
          role: "planner",
          description: "Breaks objectives into concrete, ordered tasks.",
          permissions: ["read", "plan"],
        },
        {
          name: "Builder",
          role: "builder",
          description: "Implements approved changes in the workspace.",
          permissions: ["read", "edit"],
        },
        {
          name: "Researcher",
          role: "researcher",
          description: "Investigates files, code and documentation.",
          permissions: ["read", "search"],
        },
        {
          name: "Reviewer",
          role: "reviewer",
          description: "Checks completed work and identifies problems.",
          permissions: ["read", "review"],
        },
      ];
      for (const def of defaults) {
        this.createAgent({
          name: def.name,
          role: def.role,
          description: def.description,
          permissions: def.permissions,
        });
      }
    }
    this.db.prepare("INSERT INTO meta (key, value) VALUES ('agents_seeded', '1')").run();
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
    name: string;
    role: AgentRole;
    description?: string;
    providerId?: string;
    model?: string;
    permissions?: string[];
  }): Agent {
    const id = randomUUID();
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
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private static MEMORY_SELECT = `
    SELECT m.id, m.title, m.content, m.tags, m.source, m.project_id, p.name AS project_name,
           m.created_at, m.updated_at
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
  }): Memory {
    if (input.projectId) {
      if (!this.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(input.projectId)) {
        throw new Error(`Unknown project: ${input.projectId}`);
      }
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO memories (id, title, content, tags, source, project_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.title,
        input.content,
        JSON.stringify(input.tags ?? []),
        input.source ?? "",
        input.projectId ?? null,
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
        `UPDATE memories SET title = ?, content = ?, tags = ?, source = ?, project_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.title ?? existing.title,
        changes.content ?? existing.content,
        JSON.stringify(changes.tags ?? existing.tags),
        changes.source ?? existing.source,
        changes.projectId !== undefined ? changes.projectId : existing.projectId,
        now,
        id,
      );
    return this.getMemory(id);
  }

  deleteMemory(id: string): boolean {
    const result = this.db.prepare("DELETE FROM memories WHERE id = ?").run(id);
    return Number(result.changes) > 0;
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
      `INSERT INTO provider_configs (id, label, kind, base_url, model, requires_api_key, enabled, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)
       ON CONFLICT(id) DO UPDATE SET
         label = excluded.label,
         kind = excluded.kind,
         base_url = excluded.base_url,
         model = excluded.model,
         requires_api_key = excluded.requires_api_key,
         updated_at = excluded.updated_at`,
    );
    for (const p of providers) {
      stmt.run(p.id, p.label, p.kind, p.baseUrl, p.model, p.requiresApiKey ? 1 : 0, now);
    }
  }

  listProviderConfigs(): ProviderConfigRecord[] {
    const rows = this.db
      .prepare("SELECT id, label, kind, base_url, model, requires_api_key, enabled, updated_at FROM provider_configs ORDER BY id")
      .all() as Array<{
      id: string;
      label: string;
      kind: ProviderKind;
      base_url: string;
      model: string;
      requires_api_key: number;
      enabled: number;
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
      updatedAt: r.updated_at,
    }));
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
  }): CodingSessionRecord {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO coding_sessions (id, title, directory, agent, provider_id, model_id, status, latest_prompt, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      );
    return this.getCodingSession(input.id)!;
  }

  getCodingSession(id: string): CodingSessionRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, title, directory, agent, provider_id, model_id, status, latest_prompt, created_at, updated_at,
                recorded_input_tokens, recorded_output_tokens, recorded_cost_usd
         FROM coding_sessions WHERE id = ?`,
      )
      .get(id) as Parameters<ConversationStore["mapCodingSession"]>[0] | undefined;
    return row ? this.mapCodingSession(row) : null;
  }

  listCodingSessions(): CodingSessionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, title, directory, agent, provider_id, model_id, status, latest_prompt, created_at, updated_at,
                recorded_input_tokens, recorded_output_tokens, recorded_cost_usd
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
    },
  ): CodingSessionRecord | null {
    const existing = this.getCodingSession(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE coding_sessions
         SET title = ?, status = ?, latest_prompt = ?, agent = ?, provider_id = ?, model_id = ?,
             recorded_input_tokens = ?, recorded_output_tokens = ?, recorded_cost_usd = ?, updated_at = ?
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

  exportData(): Record<string, unknown> {
    return {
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
