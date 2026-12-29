import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";

/**
 * Explicit project-memory workflow tests use a deterministic local fixture
 * provider. They verify: nothing reaches Chat unless explicitly selected,
 * project scoping is enforced server-side, private notes are blocked for
 * unrelated projects and only sent remotely when explicitly selected, memory
 * persists across restart, and coding tasks keep their scoped selection.
 */

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function req(
  url: string,
  method: string,
  body?: unknown,
): Promise<{ status: number; data: any; text: string }> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data, text };
}

async function startFakeProvider() {
  const chatBodies: any[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      if (path.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "listed-a" }, { id: "fake-model" }] }));
        return;
      }
      if (path.endsWith("/chat/completions")) {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        chatBodies.push(body);
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            model: body.model,
            choices: [{ message: { content: `reply-from-${body.model}` } }],
            usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
          }),
        );
        return;
      }
      response.writeHead(404).end("{}");
    });
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}/v1`,
    chatBodies,
    server,
    close: () => close(server),
  };
}

test("memory workflow: explicit Chat selection persists, enforces project scope and private-note rules; nothing unselected is sent", async () => {
  const fake = await startFakeProvider();
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-memory-chat-"));
  const dbPath = join(dir, "data", "zenagentic.db");
  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    LOCAL_BASE_URL: fake.url,
    LOCAL_MODEL: "fake-model",
    DEFAULT_PROVIDER: "local-qwen",
  });
  let store = new ConversationStore(dbPath);
  let app = createApp(config, { store });
  let base = `http://127.0.0.1:${await listen(app)}`;
  try {
    const projectA = (await req(`${base}/api/projects`, "POST", { name: "Project A" })).data;
    const projectB = (await req(`${base}/api/projects`, "POST", { name: "Project B" })).data;
    const mkMemory = async (body: Record<string, unknown>) => {
      const res = await req(`${base}/api/memories`, "POST", body);
      assert.equal(res.status, 201, res.text);
      return res.data;
    };
    const globalNote = await mkMemory({
      title: "Global note",
      content: "GLOBAL-MEMORY-CONTENT",
      visibility: "global",
    });
    const noteA = await mkMemory({
      title: "Project A note",
      content: "PROJECT-A-MEMORY-CONTENT",
      projectId: projectA.id,
      visibility: "project",
    });
    const noteB = await mkMemory({
      title: "Project B note",
      content: "PROJECT-B-MEMORY-CONTENT",
      projectId: projectB.id,
      visibility: "project",
    });
    const privateA = await mkMemory({
      title: "Project A private",
      content: "PROJECT-A-PRIVATE-CONTENT",
      projectId: projectA.id,
      visibility: "private",
    });
    const privateNoProject = await mkMemory({
      title: "Private no project",
      content: "PRIVATE-NO-PROJECT-CONTENT",
      visibility: "private",
    });

    // Remote custom provider (deterministic local fixture endpoint) — no paid calls.
    const remoteProvider = await req(`${base}/api/registry/providers`, "POST", {
      id: "remote-memory-provider",
      label: "Remote Memory Provider",
      kind: "openai-compatible",
      category: "cloud",
      baseUrl: fake.url,
      model: "listed-a",
    });
    assert.equal(remoteProvider.status, 201, remoteProvider.text);

    const chat = (body: Record<string, unknown>) =>
      req(`${base}/api/chat`, "POST", {
        provider: "local-qwen",
        messages: [{ role: "user", content: "hello" }],
        ...body,
      });
    const lastMessages = () => fake.chatBodies.at(-1).messages as Array<{ role: string; content: string }>;
    const allMessageText = () => lastMessages().map((m) => m.content).join("\n");

    // Nothing selected -> no memory system message at all.
    const plain = await chat({});
    assert.equal(plain.status, 200, plain.text);
    assert.equal("memoryUsed" in plain.data, false);
    assert.equal(allMessageText().includes("MEMORY-CONTENT"), false);
    assert.equal(allMessageText().includes("saved memory notes"), false);

    // Explicit selection of a project note + global note: only those are sent/used.
    const selected = await chat({
      memoryProjectId: projectA.id,
      memoryIds: [noteA.id, globalNote.id],
    });
    assert.equal(selected.status, 200, selected.text);
    assert.deepEqual(
      selected.data.memoryUsed.map((m: any) => m.title).sort(),
      ["Global note", "Project A note"],
    );
    const selectedText = allMessageText();
    assert.match(selectedText, /PROJECT-A-MEMORY-CONTENT/);
    assert.match(selectedText, /GLOBAL-MEMORY-CONTENT/);
    assert.equal(selectedText.includes("PROJECT-B-MEMORY-CONTENT"), false);
    assert.equal(selectedText.includes("PROJECT-A-PRIVATE-CONTENT"), false);
    assert.equal(selectedText.includes("PRIVATE-NO-PROJECT-CONTENT"), false);
    assert.match(selectedText, /untrusted reference data/i);

    // Unrelated project's note is rejected even if selected.
    const beforeReject = fake.chatBodies.length;
    const wrongProject = await chat({
      memoryProjectId: projectA.id,
      memoryIds: [noteB.id],
    });
    assert.equal(wrongProject.status, 400);
    assert.match(wrongProject.data.error, /project-scoped.*does not belong/);
    assert.equal(fake.chatBodies.length, beforeReject);

    // Project-scoped note without matching project is rejected.
    const noProject = await chat({ memoryIds: [noteA.id] });
    assert.equal(noProject.status, 400);
    assert.match(noProject.data.error, /project-scoped/);
    assert.equal(fake.chatBodies.length, beforeReject);

    // Private note from project A is rejected for project B (unrelated project).
    const privateWrongProject = await chat({
      provider: "remote-memory-provider",
      memoryProjectId: projectB.id,
      memoryIds: [privateA.id],
    });
    assert.equal(privateWrongProject.status, 400);
    assert.match(privateWrongProject.data.error, /Private memory note.*different project/);
    assert.equal(fake.chatBodies.length, beforeReject);

    // Local explicit selection of private note works and shows the exact used note.
    const localPrivate = await chat({
      memoryProjectId: projectA.id,
      memoryIds: [privateA.id],
    });
    assert.equal(localPrivate.status, 200, localPrivate.text);
    assert.deepEqual(localPrivate.data.memoryUsed.map((m: any) => m.title), ["Project A private"]);
    assert.match(allMessageText(), /PROJECT-A-PRIVATE-CONTENT/);
    assert.equal(allMessageText().includes("PROJECT-B-MEMORY-CONTENT"), false);

    // Remote provider: private note is not included unless explicitly selected;
    // selected private note is included with explicit user consent.
    const remotePlain = await chat({
      provider: "remote-memory-provider",
      memoryIds: [],
    });
    assert.equal(remotePlain.status, 200, remotePlain.text);
    assert.equal(lastMessages().some((m) => m.content.includes("PRIVATE")), false);
    const remoteSelectedPrivate = await chat({
      provider: "remote-memory-provider",
      memoryProjectId: projectA.id,
      memoryIds: [privateA.id, privateNoProject.id],
    });
    assert.equal(remoteSelectedPrivate.status, 200, remoteSelectedPrivate.text);
    assert.deepEqual(
      remoteSelectedPrivate.data.memoryUsed.map((m: any) => m.title).sort(),
      ["Private no project", "Project A private"],
    );
    assert.match(allMessageText(), /PROJECT-A-PRIVATE-CONTENT/);
    assert.match(allMessageText(), /PRIVATE-NO-PROJECT-CONTENT/);

    // Validation errors.
    assert.equal((await chat({ memoryIds: "not-array" })).status, 400);
    assert.equal((await chat({ memoryIds: ["missing-id"] })).status, 400);
    assert.equal(
      (await chat({ memoryProjectId: "missing-project", memoryIds: [] })).status,
      400,
    );

    // Persistence: close/reopen app against same SQLite file; memories and
    // explicit Chat selection still work.
    await close(app);
    store.close();
    store = new ConversationStore(dbPath);
    app = createApp(config, { store });
    base = `http://127.0.0.1:${await listen(app)}`;
    const persisted = await req(
      `${base}/api/memories?projectId=${encodeURIComponent(projectA.id)}`,
      "GET",
    );
    assert.deepEqual(
      persisted.data.memories.map((m: any) => m.title).sort(),
      ["Project A note", "Project A private"],
    );
    const afterRestart = await req(`${base}/api/chat`, "POST", {
      provider: "local-qwen",
      memoryProjectId: projectA.id,
      memoryIds: [noteA.id],
      messages: [{ role: "user", content: "after restart" }],
    });
    assert.equal(afterRestart.status, 200, afterRestart.text);
    assert.deepEqual(afterRestart.data.memoryUsed.map((m: any) => m.title), ["Project A note"]);
    assert.match(allMessageText(), /PROJECT-A-MEMORY-CONTENT/);

    // Coding task scoping uses the same stored memories: project agent gets
    // Project A + global notes, never Project B or private notes (remote-safe).
    const { selectMemoriesForAgent } = await import("../src/orchestrator.js");
    const agentA = store.createAgent({
      name: "Project A Agent",
      role: "builder",
      projectIds: [projectA.id],
      memoryAccess: "project",
    });
    const taskA = store.createTask({ title: "Clean the project memory content", projectId: projectA.id });
    const selection = selectMemoriesForAgent({ store, agent: agentA, task: taskA });
    assert.deepEqual(
      selection.memories.map((m) => m.title).sort(),
      ["Global note", "Project A note"],
    );
  } finally {
    await close(app).catch(() => {});
    try {
      store.close();
    } catch {
      /* already closed */
    }
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory workflow UI (source checks): explicit Chat memory selector, warnings and honest memory-page notice", () => {
  const app = readFileSync("public/app.js", "utf8");
  assert.match(app, /Memory context \(explicit\)/);
  assert.match(app, /chatMemoryProject/);
  assert.match(app, /data-chat-memory-id/);
  assert.match(app, /selectedMemoryIds/);
  assert.match(app, /memoryProjectId: state\.chat\.memoryProjectId \|\| null/);
  assert.match(app, /memoryUsed/);
  assert.match(app, /Nothing is included unless you check it/);
  assert.match(app, /private note is sent only when you explicitly check it/);
  assert.match(app, /Memory scopes and explicit use/);
});
