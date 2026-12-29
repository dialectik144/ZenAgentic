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
 * Agent-profile → execution tests (deterministic local FIXTURE OpenCode —
 * not live evidence). Verifies the selected profile's instructions,
 * tool denials, and pinned model actually reach the OpenCode session,
 * and that the profile's maxConcurrency is enforced.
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

async function startFakeOpenCode() {
  const createBodies: any[] = [];
  const prompts: Array<{ sessionID: string; text: string }> = [];
  const sessions = new Map<string, any>();
  const running = new Set<string>();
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
      if (method === "GET" && path === "/api/session/active") {
        const data: Record<string, unknown> = {};
        for (const id of running) data[id] = { type: "running" };
        return send(200, { data });
      }
      if (method === "POST" && path === "/api/session") {
        createBodies.push(parsed);
        counter += 1;
        const id = `ses_prof_${counter}`;
        sessions.set(id, { id, title: parsed.title ?? "", agent: parsed.agent, model: parsed.model, outcome: undefined, cost: 0, tokens: { input: 0, output: 0 }, messages: [] });
        return send(200, { data: sessions.get(id) });
      }
      const promptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(path);
      if (method === "POST" && promptMatch) {
        const s = sessions.get(promptMatch[1]!);
        prompts.push({ sessionID: promptMatch[1]!, text: String(parsed.text ?? "") });
        if (s) {
          if (String(s.title).toLowerCase().includes("hang")) {
            running.add(s.id);
          } else {
            s.messages.push(
              { id: "m1", type: "user", text: String(parsed.text ?? ""), time: { created: Date.now() } },
              {
                id: "m2", type: "assistant", agent: "build", model: s.model, cost: 0,
                tokens: { input: 10, output: 5, cache: { read: 0, write: 0 } },
                content: [{ type: "text", text: "profile task done" }], time: { created: Date.now() },
              },
              { id: "m3", type: "idle", outcome: "succeeded", time: { created: Date.now() } },
            );
            s.outcome = "succeeded";
            s.tokens = { input: 10, output: 5 };
          }
        }
        return send(200, { data: { id: "m1" } });
      }
      const interruptMatch = /^\/api\/session\/([^/]+)\/interrupt$/.exec(path);
      if (method === "POST" && interruptMatch) {
        const s = sessions.get(interruptMatch[1]!);
        if (s && running.has(s.id)) {
          running.delete(s.id);
          s.outcome = "interrupted";
          s.messages.push({ id: "mi", type: "idle", outcome: "interrupted", time: { created: Date.now() } });
          return send(200, { interrupted: true });
        }
        return send(200, { interrupted: false });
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
  return { url: `http://127.0.0.1:${port}`, createBodies, prompts, server, close: () => close(server) };
}

async function waitForTask(base: string, taskId: string, statuses: string[], timeoutMs = 15000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any = null;
  while (Date.now() < deadline) {
    const got = await req(`${base}/api/tasks/${taskId}`, "GET");
    last = got.data;
    if (last?.status && statuses.includes(last.status)) return last;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`task ${taskId} did not reach ${statuses.join("|")}; last=${JSON.stringify(last)}`);
}

test("agent profile (fixture): selected profile reaches OpenCode — instructions in prompt, tool denials in session rules, pinned model, per-agent concurrency enforced", async () => {
  const fake = await startFakeOpenCode();
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-profile-"));
  const saved = {
    url: process.env.OPENCODE_SERVER_URL,
    password: process.env.OPENCODE_PASSWORD,
    file: process.env.OPENCODE_SERVICE_FILE,
  };
  process.env.OPENCODE_SERVER_URL = fake.url;
  process.env.OPENCODE_PASSWORD = "fixture-password";
  delete process.env.OPENCODE_SERVICE_FILE;
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    // Orchestration allows parallel trees so only the per-agent limit can block.
    await req(`${base}/api/registry/orchestration`, "PATCH", { maxParallelSessions: 4 });
    const agent = await req(`${base}/api/agents`, "POST", {
      name: "Probe Builder",
      role: "builder",
      purpose: "Probe purpose ZEN-PURPOSE-1",
      instructions: "Always begin replies with codename ZEN-PROBE-7",
      providerId: "opencode",
      model: "pinned-model",
      runtimeId: "runtime-opencode",
      toolPermissions: { edit: "deny", shell: "deny" },
      maxConcurrency: 1,
    });
    assert.equal(agent.status, 201, agent.text);
    const agentId = agent.data.id as string;

    const mkTask = async (title: string) => {
      const t = await req(`${base}/api/tasks`, "POST", { title, agentId, workspace: dir });
      assert.equal(t.status, 201, t.text);
      return t.data.id as string;
    };

    // 1) Profile effects reach OpenCode.
    const t1 = await mkTask("profile effects task");
    const exec1 = await req(`${base}/api/tasks/${t1}/execute`, "POST", {});
    assert.equal(exec1.status, 202, exec1.text);
    const done1 = await waitForTask(base, t1, ["COMPLETED"]);
    assert.equal(done1.resultData?.outcome ?? "succeeded", "succeeded");
    assert.equal(fake.createBodies.length, 1);
    assert.deepEqual(fake.createBodies[0].model, { providerID: "opencode", id: "pinned-model" });
    const rules = fake.createBodies[0].permissions as Array<{ action: string; resource: string; effect: string }>;
    assert.ok(rules.some((r) => r.action === "edit" && r.resource === "*" && r.effect === "deny"), JSON.stringify(rules));
    assert.ok(rules.some((r) => r.action === "shell" && r.resource === "*" && r.effect === "deny"), JSON.stringify(rules));
    assert.equal(fake.prompts.length, 1);
    assert.match(fake.prompts[0]!.text, /ZEN-PURPOSE-1/);
    assert.match(fake.prompts[0]!.text, /ZEN-PROBE-7/);
    assert.ok(done1.history.some((h: any) => h.type === "context_selected" && /model selection: model override/.test(h.message)));

    // 2) Per-agent concurrency: a hanging first task blocks a second task
    //    for the same profile even though the global limit allows it.
    const tHang = await mkTask("hang first task");
    await req(`${base}/api/tasks/${tHang}/execute`, "POST", {});
    await waitForTask(base, tHang, ["ACTIVE"]);
    // Give the executor a moment to create the (hanging) OpenCode session.
    const deadline = Date.now() + 8000;
    while (fake.createBodies.length < 2 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(fake.createBodies.length, 2);
    const t2 = await mkTask("second profile task");
    await req(`${base}/api/tasks/${t2}/execute`, "POST", {});
    const blocked = await waitForTask(base, t2, ["FAILED"]);
    assert.match(blocked.error, /concurrency limit reached \(1\/1 active task\(s\) for this profile\)/);
    assert.equal(fake.createBodies.length, 2, "blocked task must not create an OpenCode session");

    // Cleanup: cancel the hanging task.
    await req(`${base}/api/tasks/${tHang}/cancel`, "POST", {});
    await waitForTask(base, tHang, ["FAILED"]);
  } finally {
    await close(app).catch(() => {});
    store.close();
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

test("agent profile UI: unsupported options are labelled unavailable/descriptive", () => {
  const app = readFileSync("public/app.js", "utf8");
  assert.match(app, /stored only — not wired to automatic verification or task review/);
  assert.match(app, /descriptive only — not enforced/);
  assert.match(app, /descriptive only — enforcement is via Tool permissions/);
  assert.match(app, /automatic verification execution is not implemented/);
  assert.match(app, /always runs its <code>build<\/code> agent/);
});
