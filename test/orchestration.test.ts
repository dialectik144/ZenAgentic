import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

// ---------------------------------------------------------------------------
// Minimal fake OpenCode v2 service
// ---------------------------------------------------------------------------

function createMinimalOpenCode(password: string) {
  const expectedAuth = "Basic " + Buffer.from(`opencode:${password}`).toString("base64");
  let n = 0;
  const sessions = new Map<string, any>();
  const running = new Set<string>();
  const permissions = new Map<string, any[]>();
  const messages = new Map<string, any[]>();
  const createBodies: any[] = [];
  const interrupts: string[] = [];

  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      if (request.headers.authorization !== expectedAuth) {
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ _tag: "UnauthorizedError", message: "Authentication required" }));
        return;
      }
      const url = new URL(request.url ?? "/", "http://localhost");
      const path = url.pathname;
      const method = request.method ?? "GET";
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) : {};
      const send = (status: number, payload?: unknown) => {
        if (status === 204) {
          response.writeHead(204);
          response.end();
          return;
        }
        response.writeHead(status, { "content-type": "application/json" });
        response.end(payload === undefined ? "" : JSON.stringify(payload));
      };

      if (method === "GET" && path === "/api/info") {
        send(200, { version: "2.7.0", pid: process.pid });
        return;
      }
      if (method === "GET" && path === "/api/project") {
        send(200, []);
        return;
      }
      if (method === "GET" && path === "/api/agent") {
        send(200, {
          location: { directory: url.searchParams.get("location[directory]") },
          data: [{ id: "build", name: "Build", mode: "primary", hidden: false, description: "Builder" }],
        });
        return;
      }
      if (method === "GET" && path === "/api/model") {
        send(200, {
          location: { directory: url.searchParams.get("location[directory]") },
          data: [
            {
              id: "free-model",
              modelID: "free-model",
              providerID: "opencode",
              name: "Free Model",
              type: "chat",
              enabled: true,
              cost: [{ input: 0, output: 0 }],
            },
          ],
        });
        return;
      }
      if (method === "GET" && path === "/api/model/default") {
        send(200, {
          location: { directory: url.searchParams.get("location[directory]") },
          data: { id: "free-model", providerID: "opencode", name: "Free Model" },
        });
        return;
      }
      if (method === "GET" && path === "/api/provider") {
        send(200, {
          location: { directory: url.searchParams.get("location[directory]") },
          data: [{ id: "opencode", name: "OpenCode" }],
        });
        return;
      }
      if (method === "GET" && path === "/api/session/active") {
        const data: Record<string, { type: string }> = {};
        for (const id of running) data[id] = { type: "running" };
        send(200, { data });
        return;
      }
      if (method === "POST" && path === "/api/session") {
        createBodies.push(body);
        n += 1;
        const id = `ses_orch_${n}`;
        sessions.set(id, {
          id,
          title: body.title ?? "",
          agent: body.agent,
          model: body.model,
          outcome: undefined,
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: Date.now(), updated: Date.now() },
        });
        permissions.set(id, []);
        messages.set(id, []);
        send(200, { data: sessions.get(id) });
        return;
      }
      const msgMatch = /^\/api\/session\/([^/]+)\/message$/.exec(path);
      if (method === "GET" && msgMatch) {
        send(200, { data: messages.get(msgMatch[1]!) ?? [] });
        return;
      }
      const permMatch = /^\/api\/session\/([^/]+)\/permission$/.exec(path);
      if (method === "GET" && permMatch) {
        send(200, { data: permissions.get(permMatch[1]!) ?? [] });
        return;
      }
      const replyMatch = /^\/api\/session\/([^/]+)\/permission\/([^/]+)\/reply$/.exec(path);
      if (method === "POST" && replyMatch) {
        const sessionID = replyMatch[1]!;
        const requestId = replyMatch[2]!;
        const list = permissions.get(sessionID) ?? [];
        permissions.set(
          sessionID,
          list.filter((p) => p.id !== requestId),
        );
        send(204);
        return;
      }
      const promptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(path);
      if (method === "POST" && promptMatch) {
        const sessionID = promptMatch[1]!;
        const text = String(body.text ?? "");
        const msgs = messages.get(sessionID)!;
        msgs.push({ id: `u${msgs.length + 1}`, type: "user", text, time: { created: Date.now() } });
        if (text.includes("hold")) {
          running.add(sessionID);
          permissions.set(sessionID, [
            {
              id: `per_${sessionID}`,
              sessionID,
              action: "edit",
              resources: ["src/app.js"],
              save: ["*"],
            },
          ]);
        } else {
          msgs.push({
            id: `a${msgs.length + 1}`,
            type: "assistant",
            agent: "build",
            model: { providerID: "opencode", id: "free-model" },
            content: [{ type: "text", text: "ok" }],
            time: { created: Date.now() },
          });
          msgs.push({ id: `i${msgs.length + 1}`, type: "idle", outcome: "succeeded", time: { created: Date.now() } });
          const session = sessions.get(sessionID)!;
          session.outcome = "succeeded";
        }
        send(200, { data: { id: `u${msgs.length}`, sessionID, type: "user" } });
        return;
      }
      const interruptMatch = /^\/api\/session\/([^/]+)\/interrupt$/.exec(path);
      if (method === "POST" && interruptMatch) {
        const sessionID = interruptMatch[1]!;
        interrupts.push(sessionID);
        const wasActive = running.has(sessionID) || (permissions.get(sessionID) ?? []).length > 0;
        if (wasActive) {
          running.delete(sessionID);
          permissions.set(sessionID, []);
          const msgs = messages.get(sessionID)!;
          msgs.push({ id: `i${msgs.length + 1}`, type: "idle", outcome: "interrupted", time: { created: Date.now() } });
          const session = sessions.get(sessionID)!;
          session.outcome = "interrupted";
        }
        send(200, { interrupted: wasActive });
        return;
      }
      const diffMatch = /^\/api\/session\/([^/]+)\/diff$/.exec(path);
      if (method === "GET" && diffMatch) {
        send(200, { data: [] });
        return;
      }
      const sessionMatch = /^\/api\/session\/([^/]+)$/.exec(path);
      if (method === "GET" && sessionMatch) {
        const session = sessions.get(sessionMatch[1]!);
        if (!session) {
          send(404, { _tag: "SessionNotFoundError", message: "Session not found" });
          return;
        }
        send(200, { data: session });
        return;
      }
      send(404, { _tag: "NotFoundError", message: `Not found: ${method} ${path}` });
    });
  });

  return {
    server,
    createBodies,
    interrupts,
    async start() {
      await listen(server);
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
  };
}

// ---------------------------------------------------------------------------
// Store tests
// ---------------------------------------------------------------------------

test("store: registries seed, CRUD, privacy scoping and persistence", () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-orch-store-"));
  const dbPath = join(dir, "data.db");
  try {
    const store = new ConversationStore(dbPath);

    // Seeded registries
    const runtimes = store.listRuntimes();
    assert.deepEqual(
      runtimes.map((r) => r.id).sort(),
      ["runtime-cloud", "runtime-local", "runtime-opencode"],
    );
    const tools = store.listTools();
    assert.equal(tools.length, 13);
    const toolMap = Object.fromEntries(tools.map((t) => [t.name, t]));
    assert.equal(toolMap.read!.permissions.effect, "allow");
    assert.equal(toolMap.edit!.permissions.effect, "ask");
    assert.equal(toolMap.shell!.permissions.approval, "required");
    assert.equal(toolMap.subagent!.enabled, false);
    assert.equal(toolMap.generate_image!.permissions.effect, "deny");
    const settings = store.getOrchestrationSettings();
    assert.equal(settings.maxParallelSessions, 1);
    assert.equal(settings.defaultTimeoutMs, 120000);
    assert.equal(settings.spendingLimitUsd, null);
    const policies = store.listVerificationPolicies();
    assert.equal(policies.length, 1);
    assert.equal(policies[0]!.enabled, false);
    assert.equal(policies[0]!.allowRemoteReview, false);
    assert.equal(store.listRoutingRules().length, 4);
    assert.deepEqual(
      store.listRoutingRules().map((r) => r.taskType).sort(),
      ["coding", "planning", "research", "review"],
    );

    // Provider configs + model sync from config (no secrets stored)
    const config = loadConfig({
      DEEPSEEK_API_KEY: "super-secret-store-key",
      MODEL_PRICING: '{"deepseek-chat":{"inputPer1M":1.5,"outputPer1M":3}}',
    });
    store.syncProviderConfigs(config.providers);
    store.seedModelsFromConfig(config.providers, config.pricing);
    const models = store.listModels();
    assert.equal(models.length, 4);
    const localModel = models.find((m) => m.id === "local-qwen:qwen2.5-7b-instruct")!;
    assert.deepEqual(localModel.tags, ["local", "open-weight"]);
    assert.equal(localModel.enabled, true);
    assert.equal(localModel.runtimeId, "runtime-local");
    const dsModel = models.find((m) => m.id === "deepseek:deepseek-chat")!;
    assert.equal(dsModel.inputPricePer1M, 1.5);
    assert.equal(dsModel.outputPricePer1M, 3);
    assert.equal(JSON.stringify(models).includes("super-secret-store-key"), false);
    assert.equal(JSON.stringify(store.listProviderConfigs()).includes("super-secret-store-key"), false);

    // Provider enable toggle persists
    assert.equal(store.updateProviderConfig("deepseek", { enabled: false })?.enabled, false);

    // Model create/update
    const custom = store.createModel({
      providerId: "local-qwen",
      modelId: "qwen-abliterated",
      label: "Abliterated Qwen",
      tags: ["local", "abliterated"],
      inputPricePer1M: 0,
      outputPricePer1M: 0,
      runtimeId: "runtime-local",
    });
    assert.equal(custom.enabled, true);
    assert.equal(store.updateModel(custom.id, { enabled: false })?.enabled, false);
    assert.equal(store.updateModel(custom.id, { tags: ["local", "abliterated", "open-weight"] })?.tags.length, 3);

    // Runtime create/update/delete
    const gpu = store.createRuntime({
      name: "Rented GPU",
      kind: "self-hosted-gpu",
      address: "https://gpu.example.invalid/v1",
      notes: "Future remote GPU",
    });
    assert.equal(store.updateRuntime(gpu.id, { enabled: false })?.enabled, false);

    // Tool/plugin create/update
    const plugin = store.createTool({
      name: "my_plugin",
      kind: "plugin",
      permissions: { effect: "ask" },
      config: { endpoint: "local" },
      description: "Example plugin",
    });
    assert.equal(plugin.kind, "plugin");
    assert.equal(plugin.enabled, true);
    assert.equal(store.updateTool(plugin.id, { enabled: false })?.enabled, false);
    assert.deepEqual(store.getTool(plugin.id)?.config, { endpoint: "local" });

    // Projects + privacy-scoped memory context
    const pA = store.createProject("Project A");
    const pB = store.createProject("Project B");
    const mGlobal = store.createMemory({
      title: "Global",
      content: "shared",
      visibility: "global",
    });
    const mProjA = store.createMemory({
      title: "A project",
      content: "a",
      projectId: pA.id,
      visibility: "project",
    });
    const mPrivA = store.createMemory({
      title: "A private",
      content: "secret a",
      projectId: pA.id,
      visibility: "private",
    });
    const mPrivGlobal = store.createMemory({
      title: "Private no project",
      content: "secret local",
      visibility: "private",
    });
    const mProjB = store.createMemory({
      title: "B project",
      content: "b",
      projectId: pB.id,
    });
    assert.equal(mProjB.visibility, "project"); // default when projectId is provided
    assert.equal(mGlobal.visibility, "global");
    assert.equal(store.selectMemoryContext({ projectId: pA.id, target: "local" }).length, 4);
    assert.deepEqual(
      store.selectMemoryContext({ projectId: pA.id, target: "remote" }).map((m) => m.title).sort(),
      ["A project", "Global"],
    );
    assert.deepEqual(
      store.selectMemoryContext({ projectId: pB.id, target: "remote" }).map((m) => m.title).sort(),
      ["B project", "Global"],
    );
    assert.equal(
      store.selectMemoryContext({ projectId: pA.id, target: "local" }).some((m) => m.id === mProjB.id),
      false,
    );
    assert.equal(
      store.selectMemoryContext({ projectId: pB.id, target: "remote" }).some((m) => m.id === mPrivA.id),
      false,
    );
    assert.equal(
      store.selectMemoryContext({ projectId: pB.id, target: "local" }).some((m) => m.id === mPrivGlobal.id),
      true,
    );

    // Orchestration settings update
    const updatedSettings = store.updateOrchestrationSettings({
      maxParallelSessions: 3,
      defaultTimeoutMs: 5000,
      spendingLimitUsd: 2.5,
    });
    assert.equal(updatedSettings.maxParallelSessions, 3);
    assert.equal(updatedSettings.defaultTimeoutMs, 5000);
    assert.equal(updatedSettings.spendingLimitUsd, 2.5);

    // Verification policy + routing rule
    const policy = store.createVerificationPolicy({
      name: "Custom",
      trigger: "on_code_change",
      modelRegistryId: custom.id,
      evidenceRequired: true,
      allowRemoteReview: false,
    });
    assert.equal(policy.enabled, false);
    const rule = store.createRoutingRule({
      taskType: "custom-task",
      agentId: store.listAgents()[0]!.id,
      modelRegistryId: custom.id,
    });
    assert.equal(rule.enabled, true);

    // Export includes registries and no secrets
    const exported = store.exportData();
    for (const key of [
      "models",
      "runtimes",
      "tools",
      "verificationPolicies",
      "routingRules",
      "orchestrationSettings",
    ]) {
      assert.ok(key in exported, `export missing ${key}`);
    }
    assert.equal(JSON.stringify(exported).includes("super-secret-store-key"), false);

    store.close();

    // Reopen and confirm persistence (including disabled provider/model)
    const reopened = new ConversationStore(dbPath);
    try {
      assert.equal(reopened.getProviderConfig("deepseek")?.enabled, false);
      assert.equal(reopened.getModel(custom.id)?.enabled, false);
      assert.equal(reopened.listRuntimes().some((r) => r.id === gpu.id), true);
      assert.equal(reopened.getTool(plugin.id)?.enabled, false);
      assert.equal(reopened.getOrchestrationSettings().maxParallelSessions, 3);
      assert.equal(reopened.getOrchestrationSettings().spendingLimitUsd, 2.5);
      assert.equal(reopened.listVerificationPolicies().some((p) => p.id === policy.id), true);
      assert.equal(reopened.listRoutingRules().some((r) => r.id === rule.id), true);
      assert.equal(reopened.getMemory(mPrivA.id)?.visibility, "private");
      assert.equal(reopened.getMemory(mProjB.id)?.visibility, "project");
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// API integration test
// ---------------------------------------------------------------------------

test("API: orchestration registries, limits, tool overlay, memory privacy and coding enforcement", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-orch-api-"));
  const workspaceRoot = join(dir, "workspaces");
  const workspace = join(workspaceRoot, "demo");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "README.md"), "# Demo\n");
  const oldEnv = {
    OPENCODE_SERVICE_FILE: process.env.OPENCODE_SERVICE_FILE,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    HOME: process.env.HOME,
    OPENCODE_SERVER_URL: process.env.OPENCODE_SERVER_URL,
    OPENCODE_PASSWORD: process.env.OPENCODE_PASSWORD,
  };
  process.env.XDG_STATE_HOME = join(dir, "state");
  process.env.HOME = join(dir, "state");
  delete process.env.OPENCODE_SERVER_URL;
  delete process.env.OPENCODE_PASSWORD;

  const ocPassword = "orch-password-123";
  const fakeOc = createMinimalOpenCode(ocPassword);
  const ocUrl = await fakeOc.start();
  const serviceFile = join(dir, "service.json");
  writeFileSync(
    serviceFile,
    JSON.stringify({ url: ocUrl, password: ocPassword, pid: process.pid, version: "2.7.0" }),
  );
  process.env.OPENCODE_SERVICE_FILE = serviceFile;

  const chatUpstream = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      if (request.method === "GET" && request.url === "/v1/models") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "fake-qwen" }] }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          model: "fake-qwen",
          choices: [{ message: { content: "Hello from upstream" } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
      );
    });
  });
  const chatPort = await listen(chatUpstream);

  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    WORKSPACE_ROOTS: workspaceRoot,
    LOCAL_BASE_URL: `http://127.0.0.1:${chatPort}/v1`,
    LOCAL_MODEL: "fake-qwen",
    DEEPSEEK_API_KEY: "super-secret-api-key",
    MODEL_PRICING: '{"fake-qwen":{"inputPer1M":1,"outputPer1M":2}}',
    DEFAULT_PROVIDER: "local-qwen",
  });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;

  try {
    // --- Initial registry snapshot ---
    const reg0 = await req(`${base}/api/registry`, "GET");
    assert.equal(reg0.status, 200);
    assert.equal(reg0.data.providers.length, 4);
    assert.equal(reg0.data.models.length, 4);
    assert.equal(reg0.data.runtimes.length, 3);
    assert.equal(reg0.data.tools.length, 13);
    assert.equal(reg0.data.verificationPolicies.length, 1);
    assert.equal(reg0.data.routingRules.length, 4);
    assert.equal(reg0.data.orchestration.maxParallelSessions, 1);
    assert.equal(reg0.text.includes("super-secret-api-key"), false);
    assert.equal(reg0.text.includes(ocPassword), false);

    const providers0 = await req(`${base}/api/providers`, "GET");
    assert.equal(
      providers0.data.providers.find((p: any) => p.id === "local-qwen").enabled,
      true,
    );

    // --- Provider toggle blocks chat, re-enable restores it ---
    const disableProv = await req(`${base}/api/registry/providers/local-qwen`, "PATCH", {
      enabled: false,
    });
    assert.equal(disableProv.status, 200);
    assert.equal(disableProv.data.enabled, false);
    const blockedChatProv = await req(`${base}/api/chat`, "POST", {
      provider: "local-qwen",
      messages: [{ role: "user", content: "hi" }],
    });
    assert.equal(blockedChatProv.status, 400);
    assert.match(blockedChatProv.data.error, /disabled in the provider registry/);
    assert.equal(
      (await req(`${base}/api/registry/providers/local-qwen`, "PATCH", { enabled: true })).status,
      200,
    );

    // --- Model toggle blocks chat, re-enable restores it ---
    const modelId = "local-qwen:fake-qwen";
    const disableModel = await req(
      `${base}/api/registry/models/${encodeURIComponent(modelId)}`,
      "PATCH",
      { enabled: false },
    );
    assert.equal(disableModel.status, 200);
    assert.equal(disableModel.data.enabled, false);
    const blockedChatModel = await req(`${base}/api/chat`, "POST", {
      provider: "local-qwen",
      messages: [{ role: "user", content: "hi" }],
    });
    assert.equal(blockedChatModel.status, 400);
    assert.match(blockedChatModel.data.error, /disabled in the model registry/);

    // --- Re-enable model ---
    assert.equal(
      (
        await req(`${base}/api/registry/models/${encodeURIComponent(modelId)}`, "PATCH", {
          enabled: true,
        })
      ).data.enabled,
      true,
    );

    // --- Chat works when enabled, records usage/cost ---
    const chatOk = await req(`${base}/api/chat`, "POST", {
      provider: "local-qwen",
      messages: [{ role: "user", content: "hi" }],
    });
    assert.equal(chatOk.status, 200);
    assert.equal(chatOk.data.reply, "Hello from upstream");
    const usage1 = await req(`${base}/api/usage`, "GET");
    assert.equal(usage1.data.requests, 1);
    assert.equal(usage1.data.totalTokens, 15);
    assert.ok(Math.abs(usage1.data.estimatedCostUsd - 0.00002) < 1e-12);

    // --- Model registry CRUD ---
    const newModel = await req(`${base}/api/registry/models`, "POST", {
      providerId: "local-qwen",
      modelId: "qwen-abliterated",
      label: "Abliterated Qwen",
      tags: ["local", "abliterated"],
      inputPricePer1M: 0,
      outputPricePer1M: 0,
      runtimeId: "runtime-local",
    });
    assert.equal(newModel.status, 201);
    assert.equal(newModel.data.modelId, "qwen-abliterated");
    assert.equal(
      (await req(`${base}/api/registry/models`, "POST", { providerId: "nope", modelId: "x" }))
        .status,
      400,
    );
    assert.equal(
      (await req(`${base}/api/registry/models/${newModel.data.id}`, "PATCH", { enabled: false }))
        .data.enabled,
      false,
    );

    // --- Runtime registry CRUD ---
    const runtime = await req(`${base}/api/registry/runtimes`, "POST", {
      name: "Rented GPU",
      kind: "self-hosted-gpu",
      address: "https://gpu.example.invalid/v1",
    });
    assert.equal(runtime.status, 201);
    assert.equal(
      (await req(`${base}/api/registry/runtimes`, "POST", { name: "Bad", kind: "toaster" })).status,
      400,
    );
    assert.equal(
      (await req(`${base}/api/registry/runtimes/${runtime.data.id}`, "PATCH", { enabled: false }))
        .data.enabled,
      false,
    );

    // --- Tools/plugins CRUD ---
    const plugin = await req(`${base}/api/registry/tools`, "POST", {
      name: "my_plugin",
      kind: "plugin",
      permissions: { effect: "ask" },
      config: { endpoint: "local" },
      description: "Example plugin",
    });
    assert.equal(plugin.status, 201);
    assert.equal(plugin.data.kind, "plugin");
    assert.equal(plugin.data.enabled, true);
    assert.equal(
      (await req(`${base}/api/registry/tools`, "POST", { name: "bad", kind: "magic" })).status,
      400,
    );
    assert.equal(
      (await req(`${base}/api/registry/tools/${plugin.data.id}`, "PATCH", { enabled: false })).data
        .enabled,
      false,
    );

    // --- Verification policies: remote consent gate + toggles ---
    const dsModelId = "deepseek:deepseek-chat";
    const remoteNoConsent = await req(
      `${base}/api/registry/verification-policies`,
      "POST",
      { name: "Remote review", modelRegistryId: dsModelId, allowRemoteReview: false },
    );
    assert.equal(remoteNoConsent.status, 400);
    assert.match(remoteNoConsent.data.error, /allowRemoteReview=true/);
    const remoteConsent = await req(
      `${base}/api/registry/verification-policies`,
      "POST",
      { name: "Remote review", modelRegistryId: dsModelId, allowRemoteReview: true },
    );
    assert.equal(remoteConsent.status, 201);
    assert.equal(remoteConsent.data.allowRemoteReview, true);
    const localPolicy = await req(`${base}/api/registry/verification-policies`, "POST", {
      name: "Local review",
      modelRegistryId: modelId,
      allowRemoteReview: false,
    });
    assert.equal(localPolicy.status, 201);
    const togglePolicy = await req(
      `${base}/api/registry/verification-policies/${localPolicy.data.id}`,
      "PATCH",
      { enabled: true },
    );
    assert.equal(togglePolicy.data.enabled, true);
    const patchRemoteNoConsent = await req(
      `${base}/api/registry/verification-policies/${remoteConsent.data.id}`,
      "PATCH",
      { allowRemoteReview: false },
    );
    assert.equal(patchRemoteNoConsent.status, 400);

    // --- Routing rules + resolution ---
    const customRoute = await req(`${base}/api/registry/routing-rules`, "POST", {
      taskType: "custom",
      agentId: (await req(`${base}/api/agents`, "GET")).data.agents[0].id,
      modelRegistryId: newModel.data.id,
    });
    assert.equal(customRoute.status, 201);
    // newModel was disabled above; re-enable it so the route resolves as usable.
    await req(`${base}/api/registry/models/${newModel.data.id}`, "PATCH", { enabled: true });
    const route1 = await req(`${base}/api/routing/resolve?taskType=custom`, "GET");
    assert.equal(route1.data.usable, true);
    assert.equal(route1.data.local, true);
    assert.equal(route1.data.resolvedModelId, "qwen-abliterated");
    // Disabled model makes the route unusable
    await req(`${base}/api/registry/models/${newModel.data.id}`, "PATCH", { enabled: false });
    const route2 = await req(`${base}/api/routing/resolve?taskType=custom`, "GET");
    assert.equal(route2.data.usable, false);
    assert.equal(route2.data.reasons.includes("Model is disabled in the model registry"), true);
    const routeMissing = await req(`${base}/api/routing/resolve?taskType=unknown`, "GET");
    assert.equal(routeMissing.data.usable, false);
    assert.match(routeMissing.data.message, /No enabled routing rule/);

    // --- Memory visibility + context endpoint ---
    const pA = (await req(`${base}/api/projects`, "POST", { name: "Project A" })).data;
    const pB = (await req(`${base}/api/projects`, "POST", { name: "Project B" })).data;
    await req(`${base}/api/memories`, "POST", {
      title: "Global",
      content: "global note",
      visibility: "global",
    });
    await req(`${base}/api/memories`, "POST", {
      title: "A project",
      content: "a note",
      projectId: pA.id,
      visibility: "project",
    });
    await req(`${base}/api/memories`, "POST", {
      title: "A private",
      content: "private note",
      projectId: pA.id,
      visibility: "private",
    });
    await req(`${base}/api/memories`, "POST", {
      title: "B project",
      content: "b note",
      projectId: pB.id,
      visibility: "project",
    });
    assert.equal(
      (
        await req(`${base}/api/memories`, "POST", {
          title: "Bad",
          content: "x",
          visibility: "public",
        })
      ).status,
      400,
    );
    const ctxRemoteA = await req(
      `${base}/api/memories/context?projectId=${pA.id}&target=remote`,
      "GET",
    );
    assert.deepEqual(
      ctxRemoteA.data.memories.map((m: any) => m.title).sort(),
      ["A project", "Global"],
    );
    const ctxLocalA = await req(
      `${base}/api/memories/context?projectId=${pA.id}&target=local`,
      "GET",
    );
    assert.deepEqual(
      ctxLocalA.data.memories.map((m: any) => m.title).sort(),
      ["A private", "A project", "Global"],
    );
    const ctxRemoteB = await req(
      `${base}/api/memories/context?projectId=${pB.id}&target=remote`,
      "GET",
    );
    assert.deepEqual(
      ctxRemoteB.data.memories.map((m: any) => m.title).sort(),
      ["B project", "Global"],
    );
    assert.equal(
      (await req(`${base}/api/memories/context?target=elsewhere`, "GET")).status,
      400,
    );
    // PATCH visibility
    const allMemories = (await req(`${base}/api/memories`, "GET")).data.memories;
    const privateA = allMemories.find((m: any) => m.title === "A private");
    const patchVis = await req(`${base}/api/memories/${privateA.id}`, "PATCH", {
      visibility: "project",
    });
    assert.equal(patchVis.data.visibility, "project");

    // --- Spending limit enforcement ---
    assert.equal(
      (
        await req(`${base}/api/registry/orchestration`, "PATCH", {
          spendingLimitUsd: 0,
        })
      ).data.spendingLimitUsd,
      0,
    );
    const blockedSpend = await req(`${base}/api/chat`, "POST", {
      provider: "local-qwen",
      messages: [{ role: "user", content: "hi" }],
    });
    assert.equal(blockedSpend.status, 402);
    assert.match(blockedSpend.data.error, /Spending limit reached/);
    assert.equal(
      (
        await req(`${base}/api/registry/orchestration`, "PATCH", {
          spendingLimitUsd: null,
        })
      ).data.spendingLimitUsd,
      null,
    );
    assert.equal(
      (
        await req(`${base}/api/registry/orchestration`, "PATCH", {
          maxParallelSessions: 0,
        })
      ).status,
      400,
    );

    // --- Coding agent concurrency limit (real OpenCode-style active map) ---
    const createA = await req(`${base}/api/coding/sessions`, "POST", {
      directory: workspace,
      providerID: "opencode",
      modelId: "free-model",
      agent: "build",
      prompt: "hold please",
    });
    assert.equal(createA.status, 201);
    const sessionA = createA.data.id;
    const blockedConcurrency = await req(`${base}/api/coding/sessions`, "POST", {
      directory: workspace,
      providerID: "opencode",
      modelId: "free-model",
      agent: "build",
      prompt: "hold please",
    });
    assert.equal(blockedConcurrency.status, 429);
    assert.match(blockedConcurrency.data.error, /Concurrency limit reached/);

    // Free the slot by interrupting A
    const interruptA = await req(`${base}/api/coding/sessions/${sessionA}/interrupt`, "POST");
    assert.equal(interruptA.status, 200);
    assert.equal(interruptA.data.interrupted, true);

    // --- Timeout enforcement ---
    assert.equal(
      (
        await req(`${base}/api/registry/orchestration`, "PATCH", {
          defaultTimeoutMs: 100,
        })
      ).data.defaultTimeoutMs,
      100,
    );
    const createTimeout = await req(`${base}/api/coding/sessions`, "POST", {
      directory: workspace,
      providerID: "opencode",
      modelId: "free-model",
      agent: "build",
      prompt: "hold please",
    });
    assert.equal(createTimeout.status, 201);
    assert.equal(createTimeout.data.session.timeoutMs, 100);
    await new Promise((r) => setTimeout(r, 160));
    const timedOut = await req(`${base}/api/coding/sessions/${createTimeout.data.id}`, "GET");
    assert.equal(timedOut.status, 200);
    assert.equal(timedOut.data.opencode.status, "interrupted");
    assert.equal(fakeOc.interrupts.includes(createTimeout.data.id), true);
    const inboxAfterTimeout = await req(`${base}/api/inbox`, "GET");
    assert.ok(
      inboxAfterTimeout.data.notifications.some(
        (n: any) => n.type === "system" && /Timed out after 100 ms/.test(n.message),
      ),
    );
    assert.equal(
      (
        await req(`${base}/api/registry/orchestration`, "PATCH", {
          defaultTimeoutMs: 120000,
        })
      ).data.defaultTimeoutMs,
      120000,
    );

    // --- Tool registry overlay affects new coding session permissions ---
    const disableEdit = await req(`${base}/api/registry/tools/edit`, "PATCH", {
      enabled: false,
    });
    assert.equal(disableEdit.data.enabled, false);
    const sessionB = await req(`${base}/api/coding/sessions`, "POST", {
      directory: workspace,
      providerID: "opencode",
      modelId: "free-model",
      agent: "build",
      prompt: "hold please",
    });
    assert.equal(sessionB.status, 201);
    const lastPermissions = fakeOc.createBodies.at(-1).permissions;
    const editRules = lastPermissions.filter((r: any) => r.action === "edit");
    assert.equal(editRules.at(-1).effect, "deny");
    assert.equal(editRules.some((r: any) => r.effect === "ask"), true);
    // Clean up active B
    await req(`${base}/api/coding/sessions/${sessionB.data.id}/interrupt`, "POST");
    await req(`${base}/api/registry/tools/edit`, "PATCH", { enabled: true });

    // --- Export contains registries and no secrets ---
    const exportRes = await fetch(`${base}/api/export`);
    const exportText = await exportRes.text();
    assert.equal(exportText.includes("super-secret-api-key"), false);
    assert.equal(exportText.includes(ocPassword), false);
    const exported = JSON.parse(exportText);
    assert.equal(exported.data.models.length, 5);
    assert.equal(exported.data.tools.length, 14);
    assert.equal(exported.data.runtimes.length, 4);
    assert.equal(exported.data.verificationPolicies.length, 3);
    assert.equal(exported.data.orchestrationSettings.maxParallelSessions, 1);
  } finally {
    await close(app);
    store.close();
    await close(fakeOc.server);
    await close(chatUpstream);
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
