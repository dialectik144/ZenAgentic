import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationStore } from "../src/store.js";

test("ConversationStore creates, lists, appends and reads conversations", () => {
  const store = new ConversationStore(":memory:");
  try {
    const c1 = store.createConversation("First chat");
    assert.equal(c1.title, "First chat");
    assert.equal(c1.messageCount, 0);
    assert.deepEqual(c1.messages, []);

    const turn = store.appendTurn(c1.id, "Hello", "Hi there", "local-qwen", "qwen-test");
    assert.ok(turn.userMessageId > 0);
    assert.ok(turn.assistantMessageId > turn.userMessageId);

    const loaded = store.getConversation(c1.id);
    assert.ok(loaded);
    assert.equal(loaded.messageCount, 2);
    assert.deepEqual(
      loaded.messages.map((m) => [m.role, m.content, m.provider, m.model]),
      [
        ["user", "Hello", null, null],
        ["assistant", "Hi there", "local-qwen", "qwen-test"],
      ],
    );

    const c2 = store.createConversation();
    assert.equal(c2.title, "New conversation");
    // Default title is replaced by the first user message.
    store.appendTurn(c2.id, "What is 2+2?", "4", "deepseek", "deepseek-chat");
    assert.equal(store.getConversation(c2.id)?.title, "What is 2+2?");

    const list = store.listConversations();
    assert.equal(list.length, 2);
    assert.equal(list[0]!.id, c2.id, "most recently updated first");
    assert.equal(list[0]!.messageCount, 2);

    assert.equal(store.deleteConversation(c1.id), true);
    assert.equal(store.getConversation(c1.id), null);
    assert.equal(store.deleteConversation(c1.id), false);
    assert.equal(store.listConversations().length, 1);
  } finally {
    store.close();
  }
});

test("ConversationStore persists data across reopen on disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-store-"));
  const dbPath = join(dir, "nested", "test.db");
  try {
    const first = new ConversationStore(dbPath);
    const created = first.createConversation("Persistent chat");
    first.appendTurn(created.id, "Saved question", "Saved answer", "local-qwen", "qwen-test");
    first.close();

    const second = new ConversationStore(dbPath);
    try {
      const loaded = second.getConversation(created.id);
      assert.ok(loaded);
      assert.equal(loaded.title, "Persistent chat");
      assert.equal(loaded.messages.length, 2);
      assert.equal(loaded.messages[0]!.content, "Saved question");
      assert.equal(loaded.messages[1]!.content, "Saved answer");
    } finally {
      second.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("appendTurn throws for unknown conversation and rolls back", () => {
  const store = new ConversationStore(":memory:");
  try {
    assert.throws(
      () => store.appendTurn("does-not-exist", "q", "a", "p", "m"),
      /Unknown conversation/,
    );
    assert.equal(store.listConversations().length, 0);
  } finally {
    store.close();
  }
});

test("listConversations orders deterministically when updated_at and created_at tie", () => {
  const store = new ConversationStore(":memory:");
  try {
    const c1 = store.createConversation("First tied");
    const c2 = store.createConversation("Second tied");
    const tiedTs = "2026-12-29T12:00:00.000Z";
    const db = (store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).db;
    db.prepare("UPDATE conversations SET created_at = ?, updated_at = ? WHERE id IN (?, ?)").run(
      tiedTs,
      tiedTs,
      c1.id,
      c2.id,
    );
    const list = store.listConversations();
    assert.equal(list.length, 2);
    assert.equal(list[0]!.id, c2.id, "later-inserted row wins on timestamp tie");
    assert.equal(list[1]!.id, c1.id);
  } finally {
    store.close();
  }
});
