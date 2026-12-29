import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Role } from "./types.js";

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

const DEFAULT_TITLE = "New conversation";
const MAX_TITLE_LENGTH = 80;

function normalizeTitle(title: string | undefined | null): string {
  const trimmed = (title ?? "").trim();
  return trimmed.length > 0 ? trimmed.slice(0, MAX_TITLE_LENGTH) : DEFAULT_TITLE;
}

/**
 * Lightweight persistent conversation storage backed by Node's built-in
 * node:sqlite (no external dependency; works on Termux, Windows, macOS, Linux).
 */
export class ConversationStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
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
    `);
  }

  close(): void {
    this.db.close();
  }

  createConversation(title?: string | null): Conversation {
    const id = randomUUID();
    const now = new Date().toISOString();
    const finalTitle = normalizeTitle(title);
    this.db
      .prepare(
        "INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
      )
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
      .prepare(
        "SELECT id, title, created_at, updated_at FROM conversations WHERE id = ?",
      )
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
      const userResult = insert.run(
        conversationId,
        "user",
        userContent,
        null,
        null,
        now,
      );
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
}
