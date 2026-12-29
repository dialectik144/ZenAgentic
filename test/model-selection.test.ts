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
 * Model-selection truthfulness tests. All upstreams are deterministic
 * local FIXTURES (fake provider + fake OpenCode); they are not evidence
 * of live inference. Live checks are reported separately in CONTINUATION.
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

/** Fake OpenAI-compatible provider listing two models. */
async function startFakeProvider() {
  const chatBodies: any[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      if (path.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "listed-a" }, { id: "listed-b" }] }));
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
            usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
          }),
        );
        return;
      }
      response.writeHead(404).end("{}");
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}/v1`, chatBodies, server, close: () => close(server) };
}

/** Minimal fake OpenCode: options + immediate-success sessions. */
async function startFakeOpenCode() {
  const createBodies: any[] = [];
  const sessions = new Map<string, any>();
  let counter = 0;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://localhost");
      const path = url.pathname;
      const method = request.method ?? "GET";
      const body = Buffer.concat(chunks).toString("utf8");
      const parsed = body ? JSON.parse(body) : {};
      const send = (status: number, payload?: unknown) => {
        if (status === 204) return void response.writeHead(204).end();
        response.writeHead(status, { "content-type": "application/json" });
        response.end(payload === undefined ? "" : JSON.stringify(payload));
      };
      if (method === "GET" && path === "/api/info") return send(200, { version: "fake" });
      if (method === "GET" && path === "/api/agent") {
        return send(200, { data: [{ id: "build", name: "Build", mode: "primary", hidden: false }] });
      }
      if (method === "GET" && path === "/api/model") {
        return send(200, {
          data: [
            { id: "free-model", modelID: "free-model", providerID: "opencode", name: "Free", type: "chat", enabled: true, cost: [{ input: 0, output: 0 }] },
            { id: "pinned-model", modelID: "pinned-model", providerID: "opencode", name: "Pinned", type: "chat", enabled: true, cost: [{ input: 0, output: 0 }] },
          ],
        });
      }
      if (method === "GET" && path === "/api/model/default") {
        return send(200, { data: { id: "free-model", providerID: "opencode", name: "Free" } });
      }
      if (method === "GET" && path === "/api/provider") return send(200, { data: [{ id: "opencode", name: "OpenCode" }] });
      if (method === "GET" && path === "/api/session/active") return send(200, { data: {} });
      if (method === "POST" && path === "/api/session") {
        createBodies.push(parsed);
        counter += 1;
        const id = `ses_sel_${counter}`;
        sessions.set(id, { id, title: parsed.title ?? "", agent: parsed.agent, model: parsed.model, outcome: undefined, cost: 0, tokens: { input: 0, output: 0 }, messages: [] });
        return send(200, { data: sessions.get(id) });
      }
      const promptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(path);
      if (method === "POST" && promptMatch) {
        const s = sessions.get(promptMatch[1]!);
        if (s) {
          s.messages.push(
            { id: "m1", type: "user", text: String(parsed.text ?? ""), time: { created: Date.now() } },
            {
              id: "m2", type: "assistant", agent: "build", model: s.model, cost: 0,
              tokens: { input: 10, output: 5, cache: { read: 0, write: 0 } },
              content: [{ type: "text", text: "done" }], time: { created: Date.now() },
            },
            { id: "m3", type: "idle", outcome: "succeeded", time: { created: Date.now() } },
          );
          s.outcome = "succeeded";
          s.tokens = { input: 10, output: 5 };
        }
        return send(200, { data: { id: "m1" } });
      }
      const msgMatch = /^\/api\/session\/([^/]+)\/message$/.exec(path);
      if (method === "GET" && msgMatch) return send(200, { data: sessions.get(msgMatch[1]!)?.messages ?? [] });
      const permMatch = /^\/api\/session\/([^/]+)\/permission$/.exec(path);
      if (method === "GET" && permMatch) return send(200, { data: [] });
      const sessMatch = /^\/api\/session\/([^/]+)$/.exec(path);
      if (method === "GET" && sessMatch) {
        const s = sessions.get(sessMatch[1]!);
        if (!s) return send(404, { message: "not found" });
        return send(200, { data: s });
      }
      const diffMatch = /^\/api\/session\/([^/]+)\/diff$/.exec(path);
      if (method === "GET" && diffMatch) return send(200, { data: [] });
      return send(404, { message: `unhandled ${method} ${path}` });
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, createBodies, server, close: () => close(server) };
}

async function startApp(dir: string, dbPath: string) {
  const config = loadConfig({ DATA_DIR: dir });
  const store = new ConversationStore(dbPath);
  const app = createApp(config, { store });
  const port = await listen(app);
  return { app, store, base: `http://127.0.0.1:${port}` };
}

const chatBody = (modelRegistryId: string) => ({
  modelRegistryId,
  messages: [{ role: "user", content: "hello" }],
});

test("selection (fixture): chat uses the selected registry model; disabled/not-listed/disconnected are rejected without substitution", async () => {
  const fake = await startFakeProvider();
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-sel-chat-"));
  const dbPath = join(dir, "data", "zenagentic.db");
  let ctx = await startApp(dir, dbPath);
  try {
    const provider = await req(`${ctx.base}/api/registry/providers`, "POST", {
      id: "sel-prov",
      label: "Selection Provider",
      kind: "openai-compatible",
      category: "local",
      baseUrl: fake.url,
      model: "listed-a",
    });
    assert.equal(provider.status, 201, provider.text);
    const modelB = await req(`${ctx.base}/api/registry/models`, "POST", {
      providerId: "sel-prov",
      modelId: "listed-b",
      label: "listed-b",
    });
    assert.equal(modelB.status, 201, modelB.text);
    const ghost = await req(`${ctx.base}/api/registry/models`, "POST", {
      providerId: "sel-prov",
      modelId: "ghost-model",
      label: "ghost",
    });
    assert.equal(ghost.status, 201, ghost.text);

    // Selected registry model is actually used.
    const ok = await req(`${ctx.base}/api/chat`, "POST", chatBody(modelB.data.id));
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.data.reply, "reply-from-listed-b");
    assert.equal(fake.chatBodies.at(-1).model, "listed-b");

    // Not listed by provider: clear rejection, no inference attempt, no substitution.
    const before = fake.chatBodies.length;
    const notListed = await req(`${ctx.base}/api/chat`, "POST", chatBody(ghost.data.id));
    assert.equal(notListed.status, 400);
    assert.match(notListed.data.error, /not listed by its provider.*no substitute/);
    assert.equal(fake.chatBodies.length, before);

    // Disabled selected model: rejected before inference.
    const disabled = await req(`${ctx.base}/api/registry/models/${modelB.data.id}`, "PATCH", { enabled: false });
    assert.equal(disabled.status, 200, disabled.text);
    const blocked = await req(`${ctx.base}/api/chat`, "POST", chatBody(modelB.data.id));
    assert.equal(blocked.status, 400);
    assert.match(blocked.data.error, /disabled in the model registry/);
    assert.equal(fake.chatBodies.length, before);
    await req(`${ctx.base}/api/registry/models/${modelB.data.id}`, "PATCH", { enabled: true });

    // Disconnected provider: clear unavailable error for a registry selection.
    const down = await req(`${ctx.base}/api/registry/providers`, "POST", {
      id: "sel-down",
      label: "Down Provider",
      kind: "openai-compatible",
      category: "local",
      baseUrl: "http://127.0.0.1:1/v1",
      model: "listed-a",
    });
    assert.equal(down.status, 201, down.text);
    const downModel = down.data.model;
    const downChat = await req(`${ctx.base}/api/chat`, "POST", chatBody(downModel.id));
    assert.equal(downChat.status, 400);
    assert.match(downChat.data.error, /unavailable: provider is disconnected/);

    // Persistence: reopen the same DB file; the selection still resolves and runs.
    await close(ctx.app);
    ctx.store.close();
    ctx = await startApp(dir, dbPath);
    const again = await req(`${ctx.base}/api/chat`, "POST", chatBody(modelB.data.id));
    assert.equal(again.status, 200, again.text);
    assert.equal(again.data.reply, "reply-from-listed-b");
  } finally {
    await close(ctx.app).catch(() => {});
    ctx.store.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("selection (fixture): provider Test/Test Prompt/readiness use the selected registry model, not the provider default", async () => {
  const fake = await startFakeProvider();
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-sel-check-"));
  const ctx = await startApp(dir, join(dir, "data", "zenagentic.db"));
  try {
    const provider = await req(`${ctx.base}/api/registry/providers`, "POST", {
      id: "check-prov",
      label: "Check Provider",
      kind: "openai-compatible",
      category: "local",
      baseUrl: fake.url,
      model: "listed-a",
    });
    assert.equal(provider.status, 201, provider.text);
    const modelB = await req(`${ctx.base}/api/registry/models`, "POST", {
      providerId: "check-prov",
      modelId: "listed-b",
      label: "listed-b",
    });
    assert.equal(modelB.status, 201, modelB.text);
    const other = await req(`${ctx.base}/api/registry/models`, "POST", {
      providerId: "local-qwen",
      modelId: "other-model",
      label: "other",
    });
    assert.equal(other.status, 201, other.text);

    // Default connection check reports the provider default model.
    const defaultCheck = await req(`${ctx.base}/api/providers/check-prov/test`, "POST");
    assert.equal(defaultCheck.status, 200, defaultCheck.text);
    assert.equal(defaultCheck.data.model, "listed-a");
    assert.equal(defaultCheck.data.modelAvailable, true);

    // Selected registry model: connection check, readiness and Test Prompt all use listed-b.
    const selectedCheck = await req(`${ctx.base}/api/providers/check-prov/test`, "POST", {
      modelRegistryId: modelB.data.id,
    });
    assert.equal(selectedCheck.status, 200, selectedCheck.text);
    assert.equal(selectedCheck.data.model, "listed-b");
    assert.equal(selectedCheck.data.modelRegistryId, modelB.data.id);
    assert.equal(selectedCheck.data.modelAvailable, true);
    assert.match(selectedCheck.data.message, /listed-b/);

    const readiness = await req(
      `${ctx.base}/api/providers/check-prov/readiness?modelRegistryId=${encodeURIComponent(modelB.data.id)}`,
      "GET",
    );
    assert.equal(readiness.status, 200, readiness.text);
    assert.equal(readiness.data.model, "listed-b");
    assert.equal(readiness.data.modelRegistryId, modelB.data.id);
    assert.equal(readiness.data.connected, true);
    assert.equal(readiness.data.modelAvailable, true);
    assert.equal(readiness.data.inferenceReady, false);

    const inferDefault = await req(`${ctx.base}/api/providers/check-prov/infer`, "POST");
    assert.equal(inferDefault.status, 200, inferDefault.text);
    assert.equal(inferDefault.data.model, "listed-a");
    assert.equal(fake.chatBodies.at(-1).model, "listed-a");

    const inferSelected = await req(`${ctx.base}/api/providers/check-prov/infer`, "POST", {
      modelRegistryId: modelB.data.id,
    });
    assert.equal(inferSelected.status, 200, inferSelected.text);
    assert.equal(inferSelected.data.model, "listed-b");
    assert.equal(inferSelected.data.modelRegistryId, modelB.data.id);
    assert.equal(inferSelected.data.reply, "reply-from-listed-b");
    assert.equal(fake.chatBodies.at(-1).model, "listed-b");
    const usage = ctx.store.listUsageEvents(100).filter((u) => u.source === "inference-test");
    assert.ok(usage.some((u) => u.model === "listed-b"));

    // A model belonging to another provider or disabled is rejected clearly.
    const wrongProvider = await req(`${ctx.base}/api/providers/check-prov/test`, "POST", {
      modelRegistryId: other.data.id,
    });
    assert.equal(wrongProvider.status, 400);
    assert.match(wrongProvider.data.error, /belongs to provider/);
    await req(`${ctx.base}/api/registry/models/${modelB.data.id}`, "PATCH", { enabled: false });
    const disabled = await req(`${ctx.base}/api/providers/check-prov/test`, "POST", {
      modelRegistryId: modelB.data.id,
    });
    assert.equal(disabled.status, 400);
    assert.match(disabled.data.error, /disabled in the model registry/);
  } finally {
    await close(ctx.app).catch(() => {});
    ctx.store.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function executeAndWait(base: string, taskId: string): Promise<any> {
  const res = await req(`${base}/api/tasks/${taskId}/execute`, "POST", {});
  assert.equal(res.status, 202, res.text);
  const deadline = Date.now() + 15000;
  let last: any = null;
  while (Date.now() < deadline) {
    const got = await req(`${base}/api/tasks/${taskId}`, "GET");
    last = got.data;
    if (last?.status === "COMPLETED" || last?.status === "FAILED") break;
    await new Promise((r) => setTimeout(r, 200));
  }
  return last;
}

test("selection (fixture): agent execution pins registry model — unavailable/disabled fail without creating a session; unpinned default is recorded", async () => {
  const fake = await startFakeOpenCode();
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-sel-agent-"));
  const saved = {
    url: process.env.OPENCODE_SERVER_URL,
    password: process.env.OPENCODE_PASSWORD,
    file: process.env.OPENCODE_SERVICE_FILE,
  };
  process.env.OPENCODE_SERVER_URL = fake.url;
  process.env.OPENCODE_PASSWORD = "fixture-password";
  delete process.env.OPENCODE_SERVICE_FILE;
  const ctx = await startApp(dir, join(dir, "data", "zenagentic.db"));
  try {
    // Registry provider mirroring the fake OpenCode provider id space.
    const prov = await req(`${ctx.base}/api/registry/providers`, "POST", {
      id: "opencode",
      label: "OpenCode (registry mirror)",
      kind: "openai-compatible",
      category: "local",
      baseUrl: "http://127.0.0.1:1/v1",
      model: "pinned-model",
    });
    assert.ok([201, 409].includes(prov.status), prov.text);
    // Ensure the pinned registry model exists (provider creation seeds it).
    let models = await req(`${ctx.base}/api/models`, "GET");
    let pinned = (models.data.models || []).find((m: any) => m.providerId === "opencode" && m.modelId === "pinned-model");
    if (!pinned) {
      const made = await req(`${ctx.base}/api/registry/models`, "POST", {
        providerId: "opencode",
        modelId: "pinned-model",
        label: "pinned-model",
      });
      assert.equal(made.status, 201, made.text);
      pinned = made.data;
    }
    const ghost = await req(`${ctx.base}/api/registry/models`, "POST", {
      providerId: "opencode",
      modelId: "ghost-model",
      label: "ghost-model",
    });
    assert.equal(ghost.status, 201, ghost.text);

    const mkAgent = async (name: string, extra: Record<string, unknown>) => {
      const a = await req(`${ctx.base}/api/agents`, "POST", {
        name,
        role: "builder",
        providerId: "opencode",
        runtimeId: "runtime-opencode",
        ...extra,
      });
      assert.equal(a.status, 201, a.text);
      return a.data;
    };
    const mkTask = async (agentId: string, title: string) => {
      const t = await req(`${ctx.base}/api/tasks`, "POST", { title, agentId, workspace: dir });
      assert.equal(t.status, 201, t.text);
      return t.data.id as string;
    };

    // 1) Registry model not offered by OpenCode: clear failure, no session, no substitute.
    const ghostAgent = await mkAgent("Ghost Agent", { modelRegistryId: ghost.data.id, model: "" });
    const ghostTask = await executeAndWait(ctx.base, await mkTask(ghostAgent.id, "ghost registry task"));
    assert.equal(ghostTask.status, "FAILED");
    assert.match(ghostTask.error, /not available in workspace.*no substitute/);
    assert.equal(fake.createBodies.length, 0);

    // 2) Registry model available: executes with exactly that model.
    const pinnedAgent = await mkAgent("Pinned Agent", { modelRegistryId: pinned.id, model: "" });
    assert.equal(pinnedAgent.model, "");
    assert.equal(pinnedAgent.modelSource, "registry");
    assert.equal(pinnedAgent.effectiveModel, "pinned-model");
    assert.equal(pinnedAgent.modelReadiness.modelEnabled, true);
    const pinnedTask = await executeAndWait(ctx.base, await mkTask(pinnedAgent.id, "pinned registry task"));
    assert.equal(pinnedTask.status, "COMPLETED", JSON.stringify(pinnedTask.error));
    assert.equal(fake.createBodies.length, 1);
    assert.deepEqual(fake.createBodies[0].model, { providerID: "opencode", id: "pinned-model" });
    assert.ok(pinnedTask.history.some((h: any) => h.type === "context_selected" && /model selection: registry model assignment/.test(h.message)));

    // 3) Disabled registry model: rejected, no new session.
    await req(`${ctx.base}/api/registry/models/${pinned.id}`, "PATCH", { enabled: false });
    const disabledTask = await executeAndWait(ctx.base, await mkTask(pinnedAgent.id, "disabled registry task"));
    assert.equal(disabledTask.status, "FAILED");
    assert.match(disabledTask.error, /is disabled.*no substitute/);
    assert.equal(fake.createBodies.length, 1);
    await req(`${ctx.base}/api/registry/models/${pinned.id}`, "PATCH", { enabled: true });

    // 4) Explicit override takes precedence and is what execution actually sends;
    //    the API reports the same source/model that execution uses.
    const overrideAgent = await mkAgent("Override Agent", {
      providerId: "opencode",
      modelRegistryId: pinned.id,
      model: "free-model",
    });
    assert.equal(overrideAgent.effectiveModel, "free-model");
    assert.equal(overrideAgent.modelSource, "override");
    const overrideTask = await executeAndWait(
      ctx.base,
      await mkTask(overrideAgent.id, "override precedence task"),
    );
    assert.equal(overrideTask.status, "COMPLETED", JSON.stringify(overrideTask.error));
    assert.equal(fake.createBodies.length, 2);
    assert.deepEqual(fake.createBodies[1].model, { providerID: "opencode", id: "free-model" });
    assert.ok(overrideTask.history.some((h: any) => /model selection: model override/.test(h.message)));

    // 5) PATCH selecting a registry model clears a stale override and pins its provider.
    const switchAgent = await mkAgent("Switch Agent", { providerId: "opencode", model: "free-model" });
    assert.equal(switchAgent.modelSource, "override");
    const switched = await req(`${ctx.base}/api/agents/${switchAgent.id}`, "PATCH", {
      modelRegistryId: pinned.id,
    });
    assert.equal(switched.status, 200, switched.text);
    assert.equal(switched.data.model, "");
    assert.equal(switched.data.providerId, "opencode");
    assert.equal(switched.data.effectiveModel, "pinned-model");
    assert.equal(switched.data.modelSource, "registry");
    const switchedTask = await executeAndWait(ctx.base, await mkTask(switchAgent.id, "switched registry task"));
    assert.equal(switchedTask.status, "COMPLETED", JSON.stringify(switchedTask.error));
    assert.equal(fake.createBodies.length, 3);
    assert.deepEqual(fake.createBodies[2].model, { providerID: "opencode", id: "pinned-model" });
    assert.ok(switchedTask.history.some((h: any) => /model selection: registry model assignment/.test(h.message)));

    // 6) Unpinned agent: documented default fallback, recorded in history.
    const freeAgent = await mkAgent("Free Agent", { providerId: "local-qwen", model: "" });
    const freeTask = await executeAndWait(ctx.base, await mkTask(freeAgent.id, "unpinned default task"));
    assert.equal(freeTask.status, "COMPLETED", JSON.stringify(freeTask.error));
    assert.equal(fake.createBodies.length, 4);
    assert.equal(fake.createBodies[3].model.providerID, "opencode");
    assert.ok(freeTask.history.some((h: any) => /model selection: default fallback/.test(h.message)));
  } finally {
    await close(ctx.app).catch(() => {});
    ctx.store.close();
    await fake.close();
    for (const [k, v] of [
      ["OPENCODE_SERVER_URL", saved.url],
      ["OPENCODE_PASSWORD", saved.password],
      ["OPENCODE_SERVICE_FILE", saved.file],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("selection UI: Agents execution labels distinguish pinned registry, override, unpinned and non-OpenCode runtimes", () => {
  const app = readFileSync("public/app.js", "utf8");
  assert.match(app, /Registry model pins execution when its provider is offered by OpenCode/);
  assert.match(app, /Model override applies at execution/);
  assert.match(app, /No model pinned — execution picks a live free\/default OpenCode model/);
  assert.match(app, /never substitutes another model/);
  // Chat can actually select a configured registry model (not only the
  // provider default) and sends that selection to the backend.
  assert.match(app, /id="chatRegistryModel"/);
  assert.match(app, /chatRegistryModelOptionsHtml/);
  assert.match(app, /selectedChatRegistryModel/);
  assert.match(app, /\.\.\.\(registryModel \? \{ modelRegistryId: registryModel\.id \} : \{\}\)/);
  assert.match(app, /selected registry model/);
  // Chat Test/Test Prompt pass the selected registry model instead of testing the default.
  assert.match(app, /function providerStatusKey\(providerId, registryModelId\)/);
  assert.match(app, /api\(`\/api\/providers\/\$\{encodeURIComponent\(provider\.id\)\}\/\$\{action\}`/);
  // Agents form keeps registry selection and override mutually clear.
  assert.match(app, /modelInput\.value = "";/);
  assert.match(app, /registrySelect\.value = "";/);
  assert.match(app, /OpenCode live model availability is checked when the task executes/);
});
