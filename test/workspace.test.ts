import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function jsonRequest(
  url: string,
  method: string,
  body?: unknown,
): Promise<{ status: number; data: any }> {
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
  return { status: res.status, data };
}

// ---------------------------------------------------------------------------
// Store-level tests
// ---------------------------------------------------------------------------

test("store: seeded agent roles, CRUD and persistence across reopen", () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-workspace-"));
  const dbPath = join(dir, "workspace.db");
  try {
    const store = new ConversationStore(dbPath);
    const seedAgents = store.listAgents();
    assert.deepEqual(
      seedAgents.map((a) => a.role),
      ["planner", "builder", "researcher", "reviewer"],
    );
    assert.equal(seedAgents[0]!.name, "Planner");
    assert.deepEqual(seedAgents[0]!.permissions, ["read", "plan"]);

    const project = store.createProject("Demo project", "First project");
    assert.equal(project.name, "Demo project");
    const renamed = store.updateProject(project.id, { name: "Renamed project" });
    assert.equal(renamed?.name, "Renamed project");

    const agent = store.createAgent({
      name: "Custom reviewer",
      role: "reviewer",
      description: "Checks things",
      providerId: "deepseek",
      model: "deepseek-reasoner",
      permissions: ["read", "review"],
    });
    assert.equal(agent.role, "reviewer");
    assert.equal(agent.providerId, "deepseek");
    assert.equal(agent.model, "deepseek-reasoner");

    const task = store.createTask({
      title: "Build schema",
      description: "Add tables",
      projectId: project.id,
      agentId: agent.id,
    });
    assert.equal(task.status, "PENDING");
    assert.equal(task.projectName, "Renamed project");
    assert.equal(task.agentName, "Custom reviewer");
    assert.equal(task.history.length, 1);
    assert.equal(task.history[0]!.type, "created");

    const active = store.updateTask(task.id, { status: "ACTIVE" });
    assert.equal(active?.status, "ACTIVE");
    const review = store.updateTask(task.id, { status: "REVIEW" });
    assert.equal(review?.status, "REVIEW");
    const done = store.updateTask(task.id, { status: "COMPLETED" });
    assert.equal(done?.status, "COMPLETED");
    assert.equal(done?.history.length, 4);
    assert.match(done!.history[3]!.message, /REVIEW -> COMPLETED/);
    assert.throws(() => store.updateTask(task.id, { status: "PENDING" }), /Invalid task transition/);

    assert.equal(store.updateAgent(agent.id, { name: "Renamed reviewer" })?.name, "Renamed reviewer");
    assert.equal(store.updateAgent(agent.id, { permissions: ["read"] })?.permissions.length, 1);

    const memory = store.createMemory({
      title: "Endpoint note",
      content: "Local server runs on port 8080",
      tags: ["local", "qwen"],
      source: "README",
      projectId: project.id,
    });
    assert.deepEqual(memory.tags, ["local", "qwen"]);
    assert.equal(store.listMemories({ q: "8080" }).length, 1);
    assert.equal(store.listMemories({ q: "nothing-matches" }).length, 0);
    assert.equal(store.listMemories({ tag: "QWEN" }).length, 1);
    assert.equal(store.listMemories({ tag: "other" }).length, 0);
    assert.equal(store.listMemories({ projectId: project.id }).length, 1);
    assert.equal(
      store.updateMemory(memory.id, { content: "Updated content", tags: ["local"] })?.content,
      "Updated content",
    );

    const note = store.createInbox("approval", "Task needs review", "Please approve");
    assert.equal(store.unreadInboxCount(), 1);
    assert.equal(store.markInboxRead(note.id)?.read, true);
    assert.equal(store.unreadInboxCount(), 0);
    const note2 = store.createInbox("system", "System event");
    assert.equal(store.markAllInboxRead(), 1);
    assert.equal(store.deleteInbox(note2.id), true);
    assert.equal(store.listInbox().length, 1);

    store.syncProviderConfigs(
      loadConfig({
        LOCAL_BASE_URL: "http://127.0.0.1:8080/v1",
        DEEPSEEK_API_KEY: "super-secret-value",
      }).providers,
    );
    const configs = store.listProviderConfigs();
    const deepseekConfig = configs.find((c) => c.id === "deepseek");
    assert.ok(deepseekConfig);
    assert.equal(deepseekConfig.requiresApiKey, true);
    assert.equal(JSON.stringify(configs).includes("super-secret-value"), false);
    assert.equal("apiKey" in deepseekConfig, false);

    store.close();

    // Reopen from disk and verify everything survived.
    const reopened = new ConversationStore(dbPath);
    try {
      assert.equal(reopened.listProjects()[0]!.name, "Renamed project");
      assert.equal(reopened.getTask(task.id)?.status, "COMPLETED");
      assert.equal(reopened.getAgent(agent.id)?.name, "Renamed reviewer");
      assert.equal(reopened.getMemory(memory.id)?.content, "Updated content");
      assert.equal(reopened.listInbox().length, 1);
      assert.equal(reopened.listProviderConfigs().length, 4);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("store: usage summary, errors, export and SQLite backup", () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-usage-"));
  const dbPath = join(dir, "data.db");
  try {
    const store = new ConversationStore(dbPath);
    store.recordUsage({
      provider: "local-qwen",
      model: "qwen-test",
      source: "chat",
      promptTokens: 10,
      completionTokens: 5,
      estimatedCostUsd: 0.001,
    });
    store.recordUsage({
      provider: "local-qwen",
      model: "qwen-test",
      source: "chat",
      promptTokens: 4,
      completionTokens: 1,
      estimatedCostUsd: 0.0005,
    });
    store.recordUsage({
      provider: "deepseek",
      model: "deepseek-chat",
      source: "chat",
      promptTokens: null,
      completionTokens: null,
      estimatedCostUsd: null,
    });
    const summary = store.usageSummary();
    assert.equal(summary.requests, 3);
    assert.equal(summary.promptTokens, 14);
    assert.equal(summary.completionTokens, 6);
    assert.equal(summary.totalTokens, 20);
    assert.equal(summary.pricedRequests, 2);
    assert.ok(Math.abs((summary.estimatedCostUsd ?? 0) - 0.0015) < 1e-9);
    assert.equal(summary.byModel.length, 2);
    const local = summary.byModel.find((m) => m.model === "qwen-test")!;
    assert.equal(local.requests, 2);
    assert.equal(local.totalTokens, 20);
    const ds = summary.byModel.find((m) => m.model === "deepseek-chat")!;
    assert.equal(ds.estimatedCostUsd, null);
    assert.equal(ds.totalTokens, 0);

    store.recordError("deepseek", 401, "rejected key");
    assert.equal(store.errorCount(), 1);
    assert.equal(store.listErrors()[0]!.status, 401);

    const backupPath = join(dir, "backup", "snapshot.db");
    store.backupTo(backupPath);
    assert.equal(existsSync(backupPath), true);
    const header = readFileSync(backupPath).subarray(0, 15).toString("utf8");
    assert.equal(header, "SQLite format 3");

    const exported = store.exportData();
    assert.equal((exported.usageEvents as unknown[]).length, 3);
    assert.equal((exported.errors as unknown[]).length, 1);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// HTTP API integration test
// ---------------------------------------------------------------------------

test("API: mission control workspace CRUD, inbox events, usage/cost, export/backup", async () => {
  const upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "fake-qwen" }] }));
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const last = body.messages?.[body.messages.length - 1]?.content ?? "";
      if (last.includes("trigger-error")) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "simulated failure" } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          model: "fake-qwen",
          choices: [{ message: { content: "Real reply from fake upstream" } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
      );
    });
  });
  const upstreamPort = await listen(upstream);
  const config = loadConfig({
    LOCAL_BASE_URL: `http://127.0.0.1:${upstreamPort}/v1`,
    LOCAL_MODEL: "fake-qwen",
    DEEPSEEK_API_KEY: "super-secret-key-123",
    MODEL_PRICING: '{"fake-qwen":{"inputPer1M":1,"outputPer1M":2}}',
    DEFAULT_PROVIDER: "local-qwen",
  });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;

  try {
    // Dashboard initial state (no fake activity)
    const dash0 = await jsonRequest(`${base}/api/dashboard`, "GET");
    assert.equal(dash0.status, 200);
    assert.equal(dash0.data.app, "ZenAgentic");
    assert.equal(dash0.data.counts.projects, 0);
    assert.equal(dash0.data.counts.tasks, 0);
    assert.equal(dash0.data.counts.agents, 4);
    assert.equal(dash0.data.counts.conversations, 0);
    assert.equal(dash0.data.counts.memories, 0);
    assert.equal(dash0.data.usage.requests, 0);
    assert.equal(dash0.data.usage.estimatedCostUsd, null);
    assert.deepEqual(dash0.data.usage.pricingModels, ["fake-qwen"]);
    assert.equal(dash0.data.providers.length, 4);

    // --- Projects ---
    const p1 = await jsonRequest(`${base}/api/projects`, "POST", {
      name: "Alpha",
      description: "First project",
    });
    assert.equal(p1.status, 201);
    assert.equal(p1.data.name, "Alpha");
    const patchP1 = await jsonRequest(`${base}/api/projects/${p1.data.id}`, "PATCH", {
      name: "Alpha Renamed",
      description: "Updated description",
    });
    assert.equal(patchP1.status, 200);
    assert.equal(patchP1.data.name, "Alpha Renamed");
    assert.equal(
      (await jsonRequest(`${base}/api/projects`, "POST", { name: "   " })).status,
      400,
    );

    // --- Agents ---
    const agents = await jsonRequest(`${base}/api/agents`, "GET");
    assert.equal(agents.data.agents.length, 4);
    const planner = agents.data.agents.find((a: any) => a.role === "planner");
    assert.equal(planner.effectiveModel, "fake-qwen");
    const customAgent = await jsonRequest(`${base}/api/agents`, "POST", {
      name: "Cloud Reviewer",
      role: "reviewer",
      description: "Reviews with DeepSeek",
      providerId: "deepseek",
      model: "",
      permissions: ["read", "review"],
    });
    assert.equal(customAgent.status, 201);
    assert.equal(customAgent.data.providerLabel, "DeepSeek");
    assert.equal(customAgent.data.effectiveModel, "deepseek-chat");
    assert.equal(
      (await jsonRequest(`${base}/api/agents`, "POST", { name: "Bad", role: "boss" })).status,
      400,
    );
    assert.equal(
      (
        await jsonRequest(`${base}/api/agents`, "POST", {
          name: "Bad provider",
          role: "builder",
          providerId: "nope",
        })
      ).status,
      400,
    );
    const patchedAgent = await jsonRequest(`${base}/api/agents/${customAgent.data.id}`, "PATCH", {
      name: "Cloud Reviewer 2",
      permissions: ["read"],
    });
    assert.equal(patchedAgent.status, 200);
    assert.equal(patchedAgent.data.name, "Cloud Reviewer 2");
    assert.deepEqual(patchedAgent.data.permissions, ["read"]);

    // --- Tasks + lifecycle + inbox ---
    const t1 = await jsonRequest(`${base}/api/tasks`, "POST", {
      title: "Task one",
      description: "Details",
      projectId: p1.data.id,
      agentId: customAgent.data.id,
    });
    assert.equal(t1.status, 201);
    assert.equal(t1.data.status, "PENDING");
    assert.equal(t1.data.projectName, "Alpha Renamed");
    assert.equal(t1.data.agentName, "Cloud Reviewer 2");
    const taskId = t1.data.id;

    // invalid transition PENDING -> COMPLETED
    assert.equal(
      (await jsonRequest(`${base}/api/tasks/${taskId}`, "PATCH", { status: "COMPLETED" })).status,
      400,
    );
    assert.equal(
      (await jsonRequest(`${base}/api/tasks/${taskId}`, "PATCH", { status: "ACTIVE" })).data.status,
      "ACTIVE",
    );
    assert.equal(
      (await jsonRequest(`${base}/api/tasks/${taskId}`, "PATCH", { status: "REVIEW" })).data.status,
      "REVIEW",
    );
    // REVIEW creates an approval inbox entry
    let inbox = await jsonRequest(`${base}/api/inbox`, "GET");
    const approval = inbox.data.notifications.find((n: any) => n.type === "approval");
    assert.ok(approval);
    assert.equal(approval.read, false);
    assert.equal(inbox.data.unreadCount, 1);

    const completed = await jsonRequest(`${base}/api/tasks/${taskId}`, "PATCH", {
      status: "COMPLETED",
    });
    assert.equal(completed.data.status, "COMPLETED");
    assert.equal(completed.data.history.length, 4);
    inbox = await jsonRequest(`${base}/api/inbox`, "GET");
    assert.equal(inbox.data.unreadCount, 2);
    assert.ok(inbox.data.notifications.some((n: any) => n.type === "task_completed"));
    assert.equal(
      (await jsonRequest(`${base}/api/tasks/${taskId}`, "PATCH", { status: "REVIEW" })).status,
      400,
    );

    // Failed task creates task_failed inbox entry
    const t2 = await jsonRequest(`${base}/api/tasks`, "POST", {
      title: "Task two",
      projectId: p1.data.id,
    });
    await jsonRequest(`${base}/api/tasks/${t2.data.id}`, "PATCH", { status: "ACTIVE" });
    const failed = await jsonRequest(`${base}/api/tasks/${t2.data.id}`, "PATCH", {
      status: "FAILED",
    });
    assert.equal(failed.data.status, "FAILED");
    inbox = await jsonRequest(`${base}/api/inbox`, "GET");
    assert.equal(inbox.data.unreadCount, 3);
    assert.ok(inbox.data.notifications.some((n: any) => n.type === "task_failed"));

    // Task list filter
    const taskList = await jsonRequest(`${base}/api/tasks?projectId=${p1.data.id}`, "GET");
    assert.equal(taskList.data.tasks.length, 2);
    assert.equal((await jsonRequest(`${base}/api/tasks?status=BOGUS`, "GET")).status, 400);

    // --- Inbox read/delete ---
    const noteToRead = inbox.data.notifications[0];
    const readRes = await jsonRequest(`${base}/api/inbox/${noteToRead.id}`, "PATCH", { read: true });
    assert.equal(readRes.status, 200);
    assert.equal(readRes.data.read, true);
    assert.equal(
      (await jsonRequest(`${base}/api/inbox/${noteToRead.id}`, "PATCH", { read: false })).status,
      400,
    );
    const readAll = await jsonRequest(`${base}/api/inbox/read-all`, "POST");
    assert.equal(readAll.data.updated, 2);

    // --- Memory ---
    const mem1 = await jsonRequest(`${base}/api/memories`, "POST", {
      title: "Project architecture",
      content: "Uses Node built-in http and sqlite",
      tags: ["architecture", "local"],
      source: "CONTINUATION.md",
      projectId: p1.data.id,
    });
    assert.equal(mem1.status, 201);
    assert.equal(mem1.data.projectName, "Alpha Renamed");
    assert.equal(
      (await jsonRequest(`${base}/api/memories`, "POST", { title: "No content" })).status,
      400,
    );
    await jsonRequest(`${base}/api/memories`, "POST", {
      title: "Global note",
      content: "Remember to run npm test",
      tags: ["workflow"],
      source: "manual",
    });
    assert.equal((await jsonRequest(`${base}/api/memories?q=sqlite`, "GET")).data.memories.length, 1);
    assert.equal(
      (await jsonRequest(`${base}/api/memories?tag=workflow`, "GET")).data.memories.length,
      1,
    );
    assert.equal(
      (await jsonRequest(`${base}/api/memories?projectId=${p1.data.id}`, "GET")).data.memories
        .length,
      1,
    );
    const patchedMem = await jsonRequest(`${base}/api/memories/${mem1.data.id}`, "PATCH", {
      content: "Updated architecture note",
      tags: ["architecture"],
    });
    assert.equal(patchedMem.data.content, "Updated architecture note");
    assert.deepEqual(patchedMem.data.tags, ["architecture"]);

    // --- Chat + usage + cost estimate ---
    const chat = await jsonRequest(`${base}/api/chat`, "POST", {
      provider: "local-qwen",
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(chat.status, 200);
    assert.equal(chat.data.reply, "Real reply from fake upstream");
    assert.equal(chat.data.usage.promptTokens, 10);
    assert.equal(chat.data.usage.completionTokens, 5);
    assert.equal(chat.data.usage.totalTokens, 15);
    // Stateless chat behavior preserved: no conversationId unless requested.
    assert.equal("conversationId" in chat.data, false);

    const usage = await jsonRequest(`${base}/api/usage`, "GET");
    assert.equal(usage.data.requests, 1);
    assert.equal(usage.data.totalTokens, 15);
    assert.ok(Math.abs(usage.data.estimatedCostUsd - 0.00002) < 1e-12);
    assert.equal(usage.data.byModel[0].model, "fake-qwen");

    // --- Failing chat records error + inbox entry (no secret leaked) ---
    const failedChat = await jsonRequest(`${base}/api/chat`, "POST", {
      provider: "local-qwen",
      messages: [{ role: "user", content: "please trigger-error" }],
    });
    assert.equal(failedChat.status, 502);
    const errorsRes = await jsonRequest(`${base}/api/errors`, "GET");
    assert.equal(errorsRes.data.count, 1);
    assert.equal(errorsRes.data.errors[0].provider, "local-qwen");
    assert.match(errorsRes.data.errors[0].message, /simulated failure/);
    inbox = await jsonRequest(`${base}/api/inbox`, "GET");
    assert.ok(inbox.data.notifications.some((n: any) => n.type === "error"));

    // --- Export JSON (no secrets) ---
    const exportRes = await fetch(`${base}/api/export`);
    assert.equal(exportRes.status, 200);
    assert.match(exportRes.headers.get("content-disposition") ?? "", /attachment; filename="zenagentic-export-/);
    const exportText = await exportRes.text();
    assert.equal(exportText.includes("super-secret-key-123"), false);
    const exported = JSON.parse(exportText);
    assert.equal(exported.app, "ZenAgentic");
    assert.equal(exported.data.projects.length, 1);
    assert.equal(exported.data.tasks.length, 2);
    assert.equal(exported.data.memories.length, 2);
    assert.equal(exported.data.agents.length, 5);
    assert.equal(exported.data.usageEvents.length, 1);
    assert.equal(exported.data.errors.length, 1);
    assert.equal(exported.data.providerConfigs.length, 4);
    assert.equal(exported.data.inbox.length, 4);

    // --- SQLite backup download + system inbox entry ---
    const backupRes = await fetch(`${base}/api/backup`);
    assert.equal(backupRes.status, 200);
    assert.match(backupRes.headers.get("content-type") ?? "", /sqlite/);
    assert.match(backupRes.headers.get("content-disposition") ?? "", /zenagentic-backup-.*\.db/);
    const backupBytes = Buffer.from(await backupRes.arrayBuffer());
    assert.equal(backupBytes.subarray(0, 15).toString("utf8"), "SQLite format 3");
    inbox = await jsonRequest(`${base}/api/inbox`, "GET");
    assert.ok(inbox.data.notifications.some((n: any) => n.type === "system"));

    // --- Delete operations ---
    assert.equal((await jsonRequest(`${base}/api/memories/${mem1.data.id}`, "DELETE")).status, 200);
    assert.equal((await jsonRequest(`${base}/api/agents/${customAgent.data.id}`, "DELETE")).status, 200);
    // Agent deletion leaves tasks but clears assignment
    const afterAgentDelete = await jsonRequest(`${base}/api/tasks/${taskId}`, "GET");
    assert.equal(afterAgentDelete.data.agentId, null);
    // Deleting a project cascades its tasks
    assert.equal((await jsonRequest(`${base}/api/projects/${p1.data.id}`, "DELETE")).status, 200);
    assert.equal((await jsonRequest(`${base}/api/tasks/${taskId}`, "GET")).status, 404);
    assert.equal((await jsonRequest(`${base}/api/tasks/${t2.data.id}`, "GET")).status, 404);

    // --- Dashboard aggregates reflect real data ---
    const dash1 = await jsonRequest(`${base}/api/dashboard`, "GET");
    assert.equal(dash1.data.counts.projects, 0);
    assert.equal(dash1.data.counts.tasks, 0);
    assert.equal(dash1.data.counts.memories, 1);
    assert.equal(dash1.data.counts.agents, 4);
    assert.equal(dash1.data.usage.requests, 1);
    assert.equal(dash1.data.errorCount, 1);
    assert.equal(dash1.data.recentConversations.length, 0);
  } finally {
    await close(app);
    await close(upstream);
    store.close();
  }
});
